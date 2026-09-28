#!/usr/bin/env python3
"""Small recommender service for YourExperimenThub.

The HTTP layer itself is dependency-free; researcher sandboxes may import an
allowlisted scientific stack (numpy) when installed, reported by /readyz.

Researchers can replace the scoring functions in this file, or replace the
whole process, as long as the JSON contract stays the same:

POST /recommendations/home
POST /recommendations/related

The Node API owns auth, visibility, and final video hydration. This service
only ranks candidate video IDs that the API has already decided are eligible.
"""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib
import importlib.metadata
import importlib.util
import ipaddress
import json
import math
import os
import re
import sys
import threading
import time
import uuid
from datetime import datetime
from typing import Any, MutableMapping

from research_pipeline import (
    ALLOWED_IMPORT_ROOTS,
    SANDBOX_MEMORY_MB,
    THREAD_CAP_ENV_VARS,
    RequestValidationError,
    evaluate_filter_batch,
    rank_experiment,
    validate_filter_request,
)


# /filters/validate and /recommendations/experiment execute caller-supplied
# Python with no authentication of their own: the Node API is the only intended
# caller.  Outside a container there is no network boundary, so bind to
# loopback unless told otherwise (the Dockerfile sets HOST=0.0.0.0 explicitly).
DEFAULT_HOST = "127.0.0.1"
CONTAINER_MARKER_FILES = ("/.dockerenv", "/run/.containerenv")

# Environment variables the broker keeps.  Everything else is removed at startup
# so sandbox children — spawned with the parent's C environ — never inherit a
# developer's shell (cloud credentials, tokens, ...).  Prefixes cover locale,
# interpreter, and sandbox tuning; exact names cover the service's own knobs.
ENVIRONMENT_ALLOWLIST = frozenset({
    "PATH", "HOME", "USER", "LOGNAME", "TZ", "LANG", "LANGUAGE",
    "TMPDIR", "TEMP", "TMP",
    "HOST", "PORT", "LOG_REQUESTS",
    "MAX_CONCURRENT_REQUESTS", "REQUEST_QUEUE_TIMEOUT_SECONDS",
    "REQUEST_SOCKET_TIMEOUT_SECONDS", "READINESS_CACHE_SECONDS",
    "PARENT_MEMORY_HEADROOM_MB",
    *THREAD_CAP_ENV_VARS,
})
ENVIRONMENT_ALLOWLIST_PREFIXES = ("LC_", "PYTHON", "SANDBOX_")


def environment_variable_allowed(name: str) -> bool:
    return name in ENVIRONMENT_ALLOWLIST or name.startswith(ENVIRONMENT_ALLOWLIST_PREFIXES)


def scrub_environment(environ: MutableMapping[str, str] | None = None) -> list[str]:
    """Delete every variable outside the allowlist.  ``os.environ`` deletions
    call unsetenv(), so processes spawned afterwards inherit the reduced set.
    Returns the removed names (never values) for the startup log."""
    target = os.environ if environ is None else environ
    removed = sorted(name for name in list(target) if not environment_variable_allowed(name))
    for name in removed:
        del target[name]
    return removed


def is_loopback_host(host: str) -> bool:
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return host == "localhost"


def running_in_container(root: str = "/") -> bool:
    """Best effort: Docker/Podman marker files or an enforced cgroup limit."""
    for marker in CONTAINER_MARKER_FILES:
        if os.path.exists(os.path.join(root, marker.lstrip("/"))):
            return True
    return cgroup_memory_limit_bytes(root) is not None


def bind_exposure_warning(host: str, *, in_container: bool) -> str | None:
    """Text of the startup warning for a non-loopback bind outside a container,
    or None when the bind is fine."""
    if in_container or is_loopback_host(host):
        return None
    return (
        f"HOST={host} exposes the unauthenticated code-executing endpoints "
        "(/filters/validate, /recommendations/experiment) to every network "
        "interface of this machine, and there is no container boundary here. "
        f"Use HOST={DEFAULT_HOST} (the default) or run the service in its container."
    )


