"""The shared sandbox memory budget (SANDBOX_MEMORY_BUDGET_MB).

Every sandbox container — warm/executing, validation, build — reserves its
--memory from one budget before it starts and gives it back once it is gone.
A sandbox that does not fit evicts idle warm sandboxes (dead ones, then the
tenant's own, then everyone's, least recently used first; never a
checked-out one), then waits within the existing queue timeouts and is
refused with 503 EXECUTOR_BUSY + Retry-After. Builds wait in their
background thread (bounded by BUILD_TIMEOUT_SECONDS, cancellable).

The real agent runs locally (LocalSandboxDriver), as in test_capacity.py.
"""

from __future__ import annotations

import os
import tempfile
import textwrap
import threading
import time
import unittest

from test_capacity import SLOW_FIT, ServiceTestCase
from testing_support import PROJECT, TOKEN, FakeDockerCli, LocalBuildDriver, LocalSandboxDriver, dataset, \
    project_with_rank, rank_body, test_config, validate_body
from yeh_executor.budget import ByteBudget, budget_report
from yeh_executor.config import Config, ConfigError
from yeh_executor.service import ExecutorService, HttpError

SANDBOX_MB = 512
BUILD_MB = 1024


def environment(requirements: str, tenant: str = "tenant-1") -> dict:
    return {"tenantId": tenant, "baseId": "scientific-cpu-1", "requirements": requirements}


class MemoryBudgetCase(ServiceTestCase):
    def start_small(self, **overrides) -> ExecutorService:
        """Room for two sandboxes (or one build) although the pool would
        allow four: the memory budget is what binds."""
        settings = dict(sandbox_memory_mb=SANDBOX_MB, build_memory_mb=BUILD_MB, sandbox_memory_budget_mb=1024,
                        max_warm_sandboxes=4, max_warm_sandboxes_per_tenant=4, max_executions_per_tenant=4,
                        max_concurrent_executions=6, max_concurrent_validations=2)
        settings.update(overrides)
        return self.start(**settings)

    def rank_exp(self, number: int, tenant: str = "tenant-1", files=PROJECT) -> dict:
        return self.service.rank(rank_body(tenantId=tenant, experimentId=f"exp-{number}",
                                           datasetVersion=f"exp-{number}:1", files=files, dataset=dataset()))

    def warm_experiments(self) -> list[str]:
        return sorted(key[1] for key in self.service.pool._items)

    def in_use(self) -> int:
        return self.service.pool.memory.in_use

    def wait_build(self, build_id: str, timeout: float = 30.0) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            status = self.service.build_status(build_id)
            if status["status"] != "building":
                return status
            time.sleep(0.05)
        self.fail("the build did not finish")

    def assert_all_given_back(self, warm: int = 0) -> None:
        self.wait_until(lambda: self.in_use() == warm * SANDBOX_MB and self.service.pool.live_processes() == warm)


