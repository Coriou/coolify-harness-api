import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { parseArgs } from '../src/cli/args.js';
import { envApply, envDiff, requestedFlags } from '../src/cli/commands/env.js';
import { deployCmd } from '../src/cli/commands/deploy.js';
import { applyEnvWrite, planEnvWrite } from '../src/client/safe-write.js';
import { noopLogger } from '../src/logging/index.js';
import { CoolifyFeatureNotSupportedError, UsageError } from '../src/errors/index.js';
import { errorToExitCode } from '../src/cli/exit.js';
import type { EnvVar } from '../src/client/schemas.js';
import type { CmdDeps } from '../src/cli/deps.js';
import type { AuditRecord } from '../src/client/safe-write.js';
import type { ResolvedTarget } from '../src/config/schema.js';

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

/** A row as Coolify 4.7.10 lists it (is_runtime is a passthrough field). */
const row = (key: string, value: string, over: Partial<EnvVar> & { is_runtime?: boolean } = {}): EnvVar => ({
  uuid: `env-${key}`, key, value, value_hidden: false, value_null: false, is_preview: false,
  is_build_time: true, is_literal: false, is_multiline: false, is_shown_once: false, is_runtime: true, ...over,
} as EnvVar);
/** A locked row: Coolify omits its value for every token. */
const locked = (key: string, over: Record<string, unknown> = {}): EnvVar => row(key, '', { value_hidden: true, is_shown_once: true, ...over });

const RUNTIME_LOCK = { is_runtime: true, is_buildtime: false, is_shown_once: true } as const;

describe('env flags in the plan', () => {
  it('no flag: items carry no build/runtime field — the 0.5 behaviour', () => {
    const plan = planEnvWrite([row('A', 'old')], { values: { A: 'new', B: 'x' } });
    expect(plan.creates).toEqual([{ key: 'B', value: 'x' }]);
    expect(plan.updates).toEqual([{ key: 'A', value: 'new' }]);
    expect(plan.flagChanges).toEqual([]);
  });

  it('a new key gets every flag asked for, listed in flagChanges with from = null', () => {
    const plan = planEnvWrite([], { values: { S: 'v' }, flags: { S: RUNTIME_LOCK } });
    expect(plan.creates).toEqual([{ key: 'S', value: 'v', ...RUNTIME_LOCK }]);
    expect(plan.flagChanges).toEqual([{ key: 'S', changes: {
      is_runtime: { from: null, to: true }, is_buildtime: { from: null, to: false }, is_shown_once: { from: null, to: true },
    } }]);
  });

  it('same value, different flag: an update (it used to be "unchanged" for build/runtime)', () => {
    const plan = planEnvWrite([row('S', 'v')], { values: { S: 'v' }, flags: { S: { is_runtime: true, is_buildtime: false } } });
    expect(plan.unchanged).toEqual([]);
    expect(plan.updates).toEqual([{ key: 'S', value: 'v', is_runtime: true, is_buildtime: false }]);
    expect(plan.flagChanges).toEqual([{ key: 'S', changes: { is_buildtime: { from: true, to: false } } }]);
  });

  it('same value, flags already held: unchanged — the plan converges', () => {
    const plan = planEnvWrite([row('S', 'v', { is_build_time: false, is_runtime: true })], { values: { S: 'v' }, flags: { S: { is_runtime: true, is_buildtime: false } } });
    expect(plan.unchanged).toEqual(['S']);
    expect(plan.updates).toEqual([]);
  });

  it('a locked row is rewritten (its value cannot be compared), keeping its lock', () => {
    const plan = planEnvWrite([locked('S', { is_build_time: false })], { values: { S: 'v' }, flags: { S: RUNTIME_LOCK } });
    expect(plan.updates).toEqual([{ key: 'S', value: 'v', ...RUNTIME_LOCK }]);
    expect(plan.warnings.map((w) => w.kind)).toEqual(['locked-value']);
    // Already locked, already runtime-only: no flag changes, only the rewrite.
    expect(plan.flagChanges).toEqual([]);
  });

  it('a lock is permanent: asking for is_shown_once false on a locked row changes nothing, and is not sent', () => {
    const plan = planEnvWrite([locked('S')], { values: { S: 'v' }, flags: { S: { is_shown_once: false } } });
    expect(plan.flagChanges).toEqual([]);
    // Coolify 4.5 would unlock on `false`: the item keeps the lock, so the plan and the write agree.
    expect(plan.updates).toEqual([{ key: 'S', value: 'v', is_shown_once: true }]);
  });

  it('a row that does not report is_runtime (older Coolify) is not an update for that flag alone', () => {
    const old = { ...row('S', 'v') } as Record<string, unknown>;
    delete old['is_runtime'];
    const plan = planEnvWrite([old as unknown as EnvVar], { values: { S: 'v' }, flags: { S: { is_runtime: true } } });
    expect(plan.unchanged).toEqual(['S']);
  });
});

