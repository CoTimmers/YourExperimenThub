"""Rejection corpus and runtime containment tests for the researcher sandbox.

Every corpus case must fail closed at validation time with a message that
names the offending construct, so researchers can fix their code without
digging through generic errors.  The containment cases prove that hostile
but parseable code is stopped by the runtime budgets and resource limits
instead of hanging or crashing the service.
"""

from __future__ import annotations

import json
import os
import pickle
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

import research_pipeline
from research_pipeline import (
    CUSTOM_FILTER_WALL_SECONDS,
    MAX_AST_DEPTH,
    MAX_AST_NODES,
    MAX_LITERAL_STRING_CHARS,
    MAX_WORKER_ERROR_CHARS,
    THREAD_CAP_ENV_VARS,
    _decode_worker_report,
    _outcome_to_result,
    evaluate_filter_batch,
    validate_filter_request,
)
from sandbox_pool import SandboxWorkerPool


def validate(stage: str, source: str) -> dict:
    return validate_filter_request({"stage": stage, "source": source, "samples": []})


class _RejectionAssertions:
    """Shared assertion: a source is rejected with a message naming the cause."""

    def assert_rejected(self, stage: str, source: str, *needles: str) -> None:
        result = validate(stage, source)
        self.assertFalse(result["valid"], f"expected rejection for:\n{source}")
        error = str(result.get("error", ""))
        self.assertTrue(error, "a rejection must carry an error message")
        lowered = error.lower()
        self.assertTrue(
            any(needle.lower() in lowered for needle in needles),
            f"expected {needles!r} to be named in: {error}",
        )


