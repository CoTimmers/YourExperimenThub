# Sandbox: researcher Python projects

This directory is the build context of the **base image** `yeh-sandbox-base`
(id `scientific-cpu-1`) in which researcher Python projects run, plus the two
programs that live inside it: the **agent** (`agent/agent.py`, the process the
executor talks to) and the **`yeh` SDK** (`yeh/`, helpers preinstalled for
projects). The executor (`../executor`) builds this image itself when it is
missing; you can also prebuild it:

```bash
docker build -t yeh-sandbox-base:scientific-cpu-1 sandbox/
```

Tests (no Docker needed; they run the real agent as a local `python -I`
subprocess and the build script against a handmade wheel):

```bash
python3 -m unittest discover -s sandbox -p 'test_*.py' -v
```

## What is in the base image

| | |
|---|---|
| Python | `python:3.12.14-slim`, pinned patch release and image digest (`sandbox/Dockerfile`) |
| Packages | numpy 2.5.3, scipy 1.18.1, pandas 3.0.6, scikit-learn 1.9.1 and their dependencies (joblib, threadpoolctl, python-dateutil, six, cloudpickle, narwhals) — CPU-only wheels, **hash-locked** in `requirements.lock` (`pip install --require-hashes`) |
| `yeh` | the SDK below, in site-packages |
| `/opt/yeh/agent.py`, `/opt/yeh/build.py` | the agent and the environment build step |
| User | `sandbox` (uid 10001); nothing in the image is writable at run time |
| Thread caps | `OPENBLAS/OMP/MKL/NUMEXPR/VECLIB` threads = 1 (one sandbox = one CPU) |
| Size | ~500 MB, stored **once** and shared read-only by every sandbox and every researcher environment |

`requirements.in` holds the four top-level pins; `scripts/pin-sandbox-requirements.sh`
resolves the closure inside the image's interpreter and writes
`requirements.lock` with the sha256 of every file PyPI publishes for each
release. Never edit the lock by hand. Changing anything in `Dockerfile`,
`requirements.lock`, `agent/` or `yeh/` changes the base content hash; the
executor rebuilds the image at its next start (existing researcher
environments keep working on the layers they were built on).

Researcher **environments** (`yeh-env:<hash>`) are this image plus one layer
at `/opt/env/site-packages` containing only the packages the base lacks. A
`.pth` file in the base puts that directory on `sys.path` when it exists.

## Researcher contract (P1)

A **project** is a set of text files:

- at most 20 files, each ≤ 200 000 characters, ≤ 500 000 characters in total;
- paths match `^[A-Za-z0-9_][A-Za-z0-9_-]*(/[A-Za-z0-9_][A-Za-z0-9_-]*){0,3}\.(py|json|txt|csv|md)$`
  (no `..`, no absolute paths, at most 4 directory levels);
- the entry module is **`recommender.py`** and must define **`class Recommender`**.

Files are written to `/work/project` (a tmpfs) which is the first entry of
`sys.path`, so `import helpers` / `from lib.scoring import score` work for your
own modules and packages (a directory needs no `__init__.py` under Python 3).

```python
class Recommender:
    def __init__(self):                        # no arguments
        ...

    def fit(self, dataset: dict) -> None:      # OPTIONAL, once per sandbox before the first rank
        ...

    def rank(self, request: dict) -> dict:     # REQUIRED
        ...
```

Lifecycle inside one sandbox (one sandbox never serves two experiments):

1. **load** — files are written, `recommender` is imported, `Recommender()` is
   constructed (errors: stage `load` for import/class problems, `init` for the
   constructor);
2. **fit** — `fit(dataset)` is called once if the class defines it (stage `fit`);
3. **rank** — `rank(request)` for every ranking request (stage `rank` when it
   raises, `output` when its return value is invalid).

Data shapes (also as `TypedDict`s in `yeh.types`):

- `dataset = {"videos": [Candidate, …], "interactions": [Interaction, …]}` —
  all of the experiment's videos and imported interactions.
- `request = {"participantId", "algorithmId", "limit", "sourceVideoId"?, "candidates": [Candidate, …], "interactions": [Interaction, …]}`
  — the candidates to rank and the interactions the platform selected for
  this participant (the same rows the quick-function pipeline receives).
- `Candidate = {videoId, title, description, tags: [str], providerId, publishedAt, viewCount, likeCount, dislikeCount, commentCount, position, hasEngagementData}`
- `Interaction = {userId, videoId, eventType, rating, liked, watchTimeMs, createdAt, metadata}` (all strings; `metadata` is a JSON object as a string).

