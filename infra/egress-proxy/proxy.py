#!/usr/bin/env python3
"""Allowlisting HTTP CONNECT proxy for environment builds (standard library).

The only network path out of a build sandbox. It accepts exactly one thing:
``CONNECT host:port`` for a (host, port) pair in ALLOWED_HOSTS (default
``pypi.org:443,files.pythonhosted.org:443``); everything else is refused
(405 for other methods, 403 for other destinations). After the tunnel is
established the proxy relays bytes blindly — TLS stays end-to-end between pip
and PyPI, so the proxy never sees or alters package data and cannot be used to
reach anything else. Bounded: max concurrent tunnels, connect timeout, idle
timeout, a hard per-tunnel lifetime and at most 2 x 256 KiB buffered per
tunnel (a slow reader paces the fast side through TCP backpressure; it is
never cut off).

Environment: PORT (3128), ALLOWED_HOSTS, MAX_CONNECTIONS (32),
CONNECT_TIMEOUT_SECONDS (10), IDLE_TIMEOUT_SECONDS (60),
MAX_LIFETIME_SECONDS (900), LOG_REQUESTS (1).
"""

from __future__ import annotations

import json
import os
import select
import socket
import socketserver
import sys
import threading
import time

MAX_REQUEST_LINE = 8 * 1024
MAX_HEADER_LINES = 64
# Bytes read from one side and not yet written to the other. Reading pauses
# while it is full, so a slow reader slows the fast side down (TCP
# backpressure) instead of growing memory: at most 2 x this per tunnel.
MAX_PENDING_BYTES = 256 * 1024
RECV_BYTES = 64 * 1024