class RejectionCorpusTests(_RejectionAssertions, unittest.TestCase):
    def test_rejects_imports_of_non_allowlisted_modules(self):
        for module in ("os", "sys", "subprocess", "socket", "pickle", "importlib", "builtins", "ctypes"):
            with self.subTest(module=module):
                self.assert_rejected(
                    "pre",
                    f"import {module}\ndef pre_filter(candidate, context):\n    return True\n",
                    module,
                )

    def test_rejects_all_from_imports_categorically(self):
        # `from X import Y` binds Y directly as a name and bypasses the runtime
        # attribute guard (from json import codecs -> file I/O; from numpy import
        # load -> pickle RCE), so every from-import is rejected outright,
        # including allowlisted-module, submodule, star, and relative forms.
        for source in (
            "from subprocess import run\ndef pre_filter(candidate, context):\n    return True\n",
            "from json import codecs\ndef pre_filter(candidate, context):\n    return True\n",
            "from numpy import load\ndef pre_filter(candidate, context):\n    return True\n",
            "from math import sqrt\ndef pre_filter(candidate, context):\n    return True\n",
            "from numpy import *\ndef pre_filter(candidate, context):\n    return True\n",
            "from .siblings import helper\ndef pre_filter(candidate, context):\n    return True\n",
        ):
            with self.subTest(source=source.splitlines()[0]):
                self.assert_rejected("pre", source, "from ... import", "not supported")

    def test_rejects_underscore_and_dunder_names_and_attributes(self):
        cases = [
            ("def pre_filter(candidate, context):\n    _hidden = 1\n    return True\n", "_hidden"),
            ("def pre_filter(candidate, context):\n    weird__name = 1\n    return True\n", "weird__name"),
            ("def pre_filter(candidate, context):\n    return candidate.__class__ is dict\n", "__class__"),
            ("def pre_filter(candidate, context):\n    return bool(candidate._internal)\n", "_internal"),
        ]
        for source, identifier in cases:
            with self.subTest(identifier=identifier):
                self.assert_rejected("pre", source, "underscore", identifier)

    def test_rejects_str_format_escape_surfaces(self):
        self.assert_rejected(
            "algorithm",
            'def score_candidate(candidate, context):\n    return len("{0}".format(candidate))\n',
            "format",
        )
        self.assert_rejected(
            "algorithm",
            'def score_candidate(candidate, context):\n    return len("{a}".format_map(candidate))\n',
            "format_map",
        )

    def test_rejects_numpy_file_and_exec_surfaces(self):
        cases = [
            ('import numpy as np\ndef score_candidate(candidate, context):\n    data = np.load(candidate["path"])\n    return 0.0\n', "load"),
            ('import numpy as np\ndef score_candidate(candidate, context):\n    data = np.fromfile(candidate["path"])\n    return 0.0\n', "fromfile"),
            ("import numpy as np\ndef score_candidate(candidate, context):\n    helper = np.f2py\n    return 0.0\n", "f2py"),
            ("import numpy as np\ndef score_candidate(candidate, context):\n    helper = np.lib\n    return 0.0\n", "lib"),
            # ndarray.dump(path) pickles the array straight to a filesystem path.
            ('import numpy as np\ndef score_candidate(candidate, context):\n    np.array([1.0]).dump("/tmp/x.bin")\n    return 0.0\n', "dump"),
        ]
        for source, needle in cases:
            with self.subTest(needle=needle):
                self.assert_rejected("algorithm", source, needle)

    def test_rejects_attribute_assignment(self):
        self.assert_rejected(
            "algorithm",
            "import numpy as np\ndef score_candidate(candidate, context):\n    np.pi = 3\n    return 1.0\n",
            "attribute",
        )

    def test_rejects_class_global_with_decorator_async_and_match(self):
        cases = [
            ("class Helper:\n    pass\n\ndef pre_filter(candidate, context):\n    return True\n", "class"),
            ("counter = 0\ndef pre_filter(candidate, context):\n    global counter\n    return True\n", "global"),
            ("def pre_filter(candidate, context):\n    with candidate as data:\n        pass\n    return True\n", "with"),
            ("import functools\n@functools.lru_cache\ndef pre_filter(candidate, context):\n    return True\n", "decorator"),
            ("async def pre_filter(candidate, context):\n    return True\n", "async"),
            (
                'def pre_filter(candidate, context):\n    match candidate["video_id"]:\n        case "sample":\n            return True\n    return False\n',
                "match",
            ),
        ]
        for source, needle in cases:
            with self.subTest(needle=needle):
                self.assert_rejected("pre", source, needle)

    def test_absent_builtins_fail_as_friendly_unknown_names(self):
        for name in ("eval", "exec", "open", "getattr", "type", "print"):
            with self.subTest(name=name):
                self.assert_rejected(
                    "pre",
                    f"def pre_filter(candidate, context):\n    value = {name}(candidate)\n    return True\n",
                    name,
                )

    def test_rejects_dunder_import_name(self):
        self.assert_rejected(
            "pre",
            'def pre_filter(candidate, context):\n    module = __import__("os")\n    return True\n',
            "__import__",
            "underscore",
        )

    def test_rejects_a_huge_ast(self):
        numbers = ",".join("1" for _ in range(MAX_AST_NODES + 50))
        source = f"def pre_filter(candidate, context):\n    values = [{numbers}]\n    return True\n"
        self.assert_rejected("pre", source, "complex")

    def test_rejects_deep_nesting(self):
        depth = MAX_AST_DEPTH + 8
        source = (
            "def pre_filter(candidate, context):\n"
            "    value = " + "[" * depth + "1" + "]" * depth + "\n"
            "    return True\n"
        )
        self.assert_rejected("pre", source, "deep", "nested")

    def test_rejects_oversized_string_literals(self):
        padding = "x" * (MAX_LITERAL_STRING_CHARS + 50)
        source = f'def pre_filter(candidate, context):\n    label = "{padding}"\n    return True\n'
        self.assert_rejected("pre", source, "string literal")

    def test_rejects_rebinding_or_deleting_reserved_names(self):
        cases = [
            ("def pre_filter(candidate, context):\n    candidate = {}\n    return True\n", "candidate"),
            ("def pre_filter(candidate, context):\n    context = []\n    return True\n", "context"),
            ("def pre_filter(candidate, context):\n    del candidate\n    return True\n", "candidate"),
            ("def pre_filter(candidate, context):\n    len = 3\n    return True\n", "len"),
        ]
        for source, needle in cases:
            with self.subTest(needle=needle):
                self.assert_rejected("pre", source, needle)

    def test_scipy_and_pandas_are_rejected_as_not_allowlisted(self):
        # scipy and pandas are no longer allowlisted (their lazy submodule
        # __getattr__ / I/O surfaces cannot be contained by a static import
        # check).  scipy is actually installed in this venv, so this is not an
        # availability failure: both must fail as NOT allowlisted -- the
        # message lists the modules that MAY be imported -- and must not report
        # the "not installed" availability error.
        for module in ("scipy", "pandas"):
            with self.subTest(module=module):
                result = validate(
                    "algorithm",
                    f"import {module}\ndef score_candidate(candidate, context):\n    return 1.0\n",
                )
                self.assertFalse(result["valid"])
                error = str(result["error"])
                self.assertIn(module, error)
                self.assertIn("Only these modules may be imported", error)
                self.assertNotIn("not installed", error)

    def test_unavailable_allowlisted_root_is_reported_at_validation(self):
        # The availability path still has coverage: force the one allowlisted
        # third-party root (numpy) to look absent and confirm the distinct
        # "not installed" message, so a deployment missing numpy fails with a
        # clear diagnostic rather than a runtime import crash.
        def unavailable_numpy(root: str) -> bool:
            return root != "numpy"

        with patch("research_pipeline._import_root_available", unavailable_numpy):
            result = validate(
                "algorithm",
                "import numpy as np\ndef score_candidate(candidate, context):\n    return 1.0\n",
            )
        self.assertFalse(result["valid"])
        self.assertIn("numpy", result["error"])
        self.assertIn("not installed", result["error"])


