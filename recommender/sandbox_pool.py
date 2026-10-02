"""Pre-started sandbox workers for researcher quick functions.

Spawning a fresh interpreter (and importing numpy) for every custom stage cost
~300 ms per request. Instead the broker keeps a small pool of **template
workers**: spawned once (after the broker scrubbed its environment), with the
BLAS thread caps set and numpy plus every allowlisted module already imported.
A template never runs researcher code. For each task it ``fork()``s a
**single-use task process** that validates, sets its resource limits, runs the
stage and writes one bounded JSON report to a pipe; the template forwards the
report (opaque bytes) and reaps the child. So every task starts from the same
pristine memory image — no module state, numpy global, RNG state, cache or
leaked object of an earlier task can be observed — while the spawn and import
cost is paid once per template instead of once per stage.

Why fork per task instead of running several tasks in one interpreter:
researcher code can mutate state that outlives it inside a process (a
subscript assignment into ``numpy.typecodes``, ``numpy.seterr``, the global
``random``/``numpy.random`` state, ...). No reset list can enumerate that
state soundly; a fresh copy of an untouched template needs no list.

Containment of a task process (it runs researcher code, so it is treated as
hostile once the language guard is assumed escaped):

- ``RLIMIT_NPROC`` = ``task_nproc_limit`` (1): the limit counts every process
  and thread of the real uid, and the broker, the templates and the task
  already exceed it, so any ``fork()``/``clone()`` — a thread included —
  fails with EAGAIN. It is set in the task only (rlimits are per process and
  checked against the forking process), so the pool itself is unaffected.
  Root is exempt from it; that case is covered by the next point.
- its own session and process group (``setsid``), killed as a group
  (``killpg``) when the task ends — completion, timeout, oversized report or
  error alike — and the template is a *child subreaper*: descendants that
  left the group (``setsid``, double fork) are re-parented to it when their
  parent dies, and it kills and reaps them before answering. No descendant
  outlives its task.
- ``PR_SET_PDEATHSIG`` (killed with its template), ``PR_SET_NO_NEW_PRIVS``,
  stdio on /dev/null and no inherited descriptor but its report pipe.

Recycling: the task process is always discarded (see above). A template is
replaced (killed with its process group, a new one spawned in the background)
after ``max_tasks`` tasks, when its resident memory exceeds ``max_rss_mb``,
when a task's descendants could not all be killed, and on any template-level
failure: no answer within the backstop deadline, a malformed header, a broken
pipe or an unexpected exit.

IPC: broker -> template carries the task as a pickle (the broker is the
trusted side; the template never executes researcher code). template ->
broker carries a small JSON header and the child's raw report bytes, which
the broker only ever decodes as bounded JSON (``recv_bytes(maxlength)``) —
nothing produced by researcher code is unpickled by the broker.
"""

from __future__ import annotations

from dataclasses import dataclass
import importlib
import json
import math
import multiprocessing
from multiprocessing.connection import Connection
import os
import pickle
import select
import signal
import threading
import time
from typing import Any, Callable, Sequence

HEADER_MAX_BYTES = 4096
# Extra wall time the broker grants a template beyond the task deadline
# before it declares the template unresponsive (kill + replace).
TEMPLATE_BACKSTOP_SECONDS = 2.0
TEMPLATE_SPAWN_TIMEOUT_SECONDS = 60.0
REAP_GRACE_SECONDS = 1.0
# RLIMIT_NPROC of a task process: 1 = no new process or thread (see the
# module docstring for why no other value has a deterministic meaning).
DEFAULT_TASK_NPROC_LIMIT = 1
# How long a template keeps killing descendants of a finished task (each
# round kills every child and its process group; orphans come back to the
# subreaper template). Only a root task that forks faster than it is killed
# can exhaust it; the template is then recycled.
DESCENDANT_SWEEP_SECONDS = 1.0

PR_SET_PDEATHSIG = 1
PR_SET_DUMPABLE = 4
PR_SET_CHILD_SUBREAPER = 36
PR_SET_NO_NEW_PRIVS = 38


