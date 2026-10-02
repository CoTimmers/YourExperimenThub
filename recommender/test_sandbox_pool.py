"""The pre-started sandbox worker pool (sandbox_pool.py): isolation between
tasks that share a worker, recycling, timeouts and recovery.

Every researcher task runs in a single-use fork of a template worker that
never runs researcher code, so a task can never observe what an earlier task
did to module state, numpy globals or RNG state — even on the same worker.
"""

from __future__ import annotations

import os
import signal
import subprocess
import threading
import time
import unittest

import numpy as np

import research_pipeline
from research_pipeline import (
    THREAD_CAP_ENV_VARS,
    configure_sandbox_pool,
    evaluate_filter_batch,
    sandbox_pool,
    shutdown_sandbox_pool,
)
from sandbox_pool import SandboxWorkerPool

TASK_A_MUTATES_GLOBALS = """import numpy as np
import random
import json

def pre_filter(candidate, context):
    np.typecodes["Character"] = "LEAKED"
    np.seterr(all="raise")
    np.set_printoptions(precision=2)
    np.random.seed(12345)
    random.seed(12345)
    return True
"""

TASK_B_OBSERVES = """import numpy as np
import random

def score_candidate(candidate, context):
    probe = candidate["probe"]
    if probe == "typecodes":
        return 1.0 if np.typecodes["Character"] == "LEAKED" else 0.0
    if probe == "seterr":
        return 1.0 if np.geterr()["divide"] == "raise" else 0.0
    if probe == "printoptions":
        return float(np.get_printoptions()["precision"])
    if probe == "numpy_random":
        return float(np.random.random())
    return float(random.random())
"""

PROBES = ["typecodes", "seterr", "printoptions", "numpy_random", "stdlib_random"]


def child_pids(pid: int) -> list[int]:
    completed = subprocess.run(["ps", "-o", "pid=", "--ppid", str(pid)], capture_output=True, text=True, check=False)
    return [int(line) for line in completed.stdout.split()]


def sleeping_runner(task):
    time.sleep(float(task["seconds"]))
    return b'{"results":[]}'


def echo_runner(_task):
    return b'{"results":[]}'


def exiting_runner(_task):
    os._exit(3)


def _linger(seconds: float = 30.0) -> None:
    """Body of a leftover descendant: outlive the task, never return."""
    try:
        time.sleep(seconds)
    finally:
        os._exit(0)


def forking_runner(task):
    """Stand-in for researcher code that escaped the language guard: it leaves
    descendants behind and reports their pids (or why it could not)."""
    import json

    mode = task.get("mode", "plain")
    if mode == "thread":
        try:
            threading.Thread(target=time.sleep, args=(30,), daemon=True).start()
        except RuntimeError as error:
            return json.dumps({"threadError": str(error)}).encode()
        return json.dumps({"threadStarted": True}).encode()
    try:
        if mode == "plain":
            pid = os.fork()
            if pid == 0:
                _linger()
            pids = [pid]
        elif mode == "escape":
            # Leaves the task's process group AND session.
            pid = os.fork()
            if pid == 0:
                os.setsid()
                _linger()
            pids = [pid]
        elif mode == "daemon":
            # Classic double fork: the intermediate exits at once, so the
            # grandchild is orphaned in a session of its own.
            read_fd, write_fd = os.pipe()
            pid = os.fork()
            if pid == 0:
                os.setsid()
                grandchild = os.fork()
                if grandchild == 0:
                    _linger()
                os.write(write_fd, str(grandchild).encode())
                os._exit(0)
            os.close(write_fd)
            grandchild = int(os.read(read_fd, 32).decode())
            os.waitpid(pid, 0)
            pids = [grandchild]
        else:
            raise ValueError(mode)
    except OSError as error:
        return json.dumps({"forkErrno": error.errno}).encode()
    if task.get("marker"):
        with open(task["marker"], "w", encoding="ascii") as handle:
            handle.write(" ".join(str(pid) for pid in pids))
    if task.get("then_sleep"):
        time.sleep(float(task["then_sleep"]))
    return json.dumps({"pids": pids}).encode()


def inventory_runner(_task):
    import json
    import resource

    fds = {}
    for name in os.listdir("/proc/self/fd"):
        try:
            fds[name] = os.readlink(f"/proc/self/fd/{name}")
        except OSError:
            pass  # the descriptor of the listing itself
    with open("/proc/self/status", encoding="ascii") as handle:
        status = dict(line.rstrip("\n").split(":\t", 1) for line in handle if ":\t" in line)
    return json.dumps({
        "pid": os.getpid(), "pgid": os.getpgid(0), "sid": os.getsid(0), "fds": fds,
        "noNewPrivs": status.get("NoNewPrivs"), "nproc": list(resource.getrlimit(resource.RLIMIT_NPROC)),
    }).encode()


