import type { EnvVar, EnvWriteItem } from './schemas.js';
import type { Logger } from '../logging/index.js';
import type { CoolifyClient } from './coolify.js';

// Only the flags Coolify accepts on the WRITE path. The legacy spelling `is_build_time` is
// absent (never accepted on writes); `is_buildtime` / `is_runtime` are read by the applications'
// bulk endpoint only (services and databases drop them). See EnvWriteItemSchema.
export interface EnvFlags {
  is_preview: boolean;
  is_literal: boolean;
  is_multiline: boolean;
  /** Locked: Coolify never returns the value again. Permanent — `false` does not unlock. */
  is_shown_once: boolean;
  /** Applications only. Available while building (Coolify's default for a new row: true). */
  is_buildtime?: boolean;
  /** Applications only. Available to the running container (Coolify's default for a new row: true). */
  is_runtime?: boolean;
}

/** A flag the plan sets on a key: `from` is the row's current value (null for a new row or an unknown one). */
export interface FlagChange {
  key: string;
  changes: Partial<Record<FlagName, { from: boolean | null; to: boolean }>>;
}

export type FlagName = 'is_literal' | 'is_multiline' | 'is_shown_once' | 'is_buildtime' | 'is_runtime';
const FLAG_NAMES: readonly FlagName[] = ['is_literal', 'is_multiline', 'is_shown_once', 'is_buildtime', 'is_runtime'];

export type EnvScope = 'production' | 'preview';

export interface DesiredEnv {
  values: Record<string, string>;
  flags?: Record<string, Partial<EnvFlags>>;
  /**
   * Which rows to compare and write. Coolify keeps production and preview-deployment rows of the
   * same key apart: a bulk item without `is_preview` updates or creates only the production row,
   * one with `is_preview: true` only the preview row. Default: 'production'.
   */
  scope?: EnvScope;
}

/** A key being written whose row in the OTHER scope holds a different value (left untouched). */
export interface OtherScopeDifference {
  key: string;
  scope: EnvScope;
}

export interface DuplicateKeyDrift {
  key: string;
  values: string[];
}

export interface LockedVarSkip {
  key: string;
  reason: string;
}

export interface PlanWarning {
  kind: string;
  message: string;
}

export interface EnvWritePlan {
  /** Scope the plan compares and writes (absent = production, for plans built by hand). */
  readonly scope?: EnvScope;
  /** Keys whose other-scope row differs from the desired value; reported, never written. */
  readonly otherScope?: OtherScopeDifference[];
  readonly creates: EnvWriteItem[];
  readonly updates: EnvWriteItem[];
  readonly unchanged: string[];
  readonly duplicateKeyDrift: DuplicateKeyDrift[];
  readonly lockedSkips: LockedVarSkip[];
  readonly warnings: PlanWarning[];
  /** Flags the write sets that differ from the rows' (creates: every flag asked for). */
  readonly flagChanges?: FlagChange[];
}

function groupByKey(current: EnvVar[]): Map<string, EnvVar[]> {
  const map = new Map<string, EnvVar[]>();
  for (const row of current) {
    const existing = map.get(row.key);
    if (existing) existing.push(row);
    else map.set(row.key, [row]);
  }
  return map;
}

const scopeOf = (row: EnvVar): EnvScope => (row.is_preview ? 'preview' : 'production');

/** What PHP's `trim()` removes (Coolify's side): space, tab, newline, CR, NUL, vertical tab. */
const PHP_TRIM_CODES = new Set([0x20, 0x09, 0x0a, 0x0d, 0x00, 0x0b]);
/** By index: a regex with `…+$` re-scans a long inner run of blanks from every position (quadratic). */
function phpTrim(v: string): string {
  let start = 0;
  let end = v.length;
  while (start < end && PHP_TRIM_CODES.has(v.charCodeAt(start))) start += 1;
  while (end > start && PHP_TRIM_CODES.has(v.charCodeAt(end - 1))) end -= 1;
  return start === 0 && end === v.length ? v : v.slice(start, end);
}

