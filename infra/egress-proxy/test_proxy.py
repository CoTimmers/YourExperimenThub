from __future__ import annotations

import os
import socket
import socketserver
import sys
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import proxy  # noqa: E402


class EchoHandler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        while True:
            data = self.request.recv(4096)
            if not data:
                return
            self.request.sendall(data.upper())


class ProxyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.echo = socketserver.ThreadingTCPServer(("127.0.0.1", 0), EchoHandler)
        cls.echo.daemon_threads = True
        threading.Thread(target=cls.echo.serve_forever, daemon=True).start()
        cls.echo_port = cls.echo.server_address[1]
        cls.server = proxy.ProxyServer(("127.0.0.1", 0), {("127.0.0.1", cls.echo_port)}, max_connections=2,
                                       idle_timeout=5.0)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.echo.shutdown()
        cls.echo.server_close()

    def connect(self) -> socket.socket:
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        return sock

    def request(self, raw: bytes) -> bytes:
        with self.connect() as sock:
            sock.sendall(raw)
            chunks = b""
            while True:
                data = sock.recv(4096)
                if not data:
                    break
                chunks += data
            return chunks

    def test_connect_to_allowed_host_relays_bytes(self) -> None:
        with self.connect() as sock:
            sock.sendall(f"CONNECT 127.0.0.1:{self.echo_port} HTTP/1.1\r\nHost: x\r\n\r\n".encode())
            head = sock.recv(4096)
            self.assertTrue(head.startswith(b"HTTP/1.1 200 Connection Established"), head)
            sock.sendall(b"hello tunnel")
            self.assertEqual(sock.recv(4096), b"HELLO TUNNEL")

    def test_refuses_other_destinations(self) -> None:
        response = self.request(b"CONNECT pypi.org:443 HTTP/1.1\r\n\r\n")
        self.assertTrue(response.startswith(b"HTTP/1.1 403"), response)
        response = self.request(f"CONNECT 127.0.0.1:{self.echo_port + 1} HTTP/1.1\r\n\r\n".encode())
        self.assertTrue(response.startswith(b"HTTP/1.1 403"), response)

    def test_refuses_plain_http_methods(self) -> None:
        response = self.request(b"GET http://pypi.org/simple/ HTTP/1.1\r\nHost: pypi.org\r\n\r\n")
        self.assertTrue(response.startswith(b"HTTP/1.1 405"), response)
        self.assertIn(b"Allow: CONNECT", response)

    def test_malformed_request(self) -> None:
        self.assertTrue(self.request(b"garbage\r\n\r\n").startswith(b"HTTP/1.1 400"))
        self.assertTrue(self.request(b"CONNECT x HTTP/1.1\r\n" + b"H: v\r\n" * 70 + b"\r\n").startswith(b"HTTP/1.1 431"))

    def test_parse_allowed_hosts(self) -> None:
        self.assertEqual(proxy.parse_allowed_hosts(" PyPI.org:443 ,files.pythonhosted.org:443,"),
                         {("pypi.org", 443), ("files.pythonhosted.org", 443)})
        with self.assertRaises(SystemExit):
            proxy.parse_allowed_hosts("pypi.org")


class BulkHandler(socketserver.BaseRequestHandler):
    """An upstream faster than any client: writes ``TOTAL`` bytes as fast as
    the socket takes them, then closes (like a CDN serving a large wheel)."""

    TOTAL = 24 * 1024 * 1024

    def handle(self) -> None:
        chunk = bytes(range(256)) * 256
        sent = 0
        try:
            while sent < self.TOTAL:
                self.request.sendall(chunk)
                sent += len(chunk)
        except OSError:
            pass


class SlowConsumerTests(unittest.TestCase):
    """REVIEW-2 (draft C1): the relay wrote with sendall() on non-blocking
    sockets; as soon as the client read slower than upstream wrote, sendall
    raised BlockingIOError and the tunnel was torn down after ~4 MiB, so any
    large wheel download failed. Bytes must flow with backpressure instead."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.upstream = socketserver.ThreadingTCPServer(("127.0.0.1", 0), BulkHandler)
        cls.upstream.daemon_threads = True
        threading.Thread(target=cls.upstream.serve_forever, daemon=True).start()
        cls.upstream_port = cls.upstream.server_address[1]
        cls.server = proxy.ProxyServer(("127.0.0.1", 0), {("127.0.0.1", cls.upstream_port)}, max_connections=2,
                                       idle_timeout=10.0)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.upstream.shutdown()
        cls.upstream.server_close()

    def test_a_client_slower_than_upstream_receives_everything(self) -> None:
        import time

        with socket.create_connection(("127.0.0.1", self.port), timeout=20) as sock:
            sock.sendall(f"CONNECT 127.0.0.1:{self.upstream_port} HTTP/1.1\r\nHost: x\r\n\r\n".encode())
            head = b""
            while b"\r\n\r\n" not in head:
                head += sock.recv(1)
            self.assertTrue(head.startswith(b"HTTP/1.1 200"), head)
            time.sleep(1.5)  # every buffer on the way fills up meanwhile
            # Byte n of the stream is n % 256: check order and integrity.
            pattern = bytes(range(256)) * 257
            received = 0
            while True:
                data = sock.recv(65536)
                if not data:
                    break
                start = received % 256
                self.assertEqual(data, pattern[start:start + len(data)], f"corrupted after byte {received}")
                received += len(data)
                if received < 4 * 1024 * 1024:
                    time.sleep(0.002)  # read slower than loopback
        self.assertEqual(received, BulkHandler.TOTAL)


if __name__ == "__main__":
    unittest.main()
