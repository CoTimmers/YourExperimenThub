"""Strict parsing of the in-sandbox agent's JSON-line responses.

The agent shares a process with researcher code, so every byte it sends is
attacker-controlled: bounded line length, exact shapes, bounded strings,
finite numbers, and the per-call nonce echoed back. Anything else is a
ProtocolViolation and kills the sandbox.

Nonce binding: every request carries a fresh random ``nonce`` that the agent
echoes in its reply, so a reply line prepared before the call (by a
background thread, or left over from an earlier call) is rejected. Code that
runs during the call itself shares the agent's process and can read the
nonce; it can then only forge the reply to its own experiment's request,
whose ranking it controls anyway (the reply is still validated: known
candidate ids, finite scores)."""

from __future__ import annotations

from dataclasses import dataclass, field
import hmac
import json
import math
import secrets
from typing import Any

MAX_LINE_BYTES = 4 * 1024 * 1024
MAX_OUTPUT_CHARS = 16 * 1024 + 128
MAX_ERROR_CHARS = 2_000
MAX_TRACEBACK_CHARS = 4_000
MAX_SCORES = 500
PROTOCOL_VERSION = 2
NONCE_RE_CHARS = frozenset("0123456789abcdef")
STAGES = frozenset({"boot", "ping", "load", "init", "fit", "rank", "output", "protocol"})


class ProtocolViolation(Exception):
    """The sandbox sent something outside the protocol."""


@dataclass
class AgentError:
    type: str
    message: str
    traceback: str
    location: dict[str, Any] | None = None


@dataclass
class AgentResponse:
    ok: bool
    op: str | None
    stage: str
    duration_ms: float
    output: str
    error: AgentError | None = None
    scores: dict[str, float] | None = None
    has_fit: bool | None = None
    skipped: bool | None = None
    extra: dict[str, Any] = field(default_factory=dict)


def encode_message(message: dict[str, Any]) -> bytes:
    """One request line; ``ensure_ascii=False`` keeps it compact (the agent
    decodes UTF-8)."""
    return json.dumps(message, separators=(",", ":"), allow_nan=False, ensure_ascii=False).encode("utf-8") + b"\n"


def _str(value: Any, limit: int, name: str) -> str:
    if not isinstance(value, str):
        raise ProtocolViolation(f"{name} must be a string")
    return value if len(value) <= limit else value[: limit - 1] + "…"


def new_nonce() -> str:
    return secrets.token_hex(16)


def parse_response(line: bytes, *, expected_op: str | None = None, candidate_ids: list[str] | None = None,
                   expected_nonce: str | None = None) -> AgentResponse:
    """``expected_nonce`` is required for every reply except the boot line
    (written before any request exists)."""
    if len(line) > MAX_LINE_BYTES:
        raise ProtocolViolation("response line too long")
    try:
        data = json.loads(line.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError) as error:
        raise ProtocolViolation(f"response is not valid JSON ({type(error).__name__})") from None
    if not isinstance(data, dict):
        raise ProtocolViolation("response must be a JSON object")
    ok = data.get("ok")
    if not isinstance(ok, bool):
        raise ProtocolViolation("response.ok must be a boolean")
    stage = data.get("stage")
    if stage not in STAGES:
        raise ProtocolViolation("response.stage is invalid")
    op = data.get("op")
    if op is not None and not isinstance(op, str):
        raise ProtocolViolation("response.op is invalid")
    if expected_op is not None and stage != "protocol" and op != expected_op:
        raise ProtocolViolation(f"response.op mismatch (expected {expected_op})")
    if expected_nonce is not None:
        nonce = data.get("nonce")
        if not isinstance(nonce, str) or not hmac.compare_digest(nonce, expected_nonce):
            raise ProtocolViolation("response nonce mismatch (a reply that does not answer this request)")
    elif stage != "boot":
        raise ProtocolViolation("only the boot line may come without a request")
    duration = data.get("durationMs", 0)
    if isinstance(duration, bool) or not isinstance(duration, (int, float)) or not math.isfinite(float(duration)):
        raise ProtocolViolation("response.durationMs is invalid")
    output = _str(data.get("output", ""), MAX_OUTPUT_CHARS, "response.output")
    response = AgentResponse(ok=ok, op=op, stage=stage, duration_ms=max(0.0, float(duration)), output=output)
    if not ok:
        raw_error = data.get("error")
        if not isinstance(raw_error, dict):
            raise ProtocolViolation("failed response without error object")
        location = raw_error.get("location")
        if location is not None:
            if not isinstance(location, dict):
                raise ProtocolViolation("error.location is invalid")
            location = {
                "file": _str(location.get("file", ""), 300, "error.location.file"),
                "line": location.get("line") if isinstance(location.get("line"), int) and not isinstance(location.get("line"), bool) else None,
                "function": _str(location.get("function", ""), 200, "error.location.function") or None,
            }
        response.error = AgentError(
            type=_str(raw_error.get("type", ""), 120, "error.type"),
            message=_str(raw_error.get("message", ""), MAX_ERROR_CHARS, "error.message"),
            traceback=_str(raw_error.get("traceback", ""), MAX_TRACEBACK_CHARS, "error.traceback"),
            location=location,
        )
        return response
    if stage == "init":
        has_fit = data.get("hasFit")
        if not isinstance(has_fit, bool):
            raise ProtocolViolation("init response without hasFit")
        response.has_fit = has_fit
    elif stage == "fit":
        skipped = data.get("skipped")
        if not isinstance(skipped, bool):
            raise ProtocolViolation("fit response without skipped")
        response.skipped = skipped
    elif stage == "rank":
        scores = data.get("scores")
        if not isinstance(scores, dict):
            raise ProtocolViolation("rank response without scores")
        if len(scores) > MAX_SCORES:
            raise ProtocolViolation("too many scores")
        known = set(candidate_ids or [])
        parsed: dict[str, float] = {}
        for key, value in scores.items():
            if not isinstance(key, str) or (candidate_ids is not None and key not in known):
                raise ProtocolViolation("score for an unknown candidate")
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
                raise ProtocolViolation("non-finite score")
            parsed[key] = float(value)
        response.scores = parsed
    elif stage == "boot":
        protocol = data.get("protocol")
        if protocol != PROTOCOL_VERSION or isinstance(protocol, bool):
            raise ProtocolViolation(f"the sandbox agent speaks protocol {str(protocol)[:20]}, expected {PROTOCOL_VERSION} "
                                    "(rebuild the base image and the environments built on it)")
        response.extra = {
            "python": _str(data.get("python", ""), 40, "boot.python"),
            "protocol": protocol,
        }
    return response
