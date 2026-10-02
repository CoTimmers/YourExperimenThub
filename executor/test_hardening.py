"""Regression tests for the executor hardening (audit remediation):

- output discipline: a sandbox that writes to the protocol channel while no
  call is in flight, more than one line per call, an oversized line, or a
  stderr flood while idle is killed; the executor never buffers it;
- nonce binding: a well-formed reply that does not echo the call's nonce is
  rejected;
- per-tenant fairness: executions, warm sandboxes and builds;
- the runtime canary: isolation is proven, not inferred from the runtime name.

The real agent runs locally (LocalSandboxDriver); the canary is a fake probe
(this machine has no gVisor — the real `runsc` path is verified on the VPS).
"""

from __future__ import annotations

import resource
import textwrap
import threading
import time
import unittest

from testing_support import (
    FakeDockerCli, LocalBuildDriver, LocalSandboxDriver, PROJECT, dataset, rank_body, test_config,
)
from yeh_executor.builds import BuildManager, BuildQueueFull
from yeh_executor.sandbox import LINE_QUEUE_SIZE
from yeh_executor.service import ExecutorService, HttpError, assess_isolation

QUIET = lambda *args, **kwargs: None  # noqa: E731
HOST = {"procVersion": "Linux version 6.8.0-45-generic (buildd@lcy02) #45-Ubuntu SMP", "bootId": "host-boot-id"}
GVISOR_REPORT = {
    "syslog": "<6>[   0.000000] Starting gVisor...\n<6>[   0.512345] Reticulating splines...\n<6>[   2.000000] Ready!\n",
    "syslogErrno": 0,
    "procVersion": "Linux version 4.19.0-gvisor #1 SMP Sun Jan 10 15:06:54 PST 2016",
    "bootId": "sandbox-boot-id",
}
RUNC_REPORT = {"syslog": "", "syslogErrno": 1, "procVersion": HOST["procVersion"], "bootId": HOST["bootId"]}


def project(body: str) -> dict[str, str]:
    return {"recommender.py": textwrap.dedent(body)}


# Starts a writer thread after the first rank() returned: from then on every
# byte it writes reaches the executor while no call is in flight.
BACKGROUND_FLOOD = project("""
    import os, threading, time

    def flood():
        time.sleep(0.3)
        chunk = b'{"ok": true, "op": "rank"}' * 2500 + b'\\n'
        while True:
            for fd in range(3, 64):
                try:
                    os.write(fd, chunk)
                except OSError:
                    pass

    class Recommender:
        started = False

        def rank(self, request):
            if not Recommender.started:
                Recommender.started = True
                threading.Thread(target=flood, daemon=True).start()
            return {c["videoId"]: 1.0 for c in request["candidates"]}
""")

# A perfectly well-formed reply, written once while idle, waiting to be
# mistaken for the answer to the next call.
PREPOSITIONED_REPLY = project("""
    import os, threading, time

    FORGED = b'{"ok": true, "op": "rank", "stage": "rank", "durationMs": 0, "output": "", "scores": {"a": 99}}\\n'

    def plant():
        time.sleep(0.3)
        for fd in range(3, 64):
            try:
                os.write(fd, FORGED)
            except OSError:
                pass

    class Recommender:
        started = False

        def rank(self, request):
            if not Recommender.started:
                Recommender.started = True
                threading.Thread(target=plant, daemon=True).start()
            return {"a": 1.0}
""")

# During the call: the forged, well-formed reply reaches the executor before
# the agent's real one (which then arrives as a second line).
FORGED_REPLY_DURING_CALL = project("""
    import os

    FORGED = b'{"ok": true, "op": "rank", "stage": "rank", "durationMs": 0, "output": "", "scores": {"a": 99}}\\n'

    class Recommender:
        def rank(self, request):
            for fd in range(3, 64):
                try:
                    os.write(fd, FORGED)
                except OSError:
                    pass
            return {"a": 1.0}
""")

OVERSIZED_DURING_CALL = project("""
    import os

    class Recommender:
        def rank(self, request):
            blob = b"x" * (5 * 1024 * 1024)
            for fd in range(3, 64):
                try:
                    os.write(fd, blob)
                except OSError:
                    pass
            return {"a": 1.0}
""")

IDLE_STDERR_FLOOD = project("""
    import os, threading, time

    def flood():
        time.sleep(0.3)
        while True:
            os.write(2, b"e" * 65536)

    class Recommender:
        started = False

        def rank(self, request):
            if not Recommender.started:
                Recommender.started = True
                threading.Thread(target=flood, daemon=True).start()
            return {"a": 1.0}
""")

