"""ExecutorService with the real sandbox agent running locally (no Docker):
warm pool, cold protocol, stage errors, timeouts, eviction, validation."""

from __future__ import annotations

import textwrap
import threading
import time
import unittest

from testing_support import (
    SANDBOX_DIR, FakeDockerCli, LocalBuildDriver, LocalSandboxDriver, PROJECT, dataset, project_with_rank,
    rank_body, rank_request, test_config, validate_body,
)
from yeh_executor.service import BASE_CONTENT_LABEL, ExecutorService, HttpError, base_content_hash, read_base_manifest

QUIET = lambda *args, **kwargs: None  # noqa: E731


class ServiceTestCase(unittest.TestCase):
    def make_service(self, **config_overrides):
        self.driver = LocalSandboxDriver()
        self.build_driver = LocalBuildDriver()
        self.cli = FakeDockerCli()
        self.config = test_config(**config_overrides)
        self.service = ExecutorService(self.config, self.cli, sandbox_driver=self.driver,
                                       build_driver=self.build_driver, log=QUIET)
        self.service.startup(ensure_base=False, start_reaper=False)
        self.service.base_ready = True
        return self.service

    def setUp(self) -> None:
        self.make_service()

    def tearDown(self) -> None:
        self.service.shutdown()
        self.driver.close()

    def rank(self, **overrides):
        return self.service.rank(rank_body(**overrides))

    def cold_rank(self, files=None, **overrides):
        return self.rank(files=files or PROJECT, dataset=dataset(), **overrides)

    def assert_http_error(self, status: int, code: str, func, *args):
        with self.assertRaises(HttpError) as caught:
            func(*args)
        self.assertEqual((caught.exception.status, caught.exception.code), (status, code), str(caught.exception))
        return caught.exception


class StartupTests(unittest.TestCase):
    def test_base_manifest(self) -> None:
        packages, python = read_base_manifest(SANDBOX_DIR)
        self.assertEqual(python, "3.12.16")
        for name in ("numpy", "scipy", "pandas", "scikit-learn"):
            self.assertIn(name, packages)
        self.assertEqual(len(base_content_hash(SANDBOX_DIR)), 32)

    def test_refuses_insecure_runtime_without_flag(self) -> None:
        service = ExecutorService(test_config(sandbox_runtime="runc", allow_insecure_runtime=False), FakeDockerCli(),
                                  sandbox_driver=LocalSandboxDriver(), build_driver=LocalBuildDriver(), log=QUIET)
        with self.assertRaises(SystemExit) as caught:
            service.startup(ensure_base=False, start_reaper=False)
        self.assertIn("no kernel isolation", str(caught.exception))

    def test_refuses_unregistered_runtime(self) -> None:
        cli = FakeDockerCli(runtimes={"runc": {}})
        service = ExecutorService(test_config(sandbox_runtime="runsc"), cli, sandbox_driver=LocalSandboxDriver(),
                                  build_driver=LocalBuildDriver(), log=QUIET)
        with self.assertRaises(SystemExit) as caught:
            service.startup(ensure_base=False, start_reaper=False)
        self.assertIn("not registered", str(caught.exception))
        self.assertIn("install-gvisor", str(caught.exception))

    def test_refuses_unwritable_scratch_dir(self) -> None:
        service = ExecutorService(test_config(scratch_dir="/proc/yeh-not-writable"), FakeDockerCli(),
                                  sandbox_driver=LocalSandboxDriver(), build_driver=LocalBuildDriver(), log=QUIET)
        with self.assertRaises(SystemExit) as caught:
            service.startup(ensure_base=False, start_reaper=False)
        self.assertIn("EXECUTOR_SCRATCH_DIR", str(caught.exception))

    def test_secure_runtime_and_orphan_cleanup(self) -> None:
        cli = FakeDockerCli()
        cli.containers = ["dead1", "dead2"]
        service = ExecutorService(test_config(sandbox_runtime="runsc", allow_insecure_runtime=False), cli,
                                  sandbox_driver=LocalSandboxDriver(), build_driver=LocalBuildDriver(), log=QUIET)
        service.startup(ensure_base=False, start_reaper=False)
        self.assertFalse(service.insecure_runtime)
        self.assertIn(("remove_containers", (("dead1", "dead2"),)), cli.calls)
        self.assertEqual(cli.containers, [])

    def test_base_image_built_when_missing_and_reused_when_hash_matches(self) -> None:
        cli = FakeDockerCli()
        config = test_config()
        service = ExecutorService(config, cli, sandbox_driver=LocalSandboxDriver(), build_driver=LocalBuildDriver(), log=QUIET)
        service.startup(start_reaper=False)
        for _ in range(100):
            if service.base_ready:
                break
            time.sleep(0.05)
        self.assertTrue(service.base_ready)
        build_calls = [call for call in cli.calls if call[0] == "build_image"]
        self.assertEqual(build_calls, [("build_image", (config.base_image_tag, SANDBOX_DIR, None))])
        self.assertEqual(cli.images[config.base_image_tag][BASE_CONTENT_LABEL], base_content_hash(SANDBOX_DIR))
        # Second start: hash matches, no rebuild.
        again = ExecutorService(config, cli, sandbox_driver=LocalSandboxDriver(), build_driver=LocalBuildDriver(), log=QUIET)
        again.startup(start_reaper=False)
        self.assertTrue(again.base_ready)
        self.assertEqual(len([call for call in cli.calls if call[0] == "build_image"]), 1)
        # Stale content hash triggers a rebuild.
        cli.images[config.base_image_tag][BASE_CONTENT_LABEL] = "stale"
        stale = ExecutorService(config, cli, sandbox_driver=LocalSandboxDriver(), build_driver=LocalBuildDriver(), log=QUIET)
        stale.startup(start_reaper=False)
        for _ in range(100):
            if stale.base_ready:
                break
            time.sleep(0.05)
        self.assertEqual(len([call for call in cli.calls if call[0] == "build_image"]), 2)

    def test_readiness_reports_base_and_runtime(self) -> None:
        service = ExecutorService(test_config(), FakeDockerCli(), sandbox_driver=LocalSandboxDriver(),
                                  build_driver=LocalBuildDriver(), log=QUIET)
        service.startup(ensure_base=False, start_reaper=False)
        status, body = service.readiness()
        self.assertEqual(status, 503)
        self.assertEqual(body["bases"], [{"id": "scientific-cpu-1", "ready": False}])
        self.assertTrue(body["insecureRuntime"])
        self.assertEqual(body["runtime"], "runc")
        service.base_ready = True
        status, body = service.readiness()
        self.assertEqual((status, body["ready"], body["envBytes"]), (200, True, 0))
        self.assertEqual(service.bases()["items"][0]["id"], "scientific-cpu-1")


