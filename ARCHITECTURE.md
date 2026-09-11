# Architecture

## Overview

```
                    ┌─────────────────────────────┐
   Browser ────────▶│  nginx (frontend container) │
                    │  - serves React static build│
                    │  - proxies /api → API       │
                    │  - proxies /media → API     │
                    │  - global route limits     │
                    └────────────┬────────────────┘
                                 │        (prod: N API replicas, one ingress)
                    ┌────────────▼────────────┐
                    │  Fastify API (stateless)│──▶ PostgreSQL (prod) / SQLite (dev)
                    │  JWT auth, Zod, Prisma  │──▶ StorageAdapter (shared volume → S3)
                    │                          │──▶ Python Recommender (optional)
                    └─────────────────────────┘
```

- **Frontend** is a static React SPA with two modes: researcher workspaces for
  configuring experiments, and participant/video routes that preserve the
  YouTube-like viewing experience. It keeps a local editing cache, while
  experiment ownership, synchronized definitions/data, assignments, and
  participant events are backend-backed.
- **API replicas are stateless for application state** (JWT identity, no
  sessions, no sticky routing). Two shared dependencies remain and are the
  explicit scaling contract:
  1. the **database**, and
  2. the **media store**.
- **Recommendation ranking is externalizable:** the API curates candidate
  videos, attaches lightweight user signals, calls the Python recommender when
  configured, and then hydrates returned IDs through the normal visibility
  rules. Ordinary feeds retain a local fallback. Research experiments execute
  their built-in/custom algorithms and all configured pre/post filters in one
  Python pipeline; custom functions may import a numpy-only allowlisted stack
  (numpy + curated numeric stdlib) and run in bounded child processes
  under env-tunable wall budgets (3 s per custom stage, 8 s aggregate per
  request by default), their source never reaches participant browsers, and
  a synthetic recommendation run fails visibly instead of silently bypassing
  configured methods.
- **Media scaling constraint (honest version):** with the local-disk
  `StorageAdapter`, *every* API replica MUST mount the same uploads volume —
  this works on a single host (`docker compose up --scale api=N` with a shared
  named volume) or NFS. **Scaling beyond one host requires the S3-compatible
  adapter first**; it is the documented prerequisite, not an optional nicety.
  The `StorageAdapter` is the **only** component allowed to touch media files —
  upload, probe, stream, delete all go through it — and media URLs
  (`/media/videos/:id/...`) encode IDs, never replica-local paths, so swapping
  the adapter changes no route code.

## Repository layout

```
backend/
  prisma/schema.prisma      # data model (SQLite dev; see DB portability below)
  prisma/seed.ts            # demo users/videos (ffmpeg-generated) for instant browsing
  src/
    app.ts                  # buildApp(): plugins & routes (reused by tests)
    server.ts               # entrypoint + graceful shutdown + retention job
    config.ts               # env parsing (Zod), fail-fast in production
    plugins/                # auth (JWT), error envelope
    lib/                    # storage adapter, ffmpeg, pagination, magic bytes…
    modules/
      auth/                 # register, login, refresh (rotation), logout, password, me
      channels/  videos/  comments/  subscriptions/  history/
  test/                     # vitest integration tests via app.inject()
frontend/
  src/ api/ components/ pages/ context/
recommender/
  main.py                    # Python HTTP recommender (stdlib service; sandbox ships numpy only)
infra/nginx.conf            # static + proxy + CSP + limit_req + XFF contract
docker-compose.yml          # postgres + migration + recommender + API + frontend
scripts/e2e-smoke.mjs       # boots stack, exercises full user journey over HTTP
```

## Key decisions & scalability rationale