class ConfirmedEscapeRegressionTests(_RejectionAssertions, unittest.TestCase):
    """Regression guard for every escape the red team confirmed.

    Each case is a construct that previously reached (or was one refactor away
    from reaching) a live module handle, a native-code loader, a frame object,
    or an exec/format surface.  All must fail closed at validation (valid:false)
    with a message that names the offending construct, so none of these gadgets
    can silently reopen if the AST validator is later changed.
    """

    def test_module_handle_via_attribute_chain_is_denied(self):
        # statistics.sys.modules["os"] -> a real module object -> arbitrary
        # code.  The 'modules'/'sys' attribute reads are denied.
        self.assert_rejected(
            "pre",
            "import statistics\n"
            "def pre_filter(candidate, context):\n"
            '    return bool(statistics.sys.modules["os"])\n',
            "modules",
            "sys",
        )

    def test_dangerous_numpy_submodule_imports_are_denied(self):
        # Native loaders (ctypeslib/f2py), stdlib re-exports (core.records),
        # and file I/O (lib) are denied anywhere in the dotted path, and a
        # from-import of the same submodule name is denied too.
        cases = [
            ("import numpy.ctypeslib\ndef pre_filter(candidate, context):\n    return True\n", "ctypeslib"),
            ("import numpy.f2py\ndef pre_filter(candidate, context):\n    return True\n", "f2py"),
            ("import numpy.core.records\ndef pre_filter(candidate, context):\n    return True\n", "core"),
            ("import numpy.testing\ndef pre_filter(candidate, context):\n    return True\n", "testing"),
            ("import numpy.lib\ndef pre_filter(candidate, context):\n    return True\n", "lib"),
        ]
        for source, needle in cases:
            with self.subTest(needle=needle):
                self.assert_rejected("pre", source, needle)
        # The from-import spelling is also rejected (categorically, before the
        # segment check even runs).
        self.assert_rejected(
            "pre",
            "from numpy import ctypeslib\ndef pre_filter(candidate, context):\n    return True\n",
            "from ... import",
            "not supported",
        )

    def test_numpy_attribute_traversal_to_native_surfaces_is_denied(self):
        # Reaching numpy's native surfaces by attribute (np.core, arr.ctypes)
        # is denied even though the numpy root import itself is allowed.
        cases = [
            ("pre", "import numpy as np\ndef pre_filter(candidate, context):\n    helper = np.core\n    return True\n", "core"),
            (
                "algorithm",
                'import numpy as np\n'
                'def score_candidate(candidate, context):\n'
                '    arr = np.array([1.0, 2.0])\n'
                '    helper = arr.ctypes\n'
                '    return 0.0\n',
                "ctypes",
            ),
        ]
        for stage, source, needle in cases:
            with self.subTest(needle=needle):
                self.assert_rejected(stage, source, needle)

    def test_yield_frame_gadget_is_rejected(self):
        # yield is fully forbidden: a generator exposes gi_frame whose f_back
        # walks out to host frames holding os/importlib.  With yield rejected,
        # no frame/generator/traceback object can be obtained at all.
        self.assert_rejected(
            "pre",
            "def leak(candidate):\n"
            "    box = yield candidate\n"
            "    return box\n"
            "\n"
            "def pre_filter(candidate, context):\n"
            "    return True\n",
            "yield",
            "unsupported",
        )

    def test_non_allowlisted_scientific_imports_are_denied(self):
        # scipy (installed here) and its submodules are not allowlisted, so
        # import scipy / import scipy.io / from scipy import io all fail closed.
        for source in (
            "import scipy\ndef pre_filter(candidate, context):\n    return True\n",
            "import scipy.io\ndef pre_filter(candidate, context):\n    return True\n",
        ):
            with self.subTest(source=source):
                self.assert_rejected("pre", source, "scipy")
        # `from scipy import io` is rejected by the categorical from-import ban.
        self.assert_rejected(
            "pre",
            "from scipy import io\ndef pre_filter(candidate, context):\n    return True\n",
            "from ... import",
            "not supported",
        )

    def test_reflection_builtins_and_dunder_import_are_denied(self):
        # getattr/type/eval/open are not in SAFE_BUILTINS_V2 -> unknown name;
        # __import__ is a dunder -> private/double-underscore rejection.
        for name in ("getattr", "type", "eval", "open"):
            with self.subTest(name=name):
                self.assert_rejected(
                    "pre",
                    f"def pre_filter(candidate, context):\n    return bool({name}(candidate))\n",
                    name,
                )
        self.assert_rejected(
            "pre",
            'def pre_filter(candidate, context):\n    module = __import__("os")\n    return True\n',
            "__import__",
            "underscore",
        )

    def test_str_format_exec_surface_is_denied(self):
        # "{}".format(...) reaches str.format, a documented format-string
        # exec/leak surface; the 'format' attribute read is denied.
        self.assert_rejected(
            "algorithm",
            'def score_candidate(candidate, context):\n    return len("{0}".format(candidate))\n',
            "format",
        )

    def test_surprise_submodule_imports_are_denied(self):
        # The import surface is an EXACT allowlist, not a segment denylist:
        # `import json.tool` re-exports pathlib.Path as a plain name (dodging the
        # attribute guard) -> arbitrary filesystem R/W.  Only the roots and the
        # vetted numpy submodules are importable; every other dotted module,
        # including innocuous-looking stdlib submodules, is refused.
        for source in (
            "import json.tool as jt\ndef score_candidate(candidate, context):\n    return float(len(jt.Path('/tmp/x').read_text()))\n",
            "import json.decoder\ndef score_candidate(candidate, context):\n    return 1.0\n",
            "import numpy.random.mtrand as m\ndef score_candidate(candidate, context):\n    return 1.0\n",
            "import collections.abc as a\ndef score_candidate(candidate, context):\n    return 1.0\n",
            "import numpy.core\ndef score_candidate(candidate, context):\n    return 1.0\n",
        ):
            with self.subTest(source=source.splitlines()[0]):
                self.assert_rejected("algorithm", source, "only these modules", "cannot import")

    def test_vetted_numpy_submodule_imports_are_allowed(self):
        # The narrowing must not break the numpy submodules researchers need.
        result = validate(
            "algorithm",
            "import numpy.linalg as la\nimport numpy as np\n"
            "def score_candidate(candidate, context):\n    return float(la.norm(np.array([3.0, 4.0])))\n",
        )
        self.assertTrue(result["valid"], result.get("error"))
        self.assertEqual([row.get("value") for row in result["results"]], [5.0, 5.0, 5.0])

    def test_module_reexport_alias_reachability_is_denied(self):
        # The systemic escape class: an allowlisted module re-exports another
        # module under a NON-denied alias (re.enum -> the enum module;
        # enum imports builtins as 'bltns' -> re.enum.bltns is real builtins;
        # json imports codecs -> json.codecs is real codecs).  A name denylist
        # cannot enumerate these aliases, so the runtime guard refuses ANY
        # attribute read whose result is a module outside the tiny safe set.
        # These fail at runtime (guard raises), so validate returns valid:false.
        cases = [
            "import re\ndef score_candidate(candidate, context):\n    b = re.enum.bltns\n    return float(len(b.open('/etc/hostname').read()))\n",
            "import re\ndef score_candidate(candidate, context):\n    return float(1 if re.enum else 0)\n",
            "import json\ndef score_candidate(candidate, context):\n    return float(len(json.codecs.open('/etc/hostname').read()))\n",
        ]
        for source in cases:
            with self.subTest(source=source.splitlines()[0]):
                result = validate("algorithm", source)
                self.assertFalse(result["valid"], f"module alias must be blocked:\n{source}")