class AdmissionTests(MemoryBudgetCase):
    def test_each_sandbox_reserves_its_memory_until_it_is_gone(self) -> None:
        service = self.start_small()
        self.rank_exp(1)
        self.rank_exp(2, tenant="tenant-2")
        self.assertEqual(self.in_use(), 2 * SANDBOX_MB)
        body = service.readiness()[1]
        self.assertEqual((body["sandboxMemoryInUseMb"], body["sandboxMemoryBudgetMb"]), (1024, 1024))
        # A warm hit reserves nothing more.
        self.assertTrue(service.rank(rank_body(experimentId="exp-1", datasetVersion="exp-1:1"))["warm"])
        self.assertEqual(self.in_use(), 2 * SANDBOX_MB)
        service.delete_sandboxes("exp-1")
        self.assert_all_given_back(warm=1)

    def test_a_new_sandbox_evicts_the_least_recently_used_idle_one(self) -> None:
        service = self.start_small()
        self.rank_exp(1, tenant="A")
        self.rank_exp(2, tenant="B")
        self.assertTrue(service.rank(rank_body(tenantId="A", experimentId="exp-1", datasetVersion="exp-1:1"))["warm"])
        # The pool has room for 4; memory for 2: exp-2 (least recently used) goes.
        self.assertFalse(self.rank_exp(3, tenant="C")["warm"])
        self.assertEqual(self.warm_experiments(), ["exp-1", "exp-3"])
        self.assertEqual(self.in_use(), 2 * SANDBOX_MB)
        evictions = [fields for event, fields in self.logs if event == "sandboxes_evicted_for_memory"]
        self.assertEqual([(e["count"], e["freedMb"]) for e in evictions], [(1, SANDBOX_MB)])

    def test_the_tenants_own_idle_sandbox_goes_before_another_tenants(self) -> None:
        self.start_small()
        self.rank_exp(1, tenant="B")  # least recently used, but another researcher's
        self.rank_exp(2, tenant="A")
        self.rank_exp(3, tenant="A")
        self.assertEqual(self.warm_experiments(), ["exp-1", "exp-3"])

    def test_a_dead_idle_sandbox_goes_first(self) -> None:
        service = self.start_small()
        self.rank_exp(1, tenant="A")
        self.rank_exp(2, tenant="B")
        dead = next(s for s in service.pool._items.values() if s.experiment_id == "exp-2")
        dead.process.process.kill()
        dead.process.process.wait(5)
        self.rank_exp(3, tenant="A")
        self.assertEqual(self.warm_experiments(), ["exp-1", "exp-3"])

    def test_checked_out_sandboxes_are_never_evicted_the_request_waits_then_503(self) -> None:
        service = self.start_small()
        self.rank_exp(1, tenant="A")
        self.rank_exp(2, tenant="B")
        held = [service.pool.acquire(key) for key in list(service.pool._items)]
        started = time.monotonic()
        error = self.assert_http_error(503, "EXECUTOR_BUSY", lambda: self.rank_exp(3, tenant="C"))
        self.assertGreaterEqual(time.monotonic() - started, self.config.execution_queue_timeout_seconds * 0.9)
        self.assertIn("Retry-After", error.headers)
        self.assertIn("memory", error.message)
        # A validation is refused the same way (its slot is released).
        error = self.assert_http_error(503, "EXECUTOR_BUSY",
                                       lambda: service.validate_project(validate_body(tenantId="C")))
        self.assertIn("Retry-After", error.headers)
        self.assertEqual(self.warm_experiments(), ["exp-1", "exp-2"])
        self.assertTrue(all(sandbox.process.alive for sandbox in held))
        self.assertEqual(self.in_use(), 2 * SANDBOX_MB)
        self.assertFalse(any(event == "sandboxes_evicted_for_memory" for event, _ in self.logs))
        for sandbox in held:
            service.pool.release(sandbox)
        # Idle again: the next request evicts one and is served.
        self.assertFalse(self.rank_exp(3, tenant="C")["warm"])
        self.assertEqual(self.in_use(), 2 * SANDBOX_MB)
        self.assertTrue(service.validate_project(validate_body(tenantId="C"))["valid"])
        self.assertEqual(self.in_use(), len(service.pool) * SANDBOX_MB)

    def test_a_request_waits_for_a_sandbox_to_become_idle(self) -> None:
        service = self.start_small(execution_queue_timeout_seconds=5.0)
        self.rank_exp(1, tenant="A")
        self.rank_exp(2, tenant="B")
        first, second = (service.pool.acquire(key) for key in list(service.pool._items))
        timer = threading.Timer(0.5, service.pool.release, args=(first,))
        timer.start()
        self.addCleanup(timer.cancel)
        started = time.monotonic()
        self.assertFalse(self.rank_exp(3, tenant="C")["warm"])
        self.assertGreaterEqual(time.monotonic() - started, 0.4)
        self.assertEqual(self.warm_experiments(), ["exp-2", "exp-3"])
        service.pool.release(second)

    def test_the_oldest_waiter_is_served_first(self) -> None:
        budget = ByteBudget(1024)
        held = budget.acquire(1024, 0)
        order: list[str] = []

        def take(name: str, amount: int) -> None:
            reservation = budget.acquire(amount, 5)
            order.append(name)
            reservation.release()

        big = threading.Thread(target=take, args=("build", 1024))
        big.start()
        time.sleep(0.1)
        small = threading.Thread(target=take, args=("sandbox", 512))
        small.start()
        time.sleep(0.1)
        held.release()
        big.join(5)
        small.join(5)
        self.assertEqual(order, ["build", "sandbox"])


