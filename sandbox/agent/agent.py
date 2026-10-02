#!/usr/bin/env python3
"""In-sandbox agent for researcher Python projects (contract P1).

Started by the executor as ``python -I /opt/yeh/agent.py --work /work/project``
inside a locked-down container; it speaks JSON lines: one request object per
line on stdin, one response object per line on stdout. Ops, in lifecycle order:

  {"op": "load", "files": {"recommender.py": "...", ...}}
      writes the project files under --work, imports ``recommender`` and
      instantiates ``Recommender()`` -> stage "load" (files/import/class
      lookup) or "init" (constructor). Response carries ``hasFit``.
  {"op": "fit", "dataset": {"videos": [...], "interactions": [...]}}
      calls ``fit(dataset)`` when the class defines it -> stage "fit".
  {"op": "rank", "request": {...}}
      calls ``rank(request)`` -> stage "rank" (exception) or "output"
      (result is not a {videoId: finite score} mapping over the request's
      candidates). Success carries ``scores``.
  {"op": "ping"}

Every request carries a random ``nonce`` that the response echoes, binding
each reply to its request. Every response: {"ok": bool, "op", "stage",
"nonce", "durationMs", "output"} plus ``error`` ({"type", "message",
"traceback", "location"}) on failure. ``output`` is the project's
print()/stderr text, capped at 16 KB per call. The agent writes exactly one
line per request and nothing else; the executor kills a sandbox that writes
to the protocol channel while no request is in flight.

Trust model: researcher code runs in THIS process, so nothing here is a
security boundary — the container is. The agent only (1) keeps the protocol
channel usable: the real stdin/stdout are moved to private descriptors, fd 0
becomes /dev/null and fd 1 is redirected to stderr so stray prints, C-level
writes or ``sys.stdout`` swaps never corrupt a response line; (2) reports
precise stages and a traceback limited to the project's own frames; (3) never
trusts its own input sizes (bounded line reader). The executor re-validates
every response as attacker-controlled data.
"""

from __future__ import annotations

import argparse
import collections.abc
import importlib
import io
import json
import math
import numbers
import os
import re
import sys
import time
import traceback
from typing import Any

PROTOCOL_VERSION = 2
MAX_NONCE_CHARS = 64
MAX_REQUEST_BYTES = 64 * 1024 * 1024
MAX_OUTPUT_CHARS = 16 * 1024
MAX_ERROR_CHARS = 2_000
MAX_TRACEBACK_CHARS = 4_000
MAX_TRACEBACK_FRAMES = 12
MAX_FILES = 20
MAX_FILE_CHARS = 200_000
MAX_TOTAL_CHARS = 500_000
FILE_PATH_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_-]*(/[A-Za-z0-9_][A-Za-z0-9_-]*){0,3}\.(py|json|txt|csv|md)$")
ENTRY_MODULE = "recommender"
ENTRY_FILE = "recommender.py"
ENTRY_CLASS = "Recommender"
ENV_SITE_DIR = "/opt/env/site-packages"


class ProjectError(Exception):
    """A failure attributable to the researcher's project, with its stage."""

    def __init__(self, stage: str, message: str, cause: BaseException | None = None):
        super().__init__(message)
        self.stage = stage
        self.cause = cause


class ProtocolError(Exception):
    """The executor (or whatever is on stdin) sent something invalid."""


class BoundedOutput(io.TextIOBase):
    """Text sink installed as sys.stdout/sys.stderr: keeps the first
    MAX_OUTPUT_CHARS characters written during one call, counts the rest."""

    def __init__(self, limit: int = MAX_OUTPUT_CHARS):
        self.limit = limit
        self._chunks: list[str] = []
        self._size = 0
        self._dropped = 0

    def writable(self) -> bool:
        return True

    @property
    def encoding(self) -> str:  # type: ignore[override]
        return "utf-8"

    def fileno(self) -> int:
        # Hide the protocol descriptor from `sys.stdout.fileno()` lookups.
        raise io.UnsupportedOperation("output is captured by the sandbox agent")

    def write(self, text: str) -> int:
        if not isinstance(text, str):
            text = str(text)
        room = self.limit - self._size
        if room > 0:
            piece = text[:room]
            self._chunks.append(piece)
            self._size += len(piece)
            self._dropped += len(text) - len(piece)
        else:
            self._dropped += len(text)
        return len(text)

    def flush(self) -> None:
        return None

    def take(self) -> str:
        text = "".join(self._chunks)
        if self._dropped:
            text += f"\n[output truncated: {self._dropped} more characters]"
        self._chunks, self._size, self._dropped = [], 0, 0
        return text


