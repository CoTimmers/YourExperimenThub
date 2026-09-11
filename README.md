# YourExperimenThub

A self-hostable platform for researchers to build online experiments around
recommender systems in a YouTube-like video interface. Researchers configure
datasets, algorithms, participant flows, feedback signals, and sharing options;
participants join with an experiment code and interact with a familiar video
experience. The app is a monorepo (Fastify API + React SPA + optional Python
recommender service) that runs with zero external services in development and
deploys to a Docker stack in production.

## Start here

| If you want to… | Read or run… |
|---|---|
| Try the project locally | [Development quickstart](#development-quickstart) |
| Understand the system | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Change an API or data flow | [API-CONTRACT.md](API-CONTRACT.md) and [CONTRIBUTING.md](CONTRIBUTING.md) |
| Work on the React application | [frontend/README.md](frontend/README.md) |
| Work on ranking or Python filters | [recommender/README.md](recommender/README.md) |
| Deploy the complete stack | [Production deployment](#production-deployment-docker-compose) |

## Features

- **Accounts & channels** — email/password auth (bcrypt 12), short-lived JWT
  access tokens + rotating, revocable refresh tokens; every user owns a
  channel (@handle, display name, description, avatar, subscriber count).
- **Videos** — mp4/webm uploads (streamed, size + magic-byte checked,
  per-user quota), ffmpeg thumbnail + duration extraction, HTTP Range
  streaming, deduplicated view counting, like/dislike, public / unlisted /
  private visibility enforced everywhere (feeds, search, streams, thumbs),
  owner Studio for edit/delete.
- **Comments** — one level of replies, comment likes, edit/delete (author or
  video owner), Top/Newest sort.
- **Experiment builder** — researcher/participant entry point, private
  researcher dashboard, experiment drafts, generated participant codes,
  dataset import choices, baseline/custom algorithm configuration, synthetic
  user settings, optional pre-ranking candidate filters and post-ranking
  re-rankers (including isolated researcher-defined Python methods with live
  validation and sample previews), feedback signals, interaction depth, end questionnaire, preview
  mode, experiment deletion, JSON/schema exports, and data/algorithm sharing
  toggles.
- **YouTube-like participant surface** — paginated home feed (recommended/latest/popular), search across title /
  tags / description / channel with relevance/date/views sort, related
  videos, and an optional Python recommender service for recommended feeds.
- **Subscriptions & library** — subscribe/unsubscribe, subscriptions feed,
  watch history (clearable), liked-videos list.
- **Seeded demo** — one command creates demo users, real playable
  ffmpeg-generated videos, comments, likes, and subscriptions.

## Architecture at a glance

```
Browser ──▶ nginx (frontend container)          ┌──▶ PostgreSQL (prod) / SQLite (dev)
            • static React build                │
            • proxies /api and /media ──▶ Fastify API (stateless, N replicas)
            • global auth/research limits       ├──▶ StorageAdapter (shared uploads volume → S3-ready)
                                                └──▶ Python recommender (optional)
```

- The API is **stateless** (JWT identity, no sessions): any replica serves
  any request. The two shared dependencies — database and media store — are
  the explicit scaling contract.
- Pagination is keyset-based (opaque cursors), counters are denormalized with
  atomic increments, media is streamed with constant memory via Range
  requests.
- Detailed docs (binding contracts for contributors):
  - [CONTRIBUTING.md](CONTRIBUTING.md) — setup, code map, change workflow, and
    review checklist.
  - [ARCHITECTURE.md](ARCHITECTURE.md) — design decisions, scalability
    rationale, database portability, security model, ops.
  - [API-CONTRACT.md](API-CONTRACT.md) — every endpoint, response shapes,
    pagination and visibility conventions, status codes.

## Development quickstart

Prerequisites: Node.js 20.19+ (22 recommended), npm, and Python 3.10+ (3.12
recommended). Install `ffmpeg` too if you want generated thumbnails, duration
metadata, and the seeded demo videos.

From a fresh clone:

```bash
./scripts/setup-dev.sh --seed
./scripts/dev.sh
```

The setup script installs locked Node dependencies, creates
`recommender/.venv`, copies the safe local backend environment template, builds
the SQLite schema, and optionally seeds demo data. The development script then
starts the recommender on port 7010, API on port 3001, and web app on port 5173;
press Ctrl+C once to stop all three.

Open http://localhost:5173. The first screen asks whether you are a researcher
or a participant. With `--seed`, log in using
**demo1@example.com … demo8@example.com**, password **password123**.

To start from an empty database, omit `--seed` and register your first account
in the app. See [CONTRIBUTING.md](CONTRIBUTING.md) for manual component commands,
common change paths, and troubleshooting.

The researcher workspace keeps a local working copy for responsive editing and
synchronizes experiment definitions, datasets, assignments, interactions, and
owned exports through authenticated backend APIs. Published participant studies
always load the server-owned snapshot rather than trusting browser storage.

Researcher-defined filters and algorithms are Python functions executed by the
isolated recommender service, never in a participant's browser. The builder
provides large, full-screen-capable editors, complete function templates,
documented runtime variables, starter recipes, server-side validation, and
sample previews. `pre_filter(candidate, context)` returns `True` to keep a
candidate; `score_candidate(candidate, context)` returns the assigned
algorithm's score; and `post_filter(candidate, context)` returns a final
re-ranking score. Higher numeric values appear first. Imports, filesystem and
network access, attributes, and unbounded control flow are disabled in custom
methods.

Account roles and experiment ownership are enforced by the backend on every
research mutation; the frontend role gates are only the corresponding UX layer.

Set `RECOMMENDER_URL=http://127.0.0.1:7010` in `backend/.env` to have the
backend use it for `Recommended`, related videos, and research-experiment
ranking. General feeds retain their local fallback when the service is
unavailable; recommender experiments require the service. All research
algorithms and filters use the Python
pipeline: custom source is validated there before save, live participants rank
through it, and synthetic recommendation runs stop clearly rather than
bypassing a researcher's configured method.

**Optional participant integrations**

- Email invitation delivery uses Resend. Set `PUBLIC_APP_URL`,
  `RESEND_API_KEY`, and a verified `EMAIL_FROM`. Without these values, the
  researcher receives unique invitation links that can be distributed
  manually.
- Synthetic participant runs use OpenRouter. Researchers can provide an API
  key transiently in the experiment builder, or operators can set
  `OPENROUTER_API_KEY` on the API service. Keys entered in the builder are sent
  to the API for the queued run and are not stored.
- Synthetic training runs use one LLM request per selected video and collect
  only the configured ratings or other feedback signals. Synthetic recommender
  runs first ask the persona to choose one video from each algorithm-ranked
  recommendation slate (or reject the slate), record the justification, and
  then collect the configured feedback for the chosen video.
- Synthetic studies use **Run experiment** rather than a participant-facing
  publish action. Completed and failed runs can be started again from the
  researcher dashboard; a replacement run clears the preceding synthetic
  result rows before execution.
- Synthetic prompts use configuration-aware templates with the same `Task`,
  `Input`, `Instructions`, and `Output` sections. The builder exposes validated
  `{{runtime_variables}}` that researchers can insert at the cursor (for
  example `{{recommended_videos}}`, `{{current_video}}`, and `{{questions}}`).
  Exact JSON response contracts are generated by the API from the configured
  feedback signals and questionnaire types and cannot be weakened by a custom
  template.
- Recommendation-choice prompts enumerate the only accepted video IDs. If a
  model hallucinates an out-of-slate ID, the invalid call remains in the audit
  table and the application makes one corrective retry against the same slate.
- OpenRouter calls explicitly allow provider fallback routing and retry
  transient `408`, `429`, `502`, `503`, and `504` responses up to eight total
  attempts, honoring `Retry-After` when supplied. When an upstream provider is
  identified as overloaded, the next request excludes it so another endpoint
  serving the same configured model can be tried. If researcher privacy
  settings leave no alternative provider, that exclusion is removed and the
  approved provider remains eligible for the subsequent backoff retries.
  A provider request that produces no response within 30 seconds is retried
  once, rather than failing the complete experiment on the first timeout.
- The researcher dashboard provides a **View live activity** panel that polls
  the owner-only activity endpoint every two seconds. It displays the current
  persona and task, elapsed provider wait, rate-limit/fallback notes, prompts,
  and answers as they arrive.
- Every synthetic model invocation is immediately stored with `running` status
  in the experiment database's `syntheticLlmCalls` audit table and updated when
  the model finishes. Each row contains the fully rendered system
  and user prompts, raw and validated answers, model, context, latency, status,
  and validation/provider error. Narrow repairs of comments or trailing commas
  are marked `repaired` while preserving the untouched model answer. These
  rows are visible and exportable by the experiment owner but excluded from
  participant and public-dataset responses.

## Production deployment (Docker Compose)

The stack is nginx (static SPA + reverse proxy, the single ingress) + N API
replicas + PostgreSQL.

```bash
# 1. Secrets — both are required; Compose has no shared-password fallback.
printf 'JWT_SECRET=%s\nPOSTGRES_PASSWORD=%s\n' \
  "$(openssl rand -hex 48)" "$(openssl rand -hex 32)" > .env

# 2. Build and start. A one-shot migration service runs before API replicas.
docker compose up -d --build

# 3. Open http://localhost:8080 — then verify the full user journey:
node scripts/e2e-smoke.mjs
```

Operational notes:

- **Schema sync** — one `migrate` service runs `prisma db push` against a
  generated Postgres schema before API replicas start. It never passes
  `--accept-data-loss`, so a potentially destructive change stops deployment.
  Author Postgres migrations and switch this gate to `prisma migrate deploy`
  before using the stack for long-lived production data.
- **Scaling (single host)** — `docker compose up -d --scale api=3`. The api
  service publishes no host ports; nginx re-resolves the `api` DNS name every
  10 s, so new replicas are picked up without a reload. All replicas mount
  the same named `media` volume at `/app/uploads` — with the local-disk
  storage adapter this **shared-volume, single-host constraint is mandatory**.
  Scaling across hosts requires implementing the S3-compatible
  `StorageAdapter` first (the designed-for upgrade path; media routes encode
  IDs, never paths, so no route code changes).
- **Health** — liveness `GET /api/v1/healthz`, readiness `GET /api/v1/readyz`
  (DB + writable media + ffmpeg + the configured recommender's `/readyz`).
  Compose gates frontend on API health, API on the one-shot migration and
  recommender health, and migration on `pg_isready`.
- **Isolation** — database and recommender use separate internal-only networks;
  the recommender is non-root, read-only, capability-free, process/memory
  bounded, and exposes at most a configured number of concurrent requests.

## Testing

```bash
# Tests, typechecks, production builds, and Compose validation
./scripts/check.sh

# End-to-end smoke against a RUNNING stack (default http://localhost:8080):
# register -> login -> upload -> stream (Range/206) -> comment -> like
# -> subscribe -> search
node scripts/e2e-smoke.mjs                 # or: BASE_URL=... node scripts/e2e-smoke.mjs
```

## API overview

Base path `/api/v1` — full contract with shapes and conventions in
[API-CONTRACT.md](API-CONTRACT.md).

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/register` · `POST /auth/login` · `POST /auth/refresh` · `POST /auth/logout` · `PATCH /auth/password` · `GET /auth/me` |
| Channels | `GET /channels/:handle` · `GET /channels/:handle/videos` · `PATCH /channels/me` |
| Videos | `GET /videos` (feed: `recommended` / `latest` / `popular`) · `GET /videos/search` · `GET /videos/liked` · `GET /videos/mine` · `GET /videos/:id` · `GET /videos/:id/related` · `POST /videos` (upload) · `PATCH /videos/:id` · `DELETE /videos/:id` · `POST /videos/:id/view` · `PUT /videos/:id/reaction` |
| Media | `GET /media/videos/:id/stream` (Range/206) · `GET /media/videos/:id/thumb` |
| Comments | `GET /videos/:id/comments` · `GET /comments/:id/replies` · `POST /videos/:id/comments` · `PATCH /comments/:id` · `DELETE /comments/:id` · `PUT /comments/:id/like` |
| Subscriptions & library | `PUT /subscriptions/:handle` · `GET /subscriptions` · `GET /subscriptions/feed` · `GET /history` · `DELETE /history` |
| Health | `GET /healthz` · `GET /readyz` |

Conventions: JSON error envelope `{ error: { code, message } }`; cursor
pagination (`limit`, opaque `cursor` → `{ items, nextCursor }`); visibility
(`public` / `unlisted` / `private` — private is owner-only and 404s for
everyone else); rate limits with `429` + `Retry-After`.
