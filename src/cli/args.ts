import { UsageError } from '../errors/index.js';

const COMMANDS = {
  'catalog gen': 'catalog-gen',
  'catalog check': 'catalog-check',
  'env diff': 'env-diff',
  'env apply': 'env-apply',
  'env list': 'env-list',
  'env delete': 'env-delete',
  'flag set': 'flag-set',
  deploy: 'deploy',
  'config doctor': 'config-doctor',
  status: 'status',
  logs: 'logs',
  deployments: 'deployments',
  deployment: 'deployment',
  'deployment cancel': 'deployment-cancel',
  'compose get': 'compose-get',
  'compose set': 'compose-set',
  'instance info': 'instance-info',
  version: 'instance-info',
  'instance upgrade': 'instance-upgrade',
  servers: 'servers',
  'server get': 'server-get',
  'server patch': 'server-patch',
  'server reboot': 'server-reboot',
  'proxy get': 'proxy-get',
  'proxy set': 'proxy-set',
  'proxy restart': 'proxy-restart',
  databases: 'databases',
  'database get': 'database-get',
  'database set': 'database-set',
  'database backups': 'database-backups',
  'database backup': 'database-backup',
  'storage list': 'storage-list',
  'storage add': 'storage-add',
  'storage update': 'storage-update',
  'storage delete': 'storage-delete',
  'storage backup get': 'storage-backup-get',
  'storage backup set': 'storage-backup-set',
  'storage backup delete': 'storage-backup-delete',
  'storage backup run': 'storage-backup-run',
  help: 'help',
} as const;

/** Every command as typed on the command line (`env diff`, `deploy`, …). */
export const COMMAND_NAMES: readonly string[] = Object.keys(COMMANDS);

export type Command = (typeof COMMANDS)[keyof typeof COMMANDS];

export interface ParsedArgs {
  command: Command;
  config: string;
  /** True when `--config` was passed (otherwise the default config names are looked up). */
  configExplicit?: boolean;
  app?: string;
  apply: boolean;
  yes: boolean;
  redeploy: boolean;
  restart: boolean;
  json: boolean;
  failOnDrift: boolean;
  set: Record<string, string>;
  fromFile?: string;
  // Observability / read-only flags
  lines?: number;
  build: boolean;
  runtime: boolean;
  deployment?: string; // deployment uuid for "deployment <uuid>" or logs --deployment
  wait: boolean;
  take?: number;
  skip?: number;
  // Coolify 4.5 control-plane flags
  instance?: string;
  server?: string;
  database?: string;
  backup?: string;
  force: boolean;
  latest: boolean;
  timeout?: number; // seconds
  keys: string[];
  preview: boolean;
  out?: string;
  images: string[];
  service?: string;
  timestamps: boolean;
  public?: boolean;
  publicPort?: number;
  running: boolean;
  /** `--version` / `-v`: print the harness version and the tested Coolify range. */
  version?: boolean;
  /** `--dry-run`: never mutate, even for `deploy` (which otherwise acts immediately). */
  dryRun?: boolean;
  /** `--fail-on-changes`: `env diff` exits 4 when the plan has creates or updates. */
  failOnChanges?: boolean;
  /** `--no-logs`: leave build logs out of deployment JSON (they are hundreds of kB each). */
  noLogs?: boolean;
  /** `--offline`: `config doctor` checks the config and tokens only, without calling Coolify. */
  offline?: boolean;
  /**
   * `--token-file FILE` (repeatable): dotenv files to read API tokens from; a variable set in the
   * real environment wins. (Not `--env-file`: Node claims that flag for itself, wherever it sits
   * on the command line.)
   */
  tokenFiles?: string[];
  // Env row flags for `env diff` / `env apply` / `flag set`, applied to every key of the call.
  /** `--runtime-only`: available to the running container only (is_runtime, not is_buildtime). */
  runtimeOnly?: boolean;
  /** `--build-only`: available to the build only (is_buildtime, not is_runtime). */
  buildOnly?: boolean;
  /** `--lock`: is_shown_once — the value can never be read back, by anyone. Permanent. */
  lock?: boolean;
  /** `--literal`: is_literal — `$OTHER` in the value is not expanded. */
  literal?: boolean;
  /** `--multiline`: is_multiline. */
  multiline?: boolean;
  // Storage commands
  /** `--mount PATH`: the container path of a storage (adds it, or selects it). */
  mount?: string;
  /** `--name NAME`: volume name (Coolify prefixes it with the resource uuid). */
  name?: string;
  /** `--host-path PATH`: bind this host directory instead of creating a Docker volume. */
  hostPath?: string;
  /** `--storage UUID`: select a storage by its uuid. */
  storage?: string;
  /** `--new-mount PATH`: `storage update`, the new container path. */
  newMount?: string;
  /** `--preview-suffix true|false`: `storage update`, the `-pr-N` suffix for preview deployments. */
  previewSuffix?: boolean;
  // Storage backup schedule (`storage backup set`)
  frequency?: string;
  /** `--s3 UUID`: also upload to this S3 storage. */
  s3?: string;
  keep?: number;
  keepDays?: number;
  keepS3?: number;
  keepDaysS3?: number;
  /** `--no-local`: keep backups on S3 only (needs --s3). */
  noLocal?: boolean;
  stopDuringBackup?: boolean;
  /** `--disabled`: store the schedule switched off. */
  disabled?: boolean;
  /** `--backup-timeout SEC`: 60–36000. */
  backupTimeout?: number;
}