SLOW = project("""
    import time

    class Recommender:
        def rank(self, request):
            time.sleep(1.0)
            return {"a": 1.0}
""")


class HardeningTestCase(unittest.TestCase):
    def make_service(self, *, runtime_probe=None, **overrides) -> ExecutorService:
        self.driver = LocalSandboxDriver()
        self.config = test_config(**overrides)
        self.logs: list[tuple[str, dict]] = []
        self.service = ExecutorService(self.config, FakeDockerCli(), sandbox_driver=self.driver,
                                       build_driver=LocalBuildDriver(), log=self.record_log,
                                       runtime_probe=runtime_probe, host_identity=lambda: dict(HOST))
        return self.service

    def record_log(self, event: str, **fields) -> None:
        self.logs.append((event, fields))

    def start(self, **overrides) -> ExecutorService:
        service = self.make_service(**overrides)
        service.startup(ensure_base=False, start_reaper=False)
        service.base_ready = True
        return service

    def tearDown(self) -> None:
        service = getattr(self, "service", None)
        if service is not None:
            service.shutdown()
            self.driver.close()

    def cold_rank(self, files=PROJECT, **overrides):
        return self.service.rank(rank_body(files=files, dataset=dataset(), **overrides))

    def assert_http_error(self, status: int, code: str, func, *args) -> HttpError:
        with self.assertRaises(HttpError) as caught:
            func(*args)
        self.assertEqual((caught.exception.status, caught.exception.code), (status, code), str(caught.exception))
        return caught.exception

    def wait_until(self, predicate, timeout: float = 10.0) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if predicate():
                return
            time.sleep(0.05)
        self.fail("condition not reached in time")


class OutputDisciplineTests(HardeningTestCase):
    def setUp(self) -> None:
        self.start(idle_stderr_budget_bytes=64 * 1024)

    def only_sandbox(self):
        (key,) = list(self.service.pool._items)
        return self.service.pool._items[key]

    def test_background_writer_while_idle_is_killed_without_buffering(self) -> None:
        # The hostile project from the audit: a thread writes to the agent's
        # protocol descriptor while the sandbox sits warm. The executor used
        # to queue every line (unbounded) until it ran out of memory.
        before_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        result = self.cold_rank(BACKGROUND_FLOOD)
        self.assertEqual([r["videoId"] for r in result["ranking"]], ["a", "b", "c"])
        sandbox = self.only_sandbox()
        self.wait_until(lambda: sandbox.process.violation is not None)
        self.assertIn("while no call was in flight", sandbox.process.violation)
        self.wait_until(lambda: self.driver.alive_count() == 0)
        self.assertLessEqual(sandbox.process._lines.qsize(), LINE_QUEUE_SIZE)
        time.sleep(0.5)  # the flood would have produced hundreds of MB by now
        growth_mb = (resource.getrusage(resource.RUSAGE_SELF).ru_maxrss - before_kb) / 1024
        self.assertLess(growth_mb, 64, f"executor memory grew by {growth_mb:.0f} MB")
        # The dead sandbox is dropped: the next request is cold again.
        self.assert_http_error(409, "SANDBOX_COLD", lambda: self.service.rank(rank_body()))
        self.assertEqual(len(self.service.pool), 0)
        self.assertTrue(any(event == "sandbox_protocol_violation" for event, _ in self.logs))

    def test_reply_prepositioned_before_the_call_is_rejected(self) -> None:
        self.cold_rank(PREPOSITIONED_REPLY)
        sandbox = self.only_sandbox()
        self.wait_until(lambda: sandbox.process.violation is not None)
        self.assertIn("no call was in flight", sandbox.process.violation)
        self.assert_http_error(409, "SANDBOX_COLD", lambda: self.service.rank(rank_body()))

    def test_forged_reply_during_the_call_fails_the_nonce_check(self) -> None:
        # Before nonce binding this forged line was accepted as the answer
        # ({"a": 99}); now it does not answer this request.
        error = self.assert_http_error(422, "PROJECT_ERROR", lambda: self.cold_rank(FORGED_REPLY_DURING_CALL))
        self.assertIn("nonce", error.message)
        self.assertEqual(len(self.service.pool), 0)
        self.wait_until(lambda: self.driver.alive_count() == 0)

    def test_oversized_line_during_a_call_is_a_violation(self) -> None:
        error = self.assert_http_error(422, "PROJECT_ERROR", lambda: self.cold_rank(OVERSIZED_DURING_CALL))
        self.assertIn("longer than", error.message)
        self.assertEqual(len(self.service.pool), 0)

    def test_idle_stderr_flood_is_killed(self) -> None:
        self.cold_rank(IDLE_STDERR_FLOOD)
        sandbox = self.only_sandbox()
        self.wait_until(lambda: sandbox.process.violation is not None)
        self.assertIn("stderr", sandbox.process.violation)
        self.wait_until(lambda: self.driver.alive_count() == 0)

    def test_well_behaved_project_keeps_serving(self) -> None:
        self.cold_rank()
        for _ in range(3):
            self.assertTrue(self.service.rank(rank_body())["warm"])
        self.assertIsNone(self.only_sandbox().process.violation)