/**
 * Would Coolify store `desired` as `stored`? Coolify 4.7 trims a value on save unless its trimmed
 * form spans several lines (a PEM keeps its final newline); 4.5 trimmed everything. Comparing raw
 * made ` x ` an update on every run. A multi-line value is compared exactly: its edge whitespace
 * is real on 4.7 (on 4.5 such a value with a trailing newline never converges).
 */
const sameValue = (stored: string, desired: string): boolean => {
  if (stored === desired) return true;
  const trimmed = phpTrim(desired);
  return !trimmed.includes('\n') && phpTrim(stored) === trimmed;
};

/** A row whose value Coolify never returns: locked (`is_shown_once`), whatever the token can read. */
export const isLockedRow = (row: EnvVar): boolean => row.value_hidden === true && row.is_shown_once;

/**
 * The row's value of a flag, or null when Coolify did not send it. The build-time flag is read
 * from its canonical field (`is_build_time`, set from either spelling by the parser).
 */
export function rowFlag(row: EnvVar, flag: FlagName): boolean | null {
  const have: unknown = flag === 'is_buildtime' ? row.is_build_time : (row as unknown as Record<string, unknown>)[flag]; // reason: is_runtime is a passthrough field, not in the static type
  return typeof have === 'boolean' ? have : null;
}

/** Flags asked for that the row holds differently (or that the row does not report). */
function flagDiff(row: EnvVar | undefined, wanted: Partial<EnvFlags> | undefined): FlagChange['changes'] {
  const out: FlagChange['changes'] = {};
  if (!wanted) return out;
  for (const flag of FLAG_NAMES) {
    const to = wanted[flag];
    if (to === undefined) continue;
    const from = row ? rowFlag(row, flag) : null;
    // A lock is permanent: asking for `false` on a locked row changes nothing (Coolify keeps it).
    if (flag === 'is_shown_once' && from === true) continue;
    if (from !== to) out[flag] = { from, to };
  }
  return out;
}

/** True when the caller asked for a flag the row is known to hold differently. */
function flagsDiffer(row: EnvVar, wanted: Partial<EnvFlags> | undefined): boolean {
  return Object.values(flagDiff(row, wanted)).some((c) => c.from !== null);
}

/**
 * Build the bulk item for one key. On an UPDATE, flags the row has SET (`is_literal`,
 * `is_multiline`, a lock) are sent back explicitly: Coolify 4.5's bulk handler reset every flag
 * the request left out (a value-only update silently turned a multiline or literal variable into
 * a plain one, and unlocked a locked one). Coolify 4.7 keeps omitted flags, where sending them is
 * a no-op; a flag that is off needs nothing on either version. Flags passed in `desired.flags`
 * win, except that a lock is never lifted: Coolify 4.7 keeps it whatever is sent, while 4.5 would
 * unlock on `is_shown_once: false`. The harness treats a lock as permanent on every version, so
 * the plan and the write agree.
 */
function withFlags(key: string, value: string, desired: DesiredEnv, existing?: EnvVar): EnvWriteItem {
  const kept: Partial<EnvFlags> = {
    ...(existing?.is_literal ? { is_literal: true } : {}),
    ...(existing?.is_multiline ? { is_multiline: true } : {}),
    ...(existing?.is_shown_once ? { is_shown_once: true } : {}),
  };
  const item: EnvWriteItem = { key, value, ...kept, ...desired.flags?.[key], ...(existing?.is_shown_once ? { is_shown_once: true } : {}) };
  // Production items omit is_preview (Coolify defaults it to false); preview items must carry it.
  if (desired.scope === 'preview') return { ...item, is_preview: true };
  const { is_preview: _dropped, ...production } = item;
  return production;
}

