from __future__ import annotations

from io import BytesIO
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import unittest

import main


class FakeRequestSocket:
    """Minimal socket surface used by BaseHTTPRequestHandler in unit tests."""

    def __init__(self, request: bytes, reader_factory=None):
        self.request = request
        self.response = bytearray()
        self.timeout = None
        self.reader_factory = reader_factory

    def makefile(self, mode: str, _buffering: int | None = None):
        if "r" in mode:
            if self.reader_factory is not None:
                return self.reader_factory(self.request)
            return BytesIO(self.request)
        return BytesIO()

    def settimeout(self, value) -> None:
        self.timeout = value

    def sendall(self, data: bytes) -> None:
        self.response.extend(data)

    def shutdown(self, _how: int) -> None:
        return

    def close(self) -> None:
        return


class StallingReader(BytesIO):
    """Delivers the head of the request normally, then behaves like a socket
    whose peer stopped sending: every further read raises the socket timeout.
    Records how many slots were free at the moment the body read stalled."""

    def __init__(self, data: bytes, deliver: int):
        super().__init__(data)
        self.deliver = deliver
        self.free_slots_when_stalled = None

    def _stall_if_exhausted(self):
        if self.tell() >= self.deliver:
            self.free_slots_when_stalled = main.REQUEST_SLOTS._value
            raise TimeoutError("timed out")

    def readline(self, size=-1):
        self._stall_if_exhausted()
        return super().readline(size)

    def read1(self, size=-1):
        self._stall_if_exhausted()
        limit = self.deliver - self.tell()
        return super().read1(limit if size < 0 else min(size, limit))

    def read(self, size=-1):
        self._stall_if_exhausted()
        limit = self.deliver - self.tell()
        return super().read(limit if size < 0 else min(size, limit))


def build_request(method: str, path: str, body: bytes = b"", request_id: str = "test-request",
                  declared_length: int | None = None) -> bytes:
    headers = [
        f"{method} {path} HTTP/1.1",
        "Host: recommender.internal",
        "Connection: close",
        f"X-Request-ID: {request_id}",
    ]
    if body or declared_length is not None:
        length = len(body) if declared_length is None else declared_length
        headers.extend(["Content-Type: application/json", f"Content-Length: {length}"])
    return ("\r\n".join(headers) + "\r\n\r\n").encode("ascii") + body


def parse_response(raw: bytes):
    raw_headers, raw_body = raw.split(b"\r\n\r\n", 1)
    header_lines = raw_headers.decode("iso-8859-1").split("\r\n")
    status = int(header_lines[0].split(" ", 2)[1])
    response_headers = {
        key.strip(): value.strip()
        for key, value in (line.split(":", 1) for line in header_lines[1:] if ":" in line)
    }
    return status, response_headers, json.loads(raw_body)


def call_handler(method: str, path: str, body: bytes = b"", request_id: str = "test-request"):
    request_socket = FakeRequestSocket(build_request(method, path, body, request_id))
    main.Handler(request_socket, ("127.0.0.1", 12345), object())
    return parse_response(bytes(request_socket.response))


class RecommenderHttpTests(unittest.TestCase):
    def test_liveness_and_readiness_are_distinct(self):
        health_status, _, health = call_handler("GET", "/healthz")
        ready_status, _, ready = call_handler("GET", "/readyz")
        self.assertEqual(health_status, 200)
        self.assertEqual(health, {"ok": True})
        self.assertEqual(ready_status, 200)
        self.assertTrue(ready["sandbox"])
        self.assertEqual(ready["maxConcurrentRequests"], main.MAX_CONCURRENT_REQUESTS)

    def test_echoes_safe_request_id_and_rejects_invalid_json(self):
        status, headers, body = call_handler(
            "POST",
            "/filters/validate",
            b"not-json",
            request_id="trace-123",
        )
        self.assertEqual(status, 400)
        self.assertEqual(headers["X-Request-ID"], "trace-123")
        self.assertEqual(body["error"]["code"], "BAD_REQUEST")

    def test_rejects_work_when_all_bounded_slots_are_occupied(self):
        for _ in range(main.MAX_CONCURRENT_REQUESTS):
            self.assertTrue(main.REQUEST_SLOTS.acquire(timeout=1))
        try:
            status, headers, body = call_handler("POST", "/recommendations/home", b"{}")
        finally:
            for _ in range(main.MAX_CONCURRENT_REQUESTS):
                main.REQUEST_SLOTS.release()
        self.assertEqual(status, 503)
        self.assertEqual(headers["Retry-After"], "1")
        self.assertEqual(body["error"]["code"], "RECOMMENDER_BUSY")