def _int_env(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        return min(maximum, max(minimum, int(os.environ.get(name, str(default)))))
    except ValueError:
        return default


def parse_allowed_hosts(raw: str) -> set[tuple[str, int]]:
    allowed: set[tuple[str, int]] = set()
    for item in raw.split(","):
        item = item.strip().lower()
        if not item:
            continue
        host, _, port = item.rpartition(":")
        if not host or not port.isdigit():
            raise SystemExit(f"ALLOWED_HOSTS entry must be host:port, got {item!r}")
        allowed.add((host, int(port)))
    if not allowed:
        raise SystemExit("ALLOWED_HOSTS must not be empty")
    return allowed


def log(event: str, **fields: object) -> None:
    if os.environ.get("LOG_REQUESTS", "1") == "1":
        print(json.dumps({"event": event, **fields}, separators=(",", ":")), file=sys.stderr, flush=True)


class ProxyServer(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 64

    def __init__(self, address: tuple[str, int], allowed: set[tuple[str, int]], *, max_connections: int = 32,
                 connect_timeout: float = 10.0, idle_timeout: float = 60.0, max_lifetime: float = 900.0):
        self.allowed = allowed
        self.slots = threading.BoundedSemaphore(max_connections)
        self.connect_timeout = connect_timeout
        self.idle_timeout = idle_timeout
        self.max_lifetime = max_lifetime
        super().__init__(address, ConnectHandler)


class ConnectHandler(socketserver.StreamRequestHandler):
    timeout = 15.0  # for reading the CONNECT request itself
    server: ProxyServer

    def reply(self, status: int, reason: str, extra: str = "") -> None:
        body = f"{status} {reason}\n".encode()
        head = (f"HTTP/1.1 {status} {reason}\r\nContent-Type: text/plain\r\nContent-Length: {len(body)}\r\n"
                f"Connection: close\r\n{extra}\r\n").encode()
        try:
            self.wfile.write(head + body)
        except OSError:
            pass

    def handle(self) -> None:
        if not self.server.slots.acquire(blocking=False):
            self.reply(503, "Service Unavailable")
            return
        try:
            self._handle()
        finally:
            self.server.slots.release()

    def _handle(self) -> None:
        try:
            request_line = self.rfile.readline(MAX_REQUEST_LINE + 1)
        except (OSError, ValueError):
            return
        if not request_line or len(request_line) > MAX_REQUEST_LINE:
            self.reply(400, "Bad Request")
            return
        parts = request_line.decode("latin-1", "replace").strip().split()
        if len(parts) != 3 or not parts[2].startswith("HTTP/1."):
            self.reply(400, "Bad Request")
            return
        method, target = parts[0], parts[1]
        # Drain headers (bounded) so the reply is not misparsed by the client.
        for _ in range(MAX_HEADER_LINES):
            try:
                header = self.rfile.readline(MAX_REQUEST_LINE + 1)
            except (OSError, ValueError):
                return
            if not header or header in (b"\r\n", b"\n"):
                break
            if len(header) > MAX_REQUEST_LINE:
                self.reply(431, "Request Header Fields Too Large")
                return
        else:
            self.reply(431, "Request Header Fields Too Large")
            return
        if method != "CONNECT":
            self.reply(405, "Method Not Allowed", "Allow: CONNECT\r\n")
            log("refused_method", method=method[:16], peer=self.client_address[0])
            return
        host, _, port_text = target.rpartition(":")
        host = host.strip("[]").lower()
        if not host or not port_text.isdigit() or (host, int(port_text)) not in self.server.allowed:
            self.reply(403, "Forbidden")
            log("refused_target", target=target[:120], peer=self.client_address[0])
            return
        port = int(port_text)
        try:
            upstream = socket.create_connection((host, port), timeout=self.server.connect_timeout)
        except OSError as error:
            self.reply(502, "Bad Gateway")
            log("connect_failed", host=host, port=port, error=str(error)[:200])
            return
        try:
            self.wfile.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            self.wfile.flush()
        except OSError:
            upstream.close()
            return
        log("tunnel_open", host=host, port=port, peer=self.client_address[0])
        sent, received = self.relay(upstream)
        log("tunnel_closed", host=host, port=port, bytesToUpstream=sent, bytesToClient=received)

    def relay(self, upstream: socket.socket) -> tuple[int, int]:
        """Copies bytes both ways until both directions ended, the tunnel
        idled out or reached its lifetime. Non-blocking sockets driven by
        select() on readability AND writability, one bounded buffer per
        direction: a peer that reads slower than the other side writes is
        paced, never cut off (sendall() on a non-blocking socket raised as
        soon as the peer's buffer was full and tore the tunnel down)."""
        client = self.connection
        client.setblocking(False)
        upstream.setblocking(False)
        peer = {client: upstream, upstream: client}
        # pending[s]: bytes waiting to be written TO s.
        pending: dict[socket.socket, bytearray] = {client: bytearray(), upstream: bytearray()}
        reading = {client: True, upstream: True}
        write_shut = {client: False, upstream: False}
        started = time.monotonic()
        last_activity = started
        sent = received = 0
        try:
            while True:
                now = time.monotonic()
                if now - last_activity > self.server.idle_timeout or now - started > self.server.max_lifetime:
                    break
                for source in (client, upstream):
                    # A side that ended: once what it sent is delivered, pass
                    # the end on (half-close), so the other side sees EOF.
                    target = peer[source]
                    if not reading[source] and not pending[target] and not write_shut[target]:
                        write_shut[target] = True
                        try:
                            target.shutdown(socket.SHUT_WR)
                        except OSError:
                            pass
                if not reading[client] and not reading[upstream] and not pending[client] and not pending[upstream]:
                    break
                readers = [s for s in (client, upstream) if reading[s] and len(pending[peer[s]]) < MAX_PENDING_BYTES]
                writers = [s for s in (client, upstream) if pending[s]]
                if not readers and not writers:
                    break
                readable, writable, _ = select.select(readers, writers, [], 1.0)
                failed = False
                for target in writable:
                    try:
                        count = target.send(pending[target])
                    except (BlockingIOError, InterruptedError):
                        continue
                    except OSError:
                        failed = True
                        break
                    del pending[target][:count]
                    last_activity = time.monotonic()
                    if target is upstream:
                        sent += count
                    else:
                        received += count
                if failed:
                    break
                for source in readable:
                    try:
                        data = source.recv(RECV_BYTES)
                    except (BlockingIOError, InterruptedError):
                        continue
                    except OSError:
                        failed = True
                        break
                    if not data:
                        reading[source] = False
                        continue
                    pending[peer[source]] += data
                    last_activity = time.monotonic()
                if failed:
                    break
        finally:
            try:
                upstream.close()
            except OSError:
                pass
        return sent, received


def main() -> int:
    port = _int_env("PORT", 3128, 1, 65535)
    allowed = parse_allowed_hosts(os.environ.get("ALLOWED_HOSTS", "pypi.org:443,files.pythonhosted.org:443"))
    server = ProxyServer(
        ("0.0.0.0", port), allowed,
        max_connections=_int_env("MAX_CONNECTIONS", 32, 1, 1024),
        connect_timeout=float(_int_env("CONNECT_TIMEOUT_SECONDS", 10, 1, 120)),
        idle_timeout=float(_int_env("IDLE_TIMEOUT_SECONDS", 60, 5, 3600)),
        max_lifetime=float(_int_env("MAX_LIFETIME_SECONDS", 900, 10, 86400)),
    )
    log("proxy_started", port=port, allowed=sorted(f"{h}:{p}" for h, p in allowed))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
