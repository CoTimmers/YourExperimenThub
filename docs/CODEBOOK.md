# Export codebook

This codebook describes every file the platform exports for a study: the
tables, every column, its type and values, what it means, where it comes from
and what shared datasets do to it. It is the reference for analysing the data
of a study run on YourExperimenThub. It describes **export format version 1**
(`meta.exportFormatVersion` in the study JSON export).

In a running installation this page is at `/guide/codebook`; the
[researcher guide](RESEARCHER-GUIDE.md) explains how studies are built and
run. A backend test fails when a column the exports emit is missing here, so
the tables below are complete.

**Contents**

- [Getting the data](#getting-the-data)
- [File formats](#file-formats)
- [Identifiers and how the tables join](#identifiers-and-how-the-tables-join)
- [Times](#times)
- [Where the data comes from](#where-the-data-comes-from)
- [Shared datasets](#shared-datasets)
- [Tables](#tables): [videos](#videos), [users](#users),
  [interactions](#interactions), [questionnaireResponses](#questionnaireresponses),
  [syntheticLlmCalls](#syntheticllmcalls), [rankingEvents](#rankingevents),
  [algorithms](#algorithms), [feedbackQuestions](#feedbackquestions)
- [The study object](#the-study-object)
- [The completion rule](#the-completion-rule)
- [Rankings, fallbacks and warnings](#rankings-fallbacks-and-warnings)
- [Known caveats](#known-caveats)

## Getting the data

In the researcher dashboard, open a study's database: **Export study JSON**
downloads the whole study, **Export table CSV** and **Export table JSON** the
table shown. The same exports exist in the API (the study owner's access
token): `GET /api/v1/research/experiments/<id>/export?format=json` (whole
study), `…&format=csv&table=<table>` or `…&format=json&table=<table>` (one
table), and for the interactions table `&source=imported|runtime|synthetic`
(one source, newest first). A shared dataset is exported from the shared
datasets page, or with `GET /api/v1/research/shared-datasets/<id>/export`
(same parameters).

File names say what and when, in UTC:

| Export | File name |
|---|---|
| One table | `<CODE>-<table>-<YYYYMMDDTHHMMSSZ>.csv` or `.json` |
| Interactions of one source | `<CODE>-interactions-<source>-<YYYYMMDDTHHMMSSZ>.csv` |
| Whole study | `<CODE>-<YYYYMMDDTHHMMSSZ>.json` |
| Shared dataset | `shared-<study id>-<table>-<YYYYMMDDTHHMMSSZ>.csv`, `shared-<study id>-<YYYYMMDDTHHMMSSZ>.json` |

`<CODE>` is the study code (a shared dataset never shows it: it lets anyone
join an open study). Keep the files: they are your copy of the data, and you
are responsible for storing, protecting and deleting them.

## File formats

### CSV

- UTF-8 with a byte order mark (so spreadsheets read accents correctly), one
  header line with the column names of the table below, lines ending with
  CRLF.
- RFC 4180 quoting: a cell containing a comma, a double quote, CR or LF is
  enclosed in double quotes and its double quotes are doubled.
- Every cell is text. An empty cell is an empty value (there is no `NULL`
  marker); booleans are `true` / `false`; numbers are plain decimals.
- **Formula neutralization.** A cell whose text starts with `=`, `+`, `-`,
  `@`, a TAB or a CR is written with a leading apostrophe (`'=SUM(A1)`,
  `'-3`), so a spreadsheet never runs it as a formula. Strip the apostrophe
  before analysis — only where it is followed by one of those six characters:

  ```python
  import pandas as pd
  df = pd.read_csv("CODE-interactions-20261001T120000Z.csv", dtype=str,
                   keep_default_na=False, encoding="utf-8-sig")
  df = df.replace(r"^'(?=[=+\-@\t\r])", "", regex=True)
  ```

  ```r
  df <- read.csv("CODE-interactions-20261001T120000Z.csv", colClasses = "character",
                 na.strings = character(0), fileEncoding = "UTF-8-BOM")
  df[] <- lapply(df, function(x) sub("^'(?=[=+@\t\r-])", "", x, perl = TRUE))
  ```

  The JSON exports are never altered this way: prefer them when exact text
  matters.

### JSON

- **One table** (`format=json&table=…`): an array of row objects with the
  keys of the table below, with JSON types: strings, numbers, booleans and
  `null` (only `answerValue`).
- **Whole study** (`format=json` without a table): one object,
  `{ "meta": {…}, "experiment": {…}, "tables": { "videos": […], "users": […], … } }`
  — `meta` below, `experiment` the [study object](#the-study-object), and
  `tables` every table of the study (a shared dataset: the six shared
  tables).
- Exports are streamed. A whole-study file ends with `}}`; a file cut short
  by a network error is not valid JSON — download it again.

### meta

The provenance block of the whole-study JSON export (CSV files and one-table
JSON files stay pure tables; their file name carries the code, the table and
the time).

| Key | Type | Values | Meaning |
|---|---|---|---|
| `format` | string | `yourexperimenthub-study-export` | What the file is. |
| `exportFormatVersion` | number | `1` | Version of this codebook's format; a change of columns or meanings increments it. |
| `scope` | string | `owner`, `shared` | The owner's export, or a shared dataset's (pseudonymized, see [Shared datasets](#shared-datasets)). |
| `generatedAt` | string | ISO 8601 UTC, milliseconds | When the export started (the time in the file name). |
| `studyId` | string | | The study's id (`experimentId` of every row). |
| `studyCode` | string | | The study code; `""` in a shared dataset. |
| `dataEpoch` | string | | The study's incarnation: a random token set when the study was created. A study deleted and created again with the same id has another one, and other pseudonyms. |
| `syncVersion` | number | | The study's save counter when exported: two exports with the same `dataEpoch` and `syncVersion` come from the same study definition (participants' rows may still differ). |
| `appVersion` | string | | Version of the platform's API that produced the file; `""` in a shared dataset's export. |
| `appCommit` | string | git commit or `""` | The source commit the server was built from, when the operator built it with `APP_COMMIT`; `""` in a shared dataset's export. |
| `codebook` | string | URL | This document in the installation that produced the file. |

## Identifiers and how the tables join

| Link | Columns |
|---|---|
| Study | `experimentId` of every row = `meta.studyId` = `experiment.id` |
| Participant | `users.userId` = `interactions.userId` = `questionnaireResponses.participantId` = `rankingEvents.participantId` = `syntheticLlmCalls.participantId` |
| Video | `videos.videoId` = `interactions.videoId` = each id of `interactions.recommendedVideoIds` = `syntheticLlmCalls.videoId` |
| Arm (algorithm) | `algorithms.algorithmId` = `users.algorithmId` = `interactions.algorithmId` = `rankingEvents.algorithmId` |
| Slate (one ranking shown) | `rankingEvents.slateId` = `interactions.recommendationSetId` of the impressions it produced |
| Synthetic slate | `interactions.recommendationSetId` = `syntheticLlmCalls.recommendationSetId` (`synthetic-slate-<uuid>`; their ranking events have `slateId` `""`) |
| Question | `feedbackQuestions.questionId` = `questionnaireResponses.questionId` |
| Questionnaire submission | `questionnaireResponses.submissionId` (one per participant) |
| Viewing of a video | `interactions.metadata.watchViewId` (one `watch_time` row per viewing) |
| Recruitment id | `users.externalId` (e.g. a Prolific PID); not in shared datasets |

**Participant ids** (`userId`) are assigned by the server, never chosen by a
participant:

| Form | Who |
|---|---|
| `p-` + 20 hex characters | A participant who joined an open study, and the study owner's own sessions (`source: owner`). A keyed digest of the study and the account: it cannot be derived from the account or the email. |
| `invite-` + hex characters | A participant who joined through an email invitation (a keyed digest of the study and the address). |
| The imported id | An imported participant (`source: imported`), claimed by typing it in a manual-assignment study. |
| `synthetic-<persona id>-run-<n>` | A synthetic persona run. |
| `anon-` + 24 hex characters | A participant who deleted their account and kept their contributions (`source: anonymized`). |

**Interaction ids** (`interactionId`) are unique within a study:
`impression-<32 hex>` (derived from participant, slate, video and position,
so an impression is stored once), `watch-<32 hex>` (derived from participant
and viewing, one row per viewing), `runtime-…` (other participant events),
`synthetic-<uuid>`, the imported id (or `imported-<row number>`), and
`anon-<32 hex>` for anonymized contributions.

## Times

- **Server times** — ISO 8601 in UTC with milliseconds,
  `2026-10-01T12:34:56.789Z`: `users.joinedAt` and `users.consentedAt` of
  participants who joined, `interactions.createdAt` of participant and
  synthetic events (when the server first stored the row),
  `questionnaireResponses.submittedAt`, `syntheticLlmCalls.createdAt`,
  `rankingEvents.createdAt`, `videos.enrichedAt`.
- **Participant clock** — `interactions.metadata.clientCreatedAt` (ISO 8601
  UTC from the participant's device when the event happened). Events are
  queued on the device and sent when the network allows: an event sent late
  has a later `createdAt` than its `clientCreatedAt`. Use `clientCreatedAt`
  to order a participant's events, `createdAt` for when the platform
  received them; the device clock may be wrong.
- **Imported values** — kept exactly as imported: `createdAt` of imported
  interactions, `joinedAt` of imported participants (whatever format the
  file used).
- **Provider values** — `videos.publishedAt` as the video's provider
  reported it (ISO 8601 for YouTube; the upload time for platform videos).

## Where the data comes from

Every interaction has a `source`:

| `interactions.source` | Rows |
|---|---|
| `imported` | The researcher's import (an interaction log, or the rows of a shared dataset the study was copied from). Never counted for completion. |
| `runtime` | Recorded by the participant pages while a human took part. |
| `synthetic` | Written by a synthetic persona run (an LLM). |

Participants (`users.source`): `imported` (the researcher's import),
`open` (joined an open study), `invited` (joined through an invitation),
`owner` (the study owner's own sessions outside preview: real rows, but the
researcher — exclude them from analyses), `synthetic` (a persona run) and
`anonymized` (contributions kept by a participant who deleted their
account). Ranking events: `participant` or `synthetic`. Arms
(`algorithms.source`): `baseline` (a built-in algorithm), `published` (a
version from the algorithm catalog) or `custom` (the researcher's own).

Previews by the owner record nothing.

## Shared datasets

A study published with **Share data** becomes a dataset other researchers of
this installation can read and copy. Its export holds six tables (`videos`,
`users`, `interactions`, `questionnaireResponses`, `algorithms`,
`feedbackQuestions`; never LLM calls or ranking events) and the shared study
object (no code, no completion URL, algorithm source only when the owner
shares the algorithm). The **Shared** column of each table says what changes:

- **Pseudonyms.** Participant ids, interaction ids, slate ids
  (`recommendationSetId`) and questionnaire `submissionId`s are replaced by
  `participant-<16 hex>`, `interaction-<16 hex>`, `slate-<16 hex>` and
  `submission-<16 hex>`: keyed digests, the same on every page and export of
  the dataset, so the tables still join.
- **Removed.** Recruitment ids (the `externalId` column is absent), profiles,
  the contact consent, join and consent times, written feedback, event
  metadata, free-text questionnaire answers, provider metadata and
  enrichment errors.
- **Order.** Users, interactions and questionnaire responses come in an
  order derived from a secret key, not from the original ids.

This is **pseudonymization, not anonymization**: times, arms, ratings and
watch times remain, and someone who knows the original data could recognise
rows. Using a shared dataset to identify anyone is forbidden by the Terms of
Use.

## Tables

The **Type** is the JSON type; in CSV every value is text. **Shared** says
what a shared dataset shows.

### videos

The study's videos, one row per video, in dataset order (`position`).

| Column | Type | Values | Meaning | Shared |
|---|---|---|---|---|
| `experimentId` | string | | The study. | as is |
| `videoId` | string | YouTube id (11 characters), `direct:<url>`, platform video id, imported id | The study's id of the video, used by every other table. `platform-feed` is a placeholder row of a study copied from a shared dataset (not a video). | as is |
| `source` | string | `youtube`, `directUrl`, `platform` | Where the video plays from: an embedded YouTube video (privacy-enhanced mode), a direct MP4/WebM URL, or a video hosted on this platform. | as is |
| `sourceId` | string | | The provider's id: the YouTube id, the direct URL, the platform video id. | as is |
| `title` | string | | Title: imported, else from enrichment; for a platform video a copy of its title, blank while the video is deleted or private. | as is |
| `url` | string | URL or path | What the study plays: the YouTube embed URL, the media URL, or `/watch/<id>`. | as is |
| `providerUrl` | string | URL | The video's page at its provider (the reference the researcher entered, or the watch URL found by enrichment). | as is |
| `thumbnailUrl` | string | URL | Preview image. | as is |
| `description` | string | | Description (enrichment; platform videos: their description). | as is |
| `channelTitle` | string | | Channel name (enrichment; platform videos: the owner's display name). | as is |
| `publishedAt` | string | ISO 8601, `""` | Publication time reported by the provider (platform: upload time). | as is |
| `durationSeconds` | number | integer ≥ 0 | Duration; `0` = unknown. It caps the watch requirement of the [completion rule](#the-completion-rule). | as is |
| `viewCount` | string | decimal, `""` | Views reported by the provider when the video was enriched (a snapshot, not live). | as is |
| `likeCount` | string | decimal, `""` | Likes, same snapshot. | as is |
| `commentCount` | string | decimal, `""` | Comments, same snapshot. | as is |
| `tags` | string | `a\|b\|c` | Tags, `\|`-separated (enrichment), or as imported. | as is |
| `metadataJson` | string | JSON text, `""` | The provider's raw metadata kept by enrichment (YouTube Data API parts or oEmbed). | `""` |
| `enrichmentStatus` | string | `pending`, `enriching`, `complete`, `partial`, `skipped`, `error` | Metadata lookup state: `partial` = public fields only (no YouTube key), `skipped` = nothing to look up (direct URLs, the placeholder row) or the video is unplayable. | as is |
| `enrichedAt` | string | ISO 8601 UTC, `""` | When the metadata was last looked up. | as is |
| `enrichmentError` | string | | Why the last lookup failed. | `""` |
| `datasetName` | string | | The dataset name the researcher gave. | as is |
| `position` | number | 1, 2, … | Dataset order; the order of fixed sequences and the default candidate order. | as is |
| `playable` | boolean | | `false` when the server knows the video cannot play (unsupported source, a deleted or private platform video). Unplayable videos are never offered. | as is |
| `inDataset` | boolean | | `false` for a video in the study only because the warm-up or training list names it. | as is |

### users

The participants: one row per participant id. Synthetic personas and the
researcher's imported participants are rows too (see `source`).

| Column | Type | Values | Meaning | Shared |
|---|---|---|---|---|
| `experimentId` | string | | The study. | as is |
| `userId` | string | see [participant ids](#identifiers-and-how-the-tables-join) | The participant id. | pseudonym |
| `externalId` | string | | The recruitment id the participant came with (`?PROLIFIC_PID=`, `?participant=`, `?pid=` of the study link, or typed), `""` without one. | column absent |
| `source` | string | `imported`, `open`, `invited`, `owner`, `synthetic`, `anonymized` | How the row came to be ([provenance](#where-the-data-comes-from)). | as is |
| `profile` | string | | Imported participants: the imported profile text. Synthetic: `<persona name>: <description>`. Participants who joined: `""`. | `""` |
| `contactAgain` | boolean | | The account's "may contact me again for similar studies" consent when it joined; `false` once withdrawn in the account settings. | `false` |
| `algorithmId` | string | an arm id | The arm assigned. | as is |
| `assignmentSource` | string | `roundRobin`, `single`, `manual`, `unassigned` | How the arm was chosen: rotation over the arms, the only arm, the researcher's import (manual assignment), not assigned yet (an imported participant nobody claimed). | as is |
| `joinedAt` | string | ISO 8601 UTC, `""` | First join (server time); imported participants: as imported; synthetic: when the persona run's results were stored. | `""` |
| `consentedAt` | string | ISO 8601 UTC, `""` | When the participant agreed to the study's consent text (the join); `""` without a consent step, for synthetic and unclaimed imported rows. | `""` |
| `consentTextHash` | string | 64 hex, `""` | SHA-256 of the consent text agreed to; equals `experiment.consentTextHash`. | as is |
| `skippedVideoCount` | number | integer ≥ 0 | Distinct study videos the participant reported as unplayable (`video_unavailable`), computed when exported. Use it to exclude participants who could not play many videos. | as is |

### interactions

Everything participants did (and what was imported or simulated), one row
per event. Fields that do not apply to an event are `""`.

| Column | Type | Values | Meaning | Shared |
|---|---|---|---|---|
| `experimentId` | string | | The study. | as is |
| `interactionId` | string | see [interaction ids](#identifiers-and-how-the-tables-join) | Unique id of the event. | pseudonym |
| `userId` | string | | The participant. | pseudonym |
| `videoId` | string | a video id, `""` | The video the event is about; `""` for slate-level synthetic events. | as is |
| `eventType` | string | see [event types](#event-types) | What happened. Imported rows keep any type the file had. | as is |
| `rating` | string | `1`–`5` | The rating given (`rating` events). | as is |
| `liked` | string | `true`, `false` | `like_dislike` events: `true` = “Relevant”, `false` = “Not relevant” in the participant pages (a like or dislike in synthetic and imported rows). | as is |
| `watchTimeMs` | string | decimal milliseconds | Cumulative attentive watch time of one viewing (`watch_time` events). | as is |
| `algorithmId` | string | an arm id | The participant's arm when the event happened. | as is |
| `rank` | string | 1, 2, … | Position of the video in the slate shown (impressions, choices). | as is |
| `recommendationSetId` | string | | The slate: the ranking event's `slateId`; for the fixed sequences of participants the phase (`warmup`, `collection`); synthetic slates `synthetic-slate-<uuid>`. | pseudonym |
| `recommendedVideoIds` | string | `id\|id\|…` | The videos of the slate in the order shown (impressions). | as is |
| `recommendationLatencyMs` | string | decimal milliseconds | Ranking time of the slate (synthetic and imported rows; `""` for participant events). | as is |
| `textFeedback` | string | | Written feedback (`text_feedback` events). | `""` |
| `createdAt` | string | ISO 8601 UTC | Server time the row was first stored ([Times](#times)); imported rows: as imported. | as is |
| `source` | string | `imported`, `runtime`, `synthetic` | [Provenance](#where-the-data-comes-from). | as is |
| `metadata` | string | JSON text, `""` | Event details, see [metadata keys](#metadata-keys). | `""` |

#### Event types

| `eventType` | Source | Recorded when | Columns used |
|---|---|---|---|
| `impression` | runtime | A video of a slate is shown: once per (slate, video, position) — revisits and reloads are not recorded again. In a sequence (long or short videos) each video shown is one row; on a platform watch page, `metadata.role` is `watched` (the video in the slate it was picked from) or `related_list` (one row for the related list shown next to it; `videoId` = the watched video, `rank` empty). Fixed sequences use the phase as `recommendationSetId`. | `videoId`, `rank`, `recommendationSetId`, `recommendedVideoIds` |
| `watch_time` | runtime, synthetic | Watch time of one viewing, reported when the watch requirement is reached, when the page is hidden and when the viewing ends; **one row per viewing**, holding the largest report (`metadata.watchViewId`, `metadata.watchCheckpoint` of that report). Only attentive playback counts (visible page, playing). | `watchTimeMs` |
| `rating` | runtime, synthetic | A rating, one row per answer (a changed rating is a new row). | `rating` |
| `like_dislike` | runtime, synthetic | A like or dislike, one row per answer. | `liked`, `metadata.reaction` |
| `text_feedback` | runtime, synthetic | Written feedback, one row per answer. | `textFeedback` |
| `click` | runtime, synthetic | Participants: "select this video" of the click feedback (`metadata.action: selected_video`). Synthetic: the persona chose the video (`metadata.clicked: true`). | `rank` (synthetic choice) |
| `video_unavailable` | runtime | The participant could not play the video (removed, private, blocked); `metadata.availabilityReason`. The video is then skipped for them ([completion rule](#the-completion-rule)). | |
| `recommendation_choice` | synthetic | The persona chose a video from the slate (studies without click feedback). | `rank`, `recommendationSetId`, `recommendedVideoIds` |
| `click_skipped` | synthetic | The persona did not click the video (click feedback). | |
| `no_interesting_video` | synthetic | The persona rejected the whole slate; a new slate follows. | `recommendationSetId`, `recommendedVideoIds` |
| `session_ended_no_interest` | synthetic | The persona rejected too many slates; its session ended. | |
| any other | imported | As imported (rows of an interaction log). | |

Ratings are 1–5. Several answers to the same question for the same video
are all kept (in `createdAt` order); the last one is the final answer.

#### Metadata keys

`metadata` is a JSON object (as text). Participant events carry the keys
below when they apply; imported rows carry the extra columns of the import
file (and `importedMetadata` when that column held something else than a
JSON object); synthetic rows carry the persona keys.

| Key | Events | Meaning |
|---|---|---|
| `clientCreatedAt` | participant events | Device time of the event (ISO 8601 UTC). |
| `assignmentMode`, `assignmentSource` | participant events | The study's assignment mode (`roundRobin`, `manual`) and how this participant's arm was chosen. |
| `phase` | most | `warmup` (warm-up videos), `collection` (a training-data study's videos; `training` in synthetic rows) or `recommendation`. |
| `format` | most | `long` or `short` video interface. |
| `source`, `sourceId`, `title` | most | The video's source, provider id and title when shown (a title is cut to 300 characters). |
| `feedbackType` | feedback events | The configured feedback type answered: `rating`, `likeDislike`, `text`, `clicks`, `implicit` (watch time). |
| `reaction` | `like_dislike` | `like` or `dislike`. |
| `action` | `click` | `selected_video`. |
| `role`, `sourceVideoId` | impressions on a watch page | `watched` or `related_list`; the watched video for a related list. |
| `studyPosition`, `studyTotal`, `selection`, `warmupPosition`, `warmupTotal` | fixed sequences | Position in the warm-up or training sequence, its length, and `random` / `predefined` selection. |
| `watchViewId`, `watchCheckpoint`, `mediaDurationMs` | `watch_time` | The viewing; which report the row holds (`threshold`, `hidden`, `final`); the duration (ms) the page used to cap the requirement. |
| `availabilityReason` | `video_unavailable` | Why the player could not play it. |
| `personaId`, `personaName`, `personaRun`, `synthetic`, `rationale`, `justification`, `choiceJustification`, `selectedVideoId`, `refreshCount`, `clicked`, `terminal`, `syntheticDecisionLatencyMs` | synthetic | The persona run and the model's stated reasons (audit only: never fed back into the simulation). |

### questionnaireResponses

The end-of-study questionnaire: one row per participant and question,
stored once (a participant submits once).

| Column | Type | Values | Meaning | Shared |
|---|---|---|---|---|
| `experimentId` | string | | The study. | as is |
| `participantId` | string | | The participant (`users.userId`). | pseudonym |
| `questionId` | string | | The question (`feedbackQuestions.questionId`). | as is |
| `questionText` | string | | The question's wording when answered (wording may change after collection started; ids and types cannot). | as is |
| `questionType` | string | `text`, `agreement`, `likert` | The question type. | as is |
| `answerText` | string | | `text`: the answer. `agreement`: the label (`Strongly disagree`, `Disagree`, `Neither agree nor disagree`, `Agree`, `Strongly agree`). `likert`: the number. | `""` for `text` questions |
| `answerValue` | number or null | 1–5, `null` | Scale questions: 1 (strongly disagree) … 5 (strongly agree); `null` for text questions (empty cell in CSV). | as is |
| `submissionId` | string | | The submission the answer belongs to (one per participant). | pseudonym |
| `submittedAt` | string | ISO 8601 UTC | When the server stored the submission. | as is |

### syntheticLlmCalls

Synthetic studies only: one row per model call, written when the call starts
and updated when it ends — the complete audit trail of a persona run. Never
in shared datasets.

| Column | Type | Values | Meaning |
|---|---|---|---|
| `experimentId` | string | | The study. |
| `callId` | string | | Unique id of the call. |
| `participantId` | string | `synthetic-<persona>-run-<n>` | The persona run (`users.userId`). |
| `personaId` | string | | The persona. |
| `personaName` | string | | Its name at the time. |
| `personaRun` | number | 1, 2, … | Run number of the persona. |
| `callType` | string | `video_feedback`, `recommendation_choice`, `questionnaire` | What the model was asked. |
| `phase` | string | `training`, `warmup`, `recommendation`, `questionnaire` | Study phase. |
| `sequence` | number | | Order of the call within the persona run. |
| `attempt` | number | 1, 2 | Attempt (2 = the corrective retry after an out-of-slate choice). |
| `videoId` | string | | The video the call is about, `""` for slate choices and questionnaires. |
| `recommendationSetId` | string | `synthetic-slate-<uuid>`, `""` | The slate the persona chose from. |
| `model` | string | | The OpenRouter model id. |
| `systemPrompt` | string | | The exact system prompt sent. |
| `userPrompt` | string | | The exact user prompt sent. |
| `rawAnswer` | string | | The model's answer, untouched. |
| `parsedAnswer` | string | JSON text, `""` | The validated answer used. |
| `status` | string | `running`, `completed`, `repaired`, `invalid`, `failed` | `repaired` = only comments or trailing commas were removed; `invalid` = the answer broke the expected format; `failed` = provider error. |
| `error` | string | | Validation or provider error. |
| `latencyMs` | number | | Time the call took. |
| `resultStatus` | string | `pending`, `persisted`, `discarded` | Whether the persona run's results were stored (`persisted`) or thrown away because the run failed (`discarded`). |
| `createdAt` | string | ISO 8601 UTC | When the call started. |

### rankingEvents

One row per ranking the platform computed for a participant or a persona
(previews are not recorded): which arm ranked, whether the configured
algorithm produced the order or a fallback did, and why. Never in shared
datasets. The dashboard's **Ranking outcomes** panel summarises them.

| Column | Type | Values | Meaning |
|---|---|---|---|
| `id` | string | | Unique id of the event. |
| `experimentId` | string | | The study. |
| `participantId` | string | | The participant or persona run. |
| `algorithmId` | string | | The arm that ranked. |
| `outcome` | string | `python`, `fallback` | `python`: the configured pipeline produced the order. `fallback`: it did not (see `reason`); participants were shown the dataset order. |
| `reason` | string | `""`, `unavailable`, `unusable_result`, `capacity`, `stage_errors`, `project_error`, `no_candidates` | See [Rankings, fallbacks and warnings](#rankings-fallbacks-and-warnings). |
| `warnings` | string | JSON array of strings | Diagnostics (dropped candidates, sampling, custom-stage errors), `[]` when none. |
| `candidateCount` | number | | Candidates sent to the ranking (after the platform's eligibility rules). |
| `returnedCount` | number | | Videos returned. |
| `latencyMs` | number | | Ranking time. |
| `source` | string | `participant`, `synthetic` | Who asked. |
| `slateId` | string | uuid, `""` | The slate shown; impressions of it carry it as `recommendationSetId` (`""` for synthetic events). |
| `createdAt` | string | ISO 8601 UTC | When the ranking was recorded. |

### algorithms

The study's arms, derived from its configuration.

| Column | Type | Values | Meaning | Shared |
|---|---|---|---|---|
| `experimentId` | string | | The study. | as is |
| `algorithmId` | string | `popularity`, `recency`, `content-tags`, `item-knn`, `epsilon-greedy`, `python-http`, `published:<id>`, the custom algorithm's name, `data-collection` | The arm id used in every other table. | as is |
| `label` | string | | Readable name (`<name> v<version>` for a catalog version). | as is |
| `source` | string | `baseline`, `published`, `custom` | Built-in, catalog version, or the researcher's own algorithm. | as is |
| `shared` | boolean | | The owner shares the algorithm with the dataset (catalog versions are always public). | as is |
| `trainBeforeStart` | boolean | | The study asks participants for warm-up interactions before recommending. | as is |
| `warmupInteractions` | number | | Warm-up interactions asked for. | as is |

### feedbackQuestions

The end-of-study questionnaire's questions, in order.

| Column | Type | Values | Meaning | Shared |
|---|---|---|---|---|
| `experimentId` | string | | The study. | as is |
| `questionId` | string | | The question id (`questionnaireResponses.questionId`). | as is |
| `text` | string | | The current wording. | as is |
| `type` | string | `text`, `agreement`, `likert` | Free text, or a 1–5 scale. | as is |
| `position` | number | 1, 2, … | Order shown. | as is |

## The study object

`experiment` of the whole-study JSON is the study's complete definition as
saved by the builder. The fields that matter most for analysis:

- `id`, `code`, `name`, `status` (`draft`, `published`, `archived`),
  `createdAt`, `updatedAt`, `syncVersion`;
- `experimentPurpose` (`recommender`, `training`), `participantMode`
  (`openCode`, `emailInvites`, `synthetic`), `algorithmAssignmentMode`
  (`roundRobin`, `manual`), `participantLanguage` (`en`, `fr`, `nl`, `de`),
  `videoFormat` (`long`, `short`), `datasetMode`;
- the arms: `algorithms` (built-ins), `publishedAlgorithms` (catalog
  versions with their source and checksum), `customAlgorithmName`,
  `customAlgorithmMode` (`function`, `project`), `customAlgorithmCode`,
  `customProjectFiles`, the filters (`preFilterMethods`, `postFilterMethods`,
  `customPreFilterCode`, `customPostFilterCode`) — the exact code that ranked;
- the flow: `feedbackTypes` (`rating`, `likeDislike`, `text`, `clicks`,
  `implicit`), `interactionDepth` (videos per participant),
  `recommendationLimit` (videos per slate), `warmupVideoIds`,
  `warmupMinWatchSeconds`, `trainingVideoSelection`, `trainingVideoIds`,
  `endFormEnabled`, `questions`;
- `consentText` and its `consentTextHash`, `participantInstructions`,
  `completionUrl`;
- the raw imports (`videoIds`, `interactions`, `metadata`, `userIds`) and,
  for synthetic studies, the personas and prompts.

A shared dataset's study object omits the code, the completion URL, the
participant emails, the prompts and personas, and the algorithm code unless
the owner shares the algorithm.

## The completion rule

The server decides when a video counts as completed for a participant, and
the participant pages ask for the same steps:

- A video is completed once its **required step** is recorded: every
  configured feedback type (`rating` with 1–5, `like_dislike` with
  true/false, non-blank `text_feedback`, a `click`) and, for `implicit`, a
  `watch_time` of at least 1.5 seconds. Without any feedback type, the watch
  requirement alone.
- **Warm-up videos** additionally require `warmupMinWatchSeconds` of
  watching (or 1.5 s when longer).
- A watch requirement is capped by the video's duration: at most
  max(90 % of the duration, duration − 1 s), never below 0.25 s. The
  duration is `videos.durationSeconds` when set, else
  `metadata.mediaDurationMs` of the event.
- Impressions and `video_unavailable` never complete a video; imported rows
  never count.
- **Skips.** A video the participant reported unavailable is skipped for
  them and never offered again. The video phase ends once the participant
  completed `interactionDepth` videos (at least one); the target is lowered
  only when nothing else is left to complete, and at most
  max(1, ⌊interactionDepth / 4⌋) skips count toward it.
- The study is complete for a participant when the video phase is complete
  and the questionnaire is submitted (or there is none). Participants then
  see the completion screen and, if set, are sent to the completion URL.

## Rankings, fallbacks and warnings

Every ranking for a participant or persona is a `rankingEvents` row. A
participant always gets a list of videos; when the configured algorithm
could not produce it, the platform shows the dataset order and records:

| `reason` | Meaning |
|---|---|
| `""` | No problem (`outcome: python`). |
| `stage_errors` | A custom pre-filter, algorithm or post-filter failed for some candidates and its fail-safe applied: a failing pre-filter keeps the candidate, a failing algorithm uses the popularity score, a failing post-filter keeps the previous score (`outcome` stays `python`; `warnings` names the stage). |
| `unavailable` | The ranking service (or the Python project executor) could not be reached in time. |
| `unusable_result` | The ranking service answered something unusable. |
| `capacity` | Too many rankings of this study at once: the dataset order was served. |
| `project_error` | The researcher's Python project raised an error or returned an invalid mapping (`warnings` holds `[stage] message`). |
| `no_candidates` | Nothing eligible was left to rank (the participant completed or skipped every video). |

Impressions shown from a fallback carry the slate id of their ranking event:
join on `recommendationSetId` = `slateId` to exclude or compare them.
`warnings` also notes candidates the request named that are not playable
members of the study (dropped) and the deterministic sample of 500 drawn
when more candidates were eligible.

## Known caveats

- **Watch time is cumulative per viewing.** A viewing is one row whose
  `watchTimeMs` is its largest report; a participant who opens the same
  video twice has two rows (two `watchViewId`s). Sum them for total watch
  time; take the maximum for the longest viewing.
- **Arrival order is not event order.** Events recorded offline arrive later;
  order a participant's events with `metadata.clientCreatedAt`.
- **Impressions are deduplicated** per participant, slate, video and
  position: revisiting the same slate records nothing new.
- **Numbers in text columns.** `rating`, `liked`, `watchTimeMs`, `rank`,
  `recommendationLatencyMs` and the video counts are text (also in JSON):
  convert them, treating `""` as missing.
- **Exports are not snapshots.** A whole-study export reads the tables one
  after the other while the study may still be running: rows created
  meanwhile can appear in a later table and not in an earlier one. Export
  after data collection ended (unpublish or archive the study) for a
  consistent file.
- **Owner rows.** Rows with `users.source = owner` are the researcher's own
  sessions outside preview.
- **Withdrawn and anonymized participants.** A participant who deleted their
  account either withdrew (their rows are gone) or kept their contributions
  under new `anon-` ids without recruitment id, profile or contact consent.
  An earlier export may still hold the old rows: apply withdrawals to your
  copies.
- **Platform videos** that their owner deleted or made private keep their
  row, without title, description, tags, thumbnail and channel, and
  `playable` is false while they stay so.
- **Video metadata is a snapshot** of the provider at enrichment time.
- **CSV apostrophes.** Strip the formula-neutralization apostrophe as shown
  in [CSV](#csv) — values such as `-1` are otherwise read as text `'-1`.
- **Synthetic data is not human data.** Keep `source` in every analysis.