class RequestHardeningTests(unittest.TestCase):
    """Malformed, hostile, or stalled requests are answered, never dropped, and
    never cost a concurrency slot (findings 2-4 of the audit)."""

    def assert_all_slots_free(self):
        self.assertEqual(main.REQUEST_SLOTS._value, main.MAX_CONCURRENT_REQUESTS)

    def test_deeply_nested_json_is_a_400_not_a_dropped_connection(self):
        for hostile in (b"[" * 200_000, b'{"a":' * 100_000):
            with self.subTest(prefix=hostile[:5]):
                status, headers, body = call_handler("POST", "/recommendations/home", hostile)
                self.assertEqual(status, 400)
                self.assertEqual(body["error"]["code"], "BAD_REQUEST")
                self.assertEqual(headers["X-Request-ID"], "test-request")
        self.assert_all_slots_free()

    def test_feed_endpoints_cap_candidates_at_the_c6_limit(self):
        def payload(count):
            return json.dumps({"candidates": [{"id": f"v{i}"} for i in range(count)], "limit": 5}).encode()

        for path in ("/recommendations/home", "/recommendations/related"):
            with self.subTest(path=path):
                status, _, body = call_handler("POST", path, payload(main.MAX_FEED_CANDIDATES + 1))
                self.assertEqual(status, 400)
                self.assertEqual(body["error"]["code"], "BAD_REQUEST")
                self.assertIn(str(main.MAX_FEED_CANDIDATES), body["error"]["message"])

                status, _, body = call_handler("POST", path, payload(main.MAX_FEED_CANDIDATES))
                self.assertEqual(status, 200)
                self.assertEqual(len(body["items"]), 5)

                status, _, body = call_handler("POST", path, json.dumps({"candidates": {"id": "x"}}).encode())
                self.assertEqual(status, 400, "a non-list candidates field is a client error")
        self.assertEqual(main.MAX_FEED_CANDIDATES, 2000)
        self.assert_all_slots_free()

    def test_stalled_body_is_a_408_and_never_holds_a_slot(self):
        head = build_request("POST", "/recommendations/home", declared_length=4096)
        reader = None

        def reader_factory(data):
            nonlocal reader
            reader = StallingReader(data, deliver=len(head))
            return reader

        request_socket = FakeRequestSocket(head, reader_factory=reader_factory)
        main.Handler(request_socket, ("127.0.0.1", 12345), object())
        status, _, body = parse_response(bytes(request_socket.response))
        self.assertEqual(status, 408)
        self.assertEqual(body["error"]["code"], "REQUEST_TIMEOUT")
        # The stall happened while every slot was still free: the body is read
        # before the semaphore is touched, so a dribbling client holds nothing.
        self.assertEqual(reader.free_slots_when_stalled, main.MAX_CONCURRENT_REQUESTS)
        self.assertEqual(request_socket.timeout, main.REQUEST_SOCKET_TIMEOUT_SECONDS)
        self.assert_all_slots_free()

    def test_stalled_body_is_answered_even_when_every_slot_is_busy(self):
        head = build_request("POST", "/recommendations/home", declared_length=4096)
        request_socket = FakeRequestSocket(
            head, reader_factory=lambda data: StallingReader(data, deliver=len(head))
        )
        for _ in range(main.MAX_CONCURRENT_REQUESTS):
            self.assertTrue(main.REQUEST_SLOTS.acquire(timeout=1))
        try:
            main.Handler(request_socket, ("127.0.0.1", 12345), object())
        finally:
            for _ in range(main.MAX_CONCURRENT_REQUESTS):
                main.REQUEST_SLOTS.release()
        status, _, body = parse_response(bytes(request_socket.response))
        # 408 (not 503): the slot was never requested for an unread body.
        self.assertEqual(status, 408)
        self.assertEqual(body["error"]["code"], "REQUEST_TIMEOUT")

    def test_truncated_body_is_a_400(self):
        raw = build_request("POST", "/recommendations/home", body=b'{"cand', declared_length=64)
        request_socket = FakeRequestSocket(raw)
        main.Handler(request_socket, ("127.0.0.1", 12345), object())
        status, _, body = parse_response(bytes(request_socket.response))
        self.assertEqual(status, 400)
        self.assertIn("Incomplete", body["error"]["message"])
        self.assert_all_slots_free()


