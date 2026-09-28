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
                    │  Fastify API (stateless)│──▶ PostgreSQL (every environment)
                    │  JWT auth, Zod, Prisma  │──▶ StorageAdapter (shared volume → S3)
                    │                         │──▶ Python recommender (internal network)
                    │                         │──▶ Sandbox executor (optional, internal network)
                    └─────────────────────────┘           │ Docker socket
                                                          ▼
                                     gVisor sandboxes, one per experiment (no network)
                                     environment builds → egress proxy → PyPI only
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
  fallback. Researchers write either **quick functions** (`pre_filter`,
  `score_candidate`, `post_filter`) executed by the recommender's restricted
  sandbox (numpy-only allowlist, 3 s per stage, 8 s per request), or **Python
  projects** — several files, classes, pandas/scipy/scikit-learn and their own
  pinned packages — executed by the optional sandbox executor in gVisor
  containers. Their source never reaches participant browsers.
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
  prisma/schema.prisma      # data model (PostgreSQL)
  prisma/migrations/        # committed migration history (prisma migrate deploy everywhere)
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
  test/                     # vitest: unit + app.inject() integration tests, one PostgreSQL database per file
frontend/
  src/ api/ components/ context/ lib/ pages/   # lib/experimentContract.ts mirrors backend limits
executor/                   # sandbox executor (stdlib Python): Docker CLI driver, warm sandbox pool,
                            # environment builds, validation — the only component that drives Docker
sandbox/                    # base image scientific-cpu-1 (hash-pinned), in-sandbox agent, `yeh` SDK
infra/egress-proxy/         # CONNECT-only proxy allowing pypi.org / files.pythonhosted.org for builds
recommender/
  main.py                   # Python HTTP service (stdlib); loopback by default outside Docker
  research_pipeline.py      # validator, runtime guards, sandboxed child processes
  sandbox_surface*.py/json  # reviewed snapshot of the attribute surface reachable from allowlisted modules