`rank` returns a **mapping `{videoId: score}`** (a `dict`, or anything with
`.items()` such as a pandas `Series`) with finite real scores (Python or
numpy numbers; booleans are rejected). Candidates missing from the mapping are
**excluded** — that is how a project filters. Unknown ids, non-numeric or
non-finite scores make the call an error. The platform sorts by score
descending (ties keep the candidate order) and truncates to `limit`.

For project arms the experiment's built-in/function pre- and post-filters are
**not** applied: the project controls the whole pipeline. Use the SDK below to
reuse the platform's built-ins.

`print()` and Python-level stderr output are captured (16 KB per call) and
shown to you during validation only. Sandboxes have no network, a read-only
filesystem (only `/tmp` and `/work` are writable, both tmpfs, discarded when the
sandbox stops), 1 GB of memory by default (the operator may set less, e.g.
768 MB on a 4 GB server), 1 CPU and hard time limits (import + init
30 s, fit 120 s, rank 5 s). A call that overruns is killed and the sandbox is
recreated on the next request — keep expensive work in `fit` or in module-level
code, and `rank` cheap. Output of background threads between calls goes to
stderr and is discarded; more than 1 MiB of it between two calls, or any
byte written straight to the agent's private protocol descriptor, kills the
sandbox.

### Complete example project

`recommender.py`:

```python
"""Collaborative filtering with a popularity fallback, plus two built-in filters."""
import numpy as np
from scipy.sparse import coo_matrix
from sklearn.decomposition import TruncatedSVD

import yeh
from features import popularity_by_id


class Recommender:
    def __init__(self):
        self.user_index = {}
        self.item_index = {}
        self.item_factors = None
        self.user_factors = None

    def fit(self, dataset):
        users, videos, rows, cols, values = yeh.user_item_triplets(dataset["interactions"])
        if len(users) < 2 or len(videos) < 2:
            return  # not enough data: rank() falls back to popularity
        matrix = coo_matrix((values, (rows, cols)), shape=(len(users), len(videos))).tocsr()
        components = min(16, len(videos) - 1)
        svd = TruncatedSVD(n_components=components, random_state=0)
        self.user_factors = svd.fit_transform(matrix)
        self.item_factors = svd.components_.T
        self.user_index = {user: i for i, user in enumerate(users)}
        self.item_index = {video: i for i, video in enumerate(videos)}
        print("fitted", matrix.shape, "->", components, "factors")

    def rank(self, request):
        # Platform built-ins, applied in canonical order:
        kept = yeh.apply_pre_filters(request, ["exclude-seen", "exclude-disliked"])
        popularity = popularity_by_id(request)
        scores = {}
        user = self.user_index.get(request["participantId"])
        for candidate in kept:
            video_id = candidate["videoId"]
            item = self.item_index.get(video_id)
            if user is not None and item is not None:
                scores[video_id] = float(self.user_factors[user] @ self.item_factors[item])
            else:
                scores[video_id] = 0.1 * popularity[video_id]
        ordered = sorted(kept, key=lambda c: -scores[c["videoId"]])
        ordered = yeh.apply_post_filters(request, ordered, ["mmr-diversity"])
        return yeh.scores_from_order(ordered)
```

`features.py`:

```python
import yeh


def popularity_by_id(request):
    return {f["video_id"]: f["popularity"] for f in yeh.candidate_features(request)}
```

Validation output for this project shows `fitted (…) -> 16 factors` and the
ranking preview; a `KeyError` in `rank` would be reported as
`KeyError: 'x' (recommender.py, line 34, in rank)` with a traceback limited to
your own files.

## The `yeh` SDK

Standard-library Python, importable as `import yeh`. Everything is documented
in the module docstrings (`python -c "import yeh; help(yeh)"`).

