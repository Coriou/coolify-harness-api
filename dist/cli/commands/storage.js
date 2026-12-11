import { VOLUME_NAME_RE, defaultVolumeName, fullVolumeName, hostPathProblem, isBackupable, mountPathProblem, normalizeMountPath, rowsAtMount, storageRows, } from '../../client/storage.js';
import { CoolifyFeatureNotSupportedError, CoolifyNotFoundError, StorageConflictError, UsageError } from '../../errors/index.js';
import { audited, print, printJson, warn } from '../deps.js';
import { withScope } from '../scope.js';
import { sanitizeErrorMessage } from '../errors-out.js';
import { EXIT } from '../exit.js';
/**
 * Persistent storage of a target: Docker volumes and host-directory bind mounts, plus the
 * backup schedule Coolify 4.5+ keeps per storage. Every change is a dry-run unless --apply, and
 * takes effect on the target's next deploy (Coolify does not restart anything).
 */
const REDEPLOY_NOTE = 'storage changes take effect on the next deploy (Coolify restarts nothing): coolify-harness deploy --app <target>';
/** A uuid or a path is echoed only when it looks like one; anything else is described. */
const shown = (v) => (/^[A-Za-z0-9/._-]{1,200}$/.test(v) ? v : `<${v.length}-character value>`);
/** Where Coolify keeps a resource's files on the server (its `*_configuration_dir()` + uuid). */
export function resourceDir(target) {
    return `/data/coolify/${{ application: 'applications', service: 'services', database: 'databases' }[target.kind]}/${target.uuid}`;
}
/**
 * Every directory Coolify counts as the resource's own (`contentBaseDirectories`): a service
 * parsed by Coolify's older compose parser (version 3) keeps its files under
 * `/data/coolify/applications/<uuid>` too. The harness cannot read that version, so for a service
 * both count.
 */
function resourceDirs(target) {
    return target.kind === 'service' ? [resourceDir(target), `/data/coolify/applications/${target.uuid}`] : [resourceDir(target)];
}
/**
 * True only when a host path is certainly outside the resource's directory. Coolify normalises the
 * path before it decides (and deletes what is inside on `storage delete`), so this does the same:
 * `//` and `.` segments are collapsed, a relative path is inside, and a path with `..` (which
 * Coolify may resolve anywhere) is never called outside.
 */
function outsideResourceDir(target, hostPath) {
    if (!hostPath.startsWith('/'))
        return false;
    const segments = hostPath.split('/').filter((x) => x !== '' && x !== '.');
    if (segments.includes('..'))
        return false;
    const path = `/${segments.join('/')}`;
    return resourceDirs(target).every((dir) => path !== dir && !path.startsWith(`${dir}/`));
}
function context(args, deps) {
    const target = deps.resolveTargetFor(args);
    return { target, client: deps.clientFactory(target) };
}
async function readRows(client) {
    return storageRows(await withScope('read', () => client.listStorages()));
}
/**
 * The sub-resource of a service a new storage belongs to: `--service NAME` (as listed by
 * `GET /services/{uuid}`), or the only one there is. Undefined for applications and databases.
 */
