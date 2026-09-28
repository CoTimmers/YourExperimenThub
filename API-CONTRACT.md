# API Contract — `/api/v1`

All responses are JSON (except media streams). Errors follow
`{ "error": { "code": string, "message": string } }` with proper HTTP status.
Authenticated endpoints require `Authorization: Bearer <accessToken>`. Browser
sessions are renewed through an HttpOnly refresh cookie (see [Auth](#auth)).

Research experiment definitions, ownership, synchronized datasets, participant
assignments/interactions, invitations, synthetic-run audit rows, ranking events,
and exports are backend-backed. The researcher UI may cache a working draft
locally, but the server copy is authoritative and published participant studies
load and mutate only server-owned state.

## Pagination convention
List endpoints accept `limit` (default 20, max 50) and `cursor` (opaque string,
echoed verbatim from a previous response's `nextCursor`; base64url — clients
must not construct or parse it). They return `{ items: [...], nextCursor: string | null }`.
A malformed `cursor` or a non-numeric `limit` is `400 VALIDATION`.
Keysets per sort (server-internal, documented for implementers):
- recency lists (`latest`, subs feed, channel videos, history, liked, `new` comments): `(timestamp, id)`
- `popular` / `views`: `(viewCount, id)` — counts are snapshot-at-encode; drift across pages is accepted
- `top` comments: `(likeCount, id)`
- search (`relevance|date|views`): **offset pagination**, `offset` ≤ 1000, capped result window; cursor field carries the offset
- research lists (`/research/experiments/mine`, `/research/shared-datasets`): `(updatedAt, id)`, default and max 50

## Visibility convention
Every endpoint that takes a `videoId` (comments, replies, view, reaction,
media) or returns videos indirectly (search, related, feeds, liked, history)
applies the same check as `GET /videos/:id`:
- `public`: visible everywhere.
- `unlisted`: full access by direct link (watch, stream, thumb, comment,
  react); excluded from feeds, search, channel listings, and related.
- `private`: owner only; everyone else gets **404** (never 403 — existence is
  not revealed). Non-visible videos are silently filtered out of list results.

## Auth
| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | /auth/registration-options | – | – | `{ researcherSignup: "open" \| "code" \| "closed" }` |
| POST | /auth/register | – | `{ email, password, handle, displayName, accountType: "researcher" \| "participant", researcherSignupCode? }` | `201 { user, accessToken }` + session cookie |
| POST | /auth/login | – | `{ email, password }` | `{ user, accessToken }` + session cookie |
| POST | /auth/refresh | cookie + `X-YEH-Session: 1` | – | `{ user, accessToken }` + rotated session cookie |
| POST | /auth/logout | cookie + `X-YEH-Session: 1` | – | `204`, deletes the presented refresh token and clears the cookie (idempotent; no Bearer needed) |
| PATCH | /auth/password | ✓ | `{ currentPassword, newPassword }` | `{ user, accessToken }` + new session cookie; every other session is ended |
| GET | /auth/me | ✓ | – | `{ user }` |

Session cookie: `yeh_refresh=<opaque>; HttpOnly; SameSite=Strict;
Path=/api/v1/auth; Max-Age=REFRESH_TOKEN_TTL_DAYS·86400`, plus `Secure` when
`COOKIE_SECURE` is true (default in production). The refresh token never
appears in a JSON body; browsers keep the 15-minute access token in memory.
`/auth/refresh` and `/auth/logout` require the header `X-YEH-Session: 1`
(`403 FORBIDDEN` otherwise) as a CSRF guard. A missing, expired, logged-out or
unknown cookie on `/auth/refresh` is `401 UNAUTHORIZED` and clears the cookie.

Refresh tokens rotate on every refresh. Presenting an already **rotated** token
is treated as theft and revokes all of that user's refresh tokens. Logout and
password changes delete tokens instead, so presenting one afterwards is only a
`401`. A password change also bumps `authVersion`, which invalidates every
outstanding access token and private-media token.

Researcher self-registration (`accountType: "researcher"`) follows
`researcherSignup`: `open` accepts it, `code` requires `researcherSignupCode`
to equal the server's `RESEARCHER_SIGNUP_CODE` (`403 FORBIDDEN` "A valid
researcher access code is required"), and `closed` refuses it (`403 FORBIDDEN`
"Researcher registration is disabled on this server"). Production defaults to
`closed` unless a code is configured or `ALLOW_OPEN_RESEARCHER_SIGNUP=true`.
Participant registration is always open.

`user` (own): `{ id, email, handle, displayName, description, avatarColor, accountType, createdAt }`.
Public shapes never include `email`.
Duplicate register → `409 CONFLICT` with the deliberately vague
`"Email or handle already taken"`; residual email-oracle risk is accepted and
mitigated by the tight `/auth/*` rate limit. Unknown-email and wrong-password
logins take the same bcrypt time.

## Channels
| Method | Path | Auth | Returns |
|---|---|---|---|
| GET | /channels/:handle | opt | `{ channel }` = public user + `{ description, subscriberCount, videoCount, isSubscribed, createdAt }` |
| GET | /channels/:handle/videos | opt | public videos of channel, `latest` cursor |
| PATCH | /channels/me | ✓ | updated `{ channel }`; body `{ displayName?, description? }` |

## Videos
| Method | Path | Auth | Returns / notes |
|---|---|---|---|
| GET | /videos | opt | home feed: public videos, `?sort=recommended\|latest\|popular`, paginated. `recommended` uses the Python recommender when configured and falls back to the built-in heuristic |
| GET | /videos/search | opt | `?q=` (1–100 chars) `&sort=relevance\|date\|views`, offset-paginated. Relevance = title match > tag match > description/channel match, ties by recency |
| GET | /videos/liked | ✓ | videos I liked (visible ones only), recency cursor |
| GET | /videos/mine | ✓ | studio shape, all visibilities, `latest` cursor |
| GET | /videos/:id | opt | `{ video }` full shape; visibility enforced |
| GET | /videos/:id/related | opt | public related videos ranked by the Python recommender when configured; fallback is exact tag overlap + same channel, max 20 |
| POST | /videos | ✓ | multipart: `file` + text fields `title, description?, tags?, visibility?` (tags = one comma-separated string, ≤ 10 tags, each ≤ 30 chars). Accepts real MP4 (`ftyp` brands on an allowlist — HEIC/3GP/QuickTime are rejected) and WebM (EBML DocType `webm` — other Matroska is rejected). Returns `201 { video }` (full shape — metadata probe runs inline; on ffmpeg failure `durationSec: 0`, `thumbnailUrl: null`). Over `MAX_UPLOAD_MB` → `413 PAYLOAD_TOO_LARGE`; per-user storage quota → `413 QUOTA_EXCEEDED` |
| PATCH | /videos/:id | ✓ owner | body: any of `title, description, tags, visibility`; returns updated `{ video }` |
| DELETE | /videos/:id | ✓ owner | `204`; deletes media through the storage adapter |
| POST | /videos/:id/view | opt | `204`. Counts a view deduped per viewer per 6 h (viewer key = userId, else server-derived hash of IP+UA — best-effort for anon). When authenticated, **always** upserts the watch-history row (`watchedAt = now`) — this is the single history write path |
| PUT | /videos/:id/reaction | ✓ | body `{ type: "like" \| "dislike" \| "none" }` → `{ myReaction, likeCount, dislikeCount }` |

`video` (card): `{ id, title, thumbnailUrl, durationSec, viewCount, publishedAt,
channel: { id, handle, displayName, avatarColor } }`
`video` (full): card + `{ description, tags: string[], likeCount, dislikeCount,
commentCount, visibility, streamUrl, myReaction: "like"|"dislike"|"none",
channel: +{ subscriberCount, isSubscribed } }`
`video` (studio): card + `{ visibility, likeCount, dislikeCount, commentCount }` (channel omitted)

`streamUrl` / `thumbnailUrl` are server-minted paths. For **private** videos
they include `?t=<mediaToken>` (JWT `{ sub, vid, ver, scope: "media" }`, TTL
6 h, where `ver` is the owner's `authVersion`, so a password change revokes
it). On a 401/403 from a media URL the player refetches `GET /videos/:id` to
re-mint. Unlisted and public media need no token.

## Media (streamed, not JSON)
| Method | Path | Notes |
|---|---|---|
| GET | /media/videos/:id/stream | `Range` support, `206` + `Accept-Ranges`, `416` with `Content-Range: bytes */size` for unsatisfiable ranges; visibility per convention; private requires `?t=` (or owner Bearer) |
| GET | /media/videos/:id/thumb | thumbnail image, same access rules; `404` if none (client renders placeholder) |

nginx must not log the `t=` query parameter on `/media` routes.

## Comments
| Method | Path | Auth | Returns / notes |
|---|---|---|---|
| GET | /videos/:id/comments | opt | top-level comments, `?sort=top\|new`, paginated; video visibility enforced |
| GET | /comments/:id/replies | opt | replies oldest-first, paginated |
| POST | /videos/:id/comments | ✓ | `{ text (1–2000), parentId? }` → `201 { comment }`. `parentId` must be a top-level comment on the same video (one nesting level) |
| PATCH | /comments/:id | ✓ author | `{ text }` → updated `{ comment }` (sets `edited: true`) |
| DELETE | /comments/:id | ✓ author or video owner | `204`; deleting a top-level comment removes its replies and recounts the video's `commentCount` in the same transaction |
| PUT | /comments/:id/like | ✓ | `{ liked: boolean }` → `{ myLike: boolean, likeCount }` |

`comment`: `{ id, videoId, parentId, text, likeCount, replyCount, createdAt,
edited, author: { id, handle, displayName, avatarColor }, myLike: boolean }`

## Subscriptions & Library
| Method | Path | Auth | Returns / notes |
|---|---|---|---|
| PUT | /subscriptions/:handle | ✓ | `{ subscribed: boolean }` → `{ subscribed, subscriberCount }`; subscribing to yourself → `400` |
| GET | /subscriptions | ✓ | `{ items: [channel card] }` — channels I subscribe to, paginated |
| GET | /subscriptions/feed | ✓ | latest videos from subscribed channels, `latest` cursor |
| GET | /history | ✓ | watch history, most recent first (visible videos only), paginated; items are video cards + `watchedAt` |
| DELETE | /history | ✓ | `204` — clears all history |

## Health
| Method | Path | Notes |
|---|---|---|
| GET | /api/v1/healthz | liveness — always `{ ok: true }`, no dependencies |
| GET | /api/v1/readyz | readiness — requires DB connectivity, writable media (checked through the storage adapter), ffmpeg, and the configured recommender's `/readyz`; `503` when any required dependency is unavailable |

## Research studies

"researcher" = authenticated researcher account; "owner" = the researcher who
owns the experiment. A foreign or unknown experiment id is always `404` for
owner routes (existence is not revealed).

### Authoring and synchronization
| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| GET | /research/capabilities | researcher | `{ emailDelivery }` — whether the operator configured invitation email delivery (there are no platform OpenRouter/YouTube keys) |
| POST | /research/python-filters/validate | researcher | `{ stage: "pre" \| "algorithm" \| "post", source, samples[] }` → `{ valid, error?, results? }`; expects `pre_filter`, `score_candidate` or `post_filter` respectively |
| GET | /research/experiments/mine | researcher | `?limit&cursor` → `{ items: draft[], nextCursor }`; drafts include `researcherId` and `syncVersion` |
| PUT | /research/experiments/:id/database | owner | `{ experiment, database }` → `{ syncVersion }`. Creates or replaces the definition and normalized tables. `experiment.syncVersion` must equal the stored value (0 for a new experiment): mismatch `409 CONFLICT`, code used by another experiment `409 CODE_TAKEN`, structural change after data collection `409 EXPERIMENT_LOCKED`. Body ≤ 5 MiB; `videoIds` ≤ 1 000 000, `interactions` ≤ 2 000 000, `metadata` ≤ 1 500 000, `userIds` ≤ 500 000 characters; ≤ 50 personas, `runCount` ≤ 100 each and ≤ 500 in total. `syntheticRun*` fields are server-owned and ignored |
| GET | /research/experiments/:id/database | owner | `{ experiment, database }` |
| PATCH | /research/experiments/:id | owner | `{ status?, shareData?, shareAlgorithm? }` → `{ experiment }` (bumps `syncVersion`) |
| DELETE | /research/experiments/:id | owner | `204` |
| POST | /research/experiments/:id/videos/enrich | owner | `{ force? = false, limit? 1–25 (25), youtubeApiKey? }` → `{ summary: { scanned, enriched, partial, skipped, failed, remaining }, database }`. One bounded batch per request; `force: true` first re-marks every video for enrichment. When another claimant (the batch started by a save, the worker, another replica) holds the videos, the call waits for it (≤ 20 s) and `remaining` counts every video not enriched yet, including those in flight. Clients loop with `force: false` until `remaining === 0` or a batch makes no progress. Without the researcher's `youtubeApiKey` only public oEmbed fields are resolved |

Experiment `status` is `draft | published | archived`.

### Participants
| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| GET | /research/experiments/code/:code | opt | Published study `{ experiment, database }`. Open-code studies are public; email studies require an accepted invitation; synthetic studies are owner-only. Never includes `researcherId`, Python source, emails, personas, prompts, audit rows, or ranking events |
| POST | /research/experiments/:id/assignment | participant / owner | `{ participantId, profile?, contactAgain? }` → `{ participantId, algorithmId, assignmentSource }` (server-side round robin or manual assignment) |
| POST | /research/experiments/code/:code/rank | participant / owner | `{ participantId, algorithmId, candidateIds[], sourceVideoId?, limit }` → `{ items, fallback, warnings }`. Ranks an allow-listed candidate set through Python pre-filter → assigned algorithm → post-filter; researcher source is loaded server-side only. `warnings` are generic (never researcher error text) and each attempt is recorded as a ranking event |
| POST | /research/experiments/:id/interactions | participant / owner | `{ user, interaction }` → `{ saved, interactionId, createdAt, completedVideoCount, videoPhaseComplete }`; the server timestamps rows (a client `createdAt` is ignored) |
| POST | /research/experiments/:id/questionnaire-responses | participant / owner | `{ user, responses[] }` → `{ responses }`; one normalized answer per participant and question |

### Invitations
| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| POST | /research/experiments/:id/invitations/send | owner | `{ resendPending? = false }` (`appBaseUrl` is accepted and ignored) → `{ deliveryConfigured, invitations: [{ email, status, inviteUrl?, error? }] }`. Answers without calling the email provider; delivery runs in the background |
| GET | /research/experiments/:id/invitations | owner | `{ deliveryConfigured, invitations: [{ email, status, error, sentAt, acceptedAt, expiresAt }] }` — no tokens, no links |
| POST | /research/invitations/accept | participant | `{ token }` → `{ experimentId, participantId, code, studyName }`. Unknown, expired, or unpublished → `404`; signed in with another email → `403` |

`status` ∈ `queued | not_configured | sent | failed | accepted | expired`.
Accepted invitations are never modified. New emails get an invitation; an
unaccepted invitation is re-issued (token rotated) only when `resendPending` is
true, its last delivery `failed` or was `not_configured`, or it expired.
`inviteUrl` (`${PUBLIC_APP_URL}/participant/invite#<token>`) appears only in the
send response for (re)issued invitations — the token lives in the URL fragment
and never reaches servers or logs. Invitations expire `INVITATION_TTL_DAYS`
(default 30) after being issued. Removing an email from the experiment removes
its invitation. Email identities are study-specific opaque participant IDs;
raw emails and tokens never appear in participant or public-dataset responses.

### Synthetic participants
| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| POST | /research/experiments/:id/synthetic-runs | owner | `{ openRouterApiKey?, replaceExistingResults? }` → `202 { status: "queued", estimatedCalls }`. Every precondition is checked before the run is claimed (`400 VALIDATION` with a precise message). Existing synthetic results without `replaceExistingResults: true` → `409 SYNTHETIC_RESULTS_EXIST`; a live run → `409 CONFLICT` |
| GET | /research/experiments/:id/synthetic-activity | owner | `?limit=1–100 (40)` → `{ experimentId, name, status, completed, total, callCount, error, updatedAt, calls[] }` — latest LLM steps with in-flight status, elapsed time, retry notes, prompts, answers, and `resultStatus` |

The OpenRouter key belongs to the researcher: it is required, sent with the
request, kept only in memory for that run, and never stored or logged. The
platform has no key of its own; a request without one is `400 VALIDATION`
"Enter your OpenRouter API key (this server does not provide one)". A live run
is reported (`409 CONFLICT`) before existing results
(`409 SYNTHETIC_RESULTS_EXIST`).

Run `status` is `idle | queued | running | completed | failed`. A run holds a
lease with a heartbeat updated on every model attempt; a run whose heartbeat is
older than five minutes (crash, lost replica) is marked `failed` with an error
starting `Interrupted:` by a supervisor that runs at boot and every minute, and
a graceful shutdown ends active runs as `Interrupted: server shutdown`.

Synthetic runs write LLM decisions to the same normalized users, interactions,
and questionnaire tables as human runs. Training studies make one feedback
request per selected video and require only the researcher-selected signals.
Recommender studies first present an algorithm-ranked slate to the LLM, record
its selected video (or `no_interesting_video`) and justification, and then
request the configured per-video feedback for the selected item. Version-2
prompt templates are validated on experiment save: required and allowed
`{{runtime_variables}}` are stage-specific, substitution is single-pass, and
JSON output contracts remain application-owned. Later prompts receive bounded
observable behavior history; LLM rationales remain audit metadata and are not
fed back into the simulation. The choice prompt contains an explicit
allow-list. An out-of-slate choice is stored as invalid and receives one
audited corrective retry; a second invalid choice fails the run.

OpenRouter requests are attempted at most eight times in total. Transient
responses (`408`, `429`, `502`, `503`, `504`) and connection-level failures
(reset, refused, DNS, timeouts) are retried; `Retry-After` is honored up to 60
seconds, otherwise bounded exponential delays apply. Provider fallbacks are
enabled and ordered by throughput; an identified overloaded provider is
excluded on the next attempt when another endpoint is available, and the
provider-selection retry counts toward the eight attempts. A request that
produces no response within 30 seconds is retried once.

Every model invocation immediately creates an owner-only `syntheticLlmCalls`
row with `running` status and is updated with the exact rendered prompts, raw
and validated answers, model and call context, latency, status, and any
provider or validation error. Responses requiring only comment or
trailing-comma removal are stored as `repaired`. Each row also carries
`resultStatus`: `pending` while its persona run is in flight, `persisted` once
that persona's results are committed, `discarded` when that persona run failed
or was interrupted. Starting a replacement run clears the prior synthetic rows.

### Ranking events
Every Python ranking attempt (participant ranking and synthetic runs) records
an owner-only row exposed as `database.rankingEvents`: `{ id, experimentId,
participantId, algorithmId, outcome: "python" | "fallback", reason: "" |
"unavailable" | "unusable_result" | "capacity" | "stage_errors", warnings[],
candidateCount, returnedCount, latencyMs, source: "participant" | "synthetic",
createdAt }` where `warnings` is a JSON-encoded string array (`"[]"` when
none). `stage_errors` means a custom stage failed for some candidates
and its documented fail-open rule applied. Concurrent Python ranking is capped
per experiment and API replica (`RESEARCH_PYTHON_MAX_CONCURRENCY_PER_EXPERIMENT`,
default 2); a participant request that cannot get a slot within about one
second is served the dataset order with `reason: "capacity"`. Synthetic runs
wait instead of falling back. Participant and public-dataset responses never
include ranking events or LLM audit rows.

### Published algorithms and shared datasets
| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| GET | /research/published-algorithms | opt | `?limit=1–100 (50)` → `{ items, nextCursor: null }` catalog summaries |
| GET | /research/published-algorithms/:id | opt | `?version` → `{ algorithm }` including full `source`, author, version, and SHA-256 `checksum` |
| POST | /research/published-algorithms | researcher | `{ id?, name, description?, source }` → publishes a new immutable version (source validated by the recommender first) |
| DELETE | /research/published-algorithms/:id | owner | `204` — unpublishes; experiments keep their pinned snapshot |
| GET | /research/shared-datasets | – | `?limit&cursor` → `{ items, nextCursor }` |
| GET | /research/shared-datasets/:id/database | – | anonymized `{ experiment, database }` without `researcherId` |

Experiments store immutable server-resolved snapshots of the catalog versions
they use; client-supplied source for a catalog algorithm is ignored.

## Python recommender service

The recommender is an internal HTTP service configured with `RECOMMENDER_URL`.
It is not called by browsers and binds to `127.0.0.1` unless `HOST` says
otherwise (the container sets `HOST=0.0.0.0` on an internal-only network). The
API sends only bounded candidate sets that are already eligible for the
endpoint, then filters and hydrates returned IDs itself.

Required service endpoints:
- `GET /healthz` → `{ ok: true }`
- `GET /readyz` → sandbox-aware readiness, memory budget and bounded-concurrency status
- `POST /recommendations/home` and `POST /recommendations/related` — at most 2000 candidates
- `POST /filters/validate` for bounded `pre`, `algorithm`, and `post` Python methods
- `POST /recommendations/experiment` for the complete research ranking pipeline

Malformed or too deeply nested JSON and oversized candidate lists are `400`;
a request body that stalls is `408`; bodies are read before a concurrency slot
is taken. Response shape:

```json
{
  "items": [{ "videoId": "uuid", "score": 1.23, "reason": "shared tags" }],
  "nextCursor": null
}
```

Experiment-ranking items always include the finite score produced by the last
successful algorithm/post-filter stage and may include bounded warnings when a
custom component used its documented fail-safe. Custom pre-filter, algorithm,
and post-filter processes each default to a three-second ceiling and share an
eight-second aggregate execution budget per ranking request; both are
env-tunable (`SANDBOX_STAGE_WALL_SECONDS`, `SANDBOX_PIPELINE_WALL_SECONDS`).
Custom sources import only from an allowlisted module set — the curated numeric
stdlib plus numpy, the only third-party root allowed by default (scipy/pandas
are neither installed nor allowlisted); the full dotted import path is checked,
so dangerous numpy submodules are rejected even under an allowed root.
`/filters/validate` reports an allowlisted package that is not installed on the
deployment at validation time. Requests and responses are bounded; the Node
client stops reading Python responses after 2 MiB.

## Conventions
- IDs are UUID strings; treat as opaque.
- Rate limits: the key is the authenticated user (from a valid Bearer access
  token) and otherwise the client IP. In-app limits are per API replica;
  `/auth/*` and the expensive research routes are additionally bounded
  globally at nginx (`limit_req`, `429`).
  - reads (default): 300/min · `/media/*`: 1200/min in its own bucket
  - `/auth/register`, `/auth/login`, `/auth/password`: 10/min/IP · `/auth/refresh`: 30/min/IP
  - core mutations: 60/min/user · `POST /videos`: 10/hour/user · `POST /videos/:id/view`: 30/min/IP
  - research: validate 30/min · rank 120/min · interactions 120/min ·
    questionnaire 10/min · assignment 30/min · PUT database 30/min · PATCH 60/min ·
    DELETE 30/min · enrich 30/min · invitations send 5/hour · invitation accept
    10/min · synthetic start 3/hour
  - `429 RATE_LIMITED` + `retry-after`.
- Client IP: nginx overwrites (never appends) `X-Forwarded-For` with the client
  address (after `NGINX_TRUSTED_PROXIES` real-IP resolution when configured);
  Fastify trusts forwarded headers only from the proxy addresses listed in
  `TRUST_PROXY`.
- Status codes: validation `400 VALIDATION` · auth `401 UNAUTHORIZED` ·
  ownership/CSRF `403 FORBIDDEN` · missing-or-private `404 NOT_FOUND` ·
  conflicts `409 CONFLICT` (plus `CODE_TAKEN`, `EXPERIMENT_LOCKED`,
  `SYNTHETIC_RESULTS_EXIST`) · size/quota `413 PAYLOAD_TOO_LARGE` /
  `QUOTA_EXCEEDED` · rate `429 RATE_LIMITED`.