class ReleaseOnErrorsTests(MemoryBudgetCase):
    def test_every_failed_start_gives_its_memory_back(self) -> None:
        service = self.start_small(fit_timeout_seconds=1.0, rank_timeout_seconds=1.0)
        failures = [
            (422, "PROJECT_ERROR", {"recommender.py": "def (:\n"}),                      # load
            (422, "PROJECT_ERROR", {"recommender.py": "class Recommender:\n    def fit(self, d):\n"
                                    "        raise RuntimeError('fit')\n    def rank(self, r):\n        return {}\n"}),
            (504, "TIMEOUT", SLOW_FIT),                                                   # fit timeout
            (504, "TIMEOUT", project_with_rank("time.sleep(30)\nreturn {}")),            # rank timeout
            (422, "PROJECT_ERROR", project_with_rank("os._exit(137)")),                  # died
            (422, "PROJECT_ERROR", project_with_rank(textwrap.dedent("""
                for fd in range(3, 16):
                    try:
                        os.write(fd, b'{"ok": true, "forged": 1}\\n')
                    except OSError:
                        pass
                return {'a': 1}
            """))),                                                                       # protocol violation
        ]
        for number, (status, code, files) in enumerate(failures, start=1):
            self.assert_http_error(status, code, lambda: self.rank_exp(number, files=files))
            self.assert_all_given_back(warm=0)
        self.driver.fail_start = True
        self.assert_http_error(500, "SANDBOX_START_FAILED", lambda: self.rank_exp(99))
        self.assert_all_given_back(warm=0)
        self.driver.fail_start = False
        # A 422 at stage `output` keeps the sandbox warm, and its memory with it.
        self.assert_http_error(422, "PROJECT_ERROR", lambda: self.rank_exp(7, files=project_with_rank("return {'zzz': 1}")))
        self.assert_all_given_back(warm=1)
        self.assertEqual(len(service.pool), 1)

    def test_validations_give_their_memory_back_whatever_happens(self) -> None:
        service = self.start_small(rank_timeout_seconds=1.0)
        self.assertTrue(service.validate_project(validate_body())["valid"])
        self.assert_all_given_back()
        result = service.validate_project(validate_body({"recommender.py": "import missing_module\n"}))
        self.assertEqual(result["stage"], "load")
        self.assert_all_given_back()
        result = service.validate_project(validate_body(project_with_rank("time.sleep(30)\nreturn {}")))
        self.assertEqual(result["stage"], "rank")
        self.assert_all_given_back()
        self.driver.fail_start = True
        self.assert_http_error(500, "SANDBOX_START_FAILED", lambda: service.validate_project(validate_body()))
        self.assert_all_given_back()

    def test_a_runtime_revocation_gives_everything_back(self) -> None:
        service = self.start_small()
        self.rank_exp(1)
        self.rank_exp(2)
        self.assertEqual(self.in_use(), 1024)
        service.pool.close_all(revoke=True)
        self.assert_all_given_back()

    def test_a_driver_that_cannot_start_gives_the_reservation_back(self) -> None:
        service = self.start_small()

        def broken_start(spec):
            raise OSError("no file descriptor left")

        self.driver.start = broken_start  # type: ignore[method-assign]
        with self.assertRaises(OSError):
            self.rank_exp(1)
        self.assertEqual(self.in_use(), 0)


