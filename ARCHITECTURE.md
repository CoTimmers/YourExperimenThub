# Architecture

## Overview

```
                    ┌─────────────────────────────┐
   Browser ────────▶│  nginx (frontend container) │
                    │  - serves React static build│
                    │  - proxies /api → API       │
                    │  - proxies /media → API     │
                    │  - global route limits      │
                    └────────────┬────────────────┘
                                 │  edge network (fixed subnet, the only trusted proxy)
                    ┌────────────▼────────────┐
                    │  Fastify API (stateless)│──▶ PostgreSQL (prod) / SQLite (dev)
                    │  JWT auth, Zod, Prisma  │──▶ StorageAdapter (shared volume → S3)
                    │                         │──▶ Python recommender (internal network)
                    └─────────────────────────┘
```

- **Frontend** is a static React SPA with two modes: researcher workspaces for
  configuring experiments, and participant/video routes that preserve the
  YouTube-like viewing experience. It keeps a local editing cache, but the
  server copy of every experiment is authoritative (optimistic concurrency via
  `syncVersion`); assignments, participant events, ranking, invitations and
  synthetic runs are backend-backed.
- **API replicas are stateless for HTTP state** (JWT identity, no sessions, no
  sticky routing). Shared dependencies are the explicit scaling contract:
  1. the **database** — also the coordination point for background work
     (synthetic-run leases, enrichment claims, invitation delivery status), and
  2. the **media store**.
- **Recommendation ranking is externalizable:** the API curates candidate
  videos, attaches lightweight user signals, calls the Python recommender when
  configured, and then hydrates returned IDs through the normal visibility
  rules. Ordinary feeds retain a local fallback. Research experiments execute
  their built-in/custom algorithms and all configured pre/post filters in one
  Python pipeline; every attempt is recorded as a ranking event so researchers
  can see which impressions were served by their algorithm and which by a
  fallback. Custom functions may import a numpy-only allowlisted stack and run
  in bounded child processes (3 s per custom stage, 8 s aggregate per request
  by default); their source never reaches participant browsers.
- **Media scaling constraint (honest version):** with the local-disk
  `StorageAdapter`, *every* API replica MUST mount the same uploads volume —
  this works on a single host (`docker compose up --scale api=N` with a shared
  named volume) or NFS. **Scaling beyond one host requires the S3-compatible
  adapter first**; it is the documented prerequisite, not an optional nicety.
  The `StorageAdapter` is the **only** component allowed to touch media files —
  upload, head sniffing, probe, stream, move, delete and the readiness check
  all go through it — and media URLs (`/media/videos/:id/...`) encode IDs,
  never replica-local paths, so swapping the adapter changes no route code.

## Repository layout

```
backend/
  prisma/schema.prisma      # data model (SQLite dev; Postgres schema derived from it)
  prisma/postgres/migrations/ # committed Postgres migration history (prisma migrate deploy)
  prisma/seed.ts            # demo users/videos (ffmpeg-generated) for instant browsing
  src/
    app.ts                  # buildApp({ rateLimit? }): plugins & routes (reused by tests)
    server.ts               # entrypoint, background supervisors, graceful shutdown, retention
    config.ts               # env parsing (Zod), fail-fast validation
    plugins/                # auth (JWT), error envelope
    lib/                    # storage adapter, ffmpeg, pagination/cursors, rate limits, magic bytes…
    modules/
      auth/                 # register (+ researcher gate), login, cookie refresh/logout, password, me
      channels/  videos/  comments/  subscriptions/  history/  recommendations/
      research/             # routes.ts registers sync / participant / invitation / synthetic /
                            # shared-dataset routes; runner, lease, enrichment, invitations,
                            # ranking events, Python client, published algorithms
  test/                     # vitest: unit tests + app.inject() integration tests, one SQLite copy per file
frontend/
  src/ api/ components/ context/ lib/ pages/   # lib/experimentContract.ts mirrors backend limits
recommender/
  main.py                   # Python HTTP service (stdlib); loopback by default outside Docker
  research_pipeline.py      # validator, runtime guards, sandboxed child processes
  sandbox_surface*.py/json  # reviewed snapshot of the attribute surface reachable from allowlisted modules
infra/nginx.conf, infra/templates/   # static + proxy + CSP + limit_req + optional trusted upstream (real IP)
docker-compose.yml          # postgres + one-shot migrate + recommender + API + frontend
scripts/                    # setup, dev, checks, e2e journeys, Postgres migrations, dependency pinning
```

## Key decisions & scalability rationale