| Concern | Decision | Why it scales / holds |
|---|---|---|
| Identity | Access JWT (15 min) + rotating refresh token (30 d, SHA-256-hashed at rest). Rotation is atomic (guarded update — concurrent refreshes can't both win). **Reuse of a rotated token = assumed theft → revoke all of the user's refresh tokens.** Password change revokes all. Logout needs only the refresh token itself | Stateless verification on every replica; revocation/rotation touch the DB only on refresh |
| Pagination | Opaque `cursor` param; keyset per sort — `(publishedAt,id)` for recency, `(viewCount,id)` / `(likeCount,id)` for popularity sorts (drift accepted); search uses capped offset (≤ 1000) | No deep OFFSET scans on hot feeds; composite indexes back each keyset |
| Counters | Denormalized `viewCount/likeCount/…/subscriberCount` via **single-statement atomic increments** (`UPDATE … SET x = x + 1`) inside the same transaction as the event row, counter update last to minimize lock hold | Hot reads are single-row; increments don't read-modify-write |
| Views | Dedup per viewer per 6 h via unique `(videoId, viewerKey, bucket)` upsert. viewerKey = userId when authed, else server-derived `hash(IP+UA)` — **best-effort anti-replay, not adversarial-proof** (honest claim). `POST /view` is per-IP rate-limited. A daily retention job deletes dedup rows > 24 h old, so the table is self-limiting. Authenticated views also upsert watch history (single history write path) | One upsert per view; bounded table; eventual consistency tolerated |
| Streaming | `Range` requests via `StorageAdapter.createReadStream(start,end)`; constant memory per connection. Private media uses a stateless 6 h `mediaToken` (`?t=`, JWT scoped to videoId+purpose) valid for stream *and* thumb; player refetches metadata on 401 to re-mint. nginx: `proxy_buffering off` on `/media`, token query param never logged | Offloadable to nginx/S3/CDN later; no server-side token state |
| Search | Isolated behind `searchVideos()`: portable `lower() LIKE` scan now; relevance = title > tag > description/channel, ties by recency. Prod upgrade path behind the same seam: Postgres `pg_trgm`/FTS | Contract stays stable when the engine is swapped |
| Recommendations | Optional for ordinary feeds, required for recommender experiments. Bounded payloads contain already-visible candidates and interaction signals; responses contain ranked IDs, finite final scores, and bounded fallback warnings. The API ignores unknown IDs and hydrates valid rows itself | Researchers can replace ranking logic without handling auth, media, SQL visibility, or frontend contracts |
| Uploads | Multipart **streamed to a temp file** (never buffered in memory) → size + extension + declared-MIME + **magic-byte** checks → moved into storage under a random UUID key; rejects are deleted. Per-user storage quota (env, default 2 GB) + 10/hour rate limit. ffmpeg/ffprobe run with `execFile` (no shell), `-nostdin`, hard timeout, on our own stored file only; probe runs inline in the request (seconds), failure degrades to `durationSec 0` / no thumb | Large files can't exhaust memory; disk exhaustion capped; no shell/arg injection surface |
| Rate limits | Two layers. (1) nginx `limit_req` on auth and mapped expensive research authoring/ranking/side-effect routes, so those bounds are global. (2) In-app limits for remaining traffic are explicitly per-replica. nginx overwrites `X-Forwarded-For`; Fastify accepts forwarded headers only from the configured loopback/private ingress CIDRs | Brute-force and compute/external-side-effect bounds do not multiply with API replicas |

## Database portability (dev SQLite → prod Postgres)

Prisma's datasource `provider` is a static literal — there is **no**
env-based provider switch. The working pattern used here:

- **Dev quick-start:** `schema.prisma` with `provider = "sqlite"` +
  `prisma db push` (no migration files). Zero external services.
- **Prod:** the Docker build generates the Postgres Prisma client. A dedicated
  one-shot `migrate` service derives the Postgres schema and runs `prisma db
  push` without `--accept-data-loss`; every API replica waits for it and skips
  schema writes. Replace this with `prisma migrate deploy` once Postgres
  migrations are authored.
- Portability rules baked into the schema: no Prisma enums (SQLite lacks
  them) — enum-like fields are strings validated by Zod at the boundary; no
  arrays — tags are a normalized comma-separated string.

## Security model

- bcrypt(12) passwords; uniform `Invalid credentials` + dummy-hash compare
  (timing-safe); tight nginx-level `/auth` limits.
- Zod-validated bodies/params/queries; Prisma parameterized queries.
- Visibility convention (single source: API-CONTRACT.md): private = owner-only
  404-on-existence, enforced in *every* query that can reach a video —
  including comments, reactions, views, media streams, thumbs, and list joins.
- Ownership checks server-side on every mutation.
- React escaping + no `dangerouslySetInnerHTML`; strict CSP from nginx;
  `X-Content-Type-Options: nosniff`; media served with exact Content-Type.
- CORS locked to the frontend origin (dev uses the Vite proxy — no CORS).

## Ops

- **Health:** `/api/v1/healthz` (liveness, dependency-free) and
  `/api/v1/readyz` (DB + writable media + required `ffmpeg` + the configured
  recommender's sandbox-aware `/readyz`). API startup waits for Postgres, the
  one-shot schema task, and recommender health.
- **Graceful shutdown:** SIGTERM → `fastify.close()` (stop accepting, drain
  in-flight incl. streams) → Prisma disconnect → exit. Dockerfiles use exec
  form so signals reach node; non-root user.
- **ffmpeg:** installed in the API image (apk). Presence checked at startup —
  missing binaries log a prominent warning and surface in `/readyz`;
  graceful fallback is for bare-metal dev only.
- **nginx specifics** (in `infra/nginx.conf`): `client_max_body_size` matched
  to `MAX_UPLOAD_MB` + headroom; `proxy_request_buffering off` on the upload
  route; `proxy_buffering off` on `/media`; Docker-DNS `resolver 127.0.0.11`
  with the upstream in a variable so scaled replica IPs re-resolve; media
  access logs use a format without the query string (mediaToken never logged).
- **Observability:** pino JSON logs to stdout; nginx generates
  `X-Request-Id` and Fastify adopts it as `req.id`. Internal Python calls carry
  a request ID that the service echoes and includes in bounded JSON logs and
  API failure diagnostics. `/healthz` is the uptime hook.
- **Research-code containment:** the boundary for untrusted researcher code is
  the recommender **container**, not the in-process validator. The container is
  non-root with a read-only root filesystem, `cap_drop: ALL` and
  `no-new-privileges`, on an egress-less internal-only network, built from an
  image that carries no application secrets, with process/memory limits and
  bounded request concurrency. The in-process AST validator and guarded
  `__import__` — which limit researcher code to a numpy-only allowlisted module
  set and run each stage under env-tunable wall budgets (3 s per custom stage,
  8 s aggregate per ranking request by default) in short-lived
  resource-limited child processes (512 MB address-space cap by default) — are
  **defense-in-depth in front of that container, not the boundary themselves**.
  The preloaded numpy stack (BLAS pinned to one thread) is imported before
  resource limits apply so import cost never eats the execution budget.
- **Retention:** daily job (in-process, idempotent, safe under N replicas)
  deletes `VideoView` dedup rows older than 24 h.

## Dev vs prod

| | Dev | Prod |
|---|---|---|
| DB | SQLite file (`db push`) | PostgreSQL (one-shot schema gate) |
| Media | `backend/uploads/` | one shared volume for ALL replicas (single host) → S3 adapter (multi-host) |
| Frontend | Vite dev server proxying `/api` + `/media` | nginx static + proxy |
| Secrets | `.env` development defaults | required JWT and generated Postgres password, fail-fast |
| Scale | 1 process | `--scale api=N` single host; multi-host after S3 adapter |
