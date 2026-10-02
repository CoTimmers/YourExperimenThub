"""One sandbox container speaking the agent protocol, the warm-sandbox pool,
and ephemeral validation runs (P1/P2).

A ``SandboxDriver`` starts the container process and kills it by name; the
Docker implementation lives here, the unit tests inject a local one that runs
the real agent as a plain subprocess."""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass, field
import json
import os
import queue
import secrets
import subprocess
import threading
import time
from typing import Any, Callable, Protocol

from .budget import ByteBudget, Reservation
from .config import Config
from .dockercli import DockerCli, SandboxSpec, sandbox_run_args
from .protocol import MAX_LINE_BYTES, AgentResponse, ProtocolViolation, new_nonce, parse_response

STDERR_TAIL_BYTES = 4096


class SandboxError(Exception):
    """Base class; every subclass carries a researcher-safe message."""


class SandboxDied(SandboxError):
    """The sandbox process is gone. ``before_call``: it was already dead (or
    refused the request) before the request was written — the call never
    started, so nothing of it can be blamed on the call itself."""

    def __init__(self, message: str, *, exit_code: int | None, stderr_tail: str, killed: bool,
                 before_call: bool = False):
        super().__init__(message)
        self.exit_code = exit_code
        self.stderr_tail = stderr_tail
        self.killed = killed
        self.before_call = before_call


class SandboxRevoked(SandboxError):
    """The runtime lost its verification (the pool's generation moved on)
    while this sandbox was being created or used (503 RUNTIME_UNVERIFIED,
    never the researcher's fault)."""

    def __init__(self) -> None:
        super().__init__("The sandbox runtime lost its isolation verification; retry shortly.")


class SandboxTimeout(SandboxError):
    def __init__(self, stage: str, seconds: float):
        shown = round(seconds, 1)
        super().__init__(f"The {stage} step exceeded its {shown:g} second limit.")
        self.stage = stage
        self.seconds = seconds


class SandboxProtocolError(SandboxError):
    """The sandbox violated the protocol (treated as a project error)."""


class ProjectFailure(SandboxError):
    """Researcher code failed at ``stage`` (422 PROJECT_ERROR)."""

    def __init__(self, stage: str, message: str, traceback: str = "", output: str = "",
                 location: dict[str, Any] | None = None):
        super().__init__(message)
        self.stage = stage
        self.traceback = traceback
        self.output = output
        self.location = location


class SandboxDriver(Protocol):
    def start(self, spec: SandboxSpec) -> subprocess.Popen[bytes]: ...

    def kill(self, name: str) -> None: ...


class DockerSandboxDriver:
    def __init__(self, cli: DockerCli, config: Config):
        self.cli = cli
        self.config = config

    def start(self, spec: SandboxSpec) -> subprocess.Popen[bytes]:
        return self.cli.popen(sandbox_run_args(self.config, spec))

    def kill(self, name: str) -> None:
        try:
            self.cli.kill_container(name)
        except Exception:  # noqa: BLE001 - best effort, the container may be gone already
            pass
        try:
            self.cli.remove_container(name)
        except Exception:  # noqa: BLE001
            pass


class _Violation:
    """Queue marker: the sandbox broke the output discipline (see
    ``SandboxProcess``); the reason is in ``SandboxProcess.violation``."""


LINE_QUEUE_SIZE = 4


def unique_name(prefix: str) -> str:
    return f"{prefix}-{secrets.token_hex(8)}"


