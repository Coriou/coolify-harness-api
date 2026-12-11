import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../src/cli/args.js';
import {
  storageAdd, storageBackupDelete, storageBackupRun, storageBackupSet, storageDelete, storageList, storageUpdate,
  frequencyProblem,
} from '../src/cli/commands/storage.js';
import { notInApi } from '../src/cli/commands/instance.js';
import { errorToExitCode } from '../src/cli/exit.js';
import { CoolifyClient } from '../src/client/coolify.js';
import { StorageListSchema, parseOrContractError } from '../src/client/schemas.js';
import {
  defaultVolumeName, fullVolumeName, hostPathProblem, mountPathProblem, normalizeMountPath, storageRows,
} from '../src/client/storage.js';
import { noopLogger } from '../src/logging/index.js';
import {
  CoolifyFeatureNotSupportedError, CoolifyNotFoundError, InvalidInputError, StorageConflictError, UsageError,
} from '../src/errors/index.js';
import type { CmdDeps } from '../src/cli/deps.js';
import type { AuditRecord } from '../src/client/safe-write.js';
import type { ResolvedTarget } from '../src/config/schema.js';
import type { StorageList } from '../src/client/schemas.js';

// Storage payloads recorded from a live Coolify 4.7.10 (read-only GETs), sanitised. A file mount
// carries a planted `content` secret and the whole embedded resource: neither may be printed.
const fx = (name: string): unknown => JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/coolify/v4.7/${name}`, import.meta.url)), 'utf8'));
const PLANTED = /planted-file-mount-secret-value|fake-config_hash|fake-ssh_host_key/;

let out: string[];
let err: string[];
const realOut = process.stdout.write.bind(process.stdout);
const realErr = process.stderr.write.bind(process.stderr);
beforeEach(() => {
  out = []; err = [];
  process.stdout.write = ((c: string | Uint8Array) => { out.push(String(c)); return true; }) as typeof process.stdout.write;
  process.stderr.write = ((c: string | Uint8Array) => { err.push(String(c)); return true; }) as typeof process.stderr.write;
});
afterEach(() => { process.stdout.write = realOut; process.stderr.write = realErr; });
const stdout = (): string => out.join('');
const oneJson = (): Record<string, unknown> => JSON.parse(stdout()) as Record<string, unknown>;

const appTarget: ResolvedTarget = { instanceUrl: 'https://c.example', kind: 'application', uuid: 'app-1', token: 't' };
const svcTarget: ResolvedTarget = { ...appTarget, kind: 'service', uuid: 'svc-1' };
const dbTarget: ResolvedTarget = { ...appTarget, kind: 'database', uuid: 'db-1' };

const volume = (uuid: string, mount: string, name: string, over: Record<string, unknown> = {}) => ({
  id: 1, uuid, name, mount_path: mount, host_path: null, is_preview_suffix_enabled: true, ...over,
});
const dirMount = (uuid: string, mount: string, fsPath: string, over: Record<string, unknown> = {}) => ({
  id: 1, uuid, mount_path: mount, fs_path: fsPath, content: null, is_directory: true, is_host_file: false, is_based_on_git: false, ...over,
});
const list = (persistent: unknown[] = [], file: unknown[] = []): StorageList =>
  parseOrContractError(StorageListSchema, { persistent_storages: persistent, file_storages: file }, 'test');

function storageClient(lists: StorageList[], over: Record<string, unknown> = {}) {
  let i = 0;
  return {
    listStorages: vi.fn(async () => lists[Math.min(i++, lists.length - 1)]!),
    createStorage: vi.fn(async () => ({ uuid: 'new-1' })),
    updateStorage: vi.fn(async () => ({})),
    deleteStorage: vi.fn(async () => ({ message: 'Storage deleted.' })),
    setStorageBackup: vi.fn(async (_u: string, s: Record<string, unknown>) => ({ uuid: 'bk-1', message: 'Storage backup schedule created.', ...s })),
    deleteStorageBackup: vi.fn(async () => ({ message: 'Storage backup schedule and archives deleted.' })),
    runStorageBackup: vi.fn(async () => ({ message: 'Storage backup queued.', uuid: 'bk-1' })),
    get: vi.fn(async () => ({ uuid: 'app-1', name: 'web', build_pack: 'nixpacks' })),
    getService: vi.fn(async () => ({ uuid: 'svc-1', name: 's', applications: [{ uuid: 'sub-app', name: 'web' }], databases: [{ uuid: 'sub-db', name: 'postgres' }] })),
    ...over,
  };
}
function cmdDeps(client: Record<string, unknown>, target: ResolvedTarget = appTarget): { deps: CmdDeps; audits: AuditRecord[] } {
  const audits: AuditRecord[] = [];
  return {
    audits,
    deps: {
      resolveTargetFor: () => target,
      clientFactory: () => client as unknown as ReturnType<CmdDeps['clientFactory']>,
      actor: 'test',
      auditSink: async (r: AuditRecord) => { audits.push(r); },
      now: () => new Date('2026-12-11T00:00:00Z'),
    },
  };
}
const a = (...argv: string[]) => parseArgs([...argv, '--app', 'web']);
const mutations = (c: ReturnType<typeof storageClient>) => [c.createStorage, c.updateStorage, c.deleteStorage, c.setStorageBackup, c.deleteStorageBackup, c.runStorageBackup]
  .reduce((n, f) => n + f.mock.calls.length, 0);

describe('storage payloads (Coolify 4.7.10)', () => {
  it('parses the recorded application, service and database lists', () => {
    const app = parseOrContractError(StorageListSchema, fx('storages-application.json'), 'listStorages');
    expect([app.persistent_storages.length, app.file_storages.length]).toEqual([1, 1]);
    const svc = parseOrContractError(StorageListSchema, fx('storages-service.json'), 'listStorages');
    expect(svc.persistent_storages[0]!.resource_uuid).toMatch(/^fixture-resource-uuid/);
    expect(parseOrContractError(StorageListSchema, fx('storages-database.json'), 'listStorages').persistent_storages).toHaveLength(1);
  });

  it('projects rows without the file content or the embedded resource', () => {
    const rows = storageRows(parseOrContractError(StorageListSchema, fx('storages-application.json'), 'listStorages'));
    expect(rows.map((r) => r.kind)).toEqual(['volume', 'file']);
    expect(rows[1]!.contentLength).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(PLANTED);
    expect(JSON.stringify(rows)).not.toContain('"resource"');
  });

  it('a directory mount is a bind, a host file a host-file, a compose host_path on a volume row a bind', () => {
    const rows = storageRows(list(
      [volume('v1', '/data', 'app-1-data'), volume('v2', '/cfg', 'x', { host_path: '/srv/cfg' })],
      [dirMount('f1', '/up', '/srv/up'), dirMount('f2', '/etc/x.conf', '/etc/x.conf', { is_directory: false, is_host_file: true })],
    ));
    expect(rows.map((r) => [r.uuid, r.kind, r.apiType])).toEqual([
      ['v1', 'volume', 'persistent'], ['v2', 'bind', 'persistent'], ['f1', 'bind', 'file'], ['f2', 'host-file', 'file'],
    ]);
  });
});

describe('storage path and name helpers', () => {
  it('normalises mount paths the way Coolify stores them, minus a trailing slash', () => {
    expect(['/data', ' data ', '//data//', '/var//lib/app/'].map(normalizeMountPath)).toEqual(['/data', '/data', '/data', '/var/lib/app']);
  });
  it('refuses what Coolify refuses, without quoting the path', () => {
    expect(mountPathProblem('/')).toMatch(/root/);
    expect(mountPathProblem('/a/../b')).toMatch(/'\.\.'/);
    expect(mountPathProblem('/a;rm -rf')).toMatch(/refuses/);
    expect(mountPathProblem('/data$(id)')).not.toContain('id');
    expect(mountPathProblem('/data')).toBeUndefined();
    expect(hostPathProblem('~/x')).toMatch(/absolute/);
    expect(hostPathProblem('/srv/data')).toBeUndefined();
    expect(hostPathProblem('uploads')).toBeUndefined();
  });
  it('derives a volume name from the mount path and prefixes it once with the resource uuid', () => {
    expect(defaultVolumeName('/data')).toBe('data');
    expect(defaultVolumeName('/var/lib/app')).toBe('var-lib-app');
    expect(fullVolumeName('app-1', 'data')).toBe('app-1-data');
    expect(fullVolumeName('app-1', 'app-1-data')).toBe('app-1-data');
  });
  it('accepts cron expressions and Coolify\'s words as a frequency', () => {
    expect(frequencyProblem('0 3 * * *')).toBeUndefined();
    expect(frequencyProblem('daily')).toBeUndefined();
    expect(frequencyProblem('@weekly')).toBeUndefined();
    expect(frequencyProblem('every day')).toMatch(/cron/);
    expect(frequencyProblem('0 3 * *')).toMatch(/cron/);
  });
});

describe('CoolifyClient storage methods (wire shapes)', () => {
  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const client = (fetchImpl: ReturnType<typeof vi.fn>, target: ResolvedTarget = appTarget) =>
    new CoolifyClient(target, { fetchImpl: fetchImpl as never, logger: noopLogger(), maxRetries: 0, sleep: async () => {} });
  const sent = (f: ReturnType<typeof vi.fn>, n = 0) => {
    const [url, init] = f.mock.calls[n]! as [string, RequestInit];
    return { url, method: init.method, body: init.body ? JSON.parse(init.body as string) as unknown : undefined };
  };

  it('lists, creates, updates and deletes on the resource family of the target', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(json(200, fx('storages-database.json')))
      .mockResolvedValueOnce(json(201, volume('v1', '/data', 'db-1-data')))
      .mockResolvedValueOnce(json(200, volume('v1', '/data2', 'db-1-data')))
      .mockResolvedValueOnce(json(200, { message: 'Storage deleted.' }));
    const c = client(f, dbTarget);
    await c.listStorages();
    await c.createStorage({ type: 'persistent', name: 'data', mount_path: '/data' });
    await c.updateStorage({ uuid: 'v1', type: 'persistent', mount_path: '/data2' });
    await c.deleteStorage('v1');
    expect(f.mock.calls.map((_, i) => `${sent(f, i).method} ${sent(f, i).url}`)).toEqual([
      'GET https://c.example/api/v1/databases/db-1/storages',
      'POST https://c.example/api/v1/databases/db-1/storages',
      'PATCH https://c.example/api/v1/databases/db-1/storages',
      'DELETE https://c.example/api/v1/databases/db-1/storages/v1',
    ]);
    expect(sent(f, 1).body).toEqual({ type: 'persistent', name: 'data', mount_path: '/data' });
    expect(sent(f, 2).body).toEqual({ uuid: 'v1', type: 'persistent', mount_path: '/data2' });
  });

  it('refuses a field Coolify does not take, and resource_uuid on the wrong kind, before the wire', async () => {
    const f = vi.fn();
    await expect(client(f).createStorage({ type: 'persistent', name: 'x', mount_path: '/x', content: 'secret' } as never)).rejects.toBeInstanceOf(InvalidInputError);
    await expect(client(f).createStorage({ type: 'persistent', name: 'bad name', mount_path: '/x' })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(client(f).createStorage({ type: 'persistent', name: 'x', mount_path: '/x', resource_uuid: 'sub' })).rejects.toBeInstanceOf(CoolifyFeatureNotSupportedError);
    await expect(client(f, svcTarget).createStorage({ type: 'persistent', name: 'x', mount_path: '/x' })).rejects.toBeInstanceOf(CoolifyFeatureNotSupportedError);
    await expect(client(f).updateStorage({ uuid: 'f1', type: 'file', name: 'x' })).rejects.toBeInstanceOf(InvalidInputError);
    expect(f).not.toHaveBeenCalled();
  });

  it('backup schedule: PUT, DELETE and POST run on the storage', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(json(201, { uuid: 'bk-1', message: 'Storage backup schedule created.', frequency: 'daily', enabled: true, save_s3: false }))
      .mockResolvedValueOnce(json(200, { message: 'Storage backup schedule and archives deleted.' }))
      .mockResolvedValueOnce(json(200, { message: 'Storage backup queued.', uuid: 'bk-1' }));
    const c = client(f);
    expect((await c.setStorageBackup('v1', { frequency: 'daily' })).uuid).toBe('bk-1');
    await c.deleteStorageBackup('v1');
    expect((await c.runStorageBackup('v1')).message).toBe('Storage backup queued.');
    expect([0, 1, 2].map((i) => `${sent(f, i).method} ${sent(f, i).url}`)).toEqual([
      'PUT https://c.example/api/v1/applications/app-1/storages/v1/backups',
      'DELETE https://c.example/api/v1/applications/app-1/storages/v1/backups',
      'POST https://c.example/api/v1/applications/app-1/storages/v1/backups/run',
    ]);
    await expect(c.setStorageBackup('v1', { frequency: 'daily', timeout: 5 })).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe('storage list', () => {
  it('prints kinds, paths and names, never a file\'s content (text and --json)', async () => {
    const c = storageClient([parseOrContractError(StorageListSchema, fx('storages-application.json'), 'x')]);
    expect(await storageList(a('storage', 'list'), cmdDeps(c).deps)).toBe(0);
    expect(stdout()).toMatch(/^volume\s+\/fixture\/mount/m);
    expect(stdout()).toMatch(/content \d+ chars/);
    out = [];
    await storageList(a('storage', 'list', '--json'), cmdDeps(c).deps);
    const rows = JSON.parse(stdout()) as Array<Record<string, unknown>>;
    expect(rows.map((r) => r['kind'])).toEqual(['volume', 'file']);
    expect(stdout()).not.toMatch(PLANTED);
  });
});

describe('storage add', () => {
  it('dry-run by default: reads, prints the volume Coolify will create, sends nothing', async () => {
    const c = storageClient([list()]);
    const { deps, audits } = cmdDeps(c);
    expect(await storageAdd(a('storage', 'add', '--mount', '/data', '--json'), deps)).toBe(0);
    expect(mutations(c)).toBe(0);
    expect(audits).toHaveLength(0);
    expect(oneJson()).toMatchObject({ dryRun: true, action: 'create', storage: null, requiresForce: false, planned: { kind: 'volume', mountPath: '/data', name: 'app-1-data' } });
    expect(String(oneJson()['note'])).toMatch(/next deploy/);
  });

  it('--apply creates the volume (name without the prefix: Coolify adds it), audits, confirms', async () => {
    const c = storageClient([list(), list([volume('new-1', '/data', 'app-1-data')])]);
    const { deps, audits } = cmdDeps(c);
    expect(await storageAdd(a('storage', 'add', '--mount', '/data/', '--apply', '--json'), deps)).toBe(0);
    expect(c.createStorage).toHaveBeenCalledWith({ type: 'persistent', name: 'data', mount_path: '/data' });
    expect(oneJson()).toMatchObject({ dryRun: false, uuid: 'new-1', confirmed: true });
    expect(audits).toMatchObject([{ action: 'storage.create', keysAffected: ['/data'], outcome: 'success', options: { kind: 'volume' } }]);
  });

  it('a bind mount sends a directory file-storage with the host path', async () => {
    const c = storageClient([list(), list([], [dirMount('new-1', '/uploads', '/srv/up')])]);
    expect(await storageAdd(a('storage', 'add', '--mount', '/uploads', '--host-path', '/srv/up/', '--apply'), cmdDeps(c).deps)).toBe(0);
    expect(c.createStorage).toHaveBeenCalledWith({ type: 'file', is_directory: true, fs_path: '/srv/up', mount_path: '/uploads' });
    expect(stdout()).toMatch(/outside the resource's own directory/);
    expect(stdout()).toMatch(/Added \(new-1\) and confirmed/);
  });

  it('a host path inside the resource directory is not flagged as needing deploy', async () => {
    const c = storageClient([list()]);
    await storageAdd(a('storage', 'add', '--mount', '/uploads', '--host-path', '/data/coolify/applications/app-1/up'), cmdDeps(c).deps);
    expect(stdout()).not.toMatch(/outside/);
  });

  it('idempotent: the same volume already there is a no-op (exit 0, nothing sent), also with --apply', async () => {
    const c = storageClient([list([volume('v1', '/data', 'app-1-data')])]);
    expect(await storageAdd(a('storage', 'add', '--mount', '/data', '--apply'), cmdDeps(c).deps)).toBe(0);
    expect(await storageAdd(a('storage', 'add', '--mount', '/data', '--name', 'data', '--apply', '--json'), cmdDeps(c).deps)).toBe(0);
    expect(mutations(c)).toBe(0);
    expect(stdout()).toMatch(/unchanged: volume \/data is already there/);
    expect(out[out.length - 1]).toMatch(/"action": "none"/);
  });

  it('a --name copied from `storage list` (already prefixed) is sent without the prefix, once', async () => {
    const c = storageClient([list(), list([volume('new-1', '/data', 'app-1-data')])]);
    expect(await storageAdd(a('storage', 'add', '--mount', '/data', '--name', 'app-1-data', '--apply'), cmdDeps(c).deps)).toBe(0);
    expect(c.createStorage).toHaveBeenCalledWith({ type: 'persistent', name: 'data', mount_path: '/data' });
    expect(stdout()).toMatch(/confirmed/);
  });

  it('a relative host path matches the row Coolify stored inside the resource directory', async () => {
    const c = storageClient([list([], [dirMount('f1', '/up', '/data/coolify/applications/app-1/up')])]);
    expect(await storageAdd(a('storage', 'add', '--mount', '/up', '--host-path', 'up', '--apply'), cmdDeps(c).deps)).toBe(0);
    expect(mutations(c)).toBe(0);
    expect(stdout()).toMatch(/unchanged/);
  });

  it('a different storage at that mount path is a conflict (exit 2), never a second mount', async () => {
    const c = storageClient([list([volume('v1', '/data', 'app-1-other')], [dirMount('f1', '/up', '/srv/up')])]);
    const e1 = await storageAdd(a('storage', 'add', '--mount', '/data', '--name', 'data', '--apply'), cmdDeps(c).deps).catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(StorageConflictError);
    expect(errorToExitCode(e1)).toBe(2);
    expect((e1 as StorageConflictError).storageUuid).toBe('v1');
    const e2 = await storageAdd(a('storage', 'add', '--mount', '/up', '--host-path', '/srv/other', '--apply'), cmdDeps(c).deps).catch((e: unknown) => e);
    expect(e2).toBeInstanceOf(StorageConflictError);
    expect(mutations(c)).toBe(0);
  });

  it('refuses bad input before any request', async () => {
    const c = storageClient([list()]);
    for (const argv of [
      ['storage', 'add'],
      ['storage', 'add', '--mount', '/'],
      ['storage', 'add', '--mount', '/x', '--name', '-bad'],
      ['storage', 'add', '--mount', '/x', '--host-path', '/srv', '--name', 'n'],
      ['storage', 'add', '--mount', '/x', '--host-path', '~/x'],
    ]) {
      await expect(storageAdd(a(...argv), cmdDeps(c).deps)).rejects.toBeInstanceOf(UsageError);
    }
    expect(c.listStorages).not.toHaveBeenCalled();
  });

  it('a service needs the sub-resource: --service NAME, resolved to its uuid', async () => {
    const c = storageClient([list(), list([volume('n', '/data', 'sub-db-data', { resource_uuid: 'sub-db' })])]);
    await expect(storageAdd(a('storage', 'add', '--mount', '/data'), cmdDeps(c, svcTarget).deps)).rejects.toThrow(/--service <name> \(web, postgres\)/);
    // A volume on a service can never be renamed or deleted again: --apply needs --force.
    await expect(storageAdd(a('storage', 'add', '--mount', '/data', '--service', 'postgres', '--apply'), cmdDeps(c, svcTarget).deps)).rejects.toThrow(/never rename or delete this volume.*--force/);
    expect(mutations(c)).toBe(0);
    out = [];
    const c2 = storageClient([list(), list([volume('n', '/data', 'sub-db-data', { resource_uuid: 'sub-db' })])]);
    expect(await storageAdd(a('storage', 'add', '--mount', '/data', '--service', 'postgres', '--apply', '--force', '--json'), cmdDeps(c2, svcTarget).deps)).toBe(0);
    expect(c2.createStorage).toHaveBeenCalledWith({ type: 'persistent', name: 'data', mount_path: '/data', resource_uuid: 'sub-db' });
    expect(oneJson()).toMatchObject({ storage: 'new-1', planned: { name: 'sub-db-data', resourceUuid: 'sub-db' }, confirmed: true });
    expect(JSON.stringify(oneJson()['warnings'])).toMatch(/neither renamed nor deleted/);
  });

  it('a directory mount on a service needs no --force (Coolify keeps those editable)', async () => {
    const c = storageClient([list(), list([], [dirMount('new-1', '/up', '/data/coolify/services/svc-1/up', { resource_uuid: 'sub-app' })])]);
    expect(await storageAdd(a('storage', 'add', '--mount', '/up', '--host-path', 'up', '--service', 'web', '--apply'), cmdDeps(c, svcTarget).deps)).toBe(0);
    expect(c.createStorage).toHaveBeenCalledOnce();
    expect(stdout()).toMatch(/inside the resource's own directory.*deletes it on the server/);
  });

  it('a failed create is audited as a failure and thrown', async () => {
    const c = storageClient([list()], { createStorage: vi.fn(async () => { throw new Error('boom'); }) });
    const { deps, audits } = cmdDeps(c);
    await expect(storageAdd(a('storage', 'add', '--mount', '/data', '--apply'), deps)).rejects.toThrow('boom');
    expect(audits).toMatchObject([{ action: 'storage.create', outcome: 'failure' }]);
  });

  it('a failed re-read after the create is "not confirmed", not a failure', async () => {
    const c = storageClient([list()]);
    c.listStorages.mockResolvedValueOnce(list()).mockRejectedValueOnce(new Error('read failed'));
    expect(await storageAdd(a('storage', 'add', '--mount', '/data', '--apply', '--json'), cmdDeps(c).deps)).toBe(0);
    expect(oneJson()).toMatchObject({ confirmed: null, confirmError: 'read failed' });
  });
});

describe('storage update', () => {
  const rows = () => list([volume('v1', '/data', 'app-1-data'), volume('v2', '/cache', 'app-1-cache')]);

  it('moves a mount path: dry-run shows the change, --apply PATCHes uuid + type + field', async () => {
    const dry = storageClient([rows()]);
    expect(await storageUpdate(a('storage', 'update', '--mount', '/data', '--new-mount', '/var/data'), cmdDeps(dry).deps)).toBe(0);
    expect(stdout()).toMatch(/mount_path: \/data -> \/var\/data/);
    expect(mutations(dry)).toBe(0);
    out = [];
    const c = storageClient([rows(), list([volume('v1', '/var/data', 'app-1-data')])]);
    const { deps, audits } = cmdDeps(c);
    expect(await storageUpdate(a('storage', 'update', '--storage', 'v1', '--new-mount', '/var/data', '--apply', '--json'), deps)).toBe(0);
    expect(c.updateStorage).toHaveBeenCalledWith({ uuid: 'v1', type: 'persistent', mount_path: '/var/data' });
    expect(oneJson()).toMatchObject({ confirmed: true });
    expect(audits[0]).toMatchObject({ action: 'storage.update', keysAffected: ['v1'] });
  });

  it('renaming a volume mounts a new, empty one: refused without --force', async () => {
    const c = storageClient([rows()]);
    // The dry-run is a preview: it shows the rename and says --force will be needed.
    expect(await storageUpdate(a('storage', 'update', '--mount', '/data', '--name', 'data2'), cmdDeps(c).deps)).toBe(0);
    expect(stdout()).toMatch(/EMPTY|new, empty Docker volume/);
    expect(stdout()).toMatch(/--apply --force/);
    await expect(storageUpdate(a('storage', 'update', '--mount', '/data', '--name', 'data2', '--apply'), cmdDeps(c).deps)).rejects.toThrow(/EMPTY volume/);
    expect(mutations(c)).toBe(0);
    const c2 = storageClient([rows(), list([volume('v1', '/data', 'app-1-data2')])]);
    expect(await storageUpdate(a('storage', 'update', '--mount', '/data', '--name', 'data2', '--apply', '--force'), cmdDeps(c2).deps)).toBe(0);
    expect(c2.updateStorage).toHaveBeenCalledWith({ uuid: 'v1', type: 'persistent', name: 'app-1-data2' });
  });

  it('moving onto a taken mount path is a conflict; no change is "No changes."', async () => {
    const c = storageClient([rows()]);
    await expect(storageUpdate(a('storage', 'update', '--mount', '/data', '--new-mount', '/cache', '--apply'), cmdDeps(c).deps)).rejects.toBeInstanceOf(StorageConflictError);
    expect(await storageUpdate(a('storage', 'update', '--mount', '/data', '--new-mount', '/data/', '--apply'), cmdDeps(c).deps)).toBe(0);
    expect(stdout()).toMatch(/No changes/);
    expect(mutations(c)).toBe(0);
  });

  it('a compose-declared storage can only change its preview suffix', async () => {
    const c = storageClient([rows()], { get: vi.fn(async () => ({ uuid: 'app-1', name: 'x', build_pack: 'dockercompose' })) });
    await expect(storageUpdate(a('storage', 'update', '--mount', '/data', '--new-mount', '/x', '--apply'), cmdDeps(c).deps)).rejects.toBeInstanceOf(CoolifyFeatureNotSupportedError);
    expect(await storageUpdate(a('storage', 'update', '--mount', '/data', '--preview-suffix', 'false', '--apply'), cmdDeps(c).deps)).toBe(0);
    expect(c.updateStorage).toHaveBeenCalledWith({ uuid: 'v1', type: 'persistent', is_preview_suffix_enabled: false });
  });

  it('a directory mount of a service or compose app stays editable (Coolify only locks volumes)', async () => {
    const c = storageClient([list([], [dirMount('f1', '/up', '/srv/up', { resource_uuid: 'sub-app' })]), list([], [dirMount('f1', '/up2', '/srv/up', { resource_uuid: 'sub-app' })])]);
    expect(await storageUpdate(a('storage', 'update', '--storage', 'f1', '--new-mount', '/up2', '--apply'), cmdDeps(c, svcTarget).deps)).toBe(0);
    expect(c.updateStorage).toHaveBeenCalledWith({ uuid: 'f1', type: 'file', mount_path: '/up2' });
  });

  it('needs something to change and a storage that exists', async () => {
    const c = storageClient([rows()]);
    await expect(storageUpdate(a('storage', 'update', '--mount', '/data'), cmdDeps(c).deps)).rejects.toThrow(/nothing to change/);
    await expect(storageUpdate(a('storage', 'update', '--mount', '/nope', '--new-mount', '/x'), cmdDeps(c).deps)).rejects.toThrow(/nothing is mounted at \/nope/);
    await expect(storageUpdate(a('storage', 'update', '--mount', '/data', '--storage', 'v1', '--new-mount', '/x'), cmdDeps(c).deps)).rejects.toThrow(/not both/);
  });
});

describe('storage delete', () => {
  it('dry-run says what happens to the data; --apply deletes by uuid with the delete ability and confirms', async () => {
    const dry = storageClient([list([volume('v1', '/data', 'app-1-data')])]);
    expect(await storageDelete(a('storage', 'delete', '--mount', '/data'), cmdDeps(dry).deps)).toBe(0);
    expect(stdout()).toMatch(/Docker volume and its data stay on the server/);
    expect(mutations(dry)).toBe(0);
    const c = storageClient([list([volume('v1', '/data', 'app-1-data')]), list()]);
    const { deps, audits } = cmdDeps(c);
    out = [];
    expect(await storageDelete(a('storage', 'delete', '--mount', '/data', '--apply', '--json'), deps)).toBe(0);
    expect(c.deleteStorage).toHaveBeenCalledWith('v1');
    expect(oneJson()).toMatchObject({ dryRun: false, storage: 'v1', deleted: 'v1', confirmed: true });
    expect(audits[0]).toMatchObject({ action: 'storage.delete', keysAffected: ['v1'] });
  });

  it('a directory inside the resource directory: Coolify deletes it, so --apply needs --force', async () => {
    const inside = () => list([], [dirMount('f1', '/up', '/data/coolify/applications/app-1/up')]);
    const c = storageClient([inside(), inside(), inside(), list()]);
    await storageDelete(a('storage', 'delete', '--storage', 'f1'), cmdDeps(c).deps);
    expect(stdout()).toMatch(/DELETES \/data\/coolify\/applications\/app-1\/up on the server/);
    expect(stdout()).toMatch(/--apply --force/);
    await expect(storageDelete(a('storage', 'delete', '--storage', 'f1', '--apply'), cmdDeps(c).deps)).rejects.toThrow(/Add --force/);
    expect(mutations(c)).toBe(0);
    const { deps, audits } = cmdDeps(c);
    expect(await storageDelete(a('storage', 'delete', '--storage', 'f1', '--apply', '--force'), deps)).toBe(0);
    expect(c.deleteStorage).toHaveBeenCalledWith('f1');
    expect(audits[0]).toMatchObject({ options: { force: true } });
  });

  it('a path that only looks outside the resource directory (// or ., ..) still needs --force', async () => {
    for (const p of ['/data/coolify/applications//app-1/up', '/data/coolify/applications/app-1/./up', '/srv/../data/coolify/applications/app-1/up']) {
      const c = storageClient([list([], [dirMount('f1', '/up', p)])]);
      await expect(storageDelete(a('storage', 'delete', '--storage', 'f1', '--apply'), cmdDeps(c).deps)).rejects.toThrow(/Add --force/);
      expect(mutations(c)).toBe(0);
    }
  });

  it('a service directory under /data/coolify/applications/<uuid> (older compose parser) also needs --force, and may come back', async () => {
    const c = storageClient([list([], [dirMount('f1', '/up', '/data/coolify/applications/svc-1/up', { resource_uuid: 'sub-app' })])]);
    expect(await storageDelete(a('storage', 'delete', '--storage', 'f1', '--json'), cmdDeps(c, svcTarget).deps)).toBe(0);
    expect(oneJson()).toMatchObject({ storage: 'f1', destroysHostData: true, requiresForce: true });
    expect(JSON.stringify(oneJson()['warnings'])).toMatch(/re-creates it on the next deploy/);
    await expect(storageDelete(a('storage', 'delete', '--storage', 'f1', '--apply'), cmdDeps(c, svcTarget).deps)).rejects.toThrow(/Add --force/);
    expect(mutations(c)).toBe(0);
  });

  it('a directory outside the resource directory is left alone: no --force needed', async () => {
    const c = storageClient([list([], [dirMount('f1', '/up', '/srv/up')]), list()]);
    expect(await storageDelete(a('storage', 'delete', '--storage', 'f1', '--apply'), cmdDeps(c).deps)).toBe(0);
    expect(c.deleteStorage).toHaveBeenCalledWith('f1');
  });

  it('a service storage is refused before anything is sent (Coolify would 422)', async () => {
    const c = storageClient([list([volume('v1', '/data', 'sub-db-data', { resource_uuid: 'sub-db' })])]);
    await expect(storageDelete(a('storage', 'delete', '--mount', '/data', '--apply'), cmdDeps(c, svcTarget).deps)).rejects.toThrow(/compose set/);
    expect(mutations(c)).toBe(0);
  });

  it('two sub-resources with the same mount path: ambiguous, pick one', async () => {
    const c = storageClient([list([volume('v1', '/data', 'a', { resource_uuid: 'sub-app' }), volume('v2', '/data', 'b', { resource_uuid: 'sub-db' })])]);
    await expect(storageDelete(a('storage', 'delete', '--mount', '/data'), cmdDeps(c, svcTarget).deps)).rejects.toThrow(/2 storages are mounted at \/data/);
  });
});

describe('storage backup', () => {
  const rows = () => list([volume('v1', '/data', 'app-1-data')], [dirMount('f1', '/up', '/srv/up'), dirMount('f2', '/cfg.yml', '/x/cfg.yml', { is_directory: false })]);

  it('set: dry-run prints the whole schedule it would send and that it REPLACES the current one', async () => {
    const c = storageClient([rows()]);
    expect(await storageBackupSet(a('storage', 'backup', 'set', '--mount', '/data', '--frequency', '0 3 * * *', '--json'), cmdDeps(c).deps)).toBe(0);
    expect(mutations(c)).toBe(0);
    const doc = oneJson();
    expect(doc['schedule']).toEqual({
      frequency: '0 3 * * *', enabled: true, save_s3: false, disable_local_backup: false, stop_during_backup: false,
      retention_amount_locally: 7, retention_days_locally: 0, retention_amount_s3: 7, retention_days_s3: 0,
    });
    expect(JSON.stringify(doc['notes'])).toMatch(/REPLACES/);
    expect(JSON.stringify(doc['notes'])).toMatch(/retention_max_storage_\*.*S3 storages/);
  });

  it('set --apply: PUTs the schedule, audits, and confirms from Coolify\'s answer', async () => {
    const c = storageClient([rows()]);
    const { deps, audits } = cmdDeps(c);
    expect(await storageBackupSet(a('storage', 'backup', 'set', '--mount', '/data', '--frequency', 'daily', '--s3', 's3-1', '--keep', '14', '--keep-s3', '30', '--no-local', '--apply', '--json'), deps)).toBe(0);
    expect(c.setStorageBackup).toHaveBeenCalledWith('v1', expect.objectContaining({
      frequency: 'daily', save_s3: true, s3_storage_uuid: 's3-1', disable_local_backup: true, retention_amount_locally: 14, retention_amount_s3: 30,
    }));
    expect(oneJson()).toMatchObject({ dryRun: false, backup: 'bk-1', created: true, confirmed: true });
    expect(audits[0]).toMatchObject({ action: 'storage.backup.set', keysAffected: ['v1'], options: { frequency: 'daily', s3: true } });
  });

  it('set: replacing an existing schedule says so', async () => {
    const c = storageClient([rows()], { setStorageBackup: vi.fn(async (_u: string, s: Record<string, unknown>) => ({ uuid: 'bk-1', message: 'Storage backup schedule updated.', ...s })) });
    expect(await storageBackupSet(a('storage', 'backup', 'set', '--mount', '/data', '--frequency', 'daily', '--apply'), cmdDeps(c).deps)).toBe(0);
    expect(stdout()).toMatch(/already had a schedule: it was replaced/);
  });

  it('set: refuses a bad frequency, --no-local without --s3, and a file mount', async () => {
    const c = storageClient([rows()]);
    await expect(storageBackupSet(a('storage', 'backup', 'set', '--mount', '/data', '--frequency', 'nightly'), cmdDeps(c).deps)).rejects.toThrow(/cron/);
    await expect(storageBackupSet(a('storage', 'backup', 'set', '--mount', '/data', '--frequency', 'daily', '--no-local'), cmdDeps(c).deps)).rejects.toThrow(/needs --s3/);
    await expect(storageBackupSet(a('storage', 'backup', 'set', '--mount', '/cfg.yml', '--frequency', 'daily'), cmdDeps(c).deps)).rejects.toThrow(/only a volume or a directory mount/);
    expect(await storageBackupSet(a('storage', 'backup', 'set', '--mount', '/up', '--frequency', 'daily'), cmdDeps(c).deps)).toBe(0);
    expect(mutations(c)).toBe(0);
  });

  it('delete: dry-run warns that the archives go too; --apply needs --force', async () => {
    const c = storageClient([rows()]);
    expect(await storageBackupDelete(a('storage', 'backup', 'delete', '--mount', '/data'), cmdDeps(c).deps)).toBe(0);
    expect(stdout()).toMatch(/every backup archive/);
    await expect(storageBackupDelete(a('storage', 'backup', 'delete', '--mount', '/data', '--apply'), cmdDeps(c).deps)).rejects.toThrow(/--force/);
    expect(mutations(c)).toBe(0);
    out = [];
    const { deps, audits } = cmdDeps(c);
    expect(await storageBackupDelete(a('storage', 'backup', 'delete', '--mount', '/data', '--apply', '--force', '--json'), deps)).toBe(0);
    expect(c.deleteStorageBackup).toHaveBeenCalledWith('v1');
    expect(oneJson()).toMatchObject({ deleted: true });
    expect(audits[0]).toMatchObject({ action: 'storage.backup.delete', outcome: 'success' });
  });

  it('delete: no schedule (Coolify 404) is already the goal, exit 0', async () => {
    const c = storageClient([rows()], {
      deleteStorageBackup: vi.fn(async () => { throw new CoolifyNotFoundError('404', { serverMessage: 'Storage backup schedule not found.' }); }),
    });
    expect(await storageBackupDelete(a('storage', 'backup', 'delete', '--mount', '/data', '--apply', '--force', '--json'), cmdDeps(c).deps)).toBe(0);
    expect(oneJson()).toMatchObject({ deleted: false });
  });

  it('run: dry-run, then queues with write+deploy; no schedule says to set one', async () => {
    const c = storageClient([rows()]);
    expect(await storageBackupRun(a('storage', 'backup', 'run', '--mount', '/data'), cmdDeps(c).deps)).toBe(0);
    expect(stdout()).toMatch(/containers stop while it runs/);
    expect(mutations(c)).toBe(0);
    out = [];
    const { deps, audits } = cmdDeps(c);
    expect(await storageBackupRun(a('storage', 'backup', 'run', '--mount', '/data', '--apply', '--json'), deps)).toBe(0);
    expect(oneJson()).toMatchObject({ queued: true, backup: 'bk-1' });
    expect(audits[0]).toMatchObject({ action: 'storage.backup.run' });
    const none = storageClient([rows()], {
      runStorageBackup: vi.fn(async () => { throw new CoolifyNotFoundError('404', { serverMessage: 'Storage backup schedule not found.' }); }),
    });
    await expect(storageBackupRun(a('storage', 'backup', 'run', '--mount', '/data', '--apply'), cmdDeps(none).deps)).rejects.toThrow(/storage backup set/);
  });

  it('get: not in the Coolify API (exit 2, says where to look), with or without a storage named', async () => {
    const e = await notInApi(parseArgs(['storage', 'backup', 'get', '--app', 'web', '--storage', 'v1'])).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CoolifyFeatureNotSupportedError);
    expect(String((e as Error).message)).toMatch(/4\.7\.10/);
  });
});

describe('storage command line', () => {
  it('three-word commands, in every spelling agents type', () => {
    expect(parseArgs(['storage', 'backup', 'set', '--app', 'w']).command).toBe('storage-backup-set');
    expect(parseArgs(['storage-backup', 'run', '--app', 'w']).command).toBe('storage-backup-run');
    expect(parseArgs(['storage-backup-delete', '--app', 'w']).command).toBe('storage-backup-delete');
    expect(parseArgs(['storage:add', '--app', 'w']).command).toBe('storage-add');
    expect(parseArgs(['storage', 'backup-set', '--app', 'w']).command).toBe('storage-backup-set');
    expect(parseArgs(['storage', 'backup:run', '--app', 'w']).command).toBe('storage-backup-run');
    expect(() => parseArgs(['storage', 'backup', '--app', 'w'])).toThrow(/storage backup get`, `storage backup set/);
  });
  it('a storage flag on a command that does not read it is refused, not silently ignored', () => {
    expect(() => parseArgs(['deploy', '--app', 'w', '--keep', '3'])).toThrow(/--keep only applies to storage backup set/);
    expect(() => parseArgs(['storage', 'add', '--app', 'w', '--mount', '/x', '--preview-suffix', 'false'])).toThrow(/--preview-suffix only applies to storage update/);
    expect(() => parseArgs(['storage', 'list', '--app', 'w', '--mount', '/x'])).toThrow(/--mount only applies/);
    expect(parseArgs(['help', 'storage', '--keep', '3']).command).toBe('help');
  });

  it('a conflict reaches agents with its code and the uuid in the way (--json error document)', async () => {
    const { main } = await import('../src/cli/main.js');
    const config = fileURLToPath(new URL('./fixtures/config/basic.config.ts', import.meta.url));
    const saved = process.env['COOLIFY_PROD_TOKEN'];
    process.env['COOLIFY_PROD_TOKEN'] = 'fake-token';
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ persistent_storages: [volume('v9', '/data', 'abc-uuid-other')], file_storages: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const errs: string[] = [];
    const realErr = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((c: string | Uint8Array) => { errs.push(String(c)); return true; }) as typeof process.stderr.write;
    try {
      expect(await main(['storage', 'add', '--app', 'my-api', '--mount', '/data', '--name', 'data', '--apply', '--json', '--config', config])).toBe(2);
      expect(JSON.parse(errs.join(''))).toMatchObject({ error: { code: 'STORAGE_CONFLICT', exitCode: 2, storageUuid: 'v9' } });
      // Only reads were made: the conflict was found before any write.
      expect(fetchMock.mock.calls.map((c) => ((c as unknown[])[1] as RequestInit | undefined)?.method ?? 'GET')).toEqual(fetchMock.mock.calls.map(() => 'GET'));
    } finally {
      process.stderr.write = realErr;
      vi.unstubAllGlobals();
      if (saved === undefined) delete process.env['COOLIFY_PROD_TOKEN'];
      else process.env['COOLIFY_PROD_TOKEN'] = saved;
    }
  });

  it('parses the storage and schedule flags', () => {
    const p = parseArgs(['storage', 'backup', 'set', '--app', 'w', '--mount', '/data', '--frequency', '0 3 * * *', '--keep', '3', '--backup-timeout', '600', '--disabled']);
    expect([p.mount, p.frequency, p.keep, p.backupTimeout, p.disabled]).toEqual(['/data', '0 3 * * *', 3, 600, true]);
    expect(() => parseArgs(['storage', 'backup', 'set', '--backup-timeout', '30'])).toThrow(/60 to 36000/);
    expect(parseArgs(['storage', 'update', '--preview-suffix', 'no']).previewSuffix).toBe(false);
  });
});