/** Flags that consume the next token as their value (everything else is a boolean switch). */
const VALUE_FLAGS = new Set([
  '--config', '--app', '--from-file', '--set', '--lines', '--deployment', '--take', '--skip',
  '--instance', '--server', '--database', '--backup', '--timeout', '--key', '--out', '--image',
  '--service', '--public', '--public-port', '--token-file', '--env-file',
  '--mount', '--name', '--host-path', '--storage', '--new-mount', '--preview-suffix',
  '--frequency', '--s3', '--keep', '--keep-days', '--keep-s3', '--keep-days-s3', '--backup-timeout',
]);

/** Switches. Listed so `--tak=5` is an unknown flag, not "a flag that takes no value". */
const BOOLEAN_FLAGS = new Set([
  '--apply', '--yes', '--redeploy', '--restart', '--json', '--fail-on-drift', '--build', '--runtime',
  '--wait', '--force', '--latest', '--preview', '--timestamps', '--running', '--version', '--dry-run',
  '--fail-on-changes', '--no-logs', '--offline',
  '--runtime-only', '--build-only', '--lock', '--literal', '--multiline',
  '--no-local', '--stop-during-backup', '--disabled',
]);

/** Flags that say how to run, not what: allowed next to `--version`. */
const GLOBAL_FLAGS = new Set(['--json', '--config', '--token-file']);

const usage = (message: string): UsageError => new UsageError(message);
const own = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);
/** A flag NAME is vocabulary, but something very long after `--` is more likely a pasted value. */
const flagName = (tok: string): string => (/^--[a-z][a-z-]{0,30}$/.test(tok) ? tok : `<${tok.length}-character flag>`);

/**
 * A word the user typed is echoed back only when it is part of the command vocabulary. Anything
 * else may be a secret that slipped out of its flag (`--set KEY= value`): error text ends up in
 * logs and transcripts, so it is described, never quoted.
 */
const VOCABULARY = new Set(Object.keys(COMMANDS).flatMap((c) => [c, c.replaceAll(' ', '-'), c.replaceAll(' ', ':'), ...c.split(' ')]));
const show = (words: string[]): string =>
  words.map((w) => (VOCABULARY.has(w.toLowerCase()) ? w : `<${w.length}-character word>`)).join(' ');

/** Marks a value that came from `--flag=value`, so `--set K=--x` is not mistaken for a missing value. */
const EQ = '\u0000=';

/**
 * Split the argv into the command words and the flags, tolerating the forms agents actually type:
 * `--flag=value`, hyphen/colon command spellings (`env-diff`, `env:diff`), and flags placed before
 * the command (`--app x status`). `-h` / `--help` anywhere selects `help`.
 */