class BuildMemoryTests(MemoryBudgetCase):
    def test_a_build_evicts_idle_warm_sandboxes_and_gives_its_memory_back(self) -> None:
        service = self.start_small()
        self.rank_exp(1, tenant="A")
        self.rank_exp(2, tenant="B")
        status, body = service.create_environment(environment("tinypkg==0.1.0"))
        self.assertEqual(status, 202)
        result = self.wait_build(body["buildId"])
        self.assertEqual(result["status"], "ready", result)
        self.assertEqual(len(service.pool), 0)
        self.assert_all_given_back()

    def test_a_build_waits_while_warm_sandboxes_are_busy_and_is_not_charged_for_it(self) -> None:
        service = self.start_small()
        self.rank_exp(1, tenant="A")
        self.rank_exp(2, tenant="B")
        held = [service.pool.acquire(key) for key in list(service.pool._items)]
        status, body = service.create_environment(environment("tinypkg==0.1.0"))
        self.assertEqual(status, 202)
        time.sleep(1.0)
        self.assertEqual(service.build_status(body["buildId"])["status"], "building")
        self.assertEqual(service.builds.driver.processes, {}, "the build container must not start without memory")
        self.assertTrue(all(sandbox.process.alive for sandbox in held))
        for sandbox in held:
            service.pool.release(sandbox)
        result = self.wait_build(body["buildId"])
        self.assertEqual(result["status"], "ready", result)
        self.assertLess(result["durationMs"], 900, "the wait for memory is not part of the build's duration")
        self.assert_all_given_back()

    def test_a_build_deleted_while_it_waits_for_memory_never_starts(self) -> None:
        service = self.start_small()
        self.rank_exp(1, tenant="A")
        self.rank_exp(2, tenant="B")
        held = [service.pool.acquire(key) for key in list(service.pool._items)]
        _, body = service.create_environment(environment("tinypkg==0.1.0"))
        time.sleep(0.3)
        service.delete_image(body["imageTag"])
        result = self.wait_build(body["buildId"], timeout=5)
        self.assertEqual(result["status"], "failed")
        self.assertIn("cancelled", result["error"])
        self.assertEqual(service.builds.driver.processes, {})
        for sandbox in held:
            service.pool.release(sandbox)
        self.assert_all_given_back(warm=2)

    def test_a_build_that_never_gets_memory_fails_with_a_clear_message(self) -> None:
        service = self.start_small(build_timeout_seconds=1.0)
        self.rank_exp(1, tenant="A")
        self.rank_exp(2, tenant="B")
        held = [service.pool.acquire(key) for key in list(service.pool._items)]
        _, body = service.create_environment(environment("tinypkg==0.1.0"))
        result = self.wait_build(body["buildId"], timeout=10)
        self.assertEqual(result["status"], "failed")
        self.assertIn("No sandbox memory", result["error"])
        self.assertLess(result["cpuMs"], 50)  # the wait is not charged
        for sandbox in held:
            service.pool.release(sandbox)
        self.assert_all_given_back(warm=2)

    def test_a_failed_build_gives_its_memory_back(self) -> None:
        service = self.start_small()
        service.builds.driver.scenario = "fail"
        _, body = service.create_environment(environment("nope==1.0"))
        self.assertEqual(self.wait_build(body["buildId"])["status"], "failed")
        self.assert_all_given_back()


