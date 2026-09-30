"""Regression tests for REVIEW-2 (executor capacity and lifecycle races):

- C-2: request bodies are admitted against a byte budget BEFORE they are read
  or parsed (503 EXECUTOR_BUSY + Retry-After beyond it, the unread body is
  drained so the connection stays usable), and a request's reservation
  shrinks as soon as its files/dataset were handed to the sandbox;
- P-1: a warm sandbox is checked out atomically by ``acquire``: another
  tenant's eviction never takes it between ``acquire`` and the call, and a
  warm sandbox that died before the call is retried on a fresh one — never a
  ``PROJECT_ERROR`` for the researcher; stale sandboxes are closed outside
  the pool lock (and never while in use);
- P-2: a lost runtime verification bumps a generation: sandboxes created or
  acquired under the old one are rejected, and the verdict is re-checked in
  the held slot right before every call;
- P-5: stderr written during a call has a byte budget;
- nit: a refusal before the body is consumed (401/404/405) closes the
  connection instead of parsing the body as the next request.

The real agent runs locally (LocalSandboxDriver), as in test_hardening.py.
"""

from __future__ import annotations

import http.client
import json
import resource
import socket
import textwrap
import threading
import time
import unittest
from typing import Any

from testing_support import (
    TOKEN, FakeDockerCli, LocalBuildDriver, LocalSandboxDriver, PROJECT, candidate, dataset, rank_body, test_config,
)
from yeh_executor import httpserver
from yeh_executor.httpserver import make_server
from yeh_executor.service import ExecutorService, HttpError

HOST = {"procVersion": "Linux version 6.8.0-45-generic (buildd@lcy02) #45-Ubuntu SMP", "bootId": "host-boot-id"}
GVISOR_REPORT = {
    "syslog": "<6>[   0.000000] Starting gVisor...\n", "syslogErrno": 0,
    "procVersion": "Linux version 4.19.0-gvisor #1 SMP Sun Jan 10 15:06:54 PST 2016", "bootId": "sandbox-boot-id",
}
RUNC_REPORT = {"syslog": "", "syslogErrno": 1, "procVersion": HOST["procVersion"], "bootId": HOST["bootId"]}


def project(body: str) -> dict[str, str]:
    return {"recommender.py": textwrap.dedent(body)}


SLOW_FIT = project("""
    import time

    class Recommender:
        def fit(self, dataset):
            time.sleep(1.5)

        def rank(self, request):
            return {c["videoId"]: 1.0 for c in request["candidates"]}
""")

# Counts its rank calls in a file next to the project (the work directory of
# the local driver), so a test can tell whether researcher code ran.
COUNTING = project("""
    import os

    class Recommender:
        def rank(self, request):
            with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "calls"), "a") as handle:
                handle.write("x")
            return {c["videoId"]: 1.0 for c in request["candidates"]}
""")

STDERR_FLOOD_DURING_FIT = project("""
    import os, time

    class Recommender:
        def fit(self, dataset):
            chunk = b"e" * 65536
            end = time.monotonic() + 20
            while time.monotonic() < end:
                os.write(2, chunk)

        def rank(self, request):
            return {c["videoId"]: 1.0 for c in request["candidates"]}
""")

# fit() leaves a non-daemon thread behind, so the agent does not exit on
# stdin EOF: a graceful close waits its full grace period (REVIEW-2 draft C4).
LINGERING = project("""
    import threading, time

    class Recommender:
        def fit(self, dataset):
            threading.Thread(target=time.sleep, args=(30,)).start()

        def rank(self, request):
            return {c["videoId"]: 1.0 for c in request["candidates"]}
""")


def big_dataset(megabytes: float) -> dict[str, Any]:
    rows = int(megabytes * 1024 * 1024 / 1100) + 1
    videos = [candidate("a"), candidate("b")]
    interactions = [{"userId": f"u{index}", "videoId": "a", "eventType": "rating", "rating": "4", "liked": "true",
                     "watchTimeMs": "0", "createdAt": "2026-09-01T00:00:00Z", "metadata": "m" * 1000}
                    for index in range(rows)]
    return {"videos": videos, "interactions": interactions}