TOKEN_RE = re.compile(r"[a-z0-9]+")
MAX_BODY_BYTES = 8 * 1024 * 1024
# Contract C6: the Node provider never sends more than this many candidates to
# the feed endpoints; larger payloads are a 400, not a slow request.
MAX_FEED_CANDIDATES = 2000
BODY_CHUNK_BYTES = 64 * 1024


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


def _package_version(package: str) -> str | None:
    """Installed version of a scientific package, or None when unavailable."""
    try:
        return importlib.metadata.version(package)
    except importlib.metadata.PackageNotFoundError:
        pass
    try:
        if importlib.util.find_spec(package) is None:
            return None
        # Installed without dist metadata (e.g. vendored); one import at module
        # load is acceptable, per-request imports are not.
        version = getattr(importlib.import_module(package), "__version__", None)
    except Exception:  # a broken install must not take readiness down
        return None
    return str(version) if version is not None else None


# Report the installed versions of the allowlisted third-party (non-stdlib)
# roots — numpy by default.  Computed once at module load so /readyz never pays
# a scientific-stack import, and derived from ALLOWED_IMPORT_ROOTS so it stays
# correct if an operator extends the allowlist.
_THIRD_PARTY_ROOTS = tuple(
    sorted(root for root in ALLOWED_IMPORT_ROOTS if root not in sys.stdlib_module_names)
)
PACKAGE_VERSIONS: dict[str, str | None] = {
    package: _package_version(package) for package in _THIRD_PARTY_ROOTS
}

MAX_CONCURRENT_REQUESTS = _bounded_int_env("MAX_CONCURRENT_REQUESTS", 3, 1, 32)
REQUEST_QUEUE_TIMEOUT_SECONDS = _bounded_float_env("REQUEST_QUEUE_TIMEOUT_SECONDS", 0.05, 0.0, 5.0)
READINESS_CACHE_SECONDS = _bounded_float_env("READINESS_CACHE_SECONDS", 30.0, 1.0, 300.0)
# Per-recv socket timeout AND the total budget for reading one request body.
# The body is read BEFORE a concurrency slot is taken, so a client that
# dribbles bytes can hold a connection thread for at most this long and never
# a ranking slot.
REQUEST_SOCKET_TIMEOUT_SECONDS = _bounded_float_env("REQUEST_SOCKET_TIMEOUT_SECONDS", 10.0, 1.0, 120.0)
# Memory the HTTP parent needs beside the sandbox children: the interpreter,
# in-flight request bodies, the readiness-probe child (a fixed trivial
# function, no numpy) and the container's tmpfs /tmp, which is charged to the
# same cgroup.
PARENT_MEMORY_HEADROOM_MB = _bounded_int_env("PARENT_MEMORY_HEADROOM_MB", 256, 64, 4096)
REQUEST_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_REQUESTS)
ACTIVE_REQUESTS_LOCK = threading.Lock()
ACTIVE_REQUESTS = 0
READINESS_LOCK = threading.Lock()
READINESS_CACHE: tuple[float, bool, str] = (0.0, False, "not checked")
CGROUP_MEMORY_LIMIT_MB: int | None = None

# cgroup v2 (Docker >= 20.10 on a v2 host) and the v1 fallback. A missing file
# or the literal "max" means "no limit" (bare metal, dev).
CGROUP_MEMORY_LIMIT_FILES = (
    "/sys/fs/cgroup/memory.max",
    "/sys/fs/cgroup/memory/memory.limit_in_bytes",
)
# cgroup v1 reports "unlimited" as a huge page-rounded number, not a keyword.
CGROUP_UNLIMITED_THRESHOLD = 1 << 62