class TenantFairnessTests(HardeningTestCase):
    def test_a_tenant_cannot_hold_every_execution_slot(self) -> None:
        self.start(max_executions_per_tenant=1, max_concurrent_executions=4, execution_queue_timeout_seconds=0.1)
        self.cold_rank(tenantId="tenant-1")
        self.cold_rank(tenantId="tenant-2", experimentId="exp-2", datasetVersion="exp-2:1")
        free_before = self.service._execution_slots._value
        with self.service._tenant_slot("tenant-1"):
            error = self.assert_http_error(503, "EXECUTOR_BUSY", lambda: self.service.rank(rank_body(tenantId="tenant-1")))
            self.assertEqual(error.headers.get("Retry-After"), "1")
            self.assertIn("researcher", error.message)
            # The refused tenant never took a global slot; others are served.
            self.assertEqual(self.service._execution_slots._value, free_before)
            other = self.service.rank(rank_body(tenantId="tenant-2", experimentId="exp-2", datasetVersion="exp-2:1"))
            self.assertTrue(other["warm"])
        self.assertTrue(self.service.rank(rank_body(tenantId="tenant-1"))["warm"])

    def test_concurrent_calls_of_one_tenant_are_capped(self) -> None:
        self.start(max_executions_per_tenant=1, execution_queue_timeout_seconds=0.1)
        self.cold_rank(SLOW, tenantId="tenant-1")
        self.cold_rank(SLOW, tenantId="tenant-1", experimentId="exp-2", datasetVersion="exp-2:1")
        outcomes: list[object] = []
        thread = threading.Thread(target=lambda: outcomes.append(self.service.rank(rank_body(tenantId="tenant-1"))))
        thread.start()
        time.sleep(0.3)
        self.assert_http_error(503, "EXECUTOR_BUSY", lambda: self.service.rank(
            rank_body(tenantId="tenant-1", experimentId="exp-2", datasetVersion="exp-2:1")))
        thread.join()
        self.assertEqual(len(outcomes), 1)

    def test_warm_sandboxes_per_tenant_evict_the_tenants_own_lru_first(self) -> None:
        self.start(max_warm_sandboxes=4, max_warm_sandboxes_per_tenant=2)

        def create(tenant: str, experiment: str) -> None:
            self.cold_rank(tenantId=tenant, experimentId=experiment, datasetVersion=f"{experiment}:1")

        def owners() -> list[tuple[str, str]]:
            return [(s["tenantId"], s["experimentId"]) for s in self.service.pool.snapshot()]

        create("tenant-1", "exp-1")
        create("tenant-1", "exp-2")
        create("tenant-2", "exp-3")
        # tenant-1 is at its cap: its own least recently used sandbox goes,
        # never tenant-2's (which is older).
        create("tenant-1", "exp-4")
        self.assertEqual(owners(), [("tenant-1", "exp-2"), ("tenant-2", "exp-3"), ("tenant-1", "exp-4")])
        create("tenant-2", "exp-5")
        create("tenant-2", "exp-6")
        self.assertEqual(owners(), [("tenant-1", "exp-2"), ("tenant-1", "exp-4"), ("tenant-2", "exp-5"),
                                    ("tenant-2", "exp-6")])
        # A tenant below its cap may take the global LRU slot of a full pool.
        create("tenant-3", "exp-7")
        self.assertEqual(len(self.service.pool), 4)
        self.assertNotIn(("tenant-1", "exp-2"), owners())
        self.assertEqual(self.service.pool.tenant_count("tenant-1"), 1)
        self.assertEqual(self.driver.alive_count(), 4)

    def test_sandboxes_are_keyed_by_tenant(self) -> None:
        self.start()
        self.cold_rank(tenantId="tenant-1")
        self.assert_http_error(409, "SANDBOX_COLD", lambda: self.service.rank(rank_body(tenantId="tenant-2")))
        self.assertTrue(self.service.rank(rank_body(tenantId="tenant-1"))["warm"])

    def test_invalid_tenant_is_a_400(self) -> None:
        self.start()
        for tenant in (None, "", "a b", "../etc"):
            self.assert_http_error(400, "VALIDATION", lambda: self.service.rank(rank_body(tenantId=tenant)))


