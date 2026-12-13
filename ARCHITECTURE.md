# Architecture

## Overview

```
                    ┌─────────────────────────────┐
   Browser ──HTTPS─▶│  Caddy (TLS overlay)        │  Let's Encrypt, HTTP/2 + HTTP/3,
                    │  the only published ports   │  sets X-Forwarded-For (ignores the client's)
                    └────────────┬────────────────┘
                                 │  ingress network (internal, trusted by nginx)
                    ┌────────────▼────────────────┐
                    │  nginx (frontend container) │
                    │  - serves React static build│
                    │  - proxies /api → API       │
                    │  - proxies /media → API     │
                    │  - security headers, limits │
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
  sticky routing). The few in-process caches hold derived, read-only data
  keyed by what makes it stale (a study's data version — its id, the
  server-generated `dataEpoch` of that incarnation of the row, and
  `syncVersion` — and its video enrichment state), so replicas never need to
  invalidate each other, and an experiment id deleted and created again (ids
  are client-chosen, `syncVersion` restarts at 1) never matches an entry of the
  previous incarnation: the serialized
  participant study payload (served with an ETag) and the serialized
  researcher-imported ranking history, both bounded LRUs. Two hot-path probes
  of data that can change without a new version (enrichment, platform video
  visibility) are also cached per version, with a short TTL: the participant
  payload's version probe (5 s) and the ranking candidate pool (10 s), so a
  burst of participants reads them once per replica every few seconds. Per-participant
  ranking guards and Python slots are per replica, like the in-app rate
  limits. The one piece of buffered *write* state is the view-counter buffer:
  increments are additive and flushed every few seconds and on graceful
  shutdown, so replicas never coordinate over it. Shared dependencies are the
  explicit scaling contract:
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
  sandbox (numpy-only allowlist, 3 s per stage, 8 s per request; each stage in
  a single-use fork of a pre-started worker), or **Python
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
    app.ts                  # buildApp({ rateLimit?, logStream? }): plugins & routes (reused by tests)
    cli/                    # command-line entries run in the API image (deletion-journal.ts: replay/export;
                            # account-links.ts: one-time links; admin.ts: grant/revoke/list administrators)
    server.ts               # entrypoint, background supervisors, graceful shutdown, retention
    config.ts               # env parsing (Zod), fail-fast validation
    plugins/                # auth (JWT), error envelope
    lib/                    # storage adapter, ffmpeg, pagination/cursors, rate limits, magic bytes…
    modules/
      auth/                 # register (+ researcher gate), login, cookie refresh/logout, password, me
      account/              # contact consent, Terms of Use acceptance, personal-data export, self-service
                            # deletion (+ resume supervisor), deletion journal (replayed after a restore)
      admin/                # administration (administrators only): accounts, videos, studies
      channels/  videos/  comments/  subscriptions/  history/  recommendations/
      research/             # routes.ts registers sync / participant / invitation / synthetic /
                            # shared-dataset / environment / project routes; participant access
                            # and identity, ranking, structural lock, tables & exports, caches,
                            # runner, lease, enrichment, invitations, ranking events, Python and
                            # executor clients, published algorithms
  test/                     # vitest: unit + app.inject() integration tests, one PostgreSQL database per file
frontend/
  src/ api/ components/ context/ lib/ pages/   # lib/experimentContract.ts mirrors backend limits
docs/                       # RESEARCHER-GUIDE.md and CODEBOOK.md (export columns, drift-tested by the backend),
                            # rendered by the web app at /guide (frontend build context `docs`)
executor/                   # sandbox executor (stdlib Python): Docker CLI driver, warm sandbox pool,
                            # environment builds, validation — the only component that drives Docker
sandbox/                    # base image scientific-cpu-1 (hash-pinned), in-sandbox agent, `yeh` SDK
infra/egress-proxy/         # CONNECT-only proxy allowing pypi.org / files.pythonhosted.org for builds
recommender/
  main.py                   # Python HTTP service (stdlib); loopback by default outside Docker
  research_pipeline.py      # validator, runtime guards, sandboxed child processes
  sandbox_surface*.py/json  # reviewed snapshot of the attribute surface reachable from allowlisted modules
infra/nginx.conf, infra/nginx-main.conf, infra/templates/, infra/docker-entrypoint.d/
                            # unprivileged nginx: static + proxy + security headers + limit_req +
                            # access-log format + trusted upstream (real IP, X-Forwarded-Proto) + HSTS
infra/caddy/Caddyfile       # TLS edge of the TLS overlay (Let's Encrypt)
docker-compose.yml          # postgres + one-shot migrate + recommender + API + frontend (hardened, rotated logs)
docker-compose.executor.yml # opt-in overlay: executor + egress proxy + API wiring
docker-compose.tls.yml      # opt-in overlay: Caddy, the only public entrypoint (HTTPS)
docker-compose.dev.yml      # development PostgreSQL only (127.0.0.1:55432)
scripts/                    # setup, dev, checks (check.sh, lint.sh, check-pins.py, db-check.sh), e2e journeys,
                            # dependency pinning, security scans (security-scan.sh, audit-deps.py, ci-tools.sh),
                            # backup.sh / restore.sh / backup-verify.sh / deletion-journal.sh (+ their e2e test)
infra/backup/               # systemd timers + cron alternative: backups, verification, deletion journal (OPERATIONS.md)
security/                   # scanner policies and reviewed exceptions (Trivy, gitleaks, npm/pip audit), pip-audit's lock
.github/                    # CI workflow (ci.yml) and Dependabot configuration
```

## Key decisions & scalability rationale