@dataclass(frozen=True)
class TaskOutcome:
    """What happened to one task. ``report`` holds the child's raw bytes
    (to be decoded as bounded JSON by the caller) when it exited normally."""

    report: bytes | None = None
    timed_out: bool = False
    oversized: bool = False
    exit_code: int | None = None
    signal: int | None = None
    error: str | None = None
    worker_pid: int | None = None
    # Processes the task left behind that the template had to kill (0 unless
    # the language guard was escaped and RLIMIT_NPROC did not apply).
    descendants_killed: int = 0


# --- template side (runs in the spawned worker process) -----------------------------

_LIBC: Any = None


def _prctl(option: int, value: int) -> bool:
    """prctl(option, value); False when unavailable or refused (not Linux)."""
    global _LIBC
    try:
        if _LIBC is None:
            import ctypes

            _LIBC = ctypes.CDLL(None, use_errno=True)
        return _LIBC.prctl(option, value, 0, 0, 0) == 0
    except Exception:  # noqa: BLE001 - not Linux / no libc: nothing to harden
        return False


def make_process_non_dumpable() -> None:
    """PR_SET_DUMPABLE=0: processes of the same uid (a task child that
    escaped the language guard) can neither ptrace-attach to this process nor
    read its /proc/<pid>/mem. Best effort; Linux only."""
    _prctl(PR_SET_DUMPABLE, 0)


def set_no_new_privs() -> bool:
    """PR_SET_NO_NEW_PRIVS=1 for this process and everything it starts: no
    execve() can gain privileges (setuid/setgid binaries, file capabilities).
    The container sets it too (security_opt no-new-privileges); this covers a
    bare-metal or development run. Best effort; Linux only."""
    return _prctl(PR_SET_NO_NEW_PRIVS, 1)


def os_thread_count() -> int | None:
    try:
        with open("/proc/self/status", encoding="ascii") as handle:
            for line in handle:
                if line.startswith("Threads:"):
                    return int(line.split()[1])
    except (OSError, ValueError):
        return None
    return None


def _write_all(fd: int, data: bytes) -> None:
    view = memoryview(data)
    while view:
        written = os.write(fd, view)
        view = view[written:]


def _confine_task_process(template_pid: int, write_fd: int, nproc_limit: int | None) -> None:
    """Runs first in a fresh task process, before any researcher code (see
    the module docstring). Raises when a limit cannot be applied: the task
    then fails closed without running."""
    # Own session + process group: killpg(pid) reaches every descendant that
    # does not leave it, and nothing can join the template's or broker's
    # group from another session.
    os.setsid()
    # Killed with its template, whoever kills the template.
    _prctl(PR_SET_PDEATHSIG, signal.SIGKILL)
    if os.getppid() != template_pid:
        os._exit(71)  # the template died before the line above
    _prctl(PR_SET_NO_NEW_PRIVS, 1)
    # stdio on /dev/null; no descriptor but the report pipe survives (the
    # template's broker channel and the resource tracker's pipe included).
    devnull = os.open(os.devnull, os.O_RDWR)
    for target in (0, 1, 2):
        if devnull != target:
            os.dup2(devnull, target)
    if devnull > 2 and devnull != write_fd:
        os.close(devnull)
    _close_fds_except(write_fd)
    if nproc_limit is not None:
        import resource

        resource.setrlimit(resource.RLIMIT_NPROC, (nproc_limit, nproc_limit))


def _open_fds() -> list[int] | None:
    """The descriptors open in this process (/proc/self/fd), or None."""
    try:
        names = os.listdir("/proc/self/fd")
    except OSError:
        return None
    return sorted(int(name) for name in names if name.isdigit())


def _close_fds_except(keep: int) -> None:
    """Close every descriptor above 2 but ``keep``. The descriptors actually
    open are listed from /proc/self/fd, so the cost never depends on
    RLIMIT_NOFILE (os.closerange falls back to one close() per number when a
    seccomp profile denies close_range(2): up to a million calls); only
    without /proc is the numeric range closed."""
    listed = _open_fds()
    if listed is None:
        os.closerange(3, keep)
        os.closerange(keep + 1, _max_fd())
        return
    for fd in listed:
        if fd > 2 and fd != keep:
            try:
                os.close(fd)
            except OSError:
                pass  # the listing's own descriptor, already closed


