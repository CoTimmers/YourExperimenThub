"""HTTP layer: auth, routing, body handling and the full route set against
the service with the local agent."""

from __future__ import annotations

import http.client
import json
import threading
import time
import unittest
from typing import Any

from testing_support import TOKEN, FakeDockerCli, LocalBuildDriver, LocalSandboxDriver, PROJECT, dataset, rank_body, test_config
from yeh_executor.httpserver import make_server
from yeh_executor.service import ExecutorService

QUIET = lambda *args, **kwargs: None  # noqa: E731


class HttpTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.driver = LocalSandboxDriver()
        cls.config = test_config(max_body_bytes=2_000_000)
        cls.service = ExecutorService(cls.config, FakeDockerCli(), sandbox_driver=cls.driver,
                                      build_driver=LocalBuildDriver(), log=QUIET)
        cls.service.startup(ensure_base=False, start_reaper=False)
        cls.service.base_ready = True
        cls.server = make_server(cls.service, cls.config, host="127.0.0.1", port=0)
        cls.port = cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.service.shutdown()
        cls.driver.close()

    def call(self, method: str, path: str, body: Any = None, *, token: str | None = TOKEN,
             raw: bytes | None = None, headers: dict[str, str] | None = None) -> tuple[int, Any, dict[str, str]]:
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        request_headers = dict(headers or {})
        if token is not None:
            request_headers["Authorization"] = f"Bearer {token}"
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        if data is not None:
            request_headers.setdefault("Content-Type", "application/json")
        connection.request(method, path, body=data, headers=request_headers)
        response = connection.getresponse()
        payload = response.read()
        connection.close()
        parsed = json.loads(payload) if payload else None
        return response.status, parsed, {k.lower(): v for k, v in response.getheaders()}


class AuthAndRoutingTests(HttpTestCase):
    def test_healthz_without_token(self) -> None:
        self.assertEqual(self.call("GET", "/healthz", token=None)[:2], (200, {"ok": True}))

    def test_auth_required(self) -> None:
        status, body, headers = self.call("GET", "/readyz", token=None)
        self.assertEqual((status, body["error"]["code"]), (401, "UNAUTHORIZED"))
        self.assertEqual(headers.get("www-authenticate"), "Bearer")
        self.assertEqual(self.call("GET", "/readyz", token="x" * 40)[0], 401)
        self.assertEqual(self.call("GET", "/readyz", token=TOKEN + "x")[0], 401)
        status, body, _ = self.call("GET", "/readyz")
        self.assertEqual(status, 200)
        self.assertEqual(body["bases"], [{"id": "scientific-cpu-1", "ready": True}])

    def test_bases(self) -> None:
        status, body, _ = self.call("GET", "/bases")
        self.assertEqual(status, 200)
        self.assertEqual(body["items"][0]["python"], "3.12.14")
        self.assertIn({"name": "numpy", "version": "2.5.3"}, body["items"][0]["packages"])

    def test_not_found_and_method_not_allowed(self) -> None:
        self.assertEqual(self.call("GET", "/nope")[1]["error"]["code"], "NOT_FOUND")
        self.assertEqual(self.call("GET", "/rank")[0], 405)
        self.assertEqual(self.call("POST", "/healthz", body={})[0], 405)

    def test_body_errors(self) -> None:
        self.assertEqual(self.call("POST", "/rank")[1]["error"]["code"], "BAD_REQUEST")
        self.assertEqual(self.call("POST", "/rank", raw=b"{not json")[1]["error"]["code"], "BAD_REQUEST")
        self.assertEqual(self.call("POST", "/rank", raw=b"[]")[1]["error"]["code"], "BAD_REQUEST")
        # Oversized bodies are refused from the Content-Length header alone,
        # before any byte of the body is read (the server then closes).
        import socket

        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as sock:
            sock.sendall((f"POST /rank HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {TOKEN}\r\n"
                          "Content-Type: application/json\r\nContent-Length: 2000001\r\n\r\n").encode())
            head = b""
            while True:  # the server answers and closes the connection
                chunk = sock.recv(4096)
                if not chunk:
                    break
                head += chunk
        self.assertIn(b"HTTP/1.1 413", head)
        self.assertIn(b"PAYLOAD_TOO_LARGE", head)
        status, body, _ = self.call("POST", "/rank", raw=b"{}", headers={"Transfer-Encoding": "chunked"})
        self.assertEqual(status, 400)
        self.assertEqual(self.call("POST", "/rank", body={"experimentId": 5})[1]["error"]["code"], "VALIDATION")