| Concern | Decision | Why it scales / holds |
|---|---|---|
| Identity | Access JWT (15 min, in browser memory only) + rotating refresh token (30 d, SHA-256-hashed at rest) carried in an **HttpOnly, SameSite=Strict cookie scoped to `/api/v1/auth`**; refresh/logout also require the `X-YEH-Session: 1` header (CSRF guard). Rotation is atomic (guarded update — concurrent refreshes can't both win). **Reuse of a rotated token = assumed theft → revoke all of the user's refresh tokens.** Logout and password changes *delete* tokens so a stale device is only a 401, never a theft signal. Password change bumps `authVersion`, invalidating access tokens and private-media tokens (`ver` claim), and starts a fresh session. Browser tabs serialize refreshes with a Web Lock and share tokens over `BroadcastChannel` — this single-flighting is load-bearing: two concurrent refreshes of the same cookie look like reuse and end the session everywhere | Stateless verification on every replica (one user lookup checks `authVersion`); rotation touches the DB only on refresh |
| Researcher accounts | Researcher self-registration is `open` (dev default), `code` (`RESEARCHER_SIGNUP_CODE`, timing-safe compare) or `closed` (production default unless configured). Only researcher accounts upload videos (`ALLOW_PARTICIPANT_UPLOADS` opens it to participants) | Only vetted accounts can author Python code, publish algorithms, start LLM runs or host public media |
| Participant identity | Participants self-register (a study page is their entry point), so their account carries no chosen identity: a participant registers with credentials only (a handle or display name is a `400`), the server assigns `participant_` + 10 random base32 characters and the name "Participant", and reserves the prefix. Participant accounts have no channel: channel pages 404, nobody can subscribe, and search never matches their names | A Prolific/SONA id typed at sign-up never becomes a public, probeable identity; research identities are derived separately (see Security model) |
| Pagination | Opaque `cursor` param; keyset per sort — `(publishedAt,id)` for recency, `(viewCount,id)` / `(likeCount,id)` for popularity sorts (drift accepted), `(updatedAt,id)` for research lists; search uses capped offset (≤ 1000). Cursor values are validated (integers in range) → malformed cursors are `400`, never `500` | No deep OFFSET scans on hot feeds; composite indexes back each keyset |
| Counters | Denormalized `viewCount/likeCount/…/subscriberCount` via **single-statement atomic increments** (`UPDATE … SET x = x + 1`) inside the same transaction as the event row. A research join is one `UPDATE … RETURNING` that increments the round-robin index and `participantCount` and returns the arm configuration under the row lock, then inserts the participant row (a unique key per account and study makes duplicates impossible). Where a transaction decides from what it read (reaction state → delta, top-level comment delete → `commentCount` recount, the structural lock of a study save) it first locks the parent row (`SELECT … FOR UPDATE`), because PostgreSQL's READ COMMITTED would otherwise let two such transactions miss each other's writes | Hot reads are single-row; increments don't read-modify-write |
| Views | Dedup per viewer per 6 h via the unique `(videoId, viewerKey, bucket)` row, inserted by the request (`ON CONFLICT DO NOTHING`); the answer `{ counted }` says whether this call counted a view, so clients reconcile an optimistic increment. viewerKey = userId when authed, else server-derived `hash(IP+UA)` — **best-effort anti-replay, not adversarial-proof**. A counted view is added to the replica's in-memory buffer; every `VIEW_FLUSH_INTERVAL_MS` (5 s) and on shutdown one `UPDATE … FROM unnest(ids, counts)` statement per 1 000 videos adds the deltas (a failed flush keeps them for the next). `viewCount` feeds the popular index, so its updates can never be HOT: each one writes a new entry into every index of the row, the trigram GINs included — batching turns N views of a video per interval into one row version. `POST /view` is per-IP rate-limited. A daily retention job deletes dedup rows > 24 h old (indexed on `createdAt`). Authenticated views also upsert watch history (single history write path) | One insert per view, no row lock on hot videos; counts lag ≤ 5 s; a crash loses at most one interval of increments. Measured (120 000 videos, 20 000 views over 50 study videos): row versions 20 000 → 1 999, trigram-index growth 25 → 8 MB, WAL 207 → 28 MB; catalog-wide long-tail views gain little (one version per distinct video and interval) |
| Streaming | `Range` requests via `StorageAdapter.createReadStream(start,end)`; constant memory per connection. Private media uses a stateless 6 h `mediaToken` (`?t=`, JWT scoped to videoId + owner `authVersion`) valid for stream *and* thumb; player refetches metadata on 401 to re-mint. nginx: `proxy_buffering off` on `/media`, token query param never logged | Offloadable to nginx/S3/CDN later; no server-side token state |
| Search & related | Search isolated behind `searchVideos()`: escaped `ILIKE '%…%'` (≥ 3 characters — a shorter pattern has no trigram and scans every row) over title, tags, description and channel name/handle (researchers only), each backed by a `pg_trgm` GIN index (tags through the indexed `video_tags_text(tags)`, the comma-joined text[]); the terms must contain a word of ≥ 3 letters or digits (`400 SEARCH_TERMS_TOO_SHORT` otherwise), because pg_trgm extracts no usable trigram from a pattern made of shorter words (`a b`, `a-b`, `!!!`). One `UNION` branch per relevance class (title, tags, description, channel), each ordered by the final tie-break and capped at offset + limit + 1 rows, so the result window is provably identical to the uncapped query while a common term stops after a few dozen matches (ordered index walk) and a rare one uses the trigram bitmap. The statement runs in its own transaction with `SET LOCAL statement_timeout` (`SEARCH_TIMEOUT_MS`, `503 SEARCH_TIMEOUT`) and `plan_cache_mode = force_custom_plan` (Prisma reuses prepared statements; a generic plan cannot see the pattern's selectivity). Relevance = title > tag > description/channel, ties by recency. Related videos match whole tags with array overlap (`tags && …`, GIN index). Full-text search would slot in behind the same seam | Contract stays stable when the engine is swapped. Measured on 120 000 videos (first page): "the" (98 % of descriptions) 701 → 6 ms, "music" 426 → 10 ms, rare terms 27 → 6 ms; 20 concurrent clients p95 1.9 s → 35 ms. Patterns without an extractable trigram are refused before any query |
| Recommendations | Optional for ordinary feeds (≤ 2000 candidates per call), required for recommender experiments. Bounded payloads contain already-visible candidates and interaction signals; responses contain ranked IDs, finite final scores, and bounded warnings. The API ignores unknown IDs and hydrates valid rows itself. For research ranking the server decides the candidate set (playable, not yet completed or skipped under the one completion rule of `completion.ts` — the video's required feedback or watch step recorded, or reported unavailable, API-CONTRACT.md "Completion" —, platform videos still visible; ≤ 500, sampled deterministically) and sends the participant's own recent events (read through the `(experimentId, participantId, createdAt, interactionId)` index; the database returns only the newest rows whose running size fits 2 MiB, and runtime metadata is capped at 4 000 characters when written, so a participant can make a ranking neither read nor send an unbounded history) plus a `datasetKey` (`experimentId:dataEpoch:syncVersion`) naming the researcher-imported history and the owner as `tenantId`: the recommender keeps that history (≤ 25 000 rows, several MB) in an LRU scoped by (tenant, experiment, key) and bounded by entries, real bytes and age, and answers `409 DATASET_COLD` when it does not hold it, after which the API resends once with it (read once per study version and replica, kept serialized in a bounded LRU; a resend that would exceed the 8 MB limit carries only the newest rows that fit, in bytes, used once). The recommender splits research and feed traffic into separate slot groups (research waits up to 5 s for a slot, feeds 50 ms), so neither can starve the other. Research ranking is capped per experiment and replica (`RESEARCH_PYTHON_MAX_CONCURRENCY_PER_EXPERIMENT`, default 2) and per participant (one in flight, 30/min) so one heavy study or one participant cannot starve the shared recommender, and every outcome is stored as a ranking event (`python` / `fallback` + reason, with the `slateId` the client reuses as the impressions' `recommendationSetId`) | Researchers can replace ranking logic without handling auth, media, SQL visibility, or frontend contracts; fallbacks are measurable instead of silent |
| Research data access | Study-sized tables are never loaded whole on a request path: the participant payload and the owner/shared summaries carry the definition tables only (videos without provider metadata), result tables are served as keyset pages with a total, and exports stream keyset batches (CSV with formula-injection guard, or JSON). Pages and export batches are bounded in bytes as well as rows (≈ 8 MiB, at least one row): a size probe on the same index returns the byte size of the next rows (text lengths come from the value headers, no detoasting), then only the rows that fit are loaded — LLM audit rows can hold 800 KB each. Cursors are sealed (AES-GCM) and bound to the experiment incarnation, the scope (owner or shared), the table and the source filter. A study save sends only the researcher imports it changed (a table left out is kept) and never overwrites server-owned video enrichment; its 32 MiB body is read only for an authenticated researcher and parsed under a per-replica gate for large bodies. Joins, questionnaires, PATCH and listings never read the raw import blobs of the experiment row (Prisma `select`/`omit`); every interactive transaction sets `maxWait`/`timeout` (a test enforces it). Each video row records its provenance (`inDataset`: the dataset's own videos vs. those only a warm-up/training list added), so an edit of a shared-dataset copy drops a list-only video without re-reading the source dataset and never drops a dataset video a list also named. A draft's "Share data" choice is a draft field (`shareDataOnPublish`), applied by the publishing PATCH on the locked row — the same result from any browser | A 200 000-interaction study costs one page per request instead of a multi-GB materialization; exports run in constant memory |
| Participant dictionaries (browser) | English, the platform's language and every fallback, is in the main bundle; the French, Dutch and German participant dictionaries are separate chunks (dynamic `import()`), loaded when a screen needs them — prefetched from a link's `?lang=` at startup, before opening a study from the code-entry or invitation page — and each still implements `ParticipantStrings` (a missing key fails `tsc`). A screen in one of those languages shows a text-free loader until its dictionary arrives (never English first), and a study language is registered for the navbar and `<html lang>` only once loaded; a chunk that fails to load falls back to English. The privacy notice (`/privacy`) is a lazy page with its English text; its French, Dutch and German texts are chunks of their own | The main bundle carries one language instead of four (≈ 42 kB less, gzip ≈ 11 kB); a participant downloads only the study's language |
| Participant runtime (browser) | Every participant event and the final questionnaire go through a per-account outbox in `localStorage` (one key per item): idempotent ids (the server dedupes `interactionId` and `submissionId`; impressions use a deterministic id per participant, slate, video and position), per-item exponential back-off with jitter and `Retry-After`, a 15 s request timeout, at most three requests in flight (no head-of-line blocking), resume at startup / `online` / tab visible, and a `keepalive` flush within the 64 KiB budget when the tab is hidden or unloaded; permanent 4xx are dropped and counted. The questionnaire and the "study complete" screen wait (bounded) for the outbox to drain. Participants never get a client-side ranking order; watch time counts only while the video plays in a visible, focused page, capped by the video duration; every research key is purged on logout and account switch — and, undelivered answers included, when the account is deleted. A study with a consent text shows its consent step before the first join (declining sends nothing to the server). The study pages speak `participantLanguage` (en/fr/nl/de) and hide the platform chrome (comments, reactions, subscriptions, channel links, sidebar, search) | Offline or flaky participants lose no data and never see "complete" while answers are still local; the experiment arm and its social context stay controlled; a shared computer keeps nothing of the previous participant |
| Research background work | **Synthetic runs** hold a DB lease (`syntheticRunLeaseId` + heartbeat on every model attempt); a supervisor (boot + every 60 s, safe on N replicas) fails runs whose heartbeat is older than 5 min with `Interrupted: …`; graceful shutdown aborts local runs. A queued/running run locks the study against saves, since it reads the configuration after its enrichment pass. **Invitation emails** are sent after the HTTP response with bounded concurrency; per-invitation delivery status is persisted. **Video enrichment** claims rows (`pending → enriching` with a claim id, stale claims recovered after 10 min) in bounded batches shared by the worker and the route | No duplicate execution across replicas, no run stuck in `queued`, no multi-minute HTTP request |
| Uploads | **Off unless the operator enables them** (`VIDEO_UPLOADS_ENABLED=true`): hosting media is an operational commitment (disk shared with PostgreSQL, backups, moderation), so an open-source install accepts none by default. Off, `POST /videos` answers `403 UPLOADS_DISABLED` from an `onRequest` hook — before authentication, capacity checks or any byte of the body — and the public `GET /capabilities` (`videoUploads`) makes the web app hide Upload (a direct visit explains it) while "Your videos" (`/studio`) stays; stored videos stay playable, editable and deletable, and studies can still use them. `scripts/dev.sh` and the development `.env` template turn uploads on. When on: researcher accounts only (participants self-register; `ALLOW_PARTICIPANT_UPLOADS` opts in). Multipart **streamed to a temp file** (never buffered in memory) → size + extension + declared-MIME + **magic-byte** checks (MP4 `ftyp` brand allowlist, WebM EBML DocType) → renamed into storage under a random UUID key (copy only across filesystems); rejects are deleted. Storage limits: per-user quota (`USER_QUOTA_MB`, default 2 GB), a platform-wide cap (`MEDIA_TOTAL_MAX_GB`, default 50) on the sum of every user's reserved bytes (`storageUsedBytes`, kept exact by uploads, failed uploads and deletions), reserved together with the quota in one transaction under a `pg_advisory_xact_lock` (concurrent uploads on any replica cannot overbook it), and a free-space floor on the media filesystem (`MEDIA_MIN_FREE_GB`, default 5 — local media shares the disk with PostgreSQL) read through `StorageAdapter.freeBytes()`; cap and floor are pre-checked before the body is streamed and enforced again once the size is known (`507 STORAGE_FULL`). Spool files orphaned by a crash are swept at startup and hourly once untouched for `UPLOAD_TMP_MAX_AGE_HOURS`. 10/hour/user rate limit. ffmpeg/ffprobe run with `execFile` (no shell), `-threads 1` (ffmpeg also `-nostdin`), hard timeout, at most two at a time, on our own stored file only; probe failure degrades to `durationSec 0` / no thumb | Large files can't exhaust memory; neither one account nor all of them together can fill the disk the database lives on; no shell/arg injection surface |
| Python projects | A researcher's project (≤ 20 files, `recommender.py` defining `class Recommender` with optional `fit(dataset)` and `rank(request) → {videoId: score}`) runs in a container started by the **executor** with fixed options: runtime `runsc` (gVisor), no network, read-only image, `/tmp` + `/work` as size-capped tmpfs, 1 CPU, 1 GB, 64 processes, no capabilities, non-root. Files and data travel as JSON lines over stdin/stdout. One **warm sandbox per experiment** (keyed by researcher, project hash, image and dataset version) keeps the fitted model for 10 min (≤ 6 in total, LRU); a cold start keeps warming even if the API stops waiting, and repeated start failures fall back immediately for 5 min. **Per-researcher fairness** (the API sends the owner as `tenantId`): ≤ 2 executions in flight, ≤ 3 warm sandboxes (a researcher at the cap replaces its own least recently used one) and ≤ 1 pending build per researcher; ≤ 8 pending builds in total (`503` + `Retry-After` beyond). **Environments** are a shared read-only base (`scientific-cpu-1`: Python 3.12 + numpy, scipy, pandas, scikit-learn, CPU only) plus one small content-addressed layer per distinct requirement set, built from binary wheels only in a tmpfs capped at 500 MB, through a proxy that reaches only PyPI. Quotas: 3 environments / 1 GB of layers per researcher, 20 GB for the platform, 7 200 CPU-seconds per day per researcher for validations, fits, builds and synthetic runs | Researchers get real Python without the executor host growing without bound; disk use is the base once plus deltas; nothing persists from executions |
| Personal data (GDPR) | **Consents are server-side**: the registration's privacy box (time stored) and the participant's "may contact me again" (with its time) live on the account; a study snapshots the latter at the first join and a withdrawal (`PATCH /account`) propagates to every joined study. **Informed consent per study**: the researcher's plain-text `consentText` is shown before the first join; the join must echo the payload's `consentTextHash` (`409 CONSENT_REQUIRED` / `CONSENT_CHANGED`, re-checked under the study row lock), the participant row keeps `consentedAt` + the text hash, and the structural lock freezes the text once data exists. **Export**: `GET /account/export` streams one JSON document section by section in keyset batches (no secrets, nobody else's data; a researcher's studies are referenced by their owner export). **Deletion**: `DELETE /account` re-authenticates, flags the account (sign-in, refresh and access tokens stop at once), then `purgeAccount` removes the data in bounded steps — one transaction per study row or video, batched deletes whose `DELETE … RETURNING` CTEs move the counters they affect (likes, replies, comments, subscribers, `participantCount`, `storageUsedBytes`) — and deletes the account row last, under its row lock, once nothing references it (an insert that raced the flag holds a key-share lock on that row, so it is either seen or fails). Participant writes (events, answers, ranking events) do not reference the account: each re-checks its binding in its own transaction under key-share locks of the study row then the participant row, which withdraw/anonymize take FOR UPDATE in the same order first (`research/participant-binding.ts`), so a write in flight either commits before the purge reads the rows or writes nothing (`401`). Participants choose `withdraw` (their study rows deleted) or `anonymize` (re-keyed to random `anon-` ids — interaction, ranking event, slate, submission and viewing ids too — `source: anonymized`, never claimable; times, arm and answers kept: unlinked, not anonymous); researchers lose their studies (a running synthetic run is failed and aborted first), uploads, environments (images released when unshared) and publications. Every step is idempotent and concurrency-safe; a supervisor resumes accounts flagged > 5 min ago (boot + every 10 min, any replica); the audit log line names no person | Deletion cost is proportional to what the account holds, never one unbounded transaction; a crash leaves a locked-out account that finishes by itself |
| Rate limits | Two layers. (1) nginx `limit_req` on auth (credentials 10/min per IP; session upkeep — refresh, `/auth/me`, logout — 300/min with a burst of 150, because a classroom shares one NAT address and a `429` on refresh logs a tab out), invitation accept and mapped expensive research authoring/ranking/side-effect routes, so those bounds are global. (2) In-app limits keyed **per user** (Bearer JWT subject, verified statelessly) or per IP for anonymous traffic, per replica; `/media` has its own bucket. nginx overwrites `X-Forwarded-For` (after real-IP resolution from `NGINX_TRUSTED_PROXIES` — Caddy's `ingress` network with the TLS overlay; Caddy itself ignores client-sent forwarding headers); Fastify trusts forwarded headers only from `TRUST_PROXY` = loopback + nginx's fixed `edge` subnet (addresses/CIDRs only, validated) — internal peers such as the recommender cannot forge client IPs. Per-address keys are the IPv4 address or the IPv6 **/64** in both layers (a client owns a whole /64) | Brute-force and compute/external-side-effect bounds do not multiply with API replicas, and IPv6 clients cannot rotate addresses around them |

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
  ([CONTRIBUTING.md](CONTRIBUTING.md#database-migrations)). The history was
  reset on 2026-09-29 before any deployment: it starts with the single
  `20260929000000_init` migration, and a database created earlier is
  recreated, never migrated.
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
  database types then hold the same invariants (init migration):
  - **Enums** for every column whose values are closed in the code (every
    writer is a Zod enum or a server constant): account type, video
    visibility, reaction type, experiment status / purpose / training-video
    selection / dataset mode / video format / participant mode /
    participant language / synthetic run
    status / assignment mode / custom-algorithm mode, invitation delivery
    status, LLM call type / phase /
    status / result status, ranking outcome / reason / source, environment
    status. The API emits the same strings; the empty ranking reason keeps
    the empty label in the database behind the named Prisma member
    `RankingReason.none` (`@map("")`), translated where rows become payloads
    (`rankingReasonWire()`).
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
    forbids empty elements, and the column is `NOT NULL` in hand-written SQL
    because Prisma creates scalar lists nullable) with a GIN index; the API
    takes a comma-separated string on upload/patch and returns
    `tags: string[]`.
  - **CHECK constraints** (hand-written SQL; Prisma does not model them and
    `db:check` ignores them): counters and sizes are never negative
    (`viewCount`, `likeCount`, `dislikeCount`, `commentCount`, `fileSize`,
    `subscriberCount`, `storageUsedBytes`, `authVersion`, comment
    `likeCount`/`replyCount`, `participantCount`, `syncVersion`,
    `nextAssignmentIndex`, synthetic run counters, ranking-event counts and
    latency, environment `sizeBytes`, compute `cpuMs`, invitation email
    `emailCount`), plus the jsonb shapes above.
  - **Storage parameter:** `"Video"` has `fillfactor = 90` (init
    migration): the unindexed counters (`likeCount`, `dislikeCount`,
    `commentCount`) then update in place (HOT) without touching the trigram
    indexes — measured HOT ratio 53 % → 99.9 %, WAL per 20 000 updates
    117 MB → 3 MB. `viewCount` is indexed and never HOT (see Views).
  - **Extension:** the init migration runs `CREATE EXTENSION IF NOT EXISTS
    pg_trgm` (a trusted extension since PostgreSQL 13: the role running
    `migrate deploy` needs `CREATE` on the database; managed services ship it).
  - **Text on purpose:** columns the API contract leaves open stay `text`, since
    an enum would turn accepted requests into `400`s or rewrite stored values:
    research-video `enrichmentStatus` (any string ≤ 80 in the sync schema) and `tags`
    (imported `a|b` / `a,b` text echoed verbatim), feedback-question `type`
    and questionnaire `questionType` (any string ≤ 80), participant `source` /
    `assignmentSource` / `externalId`, interaction `eventType` / `source` /
    `metadata` (imported rows carry any value; metadata is free-form client
    text), and the experiment's raw import blobs (`videoIds`, `interactions`,
    `metadata`, `userIds`; together up to ~5 MB, so only the queries that need
    them read them). `rawAnswer` keeps the model output verbatim (it may not be
    JSON).

| | Development | Tests / CI | Production |
|---|---|---|---|
| Server | `docker-compose.dev.yml` (`yeh-dev-postgres`, `127.0.0.1:55432`, volume `yeh-dev-pgdata`) | `TEST_DATABASE_URL` when set, else the disposable `yeh-test-postgres` container (`127.0.0.1:55433`, tmpfs; CI uses it too) | `postgres` service of `docker-compose.yml` on an internal network |
| Image | the digest-pinned `postgres` image of `docker-compose.yml` (the single pin; the test harness and `db:check` read it from there) | same | same |
| Schema | `db:deploy` on setup and each `dev.sh` start; `db:migrate` to author | `migrate deploy` into one template per run, cloned per test file | one-shot `migrate` service (`migrate deploy`) |
| Data | seed on request (`--seed`) | dropped after each file / run | persistent `pgdata` volume |

## Security model

- bcrypt(12) passwords; uniform `Invalid credentials` + dummy-hash compare at
  the same cost (timing-safe); tight nginx-level `/auth` limits.
- Refresh token only in an HttpOnly cookie, access token only in memory, CSRF
  header on cookie-authenticated routes (see Identity above).
- Password reset and email confirmation (`auth/account-tokens.ts`,
  `account-emails.ts`): 256-bit single-use tokens stored as SHA-256 (purpose,
  expiry, `consumedAt`), carried in the link's URL fragment (never in a server
  or proxy log, nor a Referer) and stripped from the address bar by the web
  app; a newer link, a password change and account deletion end the older
  ones. "Forgot password" answers `202` before the account lookup (no
  enumeration by answer or timing); at most 3 links of a purpose per account
  and hour (rows of the last hour, counted under the account's row lock;
  every path takes the account row before its links, so a claim racing an
  issuance or a deletion waits instead of deadlocking). A reset bumps
  `authVersion` and deletes the refresh tokens; a reset or a password change
  emails a "your password was changed" notice (no link). Researchers need a
  confirmed address (`emailVerifiedAt`, read with the per-request user lookup)
  for the actions that publish or spend platform resources — creating and
  publishing studies, invitations, uploads, environment builds, algorithm
  publications — while
  participants never do; `EMAIL_VERIFICATION_REQUIRED=false` lifts it for a
  server without email. Without a provider, development prints the links
  (`[dev-only]`, outside the structured log); production sends nothing.
- Administration (`modules/admin`): `User.isAdmin` is set only by the
  operator's command (`cli/admin.ts`), never through the API, and read with
  the per-request user lookup (revocation is immediate). The `/admin/*`
  routes check it in an `onRequest` hook — before the body is read — and
  answer anyone else exactly like an unknown route. A suspension
  (`suspendedAt`) bumps `authVersion` and deletes the refresh tokens; the
  per-request lookup, the refresh rotation and login all refuse a suspended
  account. Suspending or deleting locks the active administrators' rows
  first, so administrators acting on each other cannot leave none. Account
  deletion and video removal reuse the owners' own paths
  (`account/deletion.ts`, `videos/deletion.ts`); each action writes an
  `admin_action` log line with ids only.
- Terms of Use (`account/terms.ts` `TERMS_VERSION`, mirrored by the web
  app's `lib/terms.ts`): the per-request user lookup also reads the
  account's accepted `termsVersion`; the auth plugin refuses any
  state-changing request of an account that has not accepted the version in
  force (`403 TERMS_NOT_ACCEPTED`) except accepting it, deleting the
  account, changing its contact consent (`PATCH /account`) or its password,
  and asking for a new email confirmation link (`TERMS_EXEMPT_ROUTES`; the
  export is a GET, sign-out and refresh use the cookie), and counts such an
  account as anonymous on the routes open to anonymous visitors; the
  administration answers it like an unknown route, reads included. The web
  app's `TermsGate` replaces the page with the acceptance (no page behind it
  sends anything; the terms, the privacy notice, the account settings and
  the account-link pages stay open), and the participant outbox keeps events
  refused for this reason.
- A study's completion URL (`research/completion-url.ts`, mirrored by the
  web app's `lib/completionUrl.ts`) is validated at every save — `https://`,
  no credentials, no whitespace or control characters, only the
  `{externalId}`/`{participantId}` placeholders, which cannot change the host.
  It usually carries the recruitment platform's completion code: only owner
  payloads carry it (the participant draft says `hasCompletionUrl`); the
  server substitutes a participant's values URL-encoded and returns their
  link with the progress only once their study is `completed`, and the web
  app navigates to it only then.
- Zod 4 validates bodies/params/queries and rejects oversized constrained
  collections before validating their elements; Prisma parameterized queries (the few
  raw SQL statements are parameterized). Input containing U+0000, which
  PostgreSQL text cannot store, is rejected with `400` before any query.
- Visibility convention (single source: API-CONTRACT.md): private = owner-only
  404-on-existence, enforced in *every* query that can reach a video —
  including comments, reactions, views, media streams, thumbs, and list joins.
- Ownership checks server-side on every mutation; foreign research resources
  answer 404, and so do invite-only, synthetic and unpublished studies to
  callers without access (no existence oracle). Participant and shared-dataset
  payloads are allow-list serialized: no researcher id, Python source, emails,
  personas, prompts, LLM audit rows, ranking events or researcher diagnostics
  (run state, counters, enrichment status and errors). Shared datasets are
  researcher-only, never carry study codes (a participant credential), and
  replace participant, interaction, slate and submission ids with stable keyed
  pseudonyms (HMAC with a key derived from `DATA_KEY_SECRET`, per experiment
  incarnation). Table cursors seal the raw keyset values and are bound to the
  read they came from, so a cursor replayed on another experiment or scope
  cannot serve as an ordering oracle over pseudonymized ids.
- Research participant identities are derived by the server (open code:
  `p-` + a keyed HMAC of study and account; invitations: `invite-` + a keyed
  HMAC of study and email — the key is derived from `DATA_KEY_SECRET`, never
  from the session secret `JWT_SECRET`, so a known
  account id or email does not reveal a participant id; manual mode: the
  claimed imported id, bound to the first account). A client can
  neither squat another participant's id nor rewrite researcher-imported
  rows, and study data is written only under the caller's own binding. In
  manual mode the imported id is the credential a participant types, so
  researchers must import long random ids (saves warn about short or
  sequential ones: `GUESSABLE_PARTICIPANT_IDS`).
- Study saves may change the structure a study's data depends on (videos,
  arms, pipeline code, modes, imports, the completion rule's inputs and the
  questionnaire's structure) only until data collection starts; a synthetic
  study's results can be cleared to lift that lock. The save body is strict:
  server-owned fields (owner, run state, counters, timestamps, sharing flags)
  and server rows (arms, questions, participants, answers, LLM calls, ranking
  events) are refused, never silently dropped.
- Invitation tokens: 256-bit, SHA-256 at rest, expire after
  `INVITATION_TTL_DAYS`, delivered in the URL **fragment** (never sent to
  servers or logged) and accepted through a POST body. Access requires an
  invitation that is still current (removing an email revokes it on save).
  Invitation emails cannot be used as a relay: platform sender, a subject
  fixed per study language (it never names the study), body text written by
  the platform in the study's language, the study name only as escaped body
  text, and a per-researcher daily cap
  (`RESEARCH_MAX_INVITATION_EMAILS_PER_DAY`, counted in the database so it
  holds across replicas).
- Personal data in logs: the API's request log records method and path
  only (no client address, no query string — which could carry a
  private-media token or search terms), and every log call passes through a
  scrubbing hook (pino `logMethod` + `redact`, `lib/logging.ts`): values under
  secret keys (password, token, API key, cookie, authorization, email) are
  replaced at any depth, and email addresses, bearer tokens, JWTs, secret
  query parameters and invitation fragments are masked in every string —
  error messages and stacks included. nginx's access log (path without query
  string, no referer, no user agent) is the one place that records client
  addresses; Caddy logs none. Retention: `LOG_DRIVER` (`local` by size,
  `journald` by age), stated by the notice (`PRIVACY_LOG_RETENTION_DAYS`).
  PostgreSQL logs errors without DETAIL lines (`log_error_verbosity=terse`).
  Anonymous view de-duplication keys are keyed HMACs of address and user
  agent (≤ 24 h). The account-deletion audit line carries a random id, the
  account type, the choice and counts only.
- Third-party keys belong to the researcher: the platform has no OpenRouter or
  YouTube Data API key. A researcher's key is sent with the synthetic run,
  enrichment or playlist import request that uses it, kept in memory for that
  work only, and never stored or logged; keyless enrichment falls back to
  public oEmbed fields.
  Email delivery (Resend: invitations, password reset, email confirmation) is
  the only operator-provided integration besides two optional Google services,
  off by default (README.md "Optional Google services"): reCAPTCHA v3 on
  registration and "Forgot your password?" (verified server-side by
  `lib/recaptcha.ts` before any other work) and Google Analytics 4 after an
  explicit consent on public and researcher pages only. A page that loaded
  either script leaves it behind with a full page load before showing any
  other page (frontend `lib/thirdPartyPages.ts`), so no Google code ever runs
  in a study.
- React escaping + no `dangerouslySetInnerHTML`; embedded players are built
  only from validated YouTube IDs on a fixed origin, direct streams only from
  `http(s)` URLs; media served with exact Content-Type. Security headers are
  set in one place, the frontend nginx: CSP (scripts from this origin and
  YouTube's IFrame API only, frames from the YouTube embed origins,
  `connect-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`; media
  and images from any HTTPS origin, because researchers host direct videos
  and thumbnails where they like — the trade-off is documented in
  OPERATIONS.md "Security headers"; an enabled optional Google service adds
  exactly its own origins), HSTS (TLS overlay), `nosniff`,
  `X-Frame-Options`, `Referrer-Policy: strict-origin-when-cross-origin`
  (YouTube embeds need the origin), a `Permissions-Policy` that delegates the
  player's features to the YouTube embed only, COOP and CORP `same-origin`.
- Sessions over HTTPS: the refresh cookie is `Secure` in production and
  whenever `PUBLIC_APP_URL` is https (the API refuses to start with
  `COOKIE_SECURE=false` and an https address).
- CORS locked to the frontend origin (dev uses the Vite proxy — same origin, so
  the cookie session needs no CORS credentials).
- **The sandbox executor is the most privileged component**: it mounts the
  host's Docker socket (root-equivalent). It is reachable only from the API on
  an internal network, authenticates every call with a bearer token, builds
  every container option in code (request input never becomes a Docker
  option), never runs researcher code itself, and parses sandbox output as
  untrusted (size-capped, strict JSON). Researcher code runs only in gVisor
  sandboxes, and that is **verified, not assumed**: before accepting work (and
  every 30 min) a canary sandbox started with the configured runtime must
  show gVisor's kernel signature (its fake `syslog` boot log, a boot id other
  than the host's) or the executor refuses to start; `runc` is refused unless
  explicitly allowed for development, and `/readyz` reports `insecureRuntime`
  truthfully (the API in production disables Python projects while it is
  true, unless `ALLOW_INSECURE_EXECUTOR=true`). Researcher code shares the
  in-sandbox agent's process, so the executor enforces an output discipline
  on the agent's stdout — exactly one line per request, each echoing the
  request's random nonce; any output while no call is in flight kills the
  sandbox — and never buffers more than one line (a hostile warm sandbox
  cannot exhaust the executor's memory).
  Phase 3 (Kata/Firecracker micro-VMs on dedicated execution hosts) is a
  runtime switch plus infrastructure, see `executor/README.md`.

## Ops

- **Health:** `/api/v1/healthz` (liveness, dependency-free) and
  `/api/v1/readyz` (DB + writable media through the storage adapter + required
  `ffmpeg` + the configured recommender's sandbox-aware `/readyz`). API
  startup waits for Postgres, the one-shot migration, and recommender health.
- **Restart & resources:** every long-running service has
  `restart: unless-stopped`; every service is capped (`mem_limit`,
  `pids_limit`; the API sized for Node + two single-threaded ffmpeg
  processes, with a 40 s `stop_grace_period`). OPERATIONS.md "Sizing" derives
  host sizes from these limits.
- **Container hardening:** every service — Caddy, nginx, PostgreSQL, migrate,
  API, recommender, executor, egress proxy — runs as a non-root user with a
  read-only root filesystem (tmpfs or volumes for what it writes), all
  capabilities dropped (Caddy keeps `NET_BIND_SERVICE`, which executing its
  binary requires), `no-new-privileges`, and a healthcheck. Only Caddy
  publishes ports (80, 443, 443/udp); without the TLS overlay the frontend
  publishes on loopback only, since Docker-published ports bypass the host
  firewall. PostgreSQL starts directly as its `postgres` user; nginx is the
  unprivileged variant (port 8080, pid and temp files in `/tmp`).
- **TLS (overlay):** Caddy obtains and renews the Let's Encrypt certificate of
  `PUBLIC_HOSTNAME` (`caddy_data` volume), redirects HTTP, speaks HTTP/2 and
  HTTP/3, and proxies to nginx over the internal `ingress` network. Its
  `public` network has IPv6 so IPv6 clients keep their address through
  Docker's port forwarding (Docker Engine ≥ 27). The overlay derives
  `PUBLIC_APP_URL`/`CORS_ORIGIN` from `PUBLIC_HOSTNAME` and turns HSTS on.
  Caddy fails fast when nginx is unreachable (5 s dial timeout, 502) and
  bounds a silently dead connection (330 s for response headers, beyond
  nginx's longest 300 s); only its own responses (the redirect, 502/504)
  carry headers it sets — a strict baseline — proxied ones keep nginx's.
- **Logs:** one `x-logging` anchor per Compose file (`LOG_DRIVER`: `local`,
  size-rotated, or `journald`, age-bounded by the host's journald
  retention); the notice's log retention (`PRIVACY_LOG_RETENTION_DAYS`) is
  served by `GET /capabilities`, and the API warns when the driver cannot
  keep it.
- **Database sizing:** each API replica's Prisma pool is `DATABASE_POOL_SIZE`
  connections (default 10, appended to `DATABASE_URL` as `connection_limit` /
  `pool_timeout`; explicit URL parameters win). The `postgres` service runs
  with explicit settings from `POSTGRES_*` variables (defaults for a 4–8 GB
  host: `max_connections` 100, `shared_buffers` 512 MB, `effective_cache_size`
  2 GB, `work_mem` 16 MB, `maintenance_work_mem` 256 MB,
  `max_parallel_workers_per_gather` 1, `random_page_cost` 1.1, `shm_size`
  256 MB). Replicas × pool size + the migrate service must stay below
  `max_connections`.
- **Images:** `api` and `migrate` run the same image (`API_IMAGE`, built once
  by the api service, never pulled). Every base and third-party image is
  pinned as `name:tag@sha256:digest` (one pin per image across the
  repository, enforced by `scripts/check-pins.py`), dependencies install
  only from lockfiles (`npm ci`, `pip install --require-hashes`; OS packages
  are resolved at build time). The API, frontend and Caddy images apply
  Alpine security updates, and all Python images apply Debian security updates
  during each build. Caddy is built from `infra/caddy/Dockerfile`.
  The runtime API image carries no package manager. Dependabot proposes updates
  weekly; CI scans every image (Trivy), the lockfiles (npm audit,
  pip-audit) and the git history (gitleaks) and publishes CycloneDX SBOMs
  (CONTRIBUTING.md "Continuous integration", SECURITY.md).
- **Graceful shutdown:** SIGTERM → stop background workers, supervisors (the
  account-deletion one included: an interrupted purge is resumed later) and
  the periodic view flush → abort this process's synthetic runs
  (`Interrupted: server shutdown`) → `fastify.close()` (drain in-flight
  requests incl. streams, then the final view-counter flush in `onClose`) →
  wait for invitation deliveries → Prisma disconnect → exit, with a hard 25 s
  deadline.
  Dockerfiles use exec form so signals reach node; non-root user.
- **ffmpeg:** installed in the API image (apk). Presence checked at startup —
  missing binaries log a prominent warning and surface in `/readyz`;
  graceful fallback is for bare-metal dev only.
- **nginx specifics** (in `infra/nginx.conf`): `client_max_body_size` 8 MB
  by default (the API's JSON routes take ≤ 3 MB, 1 MB unless raised), and
  two routes with their own location: the study save
  (`PUT /research/experiments/:id/database`, 33m for the API's 32 MiB,
  with the authoring rate limit) and the upload route (matched to
  `MAX_UPLOAD_MB` + headroom, 520m for the default 500; raise both
  together); both stream their body (`proxy_request_buffering off`): the
  API authenticates before it reads a body and gates large saves itself,
  so nothing anonymous is spooled into nginx's tmpfs;
  `proxy_buffering off` on `/media` and no response temp files
  (the temp directory is a tmpfs); `proxy_connect_timeout 5s` (a gone
  replica fails fast with 502/504); Docker-DNS `resolver 127.0.0.11`
  with the upstream in a variable so scaled replica IPs re-resolve; one
  access-log format without the query string (mediaToken never logged);
  `POST /research/projects/validate` has its own location with a 180 s read
  timeout (a validation may run `EXECUTOR_VALIDATE_TIMEOUT_MS` = 120 s; other
  `/api/` routes keep 75 s);
  optional `NGINX_TRUSTED_PROXIES` (validated at container start; set to
  Caddy's network by the TLS overlay) enables real-IP resolution behind a
  TLS terminator or load balancer so limits key on real clients, and takes
  `X-Forwarded-Proto` from that proxy only.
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
  with process/memory limits and bounded request concurrency — separate slot
  groups for research and feed requests, and a bounded number of connection
  threads before any slot; startup self-checks lower the research concurrency
  (= worker pool size) when `research slots × (SANDBOX_MEMORY_MB +
  SANDBOX_WORKER_MAX_RSS_MB) + RESEARCH_DATASET_CACHE_MB + headroom` exceeds
  the cgroup memory limit, and refuse to start when the worst case of
  processes + threads exceeds its pids limit. Request bodies are read under a
  deadline before a slot is taken. Inside that container a task process can
  neither start a process or thread (`RLIMIT_NPROC = 1`) nor leave one behind
  (own session, its process group and every re-parented descendant killed and
  reaped by the subreaper template when the task ends). Defense in depth in front of
  that container: the AST validator and guarded `__import__` limit researcher
  code to a numpy-only allowlisted module set; every attribute read goes
  through a guard that refuses non-allowlisted modules by type; each stage runs
  in a **single-use `fork` of a pre-started template worker** (spawned once
  after the environment scrub, numpy and the allowlisted modules preloaded,
  single-threaded, non-dumpable, never running researcher code itself), so
  every task starts from the same pristine memory image — nothing an earlier
  task did to module state, numpy globals or RNG state is observable — with
  CPU, address-space (512 MB), file size, file-descriptor and core-dump
  limits; templates are replaced after N tasks, above an RSS cap and on any
  failure. A custom stage costs ~7 ms instead of the ~0.3 s+ a spawned
  interpreter took. Task processes report back as bounded JSON (never
  pickle) validated by the broker; the broker scrubs its environment at
  startup (only the named `PYTHON*` variables it needs survive) so workers
  inherit no credentials; outside Docker the service binds to loopback only. `recommender/sandbox_surface_baseline.json`
  pins the reachable attribute surface, so a dependency upgrade that widens it
  fails CI until reviewed. Custom stages fail open per candidate by design;
  those cases are surfaced as `stage_errors` ranking events.
- **Python projects (executor tier):** the boundary is the gVisor sandbox
  (user-space kernel; systrap platform, no `/dev/kvm` needed — the host must be
  a real VM, not an OpenVZ/LXC container). `scripts/install-gvisor.sh`
  installs and registers `runsc`. The executor removes orphaned sandboxes at
  startup, (re)builds the base image when missing, verifies the runtime with
  its canary (refusing to start when gVisor's signature is missing; the real
  `runsc` path is verified on the gVisor host, development machines run
  `runc` explicitly marked insecure) and reports the verdict in `/readyz`;
  a verdict lost at a re-check kills every sandbox and bumps a generation so
  no request admitted before it can keep or create one. The executor admits
  request bodies against a byte budget before reading them and bounds its
  connection threads; its memory and pids budget (docker clients included)
  is documented and logged at startup. The API's own readiness never depends
  on it (projects fall back, the rest of the platform stays up). Failures in
  researcher code are `project_error` ranking events; infrastructure failures
  (a warm sandbox that died before its call) are retried, never blamed on the
  researcher.
- **Retention:** daily job (in-process, idempotent, safe under N replicas)
  deletes `VideoView` dedup rows older than 24 h, expired refresh tokens,
  expired email links (`AccountToken`) and deletion-journal rows no backup
  can need any more;
  an hourly sweep deletes upload spool files (`tmp/` in the media store) that
  nothing has written to for `UPLOAD_TMP_MAX_AGE_HOURS`; the account-deletion
  supervisor (boot + every 10 min) finishes deletions that a crash or a failed
  step interrupted.
- **Privacy notice:** `PRIVACY_OPERATOR_NAME` / `PRIVACY_CONTACT_EMAIL` /
  `PRIVACY_POLICY_URL` and the backup and log retentions it states
  (`PRIVACY_BACKUP_RETENTION_DAYS`, `PRIVACY_LOG_RETENTION_DAYS`) reach the
  web app through `GET /capabilities`; a production API warns at startup
  while the notice cannot name the operator (README.md "Privacy / GDPR").
- **Backups** ([OPERATIONS.md](OPERATIONS.md)): state lives in exactly two
  volumes, `pgdata` and `media`; everything else is rebuilt (images from the
  repository, executor environments from the requirements in the database)
  or transient. `scripts/backup.sh` dumps the database from one exported
  `REPEATABLE READ` snapshot (`pg_dump --snapshot`, which also gives the
  manifest's exact row counts), then archives the media volume in a
  throwaway read-only container — database first, because uploads write
  files before rows and deletions remove rows before files, so the only
  possible gap is a video deleted during the archive. Optional age
  encryption to public keys, daily/weekly retention bounded by the notice's
  stated retention, an off-site hook, one lock shared with restore and
  verification. `scripts/backup-verify.sh` restores into isolated containers
  and compares migration, per-table row counts, media index and the
  database's media references (after checking Docker's disk has room;
  the throwaway PostgreSQL is memory-capped); `scripts/restore.sh` refuses,
  before changing anything, a target it cannot inspect without `--force`, a
  backup whose migration the image does not know, and a backup older than
  the deletion journal's coverage without `--allow-journal-gap`; then it
  stops every writer and cache holder (api, recommender, executor),
  recreates the database, checks `prisma migrate status`, marks executor
  environments whose image is missing as failed, replays the **deletion
  journal** and restarts the stack (a failure on the way prints the exact
  command that finishes it). `latest` is the newest untagged backup, never a
  `pre-restore` safety copy. The journal (`AccountDeletionJournal`: random account id, type,
  choice, time — written with the flag that locks the account out) is copied
  out of the database every 15 minutes (`scripts/deletion-journal.sh`, and
  at every backup/restore) into a file next to the backups (optionally
  off-site); the restore feeds it to `node dist/cli/deletion-journal.js
  replay` in the API image before the stack starts, so accounts deleted
  after the backup was taken are deleted again with their owners' choices.
  Entries expire with the backups (`PRIVACY_BACKUP_RETENTION_DAYS` + 1).
  The retention refuses to delete anything when the clock looks wrong (the
  newest backup dated in the future), and the timers wait for time
  synchronization.

## Dev vs prod

| | Dev | Prod |
|---|---|---|
| DB | PostgreSQL container (`docker-compose.dev.yml`), `prisma migrate deploy` of the committed history | PostgreSQL (`prisma migrate deploy` of the same history by the one-shot `migrate` service) |
| Media | `backend/uploads/` | one shared volume for ALL replicas (single host) → S3 adapter (multi-host) |
| Frontend | Vite dev server proxying `/api` + `/media` | unprivileged nginx static + proxy, behind Caddy (TLS overlay) |
| Secrets | `.env` development defaults (`NODE_ENV=development` explicitly) | required JWT secret, data key (distinct, never rotated: it keys stored ids) and generated Postgres password, fail-fast; an unset `NODE_ENV` is production, so a missing/weak `JWT_SECRET` or `DATA_KEY_SECRET` stops the boot |
| Researcher sign-up | open | closed unless `RESEARCHER_SIGNUP_CODE` or `ALLOW_OPEN_RESEARCHER_SIGNUP=true` |
| Session cookie | `Secure` off (plain HTTP) | `Secure` on (`COOKIE_SECURE`; always with an https `PUBLIC_APP_URL`) |
| TLS | none (localhost) | Caddy + Let's Encrypt (`docker-compose.tls.yml`), or a host nginx + certbot |
| Logs | terminal | `local` (size-rotated) or `journald` (age-bounded), secrets and emails masked |
| Recommender | loopback-only process, no container boundary | hardened container on an internal network |
| Python projects | optional: `DEV_EXECUTOR=1 ./scripts/dev.sh` runs the executor with `runc` (explicitly insecure) | executor overlay with gVisor `runsc` |
| Scale | 1 process | `--scale api=N` single host; multi-host after S3 adapter |
