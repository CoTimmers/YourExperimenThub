# Contributing

This guide is the shortest path from a fresh clone to a safe, reviewable
change. The root [README](README.md) explains the product; the
[architecture guide](ARCHITECTURE.md) explains the design constraints; and the
[API contract](API-CONTRACT.md) is the source of truth for HTTP behavior.

## Set up a local environment

Install Node.js 20.19+ (22 recommended), npm, Python 3.10+ (3.12
recommended), and Docker with Compose v2: the database is PostgreSQL in every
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
API then refuses to start with the development `JWT_SECRET`. The backend tests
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
block with its own `add_header`, which would drop them all).

Account deletion (`backend/src/modules/account/deletion.ts`) is replayed after
a restore from the deletion journal (`deletion-journal.ts`): keep the purge
idempotent, and record every new kind of account deletion in the journal.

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

For a running Docker stack, also exercise the user journey:

```bash
export RESEARCHER_SIGNUP_CODE=<the code from your .env>
node scripts/e2e-smoke.mjs
node scripts/e2e-research-algorithm.mjs http://localhost:8080
```

`e2e-smoke.mjs` targets `http://localhost:8080` and `e2e-research-algorithm.mjs`
the API on `http://localhost:3001` by default; pass a URL argument or set
`BASE_URL` to target another deployment. Both register researcher accounts, so
they send `RESEARCHER_SIGNUP_CODE` when it is set.

Changes to volumes, to where media files live, or to columns that hold media
keys also concern the backups: `scripts/backup-lib.sh` (`db_media_references`)
lists the columns that reference media files, and
`scripts/test-backup-restore.sh` (it builds and removes its own throwaway
stack, see [OPERATIONS.md](OPERATIONS.md#testing-the-tools)) must still pass.

Backend integration tests build the real app with `buildTestApp()` and create
users with `createTestUser()` (`backend/test/helpers/`). They run on
PostgreSQL, never on the development database: the vitest global setup
(`backend/test/setup/global-db.ts`) uses `TEST_DATABASE_URL` when set (any
PostgreSQL 13+ server and a role with `CREATEDB`; the URL's database is only
used to create and drop databases), otherwise it starts — and leaves running for
the next run — the disposable `yeh-test-postgres` container on
`127.0.0.1:55433` (tmpfs storage; `docker rm -f yeh-test-postgres` removes it).
It migrates one template database per run, every test file gets its own clone
(`CREATE DATABASE … TEMPLATE`), so files run in parallel without sharing rows,
and all of the run's databases are dropped at the end. Use
`buildApp({ rateLimit: true })` in suites that exercise rate limits. Frontend unit tests live next to the code (`*.test.ts`, vitest; add
`// @vitest-environment jsdom` for browser APIs).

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
- The change stays focused enough to explain and review as one unit.