Signals (numerically identical to the platform's quick-function pipeline):

| Function | Returns |
|---|---|
| `yeh.interaction_weight(row)` | the platform's numeric weight of one interaction row: rating + 4 for a like (−3 for a dislike) + watch time (≤ 5) + click/feedback metadata |
| `yeh.participant_history(request)` | `ParticipantHistory(seen, positive, disliked, interaction_count, positive_interaction_count, preference_tokens, popularity, positive_users_by_video)` |
| `yeh.candidate_features(request, *, now=None)` | one dict per candidate (input order) with `video_id, title, description, tags, provider_id, view_count, like_count, dislike_count, comment_count, engagement, has_engagement_data, age_days, has_publish_date, freshness, popularity, tag_overlap, has_preference_history, seen, disliked` — exactly what quick functions get as `candidate` |
| `yeh.features_by_id(features)` | index a feature list by `video_id` |
| `yeh.engagement(candidate, popularity)` | `views + 4·likes + 2·comments + max(0, summed weight)` |
| `yeh.normalize_interaction(row)`, `yeh.tokens(text)`, `yeh.parse_time(iso)`, `yeh.stable_hash(text)` | small utilities used by the above |

Built-in **pre-filters** (return the kept candidates, input order preserved):
`yeh.exclude_seen`, `yeh.exclude_disliked`, `yeh.recent_content` (≤ 365 days
or undated), `yeh.minimum_engagement`, `yeh.preferred_tags`, and
`yeh.apply_pre_filters(request, methods, candidates=None)` which applies any
subset in the platform's canonical order (`yeh.PRE_FILTER_METHODS`).

Built-in **post-filters** (re-rank an ordered candidate list): `yeh.mmr_diversity`,
`yeh.novelty`, `yeh.serendipity`, `yeh.provider_fairness`, `yeh.freshness`, and
`yeh.apply_post_filters(request, ranked, methods, *, experiment_id="")`
(canonical order `yeh.POST_FILTER_METHODS`; lists of 0–1 items are returned
unchanged). The parity tests in `test_yeh.py` check every filter against
`recommender/research_pipeline.py` on random data.

Result helpers: `yeh.scores_from_order(ordered_ids_or_candidates)` (descending
scores that reproduce an order), `yeh.scores_from_mapping(mapping, default=None)`
(coerce numpy/pandas values, reject or replace non-finite ones),
`yeh.score_candidates(request, score, keep=None)`, `yeh.candidate_ids(request)`,
and `yeh.user_item_triplets(interactions, weight=…)` →
`(user_ids, video_ids, rows, cols, values)` for `scipy.sparse`.

## Agent protocol (for platform developers)

`python -I /opt/yeh/agent.py --work /work/project` reads one JSON object per
line on stdin and answers one JSON object per line on stdout:

```
→ {"op": "load", "nonce": "…", "files": {...}}   ← {"ok": true, "op": "load", "stage": "init", "nonce": "…", "hasFit": true, "durationMs": 12.3, "output": ""}
→ {"op": "fit", "nonce": "…", "dataset": {...}}  ← {"ok": true, "op": "fit", "stage": "fit", "nonce": "…", "skipped": false, ...}
→ {"op": "rank", "nonce": "…", "request": {...}} ← {"ok": true, "op": "rank", "stage": "rank", "nonce": "…", "scores": {"id": 1.0}, ...}
→ {"op": "ping", "nonce": "…"}                   ← {"ok": true, "stage": "ping", "nonce": "…", ...}
```

Every request carries a fresh random `nonce` (the executor generates 128
bits per call) and every reply echoes it, binding each reply to its request.
The first line the agent writes is `{"ok": true, "stage": "boot", "protocol": 2, "python": "3.12.14", "envSite": bool}`
(no nonce: no request exists yet); the executor requires protocol 2.
A failure is `{"ok": false, "stage": "load"|"init"|"fit"|"rank"|"output"|"protocol", "error": {"type", "message", "traceback", "location"}}`
where `traceback` only contains frames from the project's own files and
`location` is `{"file", "line", "function"}` of the last project frame.

The agent shares its process with researcher code, so it is **not** a
security boundary (the container is). It only keeps the protocol channel
usable — the real stdin/stdout are moved to private descriptors, fd 0 becomes
`/dev/null`, fd 1 is redirected to stderr, `sys.stdout`/`sys.stderr` are
bounded capture buffers — and reports precise stages. Researcher code can
still reach the private descriptors, so the executor treats every byte as
untrusted: exactly one line per request (anything written while no request
is in flight, a second line, or a line over 4 MiB kills the sandbox),
strict shapes, finite numbers, known candidate ids, and the request's nonce
(a reply prepared before the call is rejected). Code running *during* a call
can read the nonce and forge its own reply — it can only affect its own
experiment's ranking, which it controls anyway. See `executor/README.md`
(Security model).

`agent/build.py` is the environment build step: it reads
`{"requirements": "..."}` on stdin, runs
`pip install --only-binary=:all: --no-cache-dir --prefix /work/overlay -r …`
(pip output goes to stderr = the build log) and streams
`/work/overlay/lib/python3.12/site-packages` as a tar to stdout, which the
executor sanitizes before turning it into an image layer. It lists the whole
tree first (types from `lstat`, never a directory entry's `d_type`) and logs
the files per top-level entry and the `*.dist-info` directories it found; a
listing error fails the build (exit 3) instead of silently leaving a
directory out. `--prefix` rather
than `--target` so packages already in the base are *not* copied into every
environment (`--target` implies `--ignore-installed`).