def _max_fd() -> int:
    """Upper bound (exclusive) of the open descriptors: the template never
    lowered its RLIMIT_NOFILE, so none is above the soft limit."""
    try:
        import resource

        soft, _hard = resource.getrlimit(resource.RLIMIT_NOFILE)
        return int(soft) if soft != resource.RLIM_INFINITY and soft > 0 else 1 << 20
    except (ImportError, OSError, ValueError):  # pragma: no cover - not Linux
        return 1 << 16


def _run_child(conn: Connection, read_fd: int, write_fd: int, runner: Callable[[Any], bytes], task: Any,
               template_pid: int, nproc_limit: int | None) -> None:
    """The single-use task process. Never returns."""
    code = 0
    try:
        os.close(read_fd)
        # The broker channel belongs to the template; the task process can
        # only ever talk through its own pipe.
        conn.close()
        _confine_task_process(template_pid, write_fd, nproc_limit)
        signal.signal(signal.SIGINT, signal.SIG_DFL)
        signal.signal(signal.SIGTERM, signal.SIG_DFL)
        _write_all(write_fd, runner(task))
    except BaseException:  # noqa: BLE001 - the broker sees "no report" and the exit code
        code = 70
    finally:
        os._exit(code)


def _reap(pid: int) -> tuple[int | None, int | None]:
    """(exit code, signal) of the task process; kills it if it lingers."""
    deadline = time.monotonic() + REAP_GRACE_SECONDS
    while True:
        try:
            waited, status = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            return None, None
        if waited == pid:
            if os.WIFSIGNALED(status):
                return None, os.WTERMSIG(status)
            return os.WEXITSTATUS(status), None
        if time.monotonic() >= deadline:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            deadline = math.inf
        time.sleep(0.002)


