"""Byte-weighted admission of request bodies (REVIEW-2 C-2).

A request body is only read and parsed once its ``Content-Length`` has been
reserved from the executor's body budget (``EXECUTOR_BODY_BUDGET_MB``): the
bodies being read, parsed and held at any moment add up to at most the
budget, whatever the number of connections. Parsing costs a multiple of the
raw size (see executor/README.md "Memory budget"), so the budget is what
keeps the executor inside its container's ``mem_limit``.

A reservation is released when its request ends, and shrinks earlier as the
request hands its bulk to a sandbox (the project files and the dataset are
written to the sandbox and dropped once a cold start has sent them)."""

from __future__ import annotations

import collections
import os
import threading
import time
from typing import TYPE_CHECKING

if TYPE_CHECKING:  # pragma: no cover
    from .config import Config


class Reservation:
    """Bytes held by one request; ``shrink``/``release`` give bytes back."""

    def __init__(self, budget: "ByteBudget", nbytes: int):
        self._budget = budget
        self._lock = threading.Lock()
        self.nbytes = nbytes

    def shrink(self, nbytes: int) -> None:
        """Keep at most ``nbytes`` (never grows)."""
        with self._lock:
            keep = max(0, min(int(nbytes), self.nbytes))
            freed, self.nbytes = self.nbytes - keep, keep
        if freed:
            self._budget._give_back(freed)

    def release(self) -> None:
        self.shrink(0)


class ByteBudget:
    """A counting semaphore weighted in bytes. A request larger than the
    whole capacity is admitted alone (the configuration guarantees the
    capacity is at least the largest accepted body)."""

    def __init__(self, capacity: int):
        self.capacity = max(1, int(capacity))
        self._in_use = 0
        self._cond = threading.Condition()
        # FIFO admission (REVIEW-2A nit): only the oldest waiter may take
        # bytes, so a large body is not starved by a stream of small ones.
        self._queue: collections.deque[int] = collections.deque()
        self._tickets = 0

    @property
    def in_use(self) -> int:
        with self._cond:
            return self._in_use

    def acquire(self, nbytes: int, timeout: float) -> Reservation | None:
        """A reservation of ``nbytes``, or None when it could not be granted
        within ``timeout`` seconds."""
        wanted = max(0, min(int(nbytes), self.capacity))
        deadline = time.monotonic() + max(0.0, timeout)
        with self._cond:
            self._tickets += 1
            ticket = self._tickets
            self._queue.append(ticket)
            try:
                while self._queue[0] != ticket or self._in_use + wanted > self.capacity:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        return None
                    self._cond.wait(remaining)
                self._in_use += wanted
            finally:
                self._queue.remove(ticket)
                # The next waiter may now be at the head (admitted or gone).
                self._cond.notify_all()
        return Reservation(self, wanted)

    def _give_back(self, nbytes: int) -> None:
        with self._cond:
            self._in_use = max(0, self._in_use - nbytes)
            self._cond.notify_all()


# --- the executor's own process and memory budget -----------------------------------
#
# What the executor container (Compose ``mem_limit`` / ``pids_limit``) must
# hold at worst, beside nothing else: the sandboxes are containers of their
# own. Measured on docker 29 / Python 3.12 and rounded up; README "Process and
# memory budget" explains every term. The executor refuses to start when the
# cgroup limits are below these figures.

MIB = 1024 * 1024
INTERPRETER_MB = 64            # Python, the executor's modules, touched thread stacks
# Peak bytes per admitted body byte (REVIEW-2A P-A2): a cold /rank body peaks
# while its dataset is encoded for the sandbox — the parsed objects, the JSON
# text and the encoded bytes coexist with the reservation still held —
# measured 4.55x under tracemalloc (RSS adds pymalloc fragmentation): 6x.
BODY_PARSE_FACTOR = 6
DOCKER_CLIENT_MB = 10          # private memory of one `docker` client (measured ~6.5 MB)
DOCKER_CLI_TEXT_MB = 24        # the docker binary's pages, shared by every client
TMP_TMPFS_MB = 64              # the container's /tmp tmpfs is charged to the same cgroup
PIDS_FIXED = 16                # init, main thread, reaper, base build, canary, short-lived close threads
THREADS_PER_DOCKER_CLIENT = 8  # with GOMAXPROCS=2 (dockercli.DOCKER_CLI_GOMAXPROCS)
THREADS_PER_SANDBOX = 3        # stdout and stderr readers, a close thread
TRANSIENT_DOCKER_CLIENTS = 4   # kill / rm / inspect calls running at the same time


def attached_clients(config: "Config") -> int:
    """`docker run -i` clients that stay attached for a container's whole
    life: warm sandboxes, validation runs, the runtime canary."""
    return config.max_warm_sandboxes + config.max_concurrent_validations + 1


def memory_budget_mb(config: "Config") -> int:
    clients = attached_clients(config) + 2 * config.max_concurrent_builds + TRANSIENT_DOCKER_CLIENTS
    return (INTERPRETER_MB + BODY_PARSE_FACTOR * (config.body_budget_bytes // MIB) + DOCKER_CLI_TEXT_MB
            + DOCKER_CLIENT_MB * clients + TMP_TMPFS_MB)


def pids_budget(config: "Config") -> int:
    per_build = 2 * THREADS_PER_DOCKER_CLIENT + 2  # `docker run` + `docker build` clients, watchdog, log reader
    return (PIDS_FIXED + config.max_connection_threads
            + (THREADS_PER_DOCKER_CLIENT + THREADS_PER_SANDBOX) * attached_clients(config)
            + per_build * config.max_concurrent_builds + THREADS_PER_DOCKER_CLIENT * TRANSIENT_DOCKER_CLIENTS)


def _cgroup_value(paths: tuple[str, ...], root: str) -> int | None:
    for relative in paths:
        try:
            with open(os.path.join(root, relative.lstrip("/")), encoding="ascii") as handle:
                raw = handle.read().strip()
        except OSError:
            continue
        if raw == "max":
            return None
        try:
            value = int(raw)
        except ValueError:
            continue
        return value if 0 < value < (1 << 62) else None
    return None


def cgroup_memory_limit_mb(root: str = "/") -> int | None:
    value = _cgroup_value(("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"), root)
    return None if value is None else value // MIB


def cgroup_pids_limit(root: str = "/") -> int | None:
    return _cgroup_value(("/sys/fs/cgroup/pids.max", "/sys/fs/cgroup/pids/pids.max"), root)


def budget_report(config: "Config", root: str = "/") -> tuple[bool, dict[str, object]]:
    """(fits, log fields) of the budgets against this container's limits."""
    memory_limit = cgroup_memory_limit_mb(root)
    pids_limit = cgroup_pids_limit(root)
    memory = memory_budget_mb(config)
    pids = pids_budget(config)
    fits = (memory_limit is None or memory <= memory_limit) and (pids_limit is None or pids <= pids_limit)
    return fits, {"memoryBudgetMb": memory, "cgroupMemoryLimitMb": memory_limit, "pidsBudget": pids,
                  "cgroupPidsLimit": pids_limit, "bodyBudgetMb": config.body_budget_bytes // MIB,
                  "maxConnectionThreads": config.max_connection_threads}