class BuildQueueTests(unittest.TestCase):
    def test_pending_builds_are_capped_globally_and_per_tenant(self) -> None:
        driver = LocalBuildDriver("hang")
        config = test_config(max_pending_builds=2, max_builds_per_tenant=1, build_timeout_seconds=30.0)
        manager = BuildManager(config, driver, config.base_image_tag, {}, log=QUIET)
        threads_before = threading.active_count()
        tags: list[str] = []
        try:
            status, first = manager.request(["a==1"], "tenant-1")
            tags.append(first["imageTag"])
            self.assertEqual(status, 202)
            with self.assertRaises(BuildQueueFull) as caught:
                manager.request(["b==1"], "tenant-1")
            self.assertIn("researcher", str(caught.exception))
            status, second = manager.request(["b==1"], "tenant-2")
            tags.append(second["imageTag"])
            self.assertEqual(status, 202)
            with self.assertRaises(BuildQueueFull) as caught:
                manager.request(["c==1"], "tenant-3")
            self.assertIn("already queued or running", str(caught.exception))
            # Joining a build that is already running is never refused.
            status, joined = manager.request(["a==1"], "tenant-3")
            self.assertEqual((status, joined["buildId"]), (202, first["buildId"]))
            self.assertEqual(manager.pending_count(), 2)
            self.assertEqual(manager.pending_count("tenant-1"), 1)
            # One worker thread per pending record (plus their watchdog/stderr helpers), not per request.
            self.assertLessEqual(threading.active_count() - threads_before, 2 * 3)
        finally:
            for tag in tags:
                manager.delete_image(tag)

    def test_service_answers_503_with_retry_after(self) -> None:
        cli = FakeDockerCli()
        config = test_config(max_pending_builds=1, build_timeout_seconds=30.0)
        driver = LocalSandboxDriver()
        service = ExecutorService(config, cli, sandbox_driver=driver, build_driver=LocalBuildDriver("hang"), log=QUIET)
        service.startup(ensure_base=False, start_reaper=False)
        service.base_ready = True
        try:
            status, body = service.create_environment({"tenantId": "tenant-1", "baseId": "scientific-cpu-1",
                                                       "requirements": "a==1"})
            self.assertEqual(status, 202)
            with self.assertRaises(HttpError) as caught:
                service.create_environment({"tenantId": "tenant-2", "baseId": "scientific-cpu-1", "requirements": "b==1"})
            self.assertEqual((caught.exception.status, caught.exception.code), (503, "EXECUTOR_BUSY"))
            self.assertEqual(caught.exception.headers.get("Retry-After"), "30")
            self.assertEqual(service.readiness()[1]["pendingBuilds"], 1)
        finally:
            service.delete_image(body["imageTag"])
            service.shutdown()
            driver.close()


