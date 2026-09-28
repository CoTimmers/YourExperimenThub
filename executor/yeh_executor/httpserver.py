"""Standard-library HTTP layer: bearer auth, bounded bodies read under a
deadline, routing to ExecutorService, JSON error envelope."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import re
import time
from typing import Any, Callable
from urllib.parse import unquote

from .config import Config
from .logs import log_event
from .service import ExecutorService, HttpError

BODY_CHUNK_BYTES = 64 * 1024
ROUTES: list[tuple[str, re.Pattern[str], str, bool]] = [
    ("GET", re.compile(r"^/healthz$"), "healthz", False),
    ("GET", re.compile(r"^/readyz$"), "readyz", True),
    ("GET", re.compile(r"^/bases$"), "bases", True),
    ("POST", re.compile(r"^/environments$"), "create_environment", True),
    ("GET", re.compile(r"^/environments/builds/(?P<param>[^/]+)$"), "build_status", True),
    ("GET", re.compile(r"^/environments/images/(?P<param>[^/]+)$"), "image_info", True),
    ("DELETE", re.compile(r"^/environments/images/(?P<param>[^/]+)$"), "delete_image", True),
    ("POST", re.compile(r"^/projects/validate$"), "validate_project", True),
    ("POST", re.compile(r"^/rank$"), "rank", True),
    ("DELETE", re.compile(r"^/sandboxes/(?P<param>[^/]+)$"), "delete_sandboxes", True),
]


def make_handler(service: ExecutorService, config: Config) -> type[BaseHTTPRequestHandler]:
    token = config.token.encode("utf-8")

    class Handler(BaseHTTPRequestHandler):
        server_version = "YehExecutor"
        protocol_version = "HTTP/1.1"
        timeout = config.request_socket_timeout_seconds
        response_status = 0

        def log_message(self, fmt: str, *args: Any) -> None:  # noqa: D401 - silenced; JSON logs instead
            return

        # -- plumbing ----------------------------------------------------------------

        def send_json(self, status: int, body: Any, headers: dict[str, str] | None = None) -> None:
            data = json.dumps(body, separators=(",", ":")).encode("utf-8")
            self.response_status = status
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for key, value in (headers or {}).items():
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(data)

        def send_error_json(self, error: HttpError) -> None:
            self.send_json(error.status, {"error": {"code": error.code, "message": error.message, **error.extra}},
                           error.headers)

        def send_empty(self, status: int = 204) -> None:
            self.response_status = status
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

        def _authorized(self) -> bool:
            header = self.headers.get("authorization", "")
            if not header.startswith("Bearer "):
                return False
            supplied = header[len("Bearer "):].strip().encode("utf-8")
            return len(token) > 0 and hmac.compare_digest(supplied, token)

        def _read_body(self) -> Any:
            # Any refusal before the body is consumed must also close the
            # connection: the unread bytes would otherwise be parsed as the
            # next request on this keep-alive connection.
            if self.headers.get("transfer-encoding"):
                self.close_connection = True
                raise HttpError(400, "BAD_REQUEST", "Chunked request bodies are not supported")
            try:
                length = int(self.headers.get("content-length", "0"))
            except ValueError:
                self.close_connection = True
                raise HttpError(400, "BAD_REQUEST", "Invalid content length") from None
            if length <= 0:
                raise HttpError(400, "BAD_REQUEST", "A JSON request body is required")
            if length > config.max_body_bytes:
                self.close_connection = True
                raise HttpError(413, "PAYLOAD_TOO_LARGE", f"Request body exceeds {config.max_body_bytes} bytes")
            deadline = time.monotonic() + config.request_socket_timeout_seconds
            read_some = getattr(self.rfile, "read1", self.rfile.read)
            chunks: list[bytes] = []
            remaining = length
            while remaining > 0:
                if time.monotonic() > deadline:
                    self.close_connection = True
                    raise HttpError(408, "REQUEST_TIMEOUT", "Request body was not received in time")
                chunk = read_some(min(remaining, BODY_CHUNK_BYTES))
                if not chunk:
                    self.close_connection = True
                    raise HttpError(400, "BAD_REQUEST", "Incomplete request body")
                chunks.append(chunk)
                remaining -= len(chunk)
            raw = b"".join(chunks)
            try:
                body = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError, RecursionError):
                raise HttpError(400, "BAD_REQUEST", "Invalid JSON") from None
            if not isinstance(body, dict):
                raise HttpError(400, "BAD_REQUEST", "JSON body must be an object")
            return body

        # -- dispatch ------------------------------------------------------------------

        def _dispatch(self, method: str) -> None:
            started = time.monotonic()
            path = self.path.partition("?")[0]
            self.response_status = 0
            try:
                matched = [(name, pattern.match(path), auth) for verb, pattern, name, auth in ROUTES
                           if verb == method and pattern.match(path)]
                if not matched:
                    if any(pattern.match(path) for _verb, pattern, _name, _auth in ROUTES):
                        raise HttpError(405, "METHOD_NOT_ALLOWED", "Method not allowed")
                    raise HttpError(404, "NOT_FOUND", "Not found")
                name, match, requires_auth = matched[0]
                if requires_auth and not self._authorized():
                    raise HttpError(401, "UNAUTHORIZED", "A valid bearer token is required",
                                    headers={"WWW-Authenticate": "Bearer"})
                param = unquote(match.group("param")) if match and "param" in match.groupdict() else None
                self._route(name, param, method)
            except HttpError as error:
                self.send_error_json(error)
            except Exception as error:  # noqa: BLE001
                log_event("request_error", path=path, errorType=type(error).__name__, error=str(error)[:500])
                try:
                    self.send_error_json(HttpError(500, "INTERNAL", "Executor request failed"))
                except OSError:
                    pass
            finally:
                if config.log_requests:
                    log_event("http_request", method=method, path=path, status=self.response_status,
                              durationMs=round((time.monotonic() - started) * 1000, 2))

        def _route(self, name: str, param: str | None, method: str) -> None:
            if name == "healthz":
                self.send_json(200, {"ok": True})
            elif name == "readyz":
                status, body = service.readiness()
                self.send_json(status, body)
            elif name == "bases":
                self.send_json(200, service.bases())
            elif name == "create_environment":
                status, body = service.create_environment(self._read_body())
                self.send_json(status, body)
            elif name == "build_status":
                self.send_json(200, service.build_status(param))
            elif name == "image_info":
                self.send_json(200, service.image_info(param))
            elif name == "delete_image":
                service.delete_image(param)
                self.send_empty()
            elif name == "validate_project":
                self.send_json(200, service.validate_project(self._read_body()))
            elif name == "rank":
                self.send_json(200, service.rank(self._read_body()))
            elif name == "delete_sandboxes":
                service.delete_sandboxes(param)
                self.send_empty()
            else:  # pragma: no cover - routes table and dispatcher are kept in sync
                raise HttpError(404, "NOT_FOUND", "Not found")

        def do_GET(self) -> None:
            self._dispatch("GET")

        def do_POST(self) -> None:
            self._dispatch("POST")

        def do_DELETE(self) -> None:
            self._dispatch("DELETE")

    return Handler


class ExecutorHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128
    allow_reuse_address = True


def make_server(service: ExecutorService, config: Config, *, host: str | None = None, port: int | None = None,
                ) -> ExecutorHTTPServer:
    return ExecutorHTTPServer((config.host if host is None else host, config.port if port is None else port),
                              make_handler(service, config))


def serve_forever(server: ExecutorHTTPServer, on_stop: Callable[[], None] | None = None) -> None:
    try:
        server.serve_forever(poll_interval=0.5)
    finally:
        server.server_close()
        if on_stop:
            on_stop()