def cgroup_memory_limit_bytes(root: str = "/") -> int | None:
    """The container's memory limit in bytes, or None when unlimited/unknown."""
    for relative in CGROUP_MEMORY_LIMIT_FILES:
        path = os.path.join(root, relative.lstrip("/"))
        try:
            with open(path, encoding="ascii") as handle:
                raw = handle.read().strip()
        except OSError:
            continue
        if raw == "max":
            return None
        try:
            value = int(raw)
        except ValueError:
            continue
        if value <= 0 or value >= CGROUP_UNLIMITED_THRESHOLD:
            return None
        return value
    return None


def sandbox_memory_budget_mb(concurrency: int, sandbox_mb: int, headroom_mb: int) -> int:
    """Worst-case resident budget: every slot's child at its RLIMIT_AS cap plus
    the parent's headroom."""
    return concurrency * sandbox_mb + headroom_mb


def plan_concurrency(
    configured: int,
    limit_bytes: int | None,
    *,
    sandbox_mb: int = SANDBOX_MEMORY_MB,
    headroom_mb: int = PARENT_MEMORY_HEADROOM_MB,
) -> tuple[int, str]:
    """Largest concurrency <= ``configured`` whose worst-case memory budget fits
    the cgroup limit.  Returns ``(0, reason)`` when not even one sandbox child
    fits — the caller must refuse to start rather than let the OOM killer take
    the HTTP parent along with a child."""
    if limit_bytes is None:
        return configured, "no cgroup memory limit detected"
    limit_mb = limit_bytes // (1024 * 1024)
    if sandbox_memory_budget_mb(configured, sandbox_mb, headroom_mb) <= limit_mb:
        return configured, "configured budget fits the cgroup memory limit"
    fits = (limit_mb - headroom_mb) // sandbox_mb
    if fits < 1:
        return 0, (
            f"cgroup memory limit {limit_mb} MB cannot hold one sandbox child "
            f"({sandbox_mb} MB SANDBOX_MEMORY_MB) plus {headroom_mb} MB parent headroom; "
            "raise the container mem_limit or lower SANDBOX_MEMORY_MB"
        )
    return fits, (
        f"configured MAX_CONCURRENT_REQUESTS={configured} needs "
        f"{sandbox_memory_budget_mb(configured, sandbox_mb, headroom_mb)} MB "
        f"(concurrency x {sandbox_mb} MB + {headroom_mb} MB headroom) but the cgroup "
        f"memory limit is {limit_mb} MB; lowered to {fits}"
    )


def apply_memory_budget() -> None:
    """Startup self-check: reconcile the concurrency slots with the container
    memory limit.  Lowers concurrency when it can, refuses to start when even
    one child cannot fit.  Called from main(), never at import."""
    global MAX_CONCURRENT_REQUESTS, REQUEST_SLOTS, CGROUP_MEMORY_LIMIT_MB
    limit_bytes = cgroup_memory_limit_bytes()
    CGROUP_MEMORY_LIMIT_MB = None if limit_bytes is None else limit_bytes // (1024 * 1024)
    effective, reason = plan_concurrency(MAX_CONCURRENT_REQUESTS, limit_bytes)
    fields = {
        "configuredMaxConcurrentRequests": MAX_CONCURRENT_REQUESTS,
        "sandboxMemoryMb": SANDBOX_MEMORY_MB,
        "parentHeadroomMb": PARENT_MEMORY_HEADROOM_MB,
        "cgroupMemoryLimitMb": CGROUP_MEMORY_LIMIT_MB,
        "reason": reason,
    }
    if effective < 1:
        _log_event("memory_budget_unsatisfiable", level="error", **fields)
        raise SystemExit(f"refusing to start: {reason}")
    if effective != MAX_CONCURRENT_REQUESTS:
        _log_event("memory_budget_reduced", level="warning", effectiveMaxConcurrentRequests=effective, **fields)
        MAX_CONCURRENT_REQUESTS = effective
        REQUEST_SLOTS = threading.BoundedSemaphore(effective)
    else:
        _log_event("memory_budget_ok", requiredMb=sandbox_memory_budget_mb(
            effective, SANDBOX_MEMORY_MB, PARENT_MEMORY_HEADROOM_MB
        ), **fields)


