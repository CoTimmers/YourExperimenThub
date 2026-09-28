"""Python implementation of the research recommendation pipeline.

The public HTTP layer lives in :mod:`main`.  The built-in ranking contract has
no third-party dependencies; researcher-defined methods may additionally import
an allowlisted stack (numpy plus curated stdlib modules) inside the sandbox
child process when numpy is installed.

Researcher-defined filters and algorithms are Python, but they are not executed
in the HTTP process.  A strict AST validator accepts a small module — imports
from an allowlist (full dotted path checked; dangerous submodules such as
numpy.ctypeslib/numpy.core are refused), module-level constants and helper
functions, loops, comprehensions, try/except, and one entry function per stage —
and the module is evaluated in a short-lived child process with restricted
builtins, a guarded ``__import__``, capped BLAS threading, and CPU/memory/file
limits.  Wall-clock budgets are tunable through the SANDBOX_STAGE_WALL_SECONDS,
SANDBOX_PIPELINE_WALL_SECONDS, and SANDBOX_MEMORY_MB environment variables.

The sandbox blocks the known in-process escape gadgets: reflection via
dunder/frame attributes (``yield`` is forbidden so no frame/generator object is
reachable); native-code submodules (rejected at import); and — the systemic one
— module handles re-exported under arbitrary aliases (``statistics.sys``,
``re.enum.bltns``, ``json.codecs``).  A name denylist cannot enumerate every
such alias, so every attribute READ is rewritten to run through
``_guarded_getattr``, which refuses any result that is a module object outside a
tiny safe set (numpy and its safe submodules).  That is a type check on the
result, not a name enumeration, so it holds no matter the alias.  Even so, an
attribute allow-by-default sandbox around numpy is defense in depth, NOT a hard
boundary.
The security boundary for untrusted tenants is the deployment: the recommender
container is non-root, read-only, capability-dropped, on an egress-less internal
network, and its image contains no application secrets (see ARCHITECTURE.md).
"""

from __future__ import annotations

import ast
import copy
from dataclasses import dataclass
from datetime import datetime
import importlib
import importlib.util
import json
import math
import multiprocessing
from multiprocessing.connection import Connection
import numbers
import os
import re
import signal
import time
import types
from typing import Any, Mapping, Sequence