class Channel:
    """The protocol channel on private copies of the original stdin/stdout."""

    def __init__(self) -> None:
        self._in = os.dup(0)
        self._out = os.dup(1)
        os.set_inheritable(self._in, False)
        os.set_inheritable(self._out, False)
        devnull = os.open(os.devnull, os.O_RDWR)
        os.dup2(devnull, 0)  # researcher reads of stdin see EOF
        os.dup2(2, 1)  # C-level / fd-level stdout writes land on stderr
        os.close(devnull)
        self._buffer = bytearray()

    def read_line(self) -> bytes | None:
        """Next non-empty line without its newline, or None at EOF."""
        while True:
            newline = self._buffer.find(b"\n")
            if newline >= 0:
                line = bytes(self._buffer[:newline])
                del self._buffer[: newline + 1]
                if line.strip():
                    return line
                continue
            if len(self._buffer) > MAX_REQUEST_BYTES:
                raise ProtocolError(f"request line exceeds {MAX_REQUEST_BYTES} bytes")
            chunk = os.read(self._in, 1 << 20)
            if not chunk:
                if self._buffer.strip():
                    line = bytes(self._buffer)
                    self._buffer.clear()
                    return line
                return None
            self._buffer += chunk

    def send(self, message: dict[str, Any]) -> None:
        data = json.dumps(message, separators=(",", ":"), allow_nan=False).encode("utf-8") + b"\n"
        view = memoryview(data)
        while view:
            written = os.write(self._out, view)
            view = view[written:]