def _log_event(event: str, **fields: Any) -> None:
    print(
        json.dumps({"event": event, **fields}, separators=(",", ":"), default=str),
        file=sys.stderr,
        flush=True,
    )


def _request_started() -> int:
    global ACTIVE_REQUESTS
    with ACTIVE_REQUESTS_LOCK:
        ACTIVE_REQUESTS += 1
        return ACTIVE_REQUESTS


def _request_finished() -> int:
    global ACTIVE_REQUESTS
    with ACTIVE_REQUESTS_LOCK:
        ACTIVE_REQUESTS = max(0, ACTIVE_REQUESTS - 1)
        return ACTIVE_REQUESTS


def _active_request_count() -> int:
    with ACTIVE_REQUESTS_LOCK:
        return ACTIVE_REQUESTS


def sandbox_readiness(*, force: bool = False) -> tuple[bool, str]:
    """Exercise the same spawned-process sandbox used by researcher methods."""
    global READINESS_CACHE
    now = time.monotonic()
    with READINESS_LOCK:
        expires_at, ready, detail = READINESS_CACHE
        if not force and now < expires_at:
            return ready, detail
        batch = evaluate_filter_batch(
            "pre",
            "def pre_filter(candidate, context):\n    return True\n",
            [({}, {})],
            timeout_seconds=0.75,
        )
        ready = batch.error is None and batch.results == [{"value": True}]
        detail = "ok" if ready else (batch.error or "sandbox returned an invalid result")
        # Cache failures briefly so a transient spawn failure can recover fast.
        ttl = READINESS_CACHE_SECONDS if ready else min(5.0, READINESS_CACHE_SECONDS)
        READINESS_CACHE = (time.monotonic() + ttl, ready, detail[:500])
        return ready, detail[:500]


def now_ts() -> float:
    return time.time()


def parse_time(value: Any) -> float:
    if not isinstance(value, str):
        return 0.0
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def tokens(text: Any) -> set[str]:
    if not isinstance(text, str):
        return set()
    return set(TOKEN_RE.findall(text.lower()))


def tag_set(video: dict[str, Any]) -> set[str]:
    raw = video.get("tags", [])
    if not isinstance(raw, list):
        return set()
    return {str(tag).strip().lower() for tag in raw if str(tag).strip()}


def freshness(video: dict[str, Any]) -> float:
    published = parse_time(video.get("publishedAt"))
    if published <= 0:
        return 0.0
    days = max(0.0, (now_ts() - published) / 86_400)
    return 1.0 / (1.0 + days / 14.0)


def engagement(video: dict[str, Any]) -> float:
    views = max(0, int(video.get("viewCount", 0) or 0))
    likes = max(0, int(video.get("likeCount", 0) or 0))
    comments = max(0, int(video.get("commentCount", 0) or 0))
    dislikes = max(0, int(video.get("dislikeCount", 0) or 0))
    return (
        math.log1p(views) * 0.45
        + math.log1p(likes) * 0.95
        + math.log1p(comments) * 0.55
        - math.log1p(dislikes) * 0.35
    )


def deterministic_jitter(video_id: str) -> float:
    return (sum(ord(ch) for ch in video_id[:12]) % 97) / 10_000.0


def profile(payload: dict[str, Any]) -> dict[str, Any]:
    raw = payload.get("user")
    return raw if isinstance(raw, dict) else {}


def list_field(obj: dict[str, Any], key: str) -> set[str]:
    raw = obj.get(key, [])
    if not isinstance(raw, list):
        return set()
    return {str(item) for item in raw}


def feed_candidates(payload: dict[str, Any]) -> list[Any]:
    """Candidate list for the feed endpoints, bounded per contract C6."""
    raw = payload.get("candidates", [])
    if not isinstance(raw, list):
        raise RequestValidationError("candidates must be a list")
    if len(raw) > MAX_FEED_CANDIDATES:
        raise RequestValidationError(
            f"At most {MAX_FEED_CANDIDATES} candidates may be ranked per request (got {len(raw)})"
        )
    return raw


