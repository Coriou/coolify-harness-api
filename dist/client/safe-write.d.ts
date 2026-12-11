import type { EnvVar, EnvWriteItem } from './schemas.js';
import type { Logger } from '../logging/index.js';
import type { CoolifyClient } from './coolify.js';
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
    changes: Partial<Record<FlagName, {
        from: boolean | null;
        to: boolean;
    }>>;
}
export type FlagName = 'is_literal' | 'is_multiline' | 'is_shown_once' | 'is_buildtime' | 'is_runtime';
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
/** A row whose value Coolify never returns: locked (`is_shown_once`), whatever the token can read. */
export declare const isLockedRow: (row: EnvVar) => boolean;
/**
 * The row's value of a flag, or null when Coolify did not send it. The build-time flag is read
 * from its canonical field (`is_build_time`, set from either spelling by the parser).
 */
export declare function rowFlag(row: EnvVar, flag: FlagName): boolean | null;
export declare function planEnvWrite(current: EnvVar[], desired: DesiredEnv): EnvWritePlan;
export type AuditResourceKind = 'application' | 'service' | 'database' | 'server' | 'deployment';
export type AuditAction = 'env.apply' | 'env.delete' | 'deploy' | 'restart' | 'compose.update' | 'proxy.configuration' | 'proxy.restart' | 'database.update' | 'database.backup' | 'deployment.cancel' | 'storage.create' | 'storage.update' | 'storage.delete' | 'storage.backup.set' | 'storage.backup.delete' | 'storage.backup.run';
export interface AuditRecord {
    ts: string;
    actor: string;
    instanceUrl: string;
    resourceKind: AuditResourceKind;
    resourceUuid: string;
    action: AuditAction;
    planSummary: {
        creates: number;
        updates: number;
        unchanged: number;
        duplicateKeyDrift: number;
    };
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
    target: {
        instanceUrl: string;
        kind: AuditResourceKind;
        uuid: string;
    };
    actor: string;
    writeAudit: (record: AuditRecord) => Promise<void>;
    now?: () => Date;
}
export declare const EMPTY_PLAN: EnvWritePlan;
export declare function buildAuditRecord(args: {
    now: Date;
    actor: string;
    target: ApplyDeps['target'];
    action: AuditRecord['action'];
    plan?: EnvWritePlan;
    keysAffected: string[];
    options?: Record<string, string | number | boolean>;
    outcome: AuditRecord['outcome'];
    error?: string;
}): AuditRecord;
export declare function applyEnvWrite(plan: EnvWritePlan, deps: ApplyDeps): Promise<EnvWriteResult>;