def process_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


class SingleWorkerTestCase(unittest.TestCase):
    """The module-wide pool reduced to ONE template worker, so consecutive
    tasks provably share it."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.pool = configure_sandbox_pool(1)

    @classmethod
    def tearDownClass(cls) -> None:
        shutdown_sandbox_pool()


class CrossTaskIsolationTests(SingleWorkerTestCase):
    def test_a_task_never_observes_state_left_by_an_earlier_task_on_the_same_worker(self):
        (worker,) = self.pool.idle_pids()
        first = evaluate_filter_batch("pre", TASK_A_MUTATES_GLOBALS, [({}, {})])
        self.assertIsNone(first.error, first.error)
        self.assertEqual(first.results, [{"value": True}])
        second = evaluate_filter_batch("algorithm", TASK_B_OBSERVES, [({"probe": probe}, {}) for probe in PROBES])
        self.assertIsNone(second.error, second.error)
        values = dict(zip(PROBES, (row["value"] for row in second.results)))
        self.assertEqual(self.pool.idle_pids(), [worker], "both tasks must have used the same worker")

        self.assertEqual(values["typecodes"], 0.0, "numpy.typecodes mutation leaked")
        self.assertEqual(values["seterr"], 0.0, "numpy.seterr leaked")
        self.assertEqual(values["printoptions"], float(np.get_printoptions()["precision"]), "print options leaked")
        # The seeded sequences of task A must not continue in task B.
        np.random.seed(12345)
        import random as stdlib_random

        stdlib_random.seed(12345)
        self.assertNotEqual(values["numpy_random"], float(np.random.random()))
        self.assertNotEqual(values["stdlib_random"], stdlib_random.random())

    def test_module_level_state_is_fresh_for_every_task(self):
        source = (
            "CACHE = {}\n"
            "def score_candidate(candidate, context):\n"
            "    CACHE['n'] = CACHE.get('n', 0) + 1\n"
            "    return float(CACHE['n'])\n"
        )
        for _ in range(3):
            result = evaluate_filter_batch("algorithm", source, [({}, {}), ({}, {})])
            # Shared across the rows of one task, never across tasks.
            self.assertEqual(result.results, [{"value": 1.0}, {"value": 2.0}])

    def test_every_task_gets_fresh_randomness(self):
        source = "import numpy as np\nimport random\ndef score_candidate(candidate, context):\n    return float(np.random.random()) + random.random()\n"
        draws = {evaluate_filter_batch("algorithm", source, [({}, {})]).results[0]["value"] for _ in range(4)}
        self.assertEqual(len(draws), 4, "task processes forked from one worker must not share RNG state")

    def test_task_processes_are_single_use_and_the_worker_stays_pristine(self):
        (worker,) = self.pool.idle_pids()
        bomb = "def pre_filter(candidate, context):\n    while True:\n        pass\n    return True\n"
        started = time.monotonic()
        result = evaluate_filter_batch("pre", bomb, [({}, {})], timeout_seconds=1.0)
        self.assertLess(time.monotonic() - started, 4.0)
        self.assertRegex(result.error or "", r"(?i)(limit|budget)")
        # The looping task process is gone, the worker was not replaced and serves the next task.
        self.assertEqual(child_pids(worker), [])
        self.assertEqual(self.pool.idle_pids(), [worker])
        self.assertEqual(evaluate_filter_batch("pre", "def pre_filter(candidate, context):\n    return True\n",
                                               [({}, {})]).results, [{"value": True}])


class PoolLifecycleTests(unittest.TestCase):
    def make_pool(self, runner: str = "echo_runner", **overrides) -> SandboxWorkerPool:
        options = {"preload": (), "max_tasks": 100, "max_rss_mb": 1024.0, "max_report_bytes": 1024 * 1024}
        options.update(overrides)
        pool = SandboxWorkerPool(1, runner_module=__name__, runner_name=runner, thread_cap_env=THREAD_CAP_ENV_VARS,
                                 **options)
        pool.start(wait=True)
        self.addCleanup(pool.close)
        return pool

    def run_task(self, pool: SandboxWorkerPool, task=None, budget: float = 5.0):
        return pool.run(task or {}, budget_seconds=budget, grace_seconds=0.2, acquire_timeout=10.0)

    def wait_for_idle(self, pool: SandboxWorkerPool) -> list[int]:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            pids = pool.idle_pids()
            if pids:
                return pids
            time.sleep(0.05)
        self.fail("no idle worker")

    def test_worker_is_recycled_after_max_tasks(self):
        pool = self.make_pool(max_tasks=2)
        (first,) = pool.idle_pids()
        self.assertEqual(self.run_task(pool).report, b'{"results":[]}')
        self.assertEqual(pool.idle_pids(), [first])
        self.run_task(pool)
        (second,) = self.wait_for_idle(pool)
        self.assertNotEqual(second, first)
        self.assertEqual(pool.stats()["recycled"], 1)
        with self.assertRaises(ProcessLookupError):
            os.kill(first, 0)

    def test_worker_is_recycled_when_its_memory_grows(self):
        # Checked after every task: a worker whose resident set is above the
        # cap (here: any, the cap is below an interpreter's baseline) is
        # replaced before it serves another task.
        pool = self.make_pool(max_rss_mb=1.0)
        (first,) = pool.idle_pids()
        self.assertEqual(self.run_task(pool).report, b'{"results":[]}')
        (second,) = self.wait_for_idle(pool)
        self.assertNotEqual(second, first)
        self.assertEqual(pool.stats()["recycled"], 1)

    def test_timeout_kills_only_the_task_process(self):
        pool = self.make_pool("sleeping_runner")
        (worker,) = pool.idle_pids()
        started = time.monotonic()
        outcome = self.run_task(pool, {"seconds": 30}, budget=0.5)
        self.assertTrue(outcome.timed_out)
        self.assertLess(time.monotonic() - started, 3.0)
        self.assertEqual(child_pids(worker), [])
        self.assertEqual(pool.idle_pids(), [worker])

    def test_unresponsive_worker_is_killed_and_replaced(self):
        pool = self.make_pool("sleeping_runner")
        (worker,) = pool.idle_pids()
        stopper = threading.Timer(0.2, lambda: os.kill(worker, signal.SIGSTOP))
        stopper.start()
        started = time.monotonic()
        outcome = self.run_task(pool, {"seconds": 30}, budget=0.5)
        stopper.join()
        self.assertTrue(outcome.timed_out)
        self.assertLess(time.monotonic() - started, 6.0)
        (replacement,) = self.wait_for_idle(pool)
        self.assertNotEqual(replacement, worker)
        with self.assertRaises(ProcessLookupError):
            os.kill(worker, 0)

    def test_worker_killed_while_idle_is_replaced_transparently(self):
        pool = self.make_pool()
        (worker,) = pool.idle_pids()
        os.kill(worker, signal.SIGKILL)
        time.sleep(0.2)
        outcome = self.run_task(pool)
        self.assertEqual(outcome.report, b'{"results":[]}')
        self.assertNotEqual(outcome.worker_pid, worker)

    def test_task_that_exits_without_a_report(self):
        pool = self.make_pool("exiting_runner")
        outcome = self.run_task(pool)
        self.assertIsNone(outcome.report)
        self.assertEqual(outcome.exit_code, 3)
        self.assertIn("exit code 3", research_pipeline._outcome_to_result(outcome, "pre", 1, 5.0).error)

    def test_a_pool_whose_workers_cannot_start_does_not_block_startup(self):
        pool = SandboxWorkerPool(1, runner_module="no_such_runner_module", runner_name="run", preload=(),
                                 thread_cap_env=THREAD_CAP_ENV_VARS, max_report_bytes=1024, max_tasks=10,
                                 max_rss_mb=1024.0)
        self.addCleanup(pool.close)
        started = time.monotonic()
        pool.start(wait=True)  # returns after the first (failed) attempt; retries continue in the background
        self.assertLess(time.monotonic() - started, 30.0)
        self.assertIn("no_such_runner_module", pool.stats()["lastSpawnError"])
        outcome = pool.run({}, budget_seconds=0.5, grace_seconds=0.1, acquire_timeout=0.2)
        self.assertIn("No sandbox worker became available", outcome.error)
        self.assertIn("no_such_runner_module", outcome.error)

    def test_no_new_privs_is_inherited_by_the_workers(self):
        import subprocess
        import sys

        # A separate interpreter: the flag is irreversible for the process
        # that sets it.
        code = (
            "import sandbox_pool, research_pipeline\n"
            "assert sandbox_pool.set_no_new_privs()\n"
            "pool = sandbox_pool.SandboxWorkerPool(1, runner_module='test_sandbox_pool', runner_name='echo_runner',"
            " preload=(), thread_cap_env=research_pipeline.THREAD_CAP_ENV_VARS, max_report_bytes=1024, max_tasks=10,"
            " max_rss_mb=1024.0)\n"
            "pool.start(wait=True)\n"
            "(worker,) = pool.idle_pids()\n"
            "status = open(f'/proc/{worker}/status').read()\n"
            "pool.close()\n"
            "print([line.split()[1] for line in status.splitlines() if line.startswith('NoNewPrivs')][0])\n"
        )
        completed = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60,
                                   cwd=os.path.dirname(os.path.abspath(__file__)))
        self.assertEqual(completed.stdout.strip(), "1", completed.stderr)

    def test_workers_are_single_threaded_and_not_dumpable(self):
        pool = self.make_pool(preload=("numpy",))
        (worker,) = pool.idle_pids()
        with open(f"/proc/{worker}/status", encoding="ascii") as handle:
            status = handle.read()
        self.assertIn("Threads:\t1\n", status)
        with self.assertRaises(PermissionError):
            with open(f"/proc/{worker}/environ", "rb") as handle:
                handle.read()


class TaskContainmentTests(unittest.TestCase):
    """REVIEW-2 C-1: a task that escaped the language guard must not leave
    processes behind. The task process runs with RLIMIT_NPROC=1 (no new
    process or thread at all for a non-root user), in its own session, and
    its whole process group plus every orphaned descendant (the template is
    a child subreaper) is killed and reaped before the task's outcome is
    returned — on completion, timeout and error alike."""

    def make_pool(self, runner: str, **overrides) -> SandboxWorkerPool:
        options = {"preload": (), "max_tasks": 100, "max_rss_mb": 1024.0, "max_report_bytes": 1024 * 1024}
        options.update(overrides)
        pool = SandboxWorkerPool(1, runner_module=__name__, runner_name=runner, thread_cap_env=THREAD_CAP_ENV_VARS,
                                 **options)
        pool.start(wait=True)
        self.addCleanup(pool.close)
        return pool

    def run_task(self, pool: SandboxWorkerPool, task, budget: float = 5.0):
        return pool.run(task, budget_seconds=budget, grace_seconds=0.2, acquire_timeout=10.0)

    @unittest.skipIf(os.geteuid() == 0, "RLIMIT_NPROC is not enforced for root")
    def test_a_task_can_neither_fork_nor_start_a_thread(self):
        import errno
        import json

        pool = self.make_pool("forking_runner")
        for mode in ("plain", "escape", "daemon"):
            outcome = self.run_task(pool, {"mode": mode})
            self.assertEqual(json.loads(outcome.report), {"forkErrno": errno.EAGAIN}, mode)
        outcome = self.run_task(pool, {"mode": "thread"})
        self.assertIn("threadError", json.loads(outcome.report))

    def test_the_task_process_is_confined(self):
        import json

        pool = self.make_pool("inventory_runner")
        (worker,) = pool.idle_pids()
        report = json.loads(self.run_task(pool, {}).report)
        self.assertEqual(report["pgid"], report["pid"], "own process group")
        self.assertEqual(report["sid"], report["pid"], "own session")
        self.assertNotEqual(report["sid"], os.getsid(worker))
        self.assertEqual(report["noNewPrivs"], "1")
        self.assertEqual(report["nproc"], [1, 1])
        # Only stdio (all /dev/null) and the report pipe: nothing inherited
        # from the template (broker channel, resource tracker, ...).
        self.assertEqual({report["fds"][fd] for fd in ("0", "1", "2")}, {"/dev/null"})
        extra = {fd: target for fd, target in report["fds"].items() if fd not in ("0", "1", "2")}
        self.assertEqual(len(extra), 1, extra)
        self.assertTrue(next(iter(extra.values())).startswith("pipe:"), extra)

    def test_descendants_are_dead_when_the_task_returns(self):
        import json

        # task_nproc_limit=None: what a root-run pool (RLIMIT_NPROC is not
        # enforced for root) or a kernel ignoring it would allow.
        pool = self.make_pool("forking_runner", task_nproc_limit=None)
        (worker,) = pool.idle_pids()
        for mode in ("plain", "escape", "daemon"):
            started = time.monotonic()
            outcome = self.run_task(pool, {"mode": mode}, budget=5.0)
            # The descendant keeps the report pipe open: the task's exit, not
            # EOF, ends the wait.
            self.assertFalse(outcome.timed_out, mode)
            self.assertLess(time.monotonic() - started, 3.0, mode)
            pids = json.loads(outcome.report)["pids"]
            for pid in pids:
                self.assertFalse(process_alive(pid), f"{mode}: descendant {pid} survived its task")
            self.assertEqual(child_pids(worker), [], mode)
            self.assertEqual(pool.idle_pids(), [worker], "the template itself is kept")
        self.assertEqual(json.loads(self.run_task(pool, {"mode": "thread"}).report), {"threadStarted": True})

    def test_descendants_die_with_a_task_that_times_out(self):
        import tempfile

        pool = self.make_pool("forking_runner", task_nproc_limit=None)
        (worker,) = pool.idle_pids()
        with tempfile.TemporaryDirectory() as directory:
            marker = os.path.join(directory, "pids")
            outcome = self.run_task(pool, {"mode": "escape", "then_sleep": 30, "marker": marker}, budget=0.5)
            self.assertTrue(outcome.timed_out)
            with open(marker, encoding="ascii") as handle:
                pids = [int(pid) for pid in handle.read().split()]
        self.assertTrue(pids)
        # Whatever the task left behind is gone before run() returned.
        for pid in pids:
            self.assertFalse(process_alive(pid), f"descendant {pid} survived its timed-out task")
        self.assertEqual(child_pids(worker), [])
        self.assertEqual(pool.idle_pids(), [worker])

    def test_a_task_dies_with_its_template(self):
        pool = self.make_pool("sleeping_runner")
        (worker,) = pool.idle_pids()
        tasks: list[int] = []

        def stop_worker() -> None:
            deadline = time.monotonic() + 5
            while not tasks and time.monotonic() < deadline:
                tasks.extend(child_pids(worker))
                time.sleep(0.02)
            os.kill(worker, signal.SIGSTOP)

        stopper = threading.Thread(target=stop_worker)
        stopper.start()
        outcome = self.run_task(pool, {"seconds": 30}, budget=0.5)
        stopper.join()
        self.assertTrue(outcome.timed_out)
        self.assertTrue(tasks)
        deadline = time.monotonic() + 5
        while any(process_alive(pid) for pid in tasks) and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertFalse(any(process_alive(pid) for pid in tasks), "the task process outlived its template")


class PoolThroughputTests(unittest.TestCase):
    def test_concurrent_stages_share_the_pool_and_are_fast(self):
        pool = sandbox_pool()
        source = "import numpy as np\ndef score_candidate(candidate, context):\n    return float(np.sum(np.arange(candidate['n'])))\n"
        evaluate_filter_batch("algorithm", source, [({"n": 3}, {})])  # warm
        results: list = []

        def run() -> None:
            results.append(evaluate_filter_batch("algorithm", source, [({"n": 4}, {})] * 50))

        started = time.monotonic()
        threads = [threading.Thread(target=run) for _ in range(pool.size * 4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        elapsed = time.monotonic() - started
        self.assertTrue(all(result.error is None and result.results[0] == {"value": 6.0} for result in results))
        # A spawned interpreter per stage took >= 0.3 s each; forks of a warm
        # worker take a few milliseconds.
        self.assertLess(elapsed / len(threads), 0.2)


class CloseFdsTests(unittest.TestCase):
    """REVIEW-2A nit: the task process closes the descriptors actually open
    (from /proc/self/fd), never one close() per number up to RLIMIT_NOFILE."""

    def test_closes_listed_descriptors_only_and_keeps_the_report_pipe(self):
        import sandbox_pool

        if sandbox_pool._open_fds() is None:
            self.skipTest("no /proc/self/fd")
        read_fd, write_fd = os.pipe()
        pid = os.fork()
        if pid == 0:  # pragma: no cover - child
            try:
                high = os.dup2(read_fd, 900)
                os.closerange = lambda *_args: os._exit(3)  # the numeric range is never walked
                sandbox_pool._close_fds_except(write_fd)
                remaining = sandbox_pool._open_fds() or []
                # The listing's own directory descriptor is the one extra entry.
                extra = [fd for fd in remaining if fd > 2 and fd != write_fd]
                ok = high not in remaining and write_fd in remaining and len(extra) <= 1
                os.write(write_fd, b"ok" if ok else repr(remaining).encode())
                os._exit(0)
            except BaseException:
                os._exit(4)
        os.close(write_fd)
        _, status = os.waitpid(pid, 0)
        report = os.read(read_fd, 4096)
        os.close(read_fd)
        self.assertEqual(os.WEXITSTATUS(status), 0)
        self.assertEqual(report, b"ok")


if __name__ == "__main__":
    unittest.main()
