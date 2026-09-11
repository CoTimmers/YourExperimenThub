# API Contract — `/api/v1`

All responses are JSON (except media streams). Errors follow
`{ "error": { "code": string, "message": string } }` with proper HTTP status.
Authenticated endpoints require `Authorization: Bearer <accessToken>`.

Research experiment definitions, ownership, synchronized datasets, participant
assignments/interactions, invitations, synthetic-run audit rows, and exports are
backend-backed. The researcher UI may cache a working draft locally, but
published participant studies load and mutate only server-owned state.

## Pagination convention
List endpoints accept `limit` (default 20, max 50) and `cursor` (opaque string,
echoed verbatim from a previous response's `nextCursor`; base64url — clients
must not construct or parse it). They return `{ items: [...], nextCursor: string | null }`.
Keysets per sort (server-internal, documented for implementers):
- recency lists (`latest`, subs feed, channel videos, history, liked, `new` comments): `(timestamp, id)`
- `popular` / `views`: `(viewCount, id)` — counts are snapshot-at-encode; drift across pages is accepted
- `top` comments: `(likeCount, id)`
- search (`relevance|date|views`): **offset pagination**, `offset` ≤ 1000, capped result window; cursor field carries the offset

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
| POST | /auth/register | – | `{ email, password, handle, displayName }` | `201 { user, accessToken, refreshToken }` |
| POST | /auth/login | – | `{ email, password }` | `{ user, accessToken, refreshToken }` |
| POST | /auth/refresh | – | `{ refreshToken }` | `{ accessToken, refreshToken }` (rotated) |
| POST | /auth/logout | – | `{ refreshToken }` | `204` — the refresh token itself is the credential; no Bearer needed |
| PATCH | /auth/password | ✓ | `{ currentPassword, newPassword }` | `204` — revokes **all** refresh tokens |
| GET | /auth/me | ✓ | – | `{ user }` |

`user` (own): `{ id, email, handle, displayName, description, avatarColor, createdAt }`.
Public shapes never include `email`.
Duplicate register → `409 CONFLICT` with the deliberately vague
`"Email or handle already taken"`; residual email-oracle risk is accepted and
mitigated by the tight `/auth/*` rate limit.
Refresh-token reuse (a rotated/revoked token presented again) is treated as
theft: all of that user's refresh tokens are revoked.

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
| GET | /videos/:id/related | opt | public related videos ranked by the Python recommender when configured; fallback is tag overlap + same channel, max 20 |
| POST | /videos | ✓ | multipart: `file` + text fields `title, description?, tags?, visibility?` (tags = one comma-separated string, ≤ 10 tags, each ≤ 30 chars). Returns `201 { video }` (full shape — metadata probe runs inline; on ffmpeg failure `durationSec: 0`, `thumbnailUrl: null`). Rate limit 10/hour/user; per-user storage quota enforced → `413 QUOTA_EXCEEDED` |
| PATCH | /videos/:id | ✓ owner | body: any of `title, description, tags, visibility`; returns updated `{ video }` |
| DELETE | /videos/:id | ✓ owner | `204`; deletes media through the storage adapter |
| POST | /videos/:id/view | opt | `204`. Counts a view deduped per viewer per 6 h (viewer key = userId, else server-derived hash of IP+UA — best-effort for anon). When authenticated, **always** upserts the watch-history row (`watchedAt = now`) — this is the single history write path. Per-IP rate limited |
| PUT | /videos/:id/reaction | ✓ | body `{ type: "like" \| "dislike" \| "none" }` → `{ myReaction, likeCount, dislikeCount }` |

`video` (card): `{ id, title, thumbnailUrl, durationSec, viewCount, publishedAt,
channel: { id, handle, displayName, avatarColor } }`
`video` (full): card + `{ description, tags: string[], likeCount, dislikeCount,
commentCount, visibility, streamUrl, myReaction: "like"|"dislike"|"none",
channel: +{ subscriberCount, isSubscribed } }`
`video` (studio): card + `{ visibility, likeCount, dislikeCount, commentCount }` (channel omitted)

`streamUrl` / `thumbnailUrl` are server-minted paths. For **private** videos
they include `?t=<mediaToken>` (JWT scoped to `{ videoId, purpose: "media" }`,
TTL 6 h, stateless). On a 401/403 from a media URL the player refetches
`GET /videos/:id` to re-mint. Unlisted and public media need no token.

## Media (streamed, not JSON)
| Method | Path | Notes |
|---|---|---|
| GET | /media/videos/:id/stream | `Range` support, `206` + `Accept-Ranges`; visibility per convention; private requires `?t=` (or owner Bearer) |
| GET | /media/videos/:id/thumb | thumbnail image, same access rules; `404` if none (client renders placeholder) |

nginx must not log the `t=` query parameter on `/media` routes.

## Comments
| Method | Path | Auth | Returns / notes |
|---|---|---|---|
| GET | /videos/:id/comments | opt | top-level comments, `?sort=top\|new`, paginated; video visibility enforced |
| GET | /comments/:id/replies | opt | replies oldest-first, paginated |
| POST | /videos/:id/comments | ✓ | `{ text (1–2000), parentId? }` → `201 { comment }`. `parentId` must be a top-level comment on the same video (one nesting level) |
| PATCH | /comments/:id | ✓ author | `{ text }` → updated `{ comment }` (sets `edited: true`) |
| DELETE | /comments/:id | ✓ author or video owner | `204`; deleting a top-level comment removes its replies |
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
| GET | /api/v1/readyz | readiness — requires DB connectivity, writable media, ffmpeg, and the configured recommender's `/readyz`; `503` when any required dependency is unavailable |