describe('confirming a write with flags', () => {
  const deps = (after: EnvVar[]) => {
    const audits: AuditRecord[] = [];
    return {
      audits,
      d: {
        client: { upsertEnvs: vi.fn(async () => []), listEnvs: vi.fn(async () => after) },
        logger: noopLogger(), target: { instanceUrl: 'https://c', kind: 'application' as const, uuid: 'app-1' }, actor: 't',
        writeAudit: async (r: AuditRecord) => { audits.push(r); },
      },
    };
  };

  it('a locked key is confirmed by row + lock + flags, and listed in valueUnverified', async () => {
    const plan = planEnvWrite([], { values: { S: 'secret-value' }, flags: { S: RUNTIME_LOCK } });
    const { d } = deps([locked('S', { is_build_time: false, is_runtime: true })]);
    const r = await applyEnvWrite(plan, d);
    expect([r.confirmed, r.valueUnverified]).toEqual([true, ['S']]);
  });

  it('a locked row WITHOUT the requested flags is not confirmed', async () => {
    const plan = planEnvWrite([], { values: { S: 'secret-value' }, flags: { S: RUNTIME_LOCK } });
    const { d } = deps([locked('S', { is_build_time: true, is_runtime: true })]);
    expect((await applyEnvWrite(plan, d)).confirmed).toBe(false);
  });

  it('a lock that did not take (row readable, not locked) is not confirmed', async () => {
    const plan = planEnvWrite([], { values: { S: 'v' }, flags: { S: { is_shown_once: true } } });
    const { d } = deps([row('S', 'v')]);
    const r = await applyEnvWrite(plan, d);
    expect(r.confirmed).toBe(false);
    expect(r.valueUnverified).toBeUndefined();
  });

  it('valueUnverified lists every locked key even when another key fails confirmation', async () => {
    const plan = planEnvWrite([], { values: { A: 'x', S: 'secret-value' }, flags: { A: RUNTIME_LOCK, S: RUNTIME_LOCK } });
    const { d } = deps([locked('S', { is_build_time: false, is_runtime: true })]);
    const r = await applyEnvWrite(plan, d);
    expect([r.confirmed, r.valueUnverified]).toEqual([false, ['S']]);
  });

  it('no row at all is not confirmed, locked or not', async () => {
    const plan = planEnvWrite([], { values: { S: 'v' }, flags: { S: RUNTIME_LOCK } });
    expect((await applyEnvWrite(plan, deps([]).d)).confirmed).toBe(false);
  });

  it('an unlocked key with its flags held is confirmed by value, with no valueUnverified', async () => {
    const plan = planEnvWrite([], { values: { S: 'v' }, flags: { S: { is_runtime: true, is_buildtime: false } } });
    const r = await applyEnvWrite(plan, deps([row('S', 'v', { is_build_time: false })]).d);
    expect([r.confirmed, r.valueUnverified]).toEqual([true, undefined]);
  });
});

