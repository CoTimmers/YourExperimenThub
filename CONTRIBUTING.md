# Contributing

This guide is the shortest path from a fresh clone to a safe, reviewable
change. The root [README](README.md) explains the product; the
[architecture guide](ARCHITECTURE.md) explains the design constraints; and the
[API contract](API-CONTRACT.md) is the source of truth for HTTP behavior.

## Set up a local environment

Install Node.js 22.13+ on the 22 LTS line (see `.nvmrc`) or Node.js 24+,
npm, Python 3.12+, and Docker with Compose v2: the database is PostgreSQL in every
environment, and development and the backend tests run it in containers.
`ffmpeg` is optional for most development and required for seeded sample
videos, thumbnails, and duration probing.

```bash
./scripts/setup-dev.sh --seed
./scripts/dev.sh
```

Omit `--seed` for an empty database. The setup script is idempotent with
respect to configuration and data: it never overwrites `backend/.env` (it only
appends `VIDEO_UPLOADS_ENABLED=true` to an older copy that does not name the
switch — development accepts video uploads, a deployment does not by
default), and it
applies migrations with `prisma migrate deploy`, which never resets data. A
database created before the migration history was reset on 2026-09-29 stops
it with the command that recreates it ([History reset](#history-reset-2026-09-29)).

The development database is the `postgres` service of
[docker-compose.dev.yml](docker-compose.dev.yml) (its own Compose project
`yourexperimenthub-dev`, container `yeh-dev-postgres`, volume `yeh-dev-pgdata`,
`127.0.0.1:55432`; `DEV_POSTGRES_PORT` moves it, then update `DATABASE_URL` in
`backend/.env`). `scripts/dev.sh` starts it and applies new migrations before
the services. By hand:

```bash
docker compose -f docker-compose.dev.yml up -d --wait   # start
docker compose -f docker-compose.dev.yml stop           # stop, keep the data
docker compose -f docker-compose.dev.yml down -v        # delete it and its data
cd backend && npx prisma migrate reset                  # recreate the schema (deletes data)
```

If you prefer separate terminals, start each component directly (with the
database running):

```bash
cd recommender && .venv/bin/python main.py
cd backend && npm run dev
cd frontend && npm run dev
```

The ports are 7010 (recommender), 3001 (API), 5173 (web app), and 55432
(development PostgreSQL).

Keep `NODE_ENV=development` in `backend/.env` (the template sets it;
`scripts/dev.sh` also passes it): an unset `NODE_ENV` means production, and the
API then refuses to start with the development `JWT_SECRET` and
`DATA_KEY_SECRET`. The backend tests
run with `NODE_ENV=test`.

## Repository map

| Path | Responsibility | Start here when changing… |
|---|---|---|
| `backend/src/modules/` | Fastify routes and domain workflows | API behavior, auth, videos, research data |
| `backend/prisma/` | PostgreSQL schema, committed migrations, and demo seed | persisted data or sample content |
| `backend/test/` | HTTP and domain integration tests | backend behavior and regressions |
| `frontend/src/pages/` | Route-level React screens | a page or user journey |
| `frontend/src/components/` | Shared React UI | reusable interface elements |
| `frontend/src/api/` | Typed API client | browser/server communication |
| `frontend/src/lib/` | Experiment models and client domain logic | builders, algorithms, filters, exports |
| `recommender/research_pipeline.py` | Validated, isolated Python ranking pipeline | research algorithms or sandbox rules |
| `recommender/main.py` | Recommender HTTP service | ranking endpoints and service limits |
| `executor/` | Sandbox executor for Python projects (Docker driver, warm pool, builds) | project execution, environments, limits |
| `sandbox/` | Base image, in-sandbox agent, `yeh` SDK | the researcher Python contract and helpers |
| `infra/`, `docker-compose.yml`, `docker-compose.tls.yml` | Production-style runtime: nginx (security headers, limits, access log), Caddy (TLS), container hardening | proxying, headers, containers, or service topology |
| `scripts/backup*.sh`, `scripts/restore.sh`, `scripts/deletion-journal.sh`, `infra/backup/` | Backups, restore, verification, the deletion journal ([OPERATIONS.md](OPERATIONS.md)) | volumes, media storage keys, the database's tables, account deletion |
| `scripts/` | Setup, checks, and end-to-end smoke tests | repository-wide automation |
| `.github/workflows/ci.yml`, `.github/dependabot.yml` | CI and automated dependency updates ([Continuous integration](#continuous-integration)) | a CI job, a pin, the update policy |
| `docs/` | The researcher guide and the export codebook, rendered by the web app at `/guide` and `/guide/codebook` | what researchers read; any exported column (the codebook is drift-tested) |
| `security/` | Scanner policies and reviewed exceptions (Trivy, gitleaks, npm/pip audit), pip-audit's lock ([Scanner findings](#scanner-findings)) | a scanner finding |

## Make a change

Backend modules usually keep route registration and domain behavior together.
Reuse helpers in `backend/src/lib/` (pagination cursors, rate-limit classes in
`rate-limits.ts`, visibility in `videos.ts`), validate inputs at the route
boundary, and enforce ownership and visibility on the server. If persisted data
changes, follow [Database migrations](#database-migrations) and update the seed
if newcomers need representative data.

Transactions run at PostgreSQL's default READ COMMITTED isolation: each
statement sees the rows committed when *it* starts. A "read, then write based
on what was read" sequence (recounting children, applying a delta to a state
read earlier) must either make the write conditional on the state it read
(`updateMany({ where: { …, version } })` and check `count`) or first lock a row
every competing writer also locks (`lockRowForUpdate()` in
`backend/src/lib/prisma.ts`). Give every `orderBy` a unique tie-breaker (usually
the id): rows with equal keys, and rows read without `orderBy`, come back in no
particular order. Give every interactive transaction explicit `maxWait` and
`timeout` options.

Research studies can be large (thousands of videos, hundreds of thousands of
interactions, a multi-megabyte experiment row). On request paths, read only the
columns you need (`select`, or `omit: omitRawImports` for the experiment's raw
import blobs), serve result tables through the paged `tables` helpers or the
streamed exports (`backend/src/modules/research/tables.ts`), and never load a
whole table into a payload. In-process caches (`lru-cache.ts`) are for derived
read-only data only and must be keyed by what makes the data stale (for
example the study's `syncVersion`), so replicas never have to invalidate each
other. Participant identities are derived on the server
(`participant-access.ts`): never accept a participant id from a client as
proof of who the caller is.

Frontend pages should call typed functions from `frontend/src/api/endpoints.ts`.
Keep wire types in `frontend/src/api/types.ts`, reusable UI in `components/`,
and experiment-domain behavior in `lib/`. Published experiments must never
trust browser storage as their source of truth (participant progress comes
from `GET /research/experiments/:id/progress` and the assignment answer). Research enums and limits the
UI enforces live in `frontend/src/lib/experimentContract.ts`; a backend test
compares them with the backend Zod schemas, so change both sides together.

The recommender is a security boundary. Changes to the custom-code language,
imports, resource limits, or runtime guards need both positive pipeline tests
and negative escape-regression tests. Read `recommender/README.md` before
modifying its sandbox. Its dependencies are hash-pinned
(`scripts/pin-recommender-requirements.sh <version>`) and
`test_sandbox_surface.py` fails when an upgrade changes what researcher code
can reach; review the diff before regenerating the baseline.

The sandbox executor (`executor/`) is the most privileged component: it drives
Docker. Keep it stdlib-only, keep every container option in
`executor/yeh_executor/dockercli.py` built from configuration (never from
request input), and treat sandbox output as untrusted. The base image lock
(`sandbox/requirements.lock`) is regenerated with
`scripts/pin-sandbox-requirements.sh`; the `yeh` SDK has parity tests against
the recommender's built-in filters. Run the executor locally with
`DEV_EXECUTOR=1 ./scripts/dev.sh` (sandboxes use `runc`, explicitly insecure —
development only) and its real-Docker suite with
`EXECUTOR_INTEGRATION=1 SANDBOX_RUNTIME=runc EXECUTOR_ALLOW_INSECURE_RUNTIME=true python -m unittest test_integration`
from `executor/`. Production sandboxes require gVisor
(`scripts/install-gvisor.sh`).

Logging: never log a request body, a header or a query string. The API's
logger masks secrets and email addresses in every line (`backend/src/lib/logging.ts`,
tested by `backend/test/logging.test.ts`); add a key to its `SECRET_KEYS` when
you introduce a new credential field. What the logs hold is stated in the
privacy notice (`frontend/src/lib/i18n/privacy/`, four languages) and in
OPERATIONS.md "Logs": change them together.

Containers: every Compose service runs non-root, read-only, capability-free,
with `no-new-privileges`, pids/memory limits, a healthcheck and the
`x-logging` anchor (OPERATIONS.md "Container hardening"). A new service
follows the same baseline; something it writes goes to a tmpfs or a volume.
Security headers live in `infra/nginx.conf` only (never in a location
block with its own `add_header`, which would drop them all); Caddy sets a
strict baseline on the few responses it makes itself (redirect, 502/504).
The CSP's additions for the optional Google services are chosen by
`infra/docker-entrypoint.d/15-yeh-edge.envsh` and checked per configuration
by `scripts/test_nginx_csp.py`: a new third-party origin goes there, for its
service only.
A route whose body can exceed nginx's 8 MB default needs its own location
with the matching `client_max_body_size` (the study save and the upload
route have one; `scripts/e2e-smoke.mjs` checks the study save).

Account deletion (`backend/src/modules/account/deletion.ts`) is replayed after
a restore from the deletion journal (`deletion-journal.ts`): keep the purge
idempotent, and record every new kind of account deletion in the journal.

Exports: every column of a research table or export, and every key of the
whole-study JSON `meta`, is documented in `docs/CODEBOOK.md`;
`backend/test/codebook.test.ts` parses its tables and fails when a column is
added, renamed or removed without the codebook saying what it is. A change of
columns or meanings also increments `STUDY_EXPORT_FORMAT_VERSION`
(`backend/src/modules/research/tables.ts`). The guide (`docs/RESEARCHER-GUIDE.md`)
describes the builder and the participant flow: update it with them. Both are
bundled into the web app at build time (`frontend/src/pages/GuidePage.tsx`;
the frontend image gets `docs/` as the named build context `docs`); links
between them and to their anchors are tested (`frontend/src/lib/markdown.test.tsx`).
The renderer (`frontend/src/lib/markdown.tsx`) covers the Markdown subset the
documents use and never renders raw HTML. The builder's "?" help tips take
their text and guide anchors from one registry (`frontend/src/lib/builderHelp.ts`);
a test fails when an anchor is no longer a heading of the guide, so rename a
heading together with the entries that link to it.

Terms of Use: the texts are in `frontend/src/lib/i18n/terms/` (four
languages, same structure, tested). A change in substance bumps
`TERMS_VERSION` in `frontend/src/lib/terms.ts` and
`backend/src/modules/account/terms.ts` (`backend/test/terms.test.ts` keeps
them equal): every account then accepts the new version.

When an endpoint, response shape, visibility rule, or error changes, update
`API-CONTRACT.md` in the same commit. When a dependency or scaling assumption
changes, update `ARCHITECTURE.md`.

## Database migrations

`backend/prisma/schema.prisma` is the single schema, and
`backend/prisma/migrations/` is the committed history every environment
applies with `prisma migrate deploy` (development via `scripts/setup-dev.sh`
and `scripts/dev.sh`, which call `scripts/db-deploy.sh`; tests via the test
harness, which builds its template database from the migrations on every run;
production via the one-shot Compose `migrate` service).

### History reset (2026-09-29)

Before the first deployment the history was squashed into one migration,
`20260929000000_init`: the SQL `prisma migrate diff --from-empty
--to-schema-datamodel prisma/schema.prisma --script` generates, framed by the
hand-written objects Prisma does not model (the `pg_trgm` extension first;
CHECK constraints, `Video.tags NOT NULL`, the tag-search function and index,
and the `"Video"` fillfactor last). Its schema was compared with the old
chain's (`pg_dump --schema-only`): identical apart from the simplifications made
with the reset. Schema changes from now on are ordinary migrations on top of
it (steps below).

Until the first production deployment there is no backward compatibility:
`20260929000000_init` itself may still be amended (as it was for
`AccountDeletionJournal`), and Prisma does not notice — a database or a
backup made before an amendment lacks the change while `migrate status`
says it is up to date (a restore of such a backup then fails at the journal
replay, after replacing the data). Recreate such databases (below) and
discard such backups; take new ones.

A database created before the reset still carries the old history, which no
migration upgrades: `prisma migrate deploy` fails with P3005, or with P3018 and
then P3009 on `20260929000000_init` (`scripts/dev.sh` and
`scripts/setup-dev.sh` stop with the command to run instead). Recreate it; this
deletes its data. From the repository root:

```bash
# Development database (docker-compose.dev.yml), then set it up again
docker compose --project-name yourexperimenthub-dev -f docker-compose.dev.yml down -v
./scripts/setup-dev.sh --seed      # --seed is optional

# Production-style Compose stack (docker-compose.yml): database AND media volume
docker compose down -v

# Backend tests: nothing to recreate (every run builds a fresh template database
# from the migrations and drops it); remove the container anyway with
docker rm -f yeh-test-postgres
```

### Adding a migration

Never edit an applied migration; add one:

1. Edit `backend/prisma/schema.prisma`.
2. With the development database running, from `backend/`:
   `npm run db:migrate -- --name add_video_captions`
   (`prisma migrate dev`: writes `prisma/migrations/<timestamp>_add_video_captions/migration.sql`,
   applies it to the development database, and regenerates the client).
3. Review the SQL. Prisma renders a column or table rename as DROP + ADD.
   When the SQL must be edited (a rename, an object Prisma does not model),
   generate it without applying
   (`npm run db:migrate -- --name <change> --create-only`), edit
   `migration.sql`, then apply it with `npm run db:migrate`. Never edit a
   migration that is already committed or applied elsewhere; add a new one.
4. `npm run db:check` must pass (it replays the history on a throwaway shadow
   database — `SHADOW_DATABASE_URL`, or a temporary Docker container — and
   fails when the schema has changes no migration covers). CI runs it.
5. Commit the schema change and the migration directory together.

No deployment holds data yet, so migrations contain schema changes only — no
backfills or data conversions — and the code keeps no fallback for rows,
clients or formats of an earlier schema: when a change leaves your development
database behind, recreate it (above). Once a deployment holds data, a change
that affects existing rows needs a data-preserving migration (`ALTER … TYPE …
USING`, an `UPDATE` before a new constraint), proven on a scratch database
filled through the previous migrations.

Native types need a few extra steps (ARCHITECTURE.md "Database: PostgreSQL
everywhere" explains which columns are enums, `jsonb` or `text[]`):

- **Adding an enum value:** add it to the Prisma `enum` *and* to the Zod
  schema/constant the API validates with (`test/native-types.test.ts` fails
  when they differ). The generated migration is `ALTER TYPE "X" ADD VALUE
  'new'`; it cannot run in the same transaction that first uses the value, so
  keep data changes that write it in a later migration.
- **Removing an enum value** needs a data migration first: PostgreSQL cannot
  drop a value in place, so the generated SQL swaps in a new type (`CREATE
  TYPE "X_new" …`, `ALTER COLUMN … TYPE "X_new" USING (x::text::"X_new")`,
  drop and rename), which fails while rows still hold the old value. Put the
  `UPDATE … SET x = 'other' WHERE x = 'old'` (and the matching Zod/API change)
  before it in the same migration. Renaming a value is `ALTER TYPE "X" RENAME
  VALUE 'old' TO 'new'` — hand-edit it in, and remember the API emits the new
  string.
- **Changing a column's type** (text → enum, text → `jsonb`, …) is `ALTER
  COLUMN … TYPE … USING …`: drop the default before the type change and set
  it again after.
- **Constraints Prisma cannot express** (CHECK constraints, extensions,
  expression or partial indexes, SQL functions, storage parameters such as the
  `"Video"` fillfactor, `NOT NULL` on a scalar list, which Prisma creates
  nullable) are written in the migration SQL; `db:check` ignores them, so the
  migration file is their only definition. Keep a test that relies on them
  (`test/native-types.test.ts` lists and exercises them;
  `test/search.test.ts` EXPLAINs the search query).
- **Values that are `""` on the wire** use a named Prisma member mapped to the
  empty label (`none @map("")`) and are translated where rows become payloads.

| Command (from `backend/`) | What it does |
|---|---|
| `npm run db:migrate -- --name <change>` | create + apply a migration in development (`prisma migrate dev`) |
| `npm run db:deploy` | apply pending committed migrations (`prisma migrate deploy`) |
| `npm run db:check` | fail when the schema has changes no migration covers |
| `npm run db:generate` | regenerate the Prisma client |
| `npm run seed` | demo data (`FRESH=1` wipes the demo tables first) |

## Verify the change

Run the complete local gate before opening a pull request:

```bash
./scripts/check.sh
```

It includes `scripts/lint.sh` (pins, ShellCheck, actionlint, Compose
validation), which skips — and names — a tool you do not have.
On macOS, Bash 4+ is needed for the Linux backup scripts' syntax checks;
ShellCheck can still validate those scripts when the system Bash is older.
Install the exact versions CI uses once (Linux x86_64; SHA-256 verified):

```bash
scripts/ci-tools.sh install ~/.local/bin shellcheck actionlint   # or: all (adds gitleaks, trivy)
```

For a running Docker stack, also exercise the user journey:

```bash
export RESEARCHER_SIGNUP_CODE=<the code from your .env>
node scripts/e2e-smoke.mjs
node scripts/e2e-research-algorithm.mjs http://localhost:8080
```

`e2e-smoke.mjs` targets `http://localhost:8080` and `e2e-research-algorithm.mjs`
the API on `http://localhost:3001` by default; pass a URL argument or set
`BASE_URL` to target another deployment. Both register researcher accounts, so
they send `RESEARCHER_SIGNUP_CODE` when it is set (and the Terms of Use
version in force, read from `GET /capabilities`), and confirm their email
address with a link printed by the operator command in the API image
(`scripts/e2e-account-links.mjs`: `docker compose exec -T api node
dist/cli/account-links.js` from this directory; against a development API set
`E2E_ACCOUNT_LINKS_CMD="node --env-file=backend/.env --import ./backend/node_modules/tsx/dist/loader.mjs backend/src/cli/account-links.ts"`).
`e2e-smoke.mjs` also makes its first researcher an administrator for one step
with the operator's `dist/cli/admin.js` (set `E2E_ADMIN_CMD` likewise, with
`backend/src/cli/admin.ts`) and revokes the role afterwards.

Changes to volumes, to where media files live, or to columns that hold media
keys also concern the backups: `scripts/backup-lib.sh` (`db_media_references`)
lists the columns that reference media files, and
`scripts/test-backup-restore.sh` (it builds and removes its own throwaway
stack, see [OPERATIONS.md](OPERATIONS.md#testing-the-tools)) must still pass.

Backend integration tests build the real app with `buildTestApp()` and create
users with `createTestUser()` (`backend/test/helpers/`; their email address is
confirmed unless `emailVerified: false`). They run on
PostgreSQL, never on the development database: the vitest global setup
(`backend/test/setup/global-db.ts`) uses `TEST_DATABASE_URL` when set (any
PostgreSQL 13+ server and a role with `CREATEDB`; the URL's database is only
used to create and drop databases), otherwise it starts — and leaves running for
the next run — the disposable `yeh-test-postgres` container on
`127.0.0.1:55433` (tmpfs storage; `docker rm -f yeh-test-postgres` removes it —
do that after the postgres pin changes: an existing container keeps its image).
It migrates one template database per run, every test file gets its own clone
(`CREATE DATABASE … TEMPLATE`), so files run in parallel without sharing rows,
and all of the run's databases are dropped at the end. Use
`buildApp({ rateLimit: true })` in suites that exercise rate limits. Frontend unit tests live next to the code (`*.test.ts`, vitest; add
`// @vitest-environment jsdom` for browser APIs).

## Continuous integration

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push
(except Dependabot's branches, which run through their pull request), on
pull requests, on demand (**Run workflow**) and every Monday on `main`
(then only `lint`, `audit` and `images`: new advisories surface without a
push). A newer push cancels the running check of the same branch or pull
request; every commit pushed to `main` gets its own run, which nothing
cancels or supersedes. The workflow's token
is read-only (`permissions: contents: read`), checkouts keep no credentials,
and no secret is used: the stacks run with throwaway values generated per
run.

| Job | What it proves | Needs | Typical time | Locally |
|---|---|---|---|---|
| `lint` | pins ([below](#dependencies-and-pins)), ShellCheck on every shell script, actionlint on the workflow, every Compose file alone and with each overlay | — | ~1 min | `scripts/lint.sh` |
| `backend` | `db:check`, tests (PostgreSQL: the pinned image, started by the test harness), typecheck, build | — | ~5 min | `./scripts/check.sh` |
| `frontend` | lint, tests, build | — | ~3 min | `./scripts/check.sh` |
| `recommender` | tests, including the sandbox-surface snapshot on Python 3.12 | — | ~1 min | `./scripts/check.sh` |
| `executor-unit` | sandbox agent / SDK / build script, executor (fake docker), egress proxy | — | ~2 min | `./scripts/check.sh` |
| `executor-integration` | real sandboxes and an environment build under gVisor (`runsc`). If gVisor cannot be installed, the job fails — except on a pull request, which falls back to runc and says so in its job summary | — | ~10–15 min | `EXECUTOR_INTEGRATION=1 ./scripts/check.sh` |
| `audit` | npm audit (production dependencies: HIGH/CRITICAL block; development ones are reported), pip-audit of the hash-locked Python files, gitleaks over the whole git history | — | ~2 min | `scripts/security-scan.sh deps`, `… secrets` |
| `images` | every image built from its pinned base, plus postgres and caddy, scanned with Trivy (a HIGH/CRITICAL vulnerability with a fix fails); CycloneDX SBOMs | `lint` | ~10 min | `scripts/security-scan.sh images IMAGE…` |
| `backup-restore` | `scripts/test-backup-restore.sh` with `age` installed (encrypted backups included) | `lint`, `backend`, `frontend`, `recommender` | ~8 min | `scripts/test-backup-restore.sh` |
| `e2e` | the production topology — base stack + executor overlay (gVisor, with the same rule as `executor-integration`) + TLS overlay (Caddy's internal CA, reached by name over HTTPS): HTTP→HTTPS redirect and security headers, then the smoke, research-algorithm and Python-project journeys | `lint`, `backend`, `frontend`, `recommender`, `executor-unit` | ~20 min | [OPERATIONS.md](OPERATIONS.md#testing-the-tls-setup-locally) + `scripts/e2e-*.mjs` |

The times are estimates for GitHub's standard `ubuntu-24.04` runners; the
critical path (`backend` → `e2e`) is about 25 minutes. One push costs
roughly an hour of runner minutes in total (private repositories have a
monthly allowance): a pushed branch with an open pull request is checked
twice (push and pull request), so if minutes run short, drop one of the two
triggers. Nothing is cached between runs except npm and pip downloads
(keyed on the lockfiles); the images are built from scratch each time.

Artifacts: `sbom-and-vulnerability-reports` (every run of `images`, 30
days: one `*.cdx.json` SBOM and one full Trivy report per image, plus
`repository.cdx.json` for the lockfiles, development dependencies
included), and on failure `e2e-logs` / `backup-restore-logs` (the Compose
state and every service's log, 14 days — throwaway stacks, no real data).

## Dependencies and pins

What CI and a deployment download is pinned to exact content — except what
the list below the table names — and updates arrive as reviewed pull
requests:

| What | Pinned as | Updated by |
|---|---|---|
| GitHub Actions | full commit SHA + `# vX.Y.Z` comment | Dependabot (`github-actions`, one grouped PR) |
| Base images (every `Dockerfile` `FROM`) | `name:tag@sha256:<index digest>` | Dependabot (`docker`, one PR per image across all Dockerfiles: `group-by: dependency-name`) |
| Compose images (postgres, caddy) | same | Dependabot (`docker-compose`); postgres and caddy majors never automatically |
| npm packages | `package-lock.json`; installed with `npm ci` only | Dependabot (`npm`, grouped: production / development minor+patch; Prisma CLI and client together; majors one by one) |
| numpy (recommender) | `recommender/requirements.txt`, every published file hash-listed | `scripts/pin-recommender-requirements.sh <version>` + the sandbox-surface review ([recommender/README.md](recommender/README.md#supply-chain-and-surface-drift)) |
| Sandbox scientific stack | `sandbox/requirements.lock` (closure resolved inside the pinned image, hash-listed) | `scripts/pin-sandbox-requirements.sh` after editing `sandbox/requirements.in` |
| pip-audit (CI) | `security/pip-audit/requirements.txt` (pip-compile, hashes) | Dependabot (`pip`) |
| CI tools: ShellCheck, actionlint, gitleaks, Trivy | version + SHA-256 in `scripts/ci-tools.sh` (the script refuses a mismatch) | by hand (the script's header says how) |
| Node and Python on the runners | exact versions — `.nvmrc`, `PYTHON_VERSION` in `ci.yml` — the releases of the images' `node` and `python` bases | by hand, with the base image (Dependabot does not see them) |
| Runner image | the label `ubuntu-24.04` in `ci.yml` (GitHub updates the image behind it) | by hand |

Not pinned to exact content:

- the Alpine packages the API image installs when it is built
  (`apk add ffmpeg openssl` in `backend/Dockerfile`): Alpine removes a
  superseded version from its repository, so a version pin would break the
  build at the next security fix. An image built later than CI's scan can
  contain newer versions of them than the scanned one; likewise the Debian
  package the sandbox base installs (`libgomp1` in `sandbox/Dockerfile`, the
  OpenMP runtime lightgbm/xgboost wheels need) and the Alpine security
  updates the frontend image applies (`apk upgrade` in `frontend/Dockerfile`);
- the engine binaries the locked Prisma packages download during `npm ci`
  (for their exact version);
- on the runners: the apt packages (`age`; gVisor's `runsc` from its
  repository, whose signing key `scripts/install-gvisor.sh` checks against
  the published fingerprint) and Trivy's vulnerability database, which is
  always the latest on purpose.

The executor and the egress proxy use the Python standard library only
(nothing is installed in their images); the API image keeps no package
manager at run time. The hash-locked Python files are not handed to
Dependabot: their generators hash every file of a release and resolve the
sandbox closure inside the image's interpreter, and a numpy change needs the
surface review — the weekly pip-audit tells you when one of them needs a new
version.

`scripts/check-pins.py` (part of `lint`; tests in
`scripts/test_policy_checks.py`) fails when:

- an action is not pinned by commit SHA with a `# vX.Y.Z` comment;
- an image is not pinned as `name:tag@sha256:<digest>` — in Dockerfiles
  (`Dockerfile`, `Dockerfile.*`, `*.Dockerfile`, `Containerfile`…): `FROM`,
  `COPY --from=` and `RUN --mount=…,from=`, where a bare name must be an
  earlier stage or a named build context declared in a Compose file
  (`additional_contexts`) or a `--build-context` flag; in Compose files
  (`compose*.yml`, `docker-compose*.yml`, `.yaml`): every `image:` except
  the image of a service built from this repository; in workflows:
  `container:` and `services:` images and `docker://` actions;
- one image is pinned to two different references (python, used by four
  Dockerfiles, must move in one change);
- a Dockerfile `ADD`s a URL without `--checksum=`;
- a Dockerfile, workflow or shell script runs `npm install`, `npx` /
  `npm exec` without `--no-install`, or `pip install` without
  `--require-hashes`;
- a Dockerfile, `package-lock.json` or Compose file sits in a directory
  `.github/dependabot.yml` does not cover.

It does not look at `docker run` / `docker pull` in scripts, at OS packages,
or at `scripts/ci-tools.sh` (which checks its own SHA-256 values). The
PostgreSQL image is pinned in one place, `docker-compose.yml`: the backend
test harness, `db:check` and `docker-compose.dev.yml` follow it.

Updating by hand (when Dependabot is not an option or you need it now):

```bash
# An action: the commit behind a release tag (dereference annotated tags: ^{})
git ls-remote https://github.com/actions/checkout refs/tags/v7.0.1 'refs/tags/v7.0.1^{}'
# An image: the multi-platform index digest of a tag
docker buildx imagetools inspect postgres:16.16-alpine --format '{{json .Manifest}}' | jq -r .digest
# npm, with the npm that ships with Node 22 (the lockfiles' npm), lockfile only
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD/backend:/app" -w /app \
  "$(sed -n 's/^FROM \(node:[^ ]*\).*/\1/p' backend/Dockerfile | head -n 1)" \
  npm install --package-lock-only <package>@<version>
# pip-audit's lock (pip-tools on Python 3.12)
cd security/pip-audit && pip-compile --generate-hashes --allow-unsafe --strip-extras requirements.in
```

Reviewing an update PR: CI must be green (the `images` job rescans the new
images; compare the SBOM artifacts when in doubt). A change to
`sandbox/Dockerfile` or `sandbox/requirements.lock` changes the sandbox base
content hash, so every executor rebuilds its base image at the next start
(Python projects are unavailable for a few minutes; existing researcher
environments keep the layers they were built on). A PostgreSQL major is
never an update PR: it needs a dump and restore
([OPERATIONS.md](OPERATIONS.md#updating-a-deployment)). Dependabot waits a
few days before proposing a new release (`cooldown`), so a compromised
release that is withdrawn quickly never reaches a pull request; security
updates are not delayed.

## Scanner findings

The `audit` and `images` jobs fail on findings; the Monday run of `main`
reports advisories published since the last push. For each finding:

1. **Reproduce it** — `scripts/security-scan.sh deps`, `… secrets`, or
   `… images <image>` after building it (tools: `scripts/ci-tools.sh`, and
   `pip install --require-hashes -r security/pip-audit/requirements.txt`).
2. **Fix it by upgrading**, which is almost always possible: an npm package
   through the lockfile (`npm update <package>` in `backend/` or
   `frontend/`, or the pending Dependabot PR), a Python pin by regenerating
   its lock, a base image by taking the new digest (usually already a
   Dependabot PR). Rebuild and rescan.
3. **When there is no fix yet, or the vulnerable code is provably not
   reachable here**, record a reviewed exception in the same pull request:
   `security/audit-exceptions.json` (npm, pip) or `security/trivyignore.yaml`
   (images) — the advisory id, the package (or the binary's path in the
   image), *why* it is acceptable and what would change that, and an expiry
   at most 90 days ahead. In `trivyignore.yaml` scope every entry with
   `paths` (the binary in the image) or `purls` (the distribution package at
   its exact version, from the finding's PURL in Trivy's JSON report), or it
   silences the finding in every image. `scripts/check-exceptions.py` (part
   of `lint`) rejects an entry without a reason, an expiry or (Trivy) a
   scope, or with an expiry more than 90 days ahead. Expired entries fail CI
   again; unused npm/pip entries are reported so they get removed. Current
   exceptions (reviewed 2026-12-13, expire 2027-01-12): two Go modules in
   Caddy 2.11.9, concerning zstd decoding and HTML parsing, neither used by
   `infra/caddy/Caddyfile`. Remove them when an upstream Caddy binary bundles
   the fixes, or re-review before enabling either code path. The Python
   images apply Debian security updates at build time (`apt-get upgrade`);
   the frontend and Caddy images do the same for Alpine (`apk upgrade`). The
   postgres image's `gosu` is not scanned (its upstream policy and the
   reasons are in `security/trivyignore.yaml`).
4. **A secret in the history is never allowlisted.** Revoke or rotate it
   first, then decide with the maintainers whether to rewrite the history.
   Only a value that is provably not a credential (a test marker) goes into
   `security/gitleaks.toml`, scoped to its file and exact value.

Lower npm severities and development-only advisories are warnings, not
failures: annotations, also listed on the `audit` job's summary page (the
Monday run included). Dependabot proposes their fixes.

## Local files and secrets

Local `.env` files, uploaded media, virtual environments,
dependency directories, and build output are intentionally ignored. Commit
only `.env.example` templates, and keep every example value non-sensitive.
Never put participant data or real integration keys in fixtures, screenshots,
issues, or commits.

## Pull-request checklist

- The focused tests and `./scripts/check.sh` pass (lint must report zero warnings).
- New behavior has a regression test at the appropriate boundary.
- API and architecture documentation match the implementation.
- No database, upload, build output, credential, or participant data is staged.
- New images and actions are pinned by digest/SHA, lockfiles are committed
  with their manifests, and scanner findings are fixed or carry a reviewed,
  expiring exception ([Scanner findings](#scanner-findings)).
- The change stays focused enough to explain and review as one unit.