async function subResource(args, ctx, required) {
    if (ctx.target.kind !== 'service') {
        if (args.service !== undefined)
            throw new UsageError(`--service only applies to service targets (this one is a ${ctx.target.kind})`);
        return undefined;
    }
    if (args.service === undefined && !required)
        return undefined;
    const svc = await withScope('read', () => ctx.client.getService());
    const subs = [...(svc.applications ?? []), ...(svc.databases ?? [])];
    if (args.service === undefined) {
        if (subs.length === 1)
            return subs[0].uuid;
        throw new UsageError(`This service has ${subs.length} sub-resources: pick one with --service <name> (${subs.map((s) => s.name).join(', ') || 'none'})`);
    }
    const found = subs.find((s) => s.name === args.service || s.uuid === args.service);
    if (!found)
        throw new UsageError(`--service: no sub-resource of that name in this service (it has: ${subs.map((s) => s.name).join(', ') || 'none'})`);
    return found.uuid;
}
/** The storage named by `--storage UUID` or `--mount PATH` (with `--service` on a service). */
async function selectRow(args, ctx, rows, what) {
    if (args.storage !== undefined && args.mount !== undefined)
        throw new UsageError(`${what}: pass --storage <uuid> or --mount <path>, not both`);
    if (args.storage !== undefined) {
        const row = rows.find((r) => r.uuid === args.storage);
        if (!row)
            throw new UsageError(`${what}: this target has no storage ${shown(args.storage)} (see \`storage list\`)`);
        return row;
    }
    if (args.mount === undefined)
        throw new UsageError(`${what}: name the storage with --storage <uuid> or --mount <path> (see \`storage list\`)`);
    const sub = await subResource(args, ctx, false);
    const at = rowsAtMount(rows, args.mount, sub);
    if (at.length === 0)
        throw new UsageError(`${what}: nothing is mounted at ${shown(normalizeMountPath(args.mount))} on this target (see \`storage list\`)`);
    if (at.length > 1) {
        throw new UsageError(`${what}: ${at.length} storages are mounted at ${shown(normalizeMountPath(args.mount))} (${at.map((r) => `${r.uuid}${r.resourceUuid ? ` on ${r.resourceUuid}` : ''}`).join(', ')}): pick one with --storage <uuid>${ctx.target.kind === 'service' ? ' or --service <name>' : ''}`);
    }
    return at[0];
}
/**
 * Coolify treats every Docker volume of a service or of a docker-compose application as declared
 * by the compose file (`shouldBeReadOnlyInUI`): it refuses to rename, move or delete one (422).
 * Said before anything is sent; only `--preview-suffix` can change on them. Directory and file
 * mounts stay editable (unless the compose file mounts them `:ro`, which Coolify reports itself).
 */
async function composeManaged(ctx) {
    if (ctx.target.kind === 'service')
        return 'a service\'s volumes come from its compose file: change them with `compose set`';
    if (ctx.target.kind === 'application') {
        const app = await withScope('read', () => ctx.client.get());
        if (app.build_pack === 'dockercompose')
            return 'a docker-compose application\'s volumes come from its compose file: change the compose file in its repository';
    }
    return undefined;
}
function line(r) {
    const what = r.kind === 'volume' ? `name=${r.name ?? '?'}` : `host=${r.hostPath ?? '?'}`;
    const extra = [
        r.resourceUuid ? `on ${r.resourceUuid}` : '',
        r.contentLength !== null ? `content ${r.contentLength} chars` : '',
        r.fromGit ? 'from git' : '',
    ].filter(Boolean).join('  ');
    return `${r.kind.padEnd(9)} ${r.mountPath}  ${what}${extra ? `  ${extra}` : ''}  ${r.uuid}`;
}
/** `storage list`: volumes and mounts, never a file's content. */
export async function storageList(args, deps) {
    const ctx = context(args, deps);
    const rows = await readRows(ctx.client);
    if (args.json) {
        printJson(rows);
        return EXIT.ok;
    }
    for (const r of rows)
        print(line(r));
    print(`${rows.length} storage(s).${rows.length === 0 ? ' Add one with `storage add --app <target> --mount <path>`.' : ''} File contents are never printed.`);
    return EXIT.ok;
}
/** Re-read the storages after a write. A failed read is reported, never turned into a failure. */
async function confirmWith(args, ctx, check) {
    try {
        return { confirmed: check(await readRows(ctx.client)) };
    }
    catch (err) {
        const confirmError = sanitizeErrorMessage(err);
        if (!args.json)
            warn(`WARNING: the change was made but the storages could not be re-read: ${confirmError}`);
        return { confirmed: null, confirmError };
    }
}
function confirmText(c, done) {
    return c.confirmed === true ? `${done} and confirmed.` : c.confirmed === false ? `${done}, but the re-read does not show it yet — check with \`storage list\`.` : `${done}; not confirmed.`;
}
/**
 * `storage add`: a Docker volume (`--mount PATH [--name NAME]`) or a bind mount of a host
 * directory (`--mount PATH --host-path DIR`). Idempotent: the same storage already mounted there
 * is a no-op (exit 0); a different one is a conflict (exit 2), never a second mount.
 */