def rank_home(payload: dict[str, Any]) -> list[dict[str, Any]]:
    candidates = feed_candidates(payload)
    user = profile(payload)
    liked = list_field(user, "likedVideoIds")
    disliked = list_field(user, "dislikedVideoIds")
    watched = list_field(user, "watchedVideoIds")
    subscribed_channels = list_field(user, "subscribedChannelIds")
    recent_tags = {tag.lower() for tag in list_field(user, "recentTags")}

    items: list[tuple[float, str, dict[str, Any]]] = []
    for video in candidates:
        if not isinstance(video, dict) or not isinstance(video.get("id"), str):
            continue

        tags = tag_set(video)
        overlap = len(tags & recent_tags)
        score = engagement(video) + freshness(video) * 1.2 + deterministic_jitter(video["id"])

        if video["id"] in liked:
            score += 0.8
        if video["id"] in disliked:
            score -= 2.5
        if video["id"] in watched:
            score -= 1.2
        if str(video.get("channelId")) in subscribed_channels:
            score += 2.0
        if overlap:
            score += 1.1 * overlap

        reason = "popular"
        if overlap:
            reason = "matching recent tags"
        if str(video.get("channelId")) in subscribed_channels:
            reason = "subscribed channel"

        items.append((score, video["id"], {"videoId": video["id"], "score": round(score, 6), "reason": reason}))

    items.sort(key=lambda row: (-row[0], row[1]))
    offset = max(0, int(payload.get("offset", 0) or 0))
    limit = max(1, min(100, int(payload.get("limit", 20) or 20)))
    return [row[2] for row in items[offset : offset + limit]]


def rank_related(payload: dict[str, Any]) -> list[dict[str, Any]]:
    candidates = feed_candidates(payload)
    source = payload.get("sourceVideo")
    if not isinstance(source, dict):
        source = {}
    source_tags = tag_set(source)
    source_tokens = tokens(source.get("title")) | tokens(source.get("description"))
    source_channel = str(source.get("channelId"))

    user = profile(payload)
    recent_tags = {tag.lower() for tag in list_field(user, "recentTags")}
    watched = list_field(user, "watchedVideoIds")

    items: list[tuple[float, str, dict[str, Any]]] = []
    for video in candidates:
        if not isinstance(video, dict) or not isinstance(video.get("id"), str):
            continue

        tags = tag_set(video)
        tag_overlap = len(tags & source_tags)
        text_overlap = len((tokens(video.get("title")) | tokens(video.get("description"))) & source_tokens)
        profile_overlap = len(tags & recent_tags)

        score = engagement(video) * 0.55 + freshness(video) * 0.8 + deterministic_jitter(video["id"])
        if tag_overlap:
            score += 2.4 * tag_overlap
        if str(video.get("channelId")) == source_channel:
            score += 1.6
        if text_overlap:
            score += min(1.5, text_overlap * 0.25)
        if profile_overlap:
            score += min(2.0, profile_overlap * 0.6)
        if video["id"] in watched:
            score -= 0.8

        reason = "similar activity"
        if tag_overlap:
            reason = "shared tags"
        if str(video.get("channelId")) == source_channel:
            reason = "same channel"

        items.append((score, video["id"], {"videoId": video["id"], "score": round(score, 6), "reason": reason}))

    items.sort(key=lambda row: (-row[0], row[1]))
    limit = max(1, min(100, int(payload.get("limit", 20) or 20)))
    return [row[2] for row in items[:limit]]


