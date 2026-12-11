declare const COMMANDS: {
    readonly 'catalog gen': "catalog-gen";
    readonly 'catalog check': "catalog-check";
    readonly 'env diff': "env-diff";
    readonly 'env apply': "env-apply";
    readonly 'env list': "env-list";
    readonly 'env delete': "env-delete";
    readonly 'flag set': "flag-set";
    readonly deploy: "deploy";
    readonly 'config doctor': "config-doctor";
    readonly status: "status";
    readonly logs: "logs";
    readonly deployments: "deployments";
    readonly deployment: "deployment";
    readonly 'deployment cancel': "deployment-cancel";
    readonly 'compose get': "compose-get";
    readonly 'compose set': "compose-set";
    readonly 'instance info': "instance-info";
    readonly version: "instance-info";
    readonly 'instance upgrade': "instance-upgrade";
    readonly servers: "servers";
    readonly 'server get': "server-get";
    readonly 'server patch': "server-patch";
    readonly 'server reboot': "server-reboot";
    readonly 'proxy get': "proxy-get";
    readonly 'proxy set': "proxy-set";
    readonly 'proxy restart': "proxy-restart";
    readonly databases: "databases";
    readonly 'database get': "database-get";
    readonly 'database set': "database-set";
    readonly 'database backups': "database-backups";
    readonly 'database backup': "database-backup";
    readonly 'storage list': "storage-list";
    readonly 'storage add': "storage-add";
    readonly 'storage update': "storage-update";
    readonly 'storage delete': "storage-delete";
    readonly 'storage backup get': "storage-backup-get";
    readonly 'storage backup set': "storage-backup-set";
    readonly 'storage backup delete': "storage-backup-delete";
    readonly 'storage backup run': "storage-backup-run";
    readonly help: "help";
};
/** Every command as typed on the command line (`env diff`, `deploy`, …). */
export declare const COMMAND_NAMES: readonly string[];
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
    lines?: number;
    build: boolean;
    runtime: boolean;
    deployment?: string;
    wait: boolean;
    take?: number;
    skip?: number;
    instance?: string;
    server?: string;
    database?: string;
    backup?: string;
    force: boolean;
    latest: boolean;
    timeout?: number;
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
export declare function parseArgs(argv: string[]): ParsedArgs;
export {};