class ConcurrencyTests(MemoryBudgetCase):
    def test_builds_and_executions_together_never_exceed_the_budget(self) -> None:
        budget = 1536
        service = self.start_small(sandbox_memory_budget_mb=budget, max_concurrent_builds=2, max_builds_per_tenant=1,
                                   max_concurrent_validations=2, max_concurrent_executions=6,
                                   execution_queue_timeout_seconds=1.0)
        builds: LocalBuildDriver = service.builds.driver  # type: ignore[assignment]
        builds.scenario = "slow"
        peak = {"mb": 0}
        stop = threading.Event()

        def sample() -> None:
            while not stop.is_set():
                sandboxes = sum(1 for p in list(self.driver.processes.values()) if p.poll() is None)
                running_builds = sum(1 for p in list(builds.processes.values()) if p.poll() is None)
                peak["mb"] = max(peak["mb"], sandboxes * SANDBOX_MB + running_builds * BUILD_MB)
                time.sleep(0.002)

        outcomes: list[str] = []
        lock = threading.Lock()

        def record(outcome: str) -> None:
            with lock:
                outcomes.append(outcome)

        def worker(index: int) -> None:
            for round_number in range(3):
                try:
                    if (index + round_number) % 3 == 0:
                        result = service.validate_project(validate_body(tenantId=f"t{index}"))
                        record("valid" if result["valid"] else f"invalid:{result.get('stage')}")
                    else:
                        self.rank_exp(index * 10 + round_number, tenant=f"t{index}")
                        record("ranked")
                except HttpError as error:
                    record(f"{error.status}:{error.code}")

        sampler = threading.Thread(target=sample, daemon=True)
        sampler.start()
        build_ids = [service.create_environment(environment(f"pkg{n}==1.0", tenant=f"builder{n}"))[1]["buildId"]
                     for n in range(2)]
        workers = [threading.Thread(target=worker, args=(index,)) for index in range(6)]
        for thread in workers:
            thread.start()
        for thread in workers:
            thread.join(120)
        results = [self.wait_build(build_id, timeout=60) for build_id in build_ids]
        stop.set()
        sampler.join(5)
        self.assertLessEqual(peak["mb"], budget)
        self.assertEqual([r["status"] for r in results], ["ready", "ready"], results)
        # Every request either ran or was refused as busy — never anything else.
        self.assertTrue(set(outcomes) <= {"ranked", "valid", "503:EXECUTOR_BUSY"}, outcomes)
        self.assertIn("ranked", outcomes)
        self.assertEqual(self.in_use(), len(service.pool) * SANDBOX_MB)
        self.assertEqual(service.pool.live_processes(), len(service.pool))