export async function storageAdd(args, deps) {
    if (args.mount === undefined)
        throw new UsageError('storage add: --mount <container path> is required');
    const mountProblem = mountPathProblem(args.mount);
    if (mountProblem)
        throw new UsageError(`storage add: ${mountProblem}`);
    const bind = args.hostPath !== undefined;
    if (bind && args.name !== undefined)
        throw new UsageError('storage add: --name names a Docker volume; a bind mount (--host-path) has none');
    if (bind) {
        const hostProblem = hostPathProblem(args.hostPath);
        if (hostProblem)
            throw new UsageError(`storage add: ${hostProblem}`);
    }
    const name = bind ? undefined : (args.name ?? defaultVolumeName(args.mount));
    if (name !== undefined && (!VOLUME_NAME_RE.test(name) || name.length > 200)) {
        throw new UsageError('storage add: --name may hold letters, digits, `.`, `_` and `-`, and starts with a letter or digit');
    }
    const ctx = context(args, deps);
    const sub = await subResource(args, ctx, true);
    const owner = sub ?? ctx.target.uuid;
    const mountPath = normalizeMountPath(args.mount);
    const hostPath = bind ? args.hostPath.trim().replace(/\/+/g, '/').replace(/(.)\/$/, '$1') : undefined;
    const volumeName = name !== undefined ? fullVolumeName(owner, name) : undefined;
    const wanted = {
        kind: bind ? 'bind' : 'volume', mountPath, ...(volumeName !== undefined ? { name: volumeName } : {}),
        ...(hostPath !== undefined ? { hostPath } : {}), ...(sub !== undefined ? { resourceUuid: sub } : {}),
    };
    const rows = await readRows(ctx.client);
    const at = rowsAtMount(rows, mountPath, sub);
    // Coolify stores a relative host path resolved inside the resource's directory: compare that.
    const resolvedHosts = hostPath === undefined ? [] : hostPath.startsWith('/') ? [hostPath] : resourceDirs(ctx.target).map((d) => `${d}/${hostPath}`);
    const sameHost = (r) => r.hostPath !== null
        && resolvedHosts.includes(r.hostPath.replace(/\/+/g, '/').replace(/(.)\/$/, '$1'));
    const same = at.find((r) => (bind
        ? r.kind === 'bind' && sameHost(r)
        // No --name: any volume already mounted there is the one asked for.
        : r.kind === 'volume' && (args.name === undefined || r.name === volumeName)));
    if (same) {
        if (args.json)
            printJson({ dryRun: !args.apply, action: 'none', storage: same.uuid, planned: wanted, existing: same, note: REDEPLOY_NOTE });
        else
            print(`unchanged: ${same.kind} ${same.mountPath} is already there (${same.uuid}). Nothing to do.`);
        return EXIT.ok;
    }
    if (at.length > 0) {
        const other = at[0];
        throw new StorageConflictError(`storage add: ${mountPath} is already mounted on this ${sub ? 'sub-resource' : ctx.target.kind} by ${other.kind === 'volume' ? `volume ${other.name ?? '?'}` : `${other.kind} ${other.hostPath ?? '?'}`} (${other.uuid}). Nothing was sent. Change it with \`storage update\`, or remove it with \`storage delete\` first.`, { storageUuid: other.uuid });
    }
    const warnings = [];
    if (volumeName !== undefined) {
        const shared = rows.filter((r) => r.kind === 'volume' && r.name === volumeName);
        if (shared.length > 0)
            warnings.push(`the volume ${volumeName} is already mounted at ${shared.map((r) => r.mountPath).join(', ')}: both paths would show the same data`);
    }
    const outside = bind && outsideResourceDir(ctx.target, hostPath);
    if (outside) {
        warnings.push(`the host path is outside the resource's own directory (${resourceDir(ctx.target)}): Coolify needs a token with the \`deploy\` ability for it, and never deletes such a directory`);
    }
    else if (bind) {
        warnings.push(`the host path is inside the resource's own directory (${resourceDir(ctx.target)}): \`storage delete\` of this mount deletes it on the server with its content`);
    }
    // A volume added to a service or a docker-compose app becomes "declared by the compose file" for
    // Coolify: nothing (API, dashboard, this tool) can rename or delete it afterwards.
    const managed = bind ? undefined : await composeManaged(ctx);
    if (managed) {
        warnings.push(`Coolify treats every volume of this ${ctx.target.kind === 'service' ? 'service' : 'docker-compose application'} as declared by its compose file: once added, it can be neither renamed nor deleted through the API, and only what the compose file declares is sure to be mounted (${managed})`);
    }
    const report = { dryRun: !args.apply, action: 'create', storage: null, planned: wanted, requiresForce: managed !== undefined, ...(warnings.length > 0 ? { warnings } : {}), note: REDEPLOY_NOTE };
    if (!args.json) {
        print(`add ${wanted.kind} ${mountPath}${volumeName ? `  (Docker volume ${volumeName})` : ''}${hostPath ? `  (host ${hostPath})` : ''}${sub ? `  on ${sub}` : ''}`);
        for (const w of warnings)
            print(`warning: ${w}`);
    }
    if (!args.apply) {
        if (args.json)
            printJson(report);
        else
            print(`Dry-run. Re-run with --apply${managed ? ' --force' : ''} to add it. Then: ${REDEPLOY_NOTE}`);
        return EXIT.ok;
    }
    if (managed && !args.force) {
        throw new UsageError(`storage add: Coolify could never rename or delete this volume once added (${managed}). Add --force if you want it anyway. Nothing was sent.`);
    }
    const req = bind
        ? { type: 'file', is_directory: true, fs_path: hostPath, mount_path: mountPath, ...(sub ? { resource_uuid: sub } : {}) }
        // Coolify prefixes the name with the resource uuid on create: a name copied from `storage list`
        // (already prefixed) is sent without it, or it would be stored as `<uuid>-<uuid>-<name>`.
        : { type: 'persistent', name: volumeName.slice(owner.length + 1), mount_path: mountPath, ...(sub ? { resource_uuid: sub } : {}) };
    const created = await audited(deps, {
        instanceUrl: ctx.target.instanceUrl, kind: ctx.target.kind, uuid: ctx.target.uuid, action: 'storage.create',
        keysAffected: [mountPath], options: { kind: wanted.kind, ...(sub ? { resource: sub } : {}), ...(args.force ? { force: true } : {}) },
    }, () => withScope(outside ? 'write+deploy' : 'write', () => ctx.client.createStorage(req)));
    const uuid = typeof created.uuid === 'string' ? created.uuid : null; // reason: the ack may be the empty fallback
    const c = await confirmWith(args, ctx, (after) => rowsAtMount(after, mountPath, sub).some((r) => r.kind === wanted.kind && (volumeName === undefined || r.name === volumeName)));
    if (args.json)
        printJson({ ...report, dryRun: false, storage: uuid, uuid, ...c });
    else {
        print(confirmText(c, `Added${uuid ? ` (${uuid})` : ''}`));
        print(`NOTE: ${REDEPLOY_NOTE}`);
    }
    return EXIT.ok;
}
/**
 * `storage update`: `--name` (volumes), `--new-mount`, `--preview-suffix` of the storage named by
 * `--storage` / `--mount`. Renaming a volume points the mount at another, empty Docker volume:
 * it needs `--force`.
 */
