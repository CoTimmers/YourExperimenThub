"""BuildManager against a local stand-in for the build sandbox."""

from __future__ import annotations

import time
import unittest

from testing_support import LocalBuildDriver, test_config
from yeh_executor.builds import BuildManager, StorageFull
from yeh_executor.validation import content_hash, image_tag_for

QUIET = lambda *args, **kwargs: None  # noqa: E731
BASE = {"numpy": "2.5.3", "scipy": "1.18.1"}


class BuildManagerTests(unittest.TestCase):
    def manager(self, scenario: str = "ok", **overrides) -> tuple[BuildManager, LocalBuildDriver]:
        driver = LocalBuildDriver(scenario)
        config = test_config(**overrides)
        return BuildManager(config, driver, config.base_image_tag, BASE, log=QUIET), driver

    def wait(self, manager: BuildManager, build_id: str, timeout: float = 30.0) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            status = manager.status(build_id)
            assert status is not None
            if status["status"] != "building":
                return status
            time.sleep(0.05)
        raise AssertionError("build did not finish")

    def test_successful_build_lifecycle(self) -> None:
        manager, driver = self.manager()
        status, body = manager.request(["tinypkg==0.1.0"])
        self.assertEqual((status, body["status"]), (202, "building"))
        tag = image_tag_for(content_hash("scientific-cpu-1", ["tinypkg==0.1.0"]))
        self.assertEqual(body["imageTag"], tag)
        result = self.wait(manager, body["buildId"])
        self.assertEqual(result["status"], "ready", result)
        self.assertEqual(result["packages"], [{"name": "TinyPkg", "version": "0.1.0"}])
        self.assertGreater(result["sizeBytes"], 0)
        self.assertIn("[fake-build] done", result["log"])
        self.assertGreater(result["cpuMs"], 0)
        labels = driver.images[tag]
        self.assertEqual(labels["yeh.env"], "1")
        self.assertEqual(labels["yeh.env.sizeBytes"], str(result["sizeBytes"]))
        self.assertEqual(labels["yeh.env.base"], "scientific-cpu-1")
        self.assertIn("Dockerfile", driver.contexts[tag])
        self.assertIn("site-packages/tinypkg/__init__.py", driver.contexts[tag])
        # Content-addressed reuse.
        status, body = manager.request(["tinypkg==0.1.0"])
        self.assertEqual((status, body["status"], body["imageTag"]), (200, "ready", tag))
        self.assertEqual(body["sizeBytes"], result["sizeBytes"])
        self.assertEqual(manager.image_info(tag)["packages"], result["packages"])
        self.assertEqual(manager.env_bytes(fresh=True), result["sizeBytes"])
        self.assertTrue(manager.delete_image(tag))
        self.assertIsNone(manager.image_info(tag))
        self.assertEqual(manager.env_bytes(fresh=True), 0)

    def test_in_progress_build_is_shared(self) -> None:
        manager, _ = self.manager("hang", build_timeout_seconds=30.0)
        _, first = manager.request(["x==1"])
        status, second = manager.request(["x==1"])
        self.assertEqual((status, second["buildId"]), (202, first["buildId"]))
        manager.driver.kill(f"yeh-build-{first['buildId'][:12]}")

    def test_delete_image_cancels_running_build(self) -> None:
        manager, driver = self.manager("hang", build_timeout_seconds=30.0)
        _, body = manager.request(["slow==1"])
        time.sleep(0.3)
        self.assertFalse(manager.delete_image(body["imageTag"]))
        result = self.wait(manager, body["buildId"], timeout=20)
        self.assertEqual(result["status"], "failed")
        self.assertIn("cancelled", result["error"])
        self.assertIn(f"yeh-build-{body['buildId'][:12]}", driver.killed)
        self.assertEqual(driver.images, {})
        # A new request for the same requirements starts a fresh build.
        status, again = manager.request(["slow==1"])
        self.assertEqual(status, 202)
        self.assertNotEqual(again["buildId"], body["buildId"])
        manager.delete_image(again["imageTag"])
        self.wait(manager, again["buildId"], timeout=20)

    def test_existing_image_reports_zero_cpu(self) -> None:
        manager, _ = self.manager()
        _, body = manager.request(["tinypkg==0.1.0"])
        self.wait(manager, body["buildId"])
        status, reused = manager.request(["tinypkg==0.1.0"])
        self.assertEqual(status, 200)
        record = manager.status(reused["buildId"])
        assert record is not None
        self.assertEqual((record["status"], record["cpuMs"], record["durationMs"]), ("ready", 0.0, 0.0))

    def test_pip_failure(self) -> None:
        manager, _ = self.manager("fail")
        _, body = manager.request(["nope==1.0"])
        result = self.wait(manager, body["buildId"])
        self.assertEqual(result["status"], "failed")
        self.assertIn("pip could not install", result["error"])
        self.assertIn("No matching distribution", result["log"])
        self.assertNotIn("sizeBytes", result)

    def test_size_cap_messages(self) -> None:
        manager, _ = self.manager("nospace")
        _, body = manager.request(["torch==2.4.0"])
        result = self.wait(manager, body["buildId"])
        self.assertIn("16 MB size cap", result["error"])
        self.assertIn("torch", result["error"])
        manager, _ = self.manager("huge")
        _, body = manager.request(["big==1"])
        result = self.wait(manager, body["buildId"])
        self.assertEqual(result["status"], "failed")
        self.assertIn("size cap", result["error"])

    def test_base_conflict(self) -> None:
        manager, driver = self.manager("conflict")
        _, body = manager.request(["oldnumpy-user==1"])
        result = self.wait(manager, body["buildId"])
        self.assertEqual(result["status"], "failed")
        self.assertIn("base image provides numpy 2.5.3", result["error"])
        self.assertEqual(driver.images, {})

    def test_invalid_layers(self) -> None:
        for scenario in ("symlink", "traversal"):
            manager, driver = self.manager(scenario)
            _, body = manager.request([f"{scenario}==1"])
            result = self.wait(manager, body["buildId"])
            self.assertEqual(result["status"], "failed", scenario)
            self.assertIn("invalid layer", result["error"])
            self.assertEqual(driver.images, {})

    def test_timeout(self) -> None:
        manager, driver = self.manager("hang", build_timeout_seconds=30.0)
        manager.config = test_config(build_timeout_seconds=30.0)
        object.__setattr__(manager.config, "build_timeout_seconds", 1.0)
        _, body = manager.request(["slow==1"])
        result = self.wait(manager, body["buildId"], timeout=20)
        self.assertEqual(result["status"], "failed")
        self.assertIn("exceeded its 1 second limit", result["error"])
        self.assertTrue(driver.killed)

    def test_docker_build_failure(self) -> None:
        manager, driver = self.manager()
        driver.fail_docker_build = True
        _, body = manager.request(["tinypkg==0.1.0"])
        result = self.wait(manager, body["buildId"])
        self.assertEqual(result["status"], "failed")
        self.assertIn("Assembling", result["error"])

    def test_storage_full(self) -> None:
        manager, _ = self.manager(env_total_max_gb=0.001, env_max_mb=16)
        with self.assertRaises(StorageFull):
            manager.request(["x==1"])

    def test_unknown_build_and_prune(self) -> None:
        manager, _ = self.manager(build_history_size=2)
        self.assertIsNone(manager.status("0" * 32))
        ids = []
        for index in range(3):
            build_id = manager.request([f"p{index}==1"])[1]["buildId"]
            ids.append(build_id)
            self.wait(manager, build_id)
        manager.prune()
        self.assertIsNone(manager.status(ids[0]))
        self.assertIsNotNone(manager.status(ids[1]))
        self.assertIsNotNone(manager.status(ids[2]))


if __name__ == "__main__":
    unittest.main()