export function planEnvWrite(current: EnvVar[], desired: DesiredEnv): EnvWritePlan {
  const scope = desired.scope ?? 'production';
  // Compare only rows of the scope being written: a preview row of the same key is a different
  // variable to Coolify, and folding it in made a correct production write look like a mismatch
  // forever (the bulk write never touches it).
  const byKey = groupByKey(current.filter((r) => scopeOf(r) === scope));
  const otherByKey = groupByKey(current.filter((r) => scopeOf(r) !== scope));
  const creates: EnvWriteItem[] = [];
  const updates: EnvWriteItem[] = [];
  const unchanged: string[] = [];
  const duplicateKeyDrift: DuplicateKeyDrift[] = [];
  const warnings: PlanWarning[] = [];

  // Surface ALL duplicate-key drift, write or not. Drift identity is (key, is_preview): a prod
  // row and a preview row may legitimately share a key with different values, so they are NOT
  // drift. Only two rows in the SAME scope with the same key but differing values are drift.
  // Rows whose value Coolify withheld are left out: an unknown value is not a different value.
  const byScopedKey = new Map<string, { key: string; values: string[] }>();
  for (const row of current) {
    if (row.value_hidden === true) continue;
    const id = `${row.is_preview ? 'preview' : 'prod'} ${row.key}`;
    const entry = byScopedKey.get(id);
    if (entry) entry.values.push(row.value);
    else byScopedKey.set(id, { key: row.key, values: [row.value] });
  }
  for (const { key, values } of byScopedKey.values()) {
    if (values.length > 1 && new Set(values).size > 1) {
      duplicateKeyDrift.push({ key, values });
    }
  }

  const otherScope: OtherScopeDifference[] = [];
  const flagChanges: FlagChange[] = [];
  const noteFlags = (key: string, row: EnvVar | undefined): void => {
    const changes = flagDiff(row, desired.flags?.[key]);
    if (Object.keys(changes).length > 0) flagChanges.push({ key, changes });
  };
  for (const [key, value] of Object.entries(desired.values)) {
    const other = otherByKey.get(key);
    if (value !== phpTrim(value) && !phpTrim(value).includes('\n')) {
      warnings.push({ kind: 'trimmed-value', message: `Key '${key}': the value has leading or trailing whitespace, which Coolify removes when it saves` });
    }
    if (other && other.some((r) => r.value_hidden !== true && !sameValue(r.value, value))) {
      otherScope.push({ key, scope: scope === 'production' ? 'preview' : 'production' });
    }
    const rows = byKey.get(key);
    const first = rows?.[0];
    if (!rows || !first) {
      creates.push(withFlags(key, value, desired));
      noteFlags(key, undefined);
      continue;
    }
    if (rows.length > 1) {
      warnings.push({
        kind: 'duplicate-key-repair',
        // Coolify's bulk handler updates `->where('key', …)->first()`: only ONE of the duplicate
        // rows changes, so confirmation will report a mismatch until the extras are deleted.
        message: `Key '${key}' has ${rows.length} ${scope} rows; the bulk write updates only one of them — remove the extras with \`env delete\` and re-apply`,
      });
    }
    if (rows.some(isLockedRow)) {
      warnings.push({
        kind: 'locked-value',
        message: `Key '${key}' is locked (shown once): Coolify never returns its value, so it cannot be compared and is rewritten`,
      });
      updates.push(withFlags(key, value, desired, first));
      noteFlags(key, first);
      continue;
    }
    if (rows.some((r) => r.value_hidden === true)) {
      warnings.push({
        kind: 'hidden-value',
        message: `Key '${key}': Coolify withheld the current value (the token lacks read:sensitive), so it is planned as an update without being compared`,
      });
      updates.push(withFlags(key, value, desired, first));
      noteFlags(key, first);
      continue;
    }
    // Every row already holds the desired value: nothing to write, however many rows there are.
    // (Duplicates with the same value used to be planned as an update on every run, so a diff
    // never came back clean.) A flag the caller asks for and the row lacks is still a change:
    // dropping it silently left a requested lock (`is_shown_once`) unapplied.
    if (rows.every((r) => sameValue(r.value, value)) && !rows.some((r) => flagsDiffer(r, desired.flags?.[key]))) {
      unchanged.push(key);
      continue;
    }
    updates.push(withFlags(key, value, desired, first));
    noteFlags(key, first);
  }

  return { scope, otherScope, creates, updates, unchanged, duplicateKeyDrift, lockedSkips: [], warnings, flagChanges };
}