class RouteFlowTests(HttpTestCase):
    def test_rank_cold_protocol_and_project_error_envelope(self) -> None:
        status, body, _ = self.call("POST", "/rank", body=rank_body())
        self.assertEqual((status, body["error"]["code"]), (409, "SANDBOX_COLD"))
        status, body, _ = self.call("POST", "/rank", body=rank_body(files=PROJECT, dataset=dataset()))
        self.assertEqual(status, 200, body)
        self.assertEqual([r["videoId"] for r in body["ranking"]], ["c", "b", "a"])
        self.assertFalse(body["warm"])
        status, body, _ = self.call("POST", "/rank", body=rank_body())
        self.assertEqual((status, body["warm"]), (200, True))
        self.assertEqual(self.call("DELETE", "/sandboxes/exp-1")[0], 204)
        self.assertEqual(self.call("POST", "/rank", body=rank_body())[0], 409)
        bad = {"recommender.py": "class Recommender:\n    def rank(self, r):\n        raise KeyError('k')\n"}
        status, body, _ = self.call("POST", "/rank", body=rank_body(experimentId="exp-9", files=bad, dataset=dataset()))
        self.assertEqual((status, body["error"]["code"], body["error"]["stage"]), (422, "PROJECT_ERROR", "rank"))
        self.assertIn("KeyError", body["error"]["message"])
        self.assertIn("traceback", body["error"])
        self.assertEqual(self.call("DELETE", "/sandboxes/exp-9")[0], 204)

    def test_cold_rank_keeps_warming_after_the_client_aborts(self) -> None:
        """The API gives up on a cold rank after its own timeout; the executor
        must finish load + fit anyway so the sandbox becomes warm, and must
        answer concurrent requests for the same key with 503 instead of
        piling up threads."""
        slow_fit = {"recommender.py": "import time\nclass Recommender:\n    def fit(self, d):\n        time.sleep(2.5)\n    def rank(self, r):\n        return {c['videoId']: 1.0 for c in r['candidates']}\n"}
        body = rank_body(experimentId="exp-abort", files=slow_fit, dataset=dataset())
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=0.5)
        connection.request("POST", "/rank", body=json.dumps(body).encode(),
                           headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
        with self.assertRaises(TimeoutError):
            connection.getresponse()
        connection.close()  # the client is gone; the executor keeps going
        status, answer, headers = self.call("POST", "/rank", body=rank_body(experimentId="exp-abort"))
        self.assertEqual((status, answer["error"]["code"], headers.get("retry-after")), (503, "EXECUTOR_BUSY", "5"))
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            status, answer, _ = self.call("POST", "/rank", body=rank_body(experimentId="exp-abort"))
            if status == 200:
                break
            time.sleep(0.25)
        self.assertEqual(status, 200, answer)
        self.assertTrue(answer["warm"])
        self.assertEqual(self.call("DELETE", "/sandboxes/exp-abort")[0], 204)

    def test_validate_route(self) -> None:
        status, body, _ = self.call("POST", "/projects/validate", body={
            "tenantId": "tenant-1", "imageTag": None, "baseId": "scientific-cpu-1", "files": PROJECT, "dataset": dataset(),
            "request": rank_body()["request"],
        })
        self.assertEqual(status, 200, body)
        self.assertTrue(body["valid"])
        self.assertEqual(set(body), {"valid", "output", "durationMs", "cpuMs", "ranking"})

    def test_environment_routes(self) -> None:
        status, body, _ = self.call("POST", "/environments", body={"tenantId": "tenant-1", "baseId": "scientific-cpu-1", "requirements": "tinypkg==0.1.0\n"})
        self.assertEqual((status, body["status"]), (202, "building"))
        build_id, tag = body["buildId"], body["imageTag"]
        for _ in range(200):
            status, body, _ = self.call("GET", f"/environments/builds/{build_id}")
            self.assertEqual(status, 200)
            if body["status"] != "building":
                break
            time.sleep(0.05)
        self.assertEqual(body["status"], "ready", body)
        self.assertEqual(body["packages"], [{"name": "TinyPkg", "version": "0.1.0"}])
        status, body, _ = self.call("GET", f"/environments/images/{tag}")
        self.assertEqual((status, body["imageTag"]), (200, tag))
        status, body, _ = self.call("POST", "/environments", body={"tenantId": "tenant-1", "baseId": "scientific-cpu-1", "requirements": "tinypkg==0.1.0"})
        self.assertEqual((status, body["status"]), (200, "ready"))
        status, body, _ = self.call("GET", "/readyz")
        self.assertGreater(body["envBytes"], 0)
        self.assertEqual(self.call("DELETE", f"/environments/images/{tag}")[0], 204)
        self.assertEqual(self.call("GET", f"/environments/images/{tag}")[0], 404)
        self.assertEqual(self.call("DELETE", f"/environments/images/{tag}")[0], 204)
        self.assertEqual(self.call("GET", "/environments/builds/" + "0" * 32)[1]["error"]["code"], "BUILD_NOT_FOUND")
        self.assertEqual(self.call("GET", "/environments/builds/zzz")[0], 400)
        self.assertEqual(self.call("DELETE", "/environments/images/alpine:latest")[0], 400)
        status, body, _ = self.call("POST", "/environments", body={"tenantId": "tenant-1", "baseId": "scientific-cpu-1", "requirements": "nvidia-cudnn-cu12==9"})
        self.assertEqual((status, body["error"]["code"]), (400, "VALIDATION"))
        self.assertIn("CPU only", body["error"]["message"])


if __name__ == "__main__":
    unittest.main()