class ServiceTestCase(unittest.TestCase):
    def make_service(self, *, runtime_probe=None, **overrides) -> ExecutorService:
        self.driver = LocalSandboxDriver()
        self.config = test_config(**overrides)
        self.logs: list[tuple[str, dict]] = []
        self.service = ExecutorService(self.config, FakeDockerCli(), sandbox_driver=self.driver,
                                       build_driver=LocalBuildDriver(), log=lambda event, **fields: self.logs.append((event, fields)),
                                       runtime_probe=runtime_probe, host_identity=lambda: dict(HOST))
        return self.service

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
            time.sleep(0.02)
        self.fail("condition not reached in time")


class HttpCase(ServiceTestCase):
    def serve(self, **overrides) -> int:
        service = self.start(**overrides)
        self.server = make_server(service, self.config, host="127.0.0.1", port=0)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        return self.server.server_address[1]

    @staticmethod
    def post(connection: http.client.HTTPConnection, path: str, body: Any) -> tuple[int, Any, dict[str, str]]:
        connection.request("POST", path, body=json.dumps(body).encode(),
                           headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
        response = connection.getresponse()
        payload = response.read()
        return response.status, (json.loads(payload) if payload else None), {k.lower(): v for k, v in response.getheaders()}


# --- C-2 ------------------------------------------------------------------------------


class BodyBudgetTests(HttpCase):
    MiB = 1024 * 1024

    def test_a_body_beyond_the_budget_is_refused_before_it_is_read_or_parsed(self) -> None:
        port = self.serve(max_body_bytes=4 * self.MiB, body_budget_bytes=4 * self.MiB)
        parsed: list[int] = []
        real_loads = httpserver.json.loads

        class CountingJson:
            @staticmethod
            def loads(raw, *args, **kwargs):
                parsed.append(len(raw))
                return real_loads(raw, *args, **kwargs)

            dumps = staticmethod(json.dumps)

        httpserver.json = CountingJson  # type: ignore[assignment]
        self.addCleanup(setattr, httpserver, "json", json)
        held = self.service.body_budget.acquire(3 * self.MiB + self.MiB // 2, timeout=0)
        self.assertIsNotNone(held)
        body = rank_body(files=PROJECT, dataset=big_dataset(1.0))
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        started = time.monotonic()
        status, answer, headers = self.post(connection, "/rank", body)
        self.assertEqual((status, answer["error"]["code"]), (503, "EXECUTOR_BUSY"), answer)
        self.assertEqual(headers.get("retry-after"), "1")
        self.assertLess(time.monotonic() - started, 5.0)
        self.assertEqual(parsed, [], "a refused body must never be parsed")
        # The unread body was drained: the keep-alive connection still works.
        connection.request("GET", "/readyz", headers={"Authorization": f"Bearer {TOKEN}"})
        response = connection.getresponse()
        response.read()
        self.assertEqual(response.status, 200)
        held.release()
        status, answer, _ = self.post(connection, "/rank", body)
        self.assertEqual(status, 200, answer)
        self.assertEqual(len(parsed), 1)
        connection.close()
        self.wait_until(lambda: self.service.body_budget.in_use == 0)

    def test_every_request_releases_its_reservation(self) -> None:
        port = self.serve(max_body_bytes=4 * self.MiB, body_budget_bytes=4 * self.MiB)
        bad_project = {"recommender.py": "class Recommender:\n    def rank(self, r):\n        raise KeyError('k')\n"}
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        cases = [
            (rank_body(), 409),                                                         # SANDBOX_COLD
            (rank_body(files=PROJECT, dataset=dataset()), 200),                          # cold
            (rank_body(), 200),                                                          # warm
            (rank_body(experimentId="exp-9", files=bad_project, dataset=dataset()), 422),
            (rank_body(tenantId="a b"), 400),                                            # validation
            (rank_body(imageTag="yeh-env:" + "0" * 32), 404),                            # unknown image
        ]
        for body, expected in cases:
            status, answer, _ = self.post(connection, "/rank", body)
            self.assertEqual(status, expected, answer)
            self.assertEqual(self.service.body_budget.in_use, 0, (expected, answer))
        connection.request("POST", "/rank", body=b"{not json", headers={"Authorization": f"Bearer {TOKEN}"})
        response = connection.getresponse()
        response.read()
        self.assertEqual(response.status, 400)
        self.assertEqual(self.service.body_budget.in_use, 0)
        connection.close()

    def test_the_reservation_shrinks_once_the_dataset_is_in_the_sandbox(self) -> None:
        port = self.serve(max_body_bytes=4 * self.MiB, body_budget_bytes=4 * self.MiB)
        body = rank_body(files=SLOW_FIT, dataset=big_dataset(1.5))
        size = len(json.dumps(body))
        samples: list[int] = []
        done = threading.Event()

        def sample() -> None:
            while not done.is_set():
                samples.append(self.service.body_budget.in_use)
                time.sleep(0.01)

        sampler = threading.Thread(target=sample)
        sampler.start()
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        status, answer, _ = self.post(connection, "/rank", body)
        done.set()
        sampler.join()
        connection.close()
        self.assertEqual(status, 200, answer)
        self.assertGreaterEqual(max(samples), size, "the whole body was reserved while it was read and parsed")
        # fit() sleeps 1.5 s after the dataset was written to the sandbox:
        # most samples of the request's lifetime hold only the rank line.
        small = [value for value in samples if 0 < value < 64 * 1024]
        self.assertGreater(len(small), 50, f"reservation never shrank: {sorted(set(samples))[:10]}")
        self.assertEqual(self.service.body_budget.in_use, 0)

    def test_concurrent_bodies_never_exceed_the_budget(self) -> None:
        port = self.serve(max_body_bytes=2 * self.MiB, body_budget_bytes=2 * self.MiB,
                          max_warm_sandboxes=6, max_warm_sandboxes_per_tenant=6, max_executions_per_tenant=6,
                          max_concurrent_executions=6, execution_queue_timeout_seconds=0.2)
        budget = self.service.body_budget
        peak = [0]
        original = budget.acquire

        def tracking_acquire(nbytes: int, timeout: float):
            reservation = original(nbytes, timeout)
            peak[0] = max(peak[0], budget.in_use)
            return reservation

        budget.acquire = tracking_acquire  # type: ignore[method-assign]
        outcomes: list[int] = []

        def one(index: int) -> None:
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
            body = rank_body(experimentId=f"exp-{index}", datasetVersion=f"exp-{index}:1", files=PROJECT,
                             dataset=big_dataset(0.8))
            outcomes.append(self.post(connection, "/rank", body)[0])
            connection.close()

        threads = [threading.Thread(target=one, args=(index,)) for index in range(6)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertLessEqual(peak[0], 2 * self.MiB)
        self.assertTrue(set(outcomes) <= {200, 503}, outcomes)
        self.assertIn(200, outcomes)
        self.assertEqual(budget.in_use, 0)

    def test_budget_below_the_largest_body_is_a_config_error(self) -> None:
        from yeh_executor.config import Config, ConfigError

        with self.assertRaises(ConfigError):
            Config.from_env({"EXECUTOR_TOKEN": TOKEN, "EXECUTOR_BODY_BUDGET_MB": "8"})
        config = Config.from_env({"EXECUTOR_TOKEN": TOKEN})
        self.assertGreaterEqual(config.body_budget_bytes, config.max_body_bytes)


# --- P-1 ------------------------------------------------------------------------------


class WarmCheckoutTests(ServiceTestCase):
    def test_foreign_eviction_cannot_take_a_checked_out_sandbox(self) -> None:
        """REVIEW-2 EvictionRace: tenant B (below its cap, pool full) creates
        a sandbox while tenant A holds its warm one between acquire() and the
        call. B may not evict it: A is served, B gets a retryable 503."""
        service = self.start(max_warm_sandboxes=1, max_warm_sandboxes_per_tenant=1, max_executions_per_tenant=2)
        self.cold_rank(tenantId="tenant-A")
        original = service.pool.acquire
        in_window, resume = threading.Event(), threading.Event()

        def paused_acquire(key, *args, **kwargs):
            sandbox = original(key, *args, **kwargs)
            if key[0] == "tenant-A":
                in_window.set()
                resume.wait(30)
            return sandbox

        service.pool.acquire = paused_acquire  # type: ignore[method-assign]
        outcome: dict[str, Any] = {}

        def a_rank() -> None:
            try:
                outcome["a"] = service.rank(rank_body(tenantId="tenant-A"))
            except HttpError as error:
                outcome["a"] = error

        thread = threading.Thread(target=a_rank)
        thread.start()
        self.assertTrue(in_window.wait(10))
        error = self.assert_http_error(503, "EXECUTOR_BUSY", lambda: service.rank(rank_body(
            tenantId="tenant-B", experimentId="exp-B", datasetVersion="exp-B:1", files=PROJECT, dataset=dataset())))
        self.assertIn("busy", error.message)
        resume.set()
        thread.join(30)
        self.assertIsInstance(outcome["a"], dict, outcome["a"])
        self.assertTrue(outcome["a"]["warm"])
        # Once A checked its sandbox back in, B can take the slot.
        service.pool.acquire = original  # type: ignore[method-assign]
        self.assertFalse(service.rank(rank_body(tenantId="tenant-B", experimentId="exp-B", datasetVersion="exp-B:1",
                                                files=PROJECT, dataset=dataset()))["warm"])

    def test_a_warm_sandbox_that_died_before_the_call_is_retried_not_blamed(self) -> None:
        service = self.start()
        self.cold_rank()
        (sandbox,) = list(service.pool._items.values())
        # An infrastructure death while idle (daemon restart, OOM kill from
        # outside, ...): the researcher's code is not involved.
        sandbox.process.process.kill()
        sandbox.process.process.wait(5)
        # With files and dataset at hand the request is served by a fresh sandbox ...
        result = service.rank(rank_body(files=PROJECT, dataset=dataset()))
        self.assertFalse(result["warm"])
        self.assertEqual([r["videoId"] for r in result["ranking"]], ["c", "b", "a"])
        # ... without them the API is asked to resend them (409), never 422.
        (fresh,) = list(service.pool._items.values())
        self.assertIsNot(fresh, sandbox)
        original_acquire = service.pool.acquire

        def acquire_then_die(key, *args, **kwargs):
            found = original_acquire(key, *args, **kwargs)
            if found is not None:
                found.process.process.kill()
                found.process.process.wait(5)
            return found

        service.pool.acquire = acquire_then_die  # type: ignore[method-assign]
        self.assert_http_error(409, "SANDBOX_COLD", lambda: service.rank(rank_body()))
        self.assertEqual(len(service.pool), 0)
        self.assertFalse(any(event == "sandbox_start_failed" for event, _ in self.logs))

    def test_stale_sandboxes_are_closed_outside_the_pool_lock_and_never_in_use(self) -> None:
        """REVIEW-2 draft C4: replacing a sandbox of the same experiment (a
        new dataset version) used to close the old one — which waits up to
        its 2 s grace — while holding the pool lock, stalling every tenant."""
        service = self.start(max_warm_sandboxes=6, max_warm_sandboxes_per_tenant=6, max_executions_per_tenant=4)
        self.cold_rank(LINGERING, tenantId="other", experimentId="exp-o", datasetVersion="exp-o:1")
        self.cold_rank(LINGERING, datasetVersion="exp-1:1")
        other_key = next(key for key in service.pool._items if key[0] == "other")
        creating = threading.Thread(target=lambda: self.cold_rank(LINGERING, datasetVersion="exp-1:2"))
        creating.start()
        worst = 0.0
        while creating.is_alive():
            started = time.monotonic()
            sandbox = service.pool.acquire(other_key)
            worst = max(worst, time.monotonic() - started)
            if sandbox is not None:
                service.pool.release(sandbox)
            time.sleep(0.01)
        creating.join()
        self.assertLess(worst, 0.5, f"another tenant waited {worst:.2f} s for the pool lock")
        self.assertEqual(sorted(key[4] for key in service.pool._items if key[1] == "exp-1"), ["exp-1:2"])

    def test_a_stale_sandbox_in_use_is_retired_after_its_call(self) -> None:
        service = self.start(max_warm_sandboxes=6, max_warm_sandboxes_per_tenant=6, max_executions_per_tenant=4)
        self.cold_rank(datasetVersion="exp-1:1")
        old_key = next(iter(service.pool._items))
        old = service.pool.acquire(old_key)
        self.assertIsNotNone(old)
        self.cold_rank(datasetVersion="exp-1:2")  # replaces exp-1:1 while it is checked out
        self.assertNotIn(old_key, service.pool._items)
        self.assertTrue(old.process.alive, "a checked-out sandbox is never closed under its user")
        service.pool.release(old)
        self.wait_until(lambda: not old.process.alive)


# --- P-2 ------------------------------------------------------------------------------


class MakeRoomTests(ServiceTestCase):
    """REVIEW-2A nits: retired sandboxes still in use count against the caps,
    and no idle sandbox is evicted for a request that is refused anyway."""

    @staticmethod
    def fake(tenant: str, experiment: str, *, checkouts: int = 0, retired: bool = False):
        from types import SimpleNamespace

        return SimpleNamespace(tenant_id=tenant, experiment_id=experiment, checkouts=checkouts, retired=retired,
                               lock=threading.Lock(), process=f"process-{tenant}-{experiment}")

    def pool_with(self, items: list, *, max_warm: int, per_tenant: int, checked_out: list = ()):
        from collections import OrderedDict

        service = self.start(max_warm_sandboxes=max_warm, max_warm_sandboxes_per_tenant=per_tenant,
                             max_executions_per_tenant=max_warm)
        pool = service.pool
        pool._items = OrderedDict(((s.tenant_id, s.experiment_id, "v"), s) for s in items)
        pool._checked_out = {id(s): s for s in [*items, *checked_out] if s.checkouts}
        disposed: list[str] = []
        pool._dispose = lambda process, graceful=True: disposed.append(process)  # type: ignore[method-assign]
        return pool, disposed

    def test_no_idle_sandbox_is_evicted_for_a_refused_request(self) -> None:
        from yeh_executor.sandbox import PoolBusy

        idle = self.fake("A", "exp-1")
        busy = self.fake("A", "exp-2", checkouts=1)
        retired_busy = self.fake("B", "exp-B", checkouts=1, retired=True)
        pool, disposed = self.pool_with([idle, busy], max_warm=2, per_tenant=2, checked_out=[retired_busy])
        with self.assertRaises(PoolBusy):
            pool._make_room(("A", "exp-3", "v"))
        self.assertEqual(disposed, [])
        self.assertIn(("A", "exp-1", "v"), pool._items)

    def test_a_retired_sandbox_in_use_counts_against_the_pool_cap(self) -> None:
        from yeh_executor.sandbox import PoolBusy

        retired_busy = self.fake("B", "exp-B", checkouts=1, retired=True)
        pool, disposed = self.pool_with([], max_warm=1, per_tenant=1, checked_out=[retired_busy])
        with self.assertRaises(PoolBusy):
            pool._make_room(("A", "exp-1", "v"))
        # Once its last user checked it back in, there is room again.
        pool._checked_out.clear()
        pool._make_room(("A", "exp-1", "v"))
        self.assertEqual(disposed, [])

    def test_evicts_the_least_recently_used_idle_sandboxes_it_needs(self) -> None:
        first, second = self.fake("A", "exp-1"), self.fake("B", "exp-2")
        pool, disposed = self.pool_with([first, second], max_warm=2, per_tenant=2)
        pool._make_room(("C", "exp-3", "v"))
        self.assertEqual(disposed, ["process-A-exp-1"])
        self.assertEqual(list(pool._items), [("B", "exp-2", "v")])


class ByteBudgetFairnessTests(unittest.TestCase):
    def test_a_large_waiter_is_not_starved_by_later_small_ones(self) -> None:
        from yeh_executor.budget import ByteBudget

        budget = ByteBudget(10)
        held = budget.acquire(6, timeout=0)
        self.assertIsNotNone(held)
        large: dict[str, Any] = {}
        waiter = threading.Thread(target=lambda: large.setdefault("r", budget.acquire(8, timeout=5)))
        waiter.start()
        time.sleep(0.1)
        # A small body arriving later waits behind the large one, although it would fit now.
        self.assertIsNone(budget.acquire(2, timeout=0.2))
        held.release()
        waiter.join(5)
        self.assertIsNotNone(large["r"])
        self.assertEqual(budget.in_use, 8)
        self.assertIsNotNone(budget.acquire(2, timeout=0))
        large["r"].release()


class RuntimeRevocationTests(ServiceTestCase):
    def verified_service(self, reports: list[dict[str, Any]]) -> ExecutorService:
        service = self.make_service(sandbox_runtime="runsc", allow_insecure_runtime=False,
                                    runtime_probe=lambda: reports[-1], runtime_recheck_seconds=60.0)
        service.startup(ensure_base=False, start_reaper=False)
        service.base_ready = True
        self.assertIsNone(service.verify_runtime())
        return service

    def revoke(self, service: ExecutorService, reports: list[dict[str, Any]]) -> None:
        reports.append(dict(RUNC_REPORT))
        service.runtime_checked_at = service.clock() - 10_000
        service._recheck_runtime()
        self.assertFalse(service.runtime_verified)

    def test_request_during_revocation_leaves_no_warm_sandbox(self) -> None:
        """REVIEW-2 RecheckOrdering: a request served while close_all runs."""
        reports = [dict(GVISOR_REPORT)]
        service = self.verified_service(reports)
        original_close_all = service.pool.close_all
        served: dict[str, Any] = {}

        def close_all_with_concurrent_request(*args, **kwargs):
            original_close_all(*args, **kwargs)
            try:
                served["cold"] = service.rank(rank_body(files=PROJECT, dataset=dataset()))
            except HttpError as error:
                served["cold"] = error

        service.pool.close_all = close_all_with_concurrent_request  # type: ignore[method-assign]
        self.revoke(service, reports)
        service.pool.close_all = original_close_all  # type: ignore[method-assign]
        self.assertIsInstance(served["cold"], HttpError)
        self.assertEqual((served["cold"].status, served["cold"].code), (503, "RUNTIME_UNVERIFIED"))
        self.assertEqual(len(service.pool), 0)

    def test_a_sandbox_created_across_a_revocation_is_rejected(self) -> None:
        reports = [dict(GVISOR_REPORT)]
        service = self.verified_service(reports)
        original = service.pool._load_and_fit

        def fit_then_revoke(*args, **kwargs):
            result = original(*args, **kwargs)
            self.revoke(service, reports)  # the request passed every check before this
            return result

        service.pool._load_and_fit = fit_then_revoke  # type: ignore[method-assign]
        self.assert_http_error(503, "RUNTIME_UNVERIFIED", lambda: self.cold_rank())
        self.assertEqual(len(service.pool), 0)
        self.wait_until(lambda: self.driver.alive_count() == 0)

    def test_the_verdict_is_rechecked_in_the_slot_right_before_the_call(self) -> None:
        reports = [dict(GVISOR_REPORT)]
        service = self.verified_service(reports)
        self.cold_rank(COUNTING)
        (sandbox,) = list(service.pool._items.values())
        calls_before = self.rank_calls()
        original = service.pool.acquire

        def acquire_then_revoke(key, *args, **kwargs):
            found = original(key, *args, **kwargs)
            self.revoke(service, reports)
            return found

        service.pool.acquire = acquire_then_revoke  # type: ignore[method-assign]
        self.assert_http_error(503, "RUNTIME_UNVERIFIED", lambda: service.rank(rank_body()))
        self.assertEqual(self.rank_calls(), calls_before, "researcher code ran under a revoked runtime")
        self.assertEqual(len(service.pool), 0)
        self.wait_until(lambda: not sandbox.process.alive)

    def rank_calls(self) -> int:
        import glob
        import os

        total = 0
        for path in glob.glob(os.path.join(self.driver.root, "*", "project", "calls")):
            with open(path, encoding="ascii") as handle:
                total += len(handle.read())
        return total


# --- P-5 ------------------------------------------------------------------------------


class CallStderrBudgetTests(ServiceTestCase):
    def test_a_stderr_flood_during_a_call_kills_the_sandbox(self) -> None:
        self.start(call_stderr_budget_bytes=1024 * 1024, fit_timeout_seconds=30.0)
        cpu_before = resource.getrusage(resource.RUSAGE_SELF)
        started = time.monotonic()
        error = self.assert_http_error(422, "PROJECT_ERROR", lambda: self.cold_rank(STDERR_FLOOD_DURING_FIT))
        elapsed = time.monotonic() - started
        cpu_after = resource.getrusage(resource.RUSAGE_SELF)
        self.assertIn("stderr", error.message)
        self.assertIn("1048576", error.message)
        self.assertLess(elapsed, 10.0, "the flood must end the call, not the 20 s fit")
        cpu = (cpu_after.ru_utime + cpu_after.ru_stime) - (cpu_before.ru_utime + cpu_before.ru_stime)
        self.assertLess(cpu, 5.0, f"the executor burned {cpu:.1f} s of CPU draining stderr")
        self.assertEqual(len(self.service.pool), 0)
        self.wait_until(lambda: self.driver.alive_count() == 0)

    def test_moderate_stderr_during_a_call_is_fine(self) -> None:
        self.start(call_stderr_budget_bytes=1024 * 1024)
        chatty = project("""
            import sys

            class Recommender:
                def fit(self, dataset):
                    sys.stderr.write("warning: " + "w" * 1000 + "\\n")

                def rank(self, request):
                    sys.stderr.write("rank warning\\n")
                    return {c["videoId"]: 1.0 for c in request["candidates"]}
        """)
        self.cold_rank(chatty)
        for _ in range(3):
            self.assertTrue(self.service.rank(rank_body())["warm"])


# --- connection threads and the executor's own budget ---------------------------------


class ConnectionBoundTests(HttpCase):
    def test_connections_beyond_the_bound_get_503_without_a_thread(self) -> None:
        service = self.start(max_connection_threads=2)
        server = make_server(service, self.config, host="127.0.0.1", port=0, connection_wait_seconds=0.2)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        port = server.server_address[1]
        baseline = threading.active_count()
        idle = [socket.create_connection(("127.0.0.1", port), timeout=5) for _ in range(2)]
        self.wait_until(lambda: threading.active_count() >= baseline + 2)
        for _ in range(3):
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            connection.request("GET", "/healthz")
            response = connection.getresponse()
            body = json.loads(response.read())
            self.assertEqual((response.status, body["error"]["code"], response.getheader("Retry-After")),
                             (503, "EXECUTOR_BUSY", "1"))
            connection.close()
        self.assertEqual(threading.active_count(), baseline + 2)
        self.assertEqual(server.refused_connections, 3)
        for sock in idle:
            sock.close()
        self.wait_until(lambda: threading.active_count() <= baseline)
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        connection.request("GET", "/healthz")
        self.assertEqual(connection.getresponse().status, 200)
        connection.close()


class ResourceBudgetTests(unittest.TestCase):
    def compose(self) -> str:
        import os

        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docker-compose.executor.yml")
        with open(path, encoding="utf-8") as handle:
            return handle.read()

    def test_compose_defaults_fit_the_executor_container(self) -> None:
        import re

        from yeh_executor.budget import memory_budget_mb, pids_budget
        from yeh_executor.config import Config

        compose = self.compose()

        def default(variable: str) -> str:
            match = re.search(r": \$\{" + variable + r":-([^}]+)\}", compose)
            self.assertIsNotNone(match, variable)
            return match.group(1)

        env = {"EXECUTOR_TOKEN": TOKEN}
        for name, variable in (("MAX_WARM_SANDBOXES", "MAX_WARM_SANDBOXES"),
                               ("MAX_CONCURRENT_VALIDATIONS", "MAX_CONCURRENT_VALIDATIONS"),
                               ("MAX_CONCURRENT_BUILDS", "MAX_CONCURRENT_BUILDS"),
                               ("EXECUTOR_BODY_BUDGET_MB", "EXECUTOR_BODY_BUDGET_MB"),
                               ("MAX_CONNECTION_THREADS", "EXECUTOR_MAX_CONNECTION_THREADS")):
            env[name] = default(variable)
        config = Config.from_env(env)
        memory_limit = int(default("EXECUTOR_MEM_LIMIT").rstrip("m"))
        executor = compose[compose.index("  executor:"):compose.index("  egress-proxy:")]
        pids_limit = int(re.search(r"pids_limit: (\d+)", executor).group(1))
        self.assertLessEqual(memory_budget_mb(config), memory_limit)
        self.assertLessEqual(pids_budget(config), pids_limit)

    def test_startup_reports_the_budget(self) -> None:
        logs: list[tuple[str, dict]] = []
        driver = LocalSandboxDriver()
        self.addCleanup(driver.close)
        service = ExecutorService(test_config(), FakeDockerCli(), sandbox_driver=driver, build_driver=LocalBuildDriver(),
                                  log=lambda event, **fields: logs.append((event, fields)))
        service.startup(ensure_base=False, start_reaper=False)
        self.addCleanup(service.shutdown)
        events = {event: fields for event, fields in logs}
        report = events.get("resource_budget_ok") or events.get("resource_budget_exceeds_limits")
        self.assertIsNotNone(report)
        self.assertGreater(report["memoryBudgetMb"], 0)
        self.assertGreater(report["pidsBudget"], 0)

    def test_startup_refuses_when_the_cgroup_limits_are_too_small(self) -> None:
        import os
        import tempfile

        driver = LocalSandboxDriver()
        self.addCleanup(driver.close)
        logs: list[tuple[str, dict]] = []
        service = ExecutorService(test_config(), FakeDockerCli(), sandbox_driver=driver, build_driver=LocalBuildDriver(),
                                  log=lambda event, **fields: logs.append((event, fields)))
        self.addCleanup(service.shutdown)
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, "sys/fs/cgroup"))
            with open(os.path.join(root, "sys/fs/cgroup/memory.max"), "w", encoding="ascii") as handle:
                handle.write(str(256 * 1024 * 1024))
            service.cgroup_root = root
            with self.assertRaises(SystemExit):
                service.startup(ensure_base=False, start_reaper=False)
        self.assertIn("resource_budget_exceeds_limits", [event for event, _ in logs])

    def test_body_parse_factor_covers_the_measured_cold_peak(self) -> None:
        from yeh_executor.budget import BODY_PARSE_FACTOR

        # REVIEW-2A P-A2: 4.55x measured (tracemalloc) while a cold dataset is encoded.
        self.assertGreaterEqual(BODY_PARSE_FACTOR, 5)

    def test_budget_warns_when_the_cgroup_limits_are_too_small(self) -> None:
        import os
        import tempfile

        from yeh_executor.budget import budget_report

        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, "sys/fs/cgroup"))
            with open(os.path.join(root, "sys/fs/cgroup/memory.max"), "w", encoding="ascii") as handle:
                handle.write(str(256 * 1024 * 1024))
            with open(os.path.join(root, "sys/fs/cgroup/pids.max"), "w", encoding="ascii") as handle:
                handle.write("128\n")
            fits, fields = budget_report(test_config(), root)
            self.assertFalse(fits)
            self.assertEqual((fields["cgroupMemoryLimitMb"], fields["cgroupPidsLimit"]), (256, 128))