function normalize(argv: string[]): { words: string[]; flags: string[] } {
  // `--help` wins over everything else on the line, also over a flag that is missing its value.
  // `--json` still decides the format.
  const json = argv.includes('--json') ? ['--json'] : [];
  if (argv.some((t) => t === '-h' || t === '--help')) return { words: ['help'], flags: json };
  const tokens: string[] = [];
  for (const t of argv) {
    const eq = t.startsWith('--') ? t.indexOf('=') : -1;
    if (eq > 2) tokens.push(t.slice(0, eq), `${EQ}${t.slice(eq + 1)}`);
    else tokens.push(t);
  }
  const words: string[] = [];
  const flags: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (t === '-v') { flags.push('--version'); continue; }
    if (t.startsWith('--')) {
      flags.push(t);
      if (VALUE_FLAGS.has(t)) {
        const v = tokens[i + 1];
        // `--app --json`: the next token is another flag, so the value is missing — do not swallow it.
        if (v === undefined || (v.startsWith('--') && v !== '--')) throw usage(`Missing value for ${t}`);
        flags.push(v.startsWith(EQ) ? v.slice(EQ.length) : v);
        i += 1;
      } else if (tokens[i + 1]?.startsWith(EQ)) {
        throw usage(BOOLEAN_FLAGS.has(t) ? `${t} does not take a value` : `Unknown flag: ${flagName(t)}`);
      }
      continue;
    }
    words.push(t.startsWith(EQ) ? t.slice(EQ.length) : t);
  }
  // `--version` / `-v` stand alone — next to global flags at most (`--config`, `--token-file`,
  // `--json`: a wrapper script adds those). Beside a command or any other flag they are refused,
  // and nothing runs: `deploy --app x --version` used to deploy, and answering it with a version
  // line and exit 0 would let `env apply … --apply -v` ("verbose"?) pass for a write that never
  // happened.
  if (flags.includes('--version')) {
    let alone = words.length === 0;
    for (let k = 0; k < flags.length && alone; k += 1) {
      const flag = flags[k]!; // reason: k < flags.length
      if (flag === '--version') continue;
      if (!GLOBAL_FLAGS.has(flag)) alone = false;
      else if (VALUE_FLAGS.has(flag)) k += 1; // its value
    }
    if (!alone) throw usage('--version (-v) stands alone: `coolify-harness --version`. Nothing was run. (There is no verbose flag.)');
  }
  return { words, flags };
}

// storage-backup-get takes them too: it is not in the API, and says so whatever else is passed.
const STORAGE_SELECT: readonly Command[] = ['storage-update', 'storage-delete', 'storage-backup-set', 'storage-backup-delete', 'storage-backup-run', 'storage-backup-get'];
const BACKUP_SET: readonly Command[] = ['storage-backup-set'];
/** Each storage flag and the commands that read it. */
const STORAGE_FLAGS: ReadonlyArray<readonly [string, keyof ParsedArgs, readonly Command[]]> = [
  ['--mount', 'mount', ['storage-add', ...STORAGE_SELECT]],
  ['--storage', 'storage', STORAGE_SELECT],
  ['--name', 'name', ['storage-add', 'storage-update']],
  ['--host-path', 'hostPath', ['storage-add']],
  ['--new-mount', 'newMount', ['storage-update']],
  ['--preview-suffix', 'previewSuffix', ['storage-update']],
  ['--frequency', 'frequency', BACKUP_SET],
  ['--s3', 's3', BACKUP_SET],
  ['--keep', 'keep', BACKUP_SET],
  ['--keep-days', 'keepDays', BACKUP_SET],
  ['--keep-s3', 'keepS3', BACKUP_SET],
  ['--keep-days-s3', 'keepDaysS3', BACKUP_SET],
  ['--backup-timeout', 'backupTimeout', BACKUP_SET],
  ['--no-local', 'noLocal', BACKUP_SET],
  ['--stop-during-backup', 'stopDuringBackup', BACKUP_SET],
  ['--disabled', 'disabled', BACKUP_SET],
];

function resolveCommand(words: string[]): { command: Command; positionals: string[] } {
  if (words[0] === 'help') return { command: 'help', positionals: [] };
  // `env-diff`, `env:diff`, `storage-backup set`, `storage backup-set`: the first words may join
  // theirs with `-` or `:`. The longest command they spell wins; positionals are left as typed.
  let w = words;
  for (let k = Math.min(3, w.length); k >= 1; k -= 1) {
    const spelled = w.slice(0, k).flatMap((x) => x.split(/[-:]/));
    if (spelled.length > 1 && spelled.length <= 3 && Object.hasOwn(COMMANDS, spelled.join(' '))) {
      w = [...spelled, ...w.slice(k)];
      break;
    }
  }
  const three = own<Command>(COMMANDS, w.slice(0, 3).join(' '));
  if (three !== undefined && w.length >= 3) return { command: three, positionals: w.slice(3) };
  const two = own<Command>(COMMANDS, w.slice(0, 2).join(' '));
  if (two !== undefined) return { command: two, positionals: w.slice(2) };
  const one = w[0] ?? '';
  const single = own<Command>(COMMANDS, one);
  if (single !== undefined) return { command: single, positionals: w.slice(1) };
  if (w.length === 0) throw usage('No command given. Run `coolify-harness help`.');
  const typed = w.slice(0, 2).join(' ');
  const near = nearestCommand(typed) ?? nearestCommand(one);
  throw usage(`Unknown command: ${show(w)}.${near ? ` Did you mean \`${near}\`?` : ''} Run \`coolify-harness help\`.`);
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cur = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length]!;
}