class Handler(BaseHTTPRequestHandler):
    server_version = "Recommender"
    request_id = ""
    response_status = 0
    # socketserver applies this to the connection in setup(): every recv/send
    # is bounded, so a stalled peer cannot pin a connection thread forever.
    timeout = REQUEST_SOCKET_TIMEOUT_SECONDS

    def log_message(self, fmt: str, *args: Any) -> None:
        # Access logs are emitted as bounded JSON in _log_request so Node and
        # Python failures can be correlated by X-Request-ID.
        return

    def send_json(
        self,
        status: int,
        body: dict[str, Any],
        *,
        headers: dict[str, str] | None = None,
    ) -> None:
        data = json.dumps(body, separators=(",", ":")).encode("utf-8")
        self.response_status = status
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if self.request_id:
            self.send_header("X-Request-ID", self.request_id)
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def _prepare_request(self) -> float:
        supplied = self.headers.get("x-request-id", "").strip()
        self.request_id = supplied if re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", supplied) else uuid.uuid4().hex
        self.response_status = 0
        return time.monotonic()

    def _log_request(self, started_at: float, *, active_requests: int | None = None) -> None:
        if os.getenv("LOG_REQUESTS", "0") != "1":
            return
        fields: dict[str, Any] = {
            "requestId": self.request_id,
            "method": self.command,
            "path": self.path.partition("?")[0],
            "status": self.response_status,
            "durationMs": round((time.monotonic() - started_at) * 1000, 2),
        }
        if active_requests is not None:
            fields["activeRequests"] = active_requests
        _log_event("http_request", **fields)

    def do_GET(self) -> None:
        started_at = self._prepare_request()
        path = self.path.partition("?")[0]
        try:
            if path == "/healthz":
                self.send_json(200, {"ok": True})
                return
            if path == "/readyz":
                sandbox, detail = sandbox_readiness()
                ready = sandbox and _active_request_count() < MAX_CONCURRENT_REQUESTS
                status = 200 if ready else 503
                body: dict[str, Any] = {
                    "ready": ready,
                    "sandbox": sandbox,
                    "activeRequests": _active_request_count(),
                    "maxConcurrentRequests": MAX_CONCURRENT_REQUESTS,
                    "sandboxMemoryMb": SANDBOX_MEMORY_MB,
                    "cgroupMemoryLimitMb": CGROUP_MEMORY_LIMIT_MB,
                    "packages": PACKAGE_VERSIONS,
                }
                if not sandbox:
                    body["detail"] = detail
                self.send_json(status, body)
                return
            self.send_json(404, {"error": {"code": "NOT_FOUND", "message": "Not found"}})
        finally:
            self._log_request(started_at)

    def _read_body(self, length: int) -> bytes | None:
        """Read exactly ``length`` bytes under one wall-clock deadline.

        ``read1`` returns after a single recv, so the deadline is checked between
        packets — a peer trickling one byte per second cannot stretch the read
        beyond REQUEST_SOCKET_TIMEOUT_SECONDS.  Returns None when the peer closes
        early; raises TimeoutError when the deadline or the socket timeout hits.
        """
        deadline = time.monotonic() + REQUEST_SOCKET_TIMEOUT_SECONDS
        read_some = getattr(self.rfile, "read1", self.rfile.read)
        chunks: list[bytes] = []
        remaining = length
        while remaining > 0:
            if time.monotonic() > deadline:
                raise TimeoutError("request body read exceeded its deadline")
            chunk = read_some(min(remaining, BODY_CHUNK_BYTES))
            if not chunk:
                return None
            chunks.append(chunk)
            remaining -= len(chunk)
        return b"".join(chunks)

    def do_POST(self) -> None:
        started_at = self._prepare_request()
        # Everything up to and including the body read happens BEFORE a
        # concurrency slot is taken: a slow or stalled client costs a bounded
        # connection thread, never one of the ranking slots.
        try:
            length = int(self.headers.get("content-length", "0"))
        except ValueError:
            self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Invalid content length"}})
            self._log_request(started_at)
            return
        if self.headers.get("transfer-encoding"):
            self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Chunked request bodies are not supported"}})
            self._log_request(started_at)
            return
        if length <= 0:
            self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": "A JSON request body is required"}})
            self._log_request(started_at)
            return
        if length > MAX_BODY_BYTES:
            self.send_json(413, {"error": {"code": "PAYLOAD_TOO_LARGE", "message": "Request body too large"}})
            self._log_request(started_at)
            return
        try:
            raw_body = self._read_body(length)
        except TimeoutError:
            self.close_connection = True
            try:
                self.send_json(408, {"error": {"code": "REQUEST_TIMEOUT", "message": "Request body was not received in time"}})
            except OSError:
                # The stalled peer may not accept the answer either.
                self.response_status = 408
            self._log_request(started_at)
            return
        except OSError:
            # Peer reset the connection mid-body: nothing to answer to.
            self.close_connection = True
            self.response_status = 0
            self._log_request(started_at)
            return
        if raw_body is None:
            self.close_connection = True
            self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Incomplete request body"}})
            self._log_request(started_at)
            return

        acquired = REQUEST_SLOTS.acquire(timeout=REQUEST_QUEUE_TIMEOUT_SECONDS)
        if not acquired:
            self.send_json(
                503,
                {
                    "error": {
                        "code": "RECOMMENDER_BUSY",
                        "message": "The recommender is at its bounded concurrency limit; retry shortly.",
                    }
                },
                headers={"Retry-After": "1"},
            )
            self._log_request(started_at, active_requests=_active_request_count())
            return

        active_requests = _request_started()
        try:
            # Parsing happens inside the slot so the number of fully
            # materialised 8 MB payloads is bounded by the concurrency limit.
            # RecursionError covers pathologically nested JSON ('[' * 200000);
            # ValueError covers the remaining decoder failures (JSONDecodeError
            # is a subclass) — all are the client's fault, never a dropped
            # connection.
            try:
                payload = json.loads(raw_body.decode("utf-8"))
            except (UnicodeDecodeError, ValueError, RecursionError):
                self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Invalid JSON"}})
                return
            finally:
                del raw_body
            if not isinstance(payload, dict):
                self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": "JSON body must be an object"}})
                return

            path = self.path.partition("?")[0]
            try:
                if path == "/recommendations/home":
                    self.send_json(200, {"items": rank_home(payload), "nextCursor": None})
                    return
                if path == "/recommendations/related":
                    self.send_json(200, {"items": rank_related(payload), "nextCursor": None})
                    return
                if path == "/filters/validate":
                    self.send_json(200, validate_filter_request(payload))
                    return
                if path == "/recommendations/experiment":
                    self.send_json(200, rank_experiment(payload))
                    return
                self.send_json(404, {"error": {"code": "NOT_FOUND", "message": "Not found"}})
            except RequestValidationError as error:
                self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": str(error)}})
            except Exception as error:
                _log_event(
                    "request_error",
                    requestId=self.request_id,
                    path=path,
                    errorType=type(error).__name__,
                    error=str(error)[:500],
                )
                self.send_json(500, {"error": {"code": "INTERNAL", "message": "Recommendation request failed"}})
        finally:
            active_requests = _request_finished()
            REQUEST_SLOTS.release()
            self._log_request(started_at, active_requests=active_requests)


class RecommenderHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128


def main() -> None:
    host = os.getenv("HOST", DEFAULT_HOST)
    port = int(os.getenv("PORT", "7010"))
    # Configuration has been read (module constants above); from here on the
    # environment only needs to serve the interpreter and the sandbox children.
    removed = scrub_environment()
    _log_event("environment_scrubbed", removedCount=len(removed), removed=removed[:50])
    apply_memory_budget()
    exposure = bind_exposure_warning(host, in_container=running_in_container())
    if exposure:
        _log_event("insecure_bind_address", level="warning", host=host, detail=exposure)
    server = RecommenderHTTPServer((host, port), Handler)
    _log_event(
        "server_started",
        address=f"http://{host}:{port}",
        maxConcurrentRequests=MAX_CONCURRENT_REQUESTS,
        sandboxMemoryMb=SANDBOX_MEMORY_MB,
        cgroupMemoryLimitMb=CGROUP_MEMORY_LIMIT_MB,
        requestSocketTimeoutSeconds=REQUEST_SOCKET_TIMEOUT_SECONDS,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