class SandboxProcess:
    """Reader threads around the attached `docker run -i` process plus a
    serialized ``call``. Never trusts the peer.

    Output discipline on stdout (the agent's protocol channel, which
    researcher code can also write to — it shares the agent's process): a
    *window* opens when a request is written (and at start, for the boot
    line) and closes when exactly one line has arrived. Any byte on stdout
    while no window is open, anything after the one line of a window, or a
    line longer than MAX_LINE_BYTES is a protocol violation: the sandbox is
    killed at once and its next/current call fails. The reader therefore
    never buffers more than one line, whatever the sandbox writes, and the
    line queue is bounded. stderr is kept as a 4 KiB tail; more than
    ``idle_stderr_budget`` bytes written between calls, or more than
    ``call_stderr_budget`` bytes during one call, is also a violation (a
    sandbox cannot make the executor spin draining a flood)."""

    def __init__(self, process: subprocess.Popen[bytes], name: str, driver: SandboxDriver, *,
                 idle_stderr_budget: int = 1024 * 1024, call_stderr_budget: int = 8 * 1024 * 1024,
                 on_violation: Callable[[str, str], None] | None = None):
        self.process = process
        self.name = name
        self.driver = driver
        # Its share of the sandbox memory budget, given back by
        # SandboxPool.forget once the container is gone.
        self.memory: Reservation | None = None
        self.killed = False
        # Set once kill() or close() ran: disposing twice is a no-op.
        self.closed = False
        self.violation: str | None = None
        self.idle_stderr_budget = idle_stderr_budget
        self.call_stderr_budget = call_stderr_budget
        self.on_violation = on_violation
        self._lines: queue.Queue[bytes | None | _Violation] = queue.Queue(maxsize=LINE_QUEUE_SIZE)
        self._stderr = bytearray()
        self._stderr_lock = threading.Lock()
        self._lock = threading.Lock()
        # Window state, shared by the call thread and both readers.
        self._window_lock = threading.Lock()
        self._window_open = True  # the boot line is expected first
        self._idle_stderr_bytes = 0
        self._call_stderr_bytes = 0
        threading.Thread(target=self._read_stdout, name=f"{name}-stdout", daemon=True).start()
        threading.Thread(target=self._read_stderr, name=f"{name}-stderr", daemon=True).start()

    # -- readers ---------------------------------------------------------------

    def _enqueue(self, item: bytes | None | _Violation) -> None:
        try:
            self._lines.put_nowait(item)
        except queue.Full:  # cannot happen with one line per window; stay bounded regardless
            pass

    def _violate(self, reason: str) -> None:
        """Record the first violation, wake a waiting call, kill the sandbox.

        The kill runs on its own thread: the readers must keep draining (and
        discarding) the attached streams meanwhile, otherwise a flooding
        container fills the pipe to the `docker run` client and the daemon's
        kill can stall behind the blocked attach stream."""
        with self._window_lock:
            if self.violation is not None:
                return
            self.violation = reason
            self._window_open = False
        self._enqueue(_Violation())
        if self.on_violation is not None:
            try:
                self.on_violation(self.name, reason)
            except Exception:  # noqa: BLE001 - logging must never break the reader
                pass
        threading.Thread(target=self.kill, name=f"{self.name}-kill", daemon=True).start()

    def _read_stdout(self) -> None:
        assert self.process.stdout is not None
        fd = self.process.stdout.fileno()
        buffer = bytearray()
        try:
            while True:
                try:
                    chunk = os.read(fd, 65536)
                except OSError:
                    chunk = b""
                if not chunk:
                    with self._window_lock:
                        pending = bytes(buffer) if self._window_open and buffer.strip() else None
                        stray = bool(buffer) and pending is None and self.violation is None
                        if pending is not None:
                            self._window_open = False
                    if stray:
                        self._violate("unsolicited output on the protocol channel")
                    elif pending is not None:  # the agent exited right after an unterminated line
                        self._enqueue(pending)
                    self._enqueue(None)
                    return
                violation: str | None = None
                line: bytes | None = None
                with self._window_lock:
                    if self.violation is not None:
                        continue  # being killed; drain without buffering
                    if not self._window_open:
                        violation = "unsolicited output on the protocol channel while no call was in flight"
                    else:
                        buffer += chunk
                        newline = buffer.find(b"\n")
                        if newline >= 0:
                            if newline + 1 < len(buffer):
                                violation = "more than one line on the protocol channel for one call"
                            else:
                                line = bytes(buffer[:newline])
                                buffer.clear()
                                self._window_open = False
                        elif len(buffer) > MAX_LINE_BYTES:
                            violation = f"a protocol line longer than {MAX_LINE_BYTES} bytes"
                if violation is not None:
                    buffer.clear()
                    self._violate(violation)
                elif line is not None:
                    self._enqueue(line)
        finally:
            try:
                self.process.stdout.close()
            except OSError:
                pass

    def _read_stderr(self) -> None:
        assert self.process.stderr is not None
        fd = self.process.stderr.fileno()
        try:
            while True:
                try:
                    chunk = os.read(fd, 65536)
                except OSError:
                    chunk = b""
                if not chunk:
                    return
                with self._stderr_lock:
                    self._stderr += chunk
                    if len(self._stderr) > STDERR_TAIL_BYTES:
                        del self._stderr[: len(self._stderr) - STDERR_TAIL_BYTES]
                flood: str | None = None
                with self._window_lock:
                    if self.violation is None and self._window_open:
                        self._call_stderr_bytes += len(chunk)
                        if self._call_stderr_bytes > self.call_stderr_budget:
                            flood = f"more than {self.call_stderr_budget} bytes on stderr during one call"
                    elif self.violation is None:
                        self._idle_stderr_bytes += len(chunk)
                        if self._idle_stderr_bytes > self.idle_stderr_budget:
                            flood = f"more than {self.idle_stderr_budget} bytes on stderr while no call was in flight"
                if flood is not None:
                    self._violate(flood)
        finally:
            try:
                self.process.stderr.close()
            except OSError:
                pass

    # -- lifecycle -------------------------------------------------------------

    @property
    def alive(self) -> bool:
        return self.violation is None and self.process.poll() is None

    @property
    def memory_mb(self) -> int:
        return self.memory.nbytes if self.memory is not None else 0

    def release_memory(self) -> None:
        if self.memory is not None:
            self.memory.release()

    def stderr_tail(self) -> str:
        with self._stderr_lock:
            return bytes(self._stderr).decode("utf-8", "replace").strip()

    def kill(self) -> None:
        self.killed = True
        self.closed = True
        self.driver.kill(self.name)
        try:
            self.process.kill()
        except OSError:
            pass
        try:
            self.process.stdin.close()  # type: ignore[union-attr]
        except (OSError, AttributeError):
            pass
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            pass

    def close(self, grace_seconds: float = 2.0) -> None:
        """Graceful: EOF on stdin makes the agent exit; kill after the grace."""
        self.closed = True
        try:
            if self.process.stdin:
                self.process.stdin.close()
        except OSError:
            pass
        try:
            self.process.wait(timeout=grace_seconds)
        except subprocess.TimeoutExpired:
            self.kill()
            return
        # The CLI exited; make sure the container is gone even if --rm lagged.
        self.driver.kill(self.name)

    # -- protocol ----------------------------------------------------------------

    def _died(self, default: str, *, before_call: bool = False) -> SandboxDied:
        try:
            exit_code = self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            exit_code = None
        tail = self.stderr_tail()
        if self.killed:
            message = "The sandbox was stopped."
        elif exit_code == 137:
            message = "The sandbox was killed, most likely for exceeding its memory limit."
        elif exit_code in (125, 126, 127):
            message = f"The sandbox could not be started: {tail[-300:] or 'docker run failed'}"
        else:
            message = default
        return SandboxDied(message, exit_code=exit_code, stderr_tail=tail, killed=self.killed, before_call=before_call)

    def _violation_error(self) -> SandboxProtocolError:
        return SandboxProtocolError(f"The sandbox violated the protocol: {self.violation}.")

    def wait_boot(self, timeout: float) -> AgentResponse:
        return self._receive(timeout, expected_op="boot", stage_name="load", nonce=None)

    def call(self, message: dict[str, Any], timeout: float, *, stage_name: str,
             candidate_ids: list[str] | None = None) -> AgentResponse:
        return self.send(lambda: encode_payload(message), op=str(message.get("op")), timeout=timeout,
                         stage_name=stage_name, candidate_ids=candidate_ids)

    def send(self, encode: Callable[[], bytes], *, op: str, timeout: float, stage_name: str,
             candidate_ids: list[str] | None = None, on_sent: Callable[[], None] | None = None) -> AgentResponse:
        """One request/reply. ``encode`` produces the request as a JSON
        object WITHOUT the nonce and without the newline; the only reference
        to those bytes is dropped once they are written (a large fit message
        does not stay in memory while the project fits), and ``on_sent``
        runs then."""
        with self._lock:
            if self.violation is not None:
                raise self._violation_error()
            if not self.alive:
                raise self._died("The sandbox exited unexpectedly.", before_call=True)
            nonce = new_nonce()
            encoded = encode()  # an encoding error leaves the window closed
            if not encoded.startswith(b"{") or encoded.startswith(b"{}"):
                raise ValueError("a request must be a non-empty JSON object")
            with self._window_lock:
                if self.violation is not None:
                    raise self._violation_error()
                # Open the window before the request is written: the reply
                # may arrive before write() returns.
                self._window_open = True
                self._idle_stderr_bytes = 0
                self._call_stderr_bytes = 0
            try:
                assert self.process.stdin is not None
                self.process.stdin.write(b'{"nonce":"' + nonce.encode("ascii") + b'",')
                self.process.stdin.write(memoryview(encoded)[1:])
                self.process.stdin.write(b"\n")
                self.process.stdin.flush()
            except (BrokenPipeError, OSError):
                if self.violation is not None:
                    raise self._violation_error() from None
                raise self._died("The sandbox exited before accepting the request.", before_call=True) from None
            finally:
                del encoded
            if on_sent is not None:
                on_sent()
            return self._receive(timeout, expected_op=op, stage_name=stage_name,
                                 candidate_ids=candidate_ids, nonce=nonce)

    def _receive(self, timeout: float, *, expected_op: str, stage_name: str,
                 candidate_ids: list[str] | None = None, nonce: str | None) -> AgentResponse:
        try:
            item = self._lines.get(timeout=max(0.0, timeout))
        except queue.Empty:
            self.kill()
            raise SandboxTimeout(stage_name, timeout) from None
        if isinstance(item, _Violation):
            raise self._violation_error()
        if item is None:
            if self.violation is not None:
                raise self._violation_error()
            raise self._died("The sandbox exited unexpectedly.")
        try:
            return parse_response(item, expected_op=expected_op, candidate_ids=candidate_ids, expected_nonce=nonce)
        except ProtocolViolation as error:
            self._violate(str(error))
            raise SandboxProtocolError(f"The sandbox violated the protocol: {error}") from None