export type AuditResourceKind = 'application' | 'service' | 'database' | 'server' | 'deployment';

export type AuditAction =
  | 'env.apply' | 'env.delete'
  | 'deploy' | 'restart'
  | 'compose.update'
  | 'proxy.configuration' | 'proxy.restart'
  | 'database.update' | 'database.backup'
  | 'deployment.cancel'
  | 'storage.create' | 'storage.update' | 'storage.delete'
  | 'storage.backup.set' | 'storage.backup.delete' | 'storage.backup.run';

export interface AuditRecord {
  ts: string;
  actor: string;
  instanceUrl: string;
  resourceKind: AuditResourceKind;
  resourceUuid: string;
  action: AuditAction;
  planSummary: { creates: number; updates: number; unchanged: number; duplicateKeyDrift: number };
  /** Env keys or field names touched — never their values. */
  keysAffected: string[];
  /** Non-secret switches of the call (e.g. force, latest, an image reference). Never env/compose values. */
  options?: Record<string, string | number | boolean>;
  outcome: 'success' | 'failure';
  error?: string;
}

export interface EnvWriteResult {
  applied: EnvWriteItem[];
  /** True when a re-read shows every written key holding its value in the written scope. */
  confirmed: boolean;
  audit: AuditRecord;
  /** Set when the write succeeded but the confirmation re-read failed (then `confirmed` is false). */
  confirmError?: string;
  /**
   * Keys confirmed WITHOUT their value: the row is locked (`is_shown_once`), so Coolify never
   * returns it. For them `confirmed` means the row exists in the written scope, is locked, and
   * holds every flag the write set — not that it holds the value sent.
   */
  valueUnverified?: string[];
}

export interface ApplyDeps {
  client: Pick<CoolifyClient, 'upsertEnvs' | 'listEnvs'>;
  logger: Logger;
  target: { instanceUrl: string; kind: AuditResourceKind; uuid: string };
  actor: string;
  writeAudit: (record: AuditRecord) => Promise<void>;
  now?: () => Date;
}

export const EMPTY_PLAN: EnvWritePlan = {
  creates: [], updates: [], unchanged: [], duplicateKeyDrift: [], lockedSkips: [], warnings: [],
};

export function buildAuditRecord(args: {
  now: Date;
  actor: string;
  target: ApplyDeps['target'];
  action: AuditRecord['action'];
  plan?: EnvWritePlan;
  keysAffected: string[];
  options?: Record<string, string | number | boolean>;
  outcome: AuditRecord['outcome'];
  error?: string;
}): AuditRecord {
  const plan = args.plan ?? EMPTY_PLAN;
  const base: AuditRecord = {
    ts: args.now.toISOString(),
    actor: args.actor,
    instanceUrl: args.target.instanceUrl,
    resourceKind: args.target.kind,
    resourceUuid: args.target.uuid,
    action: args.action,
    planSummary: {
      creates: plan.creates.length,
      updates: plan.updates.length,
      unchanged: plan.unchanged.length,
      duplicateKeyDrift: plan.duplicateKeyDrift.length,
    },
    keysAffected: args.keysAffected,
    ...(args.options !== undefined ? { options: args.options } : {}),
    outcome: args.outcome,
  };
  return args.error === undefined ? base : { ...base, error: args.error };
}