class ConfigAndStartupTests(unittest.TestCase):
    def test_the_default_is_the_sum_of_the_caps(self) -> None:
        config = Config.from_env({"EXECUTOR_TOKEN": TOKEN})
        self.assertTrue(config.sandbox_memory_budget_auto)
        self.assertEqual(config.sandbox_memory_budget_mb, (6 + 2) * 1024 + 1 * 2048)
        config = Config.from_env({"EXECUTOR_TOKEN": TOKEN, "MAX_WARM_SANDBOXES": "2", "SANDBOX_MEMORY_MB": "768",
                                  "MAX_CONCURRENT_VALIDATIONS": "1", "BUILD_MEMORY_MB": "1024"})
        self.assertEqual(config.sandbox_memory_budget_mb, 3 * 768 + 1024)
        config = Config.from_env({"EXECUTOR_TOKEN": TOKEN, "SANDBOX_MEMORY_BUDGET_MB": "3072"})
        self.assertEqual((config.sandbox_memory_budget_mb, config.sandbox_memory_budget_auto), (3072, False))

    def test_a_budget_below_the_largest_sandbox_is_refused(self) -> None:
        with self.assertRaises(ConfigError) as caught:
            Config.from_env({"EXECUTOR_TOKEN": TOKEN, "SANDBOX_MEMORY_BUDGET_MB": "1536"})  # builds take 2048
        self.assertIn("BUILD_MEMORY_MB", str(caught.exception))
        Config.from_env({"EXECUTOR_TOKEN": TOKEN, "SANDBOX_MEMORY_BUDGET_MB": "1536", "BUILD_MEMORY_MB": "1024"})

    def test_startup_reports_the_budget_and_warns_when_it_exceeds_the_host(self) -> None:
        driver = LocalSandboxDriver()
        self.addCleanup(driver.close)
        logs: list[tuple[str, dict]] = []
        service = ExecutorService(test_config(), FakeDockerCli(), sandbox_driver=driver, build_driver=LocalBuildDriver(),
                                  log=lambda event, **fields: logs.append((event, fields)))
        self.addCleanup(service.shutdown)
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, "proc"))
            with open(os.path.join(root, "proc/meminfo"), "w", encoding="ascii") as handle:
                handle.write("MemTotal:        4004636 kB\nMemFree:          100000 kB\n")
            service.cgroup_root = root
            service.startup(ensure_base=False, start_reaper=False)
            fits, fields = budget_report(service.config, root)
        events = {event: fields for event, fields in logs}
        self.assertTrue(fits)
        self.assertEqual(fields["hostMemoryMb"], 3910)
        self.assertEqual(events["resource_budget_ok"]["sandboxMemoryBudgetMb"], service.config.sandbox_memory_budget_mb)
        self.assertIn("sandbox_memory_budget_exceeds_host", events)  # 7168 MB of sandboxes on a 4 GB host

    def test_the_documented_small_host_profiles_fit(self) -> None:
        """OPERATIONS.md "Sizing": the 4 GB and 8 GB profiles' executor lines
        pass the startup checks (process budget within EXECUTOR_MEM_LIMIT,
        pids, sandbox budget) and the budget holds what the text promises."""
        import re

        from yeh_executor.budget import memory_budget_mb, pids_budget

        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "OPERATIONS.md")
        with open(path, encoding="utf-8") as handle:
            operations = handle.read()

        def profile(heading: str) -> dict[str, str]:
            section = operations[operations.index(heading):]
            block = re.search(r"```bash\n(.*?)```", section, re.S)
            self.assertIsNotNone(block, heading)
            return dict(line.split("=", 1) for line in block.group(1).splitlines()
                        if line and not line.startswith("#"))

        compose_names = {"EXECUTOR_SANDBOX_MEMORY_MB": "SANDBOX_MEMORY_MB",
                         "EXECUTOR_MAX_CONNECTION_THREADS": "MAX_CONNECTION_THREADS"}
        for heading, warm_with_build in (("### 4 GB with Python projects", 1), ("### 8 GB and larger", 2)):
            lines = profile(heading)
            env = {"EXECUTOR_TOKEN": TOKEN, **{compose_names.get(k, k): v for k, v in lines.items()}}
            config = Config.from_env(env)
            self.assertFalse(config.sandbox_memory_budget_auto, heading)
            limit_mb = int(lines.get("EXECUTOR_MEM_LIMIT", "640m").rstrip("m"))
            self.assertLessEqual(memory_budget_mb(config), limit_mb, heading)
            self.assertLessEqual(pids_budget(config), 256, heading)
            # A build and `warm_with_build` warm sandboxes fit together.
            self.assertLessEqual(config.build_memory_mb + warm_with_build * config.sandbox_memory_mb,
                                 config.sandbox_memory_budget_mb, heading)
            self.assertLessEqual(2 * config.env_max_mb + 150, config.build_memory_mb, heading)

    def test_no_warning_when_the_budget_fits_the_host(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, "proc"))
            with open(os.path.join(root, "proc/meminfo"), "w", encoding="ascii") as handle:
                handle.write("MemTotal:        4004636 kB\n")
            from yeh_executor.budget import sandbox_budget_exceeds_host

            self.assertFalse(sandbox_budget_exceeds_host(test_config(sandbox_memory_budget_mb=1536,
                                                                     build_memory_mb=1024), root))


if __name__ == "__main__":
    unittest.main()
