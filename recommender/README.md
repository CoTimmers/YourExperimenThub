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

The Node API sends already-visible candidate videos to this service. The
service returns ranked video IDs only; auth, visibility, hydration, and
pagination stay in the backend.

Endpoints:

- `GET /healthz`
- `GET /readyz` — sandbox-aware readiness; its `packages` object maps each
  allowlisted third-party root (numpy by default) to the installed version or
  `null`
- `POST /recommendations/home`
- `POST /recommendations/related`
- `POST /filters/validate`
- `POST /recommendations/experiment`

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
allowed and affects only the sandbox child's copies — treat them as scratch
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

### Budgets and limits

Evaluation runs in a short-lived resource-limited child process. Each custom
stage has a 3.0-second wall budget by default (`SANDBOX_STAGE_WALL_SECONDS`,
bounds 0.5–10); all custom stages of one ranking request share an 8.0-second
aggregate budget (`SANDBOX_PIPELINE_WALL_SECONDS`, bounds 1–30). Child address
space is capped at 512 MB by default (`SANDBOX_MEMORY_MB`, bounds 128–4096,
effective on Linux), and BLAS/OpenMP thread pools are pinned to one thread.

### Fail-safes (unchanged)

At runtime, a failing pre-filter evaluation keeps that candidate; a failing
custom-algorithm evaluation uses that candidate's deterministic popularity
score; and a failing post-filter evaluation preserves that candidate's prior
ranking score. The response includes a bounded warning whenever a fail-safe was
needed.

### Security posture

State this honestly: the in-process AST validator and guarded `__import__`
described above are **defense-in-depth, not a hard multi-tenant boundary**.
They raise the cost of an escape, but the real boundary for untrusted
researcher code is the recommender **container** — non-root, read-only root
filesystem, `cap_drop: ALL`, `no-new-privileges`, on an egress-less internal
network, and built from an image that contains no application secrets. Operate
the sandbox on that assumption: the container is what actually contains
malicious code, and the validator is the extra layer in front of it.