def encode_payload(message: dict[str, Any]) -> bytes:
    """A request as compact JSON bytes, no newline (``SandboxProcess.send``
    adds the nonce and the newline without copying the payload). The
    intermediate str is dropped before the bytes are returned."""
    text = json.dumps(message, separators=(",", ":"), allow_nan=False, ensure_ascii=False)
    return text.encode("utf-8")


def raise_for_failure(response: AgentResponse, *, output: str) -> None:
    if response.ok:
        return
    if response.error is None or response.stage == "protocol":
        raise SandboxProtocolError("The sandbox reported a protocol error: "
                                   + (response.error.message if response.error else "unknown"))
    raise ProjectFailure(response.stage, response.error.message, response.error.traceback, output,
                         response.error.location)


# --- warm pool -----------------------------------------------------------------

# tenantId, experimentId, projectHash, imageTag|"base", datasetVersion
SandboxKey = tuple[str, str, str, str, str]


@dataclass
class Sandbox:
    key: SandboxKey
    tenant_id: str
    experiment_id: str
    image: str
    process: SandboxProcess
    created_at: float
    last_used: float
    fit_ms: float = 0.0
    # Serializes the calls of the requests that share this sandbox.
    lock: threading.Lock = field(default_factory=threading.Lock)
    # The pool generation (runtime verification epoch) it was created under.
    generation: int = 0
    # Guarded by the pool lock: requests holding it between acquire() and
    # release(). A checked-out sandbox is never evicted, reaped or closed
    # under its user; removed from the pool meanwhile it is ``retired`` and
    # closed by the last release().
    checkouts: int = 0
    retired: bool = False

    @property
    def name(self) -> str:
        return self.process.name