class MemoryBudgetSelfCheckTests(unittest.TestCase):
    MiB = 1024 * 1024

    def test_plan_keeps_configured_concurrency_when_it_fits_or_no_limit(self):
        self.assertEqual(main.plan_concurrency(3, None, sandbox_mb=512, headroom_mb=256)[0], 3)
        self.assertEqual(main.plan_concurrency(3, 2048 * self.MiB, sandbox_mb=512, headroom_mb=256)[0], 3)

    def test_plan_lowers_concurrency_to_what_fits(self):
        effective, reason = main.plan_concurrency(4, 1024 * self.MiB, sandbox_mb=512, headroom_mb=256)
        self.assertEqual(effective, 1)
        self.assertIn("lowered to 1", reason)
        effective, _ = main.plan_concurrency(32, 4096 * self.MiB, sandbox_mb=512, headroom_mb=256)
        self.assertEqual(effective, 7)

    def test_plan_refuses_when_not_even_one_child_fits(self):
        effective, reason = main.plan_concurrency(2, 600 * self.MiB, sandbox_mb=512, headroom_mb=256)
        self.assertEqual(effective, 0)
        self.assertIn("cannot hold one sandbox child", reason)

    def test_compose_defaults_are_coherent(self):
        # Reads the real defaults from docker-compose.yml so a change there
        # that no longer fits the container's memory limit fails here.
        compose_path = os.path.join(os.path.dirname(__file__), "..", "docker-compose.yml")
        with open(compose_path, encoding="utf-8") as handle:
            compose = handle.read()

        def compose_default(pattern):
            match = re.search(pattern, compose)
            self.assertIsNotNone(match, f"docker-compose.yml no longer matches {pattern!r}")
            return match.group(1)

        concurrency = int(compose_default(r"MAX_CONCURRENT_REQUESTS: \$\{RECOMMENDER_MAX_CONCURRENT_REQUESTS:-(\d+)\}"))
        sandbox_mb = int(compose_default(r"SANDBOX_MEMORY_MB: \$\{SANDBOX_MEMORY_MB:-(\d+)\}"))
        headroom_mb = int(compose_default(r"PARENT_MEMORY_HEADROOM_MB: \$\{RECOMMENDER_PARENT_MEMORY_HEADROOM_MB:-(\d+)\}"))
        limit = compose_default(r"mem_limit: \$\{RECOMMENDER_MEM_LIMIT:-(\d+)g\}")
        limit_mb = int(limit) * 1024
        self.assertLessEqual(main.sandbox_memory_budget_mb(concurrency, sandbox_mb, headroom_mb), limit_mb)
        planned = main.plan_concurrency(concurrency, limit_mb * self.MiB, sandbox_mb=sandbox_mb, headroom_mb=headroom_mb)
        self.assertEqual(planned[0], concurrency)

    def _write(self, root, relative, content):
        path = os.path.join(root, relative.lstrip("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="ascii") as handle:
            handle.write(content)

    def test_cgroup_limit_reads_v2_then_v1_and_treats_unlimited_as_none(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertIsNone(main.cgroup_memory_limit_bytes(root), "no cgroup files -> unlimited")
            self._write(root, "/sys/fs/cgroup/memory/memory.limit_in_bytes", "9223372036854771712\n")
            self.assertIsNone(main.cgroup_memory_limit_bytes(root), "v1 sentinel -> unlimited")
            self._write(root, "/sys/fs/cgroup/memory/memory.limit_in_bytes", "536870912\n")
            self.assertEqual(main.cgroup_memory_limit_bytes(root), 536870912)
            self._write(root, "/sys/fs/cgroup/memory.max", "max\n")
            self.assertIsNone(main.cgroup_memory_limit_bytes(root), "v2 'max' wins over v1")
            self._write(root, "/sys/fs/cgroup/memory.max", "1073741824\n")
            self.assertEqual(main.cgroup_memory_limit_bytes(root), 1073741824)

    def test_apply_memory_budget_rewires_slots_or_refuses_to_start(self):
        from unittest.mock import patch

        saved = (main.MAX_CONCURRENT_REQUESTS, main.REQUEST_SLOTS, main.CGROUP_MEMORY_LIMIT_MB)
        try:
            limit = (main.SANDBOX_MEMORY_MB + main.PARENT_MEMORY_HEADROOM_MB) * self.MiB
            main.MAX_CONCURRENT_REQUESTS = 4
            with patch.object(main, "cgroup_memory_limit_bytes", return_value=limit):
                main.apply_memory_budget()
            self.assertEqual(main.MAX_CONCURRENT_REQUESTS, 1)
            self.assertEqual(main.REQUEST_SLOTS._value, 1)
            self.assertEqual(main.CGROUP_MEMORY_LIMIT_MB, limit // self.MiB)

            with patch.object(main, "cgroup_memory_limit_bytes", return_value=main.PARENT_MEMORY_HEADROOM_MB * self.MiB):
                with self.assertRaises(SystemExit):
                    main.apply_memory_budget()
        finally:
            main.MAX_CONCURRENT_REQUESTS, main.REQUEST_SLOTS, main.CGROUP_MEMORY_LIMIT_MB = saved


class DevelopmentHardeningTests(unittest.TestCase):
    """Outside the container there is no boundary: bind to loopback by default
    and never hand the developer's environment to sandbox children."""

    def test_default_bind_is_loopback_and_exposure_is_warned_outside_containers(self):
        self.assertEqual(main.DEFAULT_HOST, "127.0.0.1")
        for host in ("127.0.0.1", "::1", "localhost", "127.5.5.5"):
            self.assertTrue(main.is_loopback_host(host), host)
        for host in ("0.0.0.0", "::", "192.168.1.20", "example.internal"):
            self.assertFalse(main.is_loopback_host(host), host)
        self.assertIsNone(main.bind_exposure_warning("127.0.0.1", in_container=False))
        self.assertIsNone(main.bind_exposure_warning("0.0.0.0", in_container=True))
        warning = main.bind_exposure_warning("0.0.0.0", in_container=False)
        self.assertIn("/filters/validate", warning)
        self.assertIn("HOST=127.0.0.1", warning)

    def test_container_detection_uses_marker_files_or_a_cgroup_limit(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertFalse(main.running_in_container(root))
            open(os.path.join(root, ".dockerenv"), "w", encoding="ascii").close()
            self.assertTrue(main.running_in_container(root))
        with tempfile.TemporaryDirectory() as root:
            cgroup = os.path.join(root, "sys/fs/cgroup")
            os.makedirs(cgroup)
            with open(os.path.join(cgroup, "memory.max"), "w", encoding="ascii") as handle:
                handle.write("1073741824\n")
            self.assertTrue(main.running_in_container(root))

    def test_scrub_environment_keeps_only_the_allowlist(self):
        environ = {
            "PATH": "/usr/bin",
            "HOME": "/home/dev",
            "LC_ALL": "C.UTF-8",
            "PYTHONPATH": "/x",
            "SANDBOX_MEMORY_MB": "256",
            "OMP_NUM_THREADS": "1",
            "LOG_REQUESTS": "1",
            "PORT": "7010",
            "AWS_SECRET_ACCESS_KEY": "hunter2",
            "GITHUB_TOKEN": "ghp_x",
            "DATABASE_URL": "postgresql://x",
            "SSH_AUTH_SOCK": "/tmp/agent",
            "OPENROUTER_API_KEY": "sk-x",
        }
        removed = main.scrub_environment(environ)
        self.assertEqual(
            removed,
            ["AWS_SECRET_ACCESS_KEY", "DATABASE_URL", "GITHUB_TOKEN", "OPENROUTER_API_KEY", "SSH_AUTH_SOCK"],
        )
        self.assertEqual(
            set(environ),
            {"PATH", "HOME", "LC_ALL", "PYTHONPATH", "SANDBOX_MEMORY_MB", "OMP_NUM_THREADS", "LOG_REQUESTS", "PORT"},
        )
        for variable in main.THREAD_CAP_ENV_VARS:
            self.assertTrue(main.environment_variable_allowed(variable), variable)

    def test_scrubbed_variables_are_not_inherited_by_child_processes(self):
        # os.environ deletions call unsetenv(), so anything spawned afterwards
        # (multiprocessing "spawn" children included) starts without them.
        snapshot = dict(os.environ)
        try:
            os.environ["YEH_TEST_LEAKED_SECRET"] = "must-not-reach-children"
            removed = main.scrub_environment()
            self.assertIn("YEH_TEST_LEAKED_SECRET", removed)
            self.assertNotIn("YEH_TEST_LEAKED_SECRET", os.environ)
            probe = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    "import os; print(repr(os.environ.get('YEH_TEST_LEAKED_SECRET')), 'PATH' in os.environ)",
                ],
                capture_output=True,
                text=True,
                check=True,
                timeout=60,
            )
            self.assertEqual(probe.stdout.split(), ["None", "True"])
        finally:
            os.environ.clear()
            os.environ.update(snapshot)


NUMPY_ALGORITHM_SOURCE = (
    "import numpy as np\n"
    "\n"
    "def score_candidate(candidate, context):\n"
    '    features = np.array([candidate["view_count"], candidate["like_count"], candidate["freshness"]])\n'
    "    weights = np.array([0.001, 0.01, 5.0])\n"
    "    return float(np.dot(features, weights))\n"
)


class ResearchPythonHttpTests(unittest.TestCase):
    def test_filters_validate_accepts_a_numpy_source_end_to_end(self):
        body = json.dumps({
            "stage": "algorithm",
            "source": NUMPY_ALGORITHM_SOURCE,
            "samples": [],
        }).encode("utf-8")
        status, _, response = call_handler("POST", "/filters/validate", body)
        self.assertEqual(status, 200)
        self.assertTrue(response["valid"], response.get("error"))
        self.assertEqual(len(response["results"]), 3)
        for row in response["results"]:
            self.assertNotIsInstance(row.get("value"), bool)
            self.assertIsInstance(row.get("value"), (int, float))
            self.assertTrue(math.isfinite(row["value"]))

    def test_readyz_reports_only_the_allowlisted_numpy_package(self):
        _, _, body = call_handler("GET", "/readyz")
        packages = body["packages"]
        self.assertIsInstance(packages, dict)
        # numpy is the one allowlisted third-party root: it must be present
        # and report a real (non-null) version string on this deployment.
        self.assertIn("numpy", packages)
        self.assertIsInstance(packages["numpy"], str)
        self.assertTrue(packages["numpy"])
        # scipy and pandas were removed from the allowlist (their lazy I/O
        # surfaces cannot be contained by the static import check), so the
        # hardened /readyz reports only allowlisted third-party roots.
        self.assertNotIn("scipy", packages)
        self.assertNotIn("pandas", packages)


if __name__ == "__main__":
    unittest.main()