class RankTests(ServiceTestCase):
    def test_cold_then_warm(self) -> None:
        self.assert_http_error(409, "SANDBOX_COLD", self.rank)
        result = self.cold_rank()
        self.assertEqual([r["videoId"] for r in result["ranking"]], ["c", "b", "a"])
        self.assertEqual([r["score"] for r in result["ranking"]], [3.0, 2.0, 1.0])
        self.assertFalse(result["warm"])
        self.assertIn("fitMs", result)
        self.assertGreater(result["cpuMs"], 0)
        self.assertEqual(len(self.service.pool), 1)
        self.assertEqual(self.driver.started[0].experiment_label, "exp-1")
        self.assertEqual(self.driver.started[0].image, self.config.base_image_tag)
        warm = self.rank()
        self.assertTrue(warm["warm"])
        self.assertNotIn("fitMs", warm)
        self.assertEqual(len(self.driver.started), 1)

    def test_limit_and_filtering(self) -> None:
        files = project_with_rank("return {'b': 5, 'a': 1}")
        result = self.cold_rank(files, request=rank_request(["a", "b", "c"], limit=1))
        self.assertEqual(result["ranking"], [{"videoId": "b", "score": 5.0}])

    def test_project_error_is_422_and_sandbox_stays_warm(self) -> None:
        files = project_with_rank("raise ValueError('nope ' + request['participantId'])")
        error = self.assert_http_error(422, "PROJECT_ERROR", lambda: self.cold_rank(files))
        self.assertEqual(error.extra["stage"], "rank")
        self.assertIn("ValueError: nope p1", error.message)
        self.assertIn("recommender.py, line", error.message)
        self.assertEqual(len(self.service.pool), 1)
        # The warm sandbox keeps serving (and keeps failing the same way).
        error = self.assert_http_error(422, "PROJECT_ERROR", self.rank)
        self.assertEqual(error.extra["stage"], "rank")
        self.assertEqual(len(self.driver.started), 1)

    def test_output_error_stage(self) -> None:
        files = project_with_rank("return {'zzz': 1}")
        error = self.assert_http_error(422, "PROJECT_ERROR", lambda: self.cold_rank(files))
        self.assertEqual(error.extra["stage"], "output")

    def test_load_and_init_and_fit_errors_are_422(self) -> None:
        error = self.assert_http_error(422, "PROJECT_ERROR", self.cold_rank, {"recommender.py": "def (:\n"})
        self.assertEqual(error.extra["stage"], "load")
        self.assertEqual(len(self.service.pool), 0)
        error = self.assert_http_error(422, "PROJECT_ERROR", self.cold_rank, {
            "recommender.py": "class Recommender:\n    def __init__(self):\n        raise RuntimeError('cfg')\n    def rank(self, r):\n        return {}\n"})
        self.assertEqual(error.extra["stage"], "init")
        error = self.assert_http_error(422, "PROJECT_ERROR", self.cold_rank, {
            "recommender.py": "class Recommender:\n    def fit(self, d):\n        raise RuntimeError('fit')\n    def rank(self, r):\n        return {}\n"})
        self.assertEqual(error.extra["stage"], "fit")
        self.assertEqual(self.driver.alive_count(), 0)

    def test_rank_timeout_kills_and_discards(self) -> None:
        self.make_service(rank_timeout_seconds=1.0)
        files = project_with_rank("time.sleep(30)\nreturn {}")
        error = self.assert_http_error(504, "TIMEOUT", lambda: self.cold_rank(files))
        self.assertEqual(error.extra["stage"], "rank")
        self.assertIn("1 second", error.message)
        self.assertEqual(len(self.service.pool), 0)
        self.assertTrue(self.driver.killed)
        self.assertEqual(self.driver.alive_count(), 0)

    def test_fit_timeout(self) -> None:
        self.make_service(fit_timeout_seconds=5.0, load_timeout_seconds=5.0)
        files = {"recommender.py": "import time\nclass Recommender:\n    def fit(self, d):\n        time.sleep(30)\n    def rank(self, r):\n        return {}\n"}
        error = self.assert_http_error(504, "TIMEOUT", self.cold_rank, files)
        self.assertEqual(error.extra["stage"], "fit")
        self.assertEqual(self.driver.alive_count(), 0)

    def test_sandbox_death_reported_as_project_error(self) -> None:
        files = project_with_rank("os._exit(137)")
        error = self.assert_http_error(422, "PROJECT_ERROR", lambda: self.cold_rank(files))
        self.assertIn("memory", error.message)
        self.assertEqual(len(self.service.pool), 0)

    def test_start_failure_is_500(self) -> None:
        self.driver.fail_start = True
        self.assert_http_error(500, "SANDBOX_START_FAILED", self.cold_rank)

    def test_forged_protocol_line_is_project_error(self) -> None:
        body = textwrap.dedent("""
            for fd in range(3, 16):
                try:
                    os.write(fd, b'{"ok": true, "forged": 1}\\n')
                except OSError:
                    pass
            return {'a': 1}
        """)
        # One of those descriptors is the agent's private copy of stdout:
        # anything researcher code smuggles onto the channel is a protocol
        # violation the executor must reject (and it must kill the sandbox).
        files = project_with_rank(body)
        error = self.assert_http_error(422, "PROJECT_ERROR", lambda: self.cold_rank(files))
        self.assertIn("protocol", error.message.lower())
        self.assertEqual(len(self.service.pool), 0)

    def test_per_experiment_replacement_and_lru_eviction(self) -> None:
        self.cold_rank(projectHash="1" * 64)
        first = self.driver.started[-1].name
        self.cold_rank(projectHash="2" * 64)
        self.assertEqual(len(self.service.pool), 1)
        self.assertNotIn(first, [s["name"] for s in self.service.pool.snapshot()])
        self.assertEqual(self.driver.processes[first].wait(timeout=5) is not None, True)
        for experiment in ("exp-2", "exp-3", "exp-4"):
            self.cold_rank(experimentId=experiment, datasetVersion=f"{experiment}:1")
        self.assertEqual(len(self.service.pool), 3)
        self.assertEqual([s["experimentId"] for s in self.service.pool.snapshot()], ["exp-2", "exp-3", "exp-4"])
        self.assert_http_error(409, "SANDBOX_COLD", self.rank)  # exp-1 was evicted
        self.assertEqual(self.driver.alive_count(), 3)

    def test_delete_sandboxes_and_image_removal(self) -> None:
        self.cold_rank()
        self.service.delete_sandboxes("exp-1")
        self.assertEqual(len(self.service.pool), 0)
        self.assert_http_error(400, "VALIDATION", self.service.delete_sandboxes, "bad id!")
        tag = "yeh-env:" + "a" * 32
        self.build_driver.images[tag] = {"yeh.env": "1", "yeh.env.sizeBytes": "10", "yeh.env.packages": "[]"}
        self.cold_rank(imageTag=tag)
        self.assertEqual(self.driver.started[-1].image, tag)
        self.service.delete_image(tag)
        self.assertEqual(len(self.service.pool), 0)
        self.assertNotIn(tag, self.build_driver.images)
        self.assert_http_error(404, "IMAGE_NOT_FOUND", lambda: self.cold_rank(imageTag=tag))

    def test_unknown_image_404(self) -> None:
        self.assert_http_error(404, "IMAGE_NOT_FOUND", lambda: self.cold_rank(imageTag="yeh-env:" + "f" * 32))

    def test_busy_and_not_ready(self) -> None:
        for _ in range(self.config.max_concurrent_executions):
            self.service._execution_slots.acquire()
        try:
            error = self.assert_http_error(503, "EXECUTOR_BUSY", self.rank)
            self.assertEqual(error.headers.get("Retry-After"), "1")
        finally:
            for _ in range(self.config.max_concurrent_executions):
                self.service._execution_slots.release()
        self.service.base_ready = False
        self.assert_http_error(503, "BASE_NOT_READY", self.rank)
        self.assert_http_error(503, "BASE_NOT_READY", self.service.validate_project, validate_body())

    def test_validation_error_400(self) -> None:
        with self.assertRaises(HttpError) as caught:
            self.service.rank(rank_body(experimentId="../x"))
        self.assertEqual(caught.exception.status, 400)

    def test_idle_reaping(self) -> None:
        self.make_service(sandbox_idle_seconds=5.0)
        self.cold_rank()
        self.assertEqual(self.service.pool.reap_idle(), 0)
        self.service.pool.clock = lambda: time.monotonic() + 60
        self.assertEqual(self.service.pool.reap_idle(), 1)
        self.assertEqual(self.driver.alive_count(), 0)

    def test_busy_sandbox_gets_503(self) -> None:
        self.make_service(rank_timeout_seconds=5.0, execution_queue_timeout_seconds=0.2)
        self.cold_rank(project_with_rank("time.sleep(1.5)\nreturn {}"))
        errors: list[HttpError] = []

        def slow() -> None:
            self.rank()

        thread = threading.Thread(target=slow)
        thread.start()
        time.sleep(0.3)
        try:
            self.rank()
        except HttpError as error:
            errors.append(error)
        thread.join()
        self.assertEqual([(e.status, e.code) for e in errors], [(503, "EXECUTOR_BUSY")])

    def test_concurrent_cold_requests_share_one_sandbox(self) -> None:
        results = []

        def go() -> None:
            try:
                results.append(self.cold_rank())
            except HttpError as error:
                results.append(error)
        threads = [threading.Thread(target=go) for _ in range(3)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(len(self.service.pool), 1)
        self.assertLessEqual(len(self.driver.started), 3)
        self.assertTrue(all(isinstance(r, dict) or r.code == "EXECUTOR_BUSY" for r in results))


class ValidateTests(ServiceTestCase):
    def test_success(self) -> None:
        result = self.service.validate_project(validate_body())
        self.assertTrue(result["valid"], result)
        self.assertEqual([r["videoId"] for r in result["ranking"]], ["c", "b", "a"])
        self.assertIn("call 1", result["output"])
        self.assertGreater(result["cpuMs"], 0)
        self.assertGreater(result["durationMs"], 0)
        self.assertEqual(len(self.service.pool), 0)
        self.assertEqual(self.driver.alive_count(), 0)
        self.assertEqual(self.driver.started[0].kind, "validate")

    def test_stage_errors(self) -> None:
        result = self.service.validate_project(validate_body({"recommender.py": "import missing_module\n"}))
        self.assertEqual((result["valid"], result["stage"]), (False, "load"))
        self.assertIn("ModuleNotFoundError", result["error"])
        self.assertIn("recommender.py", result["traceback"])
        result = self.service.validate_project(validate_body(project_with_rank("print('debug'); return ['a']")))
        self.assertEqual((result["valid"], result["stage"]), (False, "output"))
        self.assertIn("debug", result["output"])
        self.assertIn("must return a mapping", result["error"])

    def test_timeout_is_reported_as_invalid(self) -> None:
        self.make_service(rank_timeout_seconds=1.0)
        result = self.service.validate_project(validate_body(project_with_rank("time.sleep(30)\nreturn {}")))
        self.assertEqual((result["valid"], result["stage"]), (False, "rank"))
        self.assertIn("1 second", result["error"])
        self.assertEqual(self.driver.alive_count(), 0)

    def test_validation_slots(self) -> None:
        self.make_service(max_concurrent_validations=1, execution_queue_timeout_seconds=0.1)
        self.service._validation_slots.acquire()
        try:
            self.assert_http_error(503, "EXECUTOR_BUSY", self.service.validate_project, validate_body())
        finally:
            self.service._validation_slots.release()

    def test_helper_module_and_sdk_available(self) -> None:
        files = {
            "recommender.py": textwrap.dedent("""
                import yeh
                from lib.scoring import score
                class Recommender:
                    def rank(self, request):
                        kept = yeh.exclude_seen(request)
                        return {c["videoId"]: score(c) for c in kept}
            """),
            "lib/scoring.py": "def score(c):\n    return c['viewCount'] * 2\n",
        }
        result = self.service.validate_project(validate_body(files))
        self.assertTrue(result["valid"], result)
        self.assertEqual(result["ranking"][0], {"videoId": "c", "score": 6.0})


if __name__ == "__main__":
    unittest.main()