infra/nginx.conf, infra/templates/   # static + proxy + CSP + limit_req + optional trusted upstream (real IP)
docker-compose.yml          # postgres + one-shot migrate + recommender + API + frontend
docker-compose.executor.yml # opt-in overlay: executor + egress proxy + API wiring
docker-compose.dev.yml      # development PostgreSQL only (127.0.0.1:55432)
scripts/                    # setup, dev, checks (incl. db-check.sh), e2e journeys, dependency pinning
```

## Key decisions & scalability rationale

| Concern | Decision | Why it scales / holds |
|---|---|---|
| Identity | Access JWT (15 min, in browser memory only) + rotating refresh token (30 d, SHA-256-hashed at rest) carried in an **HttpOnly, SameSite=Strict cookie scoped to `/api/v1/auth`**; refresh/logout also require the `X-YEH-Session: 1` header (CSRF guard). Rotation is atomic (guarded update — concurrent refreshes can't both win). **Reuse of a rotated token = assumed theft → revoke all of the user's refresh tokens.** Logout and password changes *delete* tokens so a stale device is only a 401, never a theft signal. Password change bumps `authVersion`, invalidating access tokens and private-media tokens (`ver` claim), and starts a fresh session. Browser tabs serialize refreshes with a Web Lock and share tokens over `BroadcastChannel` — this single-flighting is load-bearing: two concurrent refreshes of the same cookie look like reuse and end the session everywhere | Stateless verification on every replica (one user lookup checks `authVersion`); rotation touches the DB only on refresh |
| Researcher accounts | Researcher self-registration is `open` (dev default), `code` (`RESEARCHER_SIGNUP_CODE`, timing-safe compare) or `closed` (production default unless configured) | Only vetted accounts can author Python code, publish algorithms or start LLM runs |
| Pagination | Opaque `cursor` param; keyset per sort — `(publishedAt,id)` for recency, `(viewCount,id)` / `(likeCount,id)` for popularity sorts (drift accepted), `(updatedAt,id)` for research lists; search uses capped offset (≤ 1000). Cursor values are validated (integers in range) → malformed cursors are `400`, never `500` | No deep OFFSET scans on hot feeds; composite indexes back each keyset |
| Counters | Denormalized `viewCount/likeCount/…/subscriberCount` via **single-statement atomic increments** (`UPDATE … SET x = x + 1`) inside the same transaction as the event row. Where a transaction decides from what it read (reaction state → delta, top-level comment delete → `commentCount` recount, participant join → `participantCount` recount) it first locks the parent row (`SELECT … FOR UPDATE`), because PostgreSQL's READ COMMITTED would otherwise let two such transactions miss each other's writes | Hot reads are single-row; increments don't read-modify-write |
| Views | Dedup per viewer per 6 h via unique `(videoId, viewerKey, bucket)` upsert. viewerKey = userId when authed, else server-derived `hash(IP+UA)` — **best-effort anti-replay, not adversarial-proof**. `POST /view` is per-IP rate-limited. A daily retention job deletes dedup rows > 24 h old (indexed on `createdAt`). Authenticated views also upsert watch history (single history write path) | One upsert per view; bounded table; eventual consistency tolerated |
| Streaming | `Range` requests via `StorageAdapter.createReadStream(start,end)`; constant memory per connection. Private media uses a stateless 6 h `mediaToken` (`?t=`, JWT scoped to videoId + owner `authVersion`) valid for stream *and* thumb; player refetches metadata on 401 to re-mint. nginx: `proxy_buffering off` on `/media`, token query param never logged | Offloadable to nginx/S3/CDN later; no server-side token state |
| Search & related | Search isolated behind `searchVideos()`: escaped `ILIKE '%…%'` over title, tags, description and channel name/handle, each backed by a `pg_trgm` GIN index (tags through the indexed `video_tags_text(tags)`, the comma-joined text[]); video and channel predicates are separate `UNION` arms so each is a bitmap OR of index scans. Relevance = title > tag > description/channel, ties by recency. Related videos match whole tags with array overlap (`tags && …`, GIN index). Full-text search would slot in behind the same seam | Contract stays stable when the engine is swapped; substring search does not scan the catalog |
| Recommendations | Optional for ordinary feeds (≤ 2000 candidates per call), required for recommender experiments. Bounded payloads contain already-visible candidates and interaction signals; responses contain ranked IDs, finite final scores, and bounded warnings. The API ignores unknown IDs and hydrates valid rows itself. Research ranking is capped per experiment and replica (`RESEARCH_PYTHON_MAX_CONCURRENCY_PER_EXPERIMENT`, default 2) so one heavy study cannot starve the shared recommender, and every attempt is stored as a ranking event (`python` / `fallback` + reason) | Researchers can replace ranking logic without handling auth, media, SQL visibility, or frontend contracts; fallbacks are measurable instead of silent |
| Research background work | **Synthetic runs** hold a DB lease (`syntheticRunLeaseId` + heartbeat on every model attempt); a supervisor (boot + every 60 s, safe on N replicas) fails runs whose heartbeat is older than 5 min with `Interrupted: …`; graceful shutdown aborts local runs. **Invitation emails** are sent after the HTTP response with bounded concurrency; per-invitation delivery status is persisted. **Video enrichment** claims rows (`pending → enriching` with a claim id, stale claims recovered after 10 min) in bounded batches shared by the worker and the route | No duplicate execution across replicas, no run stuck in `queued`, no multi-minute HTTP request |
| Uploads | Multipart **streamed to a temp file** (never buffered in memory) → size + extension + declared-MIME + **magic-byte** checks (MP4 `ftyp` brand allowlist, WebM EBML DocType) → renamed into storage under a random UUID key (copy only across filesystems); rejects are deleted. Per-user storage quota (env, default 2 GB) + 10/hour/user rate limit. ffmpeg/ffprobe run with `execFile` (no shell), `-threads 1` (ffmpeg also `-nostdin`), hard timeout, at most two at a time, on our own stored file only; probe failure degrades to `durationSec 0` / no thumb | Large files can't exhaust memory; disk exhaustion capped; no shell/arg injection surface |
| Python projects | A researcher's project (≤ 20 files, `recommender.py` defining `class Recommender` with optional `fit(dataset)` and `rank(request) → {videoId: score}`) runs in a container started by the **executor** with fixed options: runtime `runsc` (gVisor), no network, read-only image, `/tmp` + `/work` as size-capped tmpfs, 1 CPU, 1 GB, 64 processes, no capabilities, non-root. Files and data travel as JSON lines over stdin/stdout. One **warm sandbox per experiment** (keyed by project hash, image and dataset version) keeps the fitted model for 10 min (≤ 6 in total, LRU); a cold start keeps warming even if the API stops waiting, and repeated start failures fall back immediately for 5 min. **Environments** are a shared read-only base (`scientific-cpu-1`: Python 3.12 + numpy, scipy, pandas, scikit-learn, CPU only) plus one small content-addressed layer per distinct requirement set, built from binary wheels only in a tmpfs capped at 500 MB, through a proxy that reaches only PyPI. Quotas: 3 environments / 1 GB of layers per researcher, 20 GB for the platform, 7 200 CPU-seconds per day per researcher for validations, fits, builds and synthetic runs | Researchers get real Python without the executor host growing without bound; disk use is the base once plus deltas; nothing persists from executions |
| Rate limits | Two layers. (1) nginx `limit_req` on auth, invitation accept and mapped expensive research authoring/ranking/side-effect routes, so those bounds are global. (2) In-app limits keyed **per user** (Bearer JWT subject, verified statelessly) or per IP for anonymous traffic, per replica; `/media` has its own bucket. nginx overwrites `X-Forwarded-For` (after optional real-IP resolution from `NGINX_TRUSTED_PROXIES`); Fastify trusts forwarded headers only from `TRUST_PROXY` = loopback + nginx's fixed `edge` subnet — internal peers such as the recommender cannot forge client IPs | Brute-force and compute/external-side-effect bounds do not multiply with API replicas |

## Database: PostgreSQL everywhere

Development, tests, CI and production all run PostgreSQL 16 with the same
`backend/prisma/schema.prisma` and the same committed migration history in
`backend/prisma/migrations/`, so behaviour seen in development (transaction
isolation, locking, collation, case-sensitive `LIKE`, NUL rejection) is the
production behaviour.

- **Schema changes** are always migrations: edit `schema.prisma` →
  `npm run db:migrate -- --name <change>` (`prisma migrate dev` against the
  development database) → review the SQL (renames are DROP + ADD unless
  hand-edited) → commit it with the schema change
  ([CONTRIBUTING.md](CONTRIBUTING.md#database-migrations)).
  `npm run db:check` (`scripts/db-check.sh`: `prisma migrate diff
  --from-migrations … --to-schema-datamodel … --exit-code` on a throwaway
  shadow database) fails when the schema has changes no migration covers; CI
  runs it.
- **Every environment applies migrations the same way — `prisma migrate
  deploy`**, which only ever runs reviewed SQL files in order: development via
  `scripts/setup-dev.sh`/`scripts/dev.sh`, tests on a per-run template
  database, production in the one-shot Compose `migrate` service. API replicas
  wait for that service and never write the schema; the entrypoint refuses to
  start without a migration history.
- **Transactions** run at READ COMMITTED. Read-then-write sequences either
  write conditionally on what they read (`updateMany` + `count`: token
  rotation, sync versions, run leases, enrichment claims) or first lock the row
  every competing writer touches (`lockRowForUpdate()` in `src/lib/prisma.ts`).
  List queries always end their `orderBy` with a unique key.
- **Native types.** Zod still validates every write at the boundary; the
  database types then hold the same invariants (migration `native_types`):
  - **Enums** for every column whose values are closed in the code (every
    writer is a Zod enum or a server constant): account type, video
    visibility, reaction type, experiment status / purpose / training-video
    selection / participant mode / synthetic run status / assignment mode /
    custom-algorithm mode, invitation delivery status, LLM call type / phase /
    status / result status, ranking outcome / reason / source, environment
    status. The API emits the same strings; the two empty-string values keep
    the empty label in the database behind named Prisma members
    (`RankingReason.none`, `InvitationDeliveryStatus.legacy`, `@map("")`),
    translated where rows become payloads (`rankingReasonWire()`).
  - **`jsonb`** for structured values: the experiment's participant emails,
    personas, algorithms, published-algorithm snapshots, project files,
    filter methods, feedback types and questions; ranking-event `warnings`;
    environment `packages` — each CHECK-constrained to an array (project files:
    an object), so readers need no parse or fallback. `metadataJson` (research
    videos) and `parsedAnswer` (LLM calls) are nullable jsonb carried as JSON
    text on the wire: SQL NULL is `""`, anything else must be JSON text
    (`400 VALIDATION` otherwise). jsonb stores object keys in its own order;
    draft objects (personas, questions, snapshots) are re-emitted in their
    schema order, while free-form JSON text (`metadataJson`, `parsedAnswer`)
    and project-file maps come back in jsonb's order (same JSON value).
  - **`text[]`** for video tags (trimmed, lowercase, unique, non-empty; a CHECK
    forbids empty elements) with a GIN index; the API still takes a
    comma-separated string on upload/patch and returns `tags: string[]`.
  - **CHECK constraints** (hand-written SQL; Prisma does not model them and
    `db:check` ignores them): counters and sizes are never negative
    (`viewCount`, `likeCount`, `dislikeCount`, `commentCount`, `fileSize`,
    `subscriberCount`, `storageUsedBytes`, `authVersion`, comment
    `likeCount`/`replyCount`, `participantCount`, `syncVersion`,
    `nextAssignmentIndex`, synthetic run counters, ranking-event counts and
    latency, environment `sizeBytes`, compute `cpuMs`), plus the jsonb shapes
    above.
  - **Extension:** the migration runs `CREATE EXTENSION IF NOT EXISTS
    pg_trgm` (a trusted extension since PostgreSQL 13: the role running
    `migrate deploy` needs `CREATE` on the database; managed services ship it).
  - **Text on purpose:** columns the API contract leaves open stay `text`, since
    an enum would turn accepted requests into `400`s or rewrite stored values:
    `datasetMode` and `videoFormat` (any 1–40 characters in the draft schema;
    imports use values such as `platform` or `imported`), research-video
    `enrichmentStatus` (any string ≤ 80 in the sync schema) and `tags`
    (imported `a|b` / `a,b` text echoed verbatim), feedback-question `type`
    and questionnaire `questionType` (any string ≤ 80), participant `source` /
    `assignmentSource`, interaction `eventType` / `source` / `metadata`
    (imported rows carry any value; metadata is free-form client text), and
    the experiment's raw import blobs (`videoIds`, `interactions`, `metadata`,
    `userIds`). `rawAnswer` keeps the model output verbatim (it may not be
    JSON).

| | Development | Tests / CI | Production |
|---|---|---|---|
| Server | `docker-compose.dev.yml` (`yeh-dev-postgres`, `127.0.0.1:55432`, volume `yeh-dev-pgdata`) | `TEST_DATABASE_URL` (CI: a `postgres:16-alpine` service), else the disposable `yeh-test-postgres` container (`127.0.0.1:55433`, tmpfs) | `postgres` service of `docker-compose.yml` on an internal network |
| Schema | `db:deploy` on setup and each `dev.sh` start; `db:migrate` to author | `migrate deploy` into one template per run, cloned per test file | one-shot `migrate` service (`migrate deploy`) |
| Data | seed on request (`--seed`) | dropped after each file / run | persistent `pgdata` volume |

## Security model

- bcrypt(12) passwords; uniform `Invalid credentials` + dummy-hash compare at
  the same cost (timing-safe); tight nginx-level `/auth` limits.
- Refresh token only in an HttpOnly cookie, access token only in memory, CSRF
  header on cookie-authenticated routes (see Identity above).
- Zod-validated bodies/params/queries; Prisma parameterized queries (the few
  raw SQL statements are parameterized). Input containing U+0000, which
  PostgreSQL text cannot store, is rejected with `400` before any query.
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
- **The sandbox executor is the most privileged component**: it mounts the
  host's Docker socket (root-equivalent). It is reachable only from the API on
  an internal network, authenticates every call with a bearer token, builds
  every container option in code (request input never becomes a Docker
  option), never runs researcher code itself, and parses sandbox output as
  untrusted (size-capped, strict JSON). Researcher code runs only in gVisor
  sandboxes; `runc` is refused unless explicitly allowed for development.
  Phase 3 (Kata/Firecracker micro-VMs on dedicated execution hosts) is a
  runtime switch plus infrastructure, see `executor/README.md`.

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
- **Python projects (executor tier):** the boundary is the gVisor sandbox
  (user-space kernel; systrap platform, no `/dev/kvm` needed — the host must be
  a real VM, not an OpenVZ/LXC container). `scripts/install-gvisor.sh`
  installs and registers `runsc`. The executor removes orphaned sandboxes at
  startup, (re)builds the base image when missing, and reports its runtime in
  `/readyz`; the API's own readiness never depends on it (projects fall back,
  the rest of the platform stays up). Failures in researcher code are
  `project_error` ranking events.
- **Retention:** daily job (in-process, idempotent, safe under N replicas)
  deletes `VideoView` dedup rows older than 24 h and expired refresh tokens.

## Dev vs prod

| | Dev | Prod |
|---|---|---|
| DB | PostgreSQL container (`docker-compose.dev.yml`), `prisma migrate deploy` of the committed history | PostgreSQL (`prisma migrate deploy` of the same history by the one-shot `migrate` service) |
| Media | `backend/uploads/` | one shared volume for ALL replicas (single host) → S3 adapter (multi-host) |
| Frontend | Vite dev server proxying `/api` + `/media` | nginx static + proxy |
| Secrets | `.env` development defaults | required JWT and generated Postgres password, fail-fast |
| Researcher sign-up | open | closed unless `RESEARCHER_SIGNUP_CODE` or `ALLOW_OPEN_RESEARCHER_SIGNUP=true` |
| Session cookie | `Secure` off (plain HTTP) | `Secure` on (`COOKIE_SECURE`) |
| Recommender | loopback-only process, no container boundary | hardened container on an internal network |
| Python projects | optional: `DEV_EXECUTOR=1 ./scripts/dev.sh` runs the executor with `runc` (explicitly insecure) | executor overlay with gVisor `runsc` |
| Scale | 1 process | `--scale api=N` single host; multi-host after S3 adapter |