class RuntimeIsolationTests(unittest.TestCase):
    def test_cross_row_mutation_of_shared_context_is_contained(self):
        # One row tries to poison the shared candidate pool; the entries are
        # read-only proxies, so the mutation raises for THAT row only and every
        # other row still sees its own uncorrupted value (not the poisoned 999).
        source = (
            "def post_filter(candidate, context):\n"
            "    pool = context['candidates']\n"
            "    if candidate['video_id'] == 'sample-recent':\n"
            "        pool[2]['popularity'] = 999.0\n"
            "    return float(pool[2]['popularity'])\n"
        )
        result = validate_filter_request({"stage": "post", "source": source, "samples": []})
        self.assertFalse(result["valid"])  # the mutating row errored
        values = [row.get("value") for row in result["results"] if "value" in row]
        self.assertTrue(values, "non-mutating rows should still produce a value")
        self.assertNotIn(999.0, values, "no row may observe the poisoned value")


class RuntimeContainmentTests(unittest.TestCase):
    def test_cpu_bomb_is_terminated_with_a_budget_error(self):
        source = "def pre_filter(candidate, context):\n    while True:\n        pass\n    return True\n"
        started_at = time.perf_counter()
        result = validate_filter_request({
            "stage": "pre",
            "source": source,
            "samples": [{"id": "bomb", "candidate": {}, "context": {}}],
        })
        elapsed = time.perf_counter() - started_at
        self.assertFalse(result["valid"])
        self.assertRegex(result["error"], r"(?i)(budget|limit|exceed)")
        # Terminated by the stage wall clock plus spawn grace, not hung.
        self.assertLess(elapsed, CUSTOM_FILTER_WALL_SECONDS + 5.0)

    @unittest.skipUnless(sys.platform.startswith("linux"), "RLIMIT_AS is not enforced on this platform")
    @unittest.skipIf(bool(os.getenv("SANDBOX_MEMORY_MB")), "a custom memory cap may allow the allocation")
    def test_two_gibibyte_numpy_allocation_fails_cleanly(self):
        source = (
            "import numpy as np\n"
            "\n"
            "def score_candidate(candidate, context):\n"
            '    big = np.zeros((2048, 1024, 1024), dtype="uint8")\n'
            "    return float(big[0, 0, 0])\n"
        )
        started_at = time.perf_counter()
        result = validate_filter_request({
            "stage": "algorithm",
            "source": source,
            "samples": [{"id": "huge", "candidate": {}, "context": {}}],
        })
        elapsed = time.perf_counter() - started_at
        self.assertFalse(result["valid"])
        self.assertTrue(result.get("error"))
        # An error report, not a hang or an unstructured worker crash.
        self.assertLess(elapsed, CUSTOM_FILTER_WALL_SECONDS + 7.0)


