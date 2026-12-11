import type { StorageList } from './schemas.js';
/**
 * What a storage row mounts:
 * - `volume`: a Docker volume (`persistent` in Coolify's API);
 * - `bind`: a host directory (`file` with `is_directory`), or a host path a docker-compose declares
 *   on a volume row (`host_path`);
 * - `file`: a file whose content Coolify stores and writes on the server;
 * - `host-file`: an existing file on the host (`is_host_file`).
 */
export type StorageKind = 'volume' | 'bind' | 'file' | 'host-file';
/** One storage, without its content or the resource Coolify embeds: safe to print. */
export interface StorageRow {
    uuid: string;
    kind: StorageKind;
    /** Coolify's API `type`, needed to update the row. */
    apiType: 'persistent' | 'file';
    /** Full Docker volume name (volumes only). */
    name: string | null;
    mountPath: string;
    /** Host directory or file (binds and file mounts), else null. */
    hostPath: string | null;
    /** Sub-application or sub-database of a service; null for applications and databases. */
    resourceUuid: string | null;
    resourceType: string | null;
    previewSuffix: boolean | null;
    /** File mounts: the length of the stored content (never the content); null when withheld or not a file. */
    contentLength: number | null;
    /** Mounts Coolify keeps in sync with a git repository (file mounts of a compose application). */
    fromGit: boolean;
}
/** Coolify's VOLUME_NAME_PATTERN (unchanged from 4.5.0 to 4.7.10). */
export declare const VOLUME_NAME_RE: RegExp;
/** Project Coolify's storage list into printable rows (volumes first, then mounts; by mount path). */
export declare function storageRows(list: StorageList): StorageRow[];
/**
 * Coolify's own normal form of a mount path: trimmed, one leading `/`, no repeated `/`. A trailing
 * `/` is dropped too, so `/data/` and `/data` are recognised as the same mount.
 */
export declare function normalizeMountPath(path: string): string;
/** Why a container mount path would be refused, or undefined. Never quotes the path. */
export declare function mountPathProblem(path: string): string | undefined;
/** Why a host path for a bind mount would be refused, or undefined. Never quotes the path. */
export declare function hostPathProblem(path: string): string | undefined;
/**
 * The volume name the harness uses when none is given: the mount path's segments joined with `-`
 * (`/data` → `data`, `/var/lib/app` → `var-lib-app`), restricted to Coolify's volume-name
 * characters. Coolify stores it as `<resource uuid>-<name>`.
 */
export declare function defaultVolumeName(mountPath: string): string;
/** `<resource uuid>-<name>`, as Coolify stores a volume created through the API. Idempotent. */
export declare function fullVolumeName(resourceUuid: string, name: string): string;
/** Rows mounted at `mountPath` (normalised), for one sub-resource of a service when given. */
export declare function rowsAtMount(rows: readonly StorageRow[], mountPath: string, resourceUuid?: string): StorageRow[];
/** Volume rows and directory mounts can have a backup schedule; file mounts cannot (Coolify's rule). */
export declare const isBackupable: (row: StorageRow) => boolean;