def _bounded_int_env(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        return min(maximum, max(minimum, int(os.getenv(name, str(default)))))
    except ValueError:
        return default


def _bounded_float_env(name: str, default: float, minimum: float, maximum: float) -> float:
    try:
        return min(maximum, max(minimum, float(os.getenv(name, str(default)))))
    except ValueError:
        return default


MAX_CUSTOM_SOURCE_CHARS = 50_000
MAX_VALIDATION_SAMPLES = 20
MAX_CANDIDATES = 500
MAX_INTERACTIONS = 25_000
MAX_AST_NODES = 4_000
MAX_AST_DEPTH = 64
MAX_LITERAL_STRING_CHARS = 10_000
CUSTOM_FILTER_WALL_SECONDS = _bounded_float_env("SANDBOX_STAGE_WALL_SECONDS", 3.0, 0.5, 10.0)
# A ranking request may run a researcher-defined pre-filter, algorithm, and
# post-filter.  Each stage keeps its own wall-clock ceiling, while the shared
# deadline prevents three sequential slow components from overrunning the
# Node client's request budget.
CUSTOM_PIPELINE_WALL_SECONDS = _bounded_float_env("SANDBOX_PIPELINE_WALL_SECONDS", 8.0, 1.0, 30.0)
# Address-space cap for the sandbox child; numpy workloads need real headroom.
SANDBOX_MEMORY_MB = _bounded_int_env("SANDBOX_MEMORY_MB", 512, 128, 4096)
# Grace added to the parent's poll budget so process spawn (and, when the
# source imports modules, the scientific-stack preload in the child) is not
# billed against the researcher's stage budget.
SPAWN_GRACE_SECONDS = 0.5
IMPORT_GRACE_SECONDS = 2.0
MAX_WARNINGS = 20
MAX_WARNING_CHARS = 500

PRE_FILTER_METHOD_ORDER = (
    "exclude-seen",
    "exclude-disliked",
    "recent-content",
    "minimum-engagement",
    "preferred-tags",
)
POST_FILTER_METHOD_ORDER = (
    "mmr-diversity",
    "novelty",
    "serendipity",
    "provider-fairness",
    "freshness",
)
BUILTIN_ALGORITHM_IDS = (
    "popularity",
    "recency",
    "content-tags",
    "item-knn",
    "epsilon-greedy",
    "python-http",
)

TOKEN_RE = re.compile(r"[a-z0-9]+")


class RequestValidationError(ValueError):
    """The internal HTTP caller sent an invalid pipeline request."""


class PythonFilterValidationError(ValueError):
    """A researcher-defined Python function violates the safe contract."""

    def __init__(self, message: str, node: ast.AST | None = None):
        line = getattr(node, "lineno", None)
        column = getattr(node, "col_offset", None)
        prefix = ""
        if isinstance(line, int):
            prefix = f"Line {line}"
            if isinstance(column, int):
                prefix += f", column {column + 1}"
            prefix += ": "
        super().__init__(f"{prefix}{message}")


SAFE_BUILTINS_V2: dict[str, Any] = {
    "abs": abs,
    "all": all,
    "any": any,
    "bool": bool,
    "dict": dict,
    "divmod": divmod,
    "enumerate": enumerate,
    "filter": filter,
    "float": float,
    "frozenset": frozenset,
    "int": int,
    "isinstance": isinstance,
    "len": len,
    "list": list,
    "map": map,
    "max": max,
    "min": min,
    "pow": pow,
    "range": range,
    "repr": repr,
    "reversed": reversed,
    "round": round,
    "set": set,
    "sorted": sorted,
    "str": str,
    "sum": sum,
    "tuple": tuple,
    "zip": zip,
    # Exception types so try/except and raise work in researcher code.
    "Exception": Exception,
    "ArithmeticError": ArithmeticError,
    "ValueError": ValueError,
    "TypeError": TypeError,
    "KeyError": KeyError,
    "IndexError": IndexError,
    "ZeroDivisionError": ZeroDivisionError,
    "StopIteration": StopIteration,
    "RuntimeError": RuntimeError,
    "AssertionError": AssertionError,
}

# Roots researcher code may import.  Kept deliberately small: the numeric
# stdlib plus numpy, which covers the documented recommender use cases
# (collaborative filtering, linear algebra, statistics) with a containable
# surface.  scipy/pandas are intentionally NOT default-allowed: scipy lazily
# exposes every submodule (including scipy.io file readers/writers) through a
# module __getattr__, which cannot be contained by a static import check, and
# pandas drags in the same I/O surface.  An operator who accepts that surface
# can extend ALLOWED_IMPORT_ROOTS, but the shipped default stays numpy-only.
ALLOWED_IMPORT_ROOTS = frozenset({
    "math",
    "statistics",
    "random",
    "itertools",
    "functools",
    "collections",
    "heapq",
    "bisect",
    "json",
    "re",
    "datetime",
    "numpy",
})

# EXACT set of importable modules.  An import denylist is unsound: importing an
# allowed root's surprise submodule (e.g. `import json.tool`, which re-exports
# pathlib.Path as a plain name) binds a dangerous object under a name and dodges
# the attribute guard.  So imports are an allowlist as narrow as the attribute
# surface: the roots plus only the vetted numpy submodules researchers need.
# Any other dotted module — json.tool, numpy.core, numpy.random.mtrand — is
# refused at both validation and runtime.  Members of an allowed module are
# reached as attributes (module.name), which the runtime guard polices.
ALLOWED_IMPORT_MODULES = frozenset(ALLOWED_IMPORT_ROOTS) | {
    "numpy.linalg", "numpy.random", "numpy.fft", "numpy.polynomial", "numpy.ma",
}

# Attribute names researcher code may never read.  An attribute allow-by-default
# with a denylist is only safe because the *reachable* dangerous surface is
# closed here AND the frame/reflection gadget is removed (no yield, so no
# generator/frame object can be obtained; dunder names are rejected separately).
# Three families:
#   1. Module/reflection handles — reaching any of these yields a real module
#      (statistics.sys, numpy.core.records.os, ...) and thus arbitrary code.
#   2. Frame/generator/coroutine/traceback internals (single-underscore, so the
#      dunder rule misses them) — the f_back/f_globals walk that reaches os.
#   3. numpy/str file, exec, and format surfaces.
DENIED_ATTRIBUTE_NAMES = frozenset({
    # 1. modules and reflection
    "os", "sys", "modules", "builtins", "subprocess", "socket", "importlib",
    "ctypes", "ctypeslib", "f2py", "distutils", "testing", "core", "io",
    "weave", "misc", "lib", "pickle", "marshal", "shutil", "pathlib",
    "tempfile", "runpy", "code", "pdb", "inspect", "gc", "traceback",
    "threading", "asyncio", "ssl", "urllib", "http", "resource", "signal",
    "mmap", "platform", "sysconfig", "globals", "func_globals", "func_code",
    # numpy BitGenerator native-pointer surfaces (inert unless cffi is
    # installed, but denied so adding cffi to the image cannot open a hole).
    "cffi", "state_address",
    # 2. frame / generator / coroutine / traceback internals
    "f_back", "f_globals", "f_locals", "f_builtins", "f_code", "f_lasti",
    "f_lineno", "f_trace", "gi_frame", "gi_code", "gi_yieldfrom",
    "cr_frame", "cr_code", "cr_await", "ag_frame", "ag_code",
    "tb_frame", "tb_next", "tb_lasti", "tb_lineno",
    # 3. numpy / str file, exec, and format surfaces (json.loads/dumps stay
    #    allowed — parsing/serializing JSON is safe; 'loads'/'dumps' are NOT
    #    denied, but ndarray.dump(path) writes a file so 'dump' IS denied)
    "format", "format_map", "mro", "load", "save", "savez",
    "savez_compressed", "fromfile", "tofile", "memmap", "genfromtxt",
    "loadtxt", "savetxt", "fromregex", "add_newdoc", "DataSource", "dump",
    "source", "info", "lookfor", "who", "deprecate",
    "set_string_function", "load_library",
})

# Names researcher code may never rebind or delete.
_RESERVED_NAMES = frozenset({"candidate", "context"}) | frozenset(SAFE_BUILTINS_V2)

_IMPORT_ROOT_AVAILABILITY: dict[str, bool] = {}


def _import_root_available(root: str) -> bool:
    """Cheaply check (and cache) whether an allowlisted root is installed."""
    if root not in _IMPORT_ROOT_AVAILABILITY:
        try:
            _IMPORT_ROOT_AVAILABILITY[root] = importlib.util.find_spec(root) is not None
        except (ImportError, ValueError):
            _IMPORT_ROOT_AVAILABILITY[root] = False
    return _IMPORT_ROOT_AVAILABILITY[root]


EXPECTED_FUNCTION = {
    "pre": "pre_filter",
    "algorithm": "score_candidate",
    "post": "post_filter",
}


def _ast_depth(node: ast.AST) -> int:
    # Iterative so a hostile deeply nested tree cannot exhaust the Python
    # recursion limit before the depth cap rejects it.
    depth = 0
    stack: list[tuple[ast.AST, int]] = [(node, 1)]
    while stack:
        current, level = stack.pop()
        depth = max(depth, level)
        stack.extend((child, level + 1) for child in ast.iter_child_nodes(current))
    return depth


class _SafeFilterAstValidator(ast.NodeVisitor):
    """Accept a small Python module: allowlisted imports, module constants,
    helper functions, and exactly one entry function per stage.

    Name resolution is deliberately over-approximate (spec: module-wide bound
    names, not scope-accurate).  Over-permission surfaces as a runtime
    NameError which is caught per candidate — never under-permission.
    """

    _allowed_nodes = (
        ast.Module,
        ast.FunctionDef,
        ast.Lambda,
        ast.arguments,
        ast.arg,
        ast.Return,
        ast.Assign,
        ast.AugAssign,
        ast.AnnAssign,
        ast.Delete,
        ast.Expr,
        ast.If,
        ast.For,
        ast.While,
        ast.Break,
        ast.Continue,
        ast.Try,
        ast.ExceptHandler,
        ast.Raise,
        ast.Assert,
        ast.Pass,
        ast.Import,
        ast.ImportFrom,
        ast.alias,
        ast.Constant,
        ast.Name,
        ast.Load,
        ast.Store,
        ast.Del,
        ast.BoolOp,
        ast.And,
        ast.Or,
        ast.BinOp,
        ast.Add,
        ast.Sub,
        ast.Mult,
        ast.MatMult,
        ast.Div,
        ast.FloorDiv,
        ast.Mod,
        ast.Pow,
        ast.LShift,
        ast.RShift,
        ast.BitOr,
        ast.BitXor,
        ast.BitAnd,
        ast.UnaryOp,
        ast.Not,
        ast.USub,
        ast.UAdd,
        ast.Invert,
        ast.Compare,
        ast.Eq,
        ast.NotEq,
        ast.Lt,
        ast.LtE,
        ast.Gt,
        ast.GtE,
        ast.In,
        ast.NotIn,
        ast.Is,
        ast.IsNot,
        ast.IfExp,
        ast.NamedExpr,
        ast.Attribute,
        ast.Subscript,
        ast.Slice,
        ast.Starred,
        ast.List,
        ast.Tuple,
        ast.Set,
        ast.Dict,
        ast.ListComp,
        ast.SetComp,
        ast.DictComp,
        ast.GeneratorExp,
        ast.comprehension,
        ast.Call,
        ast.keyword,
        ast.JoinedStr,
        ast.FormattedValue,
        # NB: ast.Yield / ast.YieldFrom are deliberately absent.  A generator
        # object exposes gi_frame, and gi_frame.f_back walks out to the host
        # frames whose globals hold os/importlib — a universal sandbox escape.
        # Forbidding yield means researcher code can never obtain a frame,
        # generator, coroutine, or traceback object in the first place.
    )

    _module_statements = (
        ast.Import,
        ast.ImportFrom,
        ast.FunctionDef,
        ast.Assign,
        ast.AnnAssign,
        ast.AugAssign,
        ast.Expr,
    )

    def __init__(self, function_name: str):
        self.function_name = function_name
        self.bound_names = {"candidate", "context"}
        self.entry_node: ast.FunctionDef | None = None
        self.function_stack: list[ast.AST] = []

    def validate(self, tree: ast.Module) -> None:
        nodes = list(ast.walk(tree))
        if len(nodes) > MAX_AST_NODES:
            raise PythonFilterValidationError(
                f"The source is too complex (maximum {MAX_AST_NODES} syntax elements)."
            )
        if _ast_depth(tree) > MAX_AST_DEPTH:
            raise PythonFilterValidationError(
                f"The source is nested too deeply (maximum depth {MAX_AST_DEPTH})."
            )
        for statement in tree.body:
            if not isinstance(statement, self._module_statements):
                if not isinstance(statement, self._allowed_nodes):
                    raise PythonFilterValidationError(
                        f"Unsupported Python feature: {self._feature_label(statement)}.",
                        statement,
                    )
                raise PythonFilterValidationError(
                    "Only imports, assignments, and function definitions are supported at module level.",
                    statement,
                )
        entry_defs = [
            statement
            for statement in tree.body
            if isinstance(statement, ast.FunctionDef) and statement.name == self.function_name
        ]
        if not entry_defs:
            raise PythonFilterValidationError(
                f"Define a function named {self.function_name}(candidate, context)."
            )
        if len(entry_defs) > 1:
            raise PythonFilterValidationError(
                f"Define exactly one function named {self.function_name}(candidate, context).",
                entry_defs[1],
            )
        self.entry_node = entry_defs[0]

        # Module-wide bound names (over-approximate on purpose): function
        # names, all params, assignment/loop/comprehension/walrus targets,
        # import aliases, and except aliases.
        for node in nodes:
            if isinstance(node, ast.FunctionDef):
                self.bound_names.add(node.name)
            elif isinstance(node, ast.arg):
                self.bound_names.add(node.arg)
            elif isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
                self.bound_names.add(node.id)
            elif isinstance(node, ast.alias):
                self.bound_names.add(node.asname or node.name.partition(".")[0])
            elif isinstance(node, ast.ExceptHandler) and node.name:
                self.bound_names.add(node.name)

        self.visit(tree)

    @staticmethod
    def _check_identifier(name: str, node: ast.AST) -> None:
        if name.startswith("_") or "__" in name:
            raise PythonFilterValidationError("Private and double-underscore names are not supported.", node)

    def _check_rebind(self, name: str, node: ast.AST, action: str = "replace") -> None:
        if name in _RESERVED_NAMES or name == self.function_name:
            raise PythonFilterValidationError(f"Cannot {action} reserved name {name!r}.", node)

    def _check_module_path(self, module: str, node: ast.AST) -> None:
        for part in module.split("."):
            self._check_identifier(part, node)
        if module not in ALLOWED_IMPORT_MODULES:
            raise PythonFilterValidationError(
                f"Cannot import {module!r}. Only these modules may be imported: "
                f"{', '.join(sorted(ALLOWED_IMPORT_MODULES))}.",
                node,
            )
        if not _import_root_available(module.partition(".")[0]):
            raise PythonFilterValidationError(
                f"{module.partition('.')[0]} is not installed on this recommender deployment.",
                node,
            )

    @staticmethod
    def _feature_label(node: ast.AST) -> str:
        if isinstance(node, ast.ClassDef):
            return "class definitions"
        if isinstance(node, (ast.Global, ast.Nonlocal)):
            return "global/nonlocal declarations"
        if isinstance(node, (ast.With, ast.AsyncWith)):
            return "with blocks"
        if isinstance(node, (ast.AsyncFunctionDef, ast.Await, ast.AsyncFor)):
            return "async code"
        if isinstance(node, ast.Match):
            return "match statements"
        return type(node).__name__

    def generic_visit(self, node: ast.AST) -> None:
        if not isinstance(node, self._allowed_nodes):
            raise PythonFilterValidationError(
                f"Unsupported Python feature: {self._feature_label(node)}.", node
            )
        super().generic_visit(node)

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        self._check_identifier(node.name, node)
        if node.name in _RESERVED_NAMES:
            raise PythonFilterValidationError(f"Cannot replace reserved name {node.name!r}.", node)
        if node.decorator_list:
            raise PythonFilterValidationError("Decorators are not supported.", node.decorator_list[0])
        if node is self.entry_node:
            args = node.args
            if (
                [argument.arg for argument in args.args] != ["candidate", "context"]
                or args.posonlyargs
                or args.kwonlyargs
                or args.vararg is not None
                or args.kwarg is not None
                or args.defaults
                or args.kw_defaults
            ):
                raise PythonFilterValidationError(
                    f"Use the exact signature {self.function_name}(candidate, context) with no defaults or extra arguments.",
                    node,
                )
        elif node.name == self.function_name:
            raise PythonFilterValidationError(
                f"Only the module-level entry function may be named {self.function_name}.",
                node,
            )
        self.function_stack.append(node)
        try:
            self.generic_visit(node)
        finally:
            self.function_stack.pop()

    def visit_Lambda(self, node: ast.Lambda) -> None:
        self.function_stack.append(node)
        try:
            self.generic_visit(node)
        finally:
            self.function_stack.pop()

    def visit_arg(self, node: ast.arg) -> None:
        self._check_identifier(node.arg, node)
        # Helper params may shadow candidate/context (useful for delegation)
        # but never a builtin name.
        if node.arg in SAFE_BUILTINS_V2:
            raise PythonFilterValidationError(f"Cannot replace reserved name {node.arg!r}.", node)
        self.generic_visit(node)

    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            self._check_module_path(alias.name, node)
            self._check_rebind(alias.asname or alias.name.partition(".")[0], node)
            if alias.asname:
                self._check_identifier(alias.asname, node)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        # `from X import Y` binds Y directly as a NAME, bypassing the runtime
        # attribute guard: `from json import codecs` binds the codecs module and
        # `from numpy import load` binds the pickle-executing loader.  Only plain
        # `import module [as alias]` is supported, so every member is reached
        # through a guarded attribute access (module.name) or the import
        # allowlist.  This is the sound closure of the name-binding bypass.
        raise PythonFilterValidationError(
            "'from ... import ...' is not supported. Use 'import module' (optionally "
            "'import module as alias') and access members as module.name.",
            node,
        )

    def visit_Expr(self, node: ast.Expr) -> None:
        value = node.value
        is_docstring = isinstance(value, ast.Constant) and isinstance(value.value, str)
        if not is_docstring and not isinstance(value, ast.Call):
            raise PythonFilterValidationError(
                "Standalone expression statements must be docstrings or function calls.",
                node,
            )
        self.generic_visit(node)

    def visit_Name(self, node: ast.Name) -> None:
        self._check_identifier(node.id, node)
        if isinstance(node.ctx, (ast.Store, ast.Del)):
            self._check_rebind(node.id, node, "delete" if isinstance(node.ctx, ast.Del) else "replace")
        elif (
            isinstance(node.ctx, ast.Load)
            and node.id not in self.bound_names
            and node.id not in SAFE_BUILTINS_V2
        ):
            raise PythonFilterValidationError(
                f"Unknown name {node.id!r}. Use candidate, context, an allowlisted import, "
                "or a documented safe function.",
                node,
            )

    def visit_Attribute(self, node: ast.Attribute) -> None:
        if not isinstance(node.ctx, ast.Load):
            raise PythonFilterValidationError(
                "Attributes are read-only; assign to a local variable or a subscript instead.",
                node,
            )
        self._check_identifier(node.attr, node)
        if node.attr in DENIED_ATTRIBUTE_NAMES:
            hint = " Use an f-string instead." if node.attr in {"format", "format_map"} else ""
            raise PythonFilterValidationError(
                f"The attribute {node.attr!r} is not available in hosted researcher methods.{hint}",
                node,
            )
        self.generic_visit(node)

    def visit_Delete(self, node: ast.Delete) -> None:
        for target in node.targets:
            if not isinstance(target, (ast.Name, ast.Subscript)):
                raise PythonFilterValidationError(
                    "del supports only variable names and subscripts.",
                    target,
                )
        self.generic_visit(node)

    def visit_ExceptHandler(self, node: ast.ExceptHandler) -> None:
        if node.name:
            self._check_identifier(node.name, node)
            self._check_rebind(node.name, node)
        self.generic_visit(node)

    def visit_keyword(self, node: ast.keyword) -> None:
        if node.arg is not None:
            self._check_identifier(node.arg, node)
        self.generic_visit(node)

    def visit_comprehension(self, node: ast.comprehension) -> None:
        if node.is_async:
            raise PythonFilterValidationError("Unsupported Python feature: async code.", node.target)
        self.generic_visit(node)

    def visit_Constant(self, node: ast.Constant) -> None:
        value = node.value
        if not isinstance(value, (str, int, float, bool, type(None))):
            raise PythonFilterValidationError("Unsupported literal value.", node)
        if isinstance(value, str) and len(value) > MAX_LITERAL_STRING_CHARS:
            raise PythonFilterValidationError(
                f"String literals support at most {MAX_LITERAL_STRING_CHARS:,} characters.", node
            )
        if isinstance(value, float) and not math.isfinite(value):
            raise PythonFilterValidationError("Numeric literals must be finite.", node)
        if isinstance(value, int) and not isinstance(value, bool) and abs(value) > 10**15:
            raise PythonFilterValidationError("Integer literals are too large.", node)


def parse_and_validate_filter_source(stage: str, source: str) -> ast.Module:
    if stage not in EXPECTED_FUNCTION:
        raise PythonFilterValidationError("Stage must be 'pre', 'algorithm', or 'post'.")
    if not isinstance(source, str) or not source.strip():
        raise PythonFilterValidationError("Python source is required.")
    if len(source) > MAX_CUSTOM_SOURCE_CHARS:
        raise PythonFilterValidationError(
            f"Python source supports at most {MAX_CUSTOM_SOURCE_CHARS:,} characters."
        )
    try:
        tree = ast.parse(source, mode="exec")
    except SyntaxError as error:
        location = ""
        if error.lineno is not None:
            location = f"Line {error.lineno}"
            if error.offset is not None:
                location += f", column {error.offset}"
            location += ": "
        raise PythonFilterValidationError(f"{location}{error.msg}.") from None
    except (ValueError, MemoryError, RecursionError):
        # CPython's parser raises ValueError ("too many nested parentheses") or
        # MemoryError ("parser stack overflowed") on pathological but under-cap
        # sources; surface a clean validation error instead of a 500.
        raise PythonFilterValidationError(
            "The source is too complex to parse; simplify deeply nested expressions."
        ) from None
    try:
        _SafeFilterAstValidator(EXPECTED_FUNCTION[stage]).validate(tree)
    except RecursionError:
        raise PythonFilterValidationError(
            "The source is nested too deeply to validate."
        ) from None
    return tree


# BLAS/threading caps must be exported before numpy/scipy are first imported
# so a sandboxed batch cannot fan out onto every core.
_THREAD_CAP_ENV_VARS = (
    "OPENBLAS_NUM_THREADS",
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
    "VECLIB_MAXIMUM_THREADS",
)
# Public alias: main.py keeps exactly these when it scrubs the environment.
THREAD_CAP_ENV_VARS = _THREAD_CAP_ENV_VARS


def _imported_modules(tree: ast.Module) -> list[str]:
    """Module paths the source imports, in first-use order without duplicates."""
    modules: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            modules.append(node.module)
    return list(dict.fromkeys(modules))


def _guarded_import(
    name: str,
    globals: Mapping[str, Any] | None = None,
    locals: Mapping[str, Any] | None = None,
    fromlist: Sequence[str] = (),
    level: int = 0,
) -> Any:
    """Restricted ``__import__`` for sandboxed code: absolute imports of
    allowlisted roots only; delegates to the real import machinery."""
    if level != 0:
        raise ImportError("Relative imports are not supported in researcher methods.")
    # Exact-allowlist mirror of _check_module_path: a bypass of the AST layer
    # still cannot import json.tool / numpy.core / numpy.ctypeslib at runtime.
    # fromlist entries are checked too (belt-and-suspenders; from-imports are
    # already rejected at validation).
    if str(name) not in ALLOWED_IMPORT_MODULES:
        raise ImportError(
            f"Cannot import {name!r}. Only these modules may be imported: "
            f"{', '.join(sorted(ALLOWED_IMPORT_MODULES))}."
        )
    for member in fromlist or ():
        if f"{name}.{member}" not in ALLOWED_IMPORT_MODULES:
            raise ImportError(f"Cannot import {member!r} from {name!r}.")
    return __import__(name, globals, locals, fromlist, level)


# Module __name__ values that may be reached through an attribute access.  Any
# other module object is refused at runtime by _guarded_getattr, no matter what
# non-denied alias re-exports it (re.enum, enum.bltns, json.codecs, ...).  This
# is the SOUND closure of the module-reachability escape class: a name denylist
# cannot enumerate every stdlib re-export alias, but a type check on the result
# needs no enumeration.
_SAFE_MODULE_REACH_NAMES = frozenset(ALLOWED_IMPORT_ROOTS) | {
    "numpy.linalg", "numpy.random", "numpy.fft", "numpy.polynomial", "numpy.ma",
}

_GUARD_NAME = "__getattr_guard__"


def _guarded_getattr(obj: Any, name: str) -> Any:
    """Runtime attribute read for sandboxed code.  Every ``x.attr`` in a
    researcher method is rewritten into ``__getattr_guard__(x, 'attr')`` so that
    reaching a module object (the universal escape gadget) is refused unless the
    module is explicitly safe.  ``name`` is a compile-time constant that already
    passed the AST identifier/denylist checks; the re-checks here are defense in
    depth for a hypothetical transform bypass."""
    if not isinstance(name, str) or name.startswith("_") or "__" in name or name in DENIED_ATTRIBUTE_NAMES:
        raise AttributeError(f"Access to attribute {name!r} is not permitted.")
    value = getattr(obj, name)
    if isinstance(value, types.ModuleType):
        if getattr(value, "__name__", "") not in _SAFE_MODULE_REACH_NAMES:
            raise AttributeError(
                f"Reaching the {name!r} module through attribute access is not permitted."
            )
    return value


class _AttributeGuardTransformer(ast.NodeTransformer):
    """Rewrite every attribute READ into a guarded call.  Runs on the validated
    tree in the child, after the static checks and before compilation."""

    def visit_Attribute(self, node: ast.Attribute) -> ast.AST:
        self.generic_visit(node)
        if not isinstance(node.ctx, ast.Load):
            return node
        return ast.copy_location(
            ast.Call(
                func=ast.Name(id=_GUARD_NAME, ctx=ast.Load()),
                args=[node.value, ast.Constant(value=node.attr)],
                keywords=[],
            ),
            node,
        )


def _set_worker_limits(stage_wall_seconds: float) -> None:
    """Apply Unix process limits when available; unsupported limits are ignored.

    The CPU ceiling is relative to CPU already spent in this process (module
    preloading) so import cost is not billed to the researcher's budget.
    """
    try:
        import resource
    except ImportError:  # pragma: no cover - Python on Windows
        return
    cpu_spent = 0
    try:
        usage = resource.getrusage(resource.RUSAGE_SELF)
        cpu_spent = math.ceil(usage.ru_utime + usage.ru_stime)
    except (OSError, ValueError):  # pragma: no cover - degraded platform
        pass
    cpu_limit = cpu_spent + math.ceil(stage_wall_seconds) + 1
    memory_bytes = SANDBOX_MEMORY_MB * 1024 * 1024
    limits = (
        (getattr(resource, "RLIMIT_CPU", None), cpu_limit, cpu_limit),
        (getattr(resource, "RLIMIT_AS", None), memory_bytes, memory_bytes),
        (getattr(resource, "RLIMIT_FSIZE", None), 1 * 1024 * 1024, 1 * 1024 * 1024),
        # 64 (was 16): lazy scipy/numpy submodule imports need file headroom.
        (getattr(resource, "RLIMIT_NOFILE", None), 64, 64),
        # No core dumps: a crashing child must not write its memory (which
        # holds the candidate/interaction rows) anywhere.
        (getattr(resource, "RLIMIT_CORE", None), 0, 0),
    )
    for resource_id, soft, hard in limits:
        if resource_id is None:
            continue
        try:
            resource.setrlimit(resource_id, (soft, hard))
        except (OSError, ValueError):
            pass


MAX_WORKER_ERROR_CHARS = 2_000
# Upper bound for one child->parent report.  500 rows x a 2,000-char error is
# ~1 MB; anything near the cap is not a legitimate report.
MAX_WORKER_MESSAGE_BYTES = 4 * 1024 * 1024


def _short_error(error: BaseException) -> str:
    message = str(error).strip() or type(error).__name__
    return f"{type(error).__name__}: {message}"[:MAX_WORKER_ERROR_CHARS]


def _encode_worker_report(report: dict[str, Any]) -> bytes:
    """Child side of the IPC: JSON, never pickle.  ensure_ascii (the default)
    also keeps lone surrogates in error strings representable."""
    return json.dumps(report, separators=(",", ":"), allow_nan=False).encode("utf-8")


def _is_numpy_bool(value: Any) -> bool:
    # Detect a numpy boolean scalar without importing numpy at module load (it
    # may be absent, and the parent must stay import-light).  numpy < 2 names
    # the type "bool_"; numpy >= 2 names it "bool" (module still "numpy").
    cls = type(value)
    return cls.__name__ in {"bool_", "bool"} and cls.__module__.split(".")[0] == "numpy"


def _coerce_bool_result(value: Any) -> bool:
    """A pre_filter must yield a boolean; accept Python and numpy booleans."""
    if isinstance(value, bool):
        return value
    if _is_numpy_bool(value):
        return bool(value)
    raise TypeError("pre_filter must return True or False")


def _coerce_number_result(value: Any, function_name: str) -> float:
    """An algorithm/post_filter must yield a finite real number.  numpy integer
    and floating scalars (numbers.Real) are accepted alongside int/float; bool
    and numpy.bool_ are rejected so a boolean is never silently ranked as 0/1."""
    if isinstance(value, bool) or _is_numpy_bool(value) or not isinstance(value, numbers.Real):
        raise TypeError(f"{function_name} must return a number")
    numeric_value = float(value)
    if not math.isfinite(numeric_value):
        raise ValueError(f"{function_name} must return a finite number")
    return numeric_value


def _deep_freeze(value: Any) -> Any:
    """Recursively convert a value into a read-only form: dict -> mappingproxy,
    list/tuple/set -> tuple, leaving scalars untouched.  Any mutation attempt by
    researcher code then raises, at any nesting depth."""
    if isinstance(value, dict):
        return types.MappingProxyType({key: _deep_freeze(item) for key, item in value.items()})
    if isinstance(value, (list, tuple, set)):
        return tuple(_deep_freeze(item) for item in value)
    return value


def _freeze_shared_context(
    rows: list[tuple[dict[str, Any], dict[str, Any]]],
) -> None:
    """Deep-freeze context["interactions"]/["candidates"] so a custom stage that
    mutates a shared entry — at ANY nesting depth (an element dict, or a nested
    list such as candidate["tags"]) — raises a per-row error instead of
    corrupting every other row that shares the pool by reference.  Each shared
    sequence is frozen once, keyed by identity, because the shallow per-row
    context copies point at the same tuple object."""
    frozen: dict[int, Any] = {}
    for _candidate, context in rows:
        for key in ("interactions", "candidates"):
            sequence = context.get(key)
            if not isinstance(sequence, tuple):
                continue
            cached = frozen.get(id(sequence))
            if cached is None:
                cached = _deep_freeze(sequence)
                frozen[id(sequence)] = cached
            context[key] = cached


def _sandbox_worker(
    connection: Connection,
    stage: str,
    source: str,
    rows: list[tuple[dict[str, Any], dict[str, Any]]],
) -> None:
    try:
        # 1. Cap scientific-library threading before anything can import numpy.
        for variable in _THREAD_CAP_ENV_VARS:
            os.environ[variable] = "1"
        # 2. Re-validate in the child (defense in depth; the parent already
        #    validated the same source).
        tree = parse_and_validate_filter_source(stage, source)
        # 3. Preload exactly the modules the source imports, before resource
        #    limits, so import cost does not eat the researcher's CPU budget.
        for module_name in _imported_modules(tree):
            importlib.import_module(module_name)
        # 4. Resource limits, with the CPU ceiling relative to CPU spent above.
        _set_worker_limits(CUSTOM_FILTER_WALL_SECONDS)
        # 5. Rewrite every attribute read through the runtime module guard so a
        #    re-exported module alias (re.enum, json.codecs, ...) cannot reach
        #    builtins/os/etc., then execute the module.
        tree = _AttributeGuardTransformer().visit(tree)
        ast.fix_missing_locations(tree)
        builtins_v2: dict[str, Any] = dict(SAFE_BUILTINS_V2)
        builtins_v2["__import__"] = _guarded_import
        # A single globals dict gives module semantics: helper functions and
        # module-level state resolve for the entry function.  The guard lives in
        # globals under a dunder name researcher source can never write.
        globals_dict: dict[str, Any] = {"__builtins__": builtins_v2, _GUARD_NAME: _guarded_getattr}
        exec(compile(tree, "<researcher-python-method>", "exec"), globals_dict)
        function = globals_dict[EXPECTED_FUNCTION[stage]]
        # Freeze the shared context sequences' element dicts once so a row cannot
        # mutate an interaction/candidate entry and poison another row.
        _freeze_shared_context(rows)
        results: list[dict[str, Any]] = []
        for candidate, context in rows:
            try:
                value = function(candidate, context)
                if stage == "pre":
                    results.append({"value": _coerce_bool_result(value)})
                else:
                    numeric_value = _coerce_number_result(value, EXPECTED_FUNCTION[stage])
                    results.append({"value": numeric_value})
            except BaseException as error:  # child process must report per-item failures
                results.append({"error": _short_error(error)})
        connection.send_bytes(_encode_worker_report({"results": results}))
    except BaseException as error:
        try:
            connection.send_bytes(_encode_worker_report({"error": _short_error(error)}))
        except BaseException:
            pass
    finally:
        connection.close()


@dataclass(frozen=True)
class FilterBatchResult:
    results: list[dict[str, Any]]
    error: str | None = None


def _decode_worker_report(raw_report: bytes, stage: str, expected_rows: int) -> FilterBatchResult:
    """Parent side of the IPC.  The bytes were produced by the process that ran
    untrusted code, so a sandbox escape there must not become code execution
    here: JSON only (a pickle is just malformed JSON), bounded size, and an
    exact shape — ``{"error": str}`` or ``{"results": [{"value": bool|finite
    number} | {"error": str}, ...]}`` with one entry per row.  Anything else is
    reported as an invalid result and discarded."""
    invalid = FilterBatchResult([], "The filter worker returned an invalid result.")
    if len(raw_report) > MAX_WORKER_MESSAGE_BYTES:
        return FilterBatchResult([], "The filter worker sent an oversized report.")
    try:
        report = json.loads(raw_report.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        return invalid
    if not isinstance(report, dict) or len(report) != 1:
        return invalid
    if "error" in report:
        error = report["error"]
        if not isinstance(error, str) or not error:
            return invalid
        return FilterBatchResult([], error[:MAX_WORKER_ERROR_CHARS])
    results = report.get("results")
    if not isinstance(results, list) or len(results) != expected_rows:
        return invalid
    validated: list[dict[str, Any]] = []
    for row in results:
        if not isinstance(row, dict) or len(row) != 1:
            return invalid
        if "error" in row:
            if not isinstance(row["error"], str) or not row["error"]:
                return invalid
            validated.append({"error": row["error"][:MAX_WORKER_ERROR_CHARS]})
            continue
        if "value" not in row:
            return invalid
        value = row["value"]
        if stage == "pre":
            if not isinstance(value, bool):
                return invalid
            validated.append({"value": value})
            continue
        # json.loads accepts NaN/Infinity literals, hence the finiteness check.
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return invalid
        number = float(value)
        if not math.isfinite(number):
            return invalid
        validated.append({"value": number})
    return FilterBatchResult(validated)


def _receive_worker_report(connection: Connection, stage: str, expected_rows: int) -> FilterBatchResult:
    """Read one bounded report from the child.  ``recv_bytes(maxlength=...)``
    rejects an oversized message from its length header without reading the
    payload (and never unpickles anything).  EOFError — the child died without
    reporting — propagates so the caller can inspect the exit code."""
    try:
        raw_report = connection.recv_bytes(maxlength=MAX_WORKER_MESSAGE_BYTES)
    except OSError:
        return FilterBatchResult([], "The filter worker sent an oversized report.")
    return _decode_worker_report(raw_report, stage, expected_rows)


def evaluate_filter_batch(
    stage: str,
    source: str,
    rows: Sequence[tuple[Mapping[str, Any], Mapping[str, Any]]],
    *,
    timeout_seconds: float | None = None,
) -> FilterBatchResult:
    """Validate and evaluate a custom function outside the HTTP process."""
    try:
        tree = parse_and_validate_filter_source(stage, source)
    except PythonFilterValidationError as error:
        return FilterBatchResult([], str(error))
    if len(rows) > MAX_CANDIDATES:
        return FilterBatchResult([], f"At most {MAX_CANDIDATES} candidates may be evaluated.")

    timeout = CUSTOM_FILTER_WALL_SECONDS if timeout_seconds is None else min(
        CUSTOM_FILTER_WALL_SECONDS,
        max(0.0, timeout_seconds),
    )
    if timeout <= 0:
        return FilterBatchResult([], "The custom pipeline exhausted its aggregate execution budget.")
    # The parent waits a little longer than the researcher budget: spawn
    # overhead always, plus preload overhead when the source imports modules.
    poll_timeout = timeout + SPAWN_GRACE_SECONDS
    if any(isinstance(node, (ast.Import, ast.ImportFrom)) for node in ast.walk(tree)):
        poll_timeout += IMPORT_GRACE_SECONDS

    serializable_rows = [(dict(candidate), dict(context)) for candidate, context in rows]
    process_context = multiprocessing.get_context("spawn")
    parent_connection, child_connection = process_context.Pipe(duplex=False)
    process = process_context.Process(
        target=_sandbox_worker,
        args=(child_connection, stage, source, serializable_rows),
        daemon=True,
    )
    try:
        process.start()
        child_connection.close()
        if parent_connection.poll(poll_timeout):
            try:
                report = _receive_worker_report(parent_connection, stage, len(rows))
            except EOFError:
                # The child exited without reporting: a kernel resource limit
                # (SIGXCPU from the CPU cap, or the memory cap) killed it
                # before the parent's wall-clock poll expired.
                process.join(timeout=0.2)
                exit_code = process.exitcode
                if exit_code is not None and exit_code < 0 and -exit_code == int(
                    getattr(signal, "SIGXCPU", 0)
                ):
                    return FilterBatchResult([], "The filter exhausted its CPU budget.")
                return FilterBatchResult(
                    [],
                    f"The filter worker was stopped by its resource limits (exit code {exit_code}).",
                )
            process.join(timeout=0.1)
            return report
        process.terminate()
        process.join(timeout=0.2)
        if process.is_alive() and hasattr(process, "kill"):
            process.kill()
            process.join(timeout=0.2)
        return FilterBatchResult(
            [],
            f"The filter exceeded its {timeout:.2f} second execution limit.",
        )
    except (EOFError, OSError) as error:
        return FilterBatchResult([], f"The filter worker failed: {error}.")
    finally:
        parent_connection.close()
        if process.is_alive():
            process.terminate()
            process.join(timeout=0.2)


def _default_validation_samples(stage: str) -> list[dict[str, Any]]:
    common = {
        "video_id": "sample-recent",
        "title": "Recent science documentary",
        "description": "An accessible walkthrough with practical examples.",
        "tags": ["science", "documentary"],
        "provider_id": "sample-provider",
        "view_count": 12_000,
        "like_count": 620,
        "dislike_count": 18,
        "comment_count": 85,
        "engagement": 14_650,
        "has_engagement_data": True,
        "age_days": 42.0,
        "has_publish_date": True,
        "freshness": 0.75,
        "popularity": 0.68,
        "tag_overlap": 2,
        "has_preference_history": True,
        "seen": False,
        "disliked": False,
    }
    base_candidates = [
        common,
        {**common, "video_id": "sample-seen", "seen": True, "age_days": 12.0, "freshness": 0.91},
        {
            **common,
            "video_id": "sample-old",
            "engagement": 2.0,
            "popularity": 0.05,
            "tag_overlap": 0,
            "age_days": 540.0,
            "freshness": 0.05,
        },
    ]
    # {**common} is a shallow copy, so all three would share common["tags"];
    # give each sample candidate independent nested values so a preview that
    # mutates candidate["tags"] cannot bleed across the default sample rows.
    base_candidates = [copy.deepcopy(candidate) for candidate in base_candidates]
    # Small non-empty candidates/interactions lists so editor previews exercise
    # the same context keys the runtime provides.
    sample_interactions = [
        _normalized_interaction({
            "videoId": "sample-recent",
            "userId": "sample-participant",
            "eventType": "like",
            "liked": "true",
            "watchTimeMs": 45_000,
            "createdAt": "2026-08-01T10:00:00Z",
        }),
        _normalized_interaction({
            "videoId": "sample-old",
            "userId": "sample-participant",
            "eventType": "rating",
            "rating": 2.0,
            "watchTimeMs": 8_000,
            "createdAt": "2026-08-03T18:30:00Z",
        }),
        _normalized_interaction({
            "videoId": "sample-seen",
            "userId": "another-participant",
            "eventType": "click",
            "createdAt": "2026-08-05T09:15:00Z",
        }),
    ]
    context = {
        "experiment_id": "sample-experiment",
        "participant_id": "sample-participant",
        "algorithm_id": "researcher-defined" if stage == "algorithm" else "popularity",
        "candidate_count": 3,
        "source_video_id": "",
        "interaction_count": 8,
        "positive_interaction_count": 3,
        "candidates": tuple(base_candidates),
        "interactions": tuple(sample_interactions),
    }
    candidates = base_candidates
    if stage == "algorithm":
        additions = [
            {"input_position": 1, "position_bias": 0.67, "collaborative_score": 4.2, "exploration_score": 0.18},
            {"input_position": 2, "position_bias": 0.33, "collaborative_score": 1.5, "exploration_score": 0.91},
            {"input_position": 3, "position_bias": 0.0, "collaborative_score": 0.1, "exploration_score": 0.54},
        ]
        candidates = [{**candidate, **addition} for candidate, addition in zip(candidates, additions)]
    elif stage == "post":
        additions = [
            {"base_score": 1.0, "rank": 1, "novelty": 0.1, "serendipity": 0.2, "provider_exposure": 0},
            {"base_score": 0.72, "rank": 2, "novelty": 0.8, "serendipity": 0.65, "provider_exposure": 0},
            {"base_score": 0.6, "rank": 3, "novelty": 0.35, "serendipity": 0.4, "provider_exposure": 2},
        ]
        candidates = [{**candidate, **addition} for candidate, addition in zip(candidates, additions)]
    return [
        {"id": candidate["video_id"], "candidate": candidate, "context": context}
        for candidate in candidates
    ]


def validate_filter_request(payload: Mapping[str, Any]) -> dict[str, Any]:
    stage = payload.get("stage")
    source = payload.get("source")
    if stage not in EXPECTED_FUNCTION:
        raise RequestValidationError("stage must be 'pre', 'algorithm', or 'post'")
    if not isinstance(source, str):
        raise RequestValidationError("source must be a string")
    raw_samples = payload.get("samples", [])
    if not isinstance(raw_samples, list) or len(raw_samples) > MAX_VALIDATION_SAMPLES:
        raise RequestValidationError(f"samples must contain at most {MAX_VALIDATION_SAMPLES} rows")
    samples = raw_samples or _default_validation_samples(stage)
    normalized: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for index, sample in enumerate(samples):
        if not isinstance(sample, dict):
            raise RequestValidationError("each validation sample must be an object")
        sample_id = sample.get("id", f"sample-{index + 1}")
        candidate = sample.get("candidate")
        context = sample.get("context")
        if not isinstance(sample_id, str) or not sample_id or len(sample_id) > 120:
            raise RequestValidationError("each validation sample requires a bounded string id")
        if sample_id in seen_ids:
            raise RequestValidationError("validation sample ids must be unique")
        if not isinstance(candidate, dict) or not isinstance(context, dict):
            raise RequestValidationError("each validation sample requires candidate and context objects")
        seen_ids.add(sample_id)
        normalized.append({"id": sample_id, "candidate": candidate, "context": context})

    batch = evaluate_filter_batch(
        stage,
        source,
        [(sample["candidate"], sample["context"]) for sample in normalized],
    )
    if batch.error:
        return {"valid": False, "error": batch.error}
    results: list[dict[str, Any]] = []
    first_error: str | None = None
    for sample, result in zip(normalized, batch.results):
        if "error" in result:
            error = str(result["error"])[:2_000]
            results.append({"id": sample["id"], "error": error})
            first_error = first_error or error
        else:
            results.append({"id": sample["id"], "value": result["value"]})
    if first_error:
        return {"valid": False, "error": first_error, "results": results}
    return {"valid": True, "results": results if raw_samples else results}


def _number(value: Any, default: float = 0.0) -> float:
    if isinstance(value, bool):
        return default
    try:
        result = float(value)
    except (TypeError, ValueError):
        return default
    return result if math.isfinite(result) else default


def _nonnegative(value: Any) -> float:
    return max(0.0, _number(value))


def _parse_metadata(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    if not isinstance(value, str) or not value:
        return {}
    try:
        parsed = json.loads(value)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _scalar_weight(value: Any) -> float:
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)) and math.isfinite(float(value)):
        return float(value)
    if not isinstance(value, str):
        return 0.0
    try:
        parsed = float(value)
        if math.isfinite(parsed):
            return parsed
    except ValueError:
        pass
    normalized = re.sub(r"[^a-z0-9]+", "", value.strip().lower())
    if normalized in {"true", "yes", "like", "liked", "positive", "relevant", "clicked", "selected"}:
        return 1.0
    if normalized in {"false", "no", "dislike", "disliked", "negative", "irrelevant"}:
        return -1.0
    return 0.0


def _interaction_weight(row: Mapping[str, Any]) -> float:
    weight = _number(row.get("rating"))
    liked = str(row.get("liked", "")).strip().lower()
    if liked in {"true", "like", "1", "yes"}:
        weight += 4.0
    elif liked in {"false", "dislike", "-1", "no"}:
        weight -= 3.0
    watch_time = _number(row.get("watchTimeMs"))
    if watch_time > 0:
        weight += min(5.0, watch_time / 30_000.0)
    event_type = re.sub(r"[^a-z0-9]+", "", str(row.get("eventType", "")).lower())
    extra = _parse_metadata(row.get("metadata"))
    if weight == 0 and "feedbackValue" in extra:
        weight += _scalar_weight(extra["feedbackValue"])
    if "clicked" in extra:
        weight += max(0.0, _scalar_weight(extra["clicked"]))
    if event_type in {"click", "recommendationchoice"} and weight == 0:
        weight += 1.0
    return weight


def _normalized_interaction(row: Mapping[str, Any], weight: float | None = None) -> dict[str, Any]:
    """Bounded interaction dict exposed to custom stages as context["interactions"].

    The weight uses :func:`_interaction_weight` so custom methods see the same
    signal as the built-in algorithms; pass a precomputed weight to avoid
    scoring the row twice.
    """
    return {
        "video_id": str(row.get("videoId", "")),
        "user_id": str(row.get("userId", row.get("participantId", ""))),
        "event_type": str(row.get("eventType", "")),
        "weight": _interaction_weight(row) if weight is None else weight,
        "watch_time_ms": _number(row.get("watchTimeMs")),
        "rating": _number(row.get("rating")),
        "created_at": str(row.get("createdAt", "")),
    }


def _tokens(value: Any) -> set[str]:
    if isinstance(value, list):
        value = " ".join(str(item) for item in value)
    return set(TOKEN_RE.findall(str(value or "").lower()))


def _candidate_tokens(candidate: Mapping[str, Any]) -> set[str]:
    return _tokens(
        f"{candidate.get('title', '')} {candidate.get('description', '')} "
        f"{' '.join(str(tag) for tag in candidate.get('tags', []) if isinstance(tag, str))}"
    )


def _overlap(left: set[str], right: set[str]) -> int:
    return len(left & right)


def _stable_hash(value: str) -> int:
    result = 2166136261
    for byte in value.encode("utf-8"):
        result ^= byte
        result = (result * 16777619) & 0xFFFFFFFF
    return result


def _parse_time(value: Any) -> float | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except (ValueError, OverflowError):
        return None


def _age_and_freshness(value: Any, now_timestamp: float) -> tuple[float, bool, float]:
    published = _parse_time(value)
    if published is None:
        return 0.0, False, 0.0
    age_days = max(0.0, (now_timestamp - published) / 86_400.0)
    return age_days, True, 1.0 / (1.0 + age_days / 30.0)


def _ranked_relevance(index: int, total: int) -> float:
    return 1.0 if total <= 1 else 1.0 - index / (total - 1)


def _token_similarity(left_tokens: set[str], right_tokens: set[str]) -> float:
    if not left_tokens or not right_tokens:
        return 0.0
    union = left_tokens | right_tokens
    return len(left_tokens & right_tokens) / len(union) if union else 0.0


def _bounded_warning(message: str) -> str:
    return message.strip()[:MAX_WARNING_CHARS]


def _custom_source(
    payload: Mapping[str, Any],
    key: str,
    legacy_key: str,
    default_name: str,
) -> tuple[str, str]:
    value = payload.get(key)
    if value is None:
        legacy = payload.get(legacy_key, "")
        return (default_name, legacy) if isinstance(legacy, str) and legacy.strip() else ("", "")
    if not isinstance(value, dict):
        raise RequestValidationError(f"{key} must be an object or null")
    name = value.get("name")
    source = value.get("source")
    if not isinstance(name, str) or not name.strip() or len(name) > 160:
        raise RequestValidationError(f"{key}.name must be a bounded non-empty string")
    if not isinstance(source, str) or not source.strip() or len(source) > MAX_CUSTOM_SOURCE_CHARS:
        raise RequestValidationError(f"{key}.source must contain bounded Python source")
    return name.strip(), source


def _validate_ranking_request(payload: Mapping[str, Any]) -> None:
    required_strings = ("experimentId", "participantId", "algorithmId")
    for key in required_strings:
        if not isinstance(payload.get(key), str) or not str(payload[key]).strip():
            raise RequestValidationError(f"{key} must be a non-empty string")
    candidates = payload.get("candidates")
    interactions = payload.get("interactions")
    if not isinstance(candidates, list) or not 1 <= len(candidates) <= MAX_CANDIDATES:
        raise RequestValidationError(f"candidates must contain 1 to {MAX_CANDIDATES} rows")
    if not isinstance(interactions, list) or len(interactions) > MAX_INTERACTIONS:
        raise RequestValidationError(f"interactions must contain at most {MAX_INTERACTIONS} rows")
    if any(not isinstance(candidate, dict) for candidate in candidates):
        raise RequestValidationError("each candidate must be an object")
    if any(not isinstance(interaction, dict) for interaction in interactions):
        raise RequestValidationError("each interaction must be an object")
    limit = payload.get("limit")
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= MAX_CANDIDATES:
        raise RequestValidationError(f"limit must be an integer from 1 to {MAX_CANDIDATES}")
    for key, supported in (
        ("preFilterMethods", PRE_FILTER_METHOD_ORDER),
        ("postFilterMethods", POST_FILTER_METHOD_ORDER),
    ):
        methods = payload.get(key)
        if not isinstance(methods, list) or len(methods) > len(supported):
            raise RequestValidationError(f"{key} is invalid")
        if any(method not in supported for method in methods):
            raise RequestValidationError(f"{key} contains an unknown method")


@dataclass
class _RankedCandidate:
    raw: dict[str, Any]
    original_index: int
    score: float
    variables: dict[str, Any]


def rank_experiment(payload: Mapping[str, Any]) -> dict[str, Any]:
    """Run all selected research stages in Python and return ranked IDs."""
    _validate_ranking_request(payload)
    experiment_id = str(payload["experimentId"])
    participant_id = str(payload["participantId"])
    algorithm_id = str(payload["algorithmId"])
    source_video_id = str(payload.get("sourceVideoId", ""))
    candidates = [dict(candidate) for candidate in payload["candidates"]]
    interactions = [dict(interaction) for interaction in payload["interactions"]]
    custom_pre_name, custom_pre_source = _custom_source(
        payload,
        "customPreFilter",
        "customPreFilterCode",
        "Researcher-defined pre-filter",
    )
    custom_algorithm_name, custom_algorithm_source = _custom_source(
        payload,
        "customAlgorithm",
        "customAlgorithmCode",
        "Researcher-defined algorithm",
    )
    custom_post_name, custom_post_source = _custom_source(
        payload,
        "customPostFilter",
        "customPostFilterCode",
        "Researcher-defined post-filter",
    )
    if custom_algorithm_source and custom_algorithm_name != algorithm_id:
        raise RequestValidationError("customAlgorithm.name must match algorithmId")
    if custom_algorithm_source and custom_algorithm_name in BUILTIN_ALGORITHM_IDS:
        raise RequestValidationError("customAlgorithm.name collides with a built-in algorithm")
    if algorithm_id not in BUILTIN_ALGORITHM_IDS and not custom_algorithm_source:
        raise RequestValidationError("algorithmId is not a supported built-in or configured custom algorithm")
    warnings: list[str] = []
    custom_deadline = time.monotonic() + CUSTOM_PIPELINE_WALL_SECONDS

    def evaluate_custom_stage(
        stage: str,
        source: str,
        rows: Sequence[tuple[Mapping[str, Any], Mapping[str, Any]]],
    ) -> FilterBatchResult:
        remaining = custom_deadline - time.monotonic()
        if remaining <= 0:
            return FilterBatchResult(
                [],
                f"The custom pipeline exhausted its {CUSTOM_PIPELINE_WALL_SECONDS:g} second aggregate execution budget.",
            )
        return evaluate_filter_batch(stage, source, rows, timeout_seconds=remaining)

    video_ids: set[str] = set()
    normalized_candidates: list[dict[str, Any]] = []
    for index, candidate in enumerate(candidates):
        video_id = candidate.get("videoId", candidate.get("id"))
        if not isinstance(video_id, str) or not video_id or video_id in video_ids:
            raise RequestValidationError("candidate video IDs must be non-empty and unique")
        video_ids.add(video_id)
        candidate["videoId"] = video_id
        candidate["position"] = max(1, int(_number(candidate.get("position"), index + 1)))
        tags = candidate.get("tags", [])
        candidate["tags"] = [str(tag) for tag in tags] if isinstance(tags, list) else []
        normalized_candidates.append(candidate)
    candidates = normalized_candidates
    candidate_tokens_by_id = {
        candidate["videoId"]: _candidate_tokens(candidate)
        for candidate in candidates
    }

    popularity: dict[str, float] = {}
    positive_users_by_video: dict[str, set[str]] = {}
    participant_seen: set[str] = set()
    participant_disliked: set[str] = set()
    participant_positive: set[str] = set()
    participant_interaction_count = 0
    participant_positive_interaction_count = 0
    history_titles: list[str] = []
    # Built once per request and shared by reference across every sandbox row
    # (context["interactions"]) so pickle memoization keeps large batches cheap.
    normalized_interactions: list[dict[str, Any]] = []
    for interaction in interactions:
        video_id = str(interaction.get("videoId", ""))
        user_id = str(interaction.get("userId", interaction.get("participantId", "")))
        weight = _interaction_weight(interaction)
        normalized_interactions.append(_normalized_interaction(interaction, weight))
        popularity[video_id] = popularity.get(video_id, 0.0) + weight
        if weight > 0 and video_id and user_id:
            positive_users_by_video.setdefault(video_id, set()).add(user_id)
        if user_id != participant_id or not video_id:
            continue
        participant_interaction_count += 1
        event_type = re.sub(r"[^a-z0-9]+", "", str(interaction.get("eventType", "")).lower())
        if event_type not in {"impression", "videounavailable"}:
            participant_seen.add(video_id)
        if weight > 0:
            participant_positive_interaction_count += 1
            participant_positive.add(video_id)
            metadata = _parse_metadata(interaction.get("metadata"))
            if isinstance(metadata.get("title"), str):
                history_titles.append(metadata["title"])
        elif weight < 0:
            participant_disliked.add(video_id)

    title_by_id = {candidate["videoId"]: str(candidate.get("title", "")) for candidate in candidates}
    history_titles.extend(title_by_id.get(video_id, "") for video_id in participant_positive)
    preference_tokens = _tokens(" ".join(history_titles))
    now_timestamp = time.time()

    def engagement(candidate: Mapping[str, Any]) -> float:
        return (
            _nonnegative(candidate.get("viewCount"))
            + 4.0 * _nonnegative(candidate.get("likeCount"))
            + 2.0 * _nonnegative(candidate.get("commentCount"))
            + max(0.0, popularity.get(str(candidate.get("videoId", "")), 0.0))
        )

    maximum_engagement = max([engagement(candidate) for candidate in candidates] + [0.0])

    def variables_for(candidate: Mapping[str, Any]) -> dict[str, Any]:
        video_id = str(candidate["videoId"])
        item_engagement = engagement(candidate)
        age_days, has_publish_date, freshness = _age_and_freshness(candidate.get("publishedAt"), now_timestamp)
        item_tokens = candidate_tokens_by_id[video_id]
        popularity_score = (
            math.log1p(item_engagement) / math.log1p(maximum_engagement)
            if maximum_engagement > 0
            else 0.0
        )
        return {
            "video_id": video_id,
            "title": str(candidate.get("title", "")),
            "description": str(candidate.get("description", "")),
            "tags": list(candidate.get("tags", [])),
            "provider_id": str(candidate.get("channelId", candidate.get("providerId", ""))),
            "view_count": _nonnegative(candidate.get("viewCount")),
            "like_count": _nonnegative(candidate.get("likeCount")),
            "dislike_count": _nonnegative(candidate.get("dislikeCount")),
            "comment_count": _nonnegative(candidate.get("commentCount")),
            "engagement": item_engagement,
            "has_engagement_data": bool(candidate.get("hasEngagementData", False)),
            "age_days": age_days,
            "has_publish_date": has_publish_date,
            "freshness": freshness,
            "popularity": popularity_score,
            "tag_overlap": _overlap(preference_tokens, item_tokens),
            "has_preference_history": bool(preference_tokens),
            "seen": video_id in participant_seen,
            "disliked": video_id in participant_disliked,
        }

    variable_by_id = {candidate["videoId"]: variables_for(candidate) for candidate in candidates}
    pre_selected = set(payload.get("preFilterMethods", []))
    eligible = list(candidates)
    recent_cutoff = now_timestamp - 365 * 86_400.0
    for method in PRE_FILTER_METHOD_ORDER:
        if method not in pre_selected:
            continue
        next_candidates: list[dict[str, Any]] = []
        for candidate in eligible:
            values = variable_by_id[candidate["videoId"]]
            keep = True
            if method == "exclude-seen":
                keep = not values["seen"]
            elif method == "exclude-disliked":
                keep = not values["disliked"]
            elif method == "recent-content":
                published = _parse_time(candidate.get("publishedAt"))
                keep = published is None or published >= recent_cutoff
            elif method == "minimum-engagement":
                keep = not values["has_engagement_data"] or values["engagement"] > 0
            elif method == "preferred-tags":
                keep = not values["has_preference_history"] or values["tag_overlap"] > 0
            if keep:
                next_candidates.append(candidate)
        eligible = next_candidates

    # candidates/interactions are shared by reference across every custom-stage
    # row (candidates holds the base per-candidate variable dicts in input
    # order).  They are exposed as TUPLES so one candidate's evaluation cannot
    # append to / clear / reassign elements of the pool and thereby poison a
    # later candidate's ranking; reads and iteration (the collaborative-filter
    # use case) are unaffected.  Rebinding a context key is per-row because the
    # child receives a shallow copy of context for each row.
    context = {
        "experiment_id": experiment_id,
        "participant_id": participant_id,
        "algorithm_id": algorithm_id,
        "candidate_count": len(eligible),
        "source_video_id": source_video_id,
        "interaction_count": participant_interaction_count,
        "positive_interaction_count": participant_positive_interaction_count,
        "candidates": tuple(variable_by_id[candidate["videoId"]] for candidate in candidates),
        "interactions": tuple(normalized_interactions),
    }
    if custom_pre_source and eligible:
        batch = evaluate_custom_stage(
            "pre",
            custom_pre_source,
            [(variable_by_id[candidate["videoId"]], context) for candidate in eligible],
        )
        if batch.error:
            warnings.append(_bounded_warning(
                f'Custom pre-filter "{custom_pre_name}" was skipped: {batch.error}'
            ))
        else:
            kept: list[dict[str, Any]] = []
            failures: list[str] = []
            for candidate, result in zip(eligible, batch.results):
                if "error" in result:
                    kept.append(candidate)  # fail open per candidate
                    failures.append(str(result["error"]))
                elif result.get("value") is True:
                    kept.append(candidate)
            eligible = kept
            if failures:
                warnings.append(_bounded_warning(
                    f'Custom pre-filter "{custom_pre_name}" failed for {len(failures)} candidate(s); '
                    f"those candidates were kept. First error: {failures[0]}"
                ))

    max_position = max([int(candidate["position"]) for candidate in eligible] + [1])

    def base_popularity(candidate: Mapping[str, Any]) -> float:
        return float(variable_by_id[str(candidate["videoId"])]["popularity"])

    def exploration_score(candidate: Mapping[str, Any]) -> float:
        return (
            _stable_hash(f"{experiment_id}:{participant_id}:{candidate['videoId']}") % 1000
        ) / 1000.0

    latest_positive_id = next(
        (
            str(interaction.get("videoId", ""))
            for interaction in reversed(interactions)
            if str(interaction.get("userId", interaction.get("participantId", ""))) == participant_id
            and _interaction_weight(interaction) > 0
        ),
        "",
    )
    latest_users = positive_users_by_video.get(latest_positive_id, set())
    source_users = positive_users_by_video.get(source_video_id, set())
    # Preserve the previous item-kNN formula while avoiding a full scan of the
    # participant's positive videos for every candidate. Each user count is the
    # number of positive-history items that user also engaged with.
    participant_history_count_by_user: dict[str, int] = {}
    for positive_video_id in participant_positive:
        for user_id in positive_users_by_video.get(positive_video_id, set()):
            participant_history_count_by_user[user_id] = (
                participant_history_count_by_user.get(user_id, 0) + 1
            )

    def item_knn(candidate: Mapping[str, Any]) -> float:
        candidate_users = positive_users_by_video.get(str(candidate["videoId"]), set())
        comparison_users = source_users or latest_users
        direct_overlap = len(candidate_users & comparison_users)
        if direct_overlap:
            return direct_overlap * 10.0 + base_popularity(candidate)
        history_overlap = sum(
            participant_history_count_by_user.get(user_id, 0)
            for user_id in candidate_users
        )
        return history_overlap * 5.0 + base_popularity(candidate)

    def algorithm_score(candidate: Mapping[str, Any]) -> float:
        video_id = str(candidate["videoId"])
        values = variable_by_id[video_id]
        position_bias = (max_position - int(candidate["position"])) / max_position
        popularity_score = base_popularity(candidate)
        content_score = values["tag_overlap"]
        if algorithm_id == "popularity":
            return popularity_score + position_bias * 0.01
        if algorithm_id == "recency":
            return values["freshness"] * 100.0 + position_bias * 0.1
        if algorithm_id == "content-tags":
            return content_score * 8.0 + popularity_score * 0.2 + position_bias * 0.01
        if algorithm_id == "item-knn":
            return item_knn(candidate) + position_bias * 0.01
        if algorithm_id == "epsilon-greedy":
            explore = exploration_score(candidate) >= 0.8
            return popularity_score * 0.85 + (25.0 + 1.0 - position_bias if explore else 0.0) + position_bias * 0.01
        if algorithm_id == "python-http":
            return popularity_score * 0.45 + values["freshness"] * 20.0 + content_score * 3.0 + position_bias * 0.01
        # A configured custom method gets its own score below. This popularity
        # score is the deterministic fail-safe for a rejected/timed-out custom
        # implementation or an individual candidate error.
        return popularity_score + position_bias * 0.01

    scored_candidates = [
        _RankedCandidate(candidate, index, algorithm_score(candidate), variable_by_id[candidate["videoId"]])
        for index, candidate in enumerate(eligible)
    ]
    if custom_algorithm_source and scored_candidates:
        algorithm_rows: list[tuple[dict[str, Any], dict[str, Any]]] = []
        for item in scored_candidates:
            position = int(item.raw["position"])
            position_bias = (max_position - position) / max_position
            algorithm_rows.append(({
                **item.variables,
                "input_position": position,
                "position_bias": position_bias,
                "collaborative_score": item_knn(item.raw),
                "exploration_score": exploration_score(item.raw),
            }, {**context, "candidate_count": len(scored_candidates)}))
        batch = evaluate_custom_stage("algorithm", custom_algorithm_source, algorithm_rows)
        if batch.error:
            warnings.append(_bounded_warning(
                f'Custom algorithm "{custom_algorithm_name}" used the popularity fail-safe: {batch.error}'
            ))
        else:
            failures: list[str] = []
            for item, result in zip(scored_candidates, batch.results):
                if "error" in result:
                    failures.append(str(result["error"]))
                else:
                    item.score = float(result["value"])
            if failures:
                warnings.append(_bounded_warning(
                    f'Custom algorithm "{custom_algorithm_name}" failed for {len(failures)} candidate(s); '
                    f"their popularity fail-safe scores were used. First error: {failures[0]}"
                ))

    ranked = sorted(
        scored_candidates,
        key=lambda item: (-item.score, item.original_index),
    )

    def novelty(item: _RankedCandidate) -> float:
        return 1.0 / (1.0 + math.log1p(max(0.0, item.variables["engagement"])))

    def serendipity(item: _RankedCandidate) -> float:
        item_tokens = candidate_tokens_by_id[str(item.raw["videoId"])]
        if preference_tokens and item_tokens:
            similarity = _overlap(preference_tokens, item_tokens) / max(
                1, min(len(preference_tokens), len(item_tokens))
            )
        else:
            similarity = (
                _stable_hash(f"{experiment_id}:{participant_id}:{item.raw['videoId']}") % 1000
            ) / 1000.0
        return 1.0 - similarity

    post_selected = set(payload.get("postFilterMethods", []))
    for method in POST_FILTER_METHOD_ORDER:
        if method not in post_selected or len(ranked) <= 1:
            continue
        if method in {"novelty", "serendipity", "freshness"}:
            utilities: list[tuple[float, int, _RankedCandidate]] = []
            for index, item in enumerate(ranked):
                relevance = _ranked_relevance(index, len(ranked))
                if method == "novelty":
                    utility = relevance * 0.75 + novelty(item) * 0.25
                elif method == "serendipity":
                    utility = relevance * 0.8 + serendipity(item) * 0.2
                else:
                    utility = relevance * 0.8 + item.variables["freshness"] * 0.2
                item.score = utility
                utilities.append((utility, index, item))
            ranked = [item for _, _, item in sorted(utilities, key=lambda row: (-row[0], row[1]))]
            continue
        if method == "provider-fairness":
            remaining = list(ranked)
            previous_order = list(ranked)
            relevance_by_video_id = {
                str(item.raw["videoId"]): _ranked_relevance(index, len(previous_order))
                for index, item in enumerate(previous_order)
            }
            selected: list[_RankedCandidate] = []
            provider_counts: dict[str, int] = {}
            while remaining:
                best_index = 0
                best_utility = -math.inf
                for index, item in enumerate(remaining):
                    provider = item.variables["provider_id"] or f"item:{item.raw['videoId']}"
                    utility = relevance_by_video_id[str(item.raw["videoId"])] - provider_counts.get(provider, 0) * 0.25
                    if utility > best_utility:
                        best_utility = utility
                        best_index = index
                chosen = remaining.pop(best_index)
                chosen.score = best_utility
                selected.append(chosen)
                provider = chosen.variables["provider_id"] or f"item:{chosen.raw['videoId']}"
                provider_counts[provider] = provider_counts.get(provider, 0) + 1
            ranked = selected
            continue
        if method == "mmr-diversity":
            remaining = list(ranked)
            previous_order = list(ranked)
            relevance_by_video_id = {
                str(item.raw["videoId"]): _ranked_relevance(index, len(previous_order))
                for index, item in enumerate(previous_order)
            }
            max_similarity_by_video_id = {
                str(item.raw["videoId"]): 0.0
                for item in remaining
            }
            selected: list[_RankedCandidate] = []
            while remaining:
                best_index = 0
                best_utility = -math.inf
                for index, item in enumerate(remaining):
                    video_id = str(item.raw["videoId"])
                    utility = (
                        relevance_by_video_id[video_id] * 0.55
                        - max_similarity_by_video_id[video_id] * 0.45
                    )
                    if utility > best_utility:
                        best_utility = utility
                        best_index = index
                chosen = remaining.pop(best_index)
                chosen.score = best_utility
                selected.append(chosen)
                chosen_video_id = str(chosen.raw["videoId"])
                chosen_tokens = candidate_tokens_by_id[chosen_video_id]
                # MMR only needs the maximum similarity to any already selected
                # item. Updating that maximum once per chosen item reduces the
                # implementation from repeated cubic tokenization to O(n²).
                for item in remaining:
                    video_id = str(item.raw["videoId"])
                    similarity = _token_similarity(
                        candidate_tokens_by_id[video_id],
                        chosen_tokens,
                    )
                    if similarity > max_similarity_by_video_id[video_id]:
                        max_similarity_by_video_id[video_id] = similarity
            ranked = selected

    if custom_post_source and ranked:
        provider_counts: dict[str, int] = {}
        post_rows: list[tuple[dict[str, Any], dict[str, Any]]] = []
        for index, item in enumerate(ranked):
            provider = item.variables["provider_id"] or f"item:{item.raw['videoId']}"
            exposure = provider_counts.get(provider, 0)
            provider_counts[provider] = exposure + 1
            post_rows.append(({
                **item.variables,
                "base_score": _ranked_relevance(index, len(ranked)),
                "rank": index + 1,
                "novelty": novelty(item),
                "serendipity": serendipity(item),
                "provider_exposure": exposure,
            }, {**context, "candidate_count": len(ranked)}))
        batch = evaluate_custom_stage("post", custom_post_source, post_rows)
        if batch.error:
            warnings.append(_bounded_warning(
                f'Custom post-filter "{custom_post_name}" was skipped: {batch.error}'
            ))
        else:
            scored: list[tuple[float, int, _RankedCandidate]] = []
            failures: list[str] = []
            for index, (item, result) in enumerate(zip(ranked, batch.results)):
                fallback_score = _ranked_relevance(index, len(ranked))
                if "error" in result:
                    failures.append(str(result["error"]))
                    utility = fallback_score
                else:
                    utility = float(result["value"])
                item.score = utility
                scored.append((utility, index, item))
            ranked = [item for _, _, item in sorted(scored, key=lambda row: (-row[0], row[1]))]
            if failures:
                warnings.append(_bounded_warning(
                    f'Custom post-filter "{custom_post_name}" failed for {len(failures)} candidate(s); '
                    f"their prior ranking scores were preserved. First error: {failures[0]}"
                ))

    limit = min(int(payload["limit"]), len(ranked))
    response: dict[str, Any] = {
        "items": [
            {
                "videoId": item.raw["videoId"],
                "score": round(float(item.score), 12),
                "reason": algorithm_id[:500],
            }
            for item in ranked[:limit]
        ]
    }
    if warnings:
        response["warnings"] = warnings[:MAX_WARNINGS]
    return response