/** Closest known command within a couple of typos, or the group's first command (`env` → `env list`). */
function nearestCommand(typed: string): string | undefined {
  if (typed === '') return undefined;
  const group = COMMAND_NAMES.filter((c) => c.startsWith(`${typed} `));
  if (group.length > 0) return group.join('`, `');
  let best: { name: string; d: number } | undefined;
  for (const name of COMMAND_NAMES) {
    const d = editDistance(typed, name);
    if (d <= 2 && (!best || d < best.d)) best = { name, d };
  }
  return best?.name;
}

/** Plain decimal digits only: `0x10`, `1e3` and an empty `--skip=` are not numbers here. */
function parseNumber(flag: string, v: string, min: number, max = 2 ** 31 - 1): number {
  const n = /^\d{1,10}$/.test(v) ? Number(v) : Number.NaN;
  if (!(n >= min && n <= max)) throw usage(`${flag} expects a whole number from ${min} to ${max}`);
  return n;
}

function parseBool(flag: string, v: string): boolean {
  if (/^(true|yes|on|1)$/i.test(v)) return true;
  if (/^(false|no|off|0)$/i.test(v)) return false;
  throw usage(`${flag} expects true or false`);
}

export function parseArgs(argv: string[]): ParsedArgs {
  const { words, flags } = normalize(argv);
  // `coolify-harness --version` has no command: it is its own (local) action, served by `help`.
  const versionOnly = words.length === 0 && flags.includes('--version');
  const { command, positionals } = versionOnly ? { command: 'help' as const, positionals: [] } : resolveCommand(words);
  const out: ParsedArgs = {
    command, config: 'coolify-harness.config.ts',
    apply: false, yes: false, redeploy: false, restart: false, json: false, failOnDrift: false, set: {},
    build: false, runtime: false, wait: false,
    force: false, latest: false, keys: [], preview: false, images: [], timestamps: false, running: false,
  };
  // "deployment <uuid>" / "deployment cancel <uuid>" take the uuid positionally.
  if (positionals.length > 0) {
    if ((command === 'deployment' || command === 'deployment-cancel') && positionals.length === 1) {
      out.deployment = positionals[0]!;
    } else {
      throw usage(`${positionals.length} unexpected argument(s) after the command (not echoed: they may be secret). Values belong to a flag, e.g. --app NAME, --set KEY=VALUE.`);
    }
  }
  for (let i = 0; i < flags.length; i += 1) {
    const tok = flags[i]!;
    const next = (): string => {
      const v = flags[i + 1];
      // `--app=` is a missing value too, not an empty name.
      if (v === undefined || v === '') throw usage(`Missing value for ${tok}`);
      i += 1;
      return v;
    };
    switch (tok) {
      case '--config': out.config = next(); out.configExplicit = true; break;
      case '--app': out.app = next(); break;
      case '--apply': out.apply = true; break;
      case '--yes': out.yes = true; break;
      case '--redeploy': out.redeploy = true; break;
      case '--restart': out.restart = true; break;
      case '--json': out.json = true; break;
      case '--fail-on-drift': out.failOnDrift = true; break;
      case '--from-file': out.fromFile = next(); break;
      case '--set': {
        const pair = next();
        const eq = pair.indexOf('=');
        // Never echo the argument: without an `=` the whole token may be a pasted secret.
        if (eq < 0) throw usage('--set expects KEY=VALUE (no `=` found)');
        if (eq === 0) throw usage('--set expects KEY=VALUE (the key is empty)');
        // Assigning it would set the object's prototype and silently drop the pair.
        if (pair.slice(0, eq) === '__proto__') throw usage('--set: __proto__ cannot be used as a variable name');
        out.set[pair.slice(0, eq)] = pair.slice(eq + 1);
        break;
      }
      case '--lines': out.lines = parseNumber(tok, next(), 1); break;
      case '--build': out.build = true; break;
      case '--runtime': out.runtime = true; break;
      case '--deployment': {
        const uuid = next();
        // `deployment cancel A --deployment B`: which one? Never guess on a mutation.
        if (out.deployment !== undefined && out.deployment !== uuid) throw usage('Two different deployment uuids were given (one after the command, one with --deployment); pass one');
        out.deployment = uuid;
        break;
      }
      case '--wait': out.wait = true; break;
      case '--take': out.take = parseNumber(tok, next(), 1); break;
      case '--skip': out.skip = parseNumber(tok, next(), 0); break;
      case '--instance': out.instance = next(); break;
      case '--server': out.server = next(); break;
      case '--database': out.database = next(); break;
      case '--backup': out.backup = next(); break;
      case '--force': out.force = true; break;
      case '--latest': out.latest = true; break;
      case '--timeout': out.timeout = parseNumber(tok, next(), 1); break;
      case '--key': out.keys.push(next()); break;
      case '--preview': out.preview = true; break;
      case '--out': out.out = next(); break;
      case '--image': out.images.push(next()); break;
      case '--service': out.service = next(); break;
      case '--timestamps': out.timestamps = true; break;
      case '--public': out.public = parseBool(tok, next()); break;
      case '--public-port': out.publicPort = parseNumber(tok, next(), 1024, 65535); break;
      case '--running': out.running = true; break;
      case '--version': out.version = true; break;
      case '--dry-run': out.dryRun = true; break;
      case '--fail-on-changes': out.failOnChanges = true; break;
      case '--no-logs': out.noLogs = true; break;
      case '--offline': out.offline = true; break;
      case '--token-file': (out.tokenFiles ??= []).push(next()); break;
      case '--runtime-only': out.runtimeOnly = true; break;
      case '--build-only': out.buildOnly = true; break;
      case '--lock': out.lock = true; break;
      case '--literal': out.literal = true; break;
      case '--multiline': out.multiline = true; break;
      case '--mount': out.mount = next(); break;
      case '--name': out.name = next(); break;
      case '--host-path': out.hostPath = next(); break;
      case '--storage': out.storage = next(); break;
      case '--new-mount': out.newMount = next(); break;
      case '--preview-suffix': out.previewSuffix = parseBool(tok, next()); break;
      case '--frequency': out.frequency = next(); break;
      case '--s3': out.s3 = next(); break;
      case '--keep': out.keep = parseNumber(tok, next(), 0, 10000); break;
      case '--keep-days': out.keepDays = parseNumber(tok, next(), 0); break;
      case '--keep-s3': out.keepS3 = parseNumber(tok, next(), 0, 10000); break;
      case '--keep-days-s3': out.keepDaysS3 = parseNumber(tok, next(), 0); break;
      case '--backup-timeout': out.backupTimeout = parseNumber(tok, next(), 60, 36000); break;
      case '--no-local': out.noLocal = true; break;
      case '--stop-during-backup': out.stopDuringBackup = true; break;
      case '--disabled': out.disabled = true; break;
      // Node claims `--env-file` for itself wherever it appears (it even exits 9 when the file is
      // missing, before this program starts), so the harness cannot offer a flag of that name.
      case '--env-file': throw usage('Unknown flag: --env-file (Node reserves that name). Use --token-file <file>.');
      default:
        throw usage(`Unknown flag: ${flagName(tok)}`);
    }
  }
  if (out.apply && out.dryRun) throw usage('--apply and --dry-run contradict each other; pass one');
  if (out.runtimeOnly && out.buildOnly) throw usage('--runtime-only and --build-only contradict each other; pass one (neither = available to both)');
  // A row flag on a command that does not write rows would be silently dropped: a `--lock` the
  // caller believes was applied.
  const envFlags = ([['--runtime-only', out.runtimeOnly], ['--build-only', out.buildOnly], ['--lock', out.lock], ['--literal', out.literal], ['--multiline', out.multiline]] as const)
    .filter(([, on]) => on === true).map(([f]) => f);
  if (envFlags.length > 0 && !['env-diff', 'env-apply', 'flag-set', 'help'].includes(command)) {
    throw usage(`${envFlags.join(', ')} only appl${envFlags.length > 1 ? 'y' : 'ies'} to env diff, env apply and flag set`);
  }
  // The same for the storage flags: `storage add --preview-suffix false` or `deploy --keep 3`
  // would otherwise be accepted and do nothing.
  const misplaced = STORAGE_FLAGS.filter(([, field, commands]) => out[field] !== undefined && command !== 'help' && !commands.includes(command));
  if (misplaced.length > 0) {
    const [flag, , commands] = misplaced[0]!;
    throw usage(`${flag} only applies to ${commands.map((c) => c.replaceAll('-', ' ')).join(', ')}`);
  }
  return out;
}
