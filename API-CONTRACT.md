# API Contract — `/api/v1`

All responses are JSON (except media streams). Errors follow
`{ "error": { "code": string, "message": string } }` with proper HTTP status.
Clients should branch on the HTTP status and `error.code`; `error.message`
is human-readable and its wording can change with validation-library updates.
Every `/api/v1` response is sent with `cache-control: no-store` (errors
included) unless its route documents another policy (the participant study
payload: `private, no-cache` with an ETag); `/media` sets its own.
Authenticated endpoints require `Authorization: Bearer <accessToken>`. Browser
sessions are renewed through an HttpOnly refresh cookie (see [Auth](#auth)).

Research experiment definitions, ownership, synchronized datasets, participant
assignments/interactions/progress, invitations, synthetic-run audit rows,
ranking events, and exports are backend-backed. The researcher UI may cache a working draft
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
- research tables (`…/tables/:table`): per-table keysets (listed there), `limit` 1–500 (default 100), and a `total` row count in the answer; their cursors are sealed (encrypted and authenticated with a key derived from the server secret) because the keys they carry include raw participant and interaction ids, which shared datasets only show pseudonymized — a cursor that was not issued for the same view is `400`

## Visibility convention
Every endpoint that takes a `videoId` (comments, replies, view, reaction,
media) or returns videos indirectly (search, related, feeds, liked, history)
applies the same check as `GET /videos/:id`:
- `public`: visible everywhere.
- `unlisted`: full access by direct link (watch, stream, thumb, comment,
  react); excluded from feeds, search, channel listings, and related.
- `private`: owner only; everyone else gets **404** (never 403 — existence is
  not revealed). Non-visible videos are silently filtered out of list results.

## Capabilities
| Method | Path | Auth | Returns |
|---|---|---|---|
| GET | /capabilities | – | `{ videoUploads: boolean, accountEmails: boolean, emailVerificationRequired: boolean, privacy: { operatorName, contactEmail, policyUrl, backupRetentionDays, logRetentionDays }, recaptchaSiteKey, gaMeasurementId, terms: { version, governingLaw, jurisdiction } }` — what this server offers, read by the web app before anyone signs in (operator configuration only). `accountEmails`: password reset and email confirmation links can be sent (email delivery configured — `RESEND_API_KEY` — or a development/test server, which prints them; [Auth](#password-reset-and-email-confirmation)); `false` hides "Forgot your password?". `emailVerificationRequired`: researchers must confirm their address before research actions (`EMAIL_VERIFICATION_REQUIRED`, default `true`). `videoUploads`: `POST /videos` accepts uploads (`VIDEO_UPLOADS_ENABLED=true`; **off by default**). Off, the upload route answers `403 UPLOADS_DISABLED` and the web app hides Upload (a direct visit explains it) but keeps "Your videos" (`/studio`); videos already stored stay playable, editable and deletable, and studies can still use them. `privacy`: who runs this installation and how to reach them about personal data (`PRIVACY_OPERATOR_NAME`, `PRIVACY_CONTACT_EMAIL`) and the operator's own full privacy policy (`PRIVACY_POLICY_URL`, an `http(s)` URL), each `""` when not configured, and `backupRetentionDays`: the longest time backups keep data, deleted data included (`PRIVACY_BACKUP_RETENTION_DAYS`, whole days 1–3650, default 30; OPERATIONS.md "Retention and GDPR"), and `logRetentionDays`: the longest time server logs are kept (`PRIVACY_LOG_RETENTION_DAYS`, whole days 1–3650, or `null` when the operator states none; OPERATIONS.md "Logs") — the web app's privacy notice (`/privacy`) shows them. In production the API warns at startup while the name or the address is unset and no policy URL is configured. `recaptchaSiteKey`: the public reCAPTCHA v3 site key when the operator enabled reCAPTCHA (`RECAPTCHA_SITE_KEY` + `RECAPTCHA_SECRET_KEY`; [below](#bot-protection-recaptcha)), else `""`; `gaMeasurementId`: the Google Analytics 4 measurement ID (`GA_MEASUREMENT_ID`, `G-…`) when enabled, else `""` — the web app measures the public and researcher pages after the visitor's consent only, never study pages or participants (README.md "Optional Google services"). `terms`: the [Terms of Use](#terms-of-use) — `version` in force (`TERMS_VERSION` plus `+recaptcha` / `+analytics` for each enabled optional service), and the governing law and the competent courts as the operator names them (`TERMS_GOVERNING_LAW`, `TERMS_JURISDICTION`, ≤ 200 characters each, `""` when not configured; the API warns at startup in production while they are unset); the web app's `/terms` page shows them |

Researcher-only integrations are `GET /research/capabilities` (below). The web
app reads both field by field (frontend `lib/platformCapabilities.ts` and
`lib/researchCapabilities.ts`; a backend test compares their fields with these
answers).

## Auth
| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| GET | /auth/registration-options | – | – | `{ researcherSignup: "open" \| "code" \| "closed" }` |
| POST | /auth/register | – | researcher `{ accountType: "researcher", email, password, handle, displayName, researcherSignupCode?, privacyNoticeAcknowledged: true, termsVersion, captchaToken? }`; participant `{ accountType: "participant", email, password, privacyNoticeAcknowledged: true, termsVersion, contactAgain?, language?, captchaToken? }` (`language` ∈ `en \| fr \| nl \| de`, default `en`: the study link's language, for the confirmation email; `captchaToken`: [reCAPTCHA](#bot-protection-recaptcha), ≤ 10 000 characters) — any other field is `400 VALIDATION` (see below) | `201 { user, accessToken }` + session cookie; an email confirmation link is sent ([below](#password-reset-and-email-confirmation)). `409 TERMS_CHANGED` when `termsVersion` is not the version in force ([Terms of Use](#terms-of-use)). With reCAPTCHA on: `400 CAPTCHA_FAILED`, `503 CAPTCHA_UNAVAILABLE` (checked first) |
| POST | /auth/login | – | `{ email, password }` | `{ user, accessToken }` + session cookie; `401` "Invalid credentials"; `403 ACCOUNT_SUSPENDED` for a [suspended](#administration) account (only with the right password) |
| POST | /auth/refresh | cookie + `X-YEH-Session: 1` | – | `{ user, accessToken }` + rotated session cookie |
| POST | /auth/logout | cookie + `X-YEH-Session: 1` | – | `204`, deletes the presented refresh token and clears the cookie (idempotent; no Bearer needed) |
| PATCH | /auth/password | ✓ | `{ currentPassword, newPassword, language? }` | `{ user, accessToken }` + new session cookie; every other session is ended, and the address gets a ["your password was changed"](#password-reset-and-email-confirmation) email (in `language`, default `en`). A wrong `currentPassword` is `401`; wrong passwords count toward the account's re-authentication lock ([Account](#account)): `429 RATE_LIMITED` while locked |
| GET | /auth/me | ✓ | – | `{ user }` |
| POST | /auth/password/forgot | – | `{ email, language?, captchaToken? }` | `202 { status: "accepted" }` whether or not an account has this address; `503 EMAIL_DELIVERY_UNAVAILABLE` on a server that cannot send email; with [reCAPTCHA](#bot-protection-recaptcha) on, `400 CAPTCHA_FAILED` (whatever the address). 10 per 15 min per IP |
| POST | /auth/password/reset | – | `{ token, password, language? }` (password: 8–128 characters, as at registration; `language`: the link's, for the "your password was changed" email) | `204`; `400 INVALID_TOKEN` |
| POST | /auth/email/verify | – | `{ token }` | `{ emailVerified: true }`; `400 INVALID_TOKEN` |
| POST | /auth/account-links/check | – | `{ token, purpose }` (`purpose` ∈ `password_reset \| email_verification`; any other field is `400 VALIDATION`) | `{ valid: true, expiresAt }` (ISO) when the link would work now, without using it; `400 INVALID_TOKEN` otherwise ([below](#password-reset-and-email-confirmation)). 30/min/IP |
| POST | /auth/email/verification | ✓ | `{ language? }` | `202 { status: "sent" }` — a new confirmation link for the signed-in account; `409 CONFLICT` already confirmed; `429 RATE_LIMITED` (+ `retry-after`) past 3 links an hour; `503 EMAIL_DELIVERY_UNAVAILABLE`. 5 per 15 min per account |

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

Participant identity: a participant registers with credentials only and gets
the handle `participant_` + 10 random characters of `a–z2–7` (e.g.
`participant_k3v9q2mzta`) and the display name `Participant`, so a study
identifier (Prolific, SONA, …) never becomes a public name. A participant
registration carrying `handle`, `displayName` or `researcherSignupCode` is
`400 VALIDATION` ("Unrecognized key(s) in object: …").
Researcher handles are 3–30 characters `[a-z0-9_]` (lower-cased) and may not
start with `participant_` (`400 VALIDATION`).

`user` (own): `{ id, email, handle, displayName, description, avatarColor, accountType, createdAt, contactAgain, contactAgainUpdatedAt, emailVerified, isAdmin, termsVersion, termsAcceptedAt }` (`isAdmin`: a platform [administrator](#administration); `termsVersion` / `termsAcceptedAt`: the [Terms of Use](#terms-of-use) the account accepted, `""` / `null` for none).
Public shapes never include `email`.

Registration consents: `privacyNoticeAcknowledged` is the form's required
"I have read the privacy notice" box — anything but `true` is `400
VALIDATION` ("Confirm that you have read the privacy notice"); its time is
stored with the account. `termsVersion` is the form's required "I accept the
Terms of Use" box: the version the form showed (missing or blank: `400
VALIDATION` "Accept the Terms of Use"; another version than the one in force:
`409 TERMS_CHANGED`, nothing created); the version and the time are stored
with the account. `contactAgain` (participants only, default `false`)
is "research teams may contact me again for future studies": stored with the
account together with the time it was chosen (`contactAgainUpdatedAt`; `null`
for researchers, whose `contactAgain` is always `false`) and changed with
`PATCH /account` ([Account](#account)). A study records the value the account
has when the participant joins it (the `users` row's `contactAgain`); the
browser keeps nothing of it. An account being deleted ([Account](#account))
cannot sign in (`401` "Invalid credentials"), refresh or use an access token;
neither can a suspended account ([Administration](#administration): `403
ACCOUNT_SUSPENDED` at sign-in once the password is right, `401` otherwise).
Duplicate register → `409 CONFLICT` with the deliberately vague
`"Email or handle already taken"`; residual email-oracle risk is accepted and
mitigated by the tight `/auth/*` rate limit. The address of an account being
deleted stays taken until its purge has finished (usually before `DELETE
/account` answers; see [Account](#account)), with exactly the same answer as
for any existing account — nothing reveals that a deletion is pending. Unknown-email and wrong-password
logins take the same bcrypt time.

### Bot protection (reCAPTCHA)
Off unless the operator sets `RECAPTCHA_SITE_KEY` and `RECAPTCHA_SECRET_KEY`
(both or neither: the API refuses to start otherwise). On, `GET
/capabilities` publishes the site key and the web app loads reCAPTCHA v3 on
the registration and "Forgot your password?" pages only, sending a token for
the action `register` or `forgot_password` as `captchaToken`. Before any
other work — the terms version, the researcher code, the address lookup — the
API asks Google's `siteverify` (secret + token; not the client's IP address;
5 s timeout). Google must answer `success`, the expected action, the
hostname of `PUBLIC_APP_URL` and a score ≥ `RECAPTCHA_MIN_SCORE` (default
0.5); otherwise — or without a token — `400 CAPTCHA_FAILED`. When Google
cannot be asked (network, timeout, an error answer, a secret Google refuses):
registration answers `503 CAPTCHA_UNAVAILABLE` (fails closed), "Forgot your
password?" goes on and answers its usual `202` (the per-address and
per-client caps still bound it). Neither the secret nor a token is ever
logged. Off, `captchaToken` is accepted and ignored, and Google is never
contacted.

### Password reset and email confirmation
One-time links sent by email: `${PUBLIC_APP_URL}/reset-password[?lang=xx]#<token>`
(valid 1 hour) and `${PUBLIC_APP_URL}/verify-email[?lang=xx]#<token>` (valid 48
hours). The token — 256 random bits, base64url (43 characters) — travels in
the URL fragment, which browsers never send to a server (no server or proxy
log, no `Referer`); the web app reads it and removes it from the address bar.
Only its SHA-256 is stored (`AccountToken`: purpose, expiry, `consumedAt`). A
link works once, until it expires, and only while it is the newest of its
purpose: asking for another one, using it and — for a reset — a password
change (`PATCH /auth/password`) end it; deleting the account deletes the
links. An unknown, used, replaced or expired link is `400 INVALID_TOKEN`
(one answer for all; so is the link of an account being deleted). Each
account receives at most 3 links of a purpose per hour, whoever asks (a
stranger cannot flood someone's inbox with any number of IP addresses); the rows of the last hour count, and the daily retention
job deletes expired rows.

- **Forgot password**: `POST /auth/password/forgot` answers `202 { status:
  "accepted" }` immediately, for any well-formed address; the account lookup,
  the link and the email happen after the answer, so neither the answer nor
  its timing says whether an account exists. Nothing is sent to an unknown
  address, an account being deleted, or an account past its hourly cap.
- **Checking a link**: `POST /auth/account-links/check` answers what using
  the link would answer now — `{ valid: true, expiresAt }` or the same `400
  INVALID_TOKEN`, nothing about the account — and never uses it. The reset
  page asks as it opens: an unusable link shows "This link has expired or was
  already used" and "Get a new link" (`/forgot-password`, keeping `?lang=`)
  instead of the form; when the check cannot be made (network, `429`), the
  form is shown and the reset decides. The confirmation page needs no check:
  it uses its link as it opens.
- **Reset**: `POST /auth/password/reset` sets the new password (registration's
  rules), bumps `authVersion` and deletes every refresh token (every session
  and private-media URL ends), clears the re-authentication lock
  ([Account](#account)), consumes the link, and marks the address confirmed
  if it was not (the link reached its inbox). The person then signs in.
- **"Your password was changed"**: after a reset or a password change
  (`PATCH /auth/password`), the address gets a short notice (in `language`,
  default `en`) with no link and no token: if it was not them, choose a new
  password with "Forgot your password?" and contact the operator
  (`PRIVACY_CONTACT_EMAIL`, named when configured). Sent in the background,
  through the email provider only (a development server prints a dev-only
  line; a server without email sends nothing).
- **Email confirmation**: registration sends a link (in `language`); `POST
  /auth/email/verify` needs no session (the link may be opened on another
  device) and sets `emailVerifiedAt` — `user.emailVerified` from then on.
  `POST /auth/email/verification` sends a new one to the signed-in account.
- **What needs a confirmed address**: for researchers (and anyone uploading),
  creating a study (`PUT …/database` of a new id, including a copy of a shared
  dataset), publishing one (`PATCH` to `published`), sending invitations,
  uploading a video, building or rebuilding a Python environment,
  publishing an algorithm to the catalog (`POST
  /research/published-algorithms`) and importing a YouTube playlist (`POST
  /research/youtube/playlist-items`) answer `403 EMAIL_NOT_VERIFIED` until
  then. Editing, archiving, exporting and
  deleting never need it. **Participants are never blocked**: joining and
  taking part in a study never need a confirmed address (recruitment links
  keep working); confirmation is offered to them (the link at registration,
  a new one in the account settings) and nothing else depends on it.
  `EMAIL_VERIFICATION_REQUIRED=false` (the operator's choice for a server
  without email delivery) lifts the requirement: every researcher then counts
  as confirmed.
- **Delivery**: through the email provider (`RESEND_API_KEY`; fixed subject
  per language, plain text and HTML, en/fr/nl/de: the page's `?lang=`, else
  English). Without a provider, a development or test server prints each link
  on the API's standard output, marked `[dev-only]`; a production server
  sends nothing and answers `503 EMAIL_DELIVERY_UNAVAILABLE` to `forgot` and
  `verification` (registration still works, without a link), and warns at
  startup. No link or token ever appears in the API's log. An operator can
  issue a link by hand — printed, not emailed — with `node
  dist/cli/account-links.js verify-email|reset-password <email> [--language
  xx]` in the API image (OPERATIONS.md "Email").

## Account
The signed-in account's own data (frontend `lib/accountContract.ts` mirrors
the constants, drift-tested).

| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| PATCH | /account | ✓ participant | `{ contactAgain: boolean }` (strict) → `{ user }` (own shape). A researcher is `400 VALIDATION` (no contact preference). Setting it `false` also sets `contactAgain: false` on every study row of the account (a withdrawal reaches every study already joined); `true` applies to studies joined from then on (a study keeps what was given when joining). `contactAgainUpdatedAt` is set either way |
| POST | /account/terms | ✓ | `{ version }` (strict) → `{ user }` (own shape): accepts the [Terms of Use](#terms-of-use) in force — `409 TERMS_CHANGED` for another version (reload and read the current one). Accepting the version already accepted keeps the first time. Allowed to an account that has not accepted the version in force (it is the way out). 60/min per account |
| GET | /account/export | ✓ | The personal-data export: a streamed JSON attachment (`content-disposition: attachment; filename="personal-data-<YYYY-MM-DD>.json"`, `cache-control: no-store`), read in keyset batches of at most 500 rows. See below. 5 per hour per account |
| GET | /account/deletion-preview | ✓ | `{ accountType, participation: { studies, interactions, questionnaireResponses }, platform: { comments, commentLikes, reactions, subscriptions, watchHistory, videos, videoBytes }, invitations, research }` — what `DELETE /account` removes; `research` (researchers, else `null`): `{ studies, publishedStudies, sharedDatasets, participants, interactions, questionnaireResponses, activeSyntheticRuns, environments, publishedAlgorithms }` |
| DELETE | /account | ✓ | `{ password, choice? }` (strict; `choice` ∈ `withdraw \| anonymize`, required for a participant account — `400 VALIDATION` without it — and refused for a researcher account) → `204` (deleted within about 10 seconds) or `202 { status: "pending" }` (the account is locked out and the rest is removed in the background: a large researcher account, or a purge that failed part-way; see below). The refresh cookie is cleared either way. Wrong password: `403 INVALID_PASSWORD`, nothing changes. 5/min per account, and nginx bounds it per IP like the credential endpoints. Re-authentication lock: wrong passwords of `DELETE /account` and `PATCH /auth/password` are counted per account; after 5 in a row each further one locks both for 1, 2, 4… minutes (at most an hour) — `429 RATE_LIMITED` with `retry-after`, the password not even checked; a correct password resets the count |

**Export** (`{ format: "yourexperimenthub-personal-data", version: 1,
exportedAt, account, consents, sessions, emailLinks, videos, comments, commentLikes,
videoReactions, subscriptions, watchHistory, viewDeduplication, research,
complete: true }`): `account` = the own
shape (with `emailVerifiedAt` instead of `emailVerified`; `isAdmin` included) plus `subscriberCount` and `storageUsedBytes` (a decimal string);
`consents` = `{ contactAgain, contactAgainUpdatedAt,
privacyNoticeAcknowledgedAt, termsVersion, termsAcceptedAt }` (the [Terms of
Use](#terms-of-use) accepted, `""` / `null` for none); `sessions` = `[{ createdAt, expiresAt,
replacedAt }]` (never a token or its hash; the password hash never appears
either); `emailLinks` = `[{ purpose, sentAt, expiresAt, usedOrReplacedAt }]`
(password reset and email confirmation links, without the token or its hash); `videos` = the account's uploads (metadata, not the files); comments,
comment likes, reactions (`{ videoId, type, createdAt }`), subscriptions
(`{ channelId, channelHandle, createdAt }`) and watch history (`{ videoId,
watchedAt }`) of the account; `viewDeduplication` = the view-counting keys
naming the account (`{ videoId, viewedAt }`, kept at most 24 hours). The
file is streamed after the `200`: `complete: true` is its last member, and a
file without it was cut short (a failure mid-stream) — download it again (the
web app refuses such a file and says so). `research` = `{ participations, invitations,
ownedStudies, environments, publishedAlgorithms, computeUsage,
invitationEmailUsage }`: a participation is `{ experimentId, studyName,
participantId, externalId, source, profile, algorithmId, assignmentSource,
joinedAt, consentedAt, consentTextHash, contactAgain, interactions,
questionnaireResponses, recommendationSlates }` (the participant's
interactions, answers, and the slates the study showed them — slate id, arm,
sizes; the researcher's ranking diagnostics stay out); `invitations` are those
addressed to the account's email (`{ experimentId, studyName, email, status,
sentAt, acceptedAt, expiresAt }`); a researcher's `ownedStudies` are listed
(`{ id, code, name, status, participantMode, participantCount, sharedDataset,
createdAt, updatedAt, dataExport }`) with `dataExport` =
`/api/v1/research/experiments/<id>/export?format=json`, the owner export that
holds the study's data (not duplicated here). No other person's email,
comment or answer is included.

**Deletion.** The request re-checks the password, then flags the account:
from that commit it cannot sign in, every refresh token and emailed link
(password reset, email confirmation) is deleted and every access token is
stale (`authVersion`). The data is then removed step by step,
each step in bounded batches or one bounded transaction per study or video,
each one deleting only what is still there. The request waits for the purge
about 10 seconds: past that it answers `202` and the purge goes on in the
background; a purge that stops half-way (crash, restart) finishes when it
runs again — a supervisor on every API replica resumes accounts flagged more
than 5 minutes ago, at boot and every 10 minutes. Requests of the account
that were already past authentication when it was flagged:
- a participant write (an event, questionnaire answers, the ranking event of
  a slate, a re-join's profile or recruitment id) re-checks its binding in its
  own transaction, under key-share locks of the study row and then the
  participant row, while withdrawing or anonymizing takes both rows FOR
  UPDATE in the same order before touching the participant's rows. So the
  write either committed first (and its row is deleted or re-keyed with the
  others) or it waits, finds the binding gone and writes nothing — `401
  UNAUTHORIZED` (a ranking computed meanwhile is not returned);
- anything that references the account itself (a join, a comment, a
  reaction, an upload) takes a key-share lock on the account row, which the
  purge locks before deleting it: such a request either committed before (and
  another pass removes it) or fails on the missing account.
The account row goes last, once nothing references it. A log line records
the deletion without personal data: a random deletion id, the account type,
the choice and the counts.
- **Study data of a participant** — `withdraw`: in every study the account
  joined, its participant row, runtime interactions, questionnaire answers and
  the ranking events of its slates are deleted, and the study's
  `participantCount` drops by one. `anonymize`: those rows stay, unlinked from
  the account — a fresh random participant id (`anon-` + 24 hex), fresh
  interaction ids (`anon-` + 32 hex; impression and watch-time ids are derived
  from the participant id, so they are replaced too) and ranking event ids,
  re-keyed slate ids (`recommendationSetId` of the events = `slateId` of the
  ranking events, still joining each other), questionnaire `submissionId` and
  `metadata.watchViewId` (`anon-` + 32 hex, from a random key that is not
  kept), no account, `externalId`, `profile` and `contactAgain` cleared, and
  `source: "anonymized"` (such a row is never claimable in manual mode, never
  replaced by an import, and counts as collected data for the structural
  lock). The arm, the answers, the times (join, consent, events, answers), the
  consent record (`consentedAt`, `consentTextHash`: the kept data was given
  with consent) and free text the participant wrote stay as they are, and
  `participantCount` is unchanged. Nothing left derives from the account, its
  email or the former ids — but this is unlinking, not anonymity: someone who
  saw the study's data before (an earlier export with the recruitment id) may
  still recognise the rows from their times, arm and answers. A researcher's
  own imports stay as imported (an imported row the participant had claimed is
  deleted or re-keyed with it; imported interactions under the imported id
  stay).
- **Copies in other researchers' studies** — neither choice reaches
  pseudonymized copies of a shared dataset that other researchers already made
  (their studies built on it: participant ids replaced by keyed pseudonyms,
  recruitment ids, profiles, free text and join times removed). Such a copy is
  not linked to the account and stays; the web app's deletion choices and the
  privacy notice say so.
- **Invitations** — every invitation addressed to the account's email or
  accepted by it is deleted, and the address leaves every study's invitee list
  (so a later send does not invite the person again); such a study's
  `syncVersion` moves on, so an open builder reloads instead of saving the
  address back.
- **Platform activity** — comment likes (each comment counts one less),
  reactions (the video's `likeCount`/`dislikeCount` follow), subscriptions (the
  channel's `subscriberCount` follows), comments (replies: the parent's
  `replyCount` and the video's `commentCount` follow; top-level comments with
  the replies under them, the video's `commentCount` recounted), the
  subscribers of the account's channel, watch history and view de-duplication
  keys.
- **Uploads** — each video row (its comments, reactions, views and history
  entries by cascade) with its storage accounting in one transaction, then its
  media file and thumbnail through the storage adapter (best effort, logged);
  the account's `storageUsedBytes` — and so the platform-wide media total —
  is released as each video goes.
- **A researcher's research** — each study the account owns with all its
  tables (a queued or running synthetic run is failed with `Interrupted: the
  study owner deleted their account` and a runner in this process aborted
  first; warm sandboxes are released), its Python environments (an executor
  image nobody else's environment uses is deleted — best effort, logged) and
  its published algorithms. What other researchers made from them stays
  theirs: copies of a shared dataset, and the algorithm snapshots their
  studies pinned (which keep the author's display name). Other researchers'
  studies that listed the account's platform videos keep their rows; those
  videos become unplayable and their rows lose the video's details (see
  [platform rows](#platform-rows)).

### Terms of Use
The platform's Terms of Use (the web app's `/terms`, en/fr/nl/de) have a
version, `TERMS_VERSION` (backend `modules/account/terms.ts`, frontend
`lib/terms.ts`, drift-tested), bumped when the text changes in substance.
The text has a clause for each optional Google service the operator enabled
(reCAPTCHA, Google Analytics), so the **version in force** is
`TERMS_VERSION` plus `+recaptcha` and/or `+analytics` (e.g.
`2026-10-02+recaptcha+analytics`; `GET /capabilities` → `terms.version`;
frontend `termsVersionFor`, drift-tested): enabling or disabling a service
is a new version. Registration records the version accepted
([Auth](#auth)); `POST /account/terms` accepts a new one.

An account whose accepted version is not the one in force may still read
(`GET`, `HEAD`, `OPTIONS`), accept the terms (`POST /account/terms`), sign
out and refresh its session (cookie routes), download its data (`GET
/account/export`), delete itself (`DELETE /account`), change its contact
consent (`PATCH /account` — withdrawing a consent never waits for the terms),
change its password (`PATCH /auth/password`) and ask for a new email
confirmation link (`POST /auth/email/verification`); **every other
state-changing request answers `403 TERMS_NOT_ACCEPTED`** before doing
anything — research writes included (the web app keeps a participant's
queued study events and sends them once the terms are accepted). On the
routes that also serve anonymous visitors (`POST /videos/:id/view`, the
administration), such an account counts as anonymous: the administration
answers it like an unknown route, its lists included. The web app asks for
the new version in a dialog that replaces the page (in a study, in the
study's language); the terms, the privacy notice, the account settings and
the account-link pages (`/forgot-password`, `/reset-password`,
`/verify-email`) stay usable, with the acceptance shown above them. A page older than the terms in force gets `409 TERMS_CHANGED`
on acceptance, and is asked to reload.

## Administration
Platform administrators: accounts with `isAdmin`, which only the operator
sets and clears (`node dist/cli/admin.js grant|revoke|list <email>` in the
API image, OPERATIONS.md "Administrators"); there is no API to change it. An
administrator keeps their account type. **Every `/admin/*` request of anyone
else** — anonymous, an invalid or stale token, any other account — answers
exactly like an unknown route (`404 NOT_FOUND` "Route not found"), checked
before the body is read; the role is re-read on every request, and an
administrator who has not accepted the [Terms of Use](#terms-of-use) in
force gets the same answer, reads included. Rate limits:
120 reads and 30 actions per minute per administrator. Every action writes
one audit log line (`event: "admin_action"`, `action`, `adminId`,
`targetType`, `targetId` — ids only, no address, name or title).

| Method | Path | Body → Returns / notes |
|---|---|---|
| GET | /admin/users | `?q&limit&cursor` → `{ items: adminUser[], nextCursor }`, newest first (keyset `(createdAt, id)`, [pagination](#pagination-convention)); `q` (≤ 100 characters) matches the email address or the handle (case-insensitive substring). Accounts being deleted are left out |
| POST | /admin/users/:id/suspend | → `{ user: adminUser }`. The account's sessions end (`authVersion` moves on, refresh tokens deleted): no sign-in (`403 ACCOUNT_SUSPENDED`), refresh or token use until unsuspended. Its videos, studies and publications stay as they are (remove or archive them separately). Idempotent. Your own account: `409 CONFLICT` |
| POST | /admin/users/:id/unsuspend | → `{ user }`; idempotent |
| POST | /admin/users/:id/verify-email | → `{ user }`: the address counts as confirmed (`emailVerifiedAt` = now unless already set) |
| POST | /admin/users/:id/password-reset | → `202 { status: "sent" }`: a [password reset link](#password-reset-and-email-confirmation) emailed in English (same rules: 1 hour, single use, at most 3 an hour — `429 RATE_LIMITED` + `retry-after` beyond); `503 EMAIL_DELIVERY_UNAVAILABLE` on a server without email (the operator's `account-links.js` prints one instead) |
| DELETE | /admin/users/:id | → `204`, or `202 { status: "pending" }`: the [self-service deletion](#account) of the account (flag, journal entry, purge), a participant's study data withdrawn (`choice: withdraw`). Your own account: `409 CONFLICT` |
| GET | /admin/videos | `?q&limit&cursor` → `{ items: [{ id, title, visibility, durationSec, fileSize, viewCount, createdAt, owner: { id, handle } }], nextCursor }`, every visibility, newest first; `q` matches the title or the owner's handle |
| DELETE | /admin/videos/:id | → `204`: the owner's `DELETE /videos/:id` (rows, media file and thumbnail, the owner's storage accounting; studies keep the row without the video's details, see [platform rows](#platform-rows)) |
| GET | /admin/studies | `?q&limit&cursor` → `{ items: [{ id, code, name, status, participantMode, participantCount, shareData, createdAt, updatedAt, owner: { id, handle } }], nextCursor }`, newest first; `q` matches the name, the study code or the owner's handle |
| POST | /admin/studies/:id/archive | → `{ study }`: `status: "archived"` and `shareData: false` (the participant payload answers `404`, the shared dataset disappears; `syncVersion` moves on). The data stays; the owner can still read, export, edit, delete or publish it again — moderating an abusive owner is suspending the account first, then archiving (OPERATIONS.md "Administrators"). Idempotent |

`adminUser = { id, email, handle, displayName, accountType, isAdmin,
emailVerified, suspendedAt (ISO or null), createdAt, studies, videos }`
(`studies`/`videos`: how many the account owns). Unknown ids, and accounts
being deleted, are `404 NOT_FOUND`. An administrator never suspends or
deletes their own account (`409`), and the suspension or deletion first
locks the active administrators' rows: when two administrators act on each
other at once, the second finds itself suspended and gets the `404` — the
platform always keeps an administrator.

## Channels
| Method | Path | Auth | Returns |
|---|---|---|---|
| GET | /channels/:handle | opt | `{ channel }` = public user + `{ description, subscriberCount, videoCount, isSubscribed, createdAt }` |
| GET | /channels/:handle/videos | opt | public videos of channel, `latest` cursor |
| PATCH | /channels/me | ✓ | updated `{ channel }`; body `{ displayName?, description? }` |

Participant accounts have **no channel**: `/channels/:handle` and
`/channels/:handle/videos` answer `404 NOT_FOUND` "Channel not found" for them
(anonymous or not), `PUT /subscriptions/:handle` to them is `404` (so nobody
is ever subscribed to one), and search never matches their handle or display
name. (Their comments and, if they could upload, their video
cards still carry the public author/channel shape.)

## Videos
| Method | Path | Auth | Returns / notes |
|---|---|---|---|
| GET | /videos | opt | home feed: public videos, `?sort=recommended\|latest\|popular`, paginated. `recommended` uses the Python recommender when configured and falls back to the built-in heuristic |
| GET | /videos/search | opt | `?q=` (≤ 100 characters after trimming, with at least one word of 3 or more letters or digits in a row: `"ab"`, `"a b"`, `"a-b"`, `"!!!"` give PostgreSQL's trigram index nothing to look up and are refused before any query with `400 SEARCH_TERMS_TOO_SHORT` "Search terms need at least one word of 3 or more letters or digits") `&sort=relevance\|date\|views`, offset-paginated. Case-insensitive substring match; relevance = title match > tag match > description/channel-name match (participant accounts are not channels), ties by recency. The statement runs under `SEARCH_TIMEOUT_MS` (default 2 000 ms): beyond it `503 SEARCH_TIMEOUT` "Search took too long; try a more specific query" |
| GET | /videos/liked | ✓ | videos I liked (visible ones only), recency cursor |
| GET | /videos/mine | ✓ | studio shape, all visibilities, `latest` cursor |
| GET | /videos/:id | opt | `{ video }` full shape; visibility enforced |
| GET | /videos/:id/related | opt | public related videos ranked by the Python recommender when configured; fallback is exact tag overlap + same channel, max 20 |
| POST | /videos | ✓ researcher | multipart: `file` + text fields `title, description?, tags?, visibility?` (tags = one comma-separated string, ≤ 10 tags, each ≤ 30 chars). Only on a server with uploads enabled (`VIDEO_UPLOADS_ENABLED=true`, [Capabilities](#capabilities)): otherwise `403 UPLOADS_DISABLED` "Video uploads are disabled on this server", for every caller, before authentication and before any byte of the body is read. Researcher accounts only: a participant account gets `403 FORBIDDEN` "Only researcher accounts can upload videos" before the body is read, unless the server sets `ALLOW_PARTICIPANT_UPLOADS=true`. The uploader's email address must be confirmed (`403 EMAIL_NOT_VERIFIED` before the body is read; [Auth](#password-reset-and-email-confirmation)). Accepts real MP4 (`ftyp` brands on an allowlist — HEIC/3GP/QuickTime are rejected) and WebM (EBML DocType `webm` — other Matroska is rejected). Returns `201 { video }` (full shape — metadata probe runs inline; on ffmpeg failure `durationSec: 0`, `thumbnailUrl: null`). Over `MAX_UPLOAD_MB` → `413 PAYLOAD_TOO_LARGE`; per-user storage quota (`USER_QUOTA_MB`) → `413 QUOTA_EXCEEDED`; platform-wide media cap (`MEDIA_TOTAL_MAX_GB`, all users together) reached, or less than `MEDIA_MIN_FREE_GB` free on the media volume after the upload → `507 STORAGE_FULL` "Media storage is full; uploads are temporarily disabled" (checked before the body is streamed when already evident, and again atomically once the size is known) |
| PATCH | /videos/:id | ✓ owner | body: any of `title, description, tags, visibility`; returns updated `{ video }` |
| DELETE | /videos/:id | ✓ owner | `204`; deletes media through the storage adapter |
| POST | /videos/:id/view | opt | `200 { counted: boolean }` — `counted` is true when this call counted a new view, false when the viewer's view was already counted in the current 6 h window (clients reconcile an optimistic increment with it). Counts a view deduped per viewer per 6 h (viewer key = userId, else server-derived hash of IP+UA — best-effort for anon). When authenticated, **always** upserts the watch-history row (`watchedAt = now`) — this is the single history write path. Counted views are buffered by the API replica and added to `viewCount` in batches every `VIEW_FLUSH_INTERVAL_MS` (default 5 s) and on graceful shutdown, so `viewCount` in any response may lag by that much (a crashed replica loses at most that interval's increments) |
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
| GET | /api/v1/readyz | readiness — requires DB connectivity, writable media (checked through the storage adapter), ffmpeg, the configured recommender's `/readyz`, and — only when `EXECUTOR_URL` is set — the sandbox executor's `/readyz`; reports `executorConfigured` and, when configured, `executor`; `503` when any required dependency is unavailable |

## Research studies

"researcher" = authenticated researcher account; "owner" = the researcher who
owns the experiment. A foreign or unknown experiment id is always `404` for
owner routes (existence is not revealed).

### Authoring and synchronization
| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| GET | /research/capabilities | researcher | `{ emailDelivery, pythonProjects, environments: { maxEnvironments, maxTotalBytes, maxEnvironmentBytes, dailyComputeSeconds }, platformVideos }` — `platformVideos`: there is a platform video the caller can build a study on (a public video, or one of the caller's own unlisted uploads; private videos never play in studies) — the builder offers "Videos on this platform" when it is true or uploads are enabled; `emailDelivery`: invitation email delivery configured; `pythonProjects`: the sandbox executor is configured and ready and — in production — its runtime proved kernel isolation (`insecureRuntime: false`) unless the operator set `ALLOW_INSECURE_EXECUTOR=true`; while it is false for that reason, project validation and environment builds answer `400 VALIDATION` and project arms fall back (reason `unavailable`) (there are no platform OpenRouter/YouTube keys) |
| POST | /research/python-filters/validate | researcher | `{ stage: "pre" \| "algorithm" \| "post", source, samples[] }` → `{ valid, error?, results? }`; expects `pre_filter`, `score_candidate` or `post_filter` respectively; the recommender unreachable or answering malformed results → `503 PYTHON_RECOMMENDER_UNAVAILABLE` |
| GET | /research/experiments/mine | researcher | `?limit&cursor` → `{ items: draftSummary[], nextCursor }`. A *draft summary* is the draft without the raw import fields `videoIds`, `interactions`, `metadata`, `userIds` (they can reach ~5 MB per experiment); it includes `researcherId` and `syncVersion`. The complete draft is `GET …/database` |
| PUT | /research/experiments/:id/database | owner | `{ experiment, database }` → `{ syncVersion, status, createdAt, updatedAt, warnings }` — see [Saving a study](#saving-a-study) for the exact body (strict: any unknown or server-owned field is `400 VALIDATION`). Creates or replaces the definition and the researcher-imported tables; the arm and questionnaire rows are derived by the server. Creating an experiment needs a confirmed email address (`403 EMAIL_NOT_VERIFIED`; saving an existing one does not). A save never changes the status of an existing experiment: `experiment.status` is required when the save creates it (`draft` or `published`; missing or `archived` → `400 VALIDATION`) and refused on a save of an existing one (`400 VALIDATION` "experiment.status: A save keeps the status of an existing experiment; change it with PATCH") — publishing, unpublishing and archiving are PATCH only, and `status` in the answer is the stored one. `experiment.syncVersion` must equal the stored value (0 for a new experiment): mismatch `409 CONFLICT`, code used by another experiment `409 CODE_TAKEN`, a structural change after data collection started or any save while a synthetic run is queued/running `409 EXPERIMENT_LOCKED` (see [Structural lock](#structural-lock)). Body ≤ 32 MiB (`413 PAYLOAD_TOO_LARGE` beyond; `503 SAVE_BUSY` + `retry-after` when too many large saves are parsed at once); authentication is checked before the body is read. Custom Python (filters, a function-mode arm) is validated by the recommender first: `400 VALIDATION` when invalid, `503 PYTHON_RECOMMENDER_UNAVAILABLE` when the recommender cannot be reached. `warnings[]` (`{ code, message }`, non-blocking): `GUESSABLE_PARTICIPANT_IDS` (see [Participant identity](#participant-identity)). Emails removed from `participantEmails` lose their invitation in the same save |
| GET | /research/experiments/:id/database | owner | Study summary `{ experiment, database: { experiment, videos, algorithms, feedbackQuestions }, counts: { videos, users, interactions, questionnaireResponses, syntheticLlmCalls, rankingEvents }, unavailableVideos: [{ videoId, participants, lastReportedAt }] }`: `experiment` is the complete draft (raw imports included), `videos` omit `metadataJson`. `unavailableVideos` lists the videos participants reported they could not play (`video_unavailable` events; each is [skipped](#completion) for that participant), most reported first, at most 200. Result tables are read with the tables endpoint or exported |
| GET | /research/experiments/:id/tables/:table | owner | `?limit=1–500 (100)&cursor=` → `{ items, nextCursor, total }` for `table` ∈ `videos \| users \| interactions \| questionnaireResponses \| syntheticLlmCalls \| rankingEvents \| algorithms \| feedbackQuestions` (unknown table `400 VALIDATION`). A page holds at most `limit` rows **and** about 8 MiB of rows (at least one): pages of large rows — LLM calls keep prompts and answers of up to 200 000 characters each — are shorter than `limit`; follow `nextCursor` until it is `null`. Cursors (≤ 8 000 characters) are sealed and bound to the read they came from: the experiment (and its incarnation: an id deleted and created again does not match), the scope (the owner's tables or the [shared dataset](#published-algorithms-and-shared-datasets)), the table and the `source` filter — any other cursor is `400 VALIDATION` "Invalid cursor". Rows are the [table row shapes](#table-rows); keyset order: videos `(position, videoId)`, users `participantId`, interactions `interactionId`, questionnaire responses `(participantId, questionId)`, LLM calls `(createdAt, callId)`, ranking events newest first `(createdAt, id)`, algorithms `algorithmId`, questions `(position, questionId)`. `total` is the table's row count. `?source=imported\|runtime\|synthetic` (interactions only; any other table or value `400 VALIDATION`) reads the interactions of that source, newest first `(createdAt, interactionId)` descending — the order of the `(experimentId, source, createdAt DESC, interactionId DESC)` index; its cursors resume only that filtered view (another view's cursor `400`) and `total` counts the filtered rows |
| GET | /research/experiments/:id/ranking-summary | owner | `{ total, firstAt, lastAt, groups: [{ algorithmId, source, outcome, reason, count, withWarnings, latencyMsTotal }], topWarnings: [{ message, count }] }` — every [ranking event](#ranking-events) of the experiment aggregated server-side (no row limit): one group per (arm, `source`, `outcome`, `reason`) with its event count, the events whose `warnings` list is not empty and the sum of `latencyMs` (average = `latencyMsTotal / count`), groups sorted by those four keys (code-point order); `firstAt`/`lastAt` the oldest/newest `createdAt` (ISO, `null` without events); `topWarnings` the five most frequent trimmed non-blank warning texts (occurrences over all events, most frequent first, ties by text). Rate limit as the tables endpoint |
| GET | /research/experiments/:id/export | owner | `?format=csv\|json&table=<table>` → streamed attachment (`content-disposition: attachment; filename="<CODE>-<table>-<YYYYMMDDTHHMMSSZ>.<ext>"`, the UTC time of the export; `cache-control: no-store`), read in keyset batches of at most 1 000 rows and about 8 MiB (at least one row) and written in chunks of about 1 MiB, so memory stays bounded whatever the rows hold. `format=json` + `table` → JSON array of rows; `format=json` without `table` → the whole study `{ meta, experiment: <complete draft>, tables: { videos, users, interactions, questionnaireResponses, syntheticLlmCalls, rankingEvents, algorithms, feedbackQuestions } }` (`filename="<CODE>-<YYYYMMDDTHHMMSSZ>.json"`) where `meta` = `{ format: "yourexperimenthub-study-export", exportFormatVersion: 1, scope: "owner" \| "shared", generatedAt, studyId, studyCode ("" for a shared dataset), dataEpoch, syncVersion, appVersion (the API package version), appCommit (the image's `APP_COMMIT` build argument, "" when unknown) — both `""` in a shared dataset's export, codebook (`${PUBLIC_APP_URL}/guide/codebook`) }` — every column, value and meaning is in [docs/CODEBOOK.md](docs/CODEBOOK.md), which a backend test keeps complete; `format=csv` requires `table` (`400` otherwise). `&source=imported\|runtime\|synthetic` (with `table=interactions` only, `400` otherwise) exports the interactions of that source in the filtered order of the tables endpoint (`filename="<CODE>-interactions-<source>-<YYYYMMDDTHHMMSSZ>.<ext>"`). CSV: UTF-8 BOM, header line, CRLF line ends, RFC 4180 quoting (cells with `,` `"` CR or LF are quoted, `"` doubled), cells starting with `=` `+` `-` `@` TAB or CR are prefixed with `'` (spreadsheet formula injection) |
| PATCH | /research/experiments/:id | owner | `{ status?, shareData?, shareAlgorithm? }` (any other field → `400`) → `{ experiment: draftSummary }` (bumps `syncVersion`; raw import fields left out like `mine`). Publishing a study that is not published needs a confirmed email address (`403 EMAIL_NOT_VERIFIED`). The only way to change the sharing flags (a save keeps them): `shareData` requires the resulting status to be `published` (`400` otherwise); `shareAlgorithm` also sets `shared` on the built-in and researcher arm rows. **Publishing applies the draft's sharing choice**: a PATCH that makes a non-published study `published` without `shareData` sets `shareData` to the stored `shareDataOnPublish` (saved with the draft) in the same update, whichever client publishes; an explicit `shareData` wins. An explicit `shareData` on a study that stays published also becomes its `shareDataOnPublish` (the researcher's current choice); leaving `published` (unpublish, archive — which must withdraw a shared dataset with `shareData: false`) keeps the choice for the next publication. These rules and `shareData ⇒ published` are checked on the locked row, so concurrent PATCHes (archive + share) cannot both pass |
| DELETE | /research/experiments/:id | owner | `204` |
| POST | /research/experiments/:id/videos/enrich | owner | `{ force? = false, limit? 1–25 (25), youtubeApiKey? }` (any other field → `400`) → `{ summary: { scanned, enriched, partial, skipped, failed, remaining }, videos: [videoRow] }` where `videos` are the full rows (≤ 200) this call enriched plus rows another claimant finished while it waited. One bounded batch per request; `force: true` first re-marks every video for enrichment. When another claimant (the batch started by a save, the worker, another replica) holds the videos, the call waits for it (≤ 20 s) and `remaining` counts every video not enriched yet, including those in flight. Clients loop with `force: false` until `remaining === 0` or a batch makes no progress. Without the researcher's `youtubeApiKey` only public oEmbed fields are resolved |
| POST | /research/youtube/playlist-items | researcher | `{ playlist, youtubeApiKey }` (strict: any other field → `400 VALIDATION`) → `{ playlistId, title?, items: [{ videoId, title, position }], skipped: { private, deleted, duplicate }, truncated, total }` — see [Importing a YouTube playlist](#importing-a-youtube-playlist). Needs a confirmed email address (`403 EMAIL_NOT_VERIFIED`), like creating a study. Nothing is stored |

Experiment `status` is `draft | published | archived`. It is set when the
experiment is created (`PUT …/database` of a new id, `draft` or `published`)
and then changed only by `PATCH` (publish, unpublish = back to `draft`,
archive); saving the definition keeps it, so editing a published study never
unpublishes it. `participantLanguage`
(`"en" | "fr" | "nl" | "de"`, default `"en"`) is the language of the
participant-facing interface; it is part of the owner draft, the draft
summary, the participant payload and the shared dataset experiment.

Custom algorithm draft fields: `customAlgorithmMode: "function" | "project"`
(default `function`), `customProjectFiles: { [path]: string }` (default `{}`;
≤ 20 files, ≤ 200 000 characters each, ≤ 500 000 in total, paths matching
`^[A-Za-z0-9_][A-Za-z0-9_-]*(/[A-Za-z0-9_][A-Za-z0-9_-]*){0,3}\.(py|json|txt|csv|md)$`),
and `customProjectEnvironmentId` (default `""` = the base environment). In
project mode the arm id is still `customAlgorithmName`, `recommender.py` is
required, `customAlgorithmCode` is ignored, and the configured pre/post filters
are not applied to that arm (the project controls the whole pipeline).
Publishing requires a `ready` environment (or the base). Participant and public
payloads always carry `customProjectFiles: {}` and
`customProjectEnvironmentId: ""`.

#### Importing a YouTube playlist

`POST /research/youtube/playlist-items` reads a YouTube playlist for the
builder, which appends the videos to the study's video list (`videoIds`; a
save stores them as usual). It reads with the researcher's own YouTube Data
API key, sent with this request only: the server never stores it, and the
logs redact it (`youtubeApiKey` bodies and `key=` query parameters).

- `playlist` (trimmed, 1–2 000 characters): a bare playlist id
  (`[A-Za-z0-9_-]{10,100}`) or a link on youtube.com, m.youtube.com,
  music.youtube.com, youtu.be or youtube-nocookie.com with a `list`
  parameter (`/playlist?list=`, `/watch?v=…&list=`, `youtu.be/…?list=`; the
  scheme may be left out). Anything else, a link without `list`, and the
  account-only lists `WL`, `LL`, `HL`, `LM` are `400 VALIDATION` with a
  message saying what to paste. Mixes (`RD…`) are passed to YouTube, which
  cannot list most of them (`404 PLAYLIST_NOT_FOUND` explaining mixes).
- `youtubeApiKey` (trimmed, ≤ 300 characters): missing, empty or not a
  single word of `[A-Za-z0-9_-]` → `400 YOUTUBE_KEY_INVALID` without calling
  YouTube.
- The playlist is read with `playlistItems.list`
  (`part=snippet,contentDetails,status`, 50 entries per page, 1 quota unit
  each, following `nextPageToken`) plus one `playlists.list` call for `title`
  (left out when YouTube does not give one). `items` are the playable
  entries in playlist order: `videoId` is the bare YouTube id ([Video
  ids](#video-ids)), `title` YouTube's title (≤ 1 000 characters, may be
  empty), `position` the 0-based position in the playlist. Entries whose
  `status.privacyStatus` is `private` (or titled "Private video") count as
  `skipped.private`; `privacyStatusUnspecified`, "Deleted video" or no
  usable id as `skipped.deleted`; a video already returned as
  `skipped.duplicate`. `total` is YouTube's entry count for the playlist
  (private and deleted entries included).
- Bounds: at most 25 000 videos (the video table's row limit), 500 pages, 8 s
  per YouTube request and about 25 s per import. `truncated: true` when the
  import stopped before the end of the playlist (limit, page cap or
  deadline; what was read is returned). The deadline passing before the
  first page is a `503`.
- Errors (YouTube's own messages are not passed on; ours say what to do):
  key refused, expired, restricted to other callers, or the YouTube Data
  API not enabled for its project → `400 YOUTUBE_KEY_INVALID`; playlist
  missing, private or not listable (mixes, Watch later) →
  `404 PLAYLIST_NOT_FOUND`; the key's daily quota spent →
  `429 YOUTUBE_QUOTA_EXCEEDED` (no `retry-after`: quotas reset daily);
  YouTube unreachable, too slow, failing or answering unexpectedly →
  `503 YOUTUBE_UNAVAILABLE`.
- Rate limit 10/min per user (and the research authoring bound at nginx).

#### Participant events

What the participant pages record through `POST …/interactions` (all
`source: "runtime"`; the server's `createdAt`, the client clock in
`metadata.clientCreatedAt`):

- `impression` — a set of videos shown to the participant. `recommendationSetId`
  is the `slateId` of the ranking event that produced the set (fixed
  sequences use the phase name: `warmup`, or `collection` for a
  training-data study), `recommendedVideoIds`
  the set in order, `rank` the 1-based position of `videoId` in it. The id is
  derived from (participant, set, video, position), so revisits and reloads
  record it once. On a watch page (`metadata.role`):
  - `watched`: the video being watched, `rank` its position in the slate the
    participant picked it from and `recommendationSetId` that slate's id —
    recorded only when this account received that slate (otherwise no row);
  - `related_list`: the related list shown next to it, one row for the list:
    `videoId` = the watched video (`metadata.sourceVideoId`), `rank` empty,
    `recommendationSetId` = the related slate's id (a slate ranked with
    `sourceVideoId`, which never contains the watched video).
- `watch_time` — cumulative attentive watch time of one viewing
  (`metadata.watchViewId`), reported when the requirement is reached
  (`watchCheckpoint: "threshold"`), when the page is hidden or put in the
  back/forward cache (`"hidden"`) and when the viewing ends (`"final"`); a
  report is made only when the time grew. **One row per viewing**: every
  report of a viewing carries the same deterministic `interactionId` (derived
  from the participant and `watchViewId`), and the server merges a re-post of
  a stored `watch_time` id (same participant and video) into that row: it
  keeps the larger `watchTimeMs` (never decreasing, whatever the arrival
  order) with that report's `metadata`; the row's `createdAt` stays the
  first report's. The pipelines and exports therefore see each viewing once.
  `metadata.mediaDurationMs` is the duration the page capped the requirement
  with (see [Completion](#completion)).
- `rating`, `like_dislike`, `text_feedback`, `click`, `video_unavailable` —
  one per answer or report.

Re-posting a stored `interactionId`: the identical event is an idempotent
`200` (the stored `createdAt`); a `watch_time` of the same viewing merges as
above; any other difference (another video or event type, or other content
for a non-`watch_time` event) is `409 INTERACTION_CONFLICT` — the stored row
is never rewritten.

Delivery: every event goes through the participant outbox (idempotent
retries by `interactionId`); an event queued while the page is being hidden
or closed is sent with `fetch(…, { keepalive: true })`. Undelivered events
belong to the signed-in account: they survive a session that ends without
an explicit logout and are sent when that account signs in again; another
account signing in on the device deletes them.

#### Saving a study
`PUT /research/experiments/:id/database` body, `{ experiment, database }`,
both objects strict (an unknown field anywhere is `400 VALIDATION`
"Unrecognized key(s) in object: …" — nothing is silently dropped):

- `experiment` holds exactly the writable draft fields (frontend
  `EXPERIMENT_SAVE_FIELDS`, drift-tested; `status` only on the save that
  creates the experiment): `id, code, name, status,
  experimentPurpose, trainingVideoSelection, trainingVideoIds,
  participantInstructions, consentText, completionUrl, datasetMode, datasetName, videoIds?, interactions?,
  metadata?, videoFormat, userIds?, participantMode, participantEmails,
  openRouterModel, syntheticPersonas, syntheticSystemPrompt,
  syntheticChoicePrompt, syntheticDecisionPrompt, syntheticQuestionnairePrompt,
  algorithms, publishedAlgorithms, algorithmAssignmentMode, customAlgorithmName,
  customAlgorithmCode, customAlgorithmMode, customProjectFiles,
  customProjectEnvironmentId, participantLanguage, preFilterMethods,
  postFilterMethods, customPreFilterName, customPreFilterCode,
  customPostFilterName, customPostFilterCode, trainBeforeStart,
  warmupInteractions, warmupVideoIds, warmupMinWatchSeconds, feedbackTypes,
  interactionDepth, recommendationLimit, endFormEnabled, questions,
  shareDataOnPublish, syncVersion`. Server-owned and refused: `researcherId`, `syntheticRun*`,
  `participantCount`, `createdAt`/`updatedAt` (the server stamps `createdAt`
  once and `updatedAt` on every save; both are in the answer), and the
  sharing flags `shareData`/`shareAlgorithm` (PATCH only: a save keeps the
  stored values). `shareDataOnPublish` (boolean, default `false`) is the
  draft's "Share data" choice: stored with the draft (never in the browser)
  and applied to `shareData` when the study is published — by a publish PATCH
  from any client, or at once by the save that creates a `published` study (a
  new draft starts unshared). Owner drafts and summaries carry it; the
  participant draft carries `false`. `consentText` (plain text ≤ 20 000
  characters, default `""` = no consent step) is the study's
  [informed consent](#informed-consent); every draft (owner, summary,
  participant, shared) also carries the read-only `consentTextHash` (its
  SHA-256, hex; `""` without text), which a save refuses like any unknown
  field. `completionUrl` (default `""`) is where a participant who finished
  is sent — see [Completion URL](#completion-url); owner drafts and
  summaries carry it, the participant draft and a shared dataset's
  experiment `""` (the participant draft adds the read-only
  `hasCompletionUrl`).
  Limits: `videoIds` ≤
  1 000 000, `interactions` ≤ 2 000 000, `metadata` ≤ 1 500 000, `userIds` ≤
  500 000 characters; ≤ 50 personas with unique ids, `runCount` ≤ 100 each and
  ≤ 500 in total; ≤ 1 000 `questions` `{ id, text, type }` with unique ids. The
  raw import fields are optional: omitted on an existing experiment, the stored
  value is kept. `datasetMode` is one of `existing` (a copy of a shared
  dataset: the rows the save sends are the study's imports — the API also
  takes any rows there, e.g. the platform videos of a shared platform study;
  the web app shows such a study as a dataset copy, and a study built on
  platform videos you pick is `platform`), `videoIds` (imported video ids
  or URLs), `interactions` (an imported interaction log) or `platform` (videos
  hosted on this platform: the draft's `videoIds` lists the picked platform
  video ids, one per line — anything after a `|` on a line is dropped when
  stored — and the video rows are
  `{ videoId: <id>, source: "platform", sourceId: <id>, url: "/watch/<id>" }`
  in that order); `videoFormat` is `long` or `short` (frontend
  `DATASET_MODES` / `VIDEO_FORMATS`, drift-tested; native enums in the
  database). Any other value is `400 VALIDATION`. The server stores the rows
  a save sends whatever the mode; the mode tells the web app how to edit and
  present them (a platform study plays its platform videos in the platform's
  feed and watch pages, like a shared-dataset copy of platform videos).
- `database` holds the researcher imports only, each table optional:
  `{ videos?, users?, interactions? }` (≤ 25 000 rows each, ids unique within a
  table — `400` otherwise). A table left out of the save of an existing
  experiment keeps its stored rows unchanged, so a client only sends the
  tables it changed (and never has to read rows back to save a name change);
  on a new experiment it starts empty. Arm rows are derived from the
  configured arms (built-in label, `<name> v<version>` for a published
  snapshot, the researcher arm's name; `shared` from the stored
  `shareAlgorithm`, always true for published snapshots) and questionnaire rows
  from `experiment.questions` (positions 1…n); participant, answer, LLM-call and
  ranking rows are the server's. The row shapes carry no `experimentId`:
  - `videos[]`: `{ videoId, source, sourceId, title, url, providerUrl?,
    thumbnailUrl?, datasetName?, position, playable, inDataset? }` plus the optional
    enrichment fields `description, channelTitle, publishedAt,
    durationSeconds, viewCount, likeCount, commentCount, tags, metadataJson
    ("" or JSON text), enrichmentStatus, enrichedAt, enrichmentError`. For a
    video id the experiment already has, only the researcher's fields are
    written (`source, sourceId, url, datasetName, position, inDataset`, and `title`,
    `providerUrl`, `thumbnailUrl` while the stored row was never enriched —
    `enrichedAt` empty): `playable`, every enrichment field and, once enrichment
    wrote them, `title`, `providerUrl`, `thumbnailUrl` stay as stored
    (background enrichment writes them; a builder's copy can be stale), and an
    enrichment in flight is not interrupted. Enrichment fields are used
    for new video ids only (e.g. a study built on a shared dataset); new videos
    are enriched in the background after the save (a `platform` row from the
    platform's own catalog: duration, counts, publication time; a deleted or
    private platform video is noted in `enrichmentError` and served
    `playable: false` to participants while it stays so — see
    [platform rows](#platform-rows) for its title and other details). Videos no longer listed
    are deleted. `inDataset` (default `true`) is the video's membership of
    the study's dataset: `false` for a video the study has only because its
    warm-up or training list names it, so the web app drops it when the list
    stops naming it — while a dataset video that a list also names stays.
  - `users[]` (imported participants, stored with `source: "imported"`):
    `{ userId (1–500 characters, no surrounding whitespace), profile?,
    algorithmId?, assignmentSource?: "manual" | "unassigned", joinedAt? }`.
    Rows bound to an account (manual-mode claims) are never deleted or
    rewritten.
  - `interactions[]` (stored with `source: "imported"`): `{ interactionId,
    userId, videoId, eventType, rating?, liked?, watchTimeMs?, algorithmId?,
    rank?, recommendationSetId?, recommendedVideoIds?, recommendationLatencyMs?,
    textFeedback?, createdAt?, metadata? }` (`metadata` ≤ 20 000 characters).
  Every video id must be in its [canonical form](#video-ids) (`400
  VALIDATION` otherwise); ids are stored exactly as sent, except that the
  `|`-separated `recommendedVideoIds` list is stored without blanks around ids
  and without empty entries.
- Size: ≤ 32 MiB (`MAX_SYNC_BODY_BYTES`, frontend `SYNC_LIMITS.maxBodyBytes`;
  check the serialized size before sending). That covers the advertised
  import limits — the raw blobs (≤ 5 000 000 characters together) plus up to
  25 000 rows per table in these row shapes: a 25 000-row interaction import
  (1.5 MB CSV) with its parsed rows and 2 500 fully described video rows is
  ≈ 11 MB, with 25 000 such video rows ≈ 24 MB (measured in the tests; video
  rows without enrichment fields are about half as large). Fastify counts the bytes as
  they arrive and stops at the limit (`413 PAYLOAD_TOO_LARGE`) before
  parsing; bodies over 256 KiB also wait (≤ 30 s) for a per-replica slot
  before they are read — bodies over 4 MiB (or without a length) for one of
  2 (`RESEARCH_MAX_CONCURRENT_LARGE_SAVES`; 1 on a small host), bodies of
  256 KiB–4 MiB for one of 8 — else `503 SAVE_BUSY` with
  `retry-after: 5` (retry the same body). A client that disconnects while
  queued gives its turn up; once a slot is granted the body must arrive in
  full within 60 s, else the connection is closed (a trickled body cannot
  hold a slot). The production ingress (nginx) accepts this route's bodies
  up to 33 MiB and streams them to the API as they arrive, so these rules
  apply to the client's own upload.

#### Structural lock
Data collection has started once any participant row exists that is bound to
an account or not imported (a participant or the owner joined, synthetic
results), or any runtime/synthetic interaction, questionnaire response, LLM
audit row or ranking event exists. From then on a save may not change the
**structure** — participant mode, algorithm assignment mode, experiment
purpose, the configured arms and their order, the ranking pipeline (published
algorithm versions, custom algorithm/filter code and names, filter methods,
project files, environment), the video list (ids in position order), the
imported participants (id → arm) or the imported interactions (ids) — nor
the **content** of the imports: a provided video row whose `source`,
`sourceId`, `url`, `datasetName`, `position`, `inDataset` (or, while enrichment has not
written them, `title`, `providerUrl`, `thumbnailUrl`) differ, an unbound
imported participant whose `profile`, `assignmentSource` or `joinedAt` differ
(a claimed row is the participant's: only its id and arm are compared), an
imported interaction with any other field, or a raw import text
(`videoIds`, `interactions`, `metadata`, `userIds`) the save provides that
differs from the stored one — so the draft and the tables never diverge; the
[completion rule](#completion)'s inputs (`feedbackTypes` as a set,
`warmupVideoIds` entries, `warmupMinWatchSeconds`, `interactionDepth`,
`trainingVideoSelection` and `trainingVideoIds` entries — an entry is the
first tab- or comma-separated field of a line, the one completion reads, so a
label after it may change — changing them would
retroactively complete or un-complete participants' videos) and the
informed-consent text (`consentText`: participants agreed to exactly that
text, see [Informed consent](#informed-consent)) and the
questionnaire's structure (`endFormEnabled` and the question ids and types in
order — answers are keyed by them) — and answers `409 EXPERIMENT_LOCKED` with a
message listing what changed. Other fields (texts, instructions, the wording
of a question, invitee list, language, synthetic prompts/personas, …) can
still be saved; a table the save provides must then equal the stored one and
the video, participant and interaction tables are kept exactly as stored (a
table left out of the save is kept anyway). A synthetic study's lock comes from
its results: clearing them (`DELETE …/synthetic-results`) lifts it when nothing
else holds it.
While a synthetic run is `queued` or `running` every save is refused. The check
runs inside the saving transaction after `SELECT … FOR UPDATE` on the
experiment row, which every join also locks, so a participant cannot join
between the check and the write. Imported participant rows bound to an account
are never deleted by a save.

#### Table rows
Owner rows (tables endpoint, exports):
- `videos`: `{ experimentId, videoId, source, sourceId, title, url, providerUrl, thumbnailUrl, description, channelTitle, publishedAt, durationSeconds, viewCount, likeCount, commentCount, tags, metadataJson, enrichmentStatus, enrichedAt, enrichmentError, datasetName, position, playable, inDataset }` (summaries omit `metadataJson`; participant video rows are the allow-list of `GET …/code/:code`, without `inDataset`)
- `users`: `{ experimentId, userId, externalId, source, profile, contactAgain, algorithmId, assignmentSource, joinedAt, consentedAt, consentTextHash, skippedVideoCount }` — `source` ∈ `imported | open | invited | owner | synthetic | anonymized` (`anonymized`: the contributions a participant kept when deleting their account, [Account](#account)); `contactAgain` the account's "may contact me again" consent when it joined (a later withdrawal sets it `false`, see [Account](#account)); `consentedAt` (ISO, `""` without consent) and `consentTextHash` (the SHA-256 of the consent text agreed to, `""` without) — see [Informed consent](#informed-consent); `skippedVideoCount` (read-only, computed) = the distinct study videos the participant reported `video_unavailable` (see [Completion](#completion): owners can exclude participants who skipped a lot)
- `interactions`: `{ experimentId, interactionId, userId, videoId, eventType, rating, liked, watchTimeMs, algorithmId, rank, recommendationSetId, recommendedVideoIds, recommendationLatencyMs, textFeedback, createdAt, source, metadata }` — `source` ∈ `imported` (researcher import) `| runtime` (a participant's event) `| synthetic` (a persona run); `videoId` and the `|`-separated `recommendedVideoIds` are [video ids](#video-ids)
- `questionnaireResponses`: `{ experimentId, participantId, questionId, questionText, questionType, answerText, answerValue, submissionId, submittedAt }`
- `syntheticLlmCalls`: `{ experimentId, callId, participantId, personaId, personaName, personaRun, callType, phase, sequence, attempt, videoId, recommendationSetId, model, systemPrompt, userPrompt, rawAnswer, parsedAnswer, status, error, latencyMs, resultStatus, createdAt }`
- `rankingEvents`: see [Ranking events](#ranking-events)
- `algorithms`: `{ experimentId, algorithmId, label, source, shared, trainBeforeStart, warmupInteractions }`
- `feedbackQuestions`: `{ experimentId, questionId, text, type, position }`

#### Video ids
A video id is the `videoId` of a row of the study's video table, and every
reference to a video — interaction `videoId` and `recommendedVideoIds`,
ranking `candidateIds`, `sourceVideoId` and `items[].videoId`, progress
`completedVideoIds`, LLM audit rows, what the recommender and the sandbox
executor receive — uses that same string:
- a YouTube video is its bare 11-character YouTube id (`[A-Za-z0-9_-]{11}`);
  a video row with `source: "youtube"` has that id as both `videoId` and
  `sourceId` (`400 VALIDATION` otherwise);
- a direct stream is `direct:<url>`; a platform video its platform id; any
  other researcher-imported id is used verbatim.

#### Platform rows
A row with `source: "platform"` (any case; not the `platform-feed` pseudo
row) is a video hosted on this platform:
- it names the video once: `sourceId` must equal `videoId` (`400
  VALIDATION` otherwise);
- a save may add one only under the builder's picker rules: a public video,
  one of the study owner's own uploads that is not private, or an unlisted
  video that a shared dataset (published with `shareData`) already contains,
  so copying a shared dataset keeps working. Anything else — another account's
  unshared unlisted video, a private video, an unknown id — is `400
  VALIDATION` naming the ids ("not available: …"; unknown and private are not
  told apart), in every dataset mode. A video the study already has is kept
  whatever it became;
- its `title`, `description`, `tags`, `thumbnailUrl` and `channelTitle` (the
  owner's display name) are copies of the catalog, written by the server only:
  after a save (the values a save sends are replaced), after an enrichment,
  and in the same transaction as every catalog change — a video's edit,
  visibility change or deletion, its owner's display-name change or account
  deletion. While the video is deleted or private they are blank everywhere:
  the participant payload, the owner's tables and exports, shared datasets,
  rankings and synthetic prompts. They come back if it is made public or
  unlisted again. (The catalog rows are locked while copies are written, so a
  concurrent change always ends with the copies it implies.)

The `youtube:<id>` form is not a video id: wherever a client sends one (a
save, an interaction, a ranking request) the request is `400 VALIDATION`,
never rewritten. The server never rewrites ids: stored, compared and served
exactly as validated (the synthetic runner only uses ids read from the video
table). Researcher-typed lists (`videoIds`, `trainingVideoIds`,
`warmupVideoIds`) also accept YouTube and direct URLs, which name the row of
the corresponding id.

### Python projects and environments
Available when the operator runs the sandbox executor (`EXECUTOR_URL`);
otherwise bases/create/rebuild/validate answer `400 VALIDATION` "Python
projects are not enabled on this server".

| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| GET | /research/environment-bases | researcher | `{ items: [{ id, python, packages: [{ name, version }] }] }` (the shared read-only base, currently `scientific-cpu-1`: Python 3.12 + numpy, scipy, pandas, scikit-learn, CPU only) |
| GET | /research/environments | researcher | `{ items: [Environment], usage: { environments, totalBytes, computeSecondsToday } }` |
| POST | /research/environments | researcher | `{ name (1–80), baseId, requirements }` → `202 { environment, warnings[] }`. Needs a confirmed email address (`403 EMAIL_NOT_VERIFIED`, as the rebuild). Requirements: ≤ 40 lines, ≤ 4 000 characters, one `name==version` (or `name[extra]==version`) per line; no options, URLs, paths, markers or hashes; GPU packages refused; base packages may only be pinned at their base version. `400 VALIDATION` names the offending line; `409 ENVIRONMENT_QUOTA_EXCEEDED`; `409 COMPUTE_QUOTA_EXCEEDED`; `503 EXECUTOR_BUSY` / `RUNTIME_UNVERIFIED` (both with the executor's `retry-after`) / `EXECUTOR_UNAVAILABLE`; `507 ENV_STORAGE_FULL`. Identical requirements reuse the same content-addressed image at no cost |
| GET | /research/environments/:id | owner | `{ environment, log }` (build log ≤ 64 KB; a build lost by an executor restart becomes `failed` "Build interrupted; start it again") |
| POST | /research/environments/:id/rebuild | owner | `202 { environment, warnings[] }`; only for `failed` environments (`409 CONFLICT` otherwise) |
| DELETE | /research/environments/:id | owner | `204`; `409 ENVIRONMENT_IN_USE` while **any** experiment references it, archived ones included (experiments are never silently switched to the base image; a save referencing an environment deleted meanwhile is `400 VALIDATION`) |
| POST | /research/projects/validate | researcher | `{ files, environmentId ("" = base), experimentId? }` → `{ valid, stage?: "load"\|"init"\|"fit"\|"rank"\|"output", error?, traceback?, location?, ranking?: [{ videoId, score }], output, durationMs, cpuMs, sample: { source: "experiment"\|"builtin", videos, candidates, interactions } }`. Runs the project once on a sample (the owned experiment's videos, else a built-in sample); charged to the compute budget. Executor conditions as for `POST /research/environments` (`503 EXECUTOR_BUSY` / `RUNTIME_UNVERIFIED` / `EXECUTOR_UNAVAILABLE`) |

`Environment = { id, name, baseId, requirements, status: "building" | "ready" |
"failed", sizeBytes, packages: [{ name, version }], error, createdAt, updatedAt }`.
Quotas (operator-configurable): 3 environments and 1 GB of environment layers
per researcher, 500 MB per environment, 7 200 CPU-seconds per UTC day for
validations, fits, builds and synthetic runs (participant ranking is not
charged). An environment whose image disappears from the executor is marked
`failed` ("rebuild the environment").

`503 RUNTIME_UNVERIFIED` forwards the executor's own refusal: its runtime
canary has not (yet) proven that the sandbox runtime isolates researcher code
(see the executor section), so it runs nothing; the operator's diagnostics are
not included. It is distinct from `EXECUTOR_UNAVAILABLE` (unreachable,
restarting, timed out, base image not ready). Participant rankings of a project
arm fall back as for any executor outage (reason `unavailable`; the owner's
ranking event names the condition).

### Participants
| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| GET | /research/experiments/code/:code | opt | Published study `{ experiment, database: { experiment, videos, algorithms, feedbackQuestions } }` — the participant draft and the definition tables only (videos without `metadataJson`), never result tables. Sent with `etag` (`cache-control: private, no-cache`, `vary: Authorization`); `If-None-Match` with the current ETag → `304` without body. The body is cached per study version (saves, patches, background enrichment, platform-video visibility and the platform rows' catalog copies change it). Open-code studies are public; email studies need a current accepted invitation; synthetic studies are owner-only; anything else — including a draft — is the same `404 NOT_FOUND` "Experiment not found" as an unknown code. Platform videos that were deleted or made private are served with `playable: false` and without their details ([platform rows](#platform-rows)). The payload is an explicit allow-list: never `researcherId`, Python source, emails, personas, prompts, the [completion URL](#completion-url) (only `hasCompletionUrl`), audit rows, ranking events or result tables (owner-only content keeps its key with an empty value); researcher diagnostics are left out entirely — the draft has no `participantCount` or `syntheticRun*`, and videos have no `enrichmentStatus`, `enrichedAt` or `enrichmentError` (participant video row: `{ experimentId, videoId, source, sourceId, title, url, providerUrl, thumbnailUrl, description, channelTitle, publishedAt, durationSeconds, viewCount, likeCount, commentCount, tags, datasetName, position, playable }`). The version probe (enrichment, platform visibility) is reused for 5 s per replica, so such changes show up within that delay |
| POST | /research/experiments/:id/assignment | participant / owner | `{ externalId?: string (trimmed, 1–500 — the imported id limit), profile?, consentTextHash? }` (any other field, e.g. a client-chosen `participantId` or `contactAgain`, → `400`) → `{ participantId, externalId, algorithmId, assignmentSource, progress, completionUrl, ownerParticipant }` (`completionUrl`: the participant's own [completion link](#completion-url) once `progress.completed`, `""` before). Idempotent: joining again returns the same binding (an omitted `profile` keeps its stored value). The first join of a study with a consent text must carry `consentTextHash` — see [Informed consent](#informed-consent): without it `409 CONSENT_REQUIRED`, for another text `409 CONSENT_CHANGED`, nothing written. The row's `contactAgain` is the account's value at the first join (never sent). This is the only request that writes the participant row's `profile`; `profile` is refused (`400 VALIDATION`, nothing written or bound) when the row is a researcher-imported participant (manual claim or re-join), whose profile is imported research data. See [Participant identity](#participant-identity). `ownerParticipant: true` means the experiment owner joined outside preview: the rows are real study data (excluded from `participantCount`) A join waits at most 5 s for the study row, which a save of a large import can hold: beyond that `503 STUDY_BUSY` with `retry-after: 2` (retry the same join) |
| GET | /research/experiments/:id/progress | participant / owner | `{ participantId, progress, preview, completionUrl }` for the caller's binding (`403` before joining); `completionUrl` is the participant's own [completion link](#completion-url) once `progress.completed`, `""` before and without one. An owner without a binding gets `{ participantId: "", progress: <empty>, preview: true, completionUrl: "" }` |
| POST | /research/experiments/code/:code/rank | participant / owner | `{ participantId, algorithmId?, candidateIds?: string[] (≤ 5 000), sourceVideoId?, limit (1–500), preview?: boolean }` → `{ slateId, algorithmId, items: [{ videoId, score? }], fallback, warnings }` (items carry nothing else: the recommender's per-item `reason` stays server-side). See [Ranking](#ranking) |
| POST | /research/experiments/:id/interactions | participant / owner | `{ user: { experimentId, userId }, interaction }` (`user.userId` = the assigned `participantId`; any other `user` field — `profile`, `contactAgain`, `source`, `algorithmId`, … — or top-level field → `400 VALIDATION`) → `{ saved, interactionId, createdAt, completedVideoCount, skippedVideoCount, videoPhaseComplete }`. Only the interaction is written, never the participant row. `interaction` is strict: the row fields `{ experimentId, interactionId, userId, videoId, eventType, rating, liked, watchTimeMs, algorithmId, rank, recommendationSetId, recommendedVideoIds, recommendationLatencyMs, textFeedback, source: "runtime", metadata }` and nothing else — no `createdAt` (`400`): the server stamps every row with its own time; `metadata` ≤ 4 000 characters (participant events carry small JSON; the client clock goes there, `clientCreatedAt`). `interaction.videoId` and every id of `recommendedVideoIds` must be [video ids](#video-ids) of the study (`400` otherwise); rows are stored with `source: "runtime"`. See [Participant events](#participant-events) for what the pages record. Re-posting a stored `interactionId`: identical → idempotent `200` with the stored `createdAt`; a `watch_time` of the same viewing → merged (the larger watch time is kept); other content → `409 INTERACTION_CONFLICT` (see [Participant events](#participant-events)). `completedVideoCount`, `skippedVideoCount` and `videoPhaseComplete` follow the [completion rule](#completion). The write re-checks the caller's binding in its own transaction: a participation withdrawn or anonymized while the request ran (the account being deleted) writes nothing and answers `401` ([Account](#account) "Deletion"); so do questionnaire answers and ranking events |
| POST | /research/experiments/:id/questionnaire-responses | participant / owner | `{ user: { experimentId, userId }, submissionId?: string (1–120, [A-Za-z0-9._:-]), responses: [{ questionId, answerText?, answerValue? }] }` (any other field, in `user`, in a response or at the top level → `400 VALIDATION`; the participant row is never written) → `{ responses }`; one normalized answer per question, stored **once** per participant. A second submission is `409 QUESTIONNAIRE_ALREADY_SUBMITTED`; re-posting the stored `submissionId` answers `200` with the stored rows (idempotent retry). Answers must cover exactly the study's current questions: other question ids (a question missing or unknown), or a study without a questionnaire, are `409 QUESTIONNAIRE_CHANGED` — the client holds another version of the questionnaire; reload the study and ask again (the [structural lock](#structural-lock) keeps ids and types fixed once collection started, so only an outdated client copy gets there). An invalid answer to a current question (blank text, missing scale value) is `400 VALIDATION`. Scale answers store the value in `answerValue` and a readable `answerText` (`agreement`: "Strongly disagree" … "Strongly agree"; `likert`: the number) — the encoding synthetic answers use too |

#### Informed consent
A study's `consentText` is the researcher's information and consent text,
plain text (rendered as written, never as HTML), shown in the participant
pages before the first join together with the study-language chrome and a
required "I agree" box; declining leaves the study with nothing stored. The
participant payload carries it with its `consentTextHash`, and the first join
(`POST …/assignment`) sends that hash back as the participant's agreement:
- no `consentTextHash` → `409 CONSENT_REQUIRED` "This study asks for your
  consent before you take part." (the web app shows the consent step); a
  returning participant (a binding exists) needs none;
- another hash → `409 CONSENT_CHANGED` (the text changed since the page loaded:
  reload the study and ask again) — checked again under the study row lock,
  so a save between the page load and the join cannot slip through;
- accepted → the participant row records `consentedAt` (the join time) and
  `consentTextHash`. The owner's own join (outside preview) follows the same
  rule; synthetic participants and unclaimed imported rows have no consent.
A study without consent text has no consent step (`consentedAt` `""`). Once
data collection started the text is locked ([structural lock](#structural-lock)),
so every consent of a study names the same text; owner tables and exports
carry `consentedAt` and `consentTextHash`, shared datasets the hash only (the
time is blanked like the join time), and the shared experiment carries the
text. A participant who deletes their account and keeps their answers
anonymized keeps the consent record ([Account](#account)).

`progress = { completedVideoIds: string[] (oldest completion first),
completedVideoCount, skippedVideoIds: string[] (oldest report first),
skippedVideoCount, videoPhaseComplete, questionnaireSubmitted, completed }`;
`completedVideoIds` are the videos completed under the
[completion rule](#completion), `skippedVideoIds` (and their count) the videos
the participant reported unavailable and did not complete;
`videoPhaseComplete` follows the completion rule's target (skips count toward
it only within a small allowance),
`completed` = video phase complete and (questionnaire submitted or none
configured). The server-side progress is the source of truth for resuming.

#### Completion
One rule, applied by the server to progress, the interactions answer
(`completedVideoCount`, `videoPhaseComplete`), the "nothing left" state and
the ranking candidates: a study video is completed for a participant once the
study's **required step** for that video has been recorded — opening, leaving
or merely watching a video whose step is feedback does not complete it. The
participant pages require the same steps before moving on (frontend
`STUDY_COMPLETION`, kept equal by a drift test).
- Required step of a **warm-up video** (a recommender study's rows named by
  `warmupVideoIds` — ids, YouTube or direct URLs): every configured feedback
  type plus a watch requirement of `warmupMinWatchSeconds` — the larger of that
  and 1 500 ms when `implicit` is configured too (frontend
  `warmupWatchRequirementMs`).
- Any **other video**: every configured feedback type (`feedbackTypes`;
  `implicit` is a watch requirement of 1 500 ms); when the study configures no
  feedback type, that watch requirement alone.
- A step is met by one event of the participant for the video: `rating` —
  eventType `rating` with `rating` `"1"`…`"5"`; `likeDislike` — `like_dislike`
  with `liked` `"true"`/`"false"`; `text` — `text_feedback` with non-blank
  `textFeedback`; `clicks` — `click`; a watch requirement — `watch_time` whose
  `watchTimeMs` (a plain decimal number; anything else never counts) reaches
  it once capped by the video duration: at most max(0.9 × duration,
  duration − 1 000 ms), never below 250 ms. The duration is the study video
  row's `durationSeconds` whenever it is set (> 0) — a duration the player
  reports is then ignored — and only otherwise the `mediaDurationMs` number
  (milliseconds, as the player reported it) of that event's `metadata` JSON,
  else no cap (frontend `watchRequirementDurationMs`: the participant pages
  must cap with the same duration).
- A viewing may report its watch time several times (see
  [Participant events](#participant-events)): every `watch_time` event is
  checked on its own, so the report made when the requirement was reached
  completes the video at once.
- `impression` and `video_unavailable` never complete a video;
  researcher-imported interactions never count. The completion time is the
  latest of the first events meeting each required step
  (`completedVideoIds` are ordered by it, then by id).
- **Skipped videos**: a video the participant reported with a
  `video_unavailable` event (and did not complete) is resolved as *skipped*:
  it is never a default ranking candidate for that participant again and it
  is listed in `progress.skippedVideoIds`. A report does not lower the target
  by itself (reporting every video never completes a study): the video phase
  is complete once the participant resolved at least one video and completed
  **max(1, `interactionDepth`)** videos — a target lowered only when no other
  completable video remains for the participant, to *completed + remaining +
  the reported skips beyond the allowance*, where
  - *remaining* = the study's server-playable videos (`playable` rows,
    deleted or private platform videos and the platform-feed row excluded)
    the participant neither completed nor skipped;
  - the **allowance** is max(1, floor(`interactionDepth` / 4)) reported skips
    of server-playable videos; a video the server itself knows is unplayable
    (`playable: false` on save or after enrichment, a deleted or private
    platform video) is never in the pool, so reporting it costs nothing.

  A participant who reported more skips than the allowance and has nothing
  left to complete stays incomplete (frontend `studyVideoPhaseComplete` /
  `studyMaxCountedSkips`, drift-tested). The web app ends a participant's
  video phase only when `GET …/progress` says `videoPhaseComplete` (read after
  the queued events are delivered); otherwise it shows "No more videos can be
  played" with the study code, never the completion screen. Owners see the reports in
  `GET …/database` (`unavailableVideos`, per video), per participant as
  `skippedVideoCount` (distinct videos reported unavailable) in the `users`
  table and its exports, and as the `video_unavailable` interactions.

#### Completion URL
A study may name where a participant who finished it is sent:
`completionUrl`, usually the recruitment platform's completion link (Prolific:
`https://app.prolific.com/submissions/complete?cc=CODE`). Rules, checked at
every save (`400 VALIDATION` "experiment.completionUrl: …"; frontend
`lib/completionUrl.ts`, drift-tested): `""` (none) or an `https://` URL of at
most 2 000 characters with a host, no user name or password, no whitespace or
control character; the only `{…}` allowed are the placeholders
`{externalId}` (the participant's recruitment id, `""` without one) and
`{participantId}` (their id in this study), outside the host. It is not
part of the [structural lock](#structural-lock): a mistyped completion code
can be fixed while participants take part.

The URL usually carries the recruitment platform's completion code, so it is
a credential: only the owner's payloads carry it. The participant draft
carries `completionUrl: ""` and `hasCompletionUrl` (whether the study has
one). A participant gets their own link — the placeholders replaced by
their values, URL-encoded (`encodeURIComponent`), by the server — as
`completionUrl` in the answers that carry their progress (`GET …/progress`
and the assignment), **only once that progress is `completed: true`**;
before, and in the owner's preview, it is `""`.

The participant pages use it only at the very end: once every queued event
is delivered, a study with `hasCompletionUrl` reads `GET …/progress`; when it
answers `completed: true` with a link (an `https://` URL), the "Study
complete" screen offers "Return to <host>" and goes there after 5 seconds
(`window.location.assign`) unless the participant chooses to stay. A
progress that is not `completed` (or cannot be read) shows the completion
screen without it. The owner's preview names the URL (from the owner
payload) and never leaves.

#### Participant identity
Identities are assigned by the server; a client can neither choose nor reuse
another participant's id.
- Open-code study: `participantId = "p-" + HMAC-SHA256(k, "account:" + experimentId + ":" + accountId)` (hex, first 20
  characters; `k` derived from the server secret, so knowing an account id —
  public as a comment author id — does not give its study id),
  one row per account, `source: "open"`. `externalId` (e.g. a recruitment
  platform id) is stored on the row and may change only while the participant
  has no runtime interaction (`409 CONFLICT` afterwards).
- Email-invitation study: the accepted invitation's `participantId`
  (`"invite-" + HMAC-SHA256(k, "invitation:" + experimentId + ":" + email)`, same
  key: knowing an invitee's email does not give their id), `source: "invited"`;
  `externalId` optional.
- Manual assignment mode (`algorithmAssignmentMode: "manual"`): `externalId`
  is required (`400`) and must be an imported participant id (`404 NOT_FOUND`
  "Unknown participant identifier" otherwise; the typed value is trimmed, and
  imported ids never have surrounding whitespace, both ≤ 500 characters). The
  first account claiming it is bound to that row; its `algorithmId`, `source`
  (`imported`) and `profile` are never rewritten (a claim or re-join that sends
  `profile` is `400 VALIDATION`; `contactAgain` is the account's own consent
  and is recorded); claimed by another account → `409 CONFLICT`;
  concurrent claims by the same account (double submit, retries) all answer
  `200` with the same binding. The participant id is the imported id.
  (Email-invitation studies in manual mode additionally require the invitation
  for access.) **An imported id is the credential a participant types**: anyone
  who guesses an unclaimed id takes that participant's place (the real one then
  gets `409`), and `404` vs `409` tells whether an id exists. Researchers must
  import long random ids — the recruitment platform's participant ids (e.g.
  Prolific PIDs) or UUIDs, never `P001`, `P002`, …; a save in manual mode
  answers the non-blocking warning `GUESSABLE_PARTICIPANT_IDS` when some
  imported ids are shorter than 8 characters or numbered in a dense sequence.
- Imported rows are never bound or rewritten outside manual mode.
- The owner may join their own study (`source: "owner"`, `ownerParticipant:
  true`); the owner's row takes the arm of the next round-robin slot without
  consuming it (arms stay balanced) and is not counted in `participantCount`.
- Round-robin arms: one atomic `UPDATE … RETURNING` increments the assignment
  index and `participantCount` and returns the arm configuration under the
  experiment row lock; `participantCount` counts bound non-owner participants.
  Under that lock the join re-checks what the access check read: a study
  unpublished (or made synthetic) meanwhile, or an invitation removed
  meanwhile, is the same `404` as an unknown study and nothing is bound.

#### Ranking
- `candidateIds` omitted: every playable video of the study the participant
  has not [completed or skipped](#completion) yet (dataset order; the study's
  available playable videos are cached per study version for 10 s per
  replica). Provided: duplicates and ids that are
  not playable members of the study are **dropped** (not a `400`); the drop is
  recorded on the ranking event and participants get the generic warning
  "Some requested videos are not available in this study and were skipped.".
  An unknown `sourceVideoId` is ignored the same way. Platform videos that
  were deleted or made private are not candidates. A candidate or
  `sourceVideoId` that is not a [video id](#video-ids) at all (the
  `youtube:<id>` form) is a `400 VALIDATION`, not a dropped id.
- More than 500 eligible candidates: a deterministic sample of 500 seeded by
  `(participantId, sourceVideoId)` (a fast 53-bit hash per candidate), kept
  in dataset order.
- `algorithmId` is optional (the bound arm is used); a configured but
  different arm is `403`, an unconfigured one `400`.
- `preview: true`: experiment owner only (`403` for others with access; drafts
  are `404` to everyone else), no binding needed, `algorithmId` required (any
  configured arm), no participant history, nothing recorded.
- `slateId` (UUID) is stored on the ranking event; clients send it as the
  impressions' `recommendationSetId` so events and impressions can be joined
  (see [Participant events](#participant-events)).
- Nothing eligible left: `200 { items: [], fallback: true, warnings:
  ["No eligible videos remain for this participant."] }`, recorded with
  `reason: "no_candidates"`. Every outcome is recorded (none for a preview).
- Per participant and experiment (per API replica): one ranking in flight — an
  identical concurrent request shares the in-flight result, another one is
  `429 RATE_LIMITED` with `retry-after` — and at most 30 rankings per minute
  (`429` with `retry-after`).
- The Python request carries the researcher-imported interactions (newest
  25 000, read once per study version and cached serialized in the API
  process) followed by the participant's own events: the newest ones whose
  JSON fits 2 MiB (the database computes the running size and returns only
  those rows; metadata is at most 4 000 characters), trimmed further if the
  rest of the 8 MiB request leaves less room — a participant's history can
  never make the request oversized or unbounded in memory. Researcher source
  is loaded server-side only; `warnings` are generic (never researcher error
  text).

### Invitations
| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| POST | /research/experiments/:id/invitations/send | owner | `{ resendPending? = false }` (any other field → `400`; links always use `PUBLIC_APP_URL`; needs a confirmed email address: `403 EMAIL_NOT_VERIFIED`) → `{ deliveryConfigured, invitations: [{ email, status, inviteUrl?, error? }] }`. Answers without calling the email provider; delivery runs in the background. `409 INVITATION_QUOTA_EXCEEDED` when the emails this send would deliver exceed the researcher's daily cap (nothing is issued then) |
| GET | /research/experiments/:id/invitations | owner | `{ deliveryConfigured, invitations: [{ email, status, error, sentAt, acceptedAt, expiresAt }] }` (`error` a string, `""` when none; `sentAt`/`acceptedAt` ISO or `null`; `expiresAt` always an ISO string) — no tokens, no links |
| POST | /research/invitations/accept | participant | `{ token }` → `{ experimentId, participantId, code, studyName, participantLanguage }` (`participantLanguage`: the study's, so the invitation and study pages speak it). Unknown (including an email removed from the study's list: its invitation is deleted), expired or unpublished → `404`; signed in with another email → `403` |

`status` ∈ `queued | not_configured | sent | failed | accepted | expired`.
Accepted invitations are never modified. New emails get an invitation; an
unaccepted invitation is re-issued (token rotated) only when `resendPending` is
true, its last delivery `failed` or was `not_configured`, or it expired.
`inviteUrl` (`${PUBLIC_APP_URL}/participant/invite#<token>`, with
`?lang=<participantLanguage>` before the fragment when the study language is
not English, e.g. `/participant/invite?lang=fr#<token>`) appears only in the
send response for (re)issued invitations and in the email — the token lives in
the URL fragment and never reaches servers or logs; the language lets the
invitation and sign-in pages speak the study language before acceptance. Invitations expire `INVITATION_TTL_DAYS`
(default 30) after being issued. Removing an email from the experiment (a save
of `participantEmails`, allowed after data collection started) deletes its
invitation in the same save, and study access always requires a current
accepted invitation, so a removed invitee loses access at once. Email
identities are study-specific opaque participant IDs (keyed digests, see
[Participant identity](#participant-identity)); raw emails and tokens
never appear in participant or public-dataset responses. An invitee who
deletes their account ([Account](#account)) loses the invitation and leaves
the study's list: the owner's list shows one address less, and a later send
does not invite them again. The email of an accepted invitation is kept while
the invitation exists: list removal revokes access by address, and the owner's
invitation list shows it (the owner typed it; a hash of it would be reversible
from that same list).

Emails are sent from the platform (`EMAIL_FROM`) in the study's
`participantLanguage`, with a subject fixed per language that never names the
study — en "You're invited to a research study", fr "Invitation à participer à
une étude de recherche", nl "Uitnodiging voor een wetenschappelijk onderzoek",
de "Einladung zur Teilnahme an einer wissenschaftlichen Studie" — and a body
in the same language (plain text and HTML, `<div lang="…">`; the link also
carries the language). The only researcher-controlled text is the study name
(one line, ≤ 200 characters), quoted in the body with the language's
quotation marks (HTML-escaped) — no researcher display name
(`backend/src/modules/research/invitation-email.ts`).
Each researcher may hand at most `RESEARCH_MAX_INVITATION_EMAILS_PER_DAY`
(default 500) emails to the provider per UTC day (re-sends count; links
returned without delivery do not).

### Synthetic participants
| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| POST | /research/experiments/:id/synthetic-runs | owner | `{ openRouterApiKey?, replaceExistingResults? }` → `202 { status: "queued", estimatedCalls }`. Every precondition is checked before the run is claimed (`400 VALIDATION` with a precise message; duplicate persona ids and persona-run ids taken by imported participants are refused). Existing synthetic results without `replaceExistingResults: true` → `409 SYNTHETIC_RESULTS_EXIST`; a live run → `409 CONFLICT` |
| DELETE | /research/experiments/:id/synthetic-results | owner | `200 { deleted: { users, interactions, questionnaireResponses, syntheticLlmCalls, rankingEvents }, locked }` — deletes every synthetic result: the synthetic participant rows with their non-imported interactions and answers, all LLM audit rows and the synthetic ranking events (human participants, researcher imports and participant ranking events stay), resets the run state to `idle` and removes the persona runs from `participantCount`. `locked` tells whether the [structural lock](#structural-lock) still holds (other data). `409 SYNTHETIC_RUN_ACTIVE` while a run is queued or running (a run whose process died is reconciled as `failed` within minutes) |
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
a graceful shutdown ends active runs as `Interrupted: server shutdown`. While a
run is queued or running the experiment cannot be saved (`409
EXPERIMENT_LOCKED`).

Persona ids are unique (save-time `400`); persona run `r` of persona `p` is the
participant `synthetic-<persona id>-run-<r>` and is assigned the arm
`arms[(p + r) % arms.length]` (`p`, `r` 0-based), so personas and arms are
not confounded. `participantCount` counts the persona runs whose results were
committed, also when the run later failed. A replacement run deletes only
synthetic rows — participant rows with `source: "synthetic"` and their
non-imported interactions and answers (a persona run's rows are committed
together), the LLM audit rows and the synthetic ranking events — never
researcher imports, whatever their ids.

Synthetic runs write LLM decisions to the same normalized users, interactions,
and questionnaire tables as human runs, with the same answer encoding; their
interactions carry `source: "synthetic"` (participants' own are `runtime`).
Training studies make one feedback
request per selected video and require only the researcher-selected signals.
Recommender studies first present an algorithm-ranked slate to the LLM, record
its selected video (or `no_interesting_video`) and justification, and then
request the configured per-video feedback for the selected item. The four
prompts (`syntheticSystemPrompt`, `syntheticChoicePrompt`,
`syntheticDecisionPrompt`, `syntheticQuestionnairePrompt`) are templates: an
empty prompt uses the built-in default template; a non-empty one is validated
on save for a synthetic study (`400 VALIDATION` otherwise, e.g. plain
instructions without the template sections): required and allowed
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
an owner-only row, read with `GET …/tables/rankingEvents` (newest first,
paged; no longer part of `GET …/database`) and aggregated over all rows by
`GET …/ranking-summary` (counts per arm × source × outcome × reason, warnings,
time range — the dashboard summary): `{ id, experimentId,
participantId, algorithmId, outcome: "python" | "fallback", reason: "" |
"unavailable" | "unusable_result" | "capacity" | "stage_errors" |
"project_error" | "no_candidates", warnings, candidateCount, returnedCount,
latencyMs, source: "participant" | "synthetic", slateId, createdAt }` where
`warnings` is a JSON-encoded string array (`"[]"` when none; the candidate
drops and sampling of a participant ranking come first) and `slateId` is the
id returned to the participant (`""` for synthetic events).
`stage_errors` means a custom stage failed for some candidates
and its documented fail-open rule applied; `project_error` means a Python
project raised or returned invalid output (the owner's event carries
`[stage] message`, participants only see the generic fallback text);
`no_candidates` means nothing eligible was left to rank. Concurrent Python ranking is capped
per experiment and API replica (`RESEARCH_PYTHON_MAX_CONCURRENCY_PER_EXPERIMENT`,
default 2); a participant request that cannot get a slot within about one
second is served the dataset order with `reason: "capacity"`. Synthetic runs
wait instead of falling back. Participant and public-dataset responses never
include ranking events or LLM audit rows.

### Published algorithms and shared datasets
| Method | Path | Auth | Body → Returns / notes |
|---|---|---|---|
| GET | /research/published-algorithms | opt | `?limit=1–100 (50)&cursor=` → `{ items, nextCursor }` catalog summaries, newest first on the immutable `(createdAt, id)` (an update never moves a publication across pages); follow `nextCursor` until `null` (malformed cursor `400`) |
| GET | /research/published-algorithms/:id | opt | `?version` → `{ algorithm }` including full `source`, author, version, and SHA-256 `checksum` |
| POST | /research/published-algorithms | researcher | `{ id?, name, description?, source }` → publishes a new immutable version (needs a confirmed email address: `403 EMAIL_NOT_VERIFIED`, before the source is validated; source validated by the recommender first: invalid `400`, recommender unreachable `503 PYTHON_RECOMMENDER_UNAVAILABLE`) |
| DELETE | /research/published-algorithms/:id | owner | `204` — unpublishes; experiments keep their pinned snapshot |
| GET | /research/shared-datasets | researcher | `?limit&cursor` → `{ items: [{ id, name, ownerDisplayName, datasetName, videoFormat, participantCount, videoCount, userCount, interactionCount, algorithmCount, updatedAt, createdAt }], nextCursor }` — no study `code` (it is a participant credential) |
| GET | /research/shared-datasets/:id/database | researcher | `{ experiment, database: { experiment, videos, algorithms, feedbackQuestions }, counts: { videos, users, interactions, questionnaireResponses } }` — anonymized summary: no `researcherId`, `code: ""` in both experiment objects (the study code is a participant credential), videos without `metadataJson` and with `enrichmentError: ""` |
| GET | /research/shared-datasets/:id/tables/:table | researcher | `?limit=1–500 (100)&cursor=&source=` → `{ items, nextCursor, total }`, `table` ∈ `videos \| users \| interactions \| questionnaireResponses \| algorithms \| feedbackQuestions` (LLM calls and ranking events are never shared: `400`); `source` filters the interactions exactly like the owner tables endpoint; pages are bounded in bytes like the owner's, and a cursor of the owner's tables or of another dataset is `400` "Invalid cursor" (cursors seal raw ids: replayed elsewhere they would reveal them). Shared `users`, `interactions` and `questionnaireResponses` (without `source`) are ordered by a keyed hash of the raw id (secret, per experiment incarnation), never by the raw ids, so the order of the pseudonyms reveals nothing about the raw ids; exports follow the same order |
| GET | /research/shared-datasets/:id/export | researcher | `?format=csv\|json&table=&source=` → streamed attachment like the owner export (`filename="shared-<id>[-<table>][-<source>]-<YYYYMMDDTHHMMSSZ>.<ext>"`; anonymized rows; the whole-study JSON holds `meta` with `scope: "shared"`, `studyCode: ""` and no build information (`appVersion: ""`, `appCommit: ""`), the shared experiment, without `code`, and the shared tables; `source` as for the owner export) |

Shared rows are explicit allow-lists: participant ids, interaction ids, slate
ids (`recommendationSetId`) and questionnaire `submissionId`s are replaced by
stable keyed pseudonyms (`participant-<16 hex>` etc., HMAC over the study, its
incarnation and the raw id with a key derived from the server secret, identical
on every page and export; an experiment id deleted and created again gets new
pseudonyms, so recreating a shared study with guessed ids reveals nothing); users lose `externalId`, `profile`, `contactAgain`, `joinedAt`, `consentedAt` (the `consentTextHash` stays);
interactions lose `textFeedback` and `metadata`; free-text questionnaire
answers are blanked; video `metadataJson` and `enrichmentError` are blanked.
The shared experiment carries algorithm settings (quick-function source, never
project files) only when the owner shares the algorithm.

Experiments store immutable server-resolved snapshots of the catalog versions
they use; client-supplied source for a catalog algorithm is ignored.

## Sandbox executor service (Python projects)

Internal service configured with `EXECUTOR_URL` + `EXECUTOR_TOKEN` (bearer, ≥ 32
characters; only `/healthz` is unauthenticated). Only the API calls it. It runs
each project in a gVisor (`runsc`) container: no network, read-only image,
`/tmp` and `/work` as size-capped tmpfs, 1 CPU, 1 GB memory, 64 processes, no
capabilities, non-root. Before accepting work (and every 30 minutes) a canary
container must show gVisor's kernel signature, otherwise the executor refuses
to start (`runc` only with an explicit development flag, then reported as
`insecureRuntime: true`). Project files and data travel as JSON lines over the
container's stdin/stdout; each reply must echo its request's random nonce,
and any output while no call is in flight kills the sandbox. One warm sandbox
per `(tenantId, experimentId, projectHash, image, datasetVersion)` is kept for
10 minutes (at most 6 in total, at most 3 per researcher); the API's
`datasetVersion` is `<dataEpoch>:<syncVersion>` (the experiment row's
server-generated incarnation token and save counter), so an experiment id
created again after a delete never reuses a sandbox fitted on the previous
incarnation's data. A warm sandbox is never evicted while a request uses it; a
warm sandbox that died before its call is retried on a fresh one (`409
SANDBOX_COLD` when the request carries no `files`), never a `PROJECT_ERROR`.
Request bodies are admitted against the executor's body budget before they
are read: beyond it, and when all connection threads are busy, the answer is
`503 EXECUTOR_BUSY` + `Retry-After: 1`. Every sandbox (warm, validation,
build) takes its memory from one shared budget (`SANDBOX_MEMORY_BUDGET_MB`)
before it starts: idle warm sandboxes are evicted to make room, else a new
warm sandbox or a validation gets `503 EXECUTOR_BUSY` + `Retry-After: 2`
and a build waits in the background (executor/README.md).

Researcher contract (`sandbox/README.md`): `recommender.py` defines
`class Recommender` with `__init__()`, optional `fit(dataset)` (called once per
sandbox with `{ videos, interactions }`) and `rank(request)` (request
`{ participantId, algorithmId, limit, sourceVideoId?, candidates, interactions }`)
returning `{ videoId: score }` with finite scores; omitted candidates are
excluded. The `yeh` SDK in the base image offers feature helpers and the
platform's built-in filters.

| Method | Path | Notes |
|---|---|---|
| GET | /healthz, /readyz | `/healthz`: liveness, no token, `{ ok: true }`. `/readyz` (bearer token like every other route): readiness (`200`/`503` with the same body) reports the runtime, `insecureRuntime` (true unless the canary proved kernel isolation), `runtimeVerified`, bases, environment storage, warm sandboxes, pending builds, the sandbox memory budget and its use |
| GET | /bases | base environments and their packages |
| POST | /environments | `{ tenantId, baseId, requirements }` → `202 { buildId, imageTag, status: "building" }` or `200 … "ready"` for an existing content-addressed image; `507 ENV_STORAGE_FULL`; `503 EXECUTOR_BUSY` + `Retry-After` when 8 builds are pending in total or 1 for this researcher |
| GET | /environments/builds/:buildId | `{ status, imageTag, sizeBytes?, packages?, log, error?, durationMs?, cpuMs? }`; unknown build → `404` |
| GET, DELETE | /environments/images/:imageTag | image metadata / removal (also stops sandboxes using it) |
| POST | /projects/validate | `{ tenantId, imageTag, baseId, files, dataset, request }`: one-shot run on a sample → `{ valid, stage?, error?, traceback?, location?, ranking?, output, durationMs, cpuMs }` |
| POST | /rank | `{ tenantId, experimentId, projectHash, imageTag, baseId, datasetVersion, request, files?, dataset? }`: warm call; `409 SANDBOX_COLD` asks the API to resend with `files` + `dataset`; `422 PROJECT_ERROR { stage, message }`; `503 EXECUTOR_BUSY` (+ `Retry-After`; also when this researcher already has 2 executions in flight); `504 TIMEOUT`; `404 IMAGE_NOT_FOUND`; `503 BASE_NOT_READY`; `503 RUNTIME_UNVERIFIED` |
| DELETE | /sandboxes/:experimentId | stops that experiment's warm sandboxes (called on save, archive and delete) |

`tenantId` (required) is the researcher the work runs for — the experiment
owner for `/rank`, the validating or building researcher otherwise; the
executor caps executions, warm sandboxes and builds per researcher with it.

Environment builds run in a build sandbox whose only network path is an
allowlisting proxy to `pypi.org` and `files.pythonhosted.org`; pip installs
binary wheels only into a size-capped tmpfs, and the resulting layer (only the
packages not already in the base) becomes the image `yeh-env:<content hash>`.

## Python recommender service

The recommender is an internal HTTP service configured with `RECOMMENDER_URL`.
It is not called by browsers and binds to `127.0.0.1` unless `HOST` says
otherwise (the container sets `HOST=0.0.0.0` on an internal-only network). The
API sends only bounded candidate sets that are already eligible for the
endpoint, then filters and hydrates returned IDs itself.

Required service endpoints:
- `GET /healthz` → `{ ok: true }`
- `GET /readyz` → sandbox-aware readiness, memory budget, worker pool, dataset cache and bounded-concurrency status
- `POST /recommendations/home` and `POST /recommendations/related` — at most 2000 candidates (feed slots)
- `POST /filters/validate` for bounded `pre`, `algorithm`, and `post` Python methods (research slots)
- `POST /recommendations/experiment` for the complete research ranking pipeline (research slots)

Research and feed requests have separate concurrency slots; a full group
answers `503 RECOMMENDER_BUSY` with `Retry-After` (a research request first
waits up to `RESEARCH_QUEUE_TIMEOUT_SECONDS`, default 5 s). The same answer
comes from the accept loop when `MAX_CONNECTION_THREADS` connections are
already being served.

`/recommendations/experiment` carries no `interactions` list (a request that
does is a `400`). Instead: `tenantId` (required: the experiment owner's user
id) and `datasetKey` (the API sends `"<experimentId>:<dataEpoch>:<syncVersion>"`,
`dataEpoch` being a server-generated token of the experiment row that changes
whenever the row is created, so an id deleted and created again never reuses a
key) name the researcher-imported history, which the recommender caches per
`(tenantId, experimentId, datasetKey)` for at most
`RESEARCH_DATASET_CACHE_TTL_SECONDS` (1 h); `ownInteractions` are
the participant's own recent rows. When the key is not cached the answer is
`409 { error: { code: "DATASET_COLD" } }` and the API resends once with
`datasetInteractions` (the imported rows, oldest first, ≤ 25 000; with
`datasetPartial: true` — sent when the full history would exceed the 8 MB body
limit: the newest rows this ranking uses that fit the limit in bytes — they
are used once and not cached).
The pipeline sees the newest imported rows that fit beside the own rows
(25 000 in total), then the own rows.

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
- Text never contains U+0000: a NUL character anywhere in a path parameter,
  query string, JSON body or multipart text field is `400 VALIDATION` ("Text
  must not contain NUL (U+0000) characters"); PostgreSQL cannot store it.
- Rate limits: the key is the authenticated user (from a valid Bearer access
  token) and otherwise the client IP — an IPv4 address, or the /64 of an IPv6
  address (a client can use any address of its /64), the same at nginx and
  in the API. In-app limits are per API replica;
  `/auth/*` and the expensive research routes are additionally bounded
  globally at nginx (`limit_req`, `429`).
  - reads (default): 300/min · `/media/*`: 1200/min in its own bucket
  - `/auth/register`, `/auth/login`, `/auth/password`, `/auth/password/reset`: 10/min/IP · `/auth/email/verify`, `/auth/account-links/check`: 30/min/IP ·
    `/auth/password/forgot`: 10 per 15 min per IP · `/auth/email/verification`: 5 per 15 min per account (and at most
    3 links of a purpose per account and hour, see [Auth](#password-reset-and-email-confirmation)) · `/auth/refresh`: 300/min/IP
  - nginx (global, per client IP): register/login/password and the account-link routes 10/min (burst 5) ·
    refresh, `/auth/me`, logout together 300/min (burst 150), so a class
    behind one NAT address is not logged out by a `429` on refresh ·
    registration options 60/min
  - core mutations: 60/min/user · `POST /videos`: 10/hour/user · `POST /videos/:id/view`: 30/min/IP
  - administration (`/admin/*`, administrators only): reads 120/min · actions 30/min
  - account: `PATCH /account` and `POST /account/terms` 60/min · `GET /account/export` 5/hour ·
    `GET /account/deletion-preview` 30/min · `DELETE /account` 5/min per
    account, and 10/min per IP (burst 5) at nginx
  - research: validate 30/min · rank 120/min per user, and per participant and
    experiment one ranking in flight and 30/min · interactions 120/min ·
    questionnaire 10/min · assignment 30/min · PUT database 30/min · PATCH 60/min ·
    clear synthetic results 60/min · DELETE 30/min · enrich 30/min · tables and ranking summary 120/min · export 20/min · shared
    dataset summary/tables 60/min, export 10/min · YouTube playlist import 10/min · invitations send 5/hour
    (plus `RESEARCH_MAX_INVITATION_EMAILS_PER_DAY` emails per researcher and
    UTC day) · invitation accept 10/min · synthetic start 3/hour
  - `429 RATE_LIMITED` + `retry-after`.
- Client IP: Caddy (TLS overlay) sets `X-Forwarded-For` to the address it
  sees, ignoring any the client sent; nginx overwrites (never appends)
  `X-Forwarded-For` with the client address (after `NGINX_TRUSTED_PROXIES`
  real-IP resolution when configured — Caddy's network with the overlay) and
  passes `X-Forwarded-Proto` from that proxy only; Fastify trusts forwarded
  headers only from the proxy addresses listed in `TRUST_PROXY` (addresses
  and CIDR blocks; hop counts and `true` are refused at start).
- Status codes: validation `400 VALIDATION` · auth `401 UNAUTHORIZED` ·
  ownership/CSRF `403 FORBIDDEN` · uploads disabled on this server
  `403 UPLOADS_DISABLED` · account deletion with a wrong password
  `403 INVALID_PASSWORD` · a research action before the email confirmation
  `403 EMAIL_NOT_VERIFIED` · a change before accepting the Terms of Use in force `403 TERMS_NOT_ACCEPTED` · sign-in of a suspended account `403 ACCOUNT_SUSPENDED` · an unknown, used or expired account link
  `400 INVALID_TOKEN` · no email delivery `503 EMAIL_DELIVERY_UNAVAILABLE` · missing-or-private `404 NOT_FOUND` ·
  conflicts `409 CONFLICT` (plus `CODE_TAKEN`, `EXPERIMENT_LOCKED`,
  `SYNTHETIC_RESULTS_EXIST`, `SYNTHETIC_RUN_ACTIVE`, `ENVIRONMENT_QUOTA_EXCEEDED`,
  `ENVIRONMENT_IN_USE`, `COMPUTE_QUOTA_EXCEEDED`, `QUESTIONNAIRE_ALREADY_SUBMITTED`,
  `QUESTIONNAIRE_CHANGED`, `INVITATION_QUOTA_EXCEEDED`, `INTERACTION_CONFLICT`,
  `CONSENT_REQUIRED`, `CONSENT_CHANGED`, `TERMS_CHANGED`) · size/quota
  `413 PAYLOAD_TOO_LARGE` / `QUOTA_EXCEEDED` · rate `429 RATE_LIMITED` · search
  `400 SEARCH_TERMS_TOO_SHORT`, `503 SEARCH_TIMEOUT` · study save `503 SAVE_BUSY` ·
  study join `503 STUDY_BUSY` ·
  YouTube playlist import `400 YOUTUBE_KEY_INVALID`, `404 PLAYLIST_NOT_FOUND`,
  `429 YOUTUBE_QUOTA_EXCEEDED`, `503 YOUTUBE_UNAVAILABLE` ·
  media store `507 STORAGE_FULL` · executor `503 EXECUTOR_BUSY` /
  `RUNTIME_UNVERIFIED` / `EXECUTOR_UNAVAILABLE`, `507 ENV_STORAGE_FULL`.