describe('env apply / env diff with flags (CLI)', () => {
  const cmd = (client: Record<string, unknown>, target: ResolvedTarget = appTarget, files: Record<string, string> = {}) => {
    const audits: AuditRecord[] = [];
    const deps = {
      resolveTargetFor: () => target,
      clientFactory: () => client as unknown as ReturnType<CmdDeps['clientFactory']>,
      actor: 't', auditSink: async (r: AuditRecord) => { audits.push(r); },
      readFile: async (p: string) => files[p] ?? '',
    } as unknown as CmdDeps;
    return { deps, audits };
  };

  it('the flags apply to every key of the call (file and --set), dry-run sends nothing', async () => {
    const client = { listEnvs: vi.fn(async () => []), upsertEnvs: vi.fn() };
    const { deps } = cmd(client, appTarget, { 's.env': 'A=1\nB=2\n' });
    expect(await envApply(parseArgs(['env', 'apply', '--app', 'w', '--from-file', 's.env', '--set', 'C=3', '--runtime-only', '--lock', '--json']), deps)).toBe(0);
    expect(client.upsertEnvs).not.toHaveBeenCalled();
    const doc = oneJson() as { creates: Array<Record<string, unknown>>; dryRun: boolean };
    expect(doc.dryRun).toBe(true);
    expect(doc.creates.map((c) => [c['key'], c['is_runtime'], c['is_buildtime'], c['is_shown_once']])).toEqual([
      ['A', true, false, true], ['B', true, false, true], ['C', true, false, true],
    ]);
    expect(stdout()).not.toMatch(/"value": "[123]"/);
  });

  it('--apply writes the flags; a locked write reports valueUnverified', async () => {
    const after = [locked('API_KEY', { is_build_time: false, is_runtime: true })];
    const client = { listEnvs: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(after), upsertEnvs: vi.fn(async () => []) };
    const { deps, audits } = cmd(client, appTarget, { 's.env': 'API_KEY=sk_live_fixture\n' });
    // A new lock cannot be undone: --apply alone is refused before anything is sent.
    await expect(envApply(parseArgs(['env', 'apply', '--app', 'w', '--from-file', 's.env', '--runtime-only', '--lock', '--apply', '--json']), deps)).rejects.toThrow(/for good.*--force/);
    expect(client.upsertEnvs).not.toHaveBeenCalled();
    client.listEnvs.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce(after);
    expect(await envApply(parseArgs(['env', 'apply', '--app', 'w', '--from-file', 's.env', '--runtime-only', '--lock', '--apply', '--force', '--json']), deps)).toBe(0);
    expect(client.upsertEnvs).toHaveBeenCalledWith([{ key: 'API_KEY', value: 'sk_live_fixture', ...RUNTIME_LOCK }]);
    expect(oneJson()).toMatchObject({ dryRun: false, applied: ['API_KEY'], confirmed: true, valueUnverified: ['API_KEY'] });
    expect(stdout()).not.toContain('sk_live_fixture');
    expect(JSON.stringify(audits)).not.toContain('sk_live_fixture');
    // The audit names the flags written (a lock is permanent), never a value.
    expect(String(audits.at(-1)?.options?.['flags'])).toMatch(/is_shown_once=true/);
  });

  it('text: env diff shows the flag changes per key; apply says what a locked confirmation means', async () => {
    const client = { listEnvs: vi.fn(async () => [row('A', '1')]), upsertEnvs: vi.fn() };
    await envDiff(parseArgs(['env', 'diff', '--app', 'w', '--set', 'A=1', '--build-only', '--literal']), cmd(client).deps);
    expect(stdout()).toMatch(/flags: A: literal off→on, runtime on→off/);
    expect(stdout()).not.toMatch(/PERMANENT/);
    out = [];
    const c2 = { listEnvs: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([locked('K')]), upsertEnvs: vi.fn(async () => []) };
    await envApply(parseArgs(['env', 'apply', '--app', 'w', '--set', 'K=v', '--lock', '--apply', '--force']), cmd(c2).deps);
    expect(stdout()).toMatch(/locked \(value not readable, confirmed by row, lock and flags only\): K/);
  });

  it('the dry-run of a new lock says it is permanent; re-applying to keys already locked needs no --force', async () => {
    const fresh = { listEnvs: vi.fn(async () => [row('K', 'v')]), upsertEnvs: vi.fn() };
    await envDiff(parseArgs(['env', 'diff', '--app', 'w', '--set', 'K=v', '--lock']), cmd(fresh).deps);
    expect(stdout()).toMatch(/PERMANENT: --lock makes K unreadable for good/);
    out = [];
    await envApply(parseArgs(['env', 'apply', '--app', 'w', '--set', 'K=v', '--lock', '--json']), cmd(fresh).deps);
    expect(oneJson()).toMatchObject({ dryRun: true, requiresForce: true, newlyLocked: ['K'] });
    out = [];
    const done = [locked('K', { is_build_time: false, is_runtime: true })];
    const again = { listEnvs: vi.fn(async () => done), upsertEnvs: vi.fn(async () => []) };
    expect(await envApply(parseArgs(['env', 'apply', '--app', 'w', '--set', 'K=v2', '--runtime-only', '--lock', '--apply']), cmd(again).deps)).toBe(0);
    expect(again.upsertEnvs).toHaveBeenCalledOnce();
  });

  it('--runtime-only / --build-only on a service or database: exit 2 before any request', async () => {
    const client = { listEnvs: vi.fn(), upsertEnvs: vi.fn() };
    const e = await envApply(parseArgs(['env', 'apply', '--app', 'w', '--set', 'A=1', '--runtime-only']), cmd(client, svcTarget).deps).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CoolifyFeatureNotSupportedError);
    expect(errorToExitCode(e)).toBe(2);
    expect(client.listEnvs).not.toHaveBeenCalled();
    // --lock / --literal / --multiline exist on services and databases too.
    expect(requestedFlags(parseArgs(['env', 'apply', '--lock', '--literal', '--multiline']), svcTarget)).toEqual({ is_shown_once: true, is_literal: true, is_multiline: true });
  });

  it('flags are refused where they would be silently ignored, and contradict each other', () => {
    expect(() => parseArgs(['env', 'list', '--app', 'w', '--lock'])).toThrow(UsageError);
    expect(() => parseArgs(['deploy', '--app', 'w', '--runtime-only'])).toThrow(/only applies to env diff, env apply and flag set/);
    expect(() => parseArgs(['env', 'apply', '--runtime-only', '--build-only'])).toThrow(/contradict/);
    expect(parseArgs(['flag', 'set', '--app', 'w', '--set', 'A=1', '--lock']).lock).toBe(true);
    // A value that looks like a flag is a value, not a flag.
    expect(parseArgs(['env', 'delete', '--app', 'w', '--key=--lock']).lock).toBeUndefined();
  });
});

describe('Coolify 4.7.10: a skipped deploy names the deployment it skipped for', () => {
  it('--wait follows that uuid directly (no guessing from the deployment list)', async () => {
    const client = {
      deploy: vi.fn(async () => ({ message: 'Deployment already queued for this commit.', deploymentUuid: 'dep-existing' })),
      getDeployment: vi.fn(async () => ({ deployment_uuid: 'dep-existing', status: 'in_progress' })),
      listDeployments: vi.fn(async () => []),
      waitForDeployment: vi.fn(async (uuid: string) => ({ deployment_uuid: uuid, status: 'finished' })),
    };
    const deps = {
      resolveTargetFor: () => appTarget, clientFactory: () => client as unknown as ReturnType<CmdDeps['clientFactory']>,
      actor: 't', auditSink: async () => {},
    } as unknown as CmdDeps;
    expect(await deployCmd(parseArgs(['deploy', '--app', 'w', '--wait', '--json']), deps)).toBe(0);
    expect(client.waitForDeployment).toHaveBeenCalledWith('dep-existing', expect.anything());
    expect(client.listDeployments).not.toHaveBeenCalled();
  });
});