export async function applyEnvWrite(plan: EnvWritePlan, deps: ApplyDeps): Promise<EnvWriteResult> {
  const now = (deps.now ?? ((): Date => new Date()))();
  const items = [...plan.creates, ...plan.updates];
  const keysAffected = items.map((i) => i.key);

  if (items.length === 0) {
    const audit = buildAuditRecord({
      now, actor: deps.actor, target: deps.target, action: 'env.apply', plan, options: { scope: plan.scope ?? 'production' },
      keysAffected: [], outcome: 'success',
    });
    deps.logger.info('coolify.env.apply', { action: 'env.apply', keysAffected: [] });
    await deps.writeAudit(audit);
    return { applied: [], confirmed: true, audit };
  }

  const scope = plan.scope ?? 'production';
  // Which row flags the write sets (names, not values): a permanent lock must leave a trace.
  const flagNames = [...new Set(items.flatMap((i) => FLAG_NAMES.filter((f) => i[f] !== undefined).map((f) => `${f}=${String(i[f])}`)))];
  const options = { scope, ...(flagNames.length > 0 ? { flags: flagNames.join(',') } : {}) };
  try {
    await deps.client.upsertEnvs(items);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const audit = buildAuditRecord({
      now, actor: deps.actor, target: deps.target, action: 'env.apply', plan, options,
      keysAffected, outcome: 'failure', error: message,
    });
    deps.logger.error('coolify.env.apply.failed', { action: 'env.apply', keysAffected, error: message });
    await deps.writeAudit(audit);
    throw err;
  }

  // The write is done: record it NOW. The confirmation read below can fail, hang or be cut short
  // (a closed pipe, Ctrl-C) and the audit log must not miss a mutation that happened.
  const audit = buildAuditRecord({
    now, actor: deps.actor, target: deps.target, action: 'env.apply', plan, options,
    keysAffected, outcome: 'success',
  });
  await deps.writeAudit(audit);

  // A failing confirmation read must not turn the write into a "failed" one (an agent would retry
  // or roll back something that landed): report it as applied, not confirmed.
  let confirmed = false;
  let confirmError: string | undefined;
  const valueUnverified: string[] = [];
  try {
    const after = await deps.client.listEnvs();
    // Confirm against the written scope only, and require EVERY row of the key in that scope to
    // hold the value (a surviving duplicate is a real mismatch) and every flag the item set. A
    // locked row never returns its value, so for it only the row, its lock and its flags can be
    // confirmed: such keys are listed in `valueUnverified`. Any other unreadable value is not a
    // confirmation.
    const inScope = groupByKey(after.filter((e) => scopeOf(e) === scope));
    // Every key is checked (no early exit), so valueUnverified is complete even when one fails.
    const verdicts = items.map((i) => {
      const rows = inScope.get(i.key) ?? [];
      const ok = rows.length > 0 && rows.every((r) => (r.value_hidden === true ? isLockedRow(r) : sameValue(r.value, i.value)) && flagsHeld(r, i));
      if (ok && rows.some(isLockedRow)) valueUnverified.push(i.key);
      return ok;
    });
    confirmed = verdicts.every(Boolean);
  } catch (err) {
    confirmError = err instanceof Error ? err.message : String(err);
    deps.logger.warn('coolify.env.apply.unconfirmed', { action: 'env.apply', keysAffected, error: confirmError });
  }
  deps.logger.info('coolify.env.apply', { action: 'env.apply', keysAffected, confirmed });
  const unverified = valueUnverified.length > 0 ? { valueUnverified } : {};
  return confirmError === undefined
    ? { applied: items, confirmed, audit, ...unverified }
    : { applied: items, confirmed, audit, confirmError };
}

/**
 * Every flag the item sent is held by the row. A flag the row does not report (an older Coolify, a
 * service row without build/runtime columns) is not held against it; a lock asked to be lifted is
 * ignored (locks are permanent).
 */
function flagsHeld(row: EnvVar, item: EnvWriteItem): boolean {
  return FLAG_NAMES.every((flag) => {
    const want = item[flag];
    if (want === undefined || (flag === 'is_shown_once' && !want)) return true;
    const have = rowFlag(row, flag);
    return have === null || have === want;
  });
}