## Research studies
| Method | Path | Auth | Returns / notes |
|---|---|---|---|
| PUT | /research/experiments/:id/database | ✓ owner | Creates or replaces the study definition and normalized research tables |
| GET | /research/experiments/code/:code | opt | Published participant study. Open-code studies are public; email studies require an accepted invitation; synthetic studies are owner-only |
| POST | /research/python-filters/validate | ✓ | Validates and previews a bounded Python method. `stage` is `pre`, `algorithm`, or `post`, expecting `pre_filter`, `score_candidate`, or `post_filter` respectively |
| POST | /research/experiments/code/:code/rank | ✓ participant/owner | Ranks an allow-listed candidate-ID set through the study's Python pre-filter → assigned algorithm → Python post-filter pipeline; researcher source is loaded server-side only |
| POST | /research/experiments/:id/invitations/send | ✓ owner | `{ appBaseUrl }` creates unique recipient links and sends them through Resend when configured |
| POST | /research/invitations/:token/accept | ✓ | Verifies the token against the signed-in account email and returns `{ experimentId, participantId, code, studyName }` |
| POST | /research/experiments/:id/synthetic-runs | ✓ owner | `{ openRouterApiKey? }` queues the configured persona runs; the transient key is not persisted |
| GET | /research/experiments/:id/synthetic-activity | ✓ owner | Latest synthetic LLM steps, including in-flight status, elapsed time, retry note, prompt preview, and completed answer |
| POST | /research/experiments/:id/interactions | ✓ | Records a participant interaction after enforcing the study recruitment mode |
| POST | /research/experiments/:id/questionnaire-responses | ✓ | Stores one normalized answer per participant and question |

Email identities are study-specific opaque participant IDs. Raw invite emails
and tokens are never included in participant or public-dataset responses.
Synthetic runs persist progress and failures on the study and write LLM
decisions to the same normalized users, interactions, and questionnaire tables
as human runs. Training studies make one feedback request per selected video and
require only the researcher-selected signals. Recommender studies first present
an algorithm-ranked slate to the LLM, record its selected video (or
`no_interesting_video`) and justification, and then request the configured
per-video feedback for the selected item. Version-2 prompt templates are
validated on experiment save: required and allowed `{{runtime_variables}}` are
stage-specific, substitution is single-pass, and JSON output contracts remain
application-owned. Later prompts receive bounded observable behavior history;
LLM rationales remain audit metadata and are not fed back into the simulation.
The choice prompt contains an explicit allow-list. An out-of-slate choice is
stored as invalid and receives one audited corrective retry; a second invalid
choice fails the run.
Transient OpenRouter availability responses (`408`, `429`, `502`, `503`, and
`504`) are retried up to eight total attempts. `Retry-After` is honored up to 60
seconds; otherwise bounded exponential delays provide a multi-minute recovery
window. Provider fallbacks are enabled and ordered by throughput for the
configured model; an identified overloaded provider is excluded on the next
attempt when another endpoint is available.
An OpenRouter request that produces no response within 30 seconds is retried
once before the synthetic run is marked failed.
Every model invocation immediately creates an owner-only `syntheticLlmCalls`
database row with `running` status, allowing the dashboard to show the active
persona, prompt, elapsed time, and provider retry notes. The same row is updated
with the exact rendered system/user prompts, raw answer, validated
answer, model and call context, latency, status, and any provider or validation
error. Responses requiring only comment or trailing-comma removal are stored
with `repaired` status and still pass the same strict semantic schema. Starting
a replacement run clears the prior synthetic call audit rows.
Participant and public-dataset responses always return an empty audit table.

## Python recommender service

The recommender is an optional internal HTTP service configured with
`RECOMMENDER_URL`. It is not called by browsers. The API sends only bounded
candidate sets that are already eligible for the endpoint, then filters and
hydrates returned IDs itself.

Required service endpoints:
- `GET /healthz` → `{ ok: true }`
- `GET /readyz` → sandbox-aware readiness and bounded-concurrency status
- `POST /recommendations/home`
- `POST /recommendations/related`
- `POST /filters/validate` for bounded `pre`, `algorithm`, and `post` Python methods
- `POST /recommendations/experiment` for the complete research ranking pipeline

Response shape:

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
- Rate limits (normally enforced **per API replica**; `/auth/*` and mapped
  expensive research validation, publishing, ranking, synthetic-start,
  invitation-send, and enrichment routes are additionally bounded globally at
  nginx via `limit_req` with `limit_req_status 429`):
  `/auth/*` 10/min/IP · mutations 60/min/user · `POST /videos` 10/hour/user ·
  `POST /videos/:id/view` 30/min/IP · reads 300/min/IP. `429` + `retry-after`.
- Client IP = first untrusted hop of `X-Forwarded-For`; nginx **overwrites**
  (never appends) the header; Fastify runs with `trustProxy: 1`.
- Status codes: validation `400 VALIDATION` · auth `401 UNAUTHORIZED` ·
  ownership `403 FORBIDDEN` · missing-or-private `404 NOT_FOUND` ·
  duplicates `409 CONFLICT` · size/quota `413` · rate `429 RATE_LIMITED`.