# --- nit: refusals before the body is consumed ------------------------------------------


class RefusalConnectionTests(HttpCase):
    def exchange(self, port: int, raw: bytes) -> bytes:
        with socket.create_connection(("127.0.0.1", port), timeout=10) as sock:
            sock.sendall(raw)
            received = b""
            while True:
                try:
                    chunk = sock.recv(65536)
                except socket.timeout:
                    break
                if not chunk:
                    break
                received += chunk
        return received

    def test_the_body_of_a_refused_request_is_never_parsed_as_a_request(self) -> None:
        port = self.serve()
        smuggled = b"GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n"
        for head in (
            f"POST /rank HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {'x' * 40}\r\n",   # 401
            "POST /nope HTTP/1.1\r\nHost: x\r\n",                                     # 404
            f"POST /healthz HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {TOKEN}\r\n",   # 405
        ):
            with self.subTest(head=head.split("\r\n")[0]):
                raw = (head + f"Content-Length: {len(smuggled)}\r\n\r\n").encode() + smuggled
                answer = self.exchange(port, raw)
                self.assertEqual(answer.count(b"HTTP/1.1 "), 1, answer)
                self.assertNotIn(b'{"ok":true}', answer)
                self.assertIn(b"Connection: close", answer)


    def test_a_refused_request_body_is_drained_so_the_answer_is_read(self) -> None:
        port = self.serve()
        body = b"x" * (256 * 1024)
        raw = (f"POST /rank HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {'x' * 40}\r\n"
               f"Content-Length: {len(body)}\r\n\r\n").encode() + body
        answer = self.exchange(port, raw)
        self.assertIn(b"HTTP/1.1 401", answer)
        self.assertIn(b"UNAUTHORIZED", answer)