def _truncate(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def describe_error(error: BaseException, work_dir: str) -> dict[str, Any]:
    """Message + traceback restricted to frames inside the project directory."""
    type_name = type(error).__name__
    message = str(error).strip() or type_name
    location: dict[str, Any] | None = None
    prefix = work_dir.rstrip(os.sep) + os.sep
    if isinstance(error, SyntaxError):
        message = error.msg or message
        if error.filename and error.filename.startswith(prefix):
            location = {"file": os.path.relpath(error.filename, work_dir), "line": error.lineno}
    frames = [
        frame for frame in traceback.extract_tb(error.__traceback__)
        if isinstance(frame.filename, str) and frame.filename.startswith(prefix)
    ]
    rendered: list[str] = []
    for frame in frames[-MAX_TRACEBACK_FRAMES:]:
        relative = os.path.relpath(frame.filename, work_dir)
        rendered.append(f'  File "{relative}", line {frame.lineno}, in {frame.name}')
        if frame.line:
            rendered.append(f"    {frame.line.strip()}")
    if frames and location is None:
        last = frames[-1]
        location = {"file": os.path.relpath(last.filename, work_dir), "line": last.lineno, "function": last.name}
    cause = error.__cause__ or (None if error.__suppress_context__ else error.__context__)
    if cause is not None and cause is not error:
        cause_text = str(cause).strip() or type(cause).__name__
        message = f"{message} [caused by {type(cause).__name__}: {_truncate(cause_text, 300)}]"
    summary = f"{type_name}: {message}"
    if location:
        where = f"{location['file']}, line {location.get('line')}"
        if location.get("function"):
            where += f", in {location['function']}"
        summary += f" ({where})"
    if rendered:
        tb_text = "Traceback (project frames only):\n" + "\n".join(rendered) + f"\n{type_name}: {message}"
    else:
        tb_text = f"{type_name}: {message}"
    return {
        "type": type_name,
        "message": _truncate(summary, MAX_ERROR_CHARS),
        "traceback": _truncate(tb_text, MAX_TRACEBACK_CHARS),
        "location": location,
    }


def validate_files(files: Any) -> dict[str, str]:
    if not isinstance(files, dict) or not files:
        raise ProjectError("load", "The project must be a non-empty mapping of file paths to contents.")
    if len(files) > MAX_FILES:
        raise ProjectError("load", f"A project may contain at most {MAX_FILES} files (got {len(files)}).")
    total = 0
    for path, content in files.items():
        if not isinstance(path, str) or not FILE_PATH_RE.fullmatch(path):
            raise ProjectError("load", f"Invalid project file path: {str(path)[:200]!r}.")
        if not isinstance(content, str):
            raise ProjectError("load", f"The content of {path} must be a string.")
        if len(content) > MAX_FILE_CHARS:
            raise ProjectError("load", f"{path} exceeds {MAX_FILE_CHARS} characters.")
        total += len(content)
    if total > MAX_TOTAL_CHARS:
        raise ProjectError("load", f"The project exceeds {MAX_TOTAL_CHARS} characters in total.")
    if ENTRY_FILE not in files:
        raise ProjectError("load", f"The project must contain {ENTRY_FILE} defining class {ENTRY_CLASS}.")
    return files


def write_project(files: dict[str, str], work_dir: str) -> None:
    os.makedirs(work_dir, exist_ok=True)
    for path, content in files.items():
        full = os.path.join(work_dir, *path.split("/"))
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8", newline="") as handle:
            handle.write(content)


class Agent:
    def __init__(self, work_dir: str) -> None:
        self.work_dir = os.path.abspath(work_dir)
        self.instance: Any = None
        self.loaded = False
        self.has_fit = False
        self.capture = BoundedOutput()

    # -- ops -------------------------------------------------------------

    def op_load(self, message: dict[str, Any]) -> dict[str, Any]:
        if self.loaded:
            raise ProtocolError("the project is already loaded in this sandbox")
        files = validate_files(message.get("files"))
        try:
            write_project(files, self.work_dir)
        except OSError as error:
            raise ProjectError("load", f"Could not write the project files: {error}") from error
        if self.work_dir not in sys.path:
            sys.path.insert(0, self.work_dir)
        importlib.invalidate_caches()
        try:
            module = importlib.import_module(ENTRY_MODULE)
        except BaseException as error:  # noqa: BLE001 - researcher code
            raise ProjectError("load", f"Importing {ENTRY_FILE} failed.", error) from None
        cls = getattr(module, ENTRY_CLASS, None)
        if not isinstance(cls, type):
            raise ProjectError("load", f"{ENTRY_FILE} must define class {ENTRY_CLASS}.")
        if not callable(getattr(cls, "rank", None)):
            raise ProjectError("load", f"{ENTRY_CLASS} must define rank(self, request).")
        try:
            instance = cls()
        except BaseException as error:  # noqa: BLE001
            raise ProjectError("init", f"{ENTRY_CLASS}() raised.", error) from None
        self.instance = instance
        self.loaded = True
        self.has_fit = callable(getattr(instance, "fit", None))
        return {"stage": "init", "hasFit": self.has_fit}

    def op_fit(self, message: dict[str, Any]) -> dict[str, Any]:
        self._require_loaded()
        dataset = message.get("dataset")
        if not isinstance(dataset, dict) or not isinstance(dataset.get("videos"), list) \
                or not isinstance(dataset.get("interactions"), list):
            raise ProtocolError("fit requires a dataset with videos and interactions lists")
        if not self.has_fit:
            return {"stage": "fit", "skipped": True}
        try:
            self.instance.fit(dataset)
        except BaseException as error:  # noqa: BLE001
            raise ProjectError("fit", "fit(dataset) raised.", error) from None
        return {"stage": "fit", "skipped": False}

    def op_rank(self, message: dict[str, Any]) -> dict[str, Any]:
        self._require_loaded()
        request = message.get("request")
        if not isinstance(request, dict) or not isinstance(request.get("candidates"), list):
            raise ProtocolError("rank requires a request with a candidates list")
        candidate_ids: list[str] = []
        for candidate in request["candidates"]:
            video_id = candidate.get("videoId") if isinstance(candidate, dict) else None
            if not isinstance(video_id, str) or not video_id:
                raise ProtocolError("every candidate needs a non-empty videoId")
            candidate_ids.append(video_id)
        try:
            result = self.instance.rank(request)
        except BaseException as error:  # noqa: BLE001
            raise ProjectError("rank", "rank(request) raised.", error) from None
        return {"stage": "rank", "scores": coerce_scores(result, candidate_ids)}

    def _require_loaded(self) -> None:
        if not self.loaded:
            raise ProtocolError("load the project before fit/rank")

    # -- dispatch ----------------------------------------------------------

    def handle(self, message: dict[str, Any]) -> dict[str, Any]:
        op = message.get("op")
        started = time.monotonic()
        response: dict[str, Any] = {"ok": True, "op": op if isinstance(op, str) else None}
        nonce = message.get("nonce")
        if isinstance(nonce, str) and len(nonce) <= MAX_NONCE_CHARS:
            response["nonce"] = nonce
        original_streams = (sys.stdout, sys.stderr)
        sys.stdout = sys.stderr = self.capture
        try:
            if op == "ping":
                response.update({"stage": "ping", "protocol": PROTOCOL_VERSION})
            elif op == "load":
                response.update(self.op_load(message))
            elif op == "fit":
                response.update(self.op_fit(message))
            elif op == "rank":
                response.update(self.op_rank(message))
            else:
                raise ProtocolError(f"unknown op {str(op)[:40]!r}")
        except ProjectError as error:
            detail = describe_error(error.cause, self.work_dir) if error.cause is not None else {
                "type": "ProjectError", "message": str(error), "traceback": str(error), "location": None,
            }
            if error.cause is not None and str(error):
                detail["message"] = _truncate(f"{error} {detail['message']}", MAX_ERROR_CHARS)
            response.update({"ok": False, "stage": error.stage, "error": detail})
        except ProtocolError as error:
            response.update({"ok": False, "stage": "protocol", "error": {
                "type": "ProtocolError", "message": _truncate(str(error), MAX_ERROR_CHARS),
                "traceback": "", "location": None,
            }})
        finally:
            sys.stdout, sys.stderr = original_streams
        response["durationMs"] = round((time.monotonic() - started) * 1000, 3)
        response["output"] = self.capture.take()
        return response


def coerce_scores(result: Any, candidate_ids: list[str]) -> dict[str, float]:
    """Validate ``rank``'s return value: a mapping over known candidate ids to
    finite real numbers (numpy scalars and pandas Series accepted)."""
    items_method = getattr(result, "items", None)
    if isinstance(result, collections.abc.Mapping) or callable(items_method):
        try:
            items = list(result.items())
        except Exception as error:  # noqa: BLE001
            raise ProjectError("output", f"rank() returned an object whose items() failed: {error}") from None
    else:
        raise ProjectError(
            "output",
            f"rank() must return a mapping {{videoId: score}}, got {type(result).__name__}.",
        )
    known = set(candidate_ids)
    scores: dict[str, float] = {}
    for key, value in items:
        if not isinstance(key, str):
            raise ProjectError("output", f"rank() returned a non-string video id: {repr(key)[:120]}.")
        if key not in known:
            raise ProjectError("output", f"rank() returned a video id that is not a candidate: {key[:120]!r}.")
        if isinstance(value, bool) or not isinstance(value, numbers.Real):
            raise ProjectError(
                "output", f"The score of {key[:120]!r} is not a number ({type(value).__name__}).",
            )
        number = float(value)
        if not math.isfinite(number):
            raise ProjectError("output", f"The score of {key[:120]!r} is not finite ({value!r}).")
        scores[key] = number
    return scores


def main() -> int:
    parser = argparse.ArgumentParser(description="YourExperimenThub sandbox agent")
    parser.add_argument("--work", default="/work/project", help="directory the project files are written to")
    args = parser.parse_args()

    sys.dont_write_bytecode = True
    channel = Channel()
    agent = Agent(args.work)
    channel.send({
        "ok": True,
        "op": "boot",
        "stage": "boot",
        "protocol": PROTOCOL_VERSION,
        "python": sys.version.split()[0],
        "envSite": os.path.isdir(ENV_SITE_DIR),
        "output": "",
        "durationMs": 0,
    })
    while True:
        try:
            line = channel.read_line()
        except ProtocolError as error:
            channel.send({"ok": False, "op": None, "stage": "protocol", "error": {
                "type": "ProtocolError", "message": str(error), "traceback": "", "location": None,
            }, "output": "", "durationMs": 0})
            return 3
        if line is None:
            return 0
        try:
            message = json.loads(line.decode("utf-8"))
            if not isinstance(message, dict):
                raise ValueError("request must be a JSON object")
        except (ValueError, RecursionError) as error:
            channel.send({"ok": False, "op": None, "stage": "protocol", "error": {
                "type": "ProtocolError", "message": f"invalid request: {_truncate(str(error), 300)}",
                "traceback": "", "location": None,
            }, "output": "", "durationMs": 0})
            continue
        channel.send(agent.handle(message))


if __name__ == "__main__":
    sys.exit(main())