class PoolBusy(SandboxError):
    """No free warm slot / the sandbox is busy (503 EXECUTOR_BUSY)."""


class ColdPayload:
    """The project files and dataset of a sandbox start, handed over once:
    each part is encoded, written to the sandbox and dropped, so the parsed
    request does not stay in memory while the project loads and fits.
    ``on_sent`` runs once both were written, or when the payload is
    discarded unused (the HTTP layer shrinks the request's body reservation)."""

    def __init__(self, files: dict[str, str], dataset: dict[str, Any], on_sent: Callable[[], None] | None = None):
        self._files: dict[str, str] | None = files
        self._dataset: dict[str, Any] | None = dataset
        self._on_sent = on_sent

    @property
    def consumed(self) -> bool:
        return self._files is None and self._dataset is None

    def encoded_load(self) -> bytes:
        files, self._files = self._files, None
        if files is None:
            raise RuntimeError("the project files were already sent")
        return encode_payload({"op": "load", "files": files})

    def encoded_fit(self) -> bytes:
        dataset, self._dataset = self._dataset, None
        if dataset is None:
            raise RuntimeError("the dataset was already sent")
        return encode_payload({"op": "fit", "dataset": dataset})

    def sent(self) -> None:
        callback, self._on_sent = self._on_sent, None
        if callback is not None:
            callback()

    def discard(self) -> None:
        self._files = self._dataset = None
        self.sent()