# --- REVIEW-2A P-A3: keep-alive connections give their thread back --------------------


class KeepAliveTests(HttpCase):
    def test_an_idle_kept_alive_connection_is_closed_after_the_idle_timeout(self) -> None:
        port = self.serve()
        self.addCleanup(setattr, httpserver, "KEEPALIVE_IDLE_SECONDS", httpserver.KEEPALIVE_IDLE_SECONDS)
        httpserver.KEEPALIVE_IDLE_SECONDS = 0.3
        with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
            sock.sendall(b"GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n")
            answer = b""
            while b'{"ok":true}' not in answer:
                chunk = sock.recv(65536)
                self.assertTrue(chunk, answer)
                answer += chunk
            self.assertIn(b"HTTP/1.1 200", answer)
            self.assertIn(b"Keep-Alive: timeout=", answer)
            started = time.monotonic()
            self.assertEqual(sock.recv(65536), b"", "the server closes the idle connection")
            self.assertLess(time.monotonic() - started, 3.0)
        # A request sent before the idle timeout is still served on the same connection.
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        for _ in range(3):
            connection.request("GET", "/healthz")
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            response.read()
        connection.close()

    def test_answers_close_their_connection_when_threads_are_scarce(self) -> None:
        port = self.serve(max_connection_threads=httpserver.KEEPALIVE_MIN_FREE_THREADS)
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        connection.request("GET", "/healthz")
        response = connection.getresponse()
        response.read()
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader("Connection"), "close")
        connection.close()


if __name__ == "__main__":
    unittest.main()
