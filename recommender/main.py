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
import json
import math
import os
import re
import sys
import threading
import time
import uuid
from datetime import datetime
from typing import Any

from research_pipeline import (
    ALLOWED_IMPORT_ROOTS,
    RequestValidationError,
    evaluate_filter_batch,
    rank_experiment,
    validate_filter_request,
)


TOKEN_RE = re.compile(r"[a-z0-9]+")
MAX_BODY_BYTES = 8 * 1024 * 1024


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

MAX_CONCURRENT_REQUESTS = _bounded_int_env("MAX_CONCURRENT_REQUESTS", 4, 1, 32)
REQUEST_QUEUE_TIMEOUT_SECONDS = _bounded_float_env("REQUEST_QUEUE_TIMEOUT_SECONDS", 0.05, 0.0, 5.0)
READINESS_CACHE_SECONDS = _bounded_float_env("READINESS_CACHE_SECONDS", 30.0, 1.0, 300.0)
REQUEST_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_REQUESTS)
ACTIVE_REQUESTS_LOCK = threading.Lock()
ACTIVE_REQUESTS = 0
READINESS_LOCK = threading.Lock()
READINESS_CACHE: tuple[float, bool, str] = (0.0, False, "not checked")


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


def rank_home(payload: dict[str, Any]) -> list[dict[str, Any]]:
    user = profile(payload)
    liked = list_field(user, "likedVideoIds")
    disliked = list_field(user, "dislikedVideoIds")
    watched = list_field(user, "watchedVideoIds")
    subscribed_channels = list_field(user, "subscribedChannelIds")
    recent_tags = {tag.lower() for tag in list_field(user, "recentTags")}

    items: list[tuple[float, str, dict[str, Any]]] = []
    for video in payload.get("candidates", []):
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
    for video in payload.get("candidates", []):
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
                    "packages": PACKAGE_VERSIONS,
                }
                if not sandbox:
                    body["detail"] = detail
                self.send_json(status, body)
                return
            self.send_json(404, {"error": {"code": "NOT_FOUND", "message": "Not found"}})
        finally:
            self._log_request(started_at)

    def do_POST(self) -> None:
        started_at = self._prepare_request()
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
            try:
                length = int(self.headers.get("content-length", "0"))
            except ValueError:
                self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Invalid content length"}})
                return
            if self.headers.get("transfer-encoding"):
                self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Chunked request bodies are not supported"}})
                return
            if length <= 0:
                self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": "A JSON request body is required"}})
                return
            if length > MAX_BODY_BYTES:
                self.send_json(413, {"error": {"code": "PAYLOAD_TOO_LARGE", "message": "Request body too large"}})
                return

            try:
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self.send_json(400, {"error": {"code": "BAD_REQUEST", "message": "Invalid JSON"}})
                return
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
    host = os.getenv("HOST", "0.0.0.0")
    port = int(os.getenv("PORT", "7010"))
    server = RecommenderHTTPServer((host, port), Handler)
    _log_event(
        "server_started",
        address=f"http://{host}:{port}",
        maxConcurrentRequests=MAX_CONCURRENT_REQUESTS,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