class RuntimeCanaryTests(HardeningTestCase):
    def test_isolation_assessment(self) -> None:
        self.assertTrue(assess_isolation("gvisor", GVISOR_REPORT, HOST)[0])
        # seccomp enforced inside gVisor: syslog refused, /proc/version still tells.
        no_syslog = {**GVISOR_REPORT, "syslog": "", "syslogErrno": 1}
        self.assertTrue(assess_isolation("gvisor", no_syslog, HOST)[0])
        older = {**no_syslog, "procVersion": "Linux version 4.4.0 #1 SMP Sun Jan 10 15:06:54 PST 2016"}
        self.assertTrue(assess_isolation("gvisor", older, HOST)[0])
        # runc renamed "runsc": the host kernel shows through.
        verdict, detail = assess_isolation("gvisor", RUNC_REPORT, HOST)
        self.assertFalse(verdict)
        self.assertIn("host", detail)
        # A host whose kernel log merely mentions gVisor somewhere is not gVisor.
        chatty = {"syslog": "<6>[ 12.3] docker0: port 2 entered\n<6>[ 13.0] Starting gVisor...\n",
                  "procVersion": "Linux version 6.8.0 other", "bootId": "x"}
        self.assertFalse(assess_isolation("gvisor", chatty, HOST)[0])
        # Kata-style VM: any kernel but the host's.
        self.assertTrue(assess_isolation("vm", {"procVersion": "Linux version 6.1 kata", "bootId": "guest"}, HOST)[0])
        self.assertFalse(assess_isolation("vm", {"procVersion": "x", "bootId": HOST["bootId"]}, HOST)[0])
        self.assertFalse(assess_isolation("vm", {"procVersion": "x", "bootId": ""}, HOST)[0])

    def test_gvisor_signature_verifies_the_runtime(self) -> None:
        service = self.make_service(sandbox_runtime="runsc", allow_insecure_runtime=False,
                                    runtime_probe=lambda: dict(GVISOR_REPORT))
        service.startup(ensure_base=False, start_reaper=False)
        # Before the canary ran nothing is accepted and isolation is not claimed.
        service.base_ready = True
        status, body = service.readiness()
        self.assertEqual((status, body["ready"], body["insecureRuntime"], body["runtimeVerified"]), (503, False, True, False))
        self.assert_http_error(503, "RUNTIME_UNVERIFIED", lambda: self.service.rank(rank_body()))
        self.assertIsNone(service.verify_runtime())
        status, body = service.readiness()
        self.assertEqual((status, body["ready"], body["insecureRuntime"], body["runtimeVerified"]), (200, True, False, True))
        self.assertEqual(body["runtimeIsolation"], "gvisor")
        self.assertIn("Starting gVisor", body["runtimeDetail"])
        self.assertTrue(self.cold_rank()["ranking"])

    def test_startup_refuses_a_runtime_without_the_signature(self) -> None:
        service = self.make_service(sandbox_runtime="runsc", allow_insecure_runtime=False,
                                    runtime_probe=lambda: dict(RUNC_REPORT))
        service.base_ready = True  # base present at startup: the canary runs synchronously
        with self.assertRaises(SystemExit) as caught:
            service.startup(ensure_base=False, start_reaper=False)
        message = str(caught.exception)
        self.assertIn("did not prove gvisor isolation", message)
        self.assertIn("host", message)
        self.assertIn("Starting gVisor", message)

    def test_canary_that_cannot_run_is_a_refusal(self) -> None:
        def broken() -> dict:
            raise ValueError("the runtime canary printed no report")

        service = self.make_service(sandbox_runtime="runsc", allow_insecure_runtime=False, runtime_probe=broken)
        service.base_ready = True
        with self.assertRaises(SystemExit) as caught:
            service.startup(ensure_base=False, start_reaper=False)
        self.assertIn("could not run", str(caught.exception))

    def test_explicitly_allowed_insecure_runtime_is_reported_as_insecure(self) -> None:
        service = self.make_service(sandbox_runtime="crun", allow_insecure_runtime=True,
                                    runtime_probe=lambda: dict(RUNC_REPORT))
        service.cli = FakeDockerCli(runtimes={"crun": {}})
        service.base_ready = True
        service.startup(ensure_base=False, start_reaper=False)
        status, body = service.readiness()
        self.assertEqual((status, body["insecureRuntime"], body["runtimeVerified"], body["runtimeIsolation"]),
                         (200, True, False, "none"))
        self.assertTrue(any(event == "insecure_runtime" for event, _ in self.logs))

    def test_failed_canary_after_the_background_base_build_is_fatal(self) -> None:
        fatal: list[str] = []
        service = self.make_service(sandbox_runtime="runsc", allow_insecure_runtime=False,
                                    runtime_probe=lambda: dict(RUNC_REPORT))
        service.on_fatal = fatal.append
        service.startup(ensure_base=True, start_reaper=False)  # base missing: built in the background
        self.wait_until(lambda: bool(fatal))
        self.assertIn("did not prove gvisor isolation", fatal[0])
        status, body = service.readiness()
        self.assertEqual((status, body["ready"]), (503, False))
        self.assertIn("did not prove", body["runtimeDetail"])

    def test_recheck_revokes_a_runtime_that_stops_proving_isolation(self) -> None:
        reports = [dict(GVISOR_REPORT)]
        now = [1000.0]
        service = self.make_service(sandbox_runtime="runsc", allow_insecure_runtime=False,
                                    runtime_probe=lambda: reports[-1], runtime_recheck_seconds=600.0)
        service.clock = lambda: now[0]
        service.startup(ensure_base=False, start_reaper=False)
        service.base_ready = True
        self.assertIsNone(service.verify_runtime())
        now[0] += 60
        service._recheck_runtime()
        self.assertTrue(service.runtime_verified)  # not due yet
        reports.append(dict(RUNC_REPORT))
        now[0] += 600
        service._recheck_runtime()
        self.assertFalse(service.runtime_verified)
        self.assertEqual(service.readiness()[0], 503)
        self.assert_http_error(503, "RUNTIME_UNVERIFIED", lambda: self.service.rank(rank_body()))
        reports.append(dict(GVISOR_REPORT))
        now[0] += 61
        service._recheck_runtime()
        self.assertTrue(service.runtime_verified)


if __name__ == "__main__":
    unittest.main()
