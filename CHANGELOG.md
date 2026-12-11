# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0] - 2026-12-11

Verified against **Coolify 4.7.10** (latest stable; live, read-only). Tested range:
**4.5.0 – 4.7.10**. What changed in Coolify, and what the storage endpoints really do:
`docs/coolify-api-coverage.md`.

### Upgrading from 0.5.x

Nothing to do for most scripts: no command, flag, `--json` field, exit code or export was removed
or renamed, and `env apply` without the new flags sends exactly what 0.5 sent. What can differ:

- **The `env apply` confirmation is stricter.** The re-read now also checks the flags the write
  carried over from the row (literal, multiline, lock), on every row of the key. Where two rows of
  one key disagree on those flags, `confirmed` can be `false` where 0.5 said `true`; the write
  itself is unchanged.
- **Outputs grow.** `env diff --json` / `env apply --json` plans gain `flagChanges`, and
  `env apply --json` may carry `valueUnverified`. The text output of `env apply` gains a
  `locked (value not readable …)` line when it wrote a locked key.
- The new flags are accepted only by the commands that read them (`--lock` and the other row
  flags by `env diff`, `env apply` and `flag set`; each storage flag by its storage command).
  Anywhere else they are a usage error (exit 2), as unknown flags were in 0.5.

### Added
- **Persistent storage** for applications, services and standalone databases:
  `storage list`, `storage add` (a Docker volume — `--mount /data`, named after the path unless
  `--name` — or a bind mount of a host directory with `--host-path`), `storage update`
  (`--new-mount`, `--name` with `--force`, `--preview-suffix`) and `storage delete` (`--force`
  for a directory Coolify deletes on the server), selected by
  `--mount PATH` or `--storage UUID` (`--service NAME` for a service's sub-resource). Dry-run
  unless `--apply`, audited, confirmed by a re-read, and every output says that the change takes
  effect on the next deploy.
  - `storage add` is idempotent: the same storage already at the path is a no-op (exit 0,
    `"action": "none"`); a different one is a conflict (exit 2, `STORAGE_CONFLICT`), never a
    second mount (Coolify itself would create one).
  - Refused before anything is sent, with the reason: moving, renaming or deleting a Docker
    volume of a service or a docker-compose application (Coolify treats those as declared by the
    compose file; their directory and file mounts stay editable).
  - Needs `--force` with `--apply`, and says why in the dry-run: renaming a volume (the mount
    points at a new, empty volume), deleting a directory mount inside the resource's directory
    (Coolify deletes it on the server; the path is normalised as Coolify does before deciding),
    and adding a volume to a service or a docker-compose application (it could never be renamed
    or deleted through the API afterwards). For a service, `/data/coolify/applications/<uuid>`
    counts as its directory too (Coolify's older compose parser keeps files there).
  - A file mount's content is never printed, nor the resource Coolify embeds in each file row.
- **Storage backups** (Coolify 4.5+): `storage backup set` (cron or `daily`/`hourly`/…, retention
  `--keep`/`--keep-days`, S3 with `--s3` / `--keep-s3` / `--keep-days-s3` / `--no-local`,
  `--stop-during-backup`, `--disabled`, `--backup-timeout`), `storage backup delete` and
  `storage backup run`. Checked against the 4.7.10 controllers: they work, but they are
  write-only, so the harness says so instead of hiding it — `set` **replaces** the whole schedule
  (what it omits returns to Coolify's default, including the size caps and extra S3 storages it
  does not offer) and prints exactly what it sends, then says when it replaced an existing one; `delete` also
  deletes every archive, locally and on S3, and needs `--force` with `--apply`; `run` cannot be
  followed. `storage backup get` exits 2 and points at the dashboard: there is no read endpoint.
- **Env row flags** on `env diff`, `env apply` and `flag set`, for every key of the call:
  `--runtime-only` / `--build-only` (applications; `is_runtime` / `is_buildtime`), `--lock`
  (`is_shown_once`: never readable again, permanent), `--literal`, `--multiline`. A key whose value
  matches but whose flags differ is an update; the plan lists the changes (`flags: KEY: …`,
  `flagChanges`). The confirmation re-read now checks the flags too.
  - **Locking a key for the first time needs `--force`** with `--apply`, and the plan prints a
    `PERMANENT:` line naming the keys. Re-applying to keys that are already locked needs nothing
    more. The harness never sends an unlock: Coolify 4.7 ignores one, but 4.5 would honour it,
    and the plan treats a lock as permanent on every version.
  - The `env.apply` audit record names the row flags written (`flags: is_shown_once=true,…`),
    never a value.
- **Locked values are confirmed without their value**: Coolify never returns one, so a locked key
  counts as confirmed when its row exists in the written scope, is locked and holds every flag
  the write set. Such keys are listed in `valueUnverified` (and on a `locked (value not readable
  …)` line).
- Library: `CoolifyClient.listStorages / createStorage / updateStorage / deleteStorage /
  setStorageBackup / deleteStorageBackup / runStorageBackup`, the storage schemas and types,
  `storageRows()` and the path helpers, `StorageConflictError`, and `EnvFlags` gains optional
  `is_buildtime` / `is_runtime` (`FlagChange`, `FlagName` exported). `EnvWriteResult` gains
  `valueUnverified`, `EnvWritePlan` gains `flagChanges`.
- `--json` error documents carry `storageUuid` for `STORAGE_CONFLICT` (the storage in the way).
  Dry-run documents say whether `--apply` needs `--force` (`requiresForce`; `env apply` also
  lists `newlyLocked`).
- Multi-word commands accept `-` and `:` between any of their words (`storage backup-set`,
  `storage-backup run`, `storage:add`).
- Storage payload fixtures recorded on 4.7.10 (sanitised), with a planted file-mount secret the
  tests check never reaches the output.

### Changed
- `TESTED_COOLIFY` is 4.5.0 – 4.7.10. Between 4.7.5 and 4.7.10 the API routes, methods and
  abilities are unchanged. Coolify now names the deployment a skipped deploy refers to, which
  `deploy --wait` follows directly, and answers a full deployment queue with 429 instead of a
  "queued" uuid that does not exist.
- "Not in the Coolify API" messages now say "checked up to 4.7.10".

[0.6.0]: https://github.com/Coriou/coolify-harness-api/compare/v0.5.0...v0.6.0

## [0.5.0] - 2026-11-16

Verified against **Coolify 4.7.5** (latest stable; two live instances, read-only). Tested range:
**4.5.0 – 4.7.5**. What changed in Coolify and what the API still cannot do:
`docs/coolify-api-coverage.md`.

### Upgrading from 0.4.x

No command or flag was removed. The config file is unchanged, with one condition: the instance
`url` must be the final address (redirects are no longer followed). Check these:

- **`env delete` on Coolify ≥ 4.7 needs a token with the `delete` ability** (a Coolify change).
- **`config doctor` now calls Coolify** (`GET /version`) and exits non-zero when a token is set
  but rejected (5), the instance cannot be reached or is not a Coolify (1), or no token is set at
  all (5). `--offline` does the local check only; it too exits 5 when the instance or target
  named on the command line has no token, and a config whose target points at an unknown
  instance is exit 2 (both were exit 0).
- **The instance `url` must not redirect** (http → https, another host): the request fails and
  says so. Put the final URL in the config.
- **`deploy --wait` can now end with exit 7 or 8 where it ended with 0**: when Coolify skips the
  request because that commit is already queued or building, the wait reports on that deployment
  instead of returning at once (exit 1 when it cannot tell which one, 5 without `read`).
- **A plain `deploy` of an application makes one more request** (`GET /deployments/{uuid}`, at
  most 10 s, needs `read`; without it the check is skipped) and exits 1 with `DEPLOY_NOT_QUEUED`
  when Coolify answered "queued" for a deployment it does not have.
- `env delete --key` refuses a value holding `=` or a blank (it is not a name), and a key that
  was not found is echoed (text and `notFound` in the JSON) only when it reads like a variable
  name: otherwise it is `<N-character key>`. An unreadable `--from-file` / `--token-file` path
  is described the same way when it does not read like a path.
- A `deploy` interrupted (Ctrl-C, SIGTERM) while it checks or waits exits 130 with its document;
  a deploy Coolify did not queue leaves two audit records (the request, then its failure).
- **`flag set --redeploy` without `--apply` no longer deploys**, and `flag set` without `--set` /
  `--from-file` is a usage error (it was a bare deploy with `--redeploy --apply`).
- `--preview` on a service or a database is exit 2 (it wrote the production row); `--take 0` and
  numbers that are not plain digits are exit 2.
- A request now times out after 30 s (it could hang for ever); an unterminated quote in a
  `--from-file` is exit 2.
- **`--from-file` strips the quotes around a value.** The first `env diff --from-file` after
  upgrading lists the keys 0.4 wrote *with* their quotes as updates; applying fixes them.
- **Variable names are validated** (letters, digits, `_`, `.`): a bad name is exit 2 before any
  request, instead of a half-applied write.
- `compose get` / `compose set` need `read:sensitive` (they printed an empty document without it),
  and so does `env delete` on a service or a docker-compose application (it reads the compose to
  check the key is not referenced; `--force` skips the check).
- `database set --public true` on a database that has no port stored is exit 2: add `--public-port`.
- `compose set`, `proxy set`, `database set`, `env apply` `--json`: `confirmed` may be `null` (the
  re-read failed). `compose set --from-file` / `proxy set --from-file` refuse a file without a
  top-level `services:`; `proxy set` refuses `--image` together with `--from-file` (the image was
  silently dropped).
- `env diff --json` / `env apply --json`: every `value` is redacted (they were printed in clear).
- If you parse `env apply --json` / `flag set --json`: it is now ONE document (plan + `dryRun`,
  `applied`, `confirmed`); it used to be JSON followed by prose. With `--redeploy` the deploy
  acknowledgement is its `deploy` field, not a second document.
- `status` / `logs --build`: the latest deployment is the latest **production** one (a
  pull-request preview on top of the list is skipped).
- Library: invalid input raises `InvalidInputError`, not a `ZodError`; `DEFAULT_LATEST_TAKE` is 1.
  Network failures are `CoolifyNetworkError` (not the runtime's `TypeError`). `applyEnvWrite`
  returns `{ confirmed: false, confirmError }` when the re-read fails (it threw). `upsertEnvs`
  refuses `is_preview` items on a service or database, and a key with edge whitespace.
  `waitForDeployment` defaults changed: the interval grows from 2 s to 5 s, 5 failed polls are
  tolerated (was 3), a 4xx is fatal at once, and NaN or negative `timeoutMs` / `intervalMs` /
  `pollGraceMs` / `maxConsecutiveErrors` throw a `RangeError`; `getLatestDeployment` prefers a
  production row.

### Security
- **`env diff --json` and `env apply --json` printed env values in clear**: the desired values
  (`creates[].value`, `updates[].value`) and, on a key with duplicate rows, the LIVE values
  (`duplicateKeyDrift[].values`). Every value in a plan is now `[REDACTED] (N chars)`. Human
  output was never affected.
- **Redaction bypasses closed.** A compose with Windows line endings (CRLF) was not redacted at
  all. Also now covered: quoted keys and JSON-style compose, flow mappings, a list at the indent
  of `environment:`, anchors, values spanning lines (block scalars with indicators, a value on the
  next line, multi-line quoted scalars), PEM blocks, every value under `environment:` whatever the
  key case, `command:` / `entrypoint:` / `test:` and Dockerfile `RUN` / `ENV` / `ARG` (flags such as
  `--requirepass x`, `-a x`, `-pSECRET`, `-u user:pass`, header values, `export token=…`),
  `requirepass` / `http_Passwd` style directives in `*_conf` documents, Traefik / Caddy auth
  labels, URL passwords after an empty user or containing `@`, `?password=` query parameters,
  token-only URLs, `Bearer` tokens in Coolify's own format, and everything nested under a
  sensitive key. The compose diff redacts each document as a whole.
- The API token can no longer reach an error message: a token with a line break is refused
  without being quoted, and the runtime's own message is scrubbed.
- Redirects are not followed, so a token or a request body never travels to another address.
- A `--set` argument without `=`, a stray argument, an invalid variable name and a malformed
  dotenv line are described in errors, never quoted (they are often a secret out of place).
- Server error messages are sanitised before they reach stderr or the audit log: anything that
  repeats a value or a line of a document sent in the request, URL credentials and tokens.
- `--out FILE` refuses to write through a symlink and sets mode 0600 before writing; the audit
  log is 0600 (also when an older version created it).
- The config refuses an instance URL with credentials and a `tokenEnv` that is not a variable name.
- Found by six rounds of adversarial review and covered by `test/redaction-*.test.ts`: the
  value of a flag on the next list item or continuation line, command lists read one argument
  at a time (block and flow style), quoted `-pSECRET`, header flags, `Bearer` / `Basic` tokens,
  `$(…)` and backtick substitutions, quoted parts glued by the shell, values nested under a
  sensitive key, scalars folded or quoted over several lines, lone CR line breaks, comments,
  Dockerfile continuations, `-e name=value` and leading shell assignments whatever the case,
  build `args:` and `x-…environment` blocks, password hashes, webhook URLs, Go DSNs, PEM blocks
  with armor headers, pasted between quotes, written out by a command over several lines, as a
  JSON array of lines, or of any length. Every scan is linear in the input (several patterns took
  seconds to minutes on a hostile 100 kB line).
- Redaction also had to stop hiding what a reviewer must see. A PEM marker used to hide
  everything up to the next END marker, or the rest of the document: put in a label, a list item,
  a flow collection or a comment, it hid a new `privileged: true` or a docker.sock mount from a
  `compose set` diff. A marker now hides only what a key block is made of — base64 lines and the
  armor headers (`Proc-Type`, `DEK-Info`, `Version`, `Comment`…) — up to its END marker; any
  other line is shown, minus the rows of the key it may hold (after a header of an unknown name,
  or written one `echo '…' >> key` per row, the long base64 rows are still hidden). An env item
  holding a lone quote no longer hides what follows; flow-style `volumes:`
  are shown; a service named `test` or `env`, `set -e`, `sed -e`, `- shared_buffers=256MB`
  arguments and the lines that continue an inline `command:` stay readable.
- `compose set` and `proxy set` say how many added or changed lines their diff shows as
  `[REDACTED]` (`hiddenAddedLines` with `--json`, a `NOTE:` line otherwise) and where to read
  them: a hidden line is a change nobody reviewed. A lone CR inside a diff line is printed as
  `\r` instead of overprinting the line.
- What the redactor does not claim: it is a heuristic over text, not a parser. A password given
  as a bare positional argument (`rabbitmqctl add_user u PASS`), in free prose, or under a
  lower-case key that says nothing (`pw`, `k`) is not recognised. Keep secrets in env variables
  and reference them (`$VAR`): references are always shown, values never.
- A `--key NAME=value` given to `env delete`, a value after `--token-file`, `--timeout` or
  `--public`, and an unknown flag that does not read like one are no longer echoed.
- `--out FILE` is written to a new 0600 file that then replaces the target (an existing
  world-readable file is never written into; another hard link to it is left alone).

### Fixed
- **`flag set --redeploy` without `--apply` triggered a real deploy** after its dry-run.
- **Mutations were retried after a lost answer.** A network error or 5xx on `POST …/start`,
  `…/restart`, a cancel, a delete or a proxy save was replayed up to 3 times, which could queue a
  second deployment. Only reads, the env bulk upsert, the service compose save and 429 answers are
  retried now.
- **A mutation that landed could be reported as failed**: an acknowledgement in an unexpected
  JSON shape (creating a key on a service or database answers a row without its flags), an
  acknowledgement whose body was lost, or a failing confirmation read after `compose set` /
  `proxy set` / `database set`. The write is now reported as done, "not confirmed" when the
  re-read failed, and `--restart` still runs. A 2xx that is not JSON at all (a login page) stays
  an error.
- **`deploy --wait` returned at once (exit 0) when Coolify skipped the request** because the same
  commit was already queued or building. It now follows that production deployment (preview
  deployments are ignored), and fails if it cannot look.
- **`deploy --wait` gave up after ~6 s of Coolify being unreachable** (and again after 20 s once
  the circuit breaker opened). It rides out 5 failed polls, does not count polls refused by the
  open breaker, treats a 404 as fatal only before the deployment was first seen, stops at once on
  other 4xx answers, and never runs past its timeout.
- **No request timeout**: a hung connection hung the command forever. Every attempt has a 30 s
  timeout, and a `Retry-After` longer than 30 s is reported instead of slept through.
- **`status` downloaded 20 build logs** (megabytes) to show one deployment: it now asks for one
  row, in parallel with the resource. `logs --build` reuses that row.
- `status` hid any error on the latest deployment behind "(none found)"; it now says why
  (`latestDeploymentError` in the JSON).
- `env apply --json` printed the plan followed by prose; `flag set --json --redeploy` printed two
  documents; `env delete --apply --json` printed its document before deleting.
- **`--preview` on a service or database wrote the production row** (Coolify drops `is_preview`
  there). It is refused before any request.
- **A locked ("shown once") variable made `env diff` / `env apply` fail** with a misleading
  "token lacks read:sensitive". Locked rows are listed as `len=locked` and rewritten with a warning.
- `env diff` never came back clean for a key with duplicate rows that all held the desired value,
  nor for a single-line value with leading or trailing whitespace (Coolify trims it on save).
- An env update on Coolify 4.5 reset `is_literal` / `is_multiline` / the lock; the flags a row has
  set are now sent back with the update.
- One invalid variable name in a bulk write left the keys before it written and the command
  reported as failed. Names are validated before anything is sent.
- A dotenv value in quotes was written to Coolify **with its quotes**. `--from-file` now removes
  matching quotes (also after `KEY = `), expands `\n` / `\r` in double quotes and reads multi-line
  quoted values. Unquoted values are unchanged; an unterminated quote is an error.
- `compose get` / `compose set` / the `env delete` lock check treated a compose Coolify withheld
  (no `read:sensitive`) as an empty one; they now fail with exit 5.
- `database set --public true` flipped the column without opening the port: Coolify needs
  `is_public` and `public_port` in one request. A port change on an already-public database now
  comes with a note (Coolify does not move the proxy).
- `env delete` with several keys said nothing about the rows deleted before a failure.
- A failing audit log (read-only checkout, full disk) turned a successful mutation into an error;
  a closed pipe (`… | head`) killed a command mid-mutation with exit 0.
- A missing config file, an unreadable `--from-file`, and `--app --json` (a flag swallowed as a
  value) are usage/config errors (exit 2) with a clear message, not raw runtime errors.
- 403 errors show Coolify's own reason (`Missing required permissions: delete`, a token limited to
  some projects); network failures say which host and why; contract errors name the failing
  fields and types.
- pnpm refused to install the package from git (`ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`) and Bun
  skipped its `prepare` script: the script is gone, `dist/` is committed and checked in CI.
- The `coolify-harness` bin had no shebang: under Bun it was run by the shell.
- **A full deployment queue was reported as "queued"** (exit 0, audit "success"): Coolify answers
  `POST …/start` and `…/restart` with a deployment uuid it never created. The deployment is now
  read back once (with `--wait` the first poll is that read); Coolify's own 404 is
  `DEPLOY_NOT_QUEUED` (exit 1), and a second audit record says the request was not queued. The
  bare 404 of a proxy in front of a restarting Coolify is not taken for it.
- **A failed write read as "nothing happened".** A timeout or a dropped connection on a write
  says the request may have reached Coolify (`outcomeUnknown` in the JSON error), a 5xx says it
  settles nothing, and a `compose set` / `proxy set` that fails that way reads the document back
  and reports what is stored (`stored`).
- A read against a Coolify that accepts the connection and never answers took 122 s (four
  attempts); a timed-out read is now tried once more, about a minute at worst.
- `deploy --wait --json` killed by SIGTERM (a caller's own timeout) printed nothing; it now ends
  like Ctrl-C, with the deployment uuid, exit 130. An interrupt also ends a poll in flight, and
  the poll issued at the deadline gets to answer (a deployment that finished in the last seconds
  was reported as timed out).
- Under Bun, piped output above 64 kB was cut short (a forced exit before the flush).
- A request that is given up on (a wait that ended, Ctrl-C) is aborted instead of left running:
  under Bun it kept the process alive for up to a minute after the output.
- `flag set --apply --redeploy` with a deploy switch that does not fit the target wrote the
  variable and then failed as a usage error; the switches are checked first.
- With `--json`, an audit record that could not be written put prose on stderr at exit 0; it is
  `auditError` in the document.
- `constructor`, `toString` and `__proto__` given as a command, target, instance or variable name
  were accepted or silently dropped.
- `GET /version` was read as JSON: `4.10` became `4.1`.
- `env apply --apply` with nothing to write said "Applied and confirmed"; it says so.

### Added
- **Coolify 4.7.5 contract**: `env delete` asks for the new `delete` token ability; fixtures in
  `test/fixtures/coolify/v4.7/`; `proxy_error_page`, `is_buildtime` / `is_runtime` / `comment` on
  env writes (library).
- **Compatibility check**: `TESTED_COOLIFY`, `coolifyCompatibility()`, `compatibilityWarning()`.
  `instance info` and `config doctor` warn (never fail) when the live Coolify is outside the
  tested range; `coolify-harness --version` prints the harness version and the range.
- `config doctor` checks every instance that has a token (`GET /version`): reachability, token,
  version. `--offline`, `--json`, `--instance`.
- With `--json`, a failure is one JSON document on stderr:
  `{ "error": { "code", "message", "exitCode", … } }`, for every non-zero exit; `help` and
  `catalog gen` / `catalog check` honour `--json` too.
- `--token-file FILE`: read the API token(s) from a dotenv file (a variable set in the
  environment wins; a missing file is not an error), so
  `"coolify": "coolify-harness --token-file .env"` is the whole wrapper script.
- `run()` from `coolify-harness/cli`: the whole bin as a function, for a wrapper script of your
  own (`main()` returns an exit code and leaves the process alone).
- Release tarballs: every GitHub release carries `coolify-harness-X.Y.Z.tgz`, installable by URL
  with pnpm or Bun on a machine without git.
- `deploy --dry-run`; `env diff --fail-on-changes` (exit 4 when anything would be written);
  `--no-logs` on `status`, `deployments`, `deployment`, `deploy --wait` (`logs_length` instead of
  the build log).
- `env apply --json`: `dryRun`, `applied`, `confirmed`, `confirmError`. `env delete --json`:
  `deleted`, `confirmed`.
- Catalog: **zod 4 and zod mini schemas** (a zod 4 schema used to throw "not a ZodObject"), next
  to zod 3, whose output is unchanged. `SchemaInput.schema` accepts any of them.
- Config: `coolify-harness.config.{mts,mjs,js}` are found automatically; clearer validation errors.
- `waitForDeployment`: `signal` (abort), `maxIntervalMs`; Ctrl-C during `deploy --wait` prints how
  to follow or cancel the deployment (exit 130).
- Unknown commands suggest the nearest one.
- Library: `CoolifyNetworkError`, `CoolifyDeployNotQueuedError`, `UsageError`,
  `InvalidInputError`, `EnvChangesPendingError`, `isLockedRow`, `findConfigFile`,
  `redactCommandLine`, `redactUrlCredentials`, the `EnvVar` / `EnvWriteItem` / `EnvWriteResult`
  types, `CoolifyClientDeps.timeoutMs` / `maxRetryDelayMs`, `WaitOptions.pollGraceMs`,
  `getDeployment(uuid, { signal })`, `DeployAck.unrecognised`, `CoolifyNotFoundError.serverMessage`,
  `CoolifyNetworkError.outcomeUnknown`.
- `coolify-harness --version` / `-v` (alone on the line).
- Onboarding: README rewritten (install from GitHub with pnpm or Bun, 5-minute quick start, "For
  AI agents", troubleshooting, compatibility table), `CONTRIBUTING.md`, `SECURITY.md`, issue
  template, GitHub releases.

### Changed
- **zod 4** internally (was zod 3), loaded only while a request is in flight: `help` and usage
  errors no longer load it at all. The config is validated without zod.
- `config doctor` contacts Coolify and its exit code reflects what it found (see Upgrading).
- `catalog check` on stale artifacts and `catalog gen` on a schema that is not an object are
  typed errors (exit 3 and exit 2; the second was exit 1).
- `DEFAULT_LATEST_TAKE` is 1 (was 20) and `getLatestDeployment()` returns the newest production
  deployment by creation time.
- HTTP defaults: first retry after 250 ms (was 50 ms); `deploy --wait` polls every 2 s growing to
  5 s (a fixed `intervalMs` is honoured as before); 5 consecutive poll failures tolerated (was 3).
- Requests send `Accept: application/json` and `User-Agent: coolify-harness/<version>`; redirects
  are not followed.
- An env update carries `is_literal` / `is_multiline` / `is_shown_once` when the existing row has
  them set (visible in the plan JSON).
- `--take 0` is a usage error (Coolify requires at least 1).
- Toolchain: pnpm 12, TypeScript 6, vitest 5, ESLint 10 + typescript-eslint, zod 4. CI runs on
  Node 24 and 26. No `prepare` script and no registry publishing: releases are git tags plus a
  tarball on the GitHub release.
- `docs/coolify-4.5-api-coverage.md` is now `docs/coolify-api-coverage.md` (pinned to 4.7.5).

[0.5.0]: https://github.com/Coriou/coolify-harness-api/compare/v0.4.1...v0.5.0

## [0.4.1] - 2026-11-16

Verified against **Coolify 4.7.5** (env commands; two live instances, read-only).

### Fixed
- **`env list` / `env diff` / `env apply` / `env delete` failed with `Coolify response (listEnvs)
  failed contract validation` on Coolify 4.7.** Coolify 4.7.5 stores a compose-declared blank
  variable (`${VAR:-}`) with no value and serialises `value: null` (also `real_value: null`,
  `order: null`); the read schema only accepted a string or an absent key. `value` is now
  `nullish`: a null value reads as `''` and the row carries `value_null: true`.
  - A null value is **not** a withheld one. `value_hidden` still means only "the token lacks
    `read:sensitive`" (key absent); `env diff` / `env apply` are refused (exit 5) for withheld
    values only.
  - A null row compares equal to an empty desired value: `KEY=` in `--from-file` / `--set KEY=`
    against a null row is `unchanged`, never an update, and a null row next to an empty-string row
    of the same key and scope is not duplicate-key drift.
  - `env list` prints `len=0 (null)` and `--json` rows gain `value_null` (boolean, additive);
    `value_length` stays `null` for withheld values only.

### Added
- `EnvVar.value_null` (optional in the type, always set by the parser).
- `test/fixtures/coolify/v4.7/envs-compose-blank.json`: synthetic, 4.7.5-shaped env payload.

[0.4.1]: https://github.com/Coriou/coolify-harness-api/compare/v0.4.0...v0.4.1

## [0.4.0] - 2026-10-26

Verified against **Coolify 4.5.0** (two live instances, read-only). Endpoint coverage, scopes and
the operations the API does not expose: `docs/coolify-4.5-api-coverage.md`.

### Fixed
- **`status` failed contract validation on every application (since 4.3.16).** Coolify sends unset
  columns as `null` (`git_full_url`, `health_check_port`); response schemas now use `.nullish()`.
- **`deploy --wait` and `deployment <uuid>` failed on in-flight deployments.** A queued row has
  `commit_message`, `finished_at`, `server_name`, … = `null`. Deployment `status` is now a plain
  string (`DEPLOYMENT_STATUSES` / `isTerminalDeploymentStatus` exported) so an upstream enum
  addition cannot abort a wait.
- `/version` and `/health` return plain text; the transport no longer throws on non-JSON bodies.
- Env listing with a token lacking `read:sensitive` (Coolify omits `value`) no longer fails the
  contract; `env diff`/`env apply` exit 5 with a clear scope message instead.
- **`env apply` reported "confirmation mismatch" and `env diff` never converged for keys with
  both a production and a preview row** (seen live on 4.5.0). Coolify's bulk write touches one
  scope only (no `is_preview` → production), but planning and confirmation merged both scopes.
  Plans are now scoped (`DesiredEnv.scope`, default `production`; CLI `--preview`), confirmation
  checks every row of the key in that scope, and a differing other-scope row is reported as
  `otherScope` / "not written", not as a pending update. Same-scope duplicates now warn
  correctly that Coolify updates only one of the rows.
- CLI parsing: `--flag=value`, `env-diff` / `env:diff` spellings, flags before the command,
  `help` / `--help`.

### Added
- `deploy --force` (no-cache rebuild, `POST /applications/{uuid}/start?force=true`),
  `deploy --restart --latest` (services pull images), `deploy --wait --timeout SEC` with status
  transitions; exit **7** when the deployment fails/cancels, **8** on wait timeout.
- `env list` (never values) and `env delete` (dry-run; refuses compose-locked / Coolify-managed
  keys with exit 6 unless `--force`).
- `compose get` / `compose set` for services (`--image svc=ref` or `--from-file`, redacted diff,
  read-back confirmation, `--restart` with `latest=true`).
- `instance info` (`version`), `servers`, `server get`, `proxy get` / `proxy set` /
  `proxy restart` — `proxy set --image traefik:vX --apply --restart` changes the Traefik version
  through the API (`PUT /servers/{uuid}/proxy/configuration` + restart).
- `databases`, `database get` / `set` (`--public`, `--public-port`, `--image`) / `backups` /
  `backup` (run a schedule now); targets may now be `kind: 'database'`.
- `deployments --instance` (team queue), `deployment … --instance`, `deployment cancel`.
- `logs --service` (services' sub-containers via `/services/{uuid}/logs`, compose apps'
  `service_name` filter) and `--timestamps`; database runtime logs.
- `server patch`, `server reboot`, `instance upgrade`: explicit exit 2 explaining that the Coolify
  API has no such endpoint and where in the dashboard to do it. No SSH / DB workarounds.
- Library: `CoolifyInstanceClient`, `client.instance()`, `deleteEnv`, `getService`,
  `getDatabase`, `updateServiceCompose`, `cancelDeployment`, `deploy({ force })`,
  `restart({ latest })`, `resolveInstance`, `redactDeep` / `redactDocument`, compose image helpers,
  `CoolifyRequestError` (carries Coolify's message and 422 field names).
- Output redaction everywhere: webhook secrets, sentinel token, basic-auth hashes, URL passwords,
  literal env values in compose documents. `status --json` previously printed them verbatim.
- Audit records cover every new mutation (`env.delete`, `compose.update`, `proxy.*`,
  `database.*`, `deployment.cancel`) with keys and non-secret options only, including failures.

### Changed
- `listDeployments()` for services and databases returns `[]` (they never create deployment rows)
  instead of the team-wide running list.
- `waitForDeployment` default timeout 5 → 10 minutes; tolerates up to 3 consecutive transient poll
  errors (auth / 404 / contract errors stay fatal).
- `CoolifyWaitTimeoutError` exits **8** (was 1); `ConfigError` exits 2 and a missing token 5 (were 1).
- `getRuntimeLogs` on a service no longer throws "not supported"; it needs a sub-service name and
  lists the valid ones when missing.

[0.4.0]: https://github.com/Coriou/coolify-harness-api/compare/v0.3.0...v0.4.0

## [0.3.0] - 2026-07-15

> Minor bump (not patch) under 0.x semver: the write-surface fix removes the never-valid
> `is_build_time` field from the `EnvWriteItemSchema` / `EnvFlags` public types (see below), a
> compile-only breaking change for the narrow case of code that set build-time on a write.

### Fixed

- **Env reads no longer break on newer Coolify (`is_build_time` → `is_buildtime`).** Coolify
  >= 4.0.0-beta.463 renamed the build-time flag on env responses (and added `is_runtime`), which
  made `EnvVarSchema` fail contract validation, breaking `env diff` / `env apply`. The read schema
  now accepts either spelling and normalizes onto a canonical, always-present `is_build_time`
  (older instances keep working). The raw field is retained via passthrough. (coollabsio/coolify
  read model rename; consumer repos previously patched or worked around this.)
- **Env writes only ever send fields the API accepts.** The current Coolify write API
  (`POST`/`PATCH .../envs` and `.../envs/bulk`) accepts only `key`, `value`, `is_preview`,
  `is_literal`, `is_multiline`, `is_shown_once` and rejects anything else with HTTP 422
  ("This field is not allowed.", coollabsio/coolify#6847) — there is no build-time field on the
  write path in any Coolify version. `is_build_time` has been removed from `EnvWriteItemSchema`
  and `EnvFlags`, and `upsertEnvs` now Zod-validates the outgoing bulk body (fulfilling the
  design's "validate the request" contract) so a stray non-writable field can never reach the wire.
- **CLI bin-entry guard now fires under pnpm symlinks + tsx.** The entry check
  (`import.meta.url === file://${process.argv[1]}`) never matched when the bin was invoked through
  a `node_modules/.bin` symlink, so every command silently no-opped and exited 0. Replaced with
  an exported, unit-tested `isMainModule()` predicate that realpath-resolves both sides.
- **Duplicate-key drift detector no longer false-positives on prod/preview pairs.** Drift identity
  now includes `is_preview`, so a production row and a preview row that share a key with different
  values are not flagged as drift. True same-scope duplicates are still detected.

### Notes

- Verified against the Coolify OpenAPI (`coollabsio/coolify` main) — env read model
  (`EnvironmentVariable`) vs. env write request bodies — and issue #6847.
- **BREAKING (types only):** the never-valid `is_build_time` field was removed from the write
  surface (`EnvWriteItemSchema` / `EnvFlags`). This only affects code that constructs a write item
  or flags object literal explicitly typed as those and sets `is_build_time` — such code was
  already getting a runtime 422 from Coolify. The CLI never sent it and no known consumer sets it.
- Git tag: `v0.3.0`

[0.3.0]: https://github.com/Coriou/coolify-harness-api/compare/v0.2.0...v0.3.0

## [0.2.0] - 2026-07-09

### Added
- Agent-friendly live observability for Coolify apps/services:
  - CLI: `status`, `logs` (build/runtime), `deployments`, `deployment <uuid>`, `deploy --wait`
  - Library surface: `CoolifyClient.get()`, `getRuntimeLogs()`, `listDeployments()`, `getDeployment()`, `getLatestDeployment()`, `getLatestBuildLogs()`, `waitForDeployment()`
  - Full `--json` structured output (first-class for agents/MCP); human prose only when not `--json`
  - `read:sensitive` scope enforced for logs + deployment data
  - Service targets: get() works; logs throw `CoolifyFeatureNotSupportedError`; deployments fall back gracefully
- `CoolifyWaitTimeoutError` (extends `CoolifyHarnessError`) for typed timeout handling on wait
- `DEFAULT_LATEST_TAKE` const exported from client for the latest-deployment list size
- `CHANGELOG.md`

### Fixed / Improved (per deep review of 0.1+feat)
- Status latestDeployment now attempts `read:sensitive` (consistent with logs/deployments/wait paths; non-fatal)
- `deployments`/`deployment` error message now dynamic based on singular vs plural command
- Eliminated prose/stdout writes on `--json` for `deploy` (ack + `--wait` case now emits clean JSON with `finalStatus` + `finalDeployment`) and ensured logs paths
- Wait timeout now throws typed `CoolifyWaitTimeoutError` (not plain Error); mapped in CLI exit codes; tests updated
- Removed dead no-op if-block/comment in logs command
- Improved comment for service fallback in `listDeployments()`
- Updated error taxonomy tests, CLI error mapping tests, wait tests
- Scope table / docs refreshed for status + new features

### Notes
- Version bump 0.1.0 → 0.2.0 (first feature release with observability)
- See `README.md` (scope table, examples) and `docs/coolify-api-verified.md`
- All changes additive; strict Zod passthrough, injected deps, thin CLI preserved
- Git tag: `v0.2.0`

[0.2.0]: https://github.com/Coriou/coolify-harness-api/compare/v0.1.0...v0.2.0