export async function storageUpdate(args, deps) {
    if (args.name === undefined && args.newMount === undefined && args.previewSuffix === undefined) {
        throw new UsageError('storage update: nothing to change (use --name <volume name>, --new-mount <path>, --preview-suffix true|false)');
    }
    if (args.newMount !== undefined) {
        const p = mountPathProblem(args.newMount);
        if (p)
            throw new UsageError(`storage update: --new-mount: ${p}`);
    }
    if (args.name !== undefined && (!VOLUME_NAME_RE.test(args.name) || args.name.length > 200)) {
        throw new UsageError('storage update: --name may hold letters, digits, `.`, `_` and `-`, and starts with a letter or digit');
    }
    const ctx = context(args, deps);
    const rows = await readRows(ctx.client);
    const row = await selectRow(args, ctx, rows, 'storage update');
    if (args.name !== undefined && row.apiType !== 'persistent')
        throw new UsageError(`storage update: --name only applies to a Docker volume (this storage is a ${row.kind} mount)`);
    const owner = row.resourceUuid ?? ctx.target.uuid;
    const changes = [];
    if (args.name !== undefined)
        changes.push({ field: 'name', from: row.name, to: fullVolumeName(owner, args.name) });
    if (args.newMount !== undefined)
        changes.push({ field: 'mount_path', from: row.mountPath, to: normalizeMountPath(args.newMount) });
    if (args.previewSuffix !== undefined)
        changes.push({ field: 'is_preview_suffix_enabled', from: row.previewSuffix, to: args.previewSuffix });
    const effective = changes.filter((c) => (c.field === 'mount_path' ? normalizeMountPath(String(c.from ?? '')) !== c.to : c.from !== c.to));
    if (row.apiType === 'persistent' && effective.some((c) => c.field !== 'is_preview_suffix_enabled')) {
        const managed = await composeManaged(ctx);
        if (managed)
            throw new CoolifyFeatureNotSupportedError(`storage update: Coolify refuses to rename or move this storage: ${managed}. Only --preview-suffix can change here.`);
    }
    const move = effective.find((c) => c.field === 'mount_path');
    if (move) {
        const taken = rowsAtMount(rows, String(move.to), row.resourceUuid ?? undefined).filter((r) => r.uuid !== row.uuid);
        if (taken.length > 0) {
            throw new StorageConflictError(`storage update: ${String(move.to)} is already mounted by ${taken[0].uuid}. Nothing was sent.`, { storageUuid: taken[0].uuid });
        }
    }
    const rename = effective.find((c) => c.field === 'name');
    const notes = [];
    if (rename) {
        notes.push(`renaming a volume does not move its data: after the next deploy the container mounts a new, empty Docker volume ${String(rename.to)}; ${String(rename.from)} stays on the server with the old data`);
    }
    const report = { dryRun: !args.apply, storage: row.uuid, kind: row.kind, changes: effective, requiresForce: rename !== undefined, ...(notes.length > 0 ? { notes } : {}), note: REDEPLOY_NOTE };
    if (!args.json) {
        for (const c of effective)
            print(`${c.field}: ${String(c.from)} -> ${String(c.to)}`);
        for (const n of notes)
            print(`NOTE: ${n}`);
    }
    if (effective.length === 0 || !args.apply) {
        if (args.json)
            printJson(report);
        else
            print(effective.length === 0 ? 'No changes.' : `Dry-run. Re-run with --apply${rename ? ' --force' : ''} to update. Then: ${REDEPLOY_NOTE}`);
        return EXIT.ok;
    }
    if (rename && !args.force) {
        throw new UsageError(`storage update: renaming the volume ${String(rename.from)} would mount a new, EMPTY volume at ${row.mountPath} (the data stays in the old one). Add --force if that is what you want. Nothing was sent.`);
    }
    const req = { uuid: row.uuid, type: row.apiType };
    for (const c of effective) {
        if (c.field === 'name')
            req.name = String(c.to);
        else if (c.field === 'mount_path')
            req.mount_path = String(c.to);
        else
            req.is_preview_suffix_enabled = c.to;
    }
    await audited(deps, {
        instanceUrl: ctx.target.instanceUrl, kind: ctx.target.kind, uuid: ctx.target.uuid, action: 'storage.update',
        keysAffected: [row.uuid], options: { fields: effective.map((c) => c.field).join(','), ...(args.force ? { force: true } : {}) },
    }, () => withScope('write', () => ctx.client.updateStorage(req)));
    const c = await confirmWith(args, ctx, (after) => {
        const now = after.find((r) => r.uuid === row.uuid);
        return now !== undefined && effective.every((ch) => (ch.field === 'name' ? now.name === ch.to
            : ch.field === 'mount_path' ? normalizeMountPath(now.mountPath) === ch.to : now.previewSuffix === ch.to));
    });
    if (args.json)
        printJson({ ...report, dryRun: false, ...c });
    else {
        print(confirmText(c, 'Updated'));
        print(`NOTE: ${REDEPLOY_NOTE}`);
    }
    return EXIT.ok;
}
/**
 * `storage delete`: remove the storage named by `--storage` / `--mount`. Coolify refuses one that
 * has a backup schedule (`storage backup delete` first). A volume's data stays in its Docker
 * volume; a directory mount inside the resource's directory is deleted on the server.
 */
