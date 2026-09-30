"""Standard-library HTTP layer: bearer auth, bounded bodies admitted against
the executor's body budget and read under a deadline, routing to
ExecutorService, JSON error envelope."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import re
import socket
import threading
import time
from typing import Any, Callable
from urllib.parse import unquote

from .budget import Reservation
from .config import Config
from .logs import log_event
from .service import ExecutorService, HttpError

BODY_CHUNK_BYTES = 64 * 1024
# REVIEW-2A P-A3: an idle kept-alive connection holds a connection thread, so
# it may idle only briefly (advertised as `Keep-Alive: timeout=`; undici then
# gives the socket up about a second earlier, so it never sends on a socket the
# executor is closing). The body read keeps its own, longer deadline
# (request_socket_timeout_seconds). When few connection threads are free, an
# answer closes its connection instead of keeping it alive.
KEEPALIVE_IDLE_SECONDS = 2.0
KEEPALIVE_MIN_FREE_THREADS = 4
# A refused request whose body was not read is drained this long (bounded)
# before the connection closes, so the peer reads the answer, not a reset.
REFUSAL_DRAIN_SECONDS = 0.5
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
        body_consumed = False
        reservation: Reservation | None = None

        def log_message(self, fmt: str, *args: Any) -> None:  # noqa: D401 - silenced; JSON logs instead
            return

        # -- plumbing ----------------------------------------------------------------

        def _release_reservation(self) -> None:
            if self.reservation is not None:
                self.reservation.release()
                self.reservation = None

        def handle(self) -> None:
            """The first request waits under the socket timeout; a kept-alive
            connection then waits at most KEEPALIVE_IDLE_SECONDS for the next
            one (P-A3), and its thread goes back when it stays idle."""
            self.close_connection = True
            self.handle_one_request()
            while not self.close_connection:
                try:
                    self.connection.settimeout(KEEPALIVE_IDLE_SECONDS)
                except OSError:
                    return
                self.handle_one_request()

        def _keep_alive_headers(self) -> None:
            scarce = getattr(self.server, "free_connection_threads", None)
            if not self.close_connection and callable(scarce) and scarce() < KEEPALIVE_MIN_FREE_THREADS:
                self.close_connection = True
            if self.close_connection:
                self.send_header("Connection", "close")
            else:
                self.send_header("Keep-Alive", f"timeout={int(KEEPALIVE_IDLE_SECONDS)}")

        def send_json(self, status: int, body: Any, headers: dict[str, str] | None = None) -> None:
            # The request's work is done once its answer exists: its body
            # budget goes back before a slow client reads the answer.
            self._release_reservation()
            data = json.dumps(body, separators=(",", ":")).encode("utf-8")
            self.response_status = status
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for key, value in (headers or {}).items():
                self.send_header(key, value)
            self._keep_alive_headers()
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
            self._keep_alive_headers()
            self.end_headers()

        def _authorized(self) -> bool:
            header = self.headers.get("authorization", "")
            if not header.startswith("Bearer "):
                return False
            supplied = header[len("Bearer "):].strip().encode("utf-8")
            return len(token) > 0 and hmac.compare_digest(supplied, token)

        def _declares_body(self) -> bool:
            return bool(self.headers.get("transfer-encoding")) or self.headers.get("content-length", "0").strip() not in ("", "0")

        def _drain(self, length: int, seconds: float | None = None) -> None:
            """Reads and discards ``length`` body bytes in constant memory, so
            a refused request leaves the keep-alive connection usable."""
            deadline = time.monotonic() + (config.request_socket_timeout_seconds if seconds is None else seconds)
            read_some = getattr(self.rfile, "read1", self.rfile.read)
            remaining = length
            try:
                while remaining > 0:
                    if time.monotonic() > deadline:
                        break
                    chunk = read_some(min(remaining, BODY_CHUNK_BYTES))
                    if not chunk:
                        break
                    remaining -= len(chunk)
            except OSError:
                pass
            self.body_consumed = remaining == 0
            if remaining:
                self.close_connection = True

        def _read_body(self) -> Any:
            """The parsed JSON body. The Content-Length is reserved from the
            body budget BEFORE a byte is read (C-2); beyond the budget the
            body is drained unparsed and the request refused with 503. The
            reservation lives until the request ends (``_dispatch``) unless
            the service shrinks it earlier."""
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
            self.reservation = service.body_budget.acquire(length, config.execution_queue_timeout_seconds)
            if self.reservation is None:
                self._drain(length)
                raise HttpError(503, "EXECUTOR_BUSY",
                                "Request bodies in flight have reached the executor's memory budget; retry shortly.",
                                headers={"Retry-After": "1"})
            deadline = time.monotonic() + config.request_socket_timeout_seconds
            # One buffer of exactly the body's size (no chunk list + join).
            raw = bytearray(length)
            view = memoryview(raw)
            read_into = getattr(self.rfile, "readinto1", self.rfile.readinto)
            received = 0
            try:
                while received < length:
                    if time.monotonic() > deadline:
                        self.close_connection = True
                        raise HttpError(408, "REQUEST_TIMEOUT", "Request body was not received in time")
                    count = read_into(view[received:received + BODY_CHUNK_BYTES])
                    if not count:
                        self.close_connection = True
                        raise HttpError(400, "BAD_REQUEST", "Incomplete request body")
                    received += count
            finally:
                view.release()
            self.body_consumed = True
            try:
                text = raw.decode("utf-8")
                del raw  # the raw bytes are gone before the objects are built
                body = json.loads(text)
            except (UnicodeDecodeError, ValueError, RecursionError):
                raise HttpError(400, "BAD_REQUEST", "Invalid JSON") from None
            finally:
                text = None
            if not isinstance(body, dict):
                raise HttpError(400, "BAD_REQUEST", "JSON body must be an object")
            return body

        # -- dispatch ------------------------------------------------------------------

        def _drain_refused_body(self) -> None:
            """Briefly drain the unread body of a refused request (it closes
            the connection) so the peer gets the answer instead of a reset."""
            if self.body_consumed or self.headers.get("transfer-encoding"):
                return
            try:
                length = int(self.headers.get("content-length", "0"))
            except ValueError:
                return
            if length > 0:
                try:
                    # One recv never blocks beyond the drain budget either.
                    self.connection.settimeout(REFUSAL_DRAIN_SECONDS)
                except OSError:
                    return
                self._drain(length, REFUSAL_DRAIN_SECONDS)
                self.body_consumed = False

        def _dispatch(self, method: str) -> None:
            started = time.monotonic()
            # The request line arrived: the rest of the request is read under
            # the request timeouts, not the keep-alive idle timeout.
            try:
                self.connection.settimeout(config.request_socket_timeout_seconds)
            except OSError:
                pass
            path = self.path.partition("?")[0]
            self.response_status = 0
            self.body_consumed = False
            self.reservation = None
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
                if not self.body_consumed and self._declares_body():
                    # Refused before its body was read (401/404/405/413/...):
                    # never let those bytes be parsed as the next request.
                    self.close_connection = True
                    self._drain_refused_body()
                self.send_error_json(error)
            except Exception as error:  # noqa: BLE001
                log_event("request_error", path=path, errorType=type(error).__name__, error=str(error)[:500])
                if not self.body_consumed and self._declares_body():
                    self.close_connection = True
                try:
                    self.send_error_json(HttpError(500, "INTERNAL", "Executor request failed"))
                except OSError:
                    pass
            finally:
                self._release_reservation()
                if not self.body_consumed and self._declares_body():
                    self.close_connection = True  # a body no route read (e.g. on a GET)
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
                self.send_json(200, service.validate_project(self._read_body(), reservation=self.reservation))
            elif name == "rank":
                self.send_json(200, service.rank(self._read_body(), reservation=self.reservation))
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


CONNECTION_WAIT_SECONDS = 0.5
LISTEN_BACKLOG = 32


def _drain_refused_connection(connection: Any, seconds: float = 0.1, limit: int = 4 * 1024 * 1024) -> None:
    """After the refusal was sent (and our side shut down for writing),
    discard what the peer already sent for a moment, so closing does not
    reset the connection before the peer read the answer (P-A3)."""
    deadline = time.monotonic() + seconds
    received = 0
    try:
        connection.shutdown(socket.SHUT_WR)
        while received < limit:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            connection.settimeout(remaining)
            chunk = connection.recv(BODY_CHUNK_BYTES)
            if not chunk:
                return
            received += len(chunk)
    except OSError:
        return


def refuse_connection(connection: Any) -> None:
    """503 EXECUTOR_BUSY written by the accept loop itself (no thread)."""
    body = json.dumps({"error": {"code": "EXECUTOR_BUSY", "message": (
        "The executor is serving its maximum number of connections; retry shortly.")}},
        separators=(",", ":")).encode("utf-8")
    head = ("HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\n"
            f"Content-Length: {len(body)}\r\nRetry-After: 1\r\nCache-Control: no-store\r\n"
            "Connection: close\r\n\r\n").encode("ascii")
    try:
        connection.settimeout(0.5)
        connection.sendall(head + body)
    except OSError:
        return
    _drain_refused_connection(connection)


class ExecutorHTTPServer(ThreadingHTTPServer):
    """At most ``max_connection_threads`` connection threads (each is a task
    of the container's pids budget): the accept loop waits
    CONNECTION_WAIT_SECONDS for a free one, then answers 503 itself; further
    connections wait in a small listen backlog."""

    daemon_threads = True
    request_queue_size = LISTEN_BACKLOG
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], handler: type[BaseHTTPRequestHandler], *,
                 max_connection_threads: int = 32, connection_wait_seconds: float = CONNECTION_WAIT_SECONDS):
        self.max_connection_threads = max(1, max_connection_threads)
        self.connection_threads = threading.BoundedSemaphore(self.max_connection_threads)
        self.connection_wait_seconds = connection_wait_seconds
        self.refused_connections = 0
        self._busy = 0
        self._busy_lock = threading.Lock()
        super().__init__(address, handler)

    def free_connection_threads(self) -> int:
        with self._busy_lock:
            return self.max_connection_threads - self._busy

    def _held(self, delta: int) -> None:
        with self._busy_lock:
            self._busy += delta

    def process_request(self, request: Any, client_address: Any) -> None:
        if not self.connection_threads.acquire(timeout=self.connection_wait_seconds):
            self.refused_connections += 1
            refuse_connection(request)
            self.shutdown_request(request)
            return
        self._held(1)
        try:
            super().process_request(request, client_address)
        except BaseException:
            self._held(-1)
            self.connection_threads.release()
            raise

    def process_request_thread(self, request: Any, client_address: Any) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._held(-1)
            self.connection_threads.release()


def make_server(service: ExecutorService, config: Config, *, host: str | None = None, port: int | None = None,
                connection_wait_seconds: float = CONNECTION_WAIT_SECONDS) -> ExecutorHTTPServer:
    return ExecutorHTTPServer((config.host if host is None else host, config.port if port is None else port),
                              make_handler(service, config), max_connection_threads=config.max_connection_threads,
                              connection_wait_seconds=connection_wait_seconds)


def serve_forever(server: ExecutorHTTPServer, on_stop: Callable[[], None] | None = None) -> None:
    try:
        server.serve_forever(poll_interval=0.5)
    finally:
        server.server_close()
        if on_stop:
            on_stop()
