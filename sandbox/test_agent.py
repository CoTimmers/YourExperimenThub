"""Protocol tests for agent/agent.py, run as a real `python -I` subprocess
(no Docker). The bootstrap puts this directory on sys.path so `yeh` imports
the way it does from site-packages in the image."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from typing import Any

SANDBOX_DIR = os.path.dirname(os.path.abspath(__file__))
AGENT_PATH = os.path.join(SANDBOX_DIR, "agent", "agent.py")
BOOTSTRAP = (
    "import runpy, sys; sys.path.insert(0, sys.argv[1]); sys.argv = [sys.argv[2]] + sys.argv[3:]; "
    "runpy.run_path(sys.argv[0], run_name='__main__')"
)

OK_PROJECT = {
    "recommender.py": textwrap.dedent(
        """
        import yeh
        from helpers.math import double

        class Recommender:
            def __init__(self):
                self.fitted = False

            def fit(self, dataset):
                self.fitted = True
                print("fit on", len(dataset["videos"]), "videos")

            def rank(self, request):
                print("ranking", len(request["candidates"]))
                feats = yeh.candidate_features(request)
                return {f["video_id"]: double(f["popularity"]) for f in feats}
        """
    ),
    "helpers/math.py": "def double(x):\n    return 2 * x\n",
}


def candidate(video_id: str, **extra: Any) -> dict[str, Any]:
    row = {
        "videoId": video_id, "title": f"Video {video_id}", "description": "", "tags": ["t"],
        "providerId": "p", "publishedAt": "2026-09-01T00:00:00Z", "viewCount": 10, "likeCount": 1,
        "dislikeCount": 0, "commentCount": 0, "position": 1, "hasEngagementData": True,
    }
    row.update(extra)
    return row


def request(ids: list[str]) -> dict[str, Any]:
    return {
        "participantId": "p1", "algorithmId": "my-project", "limit": 10,
        "candidates": [candidate(video_id) for video_id in ids], "interactions": [],
    }


class AgentProcess:
    def __init__(self, work_dir: str):
        self.process = subprocess.Popen(
            [sys.executable, "-I", "-c", BOOTSTRAP, SANDBOX_DIR, AGENT_PATH, "--work", work_dir],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        self.boot = self.read()

    def send(self, message: dict[str, Any]) -> None:
        assert self.process.stdin is not None
        self.process.stdin.write(json.dumps(message).encode("utf-8") + b"\n")
        self.process.stdin.flush()

    def read(self) -> dict[str, Any]:
        assert self.process.stdout is not None
        line = self.process.stdout.readline()
        if not line:
            raise AssertionError(f"agent closed stdout; stderr: {self.stderr()}")
        return json.loads(line)

    def call(self, message: dict[str, Any]) -> dict[str, Any]:
        self.send(message)
        return self.read()

    def stderr(self) -> str:
        return (self.process.stderr.read() if self.process.stderr else b"").decode("utf-8", "replace")

    def close(self) -> int:
        if self.process.stdin:
            self.process.stdin.close()
        return self.process.wait(timeout=10)


class AgentTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.work = os.path.join(self.tmp.name, "project")
        self.agent = AgentProcess(self.work)

    def tearDown(self) -> None:
        try:
            self.agent.process.kill()
        except OSError:
            pass
        self.agent.process.wait(timeout=5)
        for stream in (self.agent.process.stdin, self.agent.process.stdout, self.agent.process.stderr):
            if stream:
                stream.close()
        self.tmp.cleanup()

    def load(self, files: dict[str, str]) -> dict[str, Any]:
        return self.agent.call({"op": "load", "files": files})


class BootAndLifecycleTests(AgentTestCase):
    def test_boot_line(self) -> None:
        self.assertTrue(self.agent.boot["ok"])
        self.assertEqual(self.agent.boot["stage"], "boot")
        self.assertEqual(self.agent.boot["protocol"], 2)
        self.assertNotIn("nonce", self.agent.boot)
        self.assertEqual(self.agent.boot["python"], sys.version.split()[0])

    def test_ping(self) -> None:
        response = self.agent.call({"op": "ping"})
        self.assertEqual((response["ok"], response["stage"]), (True, "ping"))

    def test_every_reply_echoes_the_request_nonce(self) -> None:
        # The executor binds each reply to its request with this nonce.
        response = self.agent.call({"op": "ping", "nonce": "abc123"})
        self.assertEqual(response["nonce"], "abc123")
        failed = self.agent.call({"op": "rank", "nonce": "n-2", "request": {"candidates": []}})
        self.assertEqual((failed["ok"], failed["stage"], failed["nonce"]), (False, "protocol", "n-2"))
        loaded = self.agent.call({"op": "load", "files": OK_PROJECT, "nonce": "n-3"})
        self.assertEqual((loaded["ok"], loaded["nonce"]), (True, "n-3"))
        oversized = self.agent.call({"op": "ping", "nonce": "x" * 65})
        self.assertNotIn("nonce", oversized)

    def test_full_lifecycle(self) -> None:
        loaded = self.load(OK_PROJECT)
        self.assertTrue(loaded["ok"], loaded)
        self.assertEqual(loaded["stage"], "init")
        self.assertTrue(loaded["hasFit"])
        self.assertTrue(os.path.exists(os.path.join(self.work, "helpers", "math.py")))
        fitted = self.agent.call({"op": "fit", "dataset": {"videos": [candidate("a")], "interactions": []}})
        self.assertTrue(fitted["ok"], fitted)
        self.assertEqual(fitted["stage"], "fit")
        self.assertFalse(fitted["skipped"])
        self.assertIn("fit on 1 videos", fitted["output"])
        ranked = self.agent.call({"op": "rank", "request": request(["a", "b"])})
        self.assertTrue(ranked["ok"], ranked)
        self.assertEqual(ranked["stage"], "rank")
        self.assertEqual(set(ranked["scores"]), {"a", "b"})
        self.assertIn("ranking 2", ranked["output"])
        self.assertGreaterEqual(ranked["durationMs"], 0)
        # Output is per call: the fit output is not repeated.
        self.assertNotIn("fit on", ranked["output"])

    def test_fit_skipped_without_method(self) -> None:
        files = {"recommender.py": "class Recommender:\n    def rank(self, request):\n        return {}\n"}
        loaded = self.load(files)
        self.assertFalse(loaded["hasFit"])
        fitted = self.agent.call({"op": "fit", "dataset": {"videos": [], "interactions": []}})
        self.assertTrue(fitted["ok"])
        self.assertTrue(fitted["skipped"])
        ranked = self.agent.call({"op": "rank", "request": request(["a"])})
        self.assertEqual(ranked["scores"], {})

    def test_eof_exits_cleanly(self) -> None:
        self.assertEqual(self.agent.close(), 0)


class LoadStageTests(AgentTestCase):
    def test_missing_entry_file(self) -> None:
        response = self.load({"helpers.py": "x = 1\n"})
        self.assertEqual((response["ok"], response["stage"]), (False, "load"))
        self.assertIn("recommender.py", response["error"]["message"])

    def test_invalid_path(self) -> None:
        response = self.load({"recommender.py": "class Recommender: pass\n", "../evil.py": ""})
        self.assertEqual(response["stage"], "load")
        self.assertIn("Invalid project file path", response["error"]["message"])
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, "evil.py")))

    def test_too_many_files(self) -> None:
        files = {f"m{i}.py": "" for i in range(21)}
        files["recommender.py"] = "class Recommender: pass\n"
        response = self.load(files)
        self.assertIn("at most 20 files", response["error"]["message"])

    def test_syntax_error_reports_location(self) -> None:
        response = self.load({"recommender.py": "class Recommender:\n    def rank(self, request)\n        return {}\n"})
        self.assertEqual((response["ok"], response["stage"]), (False, "load"))
        self.assertEqual(response["error"]["type"], "SyntaxError")
        self.assertEqual(response["error"]["location"]["file"], "recommender.py")
        self.assertEqual(response["error"]["location"]["line"], 2)

    def test_import_time_exception_in_helper(self) -> None:
        files = {
            "recommender.py": "import helper\nclass Recommender:\n    def rank(self, request):\n        return {}\n",
            "helper.py": "value = 1 / 0\n",
        }
        response = self.load(files)
        self.assertEqual(response["stage"], "load")
        self.assertEqual(response["error"]["type"], "ZeroDivisionError")
        self.assertEqual(response["error"]["location"], {"file": "helper.py", "line": 1, "function": "<module>"})
        self.assertIn('File "helper.py", line 1', response["error"]["traceback"])
        self.assertNotIn("agent.py", response["error"]["traceback"])

    def test_missing_class_and_missing_rank(self) -> None:
        response = self.load({"recommender.py": "Recommender = 3\n"})
        self.assertIn("must define class Recommender", response["error"]["message"])
        self.agent.close()
        self.agent = AgentProcess(self.work + "2")
        response = self.load({"recommender.py": "class Recommender:\n    pass\n"})
        self.assertEqual(response["stage"], "load")
        self.assertIn("rank(self, request)", response["error"]["message"])

    def test_constructor_failure_is_init_stage(self) -> None:
        files = {"recommender.py": "class Recommender:\n    def __init__(self):\n        raise RuntimeError('no config')\n    def rank(self, request):\n        return {}\n"}
        response = self.load(files)
        self.assertEqual((response["ok"], response["stage"]), (False, "init"))
        self.assertIn("RuntimeError: no config", response["error"]["message"])

    def test_load_twice_is_protocol_error(self) -> None:
        self.load(OK_PROJECT)
        response = self.load(OK_PROJECT)
        self.assertEqual(response["stage"], "protocol")

    def test_rank_before_load_is_protocol_error(self) -> None:
        response = self.agent.call({"op": "rank", "request": request(["a"])})
        self.assertEqual(response["stage"], "protocol")


class RankStageTests(AgentTestCase):
    def rank_with(self, body: str, ids: list[str] = ["a", "b"]) -> dict[str, Any]:
        source = "import math, os, sys\nclass Recommender:\n    def rank(self, request):\n" + textwrap.indent(
            textwrap.dedent(body), "        "
        )
        loaded = self.load({"recommender.py": source})
        self.assertTrue(loaded["ok"], loaded)
        return self.agent.call({"op": "rank", "request": request(ids)})

    def test_exception_in_rank(self) -> None:
        response = self.rank_with("raise KeyError('missing')")
        self.assertEqual((response["ok"], response["stage"]), (False, "rank"))
        self.assertEqual(response["error"]["type"], "KeyError")
        self.assertEqual(response["error"]["location"]["function"], "rank")

    def test_fit_exception(self) -> None:
        files = {"recommender.py": "class Recommender:\n    def fit(self, dataset):\n        raise ValueError('bad data')\n    def rank(self, request):\n        return {}\n"}
        self.load(files)
        response = self.agent.call({"op": "fit", "dataset": {"videos": [], "interactions": []}})
        self.assertEqual((response["ok"], response["stage"]), (False, "fit"))
        self.assertIn("ValueError: bad data", response["error"]["message"])

    def test_output_not_a_mapping(self) -> None:
        response = self.rank_with("return ['a', 'b']")
        self.assertEqual((response["ok"], response["stage"]), (False, "output"))
        self.assertIn("must return a mapping", response["error"]["message"])

    def test_output_unknown_id(self) -> None:
        response = self.rank_with("return {'a': 1.0, 'zzz': 2.0}")
        self.assertEqual(response["stage"], "output")
        self.assertIn("not a candidate", response["error"]["message"])

    def test_output_non_numeric_bool_and_non_finite(self) -> None:
        self.assertIn("not a number", self.rank_with("return {'a': 'high'}")["error"]["message"])
        self.agent.close(); self.agent = AgentProcess(self.work + "b")
        self.assertIn("not a number", self.rank_with("return {'a': True}")["error"]["message"])
        self.agent.close(); self.agent = AgentProcess(self.work + "c")
        self.assertIn("not finite", self.rank_with("return {'a': float('nan')}")["error"]["message"])
        self.agent.close(); self.agent = AgentProcess(self.work + "d")
        self.assertIn("not finite", self.rank_with("return {'a': math.inf}")["error"]["message"])

    def test_output_accepts_items_protocol_and_int_scores(self) -> None:
        body = """
            class SeriesLike:
                def items(self):
                    return [('a', 3), ('b', 1.5)]
            return SeriesLike()
        """
        response = self.rank_with(body)
        self.assertTrue(response["ok"], response)
        self.assertEqual(response["scores"], {"a": 3.0, "b": 1.5})

    def test_subset_means_filtering(self) -> None:
        response = self.rank_with("return {'b': 0.5}")
        self.assertEqual(response["scores"], {"b": 0.5})

    def test_print_capture_is_bounded(self) -> None:
        response = self.rank_with("print('x' * 40000)\nreturn {'a': 1}")
        self.assertTrue(response["ok"])
        self.assertLessEqual(len(response["output"]), 16 * 1024 + 80)
        self.assertIn("[output truncated:", response["output"])

    def test_stderr_and_stdout_capture(self) -> None:
        response = self.rank_with("print('to stdout'); print('to stderr', file=sys.stderr)\nreturn {}")
        self.assertIn("to stdout", response["output"])
        self.assertIn("to stderr", response["output"])

    def test_fd_level_stdout_does_not_corrupt_protocol(self) -> None:
        body = """
            os.write(1, b'{"ok": true, "forged": 1}\\n')
            try:
                sys.stdout.fileno()
            except Exception as error:
                print('fileno blocked:', type(error).__name__)
            assert sys.stdin.read() == ''
            return {'a': 1}
        """
        response = self.rank_with(body)
        self.assertTrue(response["ok"], response)
        self.assertNotIn("forged", response)
        self.assertIn("fileno blocked: UnsupportedOperation", response["output"])
        self.assertEqual(response["scores"], {"a": 1.0})

    def test_sys_exit_inside_rank_is_a_project_error(self) -> None:
        response = self.rank_with("sys.exit(7)")
        self.assertEqual((response["ok"], response["stage"]), (False, "rank"))
        self.assertEqual(response["error"]["type"], "SystemExit")
        # The agent keeps serving.
        self.assertTrue(self.agent.call({"op": "ping"})["ok"])

    def test_chained_cause_is_mentioned(self) -> None:
        body = """
            try:
                {}['k']
            except KeyError as error:
                raise RuntimeError('wrapped') from error
        """
        response = self.rank_with(body)
        self.assertIn("caused by KeyError", response["error"]["message"])


class ProtocolTests(AgentTestCase):
    def test_unknown_op_and_invalid_json(self) -> None:
        response = self.agent.call({"op": "explode"})
        self.assertEqual((response["ok"], response["stage"]), (False, "protocol"))
        self.agent.process.stdin.write(b"not json\n")
        self.agent.process.stdin.flush()
        response = self.agent.read()
        self.assertEqual(response["stage"], "protocol")
        self.assertIn("invalid request", response["error"]["message"])
        self.assertTrue(self.agent.call({"op": "ping"})["ok"])

    def test_blank_lines_are_ignored(self) -> None:
        self.agent.process.stdin.write(b"\n\n")
        self.agent.process.stdin.flush()
        self.assertTrue(self.agent.call({"op": "ping"})["ok"])

    def test_oversized_line_terminates_the_agent(self) -> None:
        import agent.agent as agent_module  # noqa: WPS433 - local import for the constant

        self.agent.process.stdin.write(b"x" * (agent_module.MAX_REQUEST_BYTES + 2))
        self.agent.process.stdin.flush()
        response = self.agent.read()
        self.assertEqual(response["stage"], "protocol")
        self.assertIn("exceeds", response["error"]["message"])
        self.assertEqual(self.agent.close(), 3)


class DescribeErrorTests(unittest.TestCase):
    def test_only_project_frames(self) -> None:
        sys.path.insert(0, SANDBOX_DIR)
        try:
            from agent.agent import describe_error
        finally:
            sys.path.pop(0)
        try:
            raise ValueError("boom")
        except ValueError as error:
            detail = describe_error(error, "/nonexistent/work")
        self.assertEqual(detail["type"], "ValueError")
        self.assertEqual(detail["message"], "ValueError: boom")
        self.assertEqual(detail["traceback"], "ValueError: boom")
        self.assertIsNone(detail["location"])


if __name__ == "__main__":
    unittest.main()
