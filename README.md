# YourExperimenThub

[![CI](https://github.com/CoTimmers/YourExperimenThub/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/CoTimmers/YourExperimenThub/actions/workflows/ci.yml)

A self-hostable platform for researchers to build online experiments around
recommender systems in a YouTube-like video interface. Researchers configure
datasets, algorithms, participant flows, feedback signals, and sharing options;
participants join with an experiment code and interact with a familiar video
experience. The app is a monorepo (Fastify API + React SPA + optional Python
recommender service) on PostgreSQL everywhere: a small Docker container in
development and tests, a Docker Compose stack in production.

## Start here

| If you want to… | Read or run… |
|---|---|
| Run a study as a researcher | [docs/RESEARCHER-GUIDE.md](docs/RESEARCHER-GUIDE.md) (in a running installation: `/guide`) |
| Analyse exported study data | [docs/CODEBOOK.md](docs/CODEBOOK.md) (in a running installation: `/guide/codebook`) |
| Try the project locally | [Development quickstart](#development-quickstart) |
| Understand the system | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Change an API or data flow | [API-CONTRACT.md](API-CONTRACT.md) and [CONTRIBUTING.md](CONTRIBUTING.md) |
| Work on the React application | [frontend/README.md](frontend/README.md) |
| Work on ranking or Python filters | [recommender/README.md](recommender/README.md) |
| Deploy the complete stack | [Production deployment](#production-deployment-docker-compose) |
| Set up a VPS: HTTPS (Let's Encrypt), hardening, logs, sizing | [OPERATIONS.md](OPERATIONS.md#setting-up-the-server) |
| Back up, restore, recover from a lost server | [OPERATIONS.md](OPERATIONS.md#backups) |
| Update a deployment (and roll back) | [OPERATIONS.md](OPERATIONS.md#updating-a-deployment) |
| Report a vulnerability; supply chain and scanning | [SECURITY.md](SECURITY.md) |
| Understand CI, pins and Dependabot | [CONTRIBUTING.md](CONTRIBUTING.md#continuous-integration) |
| Review maintenance updates | [CHANGELOG.md](CHANGELOG.md) |
| Run it for real participants (GDPR) | [Privacy / GDPR](#privacy--gdpr) and [Terms of Use](#terms-of-use) |

## Features

- **Accounts & channels** — email/password auth (bcrypt 12), short-lived JWT
  access tokens kept in browser memory + rotating, revocable refresh tokens in
  an HttpOnly cookie (sessions synchronized across tabs); researcher sign-up
  can be open, gated by an access code, or closed; "Forgot your password?"
  and email confirmation with one-time links (researchers confirm their
  address before research actions; participants are never blocked); every
  researcher owns a channel (@handle, display name, description, avatar,
  subscriber count).
  Participants get a generated `participant_…` handle and the neutral name
  "Participant" and have no public channel, so a study id never becomes a
  public identity.
- **Videos** — mp4/webm uploads by researcher accounts, **off by default**
  (`VIDEO_UPLOADS_ENABLED=true` turns them on; streamed, size +
  magic-byte checked, per-user quota, platform-wide cap and free-disk floor),
  ffmpeg thumbnail + duration extraction, HTTP Range streaming, deduplicated
  and batched view counting, like/dislike, public / unlisted / private
  visibility enforced everywhere (feeds, search, streams, thumbs), owner
  Studio for edit/delete.
- **Comments** — one level of replies, comment likes, edit/delete (author or
  video owner), Top/Newest sort.
- **Experiment builder** — researcher/participant entry point, private
  researcher dashboard, experiment drafts, generated participant codes,
  dataset choices (shared datasets, videos hosted on the platform, imported
  video ids, imported interaction logs), baseline/custom algorithm configuration, synthetic
  user settings, optional pre-ranking candidate filters and post-ranking
  re-rankers (including isolated researcher-defined Python methods with live
  validation and sample previews), feedback signals, interaction depth, end questionnaire, preview
  mode, experiment deletion, JSON/schema exports, and data/algorithm sharing
  toggles (a draft's "Share data" choice is saved with it and applied when it
  is published, from any browser), and an optional **completion URL**
  (e.g. Prolific's `…/submissions/complete?cc=CODE`, with `{externalId}` /
  `{participantId}` placeholders): once the server confirms a participant
  finished, the "Study complete" screen sends them back to the recruitment
  platform.
- **Python projects** (optional executor) — multi-file Python with classes,
  pandas / scipy / scikit-learn, and the researcher's own pinned packages,
  executed in gVisor sandboxes with a validation console (stage, traceback,
  captured output, ranking preview), per-researcher environments and quotas.
- **YouTube-like participant surface** — paginated home feed (recommended/latest/popular), search (terms with a word of 3+ letters or digits) across title /
  tags / description / channel with relevance/date/views sort, related
  videos, and an optional Python recommender service for recommended feeds.
- **Subscriptions & library** — subscribe/unsubscribe, subscriptions feed,
  watch history (clearable), liked-videos list.
- **Privacy controls** — a privacy notice (`/privacy`, en/fr/nl/de) naming
  the operator; the registration's privacy box and "may contact me again"
  consent (stored with the account, changeable in the account settings);
  per-study informed consent before a participant's first data; a personal
  data download (JSON) and self-service account deletion — participants
  choose to withdraw their study data or keep it unlinked from their account. See
  [Privacy / GDPR](#privacy--gdpr).
- **Terms of Use** — `/terms` (en/fr/nl/de), accepted at registration
  and again whenever a new version is published: researchers are the
  controllers of their studies' data, the operator processes it on their
  behalf, the service is provided "as is". A **template** to have reviewed
  by a lawyer ([Terms of Use](#terms-of-use)).
- **Optional Google services, off by default** — reCAPTCHA v3 on
  registration and "Forgot your password?", Google Analytics 4 on the public
  and researcher pages after an explicit consent; never in studies or for
  participants ([Optional Google services](#optional-google-services)).
- **Researcher guide and export codebook** — rendered by the app at `/guide`
  and `/guide/codebook` from [docs/](docs/) (the repository can stay
  private); whole-study JSON exports carry a `meta` block (format version,
  software version, study incarnation and save, time) and file names say
  what and when.
- **Minimal administration** — accounts the operator makes administrators
  (`node dist/cli/admin.js grant <email>`, never through the web) get an
  "Administration" page: search and page accounts, videos and studies;
  suspend an account, confirm its address, send a password reset link or
  delete it; remove a video; archive a study. Every action is logged
  (OPERATIONS.md "Administrators").
- **Seeded demo** — one command creates demo users, real playable
  ffmpeg-generated videos, comments, likes, and subscriptions.

## Architecture at a glance

```
Browser ──▶ Caddy (TLS overlay: Let's Encrypt, the only public ports)
             │
             ▼
            nginx (frontend container)          ┌──▶ PostgreSQL (dev, tests, CI, prod)
            • static React build                │
            • proxies /api and /media ──▶ Fastify API (stateless, N replicas)
            • security headers, global limits   ├──▶ StorageAdapter (shared uploads volume → S3-ready)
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
    rationale, database and migrations, security model, ops.
  - [API-CONTRACT.md](API-CONTRACT.md) — every endpoint, response shapes,
    pagination and visibility conventions, status codes.

## Development quickstart

Prerequisites: Node.js 22.13+ on the 22 LTS line (see `.nvmrc`) or Node.js 24+,
npm, Python 3.12+, and Docker with Compose v2 (the development PostgreSQL runs in a
container, and so do the backend tests). Install `ffmpeg` too if you want
generated thumbnails, duration metadata, and the seeded demo videos.

From a fresh clone:

```bash
./scripts/setup-dev.sh --seed
./scripts/dev.sh
```

The setup script installs locked Node dependencies, creates
`recommender/.venv` (hash-pinned numpy), copies the safe local backend
environment template, starts the development PostgreSQL
([docker-compose.dev.yml](docker-compose.dev.yml): container
`yeh-dev-postgres`, `127.0.0.1:55432`, data in the `yeh-dev-pgdata` volume),
applies the migrations, and optionally seeds demo data (a database created
before the 2026-09-29 migration-history reset is refused with the command that
recreates it, see [CONTRIBUTING.md](CONTRIBUTING.md#database-migrations)). The
development script makes sure that database is running and migrated, then
starts the recommender
on port 7010 (bound to `127.0.0.1` — it executes researcher Python and has no
container around it in development), API on port 3001, and web app on port
5173; press Ctrl+C once to stop all three (the database container keeps
running; `docker compose -f docker-compose.dev.yml stop` stops it, `down -v`
deletes it with its data).

Open http://localhost:5173. The first screen asks whether you are a researcher
or a participant. With `--seed`, log in using
**demo1@example.com … demo8@example.com**, password **password123** (their
email addresses count as confirmed). Development sends no email: the email
confirmation link of a new account and password reset links are printed in
the API's output, on lines starting with `[dev-only]` — open them from there.

To start from an empty database, omit `--seed` and register your first account
in the app. Development accepts video uploads (researcher account menu →
Upload video; the development `backend/.env` sets `VIDEO_UPLOADS_ENABLED=true`,
and `scripts/dev.sh` turns them on when an older `backend/.env` does not say),
whereas a deployment does not unless configured (see
[Production deployment](#production-deployment-docker-compose)). See
[CONTRIBUTING.md](CONTRIBUTING.md) for manual component commands,
common change paths, and troubleshooting.

The researcher workspace keeps a local working copy for responsive editing and
synchronizes experiment definitions, datasets, assignments, interactions, and
owned exports through authenticated backend APIs. The server copy is
authoritative: every save carries the experiment's `syncVersion`, a concurrent
change elsewhere is reported instead of overwritten, and experiments deleted on
another device disappear locally. Published participant studies always load the
server-owned snapshot rather than trusting browser storage.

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

When the operator runs the sandbox executor, a custom algorithm can instead be
a **Python project**: several files where `recommender.py` defines
`class Recommender` with an optional `fit(dataset)` (called once per sandbox
with the experiment's videos and imported interactions) and
`rank(request) → {videoId: score}` (candidates left out are filtered). Projects
may import the base environment (Python 3.12, numpy, scipy, pandas,
scikit-learn, the platform's `yeh` helpers) and packages from the researcher's
own environments — pinned `name==version` lists built in the dashboard (CPU
only; GPU packages are refused; 500 MB per environment, 3 environments and
1 GB per researcher, 7 200 CPU-seconds per day). Each experiment gets its own
gVisor sandbox with no network; a project replaces the configured pre/post
filters for its arm. The researcher contract and SDK are documented in
[sandbox/README.md](sandbox/README.md).

Account roles and experiment ownership are enforced by the backend on every
research mutation; the frontend role gates are only the corresponding UX layer.
Researcher self-registration is open in development; in production it is
closed unless `RESEARCHER_SIGNUP_CODE` (≥ 12 characters, then required at
registration) or `ALLOW_OPEN_RESEARCHER_SIGNUP=true` is set, because
researcher accounts can run Python code and start paid LLM runs.

Every research ranking attempt is recorded as a ranking event (`python` or
`fallback`, with the reason: recommender unavailable, unusable result,
capacity, or custom-stage errors). The dashboard's **Ranking outcomes** panel
and the exports show them, so impressions that were not produced by the
configured algorithm can be identified. Participants never see ranking
diagnostics; researchers see them in preview.

Set `RECOMMENDER_URL=http://127.0.0.1:7010` in `backend/.env` to have the
backend use it for `Recommended`, related videos, and research-experiment
ranking. General feeds retain their local fallback when the service is
unavailable; recommender experiments require the service. All research
algorithms and filters use the Python
pipeline: custom source is validated there before save, live participants rank
through it, and synthetic recommendation runs stop clearly rather than
bypassing a researcher's configured method.

**Optional participant integrations**

- Email delivery uses Resend — invitations, and the password reset and email
  confirmation links of every account ([Email confirmation](#email-confirmation)).
  Set `PUBLIC_APP_URL`, `RESEND_API_KEY`, and a verified `EMAIL_FROM`
  ([OPERATIONS.md](OPERATIONS.md#email): domain, SPF, DKIM, DMARC). An
  invitation (subject and
  body) is written in the study's participant language (English, French,
  Dutch or German). Emails are sent in the
  background after the request returns; the dashboard shows each invitation's
  delivery status and can re-send pending ones. Every newly issued link is also
  returned to the researcher once, so it can be distributed manually (and it is
  the only option without Resend). Links carry the token in the URL fragment
  and expire after `INVITATION_TTL_DAYS` (default 30); re-sending never touches
  invitations that participants already accepted.
- Synthetic participant runs use OpenRouter with **the researcher's own API
  key**, entered when starting a run, sent to the API for that run only, and
  never stored. The platform has no OpenRouter key of its own, so LLM usage is
  always billed to the researcher who starts the run.
- Video metadata enrichment resolves public oEmbed fields (title, channel,
  thumbnail) without any key. Full YouTube metadata (views, duration, publish
  date, likes, comments) uses the researcher's own YouTube Data API key,
  entered in the dashboard for that enrichment; the platform has no key. The
  same key imports a YouTube playlist into a study's video list in the
  builder (sent with that import only, never stored).
- Synthetic training runs use one LLM request per selected video and collect
  only the configured ratings or other feedback signals. Synthetic recommender
  runs first ask the persona to choose one video from each algorithm-ranked
  recommendation slate (or reject the slate), record the justification, and
  then collect the configured feedback for the chosen video.
- Synthetic studies use **Run experiment** rather than a participant-facing
  publish action. Every precondition (key, personas, playable videos, feedback
  signals, call budget) is checked before the run is queued. Completed and
  failed runs can be started again from the researcher dashboard; because a
  replacement run clears the preceding synthetic result rows, the dashboard
  asks for an explicit confirmation first.
- Runs survive infrastructure trouble visibly: each run holds a lease with a
  heartbeat, a run whose API process crashed is marked failed with an
  `Interrupted:` message within about five minutes, and a graceful shutdown
  marks it immediately, so it can be restarted instead of staying queued.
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
  transient `408`, `429`, `502`, `503`, and `504` responses as well as
  connection-level failures, with at most eight requests in total, honoring
  `Retry-After` when supplied. When an upstream provider is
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
  are marked `repaired` while preserving the untouched model answer. Each row
  also says whether its persona run's results were `persisted` or `discarded`
  (failed or interrupted persona runs), so audit rows and result rows can be
  reconciled. These rows are visible and exportable by the experiment owner but
  excluded from participant and public-dataset responses.

## Production deployment (Docker Compose)

The stack is nginx (static SPA + reverse proxy, security headers, rate
limits) + N API replicas + PostgreSQL + the sandboxed Python recommender,
and on a server **Caddy** in front ([`docker-compose.tls.yml`](docker-compose.tls.yml)):
HTTPS with Let's Encrypt certificates, the only container with public ports.
Every container runs unprivileged, read-only, capability-free and
resource-bounded ([OPERATIONS.md](OPERATIONS.md#container-hardening)).

**Try it on your machine** (plain HTTP on `127.0.0.1:8080`):

```bash
# 1. Secrets — the JWT, data-key and Postgres secrets are required (no
#    insecure fallback). DATA_KEY_SECRET keys the stored participant ids and
#    pseudonyms: keep it forever (OPERATIONS.md "Secrets"). Researcher sign-up
#    is closed in production unless you set an access code (>= 12 characters)
#    or ALLOW_OPEN_RESEARCHER_SIGNUP=true.
printf 'JWT_SECRET=%s\nDATA_KEY_SECRET=%s\nPOSTGRES_PASSWORD=%s\nRESEARCHER_SIGNUP_CODE=%s\n' \
  "$(openssl rand -hex 48)" "$(openssl rand -hex 48)" "$(openssl rand -hex 32)" "$(openssl rand -hex 12)" > .env

# 2. Build and start. A one-shot migration service (same image as the API)
#    applies the committed Postgres migrations before any API replica starts.
docker compose up -d --build

# 3. Open http://localhost:8080 — then verify the user and research journeys
#    (the scripts register a researcher, so export the same access code; they
#    confirm its email address with the operator command of "Email
#    confirmation" below, so run them from this directory):
export RESEARCHER_SIGNUP_CODE="$(sed -n 's/^RESEARCHER_SIGNUP_CODE=//p' .env)"
node scripts/e2e-smoke.mjs
node scripts/e2e-research-algorithm.mjs http://localhost:8080

# 4. This stack sends no email (no RESEND_API_KEY): confirm the researcher
#    account you register in the browser with a link printed here (or set
#    EMAIL_VERIFICATION_REQUIRED=false; see "Email confirmation" below):
docker compose exec -T api node dist/cli/account-links.js verify-email you@example.org

# 5. Optional: make your account an administrator ("Administration" in the
#    account menu after a reload; OPERATIONS.md "Administrators"):
docker compose exec -T api node dist/cli/admin.js grant you@example.org
```

**Deploy on a VPS with HTTPS** (Let's Encrypt; follow the host checklist of
[OPERATIONS.md](OPERATIONS.md#setting-up-the-server) first — SSH keys,
firewall 22/80/443, Docker daemon settings — and point a DNS record at the
server):

```bash
git clone <repository> /opt/yourexperimenthub && cd /opt/yourexperimenthub
cp .env.example .env && editor .env        # JWT_SECRET, DATA_KEY_SECRET, POSTGRES_PASSWORD, PRIVACY_*, TERMS_*, …
cat >>.env <<'ENV'
COMPOSE_FILE=docker-compose.yml:docker-compose.tls.yml
PUBLIC_HOSTNAME=experiments.example.org
ACME_EMAIL=ops@example.org
# Logs deleted after 14 days, as the privacy notice will say (needs the
# journald retention of OPERATIONS.md "Logs"):
LOG_DRIVER=journald
PRIVACY_LOG_RETENTION_DAYS=14
# First run: Let's Encrypt's staging CA; remove once the site works.
ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory
ENV
docker compose up -d --build
docker compose logs -f caddy               # "certificate obtained successfully"
# then remove ACME_CA from .env and: docker compose up -d
```

`PUBLIC_APP_URL` and `CORS_ORIGIN` then follow `PUBLIC_HOSTNAME`, the
session cookie is `Secure`, HSTS is on (roll it out gently:
[OPERATIONS.md](OPERATIONS.md#hsts)), and HTTP redirects to HTTPS. A server
that already runs nginx can keep it as the TLS edge instead
([host nginx + certbot](OPERATIONS.md#alternative-host-nginx--certbot)).
Then install the backups ([OPERATIONS.md](OPERATIONS.md#install-once)); the
memory limits for a small VPS are in [Sizing](OPERATIONS.md#sizing).

**Video uploads are off by default.** A fresh deployment accepts no uploads:
`POST /api/v1/videos` answers `403 UPLOADS_DISABLED`, the web app hides
Upload (a researcher's "Your videos" stays, to edit, make private or delete
videos already stored), and researchers build studies on imported YouTube or
direct-URL videos, shared datasets, or videos already on the platform. To host
videos, add `VIDEO_UPLOADS_ENABLED=true` to `.env` and run
`docker compose up -d` again; the storage limits then apply — `MAX_UPLOAD_MB`
per file (default 500; above it also raise `client_max_body_size` in
`infra/nginx.conf`), `USER_QUOTA_MB` per account (2048), `MEDIA_TOTAL_MAX_GB`
for the whole platform (50), `MEDIA_MIN_FREE_GB` kept free on the media volume
(5), researcher accounts only unless `ALLOW_PARTICIPANT_UPLOADS=true`, 10
uploads per hour per account. Turning uploads off again keeps every stored
video playable. The smoke journey above uploads a video when the server
accepts uploads and otherwise checks the `403` and skips its media steps
(`EXPECT_VIDEO_UPLOADS=true` makes it fail instead).

Every knob (HTTPS, cookie security, email, invitation TTL, trusted upstream
proxies, upload and media limits, database pool and PostgreSQL settings,
recommender budgets, Python-project executor, container memory, logs) is
documented in [.env.example](.env.example).

### Email confirmation

Every account gets a one-time link to confirm its email address when it
registers, and "Forgot your password?" emails a reset link
([API-CONTRACT.md](API-CONTRACT.md#password-reset-and-email-confirmation)).
**Researchers** confirm their address before they create or publish studies,
send invitations, upload videos, build Python environments or publish
algorithms (`403
EMAIL_NOT_VERIFIED`; the web app shows a banner with "Send a new link").
**Participants are never blocked**: recruitment links, joining and taking
part work without a confirmed address; they are offered the link and nothing
depends on it.

Both features need email delivery (`RESEND_API_KEY`,
[OPERATIONS.md](OPERATIONS.md#email)). A production server without it sends
nothing, offers no "Forgot your password?", and warns loudly at startup.
Choose one:

- **Configure email delivery** (recommended): researchers confirm their
  address themselves, and everyone can reset a forgotten password.
- **`EMAIL_VERIFICATION_REQUIRED=false`** in `.env`: researchers are not asked
  to confirm their address; keep researcher sign-up behind an access code
  then. There is no self-service password reset.

Either way, an operator can issue a link by hand — printed, not emailed — for
someone whose mailbox never gets the platform's emails:
`docker compose exec -T api node dist/cli/account-links.js verify-email|reset-password <email>`
([OPERATIONS.md](OPERATIONS.md#email)). The end-to-end journeys use the same
command to confirm their test researchers (and `dist/cli/admin.js` for the
smoke journey's administration step), so run them from the stack's
directory (or set `E2E_ACCOUNT_LINKS_CMD` and `E2E_ADMIN_CMD`).

**Python projects (optional).** They need gVisor on the host and the executor
overlay:

```bash
sudo ./scripts/install-gvisor.sh          # Debian/Ubuntu VM; registers runsc with Docker
printf 'COMPOSE_FILE=docker-compose.yml:docker-compose.executor.yml\nEXECUTOR_TOKEN=%s\nDOCKER_GID=%s\n' \
  "$(openssl rand -hex 32)" "$(stat -c %g /var/run/docker.sock)" >> .env
docker compose up -d --build
node scripts/e2e-python-project.mjs      # environment build, validation, ranking
```

The executor mounts the Docker socket and is therefore the most privileged
component; read [executor/README.md](executor/README.md) before enabling it.
The first start builds the ~500 MB base image. The platform works without
the executor — project features are simply hidden.

Operational notes:

- **Backups** — the stateful parts are the `pgdata` (database) and `media`
  volumes. `scripts/backup.sh` backs both up (a consistent `pg_dump`
  snapshot, then the media volume; optional [age](https://age-encryption.org)
  encryption, retention, off-site hook), `scripts/backup-verify.sh` proves a
  backup restores, `scripts/restore.sh` restores one — and replays the
  **deletion journal**, so accounts deleted after the backup was taken stay
  deleted; `infra/backup/` has the systemd timers (nightly backup, weekly
  verification, the journal copied every 15 minutes, failure alerts).
  [OPERATIONS.md](OPERATIONS.md) is the guide: installation, encryption keys,
  off-site copies, restore, the disaster-recovery runbook for a new server,
  and what backups mean for GDPR. Keep a copy of `.env` (above all
  `DATA_KEY_SECRET`) in your password manager: it is not in the backups.
- **Schema migrations** — the `migrate` service runs `prisma migrate deploy`
  against the committed `backend/prisma/migrations/` (the same history
  development and CI use) and refuses to start without one;
  `docker compose run --rm migrate prisma migrate status` inspects a database.
  The history was reset on 2026-09-29 to a single `init` migration: a stack
  whose `pgdata` volume was created before that must be recreated with
  `docker compose down -v` (deletes the database **and** the `media` volume).
  Adding a migration: [CONTRIBUTING.md](CONTRIBUTING.md#database-migrations);
  CI fails when `backend/prisma/schema.prisma` has changes no migration covers
  (`npm --prefix backend run db:check`).
- **Fail-closed configuration** — the API treats an unset `NODE_ENV` as
  `production`: it refuses to start without a strong `JWT_SECRET` and a
  strong, different `DATA_KEY_SECRET` (≥ 32 characters each), keeps researcher
  sign-up closed and hides error details. Only an explicit
  `NODE_ENV=development` (backend/.env, `scripts/dev.sh`) or `test` accepts the
  development secrets.
- **Media storage** — uploads are off unless `VIDEO_UPLOADS_ENABLED=true`
  (see above); then they are for researcher accounts
  (`ALLOW_PARTICIPANT_UPLOADS=true` opens them to participants). Besides the
  per-user quota (`USER_QUOTA_MB`), all stored media together may not exceed
  `MEDIA_TOTAL_MAX_GB` (default 50) and an upload may not leave less than
  `MEDIA_MIN_FREE_GB` (default 5) free on the media volume, which shares the
  disk with PostgreSQL on a single host; both answer `507 STORAGE_FULL`.
  Spool files abandoned by a crash are swept after `UPLOAD_TMP_MAX_AGE_HOURS`.
- **Database sizing** — each API replica opens at most `DATABASE_POOL_SIZE`
  (default 10) connections; keep replicas × pool size + 5 below
  `POSTGRES_MAX_CONNECTIONS` (default 100). The `postgres` service runs with
  explicit settings (`POSTGRES_SHARED_BUFFERS`, `POSTGRES_WORK_MEM`, … in
  `.env.example`) instead of the image defaults.
- **HTTPS** — the TLS overlay (above; [OPERATIONS.md](OPERATIONS.md#https-with-lets-encrypt-the-tls-overlay)):
  Caddy obtains and renews Let's Encrypt certificates, redirects HTTP,
  speaks HTTP/2 and HTTP/3, and is the only container with public ports
  (Docker bypasses ufw for published ports, so nothing else publishes; the
  frontend's own port is loopback-only). Security headers — CSP, HSTS,
  `nosniff`, frame, referrer and permissions policies, COOP/CORP — are set in
  one place, the frontend nginx ([OPERATIONS.md](OPERATIONS.md#security-headers));
  Caddy adds a strict baseline only to the responses it makes itself (the
  redirect, 502/504). A dead upstream fails fast (connect timeouts of 5 s;
  [OPERATIONS.md](OPERATIONS.md#timeouts-and-request-sizes)).
- **Sessions over HTTPS** — the refresh cookie is `Secure` by default
  (`COOKIE_SECURE=true`), always when `PUBLIC_APP_URL` is https (the API
  refuses `COOKIE_SECURE=false` then). Browsers accept it on
  `http://localhost`; any other plain-HTTP test setup must set
  `COOKIE_SECURE=false`.
- **Client addresses** — Caddy sets `X-Forwarded-For` (ignoring the
  client's), nginx trusts it only from Caddy's network (`NGINX_TRUSTED_PROXIES`;
  a host proxy or load balancer instead: its address), and the API only from
  nginx's fixed `edge` subnet (`EDGE_SUBNET`, default `10.213.0.0/24`;
  `TRUST_PROXY` takes addresses and CIDRs only). Rate limits key IPv4 clients
  by address and IPv6 clients by /64 ([OPERATIONS.md](OPERATIONS.md#client-addresses-and-rate-limits)).
- **Logs** — rotated for every service (`LOG_DRIVER`: `local` by size, or
  `journald` by age); the API masks passwords, tokens, keys, cookies and
  email addresses in every line; nginx logs paths without query strings
  ([OPERATIONS.md](OPERATIONS.md#logs)).
- **Sizing** — the memory limits, measured, and the values for a 2 GB
  (without Python projects), 4 GB (with them: the executor's sandboxes and
  builds share one memory budget, `SANDBOX_MEMORY_BUDGET_MB`) or 8 GB VPS:
  [OPERATIONS.md](OPERATIONS.md#sizing).
- **Scaling (single host)** — `docker compose up -d --scale api=3`. The api
  service publishes no host ports; nginx re-resolves the `api` DNS name every
  10 s, so new replicas are picked up without a reload. All replicas mount
  the same named `media` volume at `/app/uploads` — with the local-disk
  storage adapter this **shared-volume, single-host constraint is mandatory**.
  Scaling across hosts requires implementing the S3-compatible
  `StorageAdapter` first (the designed-for upgrade path; media routes encode
  IDs, never paths, so no route code changes). Background research work
  (synthetic runs, enrichment, invitation delivery) coordinates through the
  database and is safe with several replicas; keep
  `RESEARCH_PYTHON_MAX_CONCURRENCY_PER_EXPERIMENT` × replicas within the
  recommender's `MAX_CONCURRENT_RESEARCH_REQUESTS`.
- **Health** — liveness `GET /api/v1/healthz`, readiness `GET /api/v1/readyz`
  (DB + writable media + ffmpeg + the configured recommender's `/readyz`).
  Compose gates frontend on API health, API on the one-shot migration and
  recommender health, and migration on `pg_isready`. Long-running services
  restart unless stopped; the API is memory- and process-capped.
- **Isolation** — database and recommender use separate internal-only networks;
  every service is non-root, read-only, capability-free and process/memory
  bounded ([OPERATIONS.md](OPERATIONS.md#container-hardening)); the
  recommender self-checks its memory budget at startup and exposes at most a
  configured number of concurrent requests. Its Python image and numpy are
  pinned; upgrading them follows the review procedure in
  [recommender/README.md](recommender/README.md#supply-chain-and-surface-drift).

## Privacy / GDPR

Whoever runs an installation for real participants is the **data controller**
for it (together with the research teams, for their studies): the software
provides the means, the operator provides the notice, the legal basis and the
organisation around it.

**What you must fill in** (`.env`): `PRIVACY_OPERATOR_NAME` (your
institution or lab) and `PRIVACY_CONTACT_EMAIL` (where people send privacy
requests — your data protection contact). The web app's privacy notice
(`/privacy`, linked from sign-up, every page's footer and every study's
consent step) shows them; the API warns at startup while they are empty.
If your institution has its own privacy policy, add `PRIVACY_POLICY_URL`: the
notice links it.

**What you must check.** The notice describes what this software stores and
does (below). Read it in the four languages and make sure it matches your
installation: your email provider (Resend, if you configured email),
the countries your servers and backups are in, your legal basis and
supervisory authority. The notice states how long backups keep data —
deleted data included — from `PRIVACY_BACKUP_RETENTION_DAYS` (default 30,
which covers the default retention of `scripts/backup.sh` and its off-site
hook); keep it in step with your backup settings
([OPERATIONS.md](OPERATIONS.md#retention-and-gdpr)). It states how long
server logs are kept from `PRIVACY_LOG_RETENTION_DAYS` — set it only when
logs are deleted by age (`LOG_DRIVER=journald` with journald's retention,
[OPERATIONS.md](OPERATIONS.md#logs)); unset, it says "according to the
operator's rules".
Where it does not fit, publish your own policy and link it with
`PRIVACY_POLICY_URL` — the texts live
in `frontend/src/lib/i18n/privacy/`. Researchers remain responsible for their
studies: each study's informed-consent text (builder, step 1) must say who
runs it, why, what is collected, how long it is kept and how to withdraw.

**What the platform does**
- Stores accounts (email and whether it was confirmed, bcrypt password hash,
  consent choices with their time), sign-in sessions (hashed, ≤ 30 days),
  emailed one-time links (password reset ≤ 1 hour, email confirmation
  ≤ 48 hours: hashed, deleted within a day after they expire), study participation (a
  study-specific participant id, the recruitment id typed, the arm, join and
  consent time, interactions, questionnaire answers), platform activity
  (comments, likes, subscriptions, history, uploads) and invitation emails.
- Participant ids are keyed digests (not derivable from an account id or an
  email); shared datasets are pseudonymized (no recruitment ids, profiles,
  free text or times).
- Asks for the privacy notice at registration and, per study, for informed
  consent before the first data (declining stores nothing); the contact
  consent is stored with the account and withdrawn everywhere from the
  account settings.
- Lets everyone download their data (`/account` → "Download my data") and
  delete their account: participants choose between withdrawing their study
  data and keeping it unlinked from their account (ids re-keyed; times, arm,
  answers and their own free text kept — pseudonymization, not anonymity,
  and the web app says so); a researcher's studies, uploads, environments and
  publications go with the account. Pseudonymized copies of a shared dataset
  that other researchers already made are not linked to the account and stay
  (the deletion page and the privacy notice say so). A study that used one of
  the account's platform videos keeps the row, without the video's title,
  description or channel name. Deletion is audited in the API log without
  personal data (a random id, the account type, the choice and counts),
  answers `202` and finishes in the background when it takes more than a few
  seconds, and is resumed automatically if interrupted. Re-authentication
  (deletion, password change) is locked for a while after five wrong
  passwords in a row.
- Gives the operator's administrators (accounts the operator chose with
  `dist/cli/admin.js`) a list of accounts with their email addresses, and of
  videos and studies; what they do (suspend, confirm an address, send a reset
  link, delete an account, remove a video, archive a study) is logged with
  ids only. A suspended person cannot sign in, so cannot download or delete
  their data themselves: handle such requests by email (an administrator can
  delete the account; for a download, lift the suspension for a moment).
- Sends a participant who finished a study to the study's completion URL
  when the research team set one (usually the recruitment platform they came
  from), with the recruitment id or study participant id if the URL asks for
  them; the privacy notice says so.
- Uses one cookie, the HttpOnly sign-in cookie; no analytics, trackers or
  third-party cookies — unless the operator enables one of the
  [optional Google services](#optional-google-services) (reCAPTCHA on
  registration and password reset, Google Analytics after consent), which the
  notice then describes. Studies may embed YouTube (privacy-enhanced mode) or
  other video hosts the researcher chose: those receive the viewer's IP.
- Keeps no client IP in its own logs (method and path only, no query
  string; passwords, tokens, keys, cookies and email addresses masked in
  every line). The nginx access log records the client IP, time, method,
  path without query string, status and size — no user agent, no referer —
  and is rotated with every other container log (`LOG_DRIVER`; by age with
  journald, [OPERATIONS.md](OPERATIONS.md#logs)). Anonymous view
  de-duplication keys are keyed digests kept ≤ 24 h.

- Records the acceptance of the [Terms of Use](#terms-of-use) (version and
  time) with every account and in its data download.

**What it does not do**: it does not know your legal basis, keep a register
of processing activities, sign data processing agreements or handle requests
that arrive by email — those are yours. Account deletion removes data from the
live database and media store at once; backups keep it until they expire
(the retention the notice states). A restore applies account deletions made
after the backup again, from the deletion journal (random account ids and
times, no personal data); other changes made since — a withdrawn consent,
data deleted by a researcher — come back, and
[OPERATIONS.md](OPERATIONS.md#after-a-restore) says what to do then.

## Terms of Use

The web app's Terms of Use (`/terms`, English, French, Dutch and German,
linked from registration, every page's footer, every study's consent step
and the builder) set the rules between the operator, researchers and
participants: the service, accounts, **researchers as the controllers** of
their studies' personal data (lawful basis, ethics approval, information and
consent, recruitment and payment, minimization, retention, participants'
requests, their content and code), **data processing terms** under which the
operator processes study data on the researchers' behalf (GDPR Article 28:
instructions, confidentiality, security, other processors, assistance,
deletion, audits), participants, acceptable use, content licences, the
service "as is" with liability limited **to the extent the law permits**
(never for intent, gross negligence, death or injury, nor against mandatory
consumer law), suspension, changes, governing law and contact.

> **The text is a template.** Have it reviewed by a lawyer for your
> institution and country before you open the platform, and adapt it
> (`frontend/src/lib/i18n/terms/`, the four languages).

**What you set** (`.env`): the operator is the one of the privacy notice
(`PRIVACY_OPERATOR_NAME`, `PRIVACY_CONTACT_EMAIL`); `TERMS_GOVERNING_LAW`
and `TERMS_JURISDICTION` name the law and the courts as you want them shown
(e.g. `Belgium`, `the courts of Brussels`). The API warns at startup in
production while they are unset.

**Acceptance.** Registration requires the box (the version the form shows;
an older page gets `409 TERMS_CHANGED`), and the account stores the version
and time — also in the personal-data download. **Changing the text** means
bumping `TERMS_VERSION` in `frontend/src/lib/terms.ts` and
`backend/src/modules/account/terms.ts` (a test keeps them equal) and
deploying: every signed-in person is then asked to accept the new version
(participants in the study's language), and until they do the API refuses
their changes with `403 TERMS_NOT_ACCEPTED` — reading, downloading and
deleting their data stay possible ([API-CONTRACT.md](API-CONTRACT.md#terms-of-use);
[OPERATIONS.md](OPERATIONS.md#terms-of-use)).

**Optional Google services.** The terms have a clause for each
[optional Google service](#optional-google-services), shown only while the
service is on: reCAPTCHA (registration and password reset are protected by
it; Google's Privacy Policy and Terms of Service apply — the sentence Google
requires when its badge is hidden) and Google Analytics (audience of the
public and researcher pages, only with the visitor's consent, withdrawable
under "Cookie settings", never on study pages or for participants). The
version in force carries the enabled services — `2026-10-02`,
`2026-10-02+recaptcha`, `2026-10-02+recaptcha+analytics` — so turning a
service on (or off) asks every signed-in person to accept the terms again
through the same flow.

## Optional Google services

Two Google services can be turned on; both are **off by default** and then
fully inert: no Google script on any page, no request to Google, nothing of
Google in the Content-Security-Policy, the privacy notice says "no
analytics or tracking tools" and the Terms of Use have no Google clause.

| Service | What it does | Where it runs |
|---|---|---|
| **reCAPTCHA v3** (`RECAPTCHA_SITE_KEY` + `RECAPTCHA_SECRET_KEY`) | Invisible bot check, score-based. The web app sends a token with the form; the API asks Google's `siteverify` before anything else (5 s timeout; the action, the hostname of `PUBLIC_APP_URL` and a score ≥ `RECAPTCHA_MIN_SCORE`, default 0.5, must match): `400 CAPTCHA_FAILED` otherwise. Google unreachable: registration fails closed (`503 CAPTCHA_UNAVAILABLE`); "Forgot your password?" goes on with its usual `202` (the per-address and per-client caps still bound it). The badge is hidden; the forms show Google's attribution text instead. | Registration (both account types) and "Forgot your password?" only. A page that loaded the script leaves it behind with a full page load when the visitor moves on. |
| **Google Analytics 4** (`GA_MEASUREMENT_ID`, `G-…`) | Audience measurement, **only after an explicit opt-in**: a banner (Accept / Decline, equally prominent) remembered in the browser and changeable from "Cookie settings" in the footer; nothing loads before the choice, nothing ever after "Decline", and withdrawing deletes the `_ga` cookies. Consent Mode v2 with everything denied but `analytics_storage` (after consent), no Google signals, no ad personalization, cookies ≤ 13 months; page views are sent by the app, path only (no query string). GA4 itself does not log or store IP addresses. | Public pages (home, browse, search, watch, channels, guide, privacy, terms) and researcher pages (dashboard, builder, datasets, studio, upload) — **never** on study pages or in study mode, on participant, invitation, sign-in or account-link pages, on any page opened in a study's language (`?lang=`), or while a participant account is signed in. A page that loaded the script leaves it behind with a full page load before any other page. |

**Research participants are never tracked**: no study data, study page or
participant session reaches Google Analytics. reCAPTCHA sees a participant
only on the registration page, like any visitor.

**How to enable** (`.env`, then `docker compose up -d` — the API and the
frontend nginx both read them; the CSP follows by itself):

- reCAPTCHA: at <https://www.google.com/recaptcha/admin> create a key of type
  **Score based (v3)** whose domain list contains `PUBLIC_HOSTNAME` (and
  `localhost` to try it locally), then set `RECAPTCHA_SITE_KEY` and
  `RECAPTCHA_SECRET_KEY` (both, or the API refuses to start) and optionally
  `RECAPTCHA_MIN_SCORE`. Watch the score distribution in the reCAPTCHA
  console before raising the threshold.
- Google Analytics: at <https://analytics.google.com> create a GA4 property
  and a **web data stream** for `PUBLIC_HOSTNAME`, then set
  `GA_MEASUREMENT_ID=G-…`. In the property, keep Google signals and the ads
  links off, and choose the data retention (2 months is enough for audience
  figures). The app sends its own page views (path only); you may turn off
  the stream's enhanced measurement, which the app does not need.

**GDPR — your decision as the operator.** Turning a service on sends
personal data of your visitors to Google: reCAPTCHA collects device and
interaction data and the IP address on the two protected forms (usually
justified by the legitimate interest in preventing abuse); Google Analytics
receives page addresses, device data and the IP address of consenting
visitors and sets cookies (consent-based, ePrivacy). For Google Analytics
Google acts as your processor (the data processing terms you accept in the
property's settings); reCAPTCHA runs under Google's Privacy Policy and Terms
of Service, which let Google use the data to improve the service. Either way
data may leave the EU (the United States; EU–US Data Privacy Framework).
Decide whether that fits
your institution, record it in your register of processing activities, and
check that the privacy notice — which then describes both services in the
four languages — matches your setup. Turning a service on changes the Terms
of Use version (above), so every signed-in person accepts the terms again.
The CSP details: [OPERATIONS.md](OPERATIONS.md#optional-google-services).
The end-to-end journeys (`scripts/e2e-*.mjs`) register accounts without a
browser, so run them against a stack without reCAPTCHA.

## Testing

```bash
# Unit and integration tests, typechecks, lint, production builds, migration
# coverage (db:check), recommender tests and Compose validation. The backend
# tests run on PostgreSQL: TEST_DATABASE_URL when set, otherwise a disposable
# container (yeh-test-postgres, 127.0.0.1:55433, tmpfs) that the test harness
# starts and reuses.
./scripts/check.sh

# End-to-end journeys against a RUNNING stack (default http://localhost:8080):
# capabilities -> registration options -> register -> login -> upload (needs
# VIDEO_UPLOADS_ENABLED=true on the server; otherwise the 403 is checked and
# the media steps are skipped) -> stream (Range/206) -> comment -> like ->
# subscribe -> search -> cookie refresh/logout, then a
# researcher publishing and ranking a custom Python algorithm, then (with the
# executor overlay) a Python project with its own environment
node scripts/e2e-smoke.mjs                 # or: BASE_URL=... node scripts/e2e-smoke.mjs
node scripts/e2e-research-algorithm.mjs http://localhost:8080
node scripts/e2e-python-project.mjs http://localhost:8080
```

CI runs the same checks plus: the executor's real-Docker suite under gVisor;
an `e2e` job that builds the production topology — base stack, executor
overlay (gVisor) and TLS overlay (Caddy with its internal CA) — and runs the
three journeys over HTTPS; the backup/restore test below; and the supply-chain
jobs — pin policy, `npm audit`, `pip-audit`, gitleaks, and a Trivy scan plus
SBOM of every image ([CONTRIBUTING.md](CONTRIBUTING.md#continuous-integration),
[SECURITY.md](SECURITY.md)).

The backup tools have their own end-to-end test on a throwaway Compose project
(data through the API, backup, verification, an account deleted after the
backup, a disaster restore onto empty volumes that deletes it again from the
journal, encrypted backups when `age` is installed, damaged backups, the
retention; it removes everything it created):

```bash
scripts/test-backup-restore.sh
```

## API overview

Base path `/api/v1` — full contract with shapes and conventions in
[API-CONTRACT.md](API-CONTRACT.md).

| Area | Endpoints |
|---|---|
| Capabilities | `GET /capabilities` (public: `videoUploads`, `accountEmails`, `emailVerificationRequired`, privacy notice operator and retentions, Terms of Use version, law and courts) |
| Account | `PATCH /account` (contact consent) · `POST /account/terms` (accept the Terms of Use) · `GET /account/export` · `GET /account/deletion-preview` · `DELETE /account` |
| Auth | `GET /auth/registration-options` · `POST /auth/register` · `POST /auth/login` · `POST /auth/refresh` · `POST /auth/logout` · `PATCH /auth/password` · `GET /auth/me` · `POST /auth/password/forgot` · `POST /auth/password/reset` · `POST /auth/email/verify` · `POST /auth/account-links/check` · `POST /auth/email/verification` |
| Channels | `GET /channels/:handle` · `GET /channels/:handle/videos` · `PATCH /channels/me` |
| Videos | `GET /videos` (feed: `recommended` / `latest` / `popular`) · `GET /videos/search` · `GET /videos/liked` · `GET /videos/mine` · `GET /videos/:id` · `GET /videos/:id/related` · `POST /videos` (upload, when enabled) · `PATCH /videos/:id` · `DELETE /videos/:id` · `POST /videos/:id/view` · `PUT /videos/:id/reaction` |
| Media | `GET /media/videos/:id/stream` (Range/206) · `GET /media/videos/:id/thumb` |
| Comments | `GET /videos/:id/comments` · `GET /comments/:id/replies` · `POST /videos/:id/comments` · `PATCH /comments/:id` · `DELETE /comments/:id` · `PUT /comments/:id/like` |
| Subscriptions & library | `PUT /subscriptions/:handle` · `GET /subscriptions` · `GET /subscriptions/feed` · `GET /history` · `DELETE /history` |
| Research | `GET /research/capabilities` · experiments (`mine`, `database` GET/PUT, `tables/:table`, `export`, PATCH, DELETE, `videos/enrich`) · participants (`code/:code`, `assignment`, `progress`, `rank`, `interactions`, `questionnaire-responses`) · invitations (`send`, list, `accept`) · synthetic runs and activity · published algorithms · shared datasets (researchers only: summary, tables, export) |
| Administration | administrators only (everyone else: `404`): `GET /admin/users` · `POST /admin/users/:id/suspend` · `…/unsuspend` · `…/verify-email` · `…/password-reset` · `DELETE /admin/users/:id` · `GET /admin/videos` · `DELETE /admin/videos/:id` · `GET /admin/studies` · `POST /admin/studies/:id/archive` |
| Health | `GET /healthz` · `GET /readyz` |

Conventions: JSON error envelope `{ error: { code, message } }`; cursor
pagination (`limit`, opaque `cursor` → `{ items, nextCursor }`); visibility
(`public` / `unlisted` / `private` — private is owner-only and 404s for
everyone else); rate limits per user (or per IP when anonymous) with `429` +
`Retry-After`.
