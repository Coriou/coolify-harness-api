import type { ParsedArgs } from '../args.js';
import type { ResolvedTarget } from '../../config/schema.js';
import { type CmdDeps } from '../deps.js';
/** Where Coolify keeps a resource's files on the server (its `*_configuration_dir()` + uuid). */
export declare function resourceDir(target: Pick<ResolvedTarget, 'kind' | 'uuid'>): string;
/** `storage list`: volumes and mounts, never a file's content. */
export declare function storageList(args: ParsedArgs, deps: CmdDeps): Promise<number>;
/**
 * `storage add`: a Docker volume (`--mount PATH [--name NAME]`) or a bind mount of a host
 * directory (`--mount PATH --host-path DIR`). Idempotent: the same storage already mounted there
 * is a no-op (exit 0); a different one is a conflict (exit 2), never a second mount.
 */
export declare function storageAdd(args: ParsedArgs, deps: CmdDeps): Promise<number>;
/**
 * `storage update`: `--name` (volumes), `--new-mount`, `--preview-suffix` of the storage named by
 * `--storage` / `--mount`. Renaming a volume points the mount at another, empty Docker volume:
 * it needs `--force`.
 */
export declare function storageUpdate(args: ParsedArgs, deps: CmdDeps): Promise<number>;
/**
 * `storage delete`: remove the storage named by `--storage` / `--mount`. Coolify refuses one that
 * has a backup schedule (`storage backup delete` first). A volume's data stays in its Docker
 * volume; a directory mount inside the resource's directory is deleted on the server.
 */
export declare function storageDelete(args: ParsedArgs, deps: CmdDeps): Promise<number>;
/** Coolify's accepted frequencies: a 5-field cron expression or one of its words. */
export declare function frequencyProblem(f: string): string | undefined;
/**
 * `storage backup set`: create or REPLACE the backup schedule of a volume / directory mount.
 * Coolify writes every field on each call and has no endpoint to read a schedule back, so the
 * flags describe the whole schedule: what is left out takes Coolify's default.
 */
export declare function storageBackupSet(args: ParsedArgs, deps: CmdDeps): Promise<number>;
/**
 * `storage backup delete`: delete the schedule AND every archive it made (local and S3). Needs
 * `--force` with `--apply`: the archives cannot be brought back.
 */
export declare function storageBackupDelete(args: ParsedArgs, deps: CmdDeps): Promise<number>;
/** `storage backup run`: queue a backup now. Nothing in the API reports how it went. */
export declare function storageBackupRun(args: ParsedArgs, deps: CmdDeps): Promise<number>;