BOMB_FIRED = False


def _arm_bomb():
    global BOMB_FIRED
    BOMB_FIRED = True


class PickleBomb:
    """Unpickling this object calls _arm_bomb(): the classic pickle gadget a
    compromised child would use against a parent that calls recv()/loads()."""

    def __reduce__(self):
        return (_arm_bomb, ())


def pickle_bomb_runner(_task):
    return pickle.dumps(PickleBomb())


def oversized_runner(task):
    return b"[" * int(task["size"])


class BrokerIsolationTests(unittest.TestCase):
    """The long-lived HTTP broker must never trust bytes from the sandbox child:
    reports are JSON, size-capped, and shape-checked; nothing is unpickled."""

    def setUp(self):
        global BOMB_FIRED
        BOMB_FIRED = False

    def test_the_gadget_really_fires_when_unpickled(self):
        # Proves the following tests are meaningful.
        pickle.loads(pickle.dumps(PickleBomb()))
        self.assertTrue(BOMB_FIRED)

    def hostile_pool(self, runner_name: str, *, max_report_bytes: int = 4 * 1024 * 1024) -> SandboxWorkerPool:
        """A real template worker whose task processes run a hostile stand-in
        for a compromised child (defined below, imported by the worker)."""
        pool = SandboxWorkerPool(1, runner_module=__name__, runner_name=runner_name, preload=(),
                                 thread_cap_env=THREAD_CAP_ENV_VARS, max_report_bytes=max_report_bytes,
                                 max_tasks=100, max_rss_mb=1024)
        pool.start(wait=True)
        self.addCleanup(pool.close)
        return pool

    def test_pickle_payload_from_a_fake_child_is_rejected_without_executing(self):
        result = _decode_worker_report(pickle.dumps(PickleBomb()), "pre", 1)
        self.assertFalse(BOMB_FIRED)
        self.assertEqual(result.results, [])
        self.assertIn("invalid result", result.error)

        # Through the real path: a task process that writes a pickle (as a
        # compromised child would) instead of the JSON report contract.
        pool = self.hostile_pool("pickle_bomb_runner")
        outcome = pool.run({"stage": "pre"}, budget_seconds=5.0, grace_seconds=0.5, acquire_timeout=5.0)
        self.assertIsNotNone(outcome.report)
        result = _outcome_to_result(outcome, "pre", 1, 5.0)
        self.assertFalse(BOMB_FIRED)
        self.assertEqual(result.results, [])
        self.assertIn("invalid result", result.error)

    def test_oversized_report_is_refused_without_being_buffered(self):
        # The template stops reading at the cap and kills the task process;
        # the broker never receives more than the cap.
        pool = self.hostile_pool("oversized_runner", max_report_bytes=1024)
        outcome = pool.run({"size": 50 * 1024 * 1024}, budget_seconds=5.0, grace_seconds=0.5, acquire_timeout=5.0)
        self.assertTrue(outcome.oversized)
        self.assertIsNone(outcome.report)
        self.assertIn("oversized", _outcome_to_result(outcome, "algorithm", 1, 5.0).error)
        # The decoder itself also refuses a payload above the cap.
        with patch.object(research_pipeline, "MAX_WORKER_MESSAGE_BYTES", 16):
            self.assertIn("oversized", _decode_worker_report(b'{"results":[{"value":true}]}', "pre", 1).error)

    def test_decoder_enforces_exact_shapes(self):
        rejected = [
            (b"not json", "pre", 1),
            (b"[" * 100_000, "pre", 1),
            (b"[]", "pre", 0),
            (b'{"results":[{"value":true}],"extra":1}', "pre", 1),
            (b'{"results":[{"value":true},{"value":false}]}', "pre", 1),
            (b'{"results":"[]"}', "pre", 0),
            (b'{"results":[{"value":1}]}', "pre", 1),
            (b'{"results":[{"value":true}]}', "algorithm", 1),
            (b'{"results":[{"value":NaN}]}', "algorithm", 1),
            (b'{"results":[{"value":-Infinity}]}', "post", 1),
            (b'{"results":[{"value":"1"}]}', "algorithm", 1),
            (b'{"results":[{"value":1,"error":"x"}]}', "algorithm", 1),
            (b'{"results":[{"error":""}]}', "algorithm", 1),
            (b'{"results":[{"error":5}]}', "algorithm", 1),
            (b'{"results":[[true]]}', "pre", 1),
            (b'{"error":123}', "algorithm", 1),
            (b'{"error":""}', "algorithm", 1),
            (b'{"error":"x","results":[]}', "algorithm", 0),
            (b"\xff\xfe", "pre", 1),
        ]
        for raw, stage, rows in rejected:
            with self.subTest(raw=raw[:40], stage=stage):
                result = _decode_worker_report(raw, stage, rows)
                self.assertEqual(result.results, [])
                self.assertEqual(result.error, "The filter worker returned an invalid result.")

        accepted = _decode_worker_report(b'{"results":[{"value":true},{"error":"KeyError: x"}]}', "pre", 2)
        self.assertIsNone(accepted.error)
        self.assertEqual(accepted.results, [{"value": True}, {"error": "KeyError: x"}])
        accepted = _decode_worker_report(b'{"results":[{"value":1},{"value":2.5}]}', "algorithm", 2)
        self.assertEqual(accepted.results, [{"value": 1.0}, {"value": 2.5}])
        self.assertIsInstance(accepted.results[0]["value"], float)
        long_error = json.dumps({"error": "E" * (MAX_WORKER_ERROR_CHARS + 500)}).encode()
        self.assertEqual(len(_decode_worker_report(long_error, "pre", 1).error), MAX_WORKER_ERROR_CHARS)

    def test_real_child_reports_travel_as_json_end_to_end(self):
        source = "def pre_filter(candidate, context):\n    return candidate['x'] > 1\n"
        result = evaluate_filter_batch("pre", source, [({"x": 2}, {}), ({"y": 1}, {})])
        self.assertIsNone(result.error)
        self.assertEqual(result.results[0], {"value": True})
        self.assertIn("KeyError", result.results[1]["error"])

    @unittest.skipIf(sys.platform == "win32", "no resource module on Windows")
    def test_worker_limits_disable_core_dumps(self):
        # In a subprocess: the limits also cap CPU/address space and must not
        # apply to the test runner itself.
        probe = subprocess.run(
            [
                sys.executable,
                "-c",
                "import resource, research_pipeline as rp; rp._set_worker_limits(1.0); "
                "print(resource.getrlimit(resource.RLIMIT_CORE))",
            ],
            cwd=os.path.dirname(os.path.abspath(research_pipeline.__file__)),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(probe.returncode, 0, probe.stderr)
        self.assertEqual(probe.stdout.strip(), "(0, 0)")


if __name__ == "__main__":
    unittest.main()
