#!/usr/bin/env python3
"""Snapshot of the attribute surface researcher code can reach.

The sandbox is an attribute allow-by-default with a deny-list plus a runtime
guard, so its safety depends on the EXACT public names of the allowlisted
modules (numpy and the curated stdlib set) on the pinned interpreter.  An
unreviewed upgrade — a new numpy loader function, a stdlib module gaining a
file helper — silently widens what ``module.name`` can reach.

This module computes, for every module in ``ALLOWED_IMPORT_MODULES``, the set
of names that pass ``_guarded_getattr`` (i.e. that a researcher method can
actually read) together with the kind of object behind each name, and
``test_sandbox_surface.py`` fails when it differs from the committed baseline
``sandbox_surface_baseline.json``.

Update procedure (only after reviewing the diff the test prints):

    recommender/.venv/bin/python recommender/sandbox_surface.py --update

The baseline is tied to the pinned Python minor version and numpy version
(see requirements.txt / Dockerfile); the test skips on other interpreters and
CI enforces it on the pinned one.
"""

from __future__ import annotations

import importlib
import json
import os
import sys
import types
import warnings

import research_pipeline

BASELINE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sandbox_surface_baseline.json")


def python_minor() -> str:
    return f"{sys.version_info.major}.{sys.version_info.minor}"


def numpy_version() -> str:
    import numpy

    return str(numpy.__version__)


def _kind(value: object) -> str:
    if isinstance(value, types.ModuleType):
        return f"module:{getattr(value, '__name__', '?')}"
    if isinstance(value, type):
        return "class"
    return type(value).__qualname__


def compute_surface() -> dict[str, dict[str, str]]:
    """{module name: {reachable attribute name: kind}} for every allowlisted
    module, using the very same guard the sandbox applies at runtime."""
    surface: dict[str, dict[str, str]] = {}
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        for module_name in sorted(research_pipeline.ALLOWED_IMPORT_MODULES):
            module = importlib.import_module(module_name)
            reachable: dict[str, str] = {}
            for name in sorted(set(dir(module))):
                try:
                    value = research_pipeline._guarded_getattr(module, name)
                except Exception:
                    # Denied by the guard, or a lazily-removed numpy alias.
                    continue
                reachable[name] = _kind(value)
            surface[module_name] = reachable
    return surface


def build_baseline() -> dict[str, object]:
    return {
        "python": python_minor(),
        "numpy": numpy_version(),
        "modules": compute_surface(),
    }


def load_baseline(path: str = BASELINE_PATH) -> dict[str, object]:
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def write_baseline(path: str = BASELINE_PATH) -> dict[str, object]:
    baseline = build_baseline()
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(baseline, handle, indent=1, sort_keys=True)
        handle.write("\n")
    return baseline


def diff_surface(
    expected: dict[str, dict[str, str]],
    actual: dict[str, dict[str, str]],
) -> list[str]:
    """Human-readable drift lines; empty when the surfaces match."""
    lines: list[str] = []
    for module_name in sorted(set(expected) | set(actual)):
        before = expected.get(module_name)
        after = actual.get(module_name)
        if before is None:
            lines.append(f"+ module {module_name} ({len(after or {})} reachable names)")
            continue
        if after is None:
            lines.append(f"- module {module_name}")
            continue
        for name in sorted(set(before) | set(after)):
            if name not in before:
                lines.append(f"+ {module_name}.{name} [{after[name]}]")
            elif name not in after:
                lines.append(f"- {module_name}.{name} [{before[name]}]")
            elif before[name] != after[name]:
                lines.append(f"~ {module_name}.{name} [{before[name]} -> {after[name]}]")
    return lines


def main(argv: list[str]) -> int:
    if argv == ["--update"]:
        baseline = write_baseline()
        total = sum(len(names) for names in baseline["modules"].values())  # type: ignore[union-attr]
        print(f"wrote {BASELINE_PATH} (python {baseline['python']}, numpy {baseline['numpy']}, {total} names)")
        return 0
    if argv:
        print(__doc__, file=sys.stderr)
        return 2
    baseline = load_baseline()
    drift = diff_surface(baseline["modules"], compute_surface())  # type: ignore[arg-type]
    if not drift:
        print("sandbox surface matches the committed baseline")
        return 0
    print("\n".join(drift))
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