class SandboxPool:
    """Warm sandboxes, one per experiment, LRU-ordered.

    Capacity is shared fairly: a tenant (researcher) holds at most
    ``max_warm_sandboxes_per_tenant`` of the ``max_warm_sandboxes`` slots
    (sandboxes being created count). A tenant at its cap replaces its own
    least recently used idle sandbox; only a tenant below its cap may evict
    another tenant's (the global LRU idle one) when the pool is full, so one
    researcher can displace at most that many foreign sandboxes.

    Only idle sandboxes are eviction or reaping candidates: ``acquire``
    checks a sandbox out atomically under the pool lock (P-1). Containers are
    closed outside the pool lock (a graceful close waits up to its grace).

    ``generation`` is bumped when the runtime loses its verification
    (``close_all(revoke=True)``): every process started through the pool is
    killed, and a sandbox created or acquired under an older generation is
    rejected (P-2).

    ``memory`` is the sandbox memory budget (SANDBOX_MEMORY_BUDGET_MB, in
    MB) shared by every container started through the pool and by the
    builds: ``start_process`` reserves the container's --memory before
    `docker run` (``reserve_memory``: idle warm sandboxes are evicted to make
    room, then it waits) and ``forget`` gives it back once the container is
    gone."""

    def __init__(self, config: Config, driver: SandboxDriver, clock: Callable[[], float] = time.monotonic,
                 log: Callable[..., None] | None = None):
        self.config = config
        self.driver = driver
        self.clock = clock
        self.log = log or (lambda *_args, **_kwargs: None)
        self._items: OrderedDict[SandboxKey, Sandbox] = OrderedDict()
        # Sandboxes checked out right now (by id), retired ones included.
        self._checked_out: dict[int, Sandbox] = {}
        self._creating: dict[SandboxKey, threading.Event] = {}
        # Every process started through the pool and not closed yet: warm
        # sandboxes, sandboxes being created and validation runs.
        self._live: set[SandboxProcess] = set()
        self._lock = threading.Lock()
        self.generation = 0
        self.memory = ByteBudget(config.sandbox_memory_budget_mb)

    # -- queries ----------------------------------------------------------------

    def __len__(self) -> int:
        with self._lock:
            return len(self._items)

    def tenant_count(self, tenant_id: str) -> int:
        with self._lock:
            return sum(1 for s in self._items.values() if s.tenant_id == tenant_id)

    def live_processes(self) -> int:
        with self._lock:
            return len(self._live)

    def acquire(self, key: SandboxKey) -> Sandbox | None:
        """The warm sandbox for ``key``, checked out (moved to most recently
        used), or None. Every successful acquire needs a ``release``."""
        dead: Sandbox | None = None
        with self._lock:
            sandbox = self._items.get(key)
            if sandbox is None:
                return None
            if not sandbox.process.alive or sandbox.generation != self.generation:
                del self._items[key]
                sandbox.retired = True
                dead = sandbox if sandbox.checkouts == 0 else None
                sandbox = None
            else:
                sandbox.checkouts += 1
                self._checked_out[id(sandbox)] = sandbox
                self._items.move_to_end(key)
                sandbox.last_used = self.clock()
        if dead is not None:
            self._dispose_later(dead.process, graceful=False)
        return sandbox

    def release(self, sandbox: Sandbox) -> None:
        """Checks a sandbox back in; the last user of a retired one closes it."""
        with self._lock:
            sandbox.checkouts = max(0, sandbox.checkouts - 1)
            if sandbox.checkouts == 0:
                self._checked_out.pop(id(sandbox), None)
            close = sandbox.retired and sandbox.checkouts == 0
        if close and sandbox.process.closed:
            self.forget(sandbox.process)  # already killed (discard, revocation)
        elif close:
            self._dispose_later(sandbox.process, graceful=True)

    def wait_for_creation(self, key: SandboxKey, timeout: float) -> Sandbox | None:
        with self._lock:
            event = self._creating.get(key)
        if event is None:
            return None
        event.wait(timeout)
        return self.acquire(key)

    def is_creating(self, key: SandboxKey) -> bool:
        with self._lock:
            return key in self._creating

    # -- lifecycle ----------------------------------------------------------------

    def _on_violation(self, name: str, reason: str) -> None:
        self.log("sandbox_protocol_violation", level="warning", sandbox=name, reason=reason)

    def process_for(self, raw: subprocess.Popen[bytes], name: str) -> SandboxProcess:
        return SandboxProcess(raw, name, self.driver, idle_stderr_budget=self.config.idle_stderr_budget_bytes,
                              call_stderr_budget=self.config.call_stderr_budget_bytes,
                              on_violation=self._on_violation)

    def check_generation(self, generation: int) -> None:
        if generation != self.generation:
            raise SandboxRevoked()

    def reserve_memory(self, memory_mb: int, tenant_id: str | None, timeout: float, *,
                       abort: threading.Event | None = None) -> Reservation | None:
        """``memory_mb`` of the sandbox memory budget, or None when it could
        not be had within ``timeout`` (or ``abort`` was set). Idle warm
        sandboxes are evicted to make room (``evict_for_memory``)."""
        return self.memory.acquire(memory_mb, timeout, abort=abort,
                                   make_room=lambda shortfall: self.evict_for_memory(shortfall, tenant_id))

    def evict_for_memory(self, shortfall_mb: int, tenant_id: str | None) -> bool:
        """Evicts idle warm sandboxes until ``shortfall_mb`` of the memory
        budget is free: dead ones first, then the requesting tenant's own,
        then everyone's, least recently used first. Never a checked-out (or
        locked) sandbox. All or nothing: when the idle sandboxes together
        cannot free enough, none is evicted — no warm sandbox is lost for a
        request that waits or is refused anyway. Victims are closed before
        this returns (outside the pool lock), so their memory is free then."""
        with self._lock:
            idle = [s for s in self._items.values() if s.checkouts == 0 and not s.lock.locked()]
            ordered = ([s for s in idle if not s.process.alive]
                       + [s for s in idle if s.process.alive and s.tenant_id == tenant_id]
                       + [s for s in idle if s.process.alive and s.tenant_id != tenant_id])
            victims: list[Sandbox] = []
            freed = 0
            for sandbox in ordered:
                if freed >= shortfall_mb:
                    break
                victims.append(sandbox)
                freed += sandbox.process.memory_mb
            if freed < shortfall_mb:
                return False
            for victim in victims:
                del self._items[victim.key]
                victim.retired = True
        if not victims:
            return False
        for victim in victims:
            self._dispose(victim.process, graceful=True)
        self.log("sandboxes_evicted_for_memory", count=len(victims), freedMb=freed, shortfallMb=shortfall_mb)
        return True

    def start_process(self, spec: SandboxSpec, *, generation: int, tenant_id: str | None = None) -> SandboxProcess:
        """Starts a container under ``generation`` and tracks it until it is
        closed (``forget``). Its --memory is reserved from the sandbox memory
        budget first (PoolBusy when that takes longer than the execution
        queue timeout). The container is killed and the reservation given
        back when anything fails before its reader threads run (e.g. no
        thread can be started)."""
        self.check_generation(generation)
        reservation = self.reserve_memory(self.config.sandbox_memory_mb, tenant_id,
                                          self.config.execution_queue_timeout_seconds)
        if reservation is None:
            raise PoolBusy("The executor's sandbox memory is in use; retry shortly.")
        try:
            raw = self.driver.start(spec)
            try:
                process = self.process_for(raw, spec.name)
            except BaseException:
                self.driver.kill(spec.name)
                try:
                    raw.kill()
                except OSError:
                    pass
                raise
        except BaseException:
            reservation.release()
            raise
        process.memory = reservation
        with self._lock:
            self._live.add(process)
            revoked = generation != self.generation
        if revoked:
            self._dispose(process, graceful=False)
            raise SandboxRevoked()
        return process

    def forget(self, process: SandboxProcess) -> None:
        """The container is closed: stop tracking it and give its memory
        back (idempotent)."""
        with self._lock:
            self._live.discard(process)
        process.release_memory()

    def _dispose(self, process: SandboxProcess, *, graceful: bool) -> None:
        if process.closed:
            self.forget(process)
            return
        try:
            if graceful:
                process.close(grace_seconds=0.5)
            else:
                process.kill()
        finally:
            self.forget(process)

    def _dispose_later(self, process: SandboxProcess, *, graceful: bool) -> None:
        """Closes a container off the request path (a graceful close can
        take its grace period, a kill a docker CLI round trip)."""
        threading.Thread(target=self._dispose, args=(process,), kwargs={"graceful": graceful},
                         name=f"{process.name}-close", daemon=True).start()

    def create(self, key: SandboxKey, image: str, payload: ColdPayload, *, deadline: float,
               generation: int) -> Sandbox:
        """Start, load and fit a sandbox for ``key``; returned checked out.
        Replaces any sandbox of the same experiment; makes room under the
        tenant and global caps (PoolBusy when every candidate for eviction is
        busy). SandboxRevoked when the runtime lost its verification since
        ``generation`` was read."""
        tenant_id, experiment_id = key[0], key[1]
        with self._lock:
            if generation != self.generation:
                raise SandboxRevoked()
            if key in self._creating:
                event = self._creating[key]
            else:
                event = None
                self._creating[key] = threading.Event()
        if event is not None:
            payload.discard()
            event.wait(max(0.0, deadline - self.clock()))
            existing = self.acquire(key)
            if existing is not None:
                return existing
            raise PoolBusy("The sandbox for this experiment is being prepared; retry shortly.")
        try:
            self._make_room(key)
            spec = SandboxSpec(name=unique_name("yeh-sandbox"), image=image, experiment_label=experiment_id, kind="rank")
            process = self.start_process(spec, generation=generation, tenant_id=tenant_id)
            try:
                fit_ms = self._load_and_fit(process, payload, deadline, generation)
            except BaseException as error:
                self._dispose(process, graceful=False)
                if isinstance(error, SandboxError) and generation != self.generation:
                    raise SandboxRevoked() from None
                raise
            finally:
                payload.discard()
            sandbox = Sandbox(key=key, tenant_id=tenant_id, experiment_id=experiment_id, image=image,
                              process=process, created_at=self.clock(), last_used=self.clock(), fit_ms=fit_ms,
                              generation=generation, checkouts=1)
            stale: list[Sandbox] = []
            with self._lock:
                revoked = generation != self.generation
                if not revoked:
                    for stale_key in [k for k, s in self._items.items() if s.experiment_id == experiment_id]:
                        old = self._items.pop(stale_key)
                        old.retired = True
                        if old.checkouts == 0:
                            stale.append(old)
                    self._items[key] = sandbox
                    self._checked_out[id(sandbox)] = sandbox
            if revoked:
                self._dispose(process, graceful=False)
                raise SandboxRevoked()
            for old in stale:
                self._dispose_later(old.process, graceful=True)
            return sandbox
        finally:
            with self._lock:
                finished = self._creating.pop(key, None)
            if finished is not None:
                finished.set()

    def _make_room(self, key: SandboxKey) -> None:
        """Called before starting a container so neither the tenant's count
        nor the pool's (warm + being created) exceeds its cap. Only idle
        sandboxes are evicted; the victims are closed outside the pool lock
        (a replaced sandbox of the same experiment that is in use is retired
        and closed by its last user)."""
        tenant_id, experiment_id = key[0], key[1]
        victims: list[Sandbox] = []
        try:
            with self._lock:
                for stale_key in [k for k, s in self._items.items() if s.experiment_id == experiment_id]:
                    old = self._items.pop(stale_key)
                    old.retired = True
                    if old.checkouts == 0:
                        victims.append(old)
                others_creating = [k for k in self._creating if k != key]
                # Retired sandboxes still checked out are live containers
                # (closed by their last user): they count against the caps.
                retired_busy = [s for s in self._checked_out.values() if s.retired]

                def idle(sandbox: Sandbox) -> bool:
                    return sandbox.checkouts == 0 and not sandbox.lock.locked()

                tenant_total = (sum(1 for s in self._items.values() if s.tenant_id == tenant_id)
                                + sum(1 for k in others_creating if k[0] == tenant_id)
                                + sum(1 for s in retired_busy if s.tenant_id == tenant_id))
                # Plan every eviction first (least recently used first): when
                # the request is refused anyway, no warm sandbox is lost for it.
                tenant_need = tenant_total - (self.config.max_warm_sandboxes_per_tenant - 1)
                tenant_idle = [k for k, s in self._items.items() if s.tenant_id == tenant_id and idle(s)]
                if tenant_need > len(tenant_idle):
                    raise PoolBusy("Every warm sandbox of this researcher is busy; retry shortly.")
                chosen = tenant_idle[:max(0, tenant_need)]
                pool_need = (len(self._items) + len(others_creating) + len(retired_busy) - len(chosen)
                             - (self.config.max_warm_sandboxes - 1))
                other_idle = [k for k, s in self._items.items() if idle(s) and k not in chosen]
                if pool_need > len(other_idle):
                    raise PoolBusy("Every warm sandbox is busy; retry shortly.")
                chosen += other_idle[:max(0, pool_need)]
                victims.extend(self._items.pop(victim_key) for victim_key in chosen)
                for victim in victims:
                    victim.retired = True
        finally:
            for victim in victims:
                self._dispose(victim.process, graceful=True)

    def _load_and_fit(self, process: SandboxProcess, payload: ColdPayload, deadline: float, generation: int) -> float:
        config = self.config
        boot_deadline = min(deadline, self.clock() + config.load_timeout_seconds)
        response = process.wait_boot(boot_deadline - self.clock())
        raise_for_failure(response, output="")
        self.check_generation(generation)
        response = process.send(payload.encoded_load, op="load", timeout=boot_deadline - self.clock(),
                                stage_name="load")
        raise_for_failure(response, output=response.output)
        self.check_generation(generation)
        fit_started = self.clock()
        fit_deadline = min(deadline, fit_started + config.fit_timeout_seconds)
        response = process.send(payload.encoded_fit, op="fit", timeout=fit_deadline - self.clock(), stage_name="fit",
                                on_sent=payload.sent)
        raise_for_failure(response, output=response.output)
        return round((self.clock() - fit_started) * 1000, 3) if response.skipped is False else 0.0

    def discard(self, sandbox: Sandbox) -> None:
        """Drops a broken sandbox from the pool and kills it now (its user
        still calls ``release``)."""
        with self._lock:
            if self._items.get(sandbox.key) is sandbox:
                del self._items[sandbox.key]
            sandbox.retired = True
        self._dispose(sandbox.process, graceful=False)

    def remove_where(self, predicate: Callable[[Sandbox], bool], *, kill_in_use: bool = False) -> int:
        """Removes the matching sandboxes: idle ones are closed now, those in
        use are killed now with ``kill_in_use`` (runtime revoked, shutdown)
        or else retired (closed when their call ends)."""
        with self._lock:
            removed = [self._items.pop(k) for k in [k for k, s in self._items.items() if predicate(s)]]
            idle: list[Sandbox] = []
            busy: list[Sandbox] = []
            for sandbox in removed:
                sandbox.retired = True
                (busy if sandbox.checkouts else idle).append(sandbox)
        for sandbox in idle:
            self._dispose(sandbox.process, graceful=True)
        if kill_in_use:
            for sandbox in busy:
                self._dispose(sandbox.process, graceful=False)
        return len(removed)

    def remove_experiment(self, experiment_id: str) -> int:
        return self.remove_where(lambda s: s.experiment_id == experiment_id)

    def remove_using_image(self, image: str) -> int:
        # The image is deleted right after: no container may keep using it.
        return self.remove_where(lambda s: s.image == image, kill_in_use=True)

    def reap_idle(self) -> int:
        now = self.clock()
        idle = self.config.sandbox_idle_seconds
        return self.remove_where(
            lambda s: (s.checkouts == 0 and not s.lock.locked() and (now - s.last_used) > idle) or not s.process.alive
        )

    def close_all(self, *, revoke: bool = False) -> None:
        """Every container now — warm (in use or not), being created, and
        validation runs (shutdown, runtime revoked). ``revoke`` (the runtime
        lost its verification) also bumps the generation first."""
        with self._lock:
            if revoke:
                self.generation += 1
        self.remove_where(lambda _s: True, kill_in_use=True)
        with self._lock:
            others = list(self._live)
        for process in others:
            self._dispose(process, graceful=False)

    def snapshot(self) -> list[dict[str, Any]]:
        with self._lock:
            return [
                {"tenantId": s.tenant_id, "experimentId": s.experiment_id, "image": s.image, "name": s.name,
                 "idleSeconds": round(self.clock() - s.last_used, 1), "busy": s.checkouts > 0 or s.lock.locked()}
                for s in self._items.values()
            ]