export async function storageDelete(args, deps) {
    const ctx = context(args, deps);
    const rows = await readRows(ctx.client);
    const row = await selectRow(args, ctx, rows, 'storage delete');
    const fromCompose = await composeManaged(ctx);
    if (fromCompose && row.apiType === 'persistent')
        throw new CoolifyFeatureNotSupportedError(`storage delete: Coolify refuses to delete this volume: ${fromCompose}.`);
    // Coolify deletes a directory or file mount's path on the server when it is inside the
    // resource's directory (never a host file, never a path outside it).
    const destroys = row.apiType === 'file' && row.kind !== 'host-file' && (row.hostPath === null || !outsideResourceDir(ctx.target, row.hostPath));
    const effect = row.kind === 'volume'
        ? 'Coolify removes the mount; the Docker volume and its data stay on the server'
        : destroys
            ? `Coolify DELETES ${row.hostPath ?? 'the mounted path'} on the server, with its content`
            : 'Coolify removes the mount and leaves the host path alone';
    // A mount the compose file declares is re-created by the next compose parse (empty, if its
    // directory was just deleted): the compose file is where it is removed for good.
    const recreated = fromCompose !== undefined
        ? 'if the compose file declares this mount, Coolify re-creates it on the next deploy (empty, if its directory was deleted): remove it from the compose file to remove it for good'
        : undefined;
    const report = {
        dryRun: !args.apply, storage: row.uuid, delete: row, effect, destroysHostData: destroys, requiresForce: destroys,
        ...(recreated ? { warnings: [recreated] } : {}), note: REDEPLOY_NOTE,
    };
    if (!args.json) {
        print(`delete: ${line(row)}`);
        print(`NOTE: ${effect}.`);
        if (recreated)
            print(`warning: ${recreated}`);
    }
    if (!args.apply) {
        if (args.json)
            printJson(report);
        else
            print(`Dry-run. Re-run with --apply${destroys ? ' --force' : ''} to delete. Coolify refuses while the storage has a backup schedule (\`storage backup delete\`). Then: ${REDEPLOY_NOTE}`);
        return EXIT.ok;
    }
    if (destroys && !args.force) {
        throw new UsageError(`storage delete: Coolify would delete ${row.hostPath ?? 'the mounted path'} on the server with its content. Add --force to confirm. Nothing was sent.`);
    }
    await audited(deps, {
        instanceUrl: ctx.target.instanceUrl, kind: ctx.target.kind, uuid: ctx.target.uuid, action: 'storage.delete',
        keysAffected: [row.uuid], options: { kind: row.kind, mount: row.mountPath, ...(args.force ? { force: true } : {}) },
    }, () => withScope('delete', () => ctx.client.deleteStorage(row.uuid)));
    const c = await confirmWith(args, ctx, (after) => !after.some((r) => r.uuid === row.uuid));
    if (args.json)
        printJson({ ...report, dryRun: false, deleted: row.uuid, ...c });
    else {
        print(confirmText(c, 'Deleted'));
        print(`NOTE: ${REDEPLOY_NOTE}`);
    }
    return EXIT.ok;
}
const CRON_WORDS = new Set(['every_minute', 'hourly', 'daily', 'weekly', 'monthly', 'yearly', '@hourly', '@daily', '@weekly', '@monthly', '@yearly']);
/** Coolify's accepted frequencies: a 5-field cron expression or one of its words. */
export function frequencyProblem(f) {
    if (CRON_WORDS.has(f))
        return undefined;
    const fields = f.trim().split(/\s+/);
    if (fields.length === 5 && fields.every((x) => /^[0-9A-Za-z*/,?#LW-]+$/.test(x)))
        return undefined;
    return `--frequency expects a 5-field cron expression ('0 3 * * *') or one of ${[...CRON_WORDS].join(', ')}`;
}
async function backupRow(args, ctx, what) {
    const row = await selectRow(args, ctx, await readRows(ctx.client), what);
    if (!isBackupable(row))
        throw new UsageError(`${what}: only a volume or a directory mount can be backed up (this storage is a ${row.kind} mount)`);
    return row;
}
/**
 * `storage backup set`: create or REPLACE the backup schedule of a volume / directory mount.
 * Coolify writes every field on each call and has no endpoint to read a schedule back, so the
 * flags describe the whole schedule: what is left out takes Coolify's default.
 */
export async function storageBackupSet(args, deps) {
    if (args.frequency === undefined)
        throw new UsageError('storage backup set: --frequency is required (cron, e.g. \'0 3 * * *\', or daily / hourly / weekly …)');
    const fp = frequencyProblem(args.frequency);
    if (fp)
        throw new UsageError(`storage backup set: ${fp}`);
    if (args.noLocal && args.s3 === undefined)
        throw new UsageError('storage backup set: --no-local keeps backups on S3 only, so it needs --s3 <s3 storage uuid>');
    if ((args.keepS3 !== undefined || args.keepDaysS3 !== undefined) && args.s3 === undefined) {
        throw new UsageError('storage backup set: --keep-s3 / --keep-days-s3 need --s3 <s3 storage uuid>');
    }
    const ctx = context(args, deps);
    const row = await backupRow(args, ctx, 'storage backup set');
    const schedule = {
        frequency: args.frequency.trim(),
        enabled: !args.disabled,
        save_s3: args.s3 !== undefined,
        disable_local_backup: args.noLocal === true,
        stop_during_backup: args.stopDuringBackup === true,
        ...(args.s3 !== undefined ? { s3_storage_uuid: args.s3 } : {}),
        retention_amount_locally: args.keep ?? 7,
        retention_days_locally: args.keepDays ?? 0,
        retention_amount_s3: args.keepS3 ?? 7,
        retention_days_s3: args.keepDaysS3 ?? 0,
        ...(args.backupTimeout !== undefined ? { timeout: args.backupTimeout } : {}),
    };
    const notes = [
        'this REPLACES any schedule the storage has (Coolify has no API to read it back): every setting not given here takes its default. That includes settings this command does not offer: the size caps (retention_max_storage_*, reset to no limit) and the S3 storages a schedule uploads to (reset to the one --s3, or none). Lower retention prunes older archives on the next run',
        ...(args.stopDuringBackup ? ['--stop-during-backup stops the containers while the backup runs, and needs a token with `deploy`'] : []),
        ...(args.s3 !== undefined ? ['uploading to an S3 storage the schedule did not use before needs a team admin or owner'] : []),
    ];
    const report = { dryRun: !args.apply, storage: row.uuid, kind: row.kind, mountPath: row.mountPath, schedule, notes };
    if (!args.json) {
        print(`backup schedule for ${row.kind} ${row.mountPath} (${row.uuid}):`);
        for (const [k, v] of Object.entries(schedule))
            print(`  ${k}: ${String(v)}`);
        print('  (retention days 0 = no age limit)');
        for (const n of notes)
            print(`NOTE: ${n}`);
    }
    if (!args.apply) {
        if (args.json)
            printJson(report);
        else
            print('Dry-run. Re-run with --apply to set it.');
        return EXIT.ok;
    }
    const stored = await audited(deps, {
        instanceUrl: ctx.target.instanceUrl, kind: ctx.target.kind, uuid: ctx.target.uuid, action: 'storage.backup.set',
        keysAffected: [row.uuid],
        options: { frequency: schedule.frequency, enabled: schedule.enabled ?? true, s3: schedule.save_s3 ?? false, keep: schedule.retention_amount_locally ?? 7 },
    }, () => withScope(args.stopDuringBackup ? 'write+deploy' : 'write', () => ctx.client.setStorageBackup(row.uuid, schedule)));
    // No endpoint reads a schedule back: the answer of the PUT is the stored schedule.
    const s = stored;
    const confirmed = typeof s['uuid'] === 'string'
        ? s['frequency'] === schedule.frequency && s['enabled'] === schedule.enabled && s['save_s3'] === schedule.save_s3
        : null;
    const created = typeof s['message'] === 'string' ? /created/i.test(s['message']) : null;
    if (args.json)
        printJson({ ...report, dryRun: false, backup: typeof s['uuid'] === 'string' ? s['uuid'] : null, created, confirmed });
    else if (created === false)
        print('This storage already had a schedule: it was replaced by the one above.');
    if (!args.json)
        print(confirmed === true ? `Backup schedule ${String(s['uuid'])} stored and confirmed by Coolify's answer.` : confirmed === false ? 'Stored, but Coolify\'s answer differs from what was sent — check the dashboard.' : 'Stored; Coolify\'s answer could not be read.');
    return EXIT.ok;
}
/**
 * `storage backup delete`: delete the schedule AND every archive it made (local and S3). Needs
 * `--force` with `--apply`: the archives cannot be brought back.
 */
export async function storageBackupDelete(args, deps) {
    const ctx = context(args, deps);
    const row = await backupRow(args, ctx, 'storage backup delete');
    const effect = 'Coolify deletes the schedule AND every backup archive it made, on the server and on S3. They cannot be recovered.';
    const report = { dryRun: !args.apply, storage: row.uuid, kind: row.kind, mountPath: row.mountPath, effect };
    if (!args.json) {
        print(`delete the backup schedule of ${row.kind} ${row.mountPath} (${row.uuid})`);
        print(`WARNING: ${effect}`);
    }
    if (!args.apply) {
        if (args.json)
            printJson(report);
        else
            print('Dry-run. Re-run with --apply --force to delete.');
        return EXIT.ok;
    }
    if (!args.force)
        throw new UsageError('storage backup delete: this also deletes every backup archive of the storage (local and S3). Add --force to confirm. Nothing was sent.');
    try {
        await audited(deps, {
            instanceUrl: ctx.target.instanceUrl, kind: ctx.target.kind, uuid: ctx.target.uuid, action: 'storage.backup.delete',
            keysAffected: [row.uuid], options: { force: true },
        }, () => withScope('delete', () => ctx.client.deleteStorageBackup(row.uuid)));
    }
    catch (err) {
        // Already gone: the goal is reached. (Coolify's own 404 says "schedule not found".)
        if (err instanceof CoolifyNotFoundError && /schedule not found/i.test(err.serverMessage ?? '')) {
            if (args.json)
                printJson({ ...report, dryRun: false, deleted: false, note: 'this storage had no backup schedule' });
            else
                print('Nothing to delete: this storage has no backup schedule.');
            return EXIT.ok;
        }
        throw err;
    }
    if (args.json)
        printJson({ ...report, dryRun: false, deleted: true });
    else
        print('Backup schedule and archives deleted.');
    return EXIT.ok;
}
/** `storage backup run`: queue a backup now. Nothing in the API reports how it went. */
export async function storageBackupRun(args, deps) {
    const ctx = context(args, deps);
    const row = await backupRow(args, ctx, 'storage backup run');
    const report = { dryRun: !args.apply, storage: row.uuid, kind: row.kind, mountPath: row.mountPath, note: 'the backup follows the stored schedule, including "stop during backup" (containers stopped while it runs), which the API cannot read back' };
    if (!args.apply) {
        if (args.json)
            printJson(report);
        else
            print(`would queue a backup of ${row.kind} ${row.mountPath} (${row.uuid}) now, following the stored schedule's settings: if it has "stop during backup", the containers stop while it runs. Re-run with --apply.`);
        return EXIT.ok;
    }
    let ack;
    try {
        ack = await audited(deps, {
            instanceUrl: ctx.target.instanceUrl, kind: ctx.target.kind, uuid: ctx.target.uuid, action: 'storage.backup.run', keysAffected: [row.uuid],
        }, () => withScope('write+deploy', () => ctx.client.runStorageBackup(row.uuid)));
    }
    catch (err) {
        if (err instanceof CoolifyNotFoundError && /schedule not found/i.test(err.serverMessage ?? '')) {
            throw new CoolifyNotFoundError('storage backup run: this storage has no backup schedule; create one with `storage backup set` first.', { serverMessage: err.serverMessage ?? '' });
        }
        throw err;
    }
    if (args.json)
        printJson({ ...report, dryRun: false, queued: true, message: ack.message, backup: ack.uuid ?? null });
    else
        print(`${ack.message} The Coolify API does not report how a storage backup went: check the dashboard (the resource's Storages → backups).`);
    return EXIT.ok;
}
