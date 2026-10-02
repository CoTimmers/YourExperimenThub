from __future__ import annotations

import unittest

import research_pipeline
import sandbox_surface


UPDATE_HINT = (
    "\nReview EVERY line above (a new name is a new capability researcher code can reach; "
    "add it to DENIED_ATTRIBUTE_NAMES if it touches files, processes, modules or reflection), "
    "then refresh the baseline:\n    recommender/.venv/bin/python recommender/sandbox_surface.py --update\n"
    "and commit it together with the pin that caused the change (requirements.txt / Dockerfile)."
)


class SandboxSurfaceBaselineTests(unittest.TestCase):
    """The committed baseline must itself be consistent with the sandbox rules."""

    def setUp(self):
        self.baseline = sandbox_surface.load_baseline()

    def test_baseline_covers_exactly_the_allowlisted_modules(self):
        self.assertEqual(set(self.baseline["modules"]), set(research_pipeline.ALLOWED_IMPORT_MODULES))
        for module_name, names in self.baseline["modules"].items():
            self.assertTrue(names, f"{module_name}: empty surface in the baseline")

    def test_baseline_contains_no_name_the_guard_would_refuse(self):
        for module_name, names in self.baseline["modules"].items():
            for name, kind in names.items():
                label = f"{module_name}.{name}"
                self.assertFalse(name.startswith("_") or "__" in name, label)
                self.assertNotIn(name, research_pipeline.DENIED_ATTRIBUTE_NAMES, label)
                if kind.startswith("module:"):
                    # Only the vetted numpy submodules may be reached as modules.
                    self.assertIn(kind[len("module:"):], research_pipeline._SAFE_MODULE_REACH_NAMES, label)


class SandboxSurfaceDriftTests(unittest.TestCase):
    """Fails when the pinned interpreter/numpy expose names the reviewed
    baseline does not know (or lose/retype known ones)."""

    def test_reachable_surface_matches_the_committed_baseline(self):
        baseline = sandbox_surface.load_baseline()
        running = sandbox_surface.python_minor()
        if baseline["python"] != running:
            self.skipTest(
                f"baseline is for Python {baseline['python']}, running {running}; "
                "CI enforces the snapshot on the pinned interpreter"
            )
        self.assertEqual(
            sandbox_surface.numpy_version(),
            baseline["numpy"],
            "numpy differs from the pinned baseline: install requirements.txt with --require-hashes, "
            "or (after review) refresh the baseline" + UPDATE_HINT,
        )
        drift = sandbox_surface.diff_surface(baseline["modules"], sandbox_surface.compute_surface())
        self.assertFalse(
            drift,
            "the attribute surface reachable from researcher code drifted from the reviewed baseline:\n"
            + "\n".join(drift)
            + UPDATE_HINT,
        )

    def test_diff_reports_added_removed_and_retyped_names(self):
        before = {"math": {"sqrt": "builtin_function_or_method", "pi": "float"}, "json": {"loads": "function"}}
        after = {"math": {"sqrt": "builtin_function_or_method", "pi": "int", "fma": "builtin_function_or_method"}, "numpy.ma": {"x": "class"}}
        drift = sandbox_surface.diff_surface(before, after)
        self.assertEqual(
            drift,
            [
                "- module json",
                "+ math.fma [builtin_function_or_method]",
                "~ math.pi [float -> int]",
                "+ module numpy.ma (1 reachable names)",
            ],
        )
        self.assertEqual(sandbox_surface.diff_surface(before, before), [])


if __name__ == "__main__":
    unittest.main()
