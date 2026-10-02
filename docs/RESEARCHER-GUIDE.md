# Researcher guide

This guide explains how to run a study on YourExperimenThub: an online
experiment in which participants watch videos in a familiar YouTube-like
interface while recommendation algorithms — yours or built-in ones — decide
what they see, and the platform records what they do. It is written for
researchers; the [export codebook](CODEBOOK.md) describes the data you get.

In a running installation this guide is at `/guide`. Some features depend on
how the operator set the platform up (video uploads, email, Python
projects); the guide says when.

**Contents**

- [Quick start](#quick-start)
- [Your account](#your-account)
- [Building a study](#building-a-study): [study](#1-study),
  [data](#2-data), [recommender](#3-recommender),
  [participants](#4-participants), [participant flow](#5-participant-flow),
  [review](#6-review-and-publish)
- [Videos: where they come from](#videos-where-they-come-from)
- [Arms and algorithms](#arms-and-algorithms)
- [Quick Python functions](#quick-python-functions)
- [Python projects](#python-projects)
- [Recruiting participants](#recruiting-participants)
- [Consent and data protection](#consent-and-data-protection)
- [Previewing a study](#previewing-a-study)
- [Publishing and the structural lock](#publishing-and-the-structural-lock)
- [The dashboard](#the-dashboard)
- [Exporting data](#exporting-data)
- [Synthetic participants](#synthetic-participants)
- [Sharing datasets and algorithms](#sharing-datasets-and-algorithms)
- [Quotas and limits](#quotas-and-limits)
- [Troubleshooting and FAQ](#troubleshooting-and-faq)

## Quick start

1. Create a **researcher** account and confirm your email address with the
   link you receive.
2. In the researcher dashboard, choose **Create new experiment**.
3. **Study**: name the study, keep the generated participant code, choose the
   purpose (evaluate recommenders or collect training data), the video
   interface (long or short videos), the participants' language, and write
   your instructions and your informed-consent text.
4. **Data**: add videos — YouTube ids or URLs, direct MP4/WebM URLs, videos
   hosted on this platform, a shared dataset, or an interaction log.
5. **Recommender**: pick one or more arms (built-in algorithms, catalog
   versions, your own Python), and optional filters.
6. **Participants**: open enrollment by study code, email invitations, or
   synthetic personas.
7. **Participant flow**: feedback to collect, videos per participant,
   optional warm-up, end questionnaire and completion URL.
8. **Review**, save, then **Preview** the study as a participant would see
   it (nothing is recorded).
9. Publish it and send participants the link
   `https://<this site>/experiment/<CODE>` (with
   `?PROLIFIC_PID={{%PROLIFIC_PID%}}` for Prolific).
10. Follow progress in the dashboard, then export the data and analyse it
    with the [codebook](CODEBOOK.md).

## Your account

- **Registration.** Choose *Researcher* on the registration page. The
  operator may require an access code (ask them for it) or may have closed
  researcher registration. You accept the platform's
  [Terms of Use](/terms) and confirm that you read the [privacy
  notice](/privacy).
- **Email confirmation.** A link is emailed to you; open it to confirm your
  address. Until then you cannot create or publish studies, send
  invitations, upload videos, build Python environments or publish
  algorithms (a banner reminds
  you; "Send a new link" resends it). Editing, exporting and deleting always
  work. When the server sends no email, the operator can confirm your
  address or give you a link.
- **Forgotten password.** "Forgot your password?" on the sign-in page emails a
  link valid for one hour. Every password change is confirmed by email: if
  you did not make it, reset your password at once and tell the operator.
- **New Terms of Use.** When the operator publishes a new version of the
  terms, you are asked to accept it before you can change anything; reading,
  downloading and deleting your data stay possible.
- **Your data and deleting your account.** Account and privacy → *Download my
  data*, or *Delete my account*. Deleting a researcher account deletes your
  studies with all their data, your uploads, environments and published
  algorithms; copies other researchers made of your shared datasets stay.
  Export what you need first.

Participants have their own accounts (email and password only; the platform
gives them a neutral name). A researcher account cannot take part in
studies, and a participant account cannot build them.

## Building a study

The builder (**Create new experiment**, or *Edit* in the dashboard) has six
steps. **Save draft** stores the study on the server at any time; the server
copy is authoritative, and if the study was changed elsewhere meanwhile you
are told instead of overwriting it.

### 1. Study

- **Experiment name** — shown to participants.
- **Participant code** — the study code participants enter or find in their
  link (letters, digits, `-`, `_`; stored in capitals). Anyone with the code
  of a published open study can join it.
- **Study purpose** — *Evaluate recommender systems* (participants get
  ranked recommendations from the arms) or *Collect algorithm training data*
  (participants give feedback on a fixed or random selection of videos; no
  ranking).
- **Video interface** — *Long videos* (a classic watch page with related
  videos) or *Short videos* (a vertical, swipe-style feed).
- **Participant interface language** — English, French, Dutch or German. All
  the platform's participant-facing texts (buttons, consent step, sign-in
  pages reached from the study link, completion screen) use it. Write your
  own texts — instructions, consent, questions — in the same language.
- **Participant instructions** (optional) — shown once before the videos.
- **Informed consent** (optional, strongly recommended) — see [Consent and
  data protection](#consent-and-data-protection).

### 2. Data

Choose where the study's videos come from (details in [Videos: where they
come from](#videos-where-they-come-from)): *Choose existing dataset* (a
shared dataset), *Videos on this platform*, *Import video IDs* (typed, from
a CSV, or [from a YouTube playlist](#import-a-youtube-playlist)), or *Import
users, videos, and feedback* (an interaction log). The dataset name is
yours; it is stored with every video row.

### 3. Recommender

Recommender studies only. Choose the **arms** — the algorithms participants
are split across — and optional **pre-filters** (remove candidates before
scoring) and **post-filters** (re-rank the scored list). See [Arms and
algorithms](#arms-and-algorithms). With several arms, participants are
assigned *round-robin* (in turn) unless you choose *manual* assignment (each
participant's arm comes from your import, see [Participants](#4-participants)).

### 4. Participants

- **Open enrollment by study code** — anyone with the code or the link joins
  with a participant account. Optionally import *preassigned participant
  IDs* (`participant_id,algorithm_id` lines) for manual arm assignment.
- **Verified email invitations** — list up to 250 addresses. On publication
  each receives a personal link that only works for an account with that
  address. Without email delivery on the server the links are shown to you
  once, to send yourself.
- **LLM-driven synthetic personas** — no humans: see [Synthetic
  participants](#synthetic-participants).

How recruitment ids are recorded is in [Recruiting
participants](#recruiting-participants).

### 5. Participant flow

- **Mandatory warmup phase** (recommender studies) — an ordered list of video
  ids every participant watches first (to learn initial preferences), with a
  minimum watch time per video. Warm-up feedback counts as the participant's
  history for the algorithms.
- **Feedback** — what participants give for each video: *Rating scale*
  (1–5), *Like / dislike* (shown as “Relevant” / “Not relevant”), *Text
  feedback*, *Watch time* (at least 1.5 seconds of attentive watching;
  watch time is always recorded when selected), *Clicks and impressions*
  (a “Select this video” choice). Each selected type is required before a
  participant can move on.
- **Videos per participant** — how many videos a participant must complete;
  **Recommendations shown** — the size of each recommendation slate.
- For training-data studies: **random** videos (each participant gets a
  stable random sample of the dataset) or **predefined** videos (the same
  list, in order, for everyone).
- **End feedback form** — questions after the videos: free text,
  *Strongly disagree … Strongly agree*, or a 1–5 Likert scale.
- **End of the study** — an optional **completion URL** (see [Recruiting
  participants](#recruiting-participants)).
- **Share data after completion** — publish the study's data as a
  pseudonymized dataset for other researchers (see [Sharing datasets and
  algorithms](#sharing-datasets-and-algorithms)).

When is a video "done"? Once every required feedback step for it is
recorded — the exact [completion rule](CODEBOOK.md#the-completion-rule) is in
the codebook. A participant's study ends when they completed the videos per
participant and answered the questionnaire.

### 6. Review and publish

The review lists your choices and what is missing. *Publish* (or *Run
experiment* for a synthetic study) makes the study available; *Save draft*
keeps it private.

## Videos: where they come from

| Source | How to add | Notes |
|---|---|---|
| YouTube | *Import video IDs*: one id (`dQw4w9WgXcQ`) or URL per line, optionally followed by `\| title`; a CSV with a `video_id`/`url` column and an optional `title` column; or a [YouTube playlist](#import-a-youtube-playlist) | Embedded in YouTube's privacy-enhanced mode; YouTube receives the viewer's IP address. A video removed or blocked in a country is reported by the player and skipped for that participant. |
| Direct media | *Import video IDs*: an `https://…/video.mp4` or `.webm` URL per line | Played by the browser from that server; the server sees the viewer's IP address. Use a host that allows streaming (range requests). |
| This platform | *Videos on this platform*: pick public videos, or your own public or unlisted uploads | Uploads must be enabled by the operator. A video its owner deletes or makes private disappears from the study (its row stays, not playable). |
| A shared dataset | *Choose existing dataset* | Copies the dataset's videos, participants and interactions into your study as **imports** (they shape the algorithms' history; they never count as your participants' data). |
| An interaction log | *Import users, videos, and feedback*: a CSV, see below | The videos it names become the study's videos; the rows become imported interactions. |

**Interaction log CSV.** Required columns `user_id`, `video_id` (an id or a
URL) and `event_type`; optional `interaction_id`, `rating`, `liked`,
`watch_time_ms` (or `watch_time_seconds`), `clicked`, `feedback_value`,
`text_feedback`, `algorithm_id`, `rank`, `recommendation_set_id`,
`recommended_video_ids` (`|`-separated), `recommendation_latency_ms`,
`created_at`, `metadata` (JSON). Any other column is kept in the row's
metadata. Up to 25 000 rows.

```text
interaction_id,user_id,video_id,event_type,rating,watch_time_ms,created_at
i1,u1,dQw4w9WgXcQ,rating,5,,2025-03-01T10:00:00Z
i2,u1,M7lc1UVf-VE,watch_time,,48000,2025-03-01T10:02:00Z
```

**Video metadata.** Titles, channels, durations and counts are looked up in
the background after a save ("enrichment"). Without a key only public
fields (title, channel, thumbnail) are found; for durations, view counts and
publication dates use **Enrich videos** in the dashboard with your own
YouTube Data API key (used for that request only, never stored). The
duration matters: it caps watch-time requirements for short videos.

Video warm-up and training lists also accept YouTube ids, YouTube URLs and
direct URLs; a video only named there is added to the study.

### Import a YouTube playlist

With *Import video IDs*, **Import playlist…** adds the videos of a YouTube
playlist to the end of the video list, in playlist order:

1. Paste the playlist's link (`https://www.youtube.com/playlist?list=PL…`, or
   a video link that contains `&list=…`) or its id. The playlist must be
   public or unlisted. YouTube mixes (`list=RD…`) and your own *Watch later*
   and *Liked videos* lists cannot be read with an API key: save their videos
   to a playlist of your own first.
2. Enter your own YouTube Data API key (see below). It is sent with that
   import only and never stored, as for **Enrich videos**; it stays in the
   dialog while it is open, so you can import several playlists in a row.

Private and deleted videos, repeats and videos already in your list are left
out, and the result says how many and why. Titles are added as labels
(`id | title`); the list stays editable, and nothing is stored until you save
the study. One import reads at most 25 000 videos (a study's limit) and
stops after about 25 seconds; a longer playlist is cut there, and you are
told.

**Getting a YouTube Data API key** (free; no billing account needed):

1. Sign in to the [Google Cloud console](https://console.cloud.google.com/)
   and create a project (or choose one).
2. In *APIs & Services → Library*, find **YouTube Data API v3** and choose
   **Enable**.
3. In *APIs & Services → Credentials*, choose **Create credentials → API
   key** and copy the key (it starts with `AIza`).
4. Recommended: edit the key and, under *API restrictions*, restrict it to
   the YouTube Data API v3. Leave *Application restrictions* at *None*: the
   platform's server reads the playlist, not your browser, so a website
   restriction blocks the import.

**Quota.** A key has 10 000 units per day by default (reset at midnight
Pacific time). An import costs 1 unit per page of 50 playlist entries, plus 1
for the playlist's title: 11 units for a 500-video playlist. Once the quota
is spent the import answers *quota exceeded* (`YOUTUBE_QUOTA_EXCEEDED`): try
again the next day or use another key. **Enrich videos** spends the same
quota.

## Arms and algorithms

Every arm ranks the study's eligible videos (by default those the participant
has not completed or skipped, up to 500, in dataset order) for one
participant each time recommendations are shown.

**Built-in algorithms**

| Arm | What it does |
|---|---|
| `popularity` | Popularity baseline: normalized engagement (views, likes, comments, and the study's own interactions). |
| `recency` | Newest first (publication date). |
| `content-tags` | Matches titles and tags with what the participant liked before. |
| `item-knn` | Item-item collaborative filtering: videos liked by people who liked what this participant liked. Needs interaction history (an import or earlier participants). |
| `epsilon-greedy` | Mostly popularity, with about one candidate in five promoted reproducibly (exploration). |
| `python-http` | A blend of popularity, freshness and preference overlap. |

**Built-in filters.** Pre-filters: *Exclude previously seen*, *Exclude
disliked items*, *Freshness window* (last 365 days; undated videos stay),
*Minimum engagement*, *Preference match*. Post-filters: *MMR diversity*,
*Novelty boost*, *Serendipity boost*, *Provider fairness*, *Freshness boost*.
They apply to every arm except Python projects.

**Your own algorithm** — one researcher arm per study, either a [quick
Python function](#quick-python-functions) (`score_candidate`) or a [Python
project](#python-projects). Custom pre- and post-filters are quick functions
too.

**Published algorithms.** A quick-function algorithm can be published to the
researcher catalog of this installation (*Publish to the researcher
catalog*): an immutable version with a checksum. Any researcher can add a
catalog version as an arm; the study keeps that exact version even if you
publish a newer one or unpublish it.

**Fallbacks.** Participants always see a list. When an arm cannot rank — the
ranking service is down or busy, your code fails, nothing is left — the
dataset order is shown and the ranking is recorded with its reason. A
failing custom function degrades per candidate (a failing filter keeps the
candidate, a failing algorithm uses the popularity score). The dashboard's
**Ranking outcomes** panel shows how often each arm fell back and why; the
`rankingEvents` table has every ranking ([codebook](CODEBOOK.md#rankings-fallbacks-and-warnings)).
Check it during your pilot.

## Quick Python functions

Small Python functions the platform runs in an isolated worker for each
ranking. They are validated when you save (with a sample preview) and never
run in a participant's browser.

| Stage | Signature | Returns |
|---|---|---|
| Pre-filter | `def pre_filter(candidate, context)` | `True` to keep the candidate |
| Algorithm | `def score_candidate(candidate, context)` | a finite number; higher first, ties keep the input order |
| Post-filter | `def post_filter(candidate, context)` | a finite number (the final score) |

```python
def pre_filter(candidate, context):
    return not candidate["seen"] and (
        not candidate["has_engagement_data"] or candidate["engagement"] >= 10
    )
```

```python
import numpy as np

cache = {}

def score_candidate(candidate, context):
    if "weights" not in cache:
        totals = {}
        for row in context["interactions"]:
            totals[row["video_id"]] = totals.get(row["video_id"], 0.0) + row["weight"]
        cache["weights"] = totals
    weights = cache["weights"]
    peak = max(weights.values(), default=0.0)
    if peak <= 0:
        return candidate["popularity"]
    return 0.5 * candidate["popularity"] + 0.5 * weights.get(candidate["video_id"], 0.0) / peak
```

```python
def post_filter(candidate, context):
    return candidate["base_score"] + 0.25 * candidate["freshness"]
```

**What a function receives.** `candidate`: `video_id`, `title`,
`description`, `tags`, `provider_id`, `view_count`, `like_count`,
`dislike_count`, `comment_count`, `engagement`, `has_engagement_data`,
`age_days`, `has_publish_date`, `freshness`, `popularity`, `tag_overlap`,
`has_preference_history`, `seen`, `disliked`; algorithms also get
`input_position`, `position_bias`, `collaborative_score`,
`exploration_score`; post-filters also get `base_score`, `rank`, `novelty`,
`serendipity`, `provider_exposure`. `context`: `experiment_id`,
`participant_id`, `algorithm_id`, `candidate_count`, `source_video_id`,
`interaction_count`, `positive_interaction_count`, `candidates` (every
candidate's base variables, a tuple) and `interactions` (the history: your
imports and the participant's own events, each with `video_id`, `user_id`,
`event_type`, `weight`, `watch_time_ms`, `rating`, `created_at`).

**Constraints.**

- Imports: `math`, `statistics`, `random`, `itertools`, `functools`,
  `collections`, `heapq`, `bisect`, `json`, `re`, `datetime`, `numpy` (and
  `numpy.linalg`, `numpy.random`, `numpy.fft`, `numpy.polynomial`,
  `numpy.ma`), as `import module` only — no `from … import`.
- No classes, decorators, `global`, `with`, async code, `yield`, file,
  network or process access, names starting with `_`; no `print`.
- At most 50 000 characters; 3 seconds per stage and 8 seconds per ranking;
  512 MB of memory.
- Module-level variables (like `cache` above) live for one ranking call
  only: every call starts from a fresh process.
- **Determinism.** Each call runs in a freshly seeded process: `random`
  gives different numbers on each ranking. For reproducible randomness, seed
  from the context, e.g. `random.Random(context["participant_id"] +
  candidate["video_id"]).random()`.

## Python projects

When the operator runs the sandbox executor, your arm can be a **Python
project**: several files, classes, pandas, scipy, scikit-learn and pinned
packages of your own, run in an isolated sandbox without network access.

**Contract.** `recommender.py` defines `class Recommender` with
`__init__(self)`, an optional `fit(self, dataset)` (once per sandbox, with
all the study's videos and imported interactions) and `rank(self, request)`.
`rank` receives `{"participantId", "algorithmId", "limit",
"sourceVideoId"?, "candidates": [...], "interactions": [...]}` and returns a
mapping `{videoId: score}` (a `dict` or a pandas `Series`): higher scores
first, ties keep the candidate order; candidates left out are excluded; the
platform keeps the first `limit`. A candidate is `{videoId, title,
description, tags, providerId, publishedAt, viewCount, likeCount,
dislikeCount, commentCount, position, hasEngagementData}`; an interaction
`{userId, videoId, eventType, rating, liked, watchTimeMs, createdAt,
metadata}` (strings). The study's built-in and custom filters do not apply
to a project arm: call them yourself through the SDK.

```python
import yeh

class Recommender:
    def fit(self, dataset):
        self.popularity = {}
        for row in dataset["interactions"]:
            weight = yeh.interaction_weight(row)
            self.popularity[row["videoId"]] = self.popularity.get(row["videoId"], 0.0) + weight

    def rank(self, request):
        kept = yeh.apply_pre_filters(request, ["exclude-seen", "exclude-disliked"])
        ordered = sorted(kept, key=lambda c: -self.popularity.get(c["videoId"], 0.0))
        ordered = yeh.apply_post_filters(request, ordered, ["mmr-diversity"])
        return yeh.scores_from_order(ordered)
```

**Files and limits.** Up to 20 files (`.py`, `.json`, `.txt`, `.csv`,
`.md`, up to 4 directory levels), 200 000 characters each, 500 000 in
total. Import + construction 30 s, `fit` 120 s, `rank` 5 s, 1 CPU, 1 GB of
memory (a small server may give less, e.g. 768 MB), no network, a read-only file system (`/tmp` is writable and
discarded). `print()` output is shown during validation. Keep `rank` cheap
and do the heavy work in `fit`: a sandbox stays warm about 10 minutes and
may be recreated at any time, so do not rely on state kept between calls.

**Validation.** *Validate* runs the project once on a sample (your study's
videos, else a built-in sample) and reports the stage that failed (`load`,
`init`, `fit`, `rank`, `output`), the traceback within your files, your
output and a ranking preview. Validations count toward your daily compute
budget.

**Environments.** The base environment has Python 3.12, numpy, scipy,
pandas, scikit-learn and the `yeh` SDK. For other packages create an
environment in the dashboard (*Python environments*): one `name==version`
per line (binary wheels from PyPI, CPU only — GPU packages are refused).
Building takes a few minutes; a study can only be published with a `ready`
environment. Limits: 3 environments, 500 MB each and 1 GB in total, 7 200
CPU-seconds of validations, builds, fits and synthetic rankings per day
(participants' rankings are free).

**The `yeh` SDK** (`import yeh`) reproduces the quick-function pipeline:

| Function | Purpose |
|---|---|
| `yeh.candidate_features(request)` | The variables quick functions get as `candidate`, one dict per candidate |
| `yeh.participant_history(request)` | Seen, liked and disliked videos, preference tokens, popularity |
| `yeh.interaction_weight(row)` | The platform's weight of one interaction (rating, like, watch time, clicks) |
| `yeh.apply_pre_filters(request, methods)` | Built-in pre-filters (`exclude-seen`, `exclude-disliked`, `recent-content`, `minimum-engagement`, `preferred-tags`) |
| `yeh.apply_post_filters(request, ranked, methods)` | Built-in post-filters (`mmr-diversity`, `novelty`, `serendipity`, `provider-fairness`, `freshness`) |
| `yeh.scores_from_order(items)` | Scores that reproduce an order |
| `yeh.scores_from_mapping(mapping)` | Clean numpy/pandas scores |
| `yeh.user_item_triplets(interactions)` | `(users, videos, rows, cols, values)` for a `scipy.sparse` matrix |

**Failures.** A project that raises or returns an invalid mapping makes the
participant see the dataset order; the ranking event records `project_error`
with the stage and message (participants only see a generic message).

## Recruiting participants

Send participants the study link `https://<this site>/experiment/<CODE>`, or
the code to enter at `/participant`. They create a participant account
(email and password), read and accept your consent text, and start.

**Recruitment ids.** Add the participant's id from your recruitment platform
to the link: `?PROLIFIC_PID=…`, `?participant=…` or `?pid=…`. It is stored
as the participant's `externalId` (never shown publicly) and survives the
sign-in. For Prolific:

```text
https://<this site>/experiment/<CODE>?PROLIFIC_PID={{%PROLIFIC_PID%}}
```

**Completion URL.** To send participants back when they finish, set a
completion URL in *End of the study* (Prolific:
`https://app.prolific.com/submissions/complete?cc=YOURCODE`). `https://`
only, at most 2 000 characters; `{externalId}` and `{participantId}` are
replaced by the participant's recruitment id and study id (URL-encoded). The
participant is sent there — after a 5-second notice, or with the button —
only once the server confirms the study is complete. The URL (and the
completion code in it) is never in what participants download before that:
the server hands each participant their own link only once it counts their
study as complete. You can correct the URL while the study runs.

**Manual assignment with your own ids.** Import `participant_id,algorithm_id`
lines and choose manual assignment: a participant whose link carries one of
these ids (or who types it) gets that arm. Use long random ids — your
recruitment platform's ids or UUIDs — never `P001`, `P002`: whoever guesses
an id can take that participant's place.

**Payment.** The platform pays no one and processes no payments: rewards
are handled by you or your recruitment platform.

**Languages.** Participants see the study in its participant language from
the first page of the link (sign-in, registration, consent).

## Consent and data protection

**You are the controller.** Under data protection law (the GDPR in the EU),
the researcher — with your institution — decides why and how your
participants' data is processed and is responsible for it. The operator of
this installation provides the platform and processes your study data on
your behalf. The [Terms of Use](/terms) set this out; in short, **you are
responsible for**:

- a lawful basis for your study and the ethics approval it needs, before
  collecting data;
- informing participants and obtaining their consent;
- recruiting (and, if you pay them, paying) participants;
- collecting only what you need and deleting it when you no longer need
  it — including your exports and copies;
- answering participants' requests about their study data;
- the lawfulness of your content (videos, texts, imported data) and your
  code;
- the services you connect (recruitment platform, language-model provider,
  video hosts).

**The consent text.** Write it in step 1 (*Informed consent*), in the
participant language. It is shown before any data is recorded, with a
required "I agree" box; declining records nothing. Say who you are and how
to reach you, the purpose, what participants do, what is recorded (videos
shown and watched, watch time, ratings and other feedback, written answers,
the recruitment id, times), who receives the data and where it is stored,
how long it is kept, that taking part is voluntary, and how to withdraw. Once
the first participant has joined, the text cannot change: every consent of a
study refers to the same text, recorded with its time and a hash
(`users.consentedAt`, `users.consentTextHash`).

**What participants can do themselves.** Download their data, withdraw from
every study (by deleting their account and choosing *withdraw*: their rows
are deleted) or keep their contributions unlinked from their account, and
withdraw their consent to be contacted again. For other requests about one
study they contact you (your consent text says how); the operator can help.

**What the platform does for you.** Participants' ids are keyed digests,
recruitment ids are never public, participant accounts have no public name,
shared datasets are pseudonymized, the platform logs no participant data,
and everything is deleted with your study or your account. Data still exists
in backups until they expire (see the [privacy notice](/privacy)).

## Previewing a study

**Preview** (dashboard, or `…/experiment/<CODE>?preview=1`) shows the study
as a participant sees it, with a bar to switch arms and restart. Nothing is
recorded. Rankings in preview run your real pipeline, so preview after every
algorithm change, then run a small pilot with a few participant accounts
and look at its data and ranking outcomes before recruiting.

## Publishing and the structural lock

**Publish** makes the study joinable; **Unpublish** closes it again (data
stays); **Archive** closes it for good unless you publish it again; *Delete*
removes it with all its data.

**The structural lock.** Once data collection has started (a participant
joined, or synthetic results exist), what the data depends on can no longer
change: participant mode, assignment, purpose, the arms and their order,
the algorithms and filters (code included), the videos and their order, the
imports, the feedback types, the warm-up and training lists and times, the
videos per participant, the consent text and the questionnaire's questions
and types. Wording, instructions, the invitee list, the language, the
completion URL and synthetic prompts can still change. To change the
structure, create a new study.

## The dashboard

- **Experiments** — every study with its status, code and participants:
  Preview, Edit, Publish/Unpublish, Archive, Share data, Delete.
- **Study database** — each table, page by page, the exports, *Enrich
  videos*, and the videos participants reported as unplayable.
- **Ranking outcomes** — per arm, how many rankings used your algorithm or
  fell back, and why.
- **Invitations** — delivery status of email invitations; re-send pending
  ones.
- **Live bot activity** — a synthetic run's calls as they happen; synthetic
  studies are started (*Run experiment*) and their results cleared from the
  experiment's row and database.
- **Python environments** — create, rebuild and delete environments.
- **Shared research library** — datasets other researchers shared.

## Exporting data

In a study's database: **Export study JSON** (everything, with a `meta`
block naming the study version, the time and the software version), **Export
table CSV** and **Export table JSON** (the table shown). Files are named
`<CODE>-<table>-<UTC time>`. CSV files have a UTF-8 BOM and a leading
apostrophe before cells starting with `=`, `+`, `-`, `@` (a spreadsheet
safety measure — strip it before analysis). Every table and column is
described in the [export codebook](CODEBOOK.md), including how the tables
join and the known caveats. Export after data collection ended for a
consistent file.

## Synthetic participants

A synthetic study runs personas played by a language model instead of
humans — to pilot a design or generate simulated data.

- Choose *LLM-driven synthetic personas* in step 4: an OpenRouter **model
  id** (for example `openai/gpt-4o-mini`), personas (name, description,
  number of runs; up to 50 personas and 500 runs).
- Start with **Run experiment** and **your own OpenRouter API key**: it is
  used for that run only and never stored; the platform has no key and
  every call is billed to you. A run is estimated before it starts (at most
  10 000 calls).
- Training studies ask the model for feedback on each video; recommender
  studies first show the model a ranked slate to choose from (or reject),
  then ask for feedback on the chosen video, and finally the questionnaire.
- Prompts are templates with `{{variables}}` (`{{persona_description}}`,
  `{{recommended_videos}}`, `{{current_video}}`, `{{questions}}`, …); the
  answer format is fixed by the platform.
- **View live activity** shows each call as it happens; every call is kept
  in the `syntheticLlmCalls` table (prompts, raw and parsed answers, errors).
  Results land in the same tables as human data with `source: synthetic`.
- A failed or interrupted run can be started again; replacing results asks
  for confirmation and deletes the previous synthetic rows only.

## Sharing datasets and algorithms

- **Share data** (published studies) — other researchers of this
  installation can browse, export and copy your study's data as a
  pseudonymized dataset: participant, interaction, slate and submission ids
  replaced by stable codes; recruitment ids, profiles, join and consent
  times, written feedback, event metadata and free-text answers removed.
  Synthetic audit rows and ranking events are never shared. Turn it off to
  withdraw the dataset; copies others already made stay theirs. Your consent
  text should tell participants that pseudonymized data may be shared with
  other researchers.
- **Algorithms** — publish a quick-function algorithm to the catalog (step
  3, *Publish to the researcher catalog*) so that other researchers can use
  it as an arm. A shared dataset includes your algorithm's source only if
  you also share the algorithm (an API setting, `shareAlgorithm`); project
  files are never shared.
- **Using a shared dataset** — *Choose existing dataset* copies it into a new
  study of yours. You must respect the Terms of Use: research use only,
  cite the source where appropriate, and never try to identify anyone.

## Quotas and limits

| What | Limit |
|---|---|
| Study save | 32 MiB per save; imports up to 25 000 rows per table and 5 000 000 characters of raw import text |
| Videos ranked per request | 500 eligible candidates (a reproducible sample beyond that) |
| Slate size (*Recommendations shown*) | 1–500 |
| Invitations | 250 addresses per study; 500 invitation emails per researcher per day (operator setting) |
| Synthetic runs | 50 personas, 100 runs per persona, 500 runs, about 10 000 model calls per run |
| Quick functions | 50 000 characters, 3 s per stage, 8 s per ranking, 512 MB |
| Python projects | 20 files, 500 000 characters; rank 5 s, fit 120 s; 1 CPU, 1 GB (operator setting), no network |
| Environments | 3 per researcher, 500 MB each (operator setting; the dashboard shows the server's), 1 GB in total; 7 200 CPU-seconds per day |
| Video uploads (when enabled) | 500 MB per file, 2 GB per account, 10 uploads per hour (operator settings) |
| Participants' rankings | one at a time and at most 30 per minute per participant |
| YouTube playlist import | 25 000 videos and about 25 seconds per import, 10 imports per minute; your key's YouTube quota |

The operator may set other values for the configurable ones.

## Troubleshooting and FAQ

**"Confirm your email address" / 403 `EMAIL_NOT_VERIFIED`.** Open the link
emailed at registration, or send a new one from the banner. No email
arriving: check spam, or ask the operator.

**I cannot change something: "data collection started" (409
`EXPERIMENT_LOCKED`).** The [structural lock](#publishing-and-the-structural-lock)
protects collected data. Create a new study for a new design; while a
synthetic run is queued or running nothing can be saved.

**"Python recommender unavailable" when saving.** Custom functions are
validated by the ranking service; it is down or busy. Try again; if it
persists, tell the operator.

**Participants see videos in dataset order.** Look at **Ranking outcomes**:
the arm fell back (service unavailable, capacity, your code's errors). Fix
the cause; the ranking events tell you which impressions were affected.

**A participant says a video does not play.** They can skip it ("Video
unavailable"); it is not offered again and does not count. The dashboard
lists reported videos; replace them in a new study if many are affected.

**"No more videos can be played".** The participant skipped too many
videos to reach the target. Their data is kept; check `skippedVideoCount`.

**A playlist import fails.** *YouTube rejected this API key* or *not
enabled*: copy the whole key and enable the YouTube Data API v3 for its
project ([how](#import-a-youtube-playlist)). *Not found, or private*: make
the playlist public or unlisted (mixes and Watch later cannot be read).
*Quota*: the key's daily quota is spent.

**Invitations show "Email not configured — share the link".** The server
sends no email: copy each link from the send result and send it yourself.

**My CSV shows `'-1` or `'=…`.** That is the spreadsheet-formula guard: strip
the apostrophe (see the [codebook](CODEBOOK.md#csv)).

**Prolific does not get completions.** Check the completion URL (with
`cc=`), and that participants reach the "Study complete" screen: the
redirect happens only once the server confirms completion (questionnaire
submitted).

**A participant wants their data deleted.** They can withdraw themselves
(account settings → delete account → withdraw). Otherwise contact the
operator; and delete the data from your own exports.

**The Terms of Use changed.** Accept the new version when asked; until then
you can only read, export or delete your data.