# --- validation runs (ephemeral sandboxes) -----------------------------------------


@dataclass
class ValidationResult:
    valid: bool
    stage: str | None
    error: str | None
    traceback: str | None
    location: dict[str, Any] | None
    ranking: list[dict[str, Any]] | None
    output: str
    duration_ms: float
    cpu_ms: float


def _join_output(parts: list[str], limit: int = 16 * 1024 + 256) -> str:
    text = "\n".join(part for part in parts if part)
    return text if len(text) <= limit else text[: limit - 1] + "…"


def run_validation(config: Config, pool: SandboxPool, *, image: str, payload: ColdPayload, rank_message: bytes,
                   candidate_ids: list[str], limit: int, sort: Callable[..., list[dict[str, Any]]], generation: int,
                   clock: Callable[[], float] = time.monotonic,
                   guard: Callable[[], None] | None = None, tenant_id: str | None = None) -> ValidationResult:
    """load -> fit -> rank in an ephemeral sandbox started through ``pool``
    (so a runtime revocation kills it, and its memory comes from the shared
    budget: PoolBusy when none is free in time). ``guard`` runs right before
    every call and after a failure; it raises to abort (the runtime was
    revoked)."""
    check = guard or (lambda: None)
    started = clock()
    deadline = started + config.validation_timeout_seconds
    spec = SandboxSpec(name=unique_name("yeh-validate"), image=image, experiment_label="validation", kind="validate")
    process = pool.start_process(spec, generation=generation, tenant_id=tenant_id)
    outputs: list[str] = []
    stage = "load"
    booted_at = started
    try:
        response = process.wait_boot(min(deadline, clock() + config.load_timeout_seconds) - clock())
        booted_at = clock()
        raise_for_failure(response, output="")
        load_deadline = min(deadline, booted_at + config.load_timeout_seconds)
        check()
        response = process.send(payload.encoded_load, op="load", timeout=load_deadline - clock(), stage_name="load")
        outputs.append(response.output)
        raise_for_failure(response, output=_join_output(outputs))
        stage = "fit"
        check()
        response = process.send(payload.encoded_fit, op="fit", on_sent=payload.sent,
                                timeout=min(deadline, clock() + config.fit_timeout_seconds) - clock(), stage_name="fit")
        outputs.append(response.output)
        raise_for_failure(response, output=_join_output(outputs))
        stage = "rank"
        check()
        response = process.send(lambda: rank_message, op="rank",
                                timeout=min(deadline, clock() + config.rank_timeout_seconds) - clock(),
                                stage_name="rank", candidate_ids=candidate_ids)
        outputs.append(response.output)
        raise_for_failure(response, output=_join_output(outputs))
        ranking = sort(response.scores or {}, candidate_ids, limit)
        finished = clock()
        return ValidationResult(True, None, None, None, None, ranking, _join_output(outputs),
                                round((finished - started) * 1000, 3),
                                round((finished - booted_at) * 1000 * config.sandbox_cpus, 3))
    except ProjectFailure as failure:
        finished = clock()
        return ValidationResult(False, failure.stage, str(failure),
                                failure.traceback, failure.location, None, _join_output(outputs),
                                round((finished - started) * 1000, 3),
                                round((finished - booted_at) * 1000 * config.sandbox_cpus, 3))
    except SandboxTimeout as timeout:
        check()
        finished = clock()
        return ValidationResult(False, timeout.stage, str(timeout), None, None, None, _join_output(outputs),
                                round((finished - started) * 1000, 3),
                                round((finished - booted_at) * 1000 * config.sandbox_cpus, 3))
    except (SandboxDied, SandboxProtocolError) as error:
        check()  # killed because the runtime was revoked: not the project's fault
        finished = clock()
        detail = str(error)
        if isinstance(error, SandboxDied) and error.exit_code in (125, 126, 127):
            raise
        tail = error.stderr_tail if isinstance(error, SandboxDied) else ""
        if tail:
            outputs.append(tail[-2000:])
        return ValidationResult(False, stage, detail, None, None, None, _join_output(outputs),
                                round((finished - started) * 1000, 3),
                                round((finished - booted_at) * 1000 * config.sandbox_cpus, 3))
    finally:
        payload.discard()
        try:
            process.close(grace_seconds=1.0)
        finally:
            pool.forget(process)