| Concern | Decision | Why it scales / holds |
|---|---|---|
| Identity | Access JWT (15 min, in browser memory only) + rotating refresh token (30 d, SHA-256-hashed at rest) carried in an **HttpOnly, SameSite=Strict cookie scoped to `/api/v1/auth`**; refresh/logout also require the `X-YEH-Session: 1` header (CSRF guard). Rotation is atomic (guarded update — concurrent refreshes can't both win). **Reuse of a rotated token = assumed theft → revoke all of the user's refresh tokens.** Logout and password changes *delete* tokens so a stale device is only a 401, never a theft signal. Password change bumps `authVersion`, invalidating access tokens and private-media tokens (`ver` claim), and starts a fresh session. Browser tabs serialize refreshes with a Web Lock and share tokens over `BroadcastChannel` — this single-flighting is load-bearing: two concurrent refreshes of the same cookie look like reuse and end the session everywhere | Stateless verification on every replica (one user lookup checks `authVersion`); rotation touches the DB only on refresh |
| Researcher accounts | Researcher self-registration is `open` (dev default), `code` (`RESEARCHER_SIGNUP_CODE`, timing-safe compare) or `closed` (production default unless configured) | Only vetted accounts can author Python code, publish algorithms or start LLM runs |
| Pagination | Opaque `cursor` param; keyset per sort — `(publishedAt,id)` for recency, `(viewCount,id)` / `(likeCount,id)` for popularity sorts (drift accepted), `(updatedAt,id)` for research lists; search uses capped offset (≤ 1000). Cursor values are validated (integers in range) → malformed cursors are `400`, never `500` | No deep OFFSET scans on hot feeds; composite indexes back each keyset |
| Counters | Denormalized `viewCount/likeCount/…/subscriberCount` via **single-statement atomic increments** (`UPDATE … SET x = x + 1`) inside the same transaction as the event row; deleting a top-level comment recounts `commentCount` inside its transaction | Hot reads are single-row; increments don't read-modify-write |
| Views | Dedup per viewer per 6 h via unique `(videoId, viewerKey, bucket)` upsert. viewerKey = userId when authed, else server-derived `hash(IP+UA)` — **best-effort anti-replay, not adversarial-proof**. `POST /view` is per-IP rate-limited. A daily retention job deletes dedup rows > 24 h old (indexed on `createdAt`). Authenticated views also upsert watch history (single history write path) | One upsert per view; bounded table; eventual consistency tolerated |
| Streaming | `Range` requests via `StorageAdapter.createReadStream(start,end)`; constant memory per connection. Private media uses a stateless 6 h `mediaToken` (`?t=`, JWT scoped to videoId + owner `authVersion`) valid for stream *and* thumb; player refetches metadata on 401 to re-mint. nginx: `proxy_buffering off` on `/media`, token query param never logged | Offloadable to nginx/S3/CDN later; no server-side token state |
| Search & related | Search isolated behind `searchVideos()`: portable `lower() LIKE` scan; relevance = title > tag > description/channel, ties by recency. Related videos match tags **exactly** (comma-wrapped `LIKE … ESCAPE`, portable SQLite/Postgres). Prod upgrade path behind the same seam: Postgres `pg_trgm`/FTS | Contract stays stable when the engine is swapped |
| Recommendations | Optional for ordinary feeds (≤ 2000 candidates per call), required for recommender experiments. Bounded payloads contain already-visible candidates and interaction signals; responses contain ranked IDs, finite final scores, and bounded warnings. The API ignores unknown IDs and hydrates valid rows itself. Research ranking is capped per experiment and replica (`RESEARCH_PYTHON_MAX_CONCURRENCY_PER_EXPERIMENT`, default 2) so one heavy study cannot starve the shared recommender, and every attempt is stored as a ranking event (`python` / `fallback` + reason) | Researchers can replace ranking logic without handling auth, media, SQL visibility, or frontend contracts; fallbacks are measurable instead of silent |
| Research background work | **Synthetic runs** hold a DB lease (`syntheticRunLeaseId` + heartbeat on every model attempt); a supervisor (boot + every 60 s, safe on N replicas) fails runs whose heartbeat is older than 5 min with `Interrupted: …`; graceful shutdown aborts local runs. **Invitation emails** are sent after the HTTP response with bounded concurrency; per-invitation delivery status is persisted. **Video enrichment** claims rows (`pending → enriching` with a claim id, stale claims recovered after 10 min) in bounded batches shared by the worker and the route | No duplicate execution across replicas, no run stuck in `queued`, no multi-minute HTTP request |
| Uploads | Multipart **streamed to a temp file** (never buffered in memory) → size + extension + declared-MIME + **magic-byte** checks (MP4 `ftyp` brand allowlist, WebM EBML DocType) → renamed into storage under a random UUID key (copy only across filesystems); rejects are deleted. Per-user storage quota (env, default 2 GB) + 10/hour/user rate limit. ffmpeg/ffprobe run with `execFile` (no shell), `-threads 1` (ffmpeg also `-nostdin`), hard timeout, at most two at a time, on our own stored file only; probe failure degrades to `durationSec 0` / no thumb | Large files can't exhaust memory; disk exhaustion capped; no shell/arg injection surface |
| Rate limits | Two layers. (1) nginx `limit_req` on auth, invitation accept and mapped expensive research authoring/ranking/side-effect routes, so those bounds are global. (2) In-app limits keyed **per user** (Bearer JWT subject, verified statelessly) or per IP for anonymous traffic, per replica; `/media` has its own bucket. nginx overwrites `X-Forwarded-For` (after optional real-IP resolution from `NGINX_TRUSTED_PROXIES`); Fastify trusts forwarded headers only from `TRUST_PROXY` = loopback + nginx's fixed `edge` subnet — internal peers such as the recommender cannot forge client IPs | Brute-force and compute/external-side-effect bounds do not multiply with API replicas |

## Database portability (dev SQLite → prod Postgres)

Prisma's datasource `provider` is a static literal — there is **no**
env-based provider switch. The working pattern used here:

- **Dev quick-start:** `schema.prisma` with `provider = "sqlite"` +
  `prisma db push` (no migration files). Zero external services.
- **Prod:** the Docker build derives `prisma/postgres/schema.prisma` from the
  same file (provider swapped) and generates the Postgres client. A dedicated
  one-shot `migrate` service runs **`prisma migrate deploy`** against the
  committed history in `backend/prisma/postgres/migrations/`; every API
  replica waits for it and never writes the schema. The entrypoint refuses to
  start without a migration history.
- **Adding a migration:** edit `schema.prisma` → `npm run db:push` (SQLite) →
  `scripts/postgres-migration.sh <name>` (diffs the committed history against
  the derived schema using a throwaway Postgres shadow database, writes
  `<timestamp>_<name>/migration.sql`, replays the whole history) → review the
  SQL (renames are DROP + ADD unless hand-edited) → commit. CI runs
  `scripts/postgres-migration.sh --check` and fails when the schema is not
  covered. An existing database created by the old `db push` gate is
  baselined once with
  `docker compose run --rm migrate prisma migrate resolve --applied <first_migration_dir>`.
- Portability rules baked into the schema: no Prisma enums (SQLite lacks
  them) — enum-like fields are strings validated by Zod at the boundary; no
  arrays — tags are a normalized comma-separated string, experiment
  configuration lists are JSON strings (a stored value that fails to parse is
  logged with the experiment id).

## Security model

- bcrypt(12) passwords; uniform `Invalid credentials` + dummy-hash compare at
  the same cost (timing-safe); tight nginx-level `/auth` limits.
- Refresh token only in an HttpOnly cookie, access token only in memory, CSRF
  header on cookie-authenticated routes (see Identity above).
- Zod-validated bodies/params/queries; Prisma parameterized queries (the few
  raw SQL statements are parameterized and portable).
- Visibility convention (single source: API-CONTRACT.md): private = owner-only
  404-on-existence, enforced in *every* query that can reach a video —
  including comments, reactions, views, media streams, thumbs, and list joins.
- Ownership checks server-side on every mutation; foreign research resources
  answer 404. Participant and public-dataset payloads are allow-list
  serialized: no researcher id, Python source, emails, personas, prompts, LLM
  audit rows or ranking events.
- Invitation tokens: 256-bit, SHA-256 at rest, expire after
  `INVITATION_TTL_DAYS`, delivered in the URL **fragment** (never sent to
  servers or logged) and accepted through a POST body.
- Third-party keys belong to the researcher: the platform has no OpenRouter or
  YouTube Data API key. A researcher's key is sent with the synthetic run or
  enrichment request that uses it, kept in memory for that work only, and never
  stored or logged; keyless enrichment falls back to public oEmbed fields.
  Email delivery (Resend) is the only operator-provided integration.
- React escaping + no `dangerouslySetInnerHTML`; embedded players are built
  only from validated YouTube IDs on a fixed origin, direct streams only from
  `http(s)` URLs; strict CSP from nginx; `X-Content-Type-Options: nosniff`;
  media served with exact Content-Type.
- CORS locked to the frontend origin (dev uses the Vite proxy — same origin, so
  the cookie session needs no CORS credentials).

## Ops

- **Health:** `/api/v1/healthz` (liveness, dependency-free) and
  `/api/v1/readyz` (DB + writable media through the storage adapter + required
  `ffmpeg` + the configured recommender's sandbox-aware `/readyz`). API
  startup waits for Postgres, the one-shot migration, and recommender health.
- **Restart & resources:** every long-running service has
  `restart: unless-stopped`; the API is capped (`mem_limit`, `pids_limit`,
  sized for Node + two single-threaded ffmpeg processes) with a 40 s
  `stop_grace_period`.
- **Graceful shutdown:** SIGTERM → stop background workers and supervisors →
  abort this process's synthetic runs (`Interrupted: server shutdown`) →
  `fastify.close()` (drain in-flight requests incl. streams) → wait for
  invitation deliveries → Prisma disconnect → exit, with a hard 25 s deadline.
  Dockerfiles use exec form so signals reach node; non-root user.
- **ffmpeg:** installed in the API image (apk). Presence checked at startup —
  missing binaries log a prominent warning and surface in `/readyz`;
  graceful fallback is for bare-metal dev only.
- **nginx specifics** (in `infra/nginx.conf`): `client_max_body_size` matched
  to `MAX_UPLOAD_MB` + headroom; `proxy_request_buffering off` on the upload
  route; `proxy_buffering off` on `/media`; Docker-DNS `resolver 127.0.0.11`
  with the upstream in a variable so scaled replica IPs re-resolve; media
  access logs use a format without the query string (mediaToken never logged);
  optional `NGINX_TRUSTED_PROXIES` (validated at container start) enables
  real-IP resolution behind a TLS terminator or load balancer so limits key on
  real clients.
- **Observability:** pino JSON logs to stdout; nginx generates
  `X-Request-Id` and Fastify adopts it as `req.id`. Internal Python calls carry
  a request ID that the service echoes and includes in bounded JSON logs and
  API failure diagnostics. Research ranking outcomes are queryable per
  experiment (`rankingEvents`). `/healthz` is the uptime hook.
- **Research-code containment:** the boundary for untrusted researcher code is
  the recommender **container**, not the in-process validator. The container is
  non-root with a read-only root filesystem, `cap_drop: ALL` and
  `no-new-privileges`, on an egress-less internal-only network, built from a
  patch-pinned Python image with hash-pinned numpy and no application secrets,
  with process/memory limits and bounded request concurrency (a startup
  self-check lowers concurrency when `MAX_CONCURRENT_REQUESTS ×
  SANDBOX_MEMORY_MB + headroom` exceeds the cgroup limit). Request bodies are
  read under a deadline before a slot is taken. Defense in depth in front of
  that container: the AST validator and guarded `__import__` limit researcher
  code to a numpy-only allowlisted module set; every attribute read goes
  through a guard that refuses non-allowlisted modules by type; each stage runs
  in a fresh short-lived `spawn` child with CPU, address-space (512 MB), file
  size, file-descriptor and core-dump limits; children report back as bounded
  JSON (never pickle) validated by the broker; the broker scrubs its
  environment at startup so children inherit no credentials; outside Docker the
  service binds to loopback only. `recommender/sandbox_surface_baseline.json`
  pins the reachable attribute surface, so a dependency upgrade that widens it
  fails CI until reviewed. Custom stages fail open per candidate by design;
  those cases are surfaced as `stage_errors` ranking events.
- **Retention:** daily job (in-process, idempotent, safe under N replicas)
  deletes `VideoView` dedup rows older than 24 h and expired refresh tokens.

## Dev vs prod

| | Dev | Prod |
|---|---|---|
| DB | SQLite file (`db push`) | PostgreSQL (`prisma migrate deploy` of the committed history) |
| Media | `backend/uploads/` | one shared volume for ALL replicas (single host) → S3 adapter (multi-host) |
| Frontend | Vite dev server proxying `/api` + `/media` | nginx static + proxy |
| Secrets | `.env` development defaults | required JWT and generated Postgres password, fail-fast |
| Researcher sign-up | open | closed unless `RESEARCHER_SIGNUP_CODE` or `ALLOW_OPEN_RESEARCHER_SIGNUP=true` |
| Session cookie | `Secure` off (plain HTTP) | `Secure` on (`COOKIE_SECURE`) |
| Recommender | loopback-only process, no container boundary | hardened container on an internal network |
| Scale | 1 process | `--scale api=N` single host; multi-host after S3 adapter |
