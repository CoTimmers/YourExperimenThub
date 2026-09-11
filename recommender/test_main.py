from __future__ import annotations

from io import BytesIO
import json
import math
import unittest

import main


class FakeRequestSocket:
    """Minimal socket surface used by BaseHTTPRequestHandler in unit tests."""

    def __init__(self, request: bytes):
        self.request = request
        self.response = bytearray()

    def makefile(self, mode: str, _buffering: int | None = None):
        if "r" in mode:
            return BytesIO(self.request)
        return BytesIO()

    def sendall(self, data: bytes) -> None:
        self.response.extend(data)

    def shutdown(self, _how: int) -> None:
        return

    def close(self) -> None:
        return


def call_handler(method: str, path: str, body: bytes = b"", request_id: str = "test-request"):
    headers = [
        f"{method} {path} HTTP/1.1",
        "Host: recommender.internal",
        "Connection: close",
        f"X-Request-ID: {request_id}",
    ]
    if body:
        headers.extend(["Content-Type: application/json", f"Content-Length: {len(body)}"])
    raw_request = ("\r\n".join(headers) + "\r\n\r\n").encode("ascii") + body
    request_socket = FakeRequestSocket(raw_request)
    main.Handler(request_socket, ("127.0.0.1", 12345), object())
    raw_headers, raw_body = bytes(request_socket.response).split(b"\r\n\r\n", 1)
    header_lines = raw_headers.decode("iso-8859-1").split("\r\n")
    status = int(header_lines[0].split(" ", 2)[1])
    response_headers = {
        key.strip(): value.strip()
        for key, value in (line.split(":", 1) for line in header_lines[1:] if ":" in line)
    }
    return status, response_headers, json.loads(raw_body)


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
