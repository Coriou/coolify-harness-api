import type { FileStorage, PersistentStorage, StorageList } from './schemas.js';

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
export const VOLUME_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

const fileKind = (f: FileStorage): StorageKind => (f.is_host_file ? 'host-file' : f.is_directory ? 'bind' : 'file');

/** Project Coolify's storage list into printable rows (volumes first, then mounts; by mount path). */
export function storageRows(list: StorageList): StorageRow[] {
  const volumes = list.persistent_storages.map((v: PersistentStorage): StorageRow => ({
    uuid: v.uuid,
    kind: v.host_path ? 'bind' : 'volume',
    apiType: 'persistent',
    name: v.name,
    mountPath: v.mount_path,
    hostPath: v.host_path ?? null,
    resourceUuid: v.resource_uuid ?? null,
    resourceType: v.resource_type ?? null,
    previewSuffix: v.is_preview_suffix_enabled ?? null,
    contentLength: null,
    fromGit: false,
  }));
  const files = list.file_storages.map((f: FileStorage): StorageRow => {
    const kind = fileKind(f);
    return {
      uuid: f.uuid,
      kind,
      apiType: 'file',
      name: null,
      mountPath: f.mount_path,
      hostPath: f.fs_path ?? null,
      resourceUuid: f.resource_uuid ?? null,
      resourceType: f.resource_type ?? null,
      previewSuffix: f.is_preview_suffix_enabled ?? null,
      contentLength: kind === 'file' && typeof f.content === 'string' ? f.content.length : null,
      fromGit: f.is_based_on_git === true,
    };
  });
  return [...volumes, ...files];
}

/**
 * Coolify's own normal form of a mount path: trimmed, one leading `/`, no repeated `/`. A trailing
 * `/` is dropped too, so `/data/` and `/data` are recognised as the same mount.
 */
export function normalizeMountPath(path: string): string {
  const p = `/${path.trim()}`.replace(/\/+/g, '/');
  return p.length > 1 ? p.replace(/\/$/, '') : p;
}

/** Characters Coolify refuses in a path (`validateShellSafePath`), plus NUL and the backslash. */
const UNSAFE_PATH = /[`|&;<>\n\r\t\0\\]|\$[({]/;

/** Why a container mount path would be refused, or undefined. Never quotes the path. */
export function mountPathProblem(path: string): string | undefined {
  const p = normalizeMountPath(path);
  if (path.trim() === '') return 'the mount path is empty';
  if (UNSAFE_PATH.test(path)) return 'the mount path holds a character Coolify refuses (` | & ; < > $( ${ \\ or a control character)';
  if (p.split('/').some((seg) => seg === '.' || seg === '..')) return "the mount path has a '.' or '..' segment";
  if (p === '/') return 'the root directory cannot be a mount path';
  return undefined;
}

/** Why a host path for a bind mount would be refused, or undefined. Never quotes the path. */
export function hostPathProblem(path: string): string | undefined {
  const p = path.trim();
  if (p === '') return 'the host path is empty';
  if (p.startsWith('~')) return 'use an absolute host path instead of ~';
  if (UNSAFE_PATH.test(p)) return 'the host path holds a character Coolify refuses (` | & ; < > $( ${ \\ or a control character)';
  if (p.split('/').some((seg) => seg === '.' || seg === '..')) return "the host path has a '.' or '..' segment";
  if (p.replace(/\/+/g, '/') === '/') return 'the root directory cannot be mounted';
  return undefined;
}

/**
 * The volume name the harness uses when none is given: the mount path's segments joined with `-`
 * (`/data` → `data`, `/var/lib/app` → `var-lib-app`), restricted to Coolify's volume-name
 * characters. Coolify stores it as `<resource uuid>-<name>`.
 */
export function defaultVolumeName(mountPath: string): string {
  const name = normalizeMountPath(mountPath).slice(1).replace(/\//g, '-').replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^[^a-zA-Z0-9]+/, '');
  return name === '' ? 'data' : name;
}

/** `<resource uuid>-<name>`, as Coolify stores a volume created through the API. Idempotent. */
export function fullVolumeName(resourceUuid: string, name: string): string {
  return name.startsWith(`${resourceUuid}-`) ? name : `${resourceUuid}-${name}`;
}

/** Rows mounted at `mountPath` (normalised), for one sub-resource of a service when given. */
export function rowsAtMount(rows: readonly StorageRow[], mountPath: string, resourceUuid?: string): StorageRow[] {
  const want = normalizeMountPath(mountPath);
  return rows.filter((r) => normalizeMountPath(r.mountPath) === want && (resourceUuid === undefined || r.resourceUuid === resourceUuid));
}

/** Volume rows and directory mounts can have a backup schedule; file mounts cannot (Coolify's rule). */
export const isBackupable = (row: StorageRow): boolean => row.apiType === 'persistent' || row.kind === 'bind';
