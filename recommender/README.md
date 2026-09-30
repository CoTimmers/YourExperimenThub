# Python Recommender

HTTP recommender service for YourExperimenThub. The service itself uses only
the Python standard library; `requirements.txt` installs numpy — the only
third-party package on the sandbox import allowlist — for sandboxed researcher
code (scipy and pandas are neither installed nor allowlisted by default).

Run locally:

```bash
cd recommender
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python main.py
```

Then point the backend at it:

```bash
RECOMMENDER_URL=http://127.0.0.1:7010
```

**Binding.** `/filters/validate` and `/recommendations/experiment` execute
caller-supplied Python and carry no authentication of their own (the Node API
is the only intended caller), so the service binds to **`127.0.0.1`** by
default. Outside a container there is no boundary around it; setting
`HOST=0.0.0.0` on a developer machine logs a prominent
`insecure_bind_address` warning at startup. The Docker image sets
`HOST=0.0.0.0` explicitly because there the container (non-root, read-only,
no egress, reachable only from the API's internal network) is the boundary.

At startup the process also **scrubs its environment** down to an allowlist
(`PATH`, `HOME`, locale, `TZ`, exactly `PYTHONUNBUFFERED` and
`PYTHONDONTWRITEBYTECODE`, the BLAS thread caps, `SANDBOX_*` and the
service's own knobs) and logs the removed names, so the sandbox workers —
spawned with the parent's environment after the scrub — never inherit a
developer shell's credentials. No other `PYTHON*` variable survives
(`PYTHONPATH`, `PYTHONSTARTUP`, `PYTHONHOME`, `PYTHONINSPECT`,
`PYTHONBREAKPOINT`, … would change what the worker interpreters import or
execute).

The Node API sends already-visible candidate videos to this service. The
service returns ranked video IDs only; auth, visibility, hydration, and
pagination stay in the backend.

Endpoints:

- `GET /healthz`
- `GET /readyz` — sandbox-aware readiness (a trivial task through the worker
  pool); its `packages` object maps each allowlisted third-party root (numpy
  by default) to the installed version or `null`; it also reports the
  research and feed slots (`activeResearchRequests`,
  `maxConcurrentResearchRequests`, `activeFeedRequests`,
  `maxConcurrentFeedRequests`), the worker pool (`workers`: size, idle, busy,
  tasks served, recycled, failures), the dataset cache (`datasets`: entries,
  approximate MB, TTL, hits, misses, expired), `sandboxMemoryMb` and the
  detected `cgroupMemoryLimitMb` (see "Memory budget" below)
- `POST /recommendations/home` and `POST /recommendations/related` (feed
  slots) — at most **2000 candidates** per request (the Node provider never
  sends more); larger or non-list `candidates` are answered with
  `400 BAD_REQUEST`
- `POST /filters/validate` (research slots)
- `POST /recommendations/experiment` (research slots; dataset protocol below)

Request handling is deliberately defensive: bodies are capped at 8 MB, read in
full under a wall-clock deadline **before** a concurrency slot is taken (a
client that dribbles bytes gets `408 REQUEST_TIMEOUT` and never occupies a
ranking slot), and malformed or pathologically nested JSON (`'[' * 200000`)
is a `400`, never a dropped connection. Each connection is served by a thread
of its own (a task of the container's pids budget), so connections are
bounded before any slot: at most `MAX_CONNECTION_THREADS` (default 32) at
once; a connection accepted while all of them are busy for 0.5 s is answered
`503 RECOMMENDER_BUSY` (`Retry-After: 1`) by the accept loop itself, and
further ones wait in a 32-entry listen backlog. A research request holds its
thread while it waits for a research slot, so research requests may hold at
most `MAX_CONNECTION_THREADS − MAX_CONCURRENT_FEED_REQUESTS − 2` threads
(waiting or running; 22 by default); one beyond that is answered
`503 RECOMMENDER_BUSY` (`Retry-After: 2`) at once, before its body is read,
so queued research traffic never starves the feeds or the health checks
(REVIEW-2A R-1). The service refuses to start when `MAX_CONNECTION_THREADS`
is below research slots + feed slots + 2.

**Research and feed traffic have separate slots.** `/filters/validate` and
`/recommendations/experiment` take one of `MAX_CONCURRENT_RESEARCH_REQUESTS`
slots (default 3) and wait up to `RESEARCH_QUEUE_TIMEOUT_SECONDS` (default
5 s) for one; the platform feeds (`/recommendations/home`, `/related`) take
one of `MAX_CONCURRENT_FEED_REQUESTS` (default 8) and wait at most
`FEED_QUEUE_TIMEOUT_SECONDS` (default 0.05 s — the API has a local fallback
and a 3 s budget). A full group answers `503 RECOMMENDER_BUSY` with
`Retry-After` (research 2 s, feed 1 s); neither kind of traffic can take the
other's slots.

### Dataset protocol (`/recommendations/experiment`)

The researcher-imported interaction history (up to 25 000 rows, several MB)
is identical for every participant of an experiment version, so it is not
sent with every ranking. A ranking request carries, instead of an
`interactions` list:

- `tenantId` (required, ≤ 200 characters) — the experiment's owner (the API
  sends the researcher's user id); the cache is scoped by it;
- `datasetKey` — identifies the imported history (the API sends
  `"<experimentId>:<dataEpoch>:<syncVersion>"`, where `dataEpoch` is a
  server-generated token that changes whenever an experiment row is created —
  experiment ids are chosen by clients and a deleted id can be created again
  by anyone, with `syncVersion` restarting at 1); the cache is scoped by
  `tenantId` and `experimentId` as well, so neither another researcher's nor
  a previous incarnation's key ever resolves to these rows;
- `ownInteractions` — the participant's own recent rows (≤ 25 000);
- only on a resend: `datasetInteractions` — the imported history, oldest
  first (≤ 25 000), cached under `(tenantId, experimentId, datasetKey)`; with
  `datasetPartial: true` it is used for this request only and not cached
  (the API does that when the full history plus the own rows would exceed the
  8 MB body limit: it then sends the newest rows this ranking uses that fit
  the limit in bytes).

When the key is not cached the service answers **`409 DATASET_COLD`**
(checked after every other validation) and the API resends once with
`datasetInteractions`. The ranking sees exactly what the API used to post:
the newest imported rows that fit beside the own rows (25 000 in total),
then the own rows. A request that still sends `interactions` is a `400`.
Cached histories are prepared once (weights, normalized rows) and kept in an
LRU bounded by `RESEARCH_DATASET_CACHE_ENTRIES` (32), by
`RESEARCH_DATASET_CACHE_MB` (128, counted in the memory budget) and by age:
an entry is dropped `RESEARCH_DATASET_CACHE_TTL_SECONDS` (3600) after it was
stored — reads do not extend it — so the history of a deleted or abandoned
experiment does not stay in memory; a live one is resent once (409) per TTL.
Content never changes under a key (a new version is a new key). The byte
accounting is a real upper bound: every retained object of a prepared row
(ids, event type, timestamps, metadata, the normalized dict, rounded to the
allocator's 16-byte size classes) is counted, within 10 % of what
`tracemalloc` measures once the request payload is freed, whatever the row
shape (`test_research_pipeline.py` `DatasetAccountingTests`).

Researchers can replace the scoring functions in `main.py` or swap the whole
service as long as responses use:

```json
{
  "items": [{ "videoId": "uuid", "score": 1.23, "reason": "shared tags" }],
  "nextCursor": null
}
```

## Research experiment Python methods

The experiment endpoint executes the complete pipeline in Python: the selected
built-in pre-filters, an optional researcher-defined pre-filter, the assigned
built-in or researcher-defined algorithm, the selected built-in post-filters in
canonical order, and then an optional researcher-defined post-filter.

A custom pre-filter has this exact signature and returns `True` to keep one
candidate:

```python
def pre_filter(candidate, context):
    return (
        not candidate["seen"]
        and (
            not candidate["has_engagement_data"]
            or candidate["engagement"] >= 10
        )
    )
```

A custom algorithm scores one candidate at a time. It returns a finite number;
higher scores appear first and equal scores preserve candidate input order.
Sources may import allowlisted packages, define helper functions, keep
module-level state across candidates within a batch, and compute over the whole
interaction history:

```python
import numpy as np

batch_cache = {}

def score_candidate(candidate, context):
    if "weights" not in batch_cache:
        totals = {}
        for row in context["interactions"]:
            totals[row["video_id"]] = totals.get(row["video_id"], 0.0) + row["weight"]
        batch_cache["weights"] = totals
    weights = batch_cache["weights"]
    scores = np.array([weights.get(c["video_id"], 0.0) for c in context["candidates"]])
    peak = float(np.max(scores)) if len(scores) > 0 else 0.0
    if peak <= 0.0:
        return candidate["popularity"]
    own = weights.get(candidate["video_id"], 0.0)
    return 0.5 * candidate["popularity"] + 0.5 * own / peak
```

A custom post-filter returns a finite numeric score. Higher values appear
first:

```python
def post_filter(candidate, context):
    return candidate["base_score"] + 0.25 * candidate["freshness"]
```

### Candidate and context variables

Common candidate keys are `video_id`, `title`, `description`, `tags`,
`provider_id`, `view_count`, `like_count`, `dislike_count`, `comment_count`, `engagement`,
`has_engagement_data`, `age_days`, `has_publish_date`, `freshness`,
`popularity`, `tag_overlap`, `has_preference_history`, `seen`, and `disliked`.
Custom algorithms additionally receive `input_position`, `position_bias`,
`collaborative_score`, and `exploration_score`.
Post-filters additionally receive `base_score`, `rank`, `novelty`,
`serendipity`, and `provider_exposure`. Context contains `experiment_id`,
`participant_id`, `algorithm_id`, `candidate_count`, `source_video_id`,
`interaction_count`, and `positive_interaction_count`.

Every custom stage also receives two batch-level context keys, both delivered
as **tuples** so a single candidate row cannot append, clear, or replace an
element to poison another row:

- `context["candidates"]` — a tuple of the base per-candidate variable dicts in
  INPUT order. This is the full candidate pool as first seen, holding base
  variables without stage-specific additions; it is NOT re-filtered per stage,
  so an algorithm or post-filter still sees every candidate that entered the
  pipeline.
- `context["interactions"]` — a tuple of bounded normalized dicts, one per
  interaction row, each with `video_id`, `user_id`, `event_type`, `weight`
  (consistent with the built-in interaction weighting), `watch_time_ms`,
  `rating`, and `created_at`.

Mutating `candidate` or the mutable values inside `context` via subscript is
allowed and affects only the task process's copies — treat them as scratch
space.

### Language surface

Hosted functions run a restricted but capable Python subset. Allowed: imports
from the allowlist below; multiple function definitions (helpers may take
defaults but must not shadow a builtin name); module-level constants and
mutable state; `for`/`while` loops with `break`/`continue`; `if`;
`try`/`except`/`raise`; `assert`; list/set/dict comprehensions and generator
expressions; lambdas; f-strings; walrus assignments; conditional expressions;
type annotations (inert); attribute reads (`np.array`); subscript assignment
and deletion; and the full operator set including `**` and `@`.

Still rejected at validation time: classes, decorators, `global`/`nonlocal`,
`with`, anything async, `match`, every `from ... import ...` form (use
`import module` and reach members as `module.name`, so each goes through the
attribute guard — `from json import codecs` and `from numpy import load` would
otherwise bind a module/loader as a name and dodge it), relative imports,
attribute assignment or deletion (`np.pi = 3`), rebinding or deleting
`candidate`/`context` or any builtin name, and any identifier starting with
`_` or containing `__`. `yield` and `yield from` are also forbidden entirely:
removing the generator escape gadget means researcher code can never obtain a
frame, generator, coroutine, or traceback object. Attribute reads are
allow-by-default minus a large deny-list that closes three escape families:
module and reflection handles (`os`, `sys`, `modules`, `builtins`,
`subprocess`, `importlib`, `ctypes`, `core`, `io`, `inspect`, `gc`,
`traceback`, and friends), frame/generator internals (`f_back`, `f_globals`,
`f_locals`, `f_code`, `gi_frame`, `cr_frame`, `tb_frame`, `tb_next`, …), and
numpy/str file, exec, and format surfaces (`format`, `format_map`, `load`,
`save`, `fromfile`, `tofile`, `genfromtxt`, `memmap`, `ctypeslib`, `f2py`,
`load_library`, `mro`, …); `json.loads`/`json.dumps` stay allowed. Because a
name deny-list cannot enumerate every stdlib re-export alias (`re.enum.bltns` is
the real `builtins` module, `json.codecs` is `codecs`), every attribute read is
additionally routed at runtime through a guard that refuses any result that is a
module object outside a tiny safe set (numpy and its safe submodules) — a type
check on the value, so it holds regardless of the alias used. The entry
function must keep exactly two plain parameters `(candidate, context)`.
Sources are capped at 50,000 characters, 4,000 AST nodes, 64 nesting levels,
and 10,000 characters per string literal.

### Imports

Allowlisted roots: `math`, `statistics`, `random`, `itertools`, `functools`,
`collections`, `heapq`, `bisect`, `json`, `re`, `datetime`, and `numpy`.
That is the numeric stdlib plus numpy — the only third-party package on the
list. scipy and pandas are deliberately NOT default-available: scipy lazily
exposes every submodule (including `scipy.io` file readers/writers) through a
module `__getattr__` that a static import check cannot contain, and pandas
drags in the same file-I/O surface. An operator who accepts that risk can add
them to `ALLOWED_IMPORT_ROOTS` and `requirements.txt`, but the shipped default
stays numpy-only.

Importable modules are an EXACT allowlist, not a segment deny-list: the roots
above plus only the vetted numpy submodules `numpy.linalg`, `numpy.random`,
`numpy.fft`, `numpy.polynomial`, and `numpy.ma`. Any other dotted module is
refused — `import numpy.ctypeslib`, `import numpy.core.records`, `import
numpy.f2py`, and also innocuous-looking stdlib submodules like `import
json.tool` (which re-exports `pathlib.Path`) or `import json.decoder`. A
deny-list here would be unsound: importing a surprise submodule binds whatever
it re-exports as a plain name, dodging the attribute guard, so the import
surface is kept as narrow as the attribute surface. `from ... import ...` is
rejected outright for the same reason. The identical allowlist is enforced at
runtime by a guarded `__import__`. Reach members of an allowed module as
attributes (`numpy.linalg.norm`), which the runtime guard polices. Validation reports an allowlisted-but-missing package
immediately instead of failing at runtime, and the modules a source imports
are preloaded before resource limits apply so import cost never eats the
execution budget.

### Builtins

`abs`, `all`, `any`, `bool`, `dict`, `divmod`, `enumerate`, `filter`, `float`,
`frozenset`, `int`, `isinstance`, `len`, `list`, `map`, `max`, `min`, `pow`,
`range`, `repr`, `reversed`, `round`, `set`, `sorted`, `str`, `sum`, `tuple`,
and `zip`, plus the exception types `Exception`, `ArithmeticError`,
`ValueError`, `TypeError`, `KeyError`, `IndexError`, `ZeroDivisionError`,
`StopIteration`, `RuntimeError`, and `AssertionError`. `print`, `getattr`,
`setattr`, `eval`, `exec`, `open`, `type`, `iter`, `next`, `format`, and the
other introspection/IO builtins stay out.

### Execution model: pre-started workers, one fresh fork per task

Researcher methods never run in the HTTP process. At startup (after the
environment scrub) the service spawns one **template worker** per research
slot (`sandbox_pool.py`): a separate interpreter with the BLAS thread caps
set and numpy plus every allowlisted module already imported, verified to be
single-threaded and marked non-dumpable (same-uid processes cannot ptrace it
or read its memory). A template never runs researcher code. For every custom
stage the broker hands the task to an idle template, which `fork()`s a
**single-use task process**: it re-validates the source, reseeds the
inherited RNGs, applies its resource limits, executes the module in fresh
globals and writes one bounded JSON report to a pipe; the template forwards
the report and reaps the process. Measured locally: a custom stage costs
~7 ms instead of the ~0.3–1.6 s a freshly spawned interpreter took.

Every task therefore starts from the same pristine memory image: nothing a
previous task did — module-level state, subscript mutations of module
dictionaries such as `numpy.typecodes`, `numpy.seterr`/print options, the
global `random`/`numpy.random` state, leaked objects — can be observed by the
next one, even on the same worker (`test_sandbox_pool.py` proves it). This is
why tasks are not run one after another inside a long-lived interpreter: no
reset list can enumerate the state researcher code can mutate; a fork of an
untouched template needs none.

Containment of a task process — it runs researcher code, so it is treated as
hostile should the language guard be escaped:

- **No new process or thread.** `RLIMIT_NPROC = 1` is set in the task before
  anything else runs. The limit counts every process and thread of the real
  uid (on the host, across containers without user-namespace remapping), and
  the broker, the templates and the task itself already exceed 1, so any
  `fork()`/`clone()` — a thread included — fails with `EAGAIN`. That is the
  only value with a deterministic meaning under a per-uid count, and it does
  not affect the pool: rlimits are per process and are checked against the
  process that forks, never set on the broker or the templates. Root is
  exempt from `RLIMIT_NPROC` (the image runs as uid 10001), hence:
- **Nothing outlives its task.** The task runs in its own session and process
  group (`setsid`), and the template is a *child subreaper*: when the task
  ends — completion, timeout, oversized report or error alike — the template
  kills the task's process group, then kills (with their own process groups)
  and reaps every descendant that left the group and was re-parented to it
  (`setsid`, double fork), before it answers the broker. The task's exit, not
  the end of its report pipe, ends the wait, so a descendant holding the pipe
  cannot stretch a task to its deadline. The broker logs
  `sandbox_task_descendants_killed` (and recycles the template if any
  survived a 1 s sweep).
- `PR_SET_PDEATHSIG` (the task dies with its template, whoever kills it),
  `PR_SET_NO_NEW_PRIVS` (also set by the broker at startup, so every worker
  inherits it outside the container too), stdin/stdout/stderr on
  `/dev/null`, and no
  descriptor inherited from the template except its report pipe (not the
  broker channel, not the multiprocessing resource tracker's pipe).

Recycling: the task process is always discarded (see above). A template is
killed (with its process group) and replaced in the background after
`SANDBOX_WORKER_MAX_TASKS` tasks (default 500), when its resident memory
exceeds `SANDBOX_WORKER_MAX_RSS_MB` (default 160), when a task's descendants
could not all be killed, and on any template-level failure (no answer within
the task deadline + 2 s, malformed header, broken pipe, unexpected exit); a
template that dies while idle is replaced transparently on the next task.
`/readyz` reports the pool.

### Budgets and limits

Each custom stage has a 3.0-second wall budget by default
(`SANDBOX_STAGE_WALL_SECONDS`, bounds 0.5–10), plus 0.5 s for the task
process's own setup; waiting for a free worker counts against the budget.
All custom stages of one ranking request share an 8.0-second aggregate
budget (`SANDBOX_PIPELINE_WALL_SECONDS`, bounds 1–30). Task address space is
capped at 512 MB by default (`SANDBOX_MEMORY_MB`, bounds 128–4096, effective
on Linux), the CPU time at the stage budget + 1 s (`RLIMIT_CPU`), and
BLAS/OpenMP thread pools are pinned to one thread.

### Memory budget (container self-check)

Every research slot owns one template worker (recycled above
`SANDBOX_WORKER_MAX_RSS_MB`) whose task process may grow to its
`SANDBOX_MEMORY_MB` address-space cap, the dataset cache holds up to
`RESEARCH_DATASET_CACHE_MB`, and the OOM killer does not distinguish any of
them from the HTTP parent. The worst-case budget is therefore

```
MAX_CONCURRENT_RESEARCH_REQUESTS × (SANDBOX_MEMORY_MB + SANDBOX_WORKER_MAX_RSS_MB)
  + RESEARCH_DATASET_CACHE_MB + PARENT_MEMORY_HEADROOM_MB
```

where the headroom (default 256 MB) covers the interpreter, in-flight request
bodies (feed requests included) and the container's tmpfs `/tmp`, which is
charged to the same cgroup. At startup `main.py` reads the cgroup memory
limit (`/sys/fs/cgroup/memory.max`, with the cgroup v1
`memory.limit_in_bytes` fallback) and:

- logs `memory_budget_ok` when the configured budget fits;
- **lowers `MAX_CONCURRENT_RESEARCH_REQUESTS`** (and so the worker pool) to
  the largest value that fits and logs `memory_budget_reduced` (a warning
  with all the numbers) when it does not;
- **refuses to start** (`memory_budget_unsatisfiable`, exit 1) when not even
  one research slot fits — raise the container's `mem_limit` or lower the
  budgets.

Bare metal (no cgroup limit) keeps the configured value. The shipped
`docker-compose.yml` defaults — `mem_limit: 3g`, 3 research slots,
512 MB per task, 160 MB per worker, 128 MB of datasets, 256 MB headroom =
2400 MB — fit by construction (`test_main.py` checks the Compose file);
`/readyz` reports the effective values. In the Compose `.env` these are
`RECOMMENDER_MEM_LIMIT`, `RECOMMENDER_MAX_CONCURRENT_RESEARCH_REQUESTS`,
`RECOMMENDER_SANDBOX_MEMORY_MB`, `RECOMMENDER_SANDBOX_WORKER_MAX_RSS_MB`,
`RECOMMENDER_DATASET_CACHE_MB` and `RECOMMENDER_PARENT_MEMORY_HEADROOM_MB`
(the executor overlay's sandboxes use their own `EXECUTOR_SANDBOX_MEMORY_MB`,
so the two never share a value). `RESEARCH_DATASET_CACHE_MB` is a real upper
bound of the cache's heap (see the dataset protocol above). Request bodies
held before a slot are bounded by the connection threads (at most
`MAX_CONNECTION_THREADS` × 8 MB of raw bytes) and are part of the headroom.

### Process budget (container self-check)

The cgroup pids controller counts every process AND thread of the container.
The worst case is

```
3 (PID 1 init, the broker's accept loop, the multiprocessing resource tracker)
  + MAX_CONNECTION_THREADS                       (one thread per connection)
  + 4 × MAX_CONCURRENT_RESEARCH_REQUESTS          (template worker, its task
      process — RLIMIT_NPROC=1, so no descendant — the respawn thread, a
      template being replaced)
  + 8 (headroom)
```

= 3 + 32 + 4 × 3 + 8 = 55 with the defaults, against `pids_limit: 128`. At
startup (after the memory self-check fixed the research concurrency)
`main.py` reads `/sys/fs/cgroup/pids.max` (cgroup v1: `pids/pids.max`) and
logs `pids_budget_ok`, or refuses to start (`pids_budget_unsatisfiable`,
exit 1) when the worst case does not fit — a full pids budget makes the fork
of a task process, or the thread of a new connection, fail at random. Raise
the container's `pids_limit` or lower `MAX_CONNECTION_THREADS` /
`MAX_CONCURRENT_RESEARCH_REQUESTS`.

### Service environment

| Variable | Default (bounds) | Meaning |
|---|---|---|
| `MAX_CONCURRENT_RESEARCH_REQUESTS` | 3 (1–32) | Research slots (`/filters/validate`, `/recommendations/experiment`) = worker pool size; excess requests get `503 RECOMMENDER_BUSY` after `RESEARCH_QUEUE_TIMEOUT_SECONDS` |
| `RESEARCH_QUEUE_TIMEOUT_SECONDS` | 5 (0–30) | How long a research request waits for a slot |
| `MAX_CONCURRENT_FEED_REQUESTS` | 8 (1–64) | Feed slots (`/recommendations/home`, `/related`) |
| `FEED_QUEUE_TIMEOUT_SECONDS` | 0.05 (0–5) | How long a feed request waits for a slot |
| `REQUEST_SOCKET_TIMEOUT_SECONDS` | 10 (1–120) | Per-recv socket timeout and total deadline for reading one request body |
| `MAX_CONNECTION_THREADS` | 32 (4–512) | Connections served at once (one thread each); beyond it `503 RECOMMENDER_BUSY` |
| `PARENT_MEMORY_HEADROOM_MB` | 256 (64–4096) | Parent-side memory reserved by the self-check above |
| `RESEARCH_DATASET_CACHE_MB` | 128 (0–8192) | Memory of cached imported histories (an upper bound of their heap) |
| `RESEARCH_DATASET_CACHE_ENTRIES` | 32 (1–4096) | Cached imported histories |
| `RESEARCH_DATASET_CACHE_TTL_SECONDS` | 3600 (60–86 400) | Age at which a cached history is dropped (resent once on the next ranking) |
| `SANDBOX_STAGE_WALL_SECONDS` | 3.0 (0.5–10) | Wall budget per custom stage |
| `SANDBOX_PIPELINE_WALL_SECONDS` | 8.0 (1–30) | Aggregate wall budget per ranking request |
| `SANDBOX_MEMORY_MB` | 512 (128–4096) | `RLIMIT_AS` of each task process |
| `SANDBOX_WORKER_MAX_TASKS` | 500 (1–1 000 000) | Tasks a template worker serves before it is replaced |
| `SANDBOX_WORKER_MAX_RSS_MB` | 160 (64–4096) | Resident memory above which a template worker is replaced |
| `READINESS_CACHE_SECONDS` | 30 (1–300) | How long a `/readyz` sandbox probe result is reused |
| `LOG_REQUESTS` | 0 | `1` emits one JSON access-log line per request |

### Fail-safes: custom stages fail OPEN (by design)

Custom stages never take a participant's feed down. At runtime, a failing
pre-filter evaluation **keeps** that candidate; a failing custom-algorithm
evaluation uses that candidate's deterministic popularity score; and a failing
post-filter evaluation preserves that candidate's prior ranking score. This
applies per candidate (an exception in one row) and per stage (a budget
overrun or a sandbox crash for the whole batch). The response always includes a
bounded `warnings` entry whenever a fail-safe was needed, and the backend
surfaces those warnings to the researcher and refuses to *silently* fall back
during synthetic runs — but a live participant still receives a ranked list.
State this in study protocols: a broken custom stage degrades to the built-in
behaviour above rather than to an error page.

### Security posture

State this honestly: the in-process AST validator and guarded `__import__`
described above are **defense-in-depth, not a hard multi-tenant boundary**.
They raise the cost of an escape, but the real boundary for untrusted
researcher code is the recommender **container** — non-root, read-only root
filesystem, `cap_drop: ALL`, `no-new-privileges`, on an egress-less internal
network, and built from an image that contains no application secrets. Operate
the sandbox on that assumption: the container is what actually contains
malicious code, and the validator is the extra layer in front of it.

Between a task process and the long-lived HTTP broker, the report travels as
**raw bytes** through the template (a pipe read with a 4 MiB cap, then
`recv_bytes(maxlength)`) and is decoded by the broker as **JSON only**, never
as a pickle: a compromised task process cannot turn its result into code
execution in the broker that serves every experiment (`test_sandbox_security.py`
sends a pickle gadget and an oversized report through a real worker). The
broker validates the exact shape (`{"error": str}` or one
`{"value": bool | finite number}` / `{"error": str}` per row) and discards
anything else as an invalid result. The task travels broker → template as a
pickle, the trusted direction; the template never runs researcher code. Task
processes run with `RLIMIT_CORE = 0`, so a crash never writes their memory to
disk, and the broker and the templates are non-dumpable. Inside the shared
container an escaped task can neither start a process or thread
(`RLIMIT_NPROC = 1`) nor leave one behind (its process group and every
re-parented descendant are killed and reaped with it), so it cannot eat the
container's pids budget or keep running between tasks.

The escaped-task threat model also shapes the deployment: the recommender
shares only the `recommender_internal` network with the API, and the API
trusts `X-Forwarded-*` headers solely from the nginx ingress subnet, so a
compromised task process cannot forge client addresses by calling the API directly.

### Supply chain and surface drift

The sandbox's guarantees are statements about the exact public names of the
allowlisted modules on one interpreter. Therefore:

- `requirements.txt` pins `numpy==<version>` with the sha256 of every file
  PyPI publishes for that release, and the Dockerfile, CI and
  `scripts/setup-dev.sh` install with `--require-hashes`. Regenerate the file
  with `scripts/pin-recommender-requirements.sh <version>`; never edit it by
  hand.
- The Docker image is pinned to a Python **patch** release and its image
  digest (`python:3.12.N-slim@sha256:…`; Dependabot proposes digest and
  patch updates, never a new minor); CI runs the same minor version.
- `test_sandbox_surface.py` compares, for every module in
  `ALLOWED_IMPORT_MODULES`, the names that pass the runtime guard (and the
  kind of object behind each) against the committed
  `sandbox_surface_baseline.json`, and fails with a `+`/`-`/`~` diff on drift.
  The baseline is tied to the pinned Python minor and numpy version; the test
  skips on other interpreters and CI enforces it on the pinned one.

Upgrade procedure (numpy or Python): bump the pin (`pin-recommender-requirements.sh`
/ the Dockerfile tag), install, run the recommender tests, **review every line
of the surface diff** (a new name is a new capability researcher code gets;
add it to `DENIED_ATTRIBUTE_NAMES` if it reaches files, processes, modules or
reflection), then refresh the baseline:

```bash
recommender/.venv/bin/python recommender/sandbox_surface.py --update
```

and commit the pin, the baseline and any deny-list change together.
