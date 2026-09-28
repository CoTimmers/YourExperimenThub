# Contributing

This guide is the shortest path from a fresh clone to a safe, reviewable
change. The root [README](README.md) explains the product; the
[architecture guide](ARCHITECTURE.md) explains the design constraints; and the
[API contract](API-CONTRACT.md) is the source of truth for HTTP behavior.

## Set up a local environment

Install Node.js 20.19+ (22 recommended), npm, and Python 3.10+ (3.12
recommended). `ffmpeg` is optional for most development and required for seeded
sample videos, thumbnails, and duration probing.

```bash
./scripts/setup-dev.sh --seed
./scripts/dev.sh
```

Omit `--seed` for an empty database. The setup script is idempotent with
respect to configuration and data: it never overwrites `backend/.env`, and
Prisma schema sync does not request destructive data loss.

If you prefer separate terminals, start each component directly:

```bash
cd recommender && .venv/bin/python main.py
cd backend && npm run dev
cd frontend && npm run dev
```

The ports are 7010 (recommender), 3001 (API), and 5173 (web app).

## Repository map

| Path | Responsibility | Start here when changing… |
|---|---|---|
| `backend/src/modules/` | Fastify routes and domain workflows | API behavior, auth, videos, research data |
| `backend/prisma/` | SQLite development schema and demo seed | persisted data or sample content |
| `backend/test/` | HTTP and domain integration tests | backend behavior and regressions |
| `frontend/src/pages/` | Route-level React screens | a page or user journey |
| `frontend/src/components/` | Shared React UI | reusable interface elements |
| `frontend/src/api/` | Typed API client | browser/server communication |
| `frontend/src/lib/` | Experiment models and client domain logic | builders, algorithms, filters, exports |
| `recommender/research_pipeline.py` | Validated, isolated Python ranking pipeline | research algorithms or sandbox rules |
| `recommender/main.py` | Recommender HTTP service | ranking endpoints and service limits |
| `infra/` and `docker-compose.yml` | Production-style runtime | proxying, containers, or service topology |
| `scripts/` | Setup, checks, and end-to-end smoke tests | repository-wide automation |

## Make a change

Backend modules usually keep route registration and domain behavior together.
Reuse helpers in `backend/src/lib/` (pagination cursors, rate-limit classes in
`rate-limits.ts`, visibility in `videos.ts`), validate inputs at the route
boundary, and enforce ownership and visibility on the server. If persisted data
changes, update `backend/prisma/schema.prisma`, run `npm run db:push` from
`backend/`, generate the matching Postgres migration with
`scripts/postgres-migration.sh <name>` (needs Docker; review the SQL — renames
become DROP + ADD unless edited), and update the seed if newcomers need
representative data.

Frontend pages should call typed functions from `frontend/src/api/endpoints.ts`.
Keep wire types in `frontend/src/api/types.ts`, reusable UI in `components/`,
and experiment-domain behavior in `lib/`. Published experiments must never
trust browser storage as their source of truth. Research enums and limits the
UI enforces live in `frontend/src/lib/experimentContract.ts`; a backend test
compares them with the backend Zod schemas, so change both sides together.

The recommender is a security boundary. Changes to the custom-code language,
imports, resource limits, or runtime guards need both positive pipeline tests
and negative escape-regression tests. Read `recommender/README.md` before
modifying its sandbox. Its dependencies are hash-pinned
(`scripts/pin-recommender-requirements.sh <version>`) and
`test_sandbox_surface.py` fails when an upgrade changes what researcher code
can reach; review the diff before regenerating the baseline.

When an endpoint, response shape, visibility rule, or error changes, update
`API-CONTRACT.md` in the same commit. When a dependency or scaling assumption
changes, update `ARCHITECTURE.md`.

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

Backend integration tests build the real app with `buildTestApp()` and create
users with `createTestUser()` (`backend/test/helpers/`); every test file gets
its own copy of a freshly pushed SQLite schema, so no external service is
needed. Use `buildApp({ rateLimit: true })` in suites that exercise rate
limits. Frontend unit tests live next to the code (`*.test.ts`, vitest; add
`// @vitest-environment jsdom` for browser APIs).

## Local files and secrets

Local `.env` files, SQLite databases, uploaded media, virtual environments,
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