def _kill_group(pgid: int) -> None:
    """SIGKILL a task's process group — never the caller's own group."""
    if pgid <= 1 or pgid == os.getpgid(0):
        return
    try:
        os.killpg(pgid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def _child_pids() -> list[int]:
    """This (single-threaded) process's live children."""
    try:
        with open(f"/proc/self/task/{os.getpid()}/children", encoding="ascii") as handle:
            return [int(pid) for pid in handle.read().split()]
    except (OSError, ValueError):
        pass
    # Kernels without CONFIG_PROC_CHILDREN: scan /proc for our children.
    me = os.getpid()
    children: list[int] = []
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        try:
            with open(f"/proc/{name}/stat", encoding="ascii", errors="replace") as handle:
                fields = handle.read().rpartition(")")[2].split()
        except OSError:
            continue
        if len(fields) > 1 and fields[1] == str(me):
            children.append(int(name))
    return children


def _sweep_descendants() -> tuple[int, bool]:
    """Kill and reap every remaining child of this template: descendants of
    finished tasks re-parented to it (it is a child subreaper). Each child's
    process group dies with it, so a descendant cannot hide in a group of
    its own. Returns (killed, all gone). The template has no other children."""
    killed: set[int] = set()
    deadline = time.monotonic() + DESCENDANT_SWEEP_SECONDS
    own_session = os.getsid(0)
    while True:
        while True:  # reap whatever already exited
            try:
                waited, _status = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                return len(killed), True  # no child left at all
            if waited == 0:
                break
        if time.monotonic() > deadline:
            return len(killed), False
        for child in _child_pids():
            try:
                if os.getsid(child) != own_session:
                    _kill_group(os.getpgid(child))
                os.kill(child, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                continue
            killed.add(child)
        time.sleep(0.001)


def _open_pidfd(pid: int) -> int | None:
    try:
        return os.pidfd_open(pid)  # type: ignore[attr-defined]  # Linux >= 5.3
    except (AttributeError, OSError):
        return None


def _drain_available(read_fd: int, data: bytearray, max_report_bytes: int) -> bool:
    """Reads what is already in the pipe without blocking; True if oversized."""
    os.set_blocking(read_fd, False)
    while True:
        try:
            chunk = os.read(read_fd, 65536)
        except BlockingIOError:
            return False
        if not chunk:
            return False
        if len(data) + len(chunk) > max_report_bytes:
            return True
        data += chunk


def _collect(pid: int, read_fd: int, deadline_seconds: float, max_report_bytes: int) -> tuple[dict[str, Any], bytes]:
    """Reads the task's report, then kills the task's process group and every
    descendant, and reaps them all — on every path."""
    deadline = time.monotonic() + deadline_seconds
    data = bytearray()
    timed_out = oversized = False
    # The task's exit ends the wait even when a descendant it left behind
    # still holds the write end of the pipe (no EOF then).
    pidfd = _open_pidfd(pid)
    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                timed_out = True
                break
            watched = [read_fd] if pidfd is None else [read_fd, pidfd]
            ready, _, _ = select.select(watched, [], [], remaining)
            if not ready:
                timed_out = True
                break
            if read_fd in ready:
                chunk = os.read(read_fd, 65536)
                if not chunk:
                    break
                if len(data) + len(chunk) > max_report_bytes:
                    oversized = True
                    break
                data += chunk
                continue
            # The task process exited: everything it wrote is in the pipe.
            oversized = _drain_available(read_fd, data, max_report_bytes)
            break
    finally:
        os.close(read_fd)
        if pidfd is not None:
            os.close(pidfd)
    _kill_group(pid)
    try:
        os.kill(pid, signal.SIGKILL)  # in case it could not create its own group
    except ProcessLookupError:
        pass
    exit_code, signal_number = _reap(pid)
    killed, all_gone = _sweep_descendants()
    header = {"timedOut": timed_out, "oversized": oversized, "exitCode": exit_code, "signal": signal_number,
              "descendantsKilled": killed, "descendantsSurvived": not all_gone}
    return header, (b"" if timed_out or oversized else bytes(data))


def template_main(conn: Connection, runner_module: str, runner_name: str, preload: Sequence[str],
                  thread_cap_env: Sequence[str], max_report_bytes: int,
                  task_nproc_limit: int | None = DEFAULT_TASK_NPROC_LIMIT) -> None:
    """Entry point of a template worker (multiprocessing "spawn" target)."""
    try:
        os.setpgid(0, 0)  # own process group: the broker kills it as a group
    except OSError:
        pass
    # Orphaned descendants of a task come back to the template, which kills
    # and reaps them (_sweep_descendants).
    _prctl(PR_SET_CHILD_SUBREAPER, 1)
    signal.signal(signal.SIGINT, signal.SIG_IGN)  # the broker decides when templates stop
    for variable in thread_cap_env:
        os.environ[variable] = "1"
    try:
        runner = getattr(importlib.import_module(runner_module), runner_name)
        for module in preload:
            try:
                importlib.import_module(module)
            except ImportError:
                pass  # validation reports an allowlisted-but-missing package itself
        make_process_non_dumpable()
        threads = os_thread_count()
        if threads not in (None, 1):
            # fork() is only safe from a single-threaded process.
            raise RuntimeError(f"template worker has {threads} OS threads after preloading; refusing to fork")
    except BaseException as error:  # noqa: BLE001
        conn.send_bytes(json.dumps({"ready": False, "error": f"{type(error).__name__}: {error}"[:500]}).encode())
        return
    conn.send_bytes(json.dumps({"ready": True, "pid": os.getpid()}).encode())
    while True:
        try:
            raw = conn.recv_bytes()
        except (EOFError, OSError):
            os._exit(0)
        try:
            task = pickle.loads(raw)  # from the trusted broker only
            deadline_seconds = float(task.pop("__deadline__"))
        except Exception as error:  # noqa: BLE001
            conn.send_bytes(json.dumps({"error": f"bad task: {type(error).__name__}"}).encode())
            conn.send_bytes(b"")
            continue
        del raw
        read_fd, write_fd = os.pipe()
        template_pid = os.getpid()
        pid = os.fork()
        if pid == 0:
            _run_child(conn, read_fd, write_fd, runner, task, template_pid, task_nproc_limit)
        os.close(write_fd)
        del task
        header, report = _collect(pid, read_fd, deadline_seconds, max_report_bytes)
        conn.send_bytes(json.dumps(header).encode())
        conn.send_bytes(report)


# --- broker side ---------------------------------------------------------------------------


class _Template:
    def __init__(self, process: multiprocessing.process.BaseProcess, conn: Connection, pid: int):
        self.process = process
        self.conn = conn
        self.pid = pid
        self.tasks = 0

    def rss_mb(self) -> float | None:
        try:
            with open(f"/proc/{self.pid}/statm", encoding="ascii") as handle:
                resident_pages = int(handle.read().split()[1])
        except (OSError, ValueError, IndexError):
            return None
        return resident_pages * os.sysconf("SC_PAGE_SIZE") / (1024 * 1024)

    def kill(self) -> None:
        try:
            os.killpg(self.pid, signal.SIGKILL)  # template and its task process
        except (ProcessLookupError, PermissionError, OSError):
            pass
        try:
            self.process.kill()
        except (AttributeError, OSError, ValueError):
            pass
        try:
            self.conn.close()
        except OSError:
            pass
        self.process.join(timeout=5)


class SandboxWorkerPool:
    """A fixed number of template workers; ``run`` borrows one for one task."""

    def __init__(self, size: int, *, runner_module: str, runner_name: str, preload: Sequence[str],
                 thread_cap_env: Sequence[str], max_report_bytes: int, max_tasks: int, max_rss_mb: float,
                 task_nproc_limit: int | None = DEFAULT_TASK_NPROC_LIMIT,
                 log: Callable[..., None] | None = None):
        self.size = max(1, size)
        # RLIMIT_NPROC of every task process; None leaves it unset (tests of
        # the kill-the-group backstop, which is what protects a root run).
        self.task_nproc_limit = task_nproc_limit
        self.runner_module = runner_module
        self.runner_name = runner_name
        self.preload = tuple(preload)
        self.thread_cap_env = tuple(thread_cap_env)
        self.max_report_bytes = max_report_bytes
        self.max_tasks = max_tasks
        self.max_rss_mb = max_rss_mb
        self.log = log or (lambda *_args, **_kwargs: None)
        self._context = multiprocessing.get_context("spawn")
        self._idle: list[_Template] = []
        self._busy = 0
        self._spawning = 0
        self._cond = threading.Condition()
        self._closed = False
        self._started = False
        self.recycled = 0
        self.failures = 0
        self.tasks_served = 0
        self.last_spawn_error: str | None = None

    # -- lifecycle ------------------------------------------------------------------

    def start(self, *, wait: bool = True) -> None:
        """Spawns the templates. ``wait`` blocks until every template's FIRST
        attempt finished (ready or failed) — never on the retries, so a
        service whose workers cannot start still comes up and reports it
        (``stats()["lastSpawnError"]``, /readyz) while it keeps retrying."""
        with self._cond:
            if self._started:
                return
            self._started = True
            self._spawning = self.size
        attempts = [threading.Event() for _ in range(self.size)]
        for attempted in attempts:
            threading.Thread(target=self._spawn_one, args=(attempted,), name="sandbox-template-spawn",
                             daemon=True).start()
        if wait:
            for attempted in attempts:
                attempted.wait()

    def _spawn(self) -> _Template:
        parent_conn, child_conn = self._context.Pipe(duplex=True)
        process = self._context.Process(
            target=template_main,
            args=(child_conn, self.runner_module, self.runner_name, self.preload, self.thread_cap_env,
                  self.max_report_bytes, self.task_nproc_limit),
            daemon=True,
            name="sandbox-template",
        )
        process.start()
        child_conn.close()
        if not parent_conn.poll(TEMPLATE_SPAWN_TIMEOUT_SECONDS):
            process.kill()
            process.join(timeout=5)
            raise RuntimeError("the sandbox template worker did not become ready in time")
        hello = json.loads(parent_conn.recv_bytes(maxlength=HEADER_MAX_BYTES).decode("utf-8"))
        if not isinstance(hello, dict) or hello.get("ready") is not True or not isinstance(hello.get("pid"), int):
            process.kill()
            process.join(timeout=5)
            detail = hello.get("error") if isinstance(hello, dict) else None
            raise RuntimeError(f"the sandbox template worker failed to start: {detail or 'invalid hello'}")
        return _Template(process, parent_conn, process.pid or hello["pid"])

    def _spawn_one(self, attempted: threading.Event | None = None) -> None:
        """Spawns one template, retrying with backoff until it succeeds or
        the pool closes (a failing spawn never shrinks the pool for good).
        ``attempted`` is set once the first attempt is over."""
        delay = 1.0
        while True:
            template: _Template | None = None
            error: str | None = None
            try:
                template = self._spawn()
            except Exception as caught:  # noqa: BLE001
                error = str(caught)[:500]
            with self._cond:
                if template is not None or self._closed:
                    self._spawning -= 1
                if template is not None and not self._closed:
                    self._idle.append(template)
                    self.last_spawn_error = None
                    self._cond.notify_all()
                    if attempted is not None:
                        attempted.set()
                    return
                if error:
                    self.last_spawn_error = error
                self._cond.notify_all()
                closed = self._closed
            if attempted is not None:
                attempted.set()
                attempted = None
            if template is not None:  # closed meanwhile
                template.kill()
                return
            if closed:
                return
            self.log("sandbox_worker_spawn_failed", level="error", error=error, retryInSeconds=delay)
            time.sleep(delay)
            delay = min(30.0, delay * 2)

    def _replace(self, template: _Template, reason: str) -> None:
        self.recycled += 1
        self.log("sandbox_worker_recycled", reason=reason, pid=template.pid, tasks=template.tasks)
        template.kill()
        with self._cond:
            if self._closed:
                return
            self._spawning += 1
        threading.Thread(target=self._spawn_one, name="sandbox-template-respawn", daemon=True).start()

    def close(self) -> None:
        with self._cond:
            self._closed = True
            idle, self._idle = self._idle, []
            self._cond.notify_all()
        for template in idle:
            template.kill()

    # -- borrowing ----------------------------------------------------------------------

    def _acquire(self, timeout: float) -> _Template | None:
        deadline = time.monotonic() + max(0.0, timeout)
        with self._cond:
            while True:
                if self._closed:
                    return None
                if self._idle:
                    self._busy += 1
                    return self._idle.pop()
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return None
                self._cond.wait(remaining)

    def _release(self, template: _Template, reason: str | None) -> None:
        if reason is None and template.tasks >= self.max_tasks:
            reason = f"served {template.tasks} tasks"
        if reason is None:
            rss = template.rss_mb()
            if rss is not None and rss > self.max_rss_mb:
                reason = f"resident memory {rss:.0f} MB > {self.max_rss_mb:g} MB"
        with self._cond:
            self._busy -= 1
            if reason is None and not self._closed:
                self._idle.append(template)
                self._cond.notify_all()
                return
        if self._closed:
            template.kill()
            return
        self._replace(template, reason or "closed")

    def run(self, task: dict[str, Any], *, budget_seconds: float, grace_seconds: float,
            acquire_timeout: float) -> TaskOutcome:
        """Runs ``task`` in a fresh fork of a template. The task process gets
        what is left of ``budget_seconds`` after waiting for a template, plus
        ``grace_seconds`` for its own setup. Never raises for worker
        conditions: the outcome says what happened."""
        if not self._started:
            self.start(wait=False)
        started = time.monotonic()
        for attempt in (1, 2):
            template = self._acquire(acquire_timeout)
            if template is None:
                detail = f" ({self.last_spawn_error})" if self.last_spawn_error else ""
                return TaskOutcome(error=f"No sandbox worker became available in time{detail}.")
            remaining = budget_seconds - (time.monotonic() - started)
            if remaining <= 0:
                self._release(template, None)
                return TaskOutcome(timed_out=True)
            deadline_seconds = remaining + grace_seconds
            payload = pickle.dumps({**task, "__deadline__": deadline_seconds}, protocol=pickle.HIGHEST_PROTOCOL)
            try:
                template.conn.send_bytes(payload)
            except (OSError, ValueError):
                # The template died while idle (e.g. killed from outside):
                # replace it and retry once with another one.
                self.failures += 1
                self._release(template, "broken pipe before the task was delivered")
                if attempt == 1:
                    continue
                return TaskOutcome(error="The sandbox worker failed before the task started.")
            return self._finish(template, deadline_seconds)
        return TaskOutcome(error="The sandbox worker failed before the task started.")  # pragma: no cover

    def _finish(self, template: _Template, deadline_seconds: float) -> TaskOutcome:
        reason: str | None = None
        try:
            if not template.conn.poll(deadline_seconds + TEMPLATE_BACKSTOP_SECONDS):
                reason = "no answer within the backstop deadline"
                return TaskOutcome(timed_out=True, worker_pid=template.pid)
            header = json.loads(template.conn.recv_bytes(maxlength=HEADER_MAX_BYTES).decode("utf-8"))
            if not template.conn.poll(TEMPLATE_BACKSTOP_SECONDS):
                reason = "header without report"
                return TaskOutcome(error="The sandbox worker failed.", worker_pid=template.pid)
            report = template.conn.recv_bytes(maxlength=self.max_report_bytes + 1)
            if not isinstance(header, dict) or "error" in header:
                reason = f"template error: {header.get('error') if isinstance(header, dict) else 'bad header'}"
                return TaskOutcome(error="The sandbox worker failed.", worker_pid=template.pid)
            template.tasks += 1
            self.tasks_served += 1
            exit_code = header.get("exitCode")
            signal_number = header.get("signal")
            killed = header.get("descendantsKilled")
            killed = killed if isinstance(killed, int) and not isinstance(killed, bool) and killed > 0 else 0
            if killed or header.get("descendantsSurvived") is True:
                # Only possible after a language-guard escape in a pool
                # where RLIMIT_NPROC does not apply (run as root, or
                # task_nproc_limit=None): worth an alert.
                self.log("sandbox_task_descendants_killed", level="warning", pid=template.pid, killed=killed,
                         survived=header.get("descendantsSurvived") is True)
            if header.get("descendantsSurvived") is True:
                reason = "descendants of a task could not all be killed"
            return TaskOutcome(
                report=report if report else None,
                timed_out=header.get("timedOut") is True,
                oversized=header.get("oversized") is True,
                exit_code=exit_code if isinstance(exit_code, int) and not isinstance(exit_code, bool) else None,
                signal=signal_number if isinstance(signal_number, int) and not isinstance(signal_number, bool) else None,
                worker_pid=template.pid,
                descendants_killed=killed,
            )
        except (EOFError, OSError, ValueError, UnicodeDecodeError) as error:
            reason = f"channel failure: {type(error).__name__}"
            return TaskOutcome(error="The sandbox worker failed.", worker_pid=template.pid)
        finally:
            if reason is not None:
                self.failures += 1
            self._release(template, reason)

    # -- introspection --------------------------------------------------------------

    def stats(self) -> dict[str, Any]:
        with self._cond:
            return {
                "size": self.size,
                "idle": len(self._idle),
                "busy": self._busy,
                "starting": self._spawning,
                "tasksServed": self.tasks_served,
                "recycled": self.recycled,
                "failures": self.failures,
                "maxTasksPerWorker": self.max_tasks,
                "maxWorkerRssMb": self.max_rss_mb,
                **({"lastSpawnError": self.last_spawn_error} if self.last_spawn_error else {}),
            }

    def idle_pids(self) -> list[int]:
        with self._cond:
            return [template.pid for template in self._idle]
