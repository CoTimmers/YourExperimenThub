"""One sandbox container speaking the agent protocol, the warm-sandbox pool,
and ephemeral validation runs (P1/P2).

A ``SandboxDriver`` starts the container process and kills it by name; the
Docker implementation lives here, the unit tests inject a local one that runs
the real agent as a plain subprocess."""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass, field
import os
import queue
import secrets
import subprocess
import threading
import time
from typing import Any, Callable, Protocol

from .config import Config
from .dockercli import DockerCli, SandboxSpec, sandbox_run_args
from .protocol import MAX_LINE_BYTES, AgentResponse, ProtocolViolation, encode_message, parse_response

STDERR_TAIL_BYTES = 4096


class SandboxError(Exception):
    """Base class; every subclass carries a researcher-safe message."""


class SandboxDied(SandboxError):
    def __init__(self, message: str, *, exit_code: int | None, stderr_tail: str, killed: bool):
        super().__init__(message)
        self.exit_code = exit_code
        self.stderr_tail = stderr_tail
        self.killed = killed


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


class _Oversized:
    """Queue marker: the sandbox wrote a line longer than MAX_LINE_BYTES."""


def unique_name(prefix: str) -> str:
    return f"{prefix}-{secrets.token_hex(8)}"


class SandboxProcess:
    """Reader threads around the attached `docker run -i` process plus a
    serialized ``call``. Never trusts the peer: bounded lines, strict
    parsing, kill on timeout or violation."""

    def __init__(self, process: subprocess.Popen[bytes], name: str, driver: SandboxDriver):
        self.process = process
        self.name = name
        self.driver = driver
        self.killed = False
        self._lines: queue.Queue[bytes | None | _Oversized] = queue.Queue()
        self._stderr = bytearray()
        self._stderr_lock = threading.Lock()
        self._lock = threading.Lock()
        threading.Thread(target=self._read_stdout, name=f"{name}-stdout", daemon=True).start()
        threading.Thread(target=self._read_stderr, name=f"{name}-stderr", daemon=True).start()

    # -- readers ---------------------------------------------------------------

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
                    if buffer.strip():
                        self._lines.put(bytes(buffer))
                    self._lines.put(None)
                    return
                buffer += chunk
                while True:
                    newline = buffer.find(b"\n")
                    if newline < 0:
                        break
                    line = bytes(buffer[:newline])
                    del buffer[: newline + 1]
                    if line.strip():
                        self._lines.put(line)
                if len(buffer) > MAX_LINE_BYTES:
                    self._lines.put(_Oversized())
                    self._lines.put(None)
                    return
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
        finally:
            try:
                self.process.stderr.close()
            except OSError:
                pass

    # -- lifecycle -------------------------------------------------------------

    @property
    def alive(self) -> bool:
        return self.process.poll() is None

    def stderr_tail(self) -> str:
        with self._stderr_lock:
            return bytes(self._stderr).decode("utf-8", "replace").strip()

    def kill(self) -> None:
        self.killed = True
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

    def _died(self, default: str) -> SandboxDied:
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
        return SandboxDied(message, exit_code=exit_code, stderr_tail=tail, killed=self.killed)

    def wait_boot(self, timeout: float) -> AgentResponse:
        return self._receive(timeout, expected_op="boot", stage_name="load")

    def call(self, message: dict[str, Any], timeout: float, *, stage_name: str,
             candidate_ids: list[str] | None = None) -> AgentResponse:
        with self._lock:
            if not self.alive:
                raise self._died("The sandbox exited unexpectedly.")
            try:
                assert self.process.stdin is not None
                self.process.stdin.write(encode_message(message))
                self.process.stdin.flush()
            except (BrokenPipeError, OSError):
                raise self._died("The sandbox exited before accepting the request.") from None
            return self._receive(timeout, expected_op=str(message.get("op")), stage_name=stage_name,
                                 candidate_ids=candidate_ids)

    def _receive(self, timeout: float, *, expected_op: str, stage_name: str,
                 candidate_ids: list[str] | None = None) -> AgentResponse:
        try:
            item = self._lines.get(timeout=max(0.0, timeout))
        except queue.Empty:
            self.kill()
            raise SandboxTimeout(stage_name, timeout) from None
        if item is None:
            raise self._died("The sandbox exited unexpectedly.")
        if isinstance(item, _Oversized):
            self.kill()
            raise SandboxProtocolError("The sandbox produced an oversized response.")
        try:
            return parse_response(item, expected_op=expected_op, candidate_ids=candidate_ids)
        except ProtocolViolation as error:
            self.kill()
            raise SandboxProtocolError(f"The sandbox violated the protocol: {error}") from None


def raise_for_failure(response: AgentResponse, *, output: str) -> None:
    if response.ok:
        return
    if response.error is None or response.stage == "protocol":
        raise SandboxProtocolError("The sandbox reported a protocol error: "
                                   + (response.error.message if response.error else "unknown"))
    raise ProjectFailure(response.stage, response.error.message, response.error.traceback, output,
                         response.error.location)


# --- warm pool -----------------------------------------------------------------

SandboxKey = tuple[str, str, str, str]  # experimentId, projectHash, imageTag|"base", datasetVersion


@dataclass
class Sandbox:
    key: SandboxKey
    experiment_id: str
    image: str
    process: SandboxProcess
    created_at: float
    last_used: float
    fit_ms: float = 0.0
    lock: threading.Lock = field(default_factory=threading.Lock)

    @property
    def name(self) -> str:
        return self.process.name


class PoolBusy(SandboxError):
    """No free warm slot / the sandbox is busy (503 EXECUTOR_BUSY)."""


class SandboxPool:
    def __init__(self, config: Config, driver: SandboxDriver, clock: Callable[[], float] = time.monotonic):
        self.config = config
        self.driver = driver
        self.clock = clock
        self._items: OrderedDict[SandboxKey, Sandbox] = OrderedDict()
        self._creating: dict[SandboxKey, threading.Event] = {}
        self._lock = threading.Lock()

    # -- queries ----------------------------------------------------------------

    def __len__(self) -> int:
        with self._lock:
            return len(self._items)

    def acquire(self, key: SandboxKey) -> Sandbox | None:
        """The warm sandbox for ``key`` (moved to most-recently-used), or None."""
        with self._lock:
            sandbox = self._items.get(key)
            if sandbox is None:
                return None
            if not sandbox.process.alive:
                del self._items[key]
                return None
            self._items.move_to_end(key)
            sandbox.last_used = self.clock()
            return sandbox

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

    def start_process(self, spec: SandboxSpec) -> SandboxProcess:
        process = self.driver.start(spec)
        return SandboxProcess(process, spec.name, self.driver)

    def create(self, key: SandboxKey, image: str, files: dict[str, str], dataset: dict[str, Any],
               *, deadline: float) -> Sandbox:
        """Start, load and fit a sandbox for ``key``. Replaces any sandbox of
        the same experiment; evicts the least recently used free sandbox when
        the pool is full (PoolBusy when none is free)."""
        experiment_id = key[0]
        with self._lock:
            if key in self._creating:
                event = self._creating[key]
            else:
                event = None
                self._creating[key] = threading.Event()
        if event is not None:
            event.wait(max(0.0, deadline - self.clock()))
            existing = self.acquire(key)
            if existing is not None:
                return existing
            raise PoolBusy("The sandbox for this experiment is being prepared; retry shortly.")
        try:
            self._make_room(experiment_id)
            spec = SandboxSpec(name=unique_name("yeh-sandbox"), image=image, experiment_label=experiment_id, kind="rank")
            process = self.start_process(spec)
            try:
                fit_ms = self._load_and_fit(process, files, dataset, deadline)
            except BaseException:
                process.kill()
                raise
            sandbox = Sandbox(key=key, experiment_id=experiment_id, image=image, process=process,
                              created_at=self.clock(), last_used=self.clock(), fit_ms=fit_ms)
            with self._lock:
                stale = [k for k, s in self._items.items() if s.experiment_id == experiment_id]
                for stale_key in stale:
                    self._items.pop(stale_key).process.close()
                self._items[key] = sandbox
            return sandbox
        finally:
            with self._lock:
                finished = self._creating.pop(key, None)
            if finished is not None:
                finished.set()

    def _make_room(self, experiment_id: str) -> None:
        """Called before starting a container so the container count never
        exceeds MAX_WARM_SANDBOXES."""
        with self._lock:
            for stale_key in [k for k, s in self._items.items() if s.experiment_id == experiment_id]:
                self._items.pop(stale_key).process.close()
            while len(self._items) >= self.config.max_warm_sandboxes:
                victim_key = next((k for k, s in self._items.items() if not s.lock.locked()), None)
                if victim_key is None:
                    raise PoolBusy("Every warm sandbox is busy; retry shortly.")
                self._items.pop(victim_key).process.close()

    def _load_and_fit(self, process: SandboxProcess, files: dict[str, str], dataset: dict[str, Any],
                      deadline: float) -> float:
        config = self.config
        boot_deadline = min(deadline, self.clock() + config.load_timeout_seconds)
        response = process.wait_boot(boot_deadline - self.clock())
        raise_for_failure(response, output="")
        response = process.call({"op": "load", "files": files}, boot_deadline - self.clock(), stage_name="load")
        raise_for_failure(response, output=response.output)
        fit_started = self.clock()
        fit_deadline = min(deadline, fit_started + config.fit_timeout_seconds)
        response = process.call({"op": "fit", "dataset": dataset}, fit_deadline - self.clock(), stage_name="fit")
        raise_for_failure(response, output=response.output)
        return round((self.clock() - fit_started) * 1000, 3) if response.skipped is False else 0.0

    def discard(self, sandbox: Sandbox) -> None:
        with self._lock:
            if self._items.get(sandbox.key) is sandbox:
                del self._items[sandbox.key]
        sandbox.process.kill()

    def remove_where(self, predicate: Callable[[Sandbox], bool]) -> int:
        with self._lock:
            victims = [k for k, s in self._items.items() if predicate(s)]
            removed = [self._items.pop(k) for k in victims]
        for sandbox in removed:
            sandbox.process.close(grace_seconds=0.5)
        return len(removed)

    def remove_experiment(self, experiment_id: str) -> int:
        return self.remove_where(lambda s: s.experiment_id == experiment_id)

    def remove_using_image(self, image: str) -> int:
        return self.remove_where(lambda s: s.image == image)

    def reap_idle(self) -> int:
        now = self.clock()
        idle = self.config.sandbox_idle_seconds
        return self.remove_where(
            lambda s: ((now - s.last_used) > idle and not s.lock.locked()) or not s.process.alive
        )

    def close_all(self) -> None:
        self.remove_where(lambda _s: True)

    def snapshot(self) -> list[dict[str, Any]]:
        with self._lock:
            return [
                {"experimentId": s.experiment_id, "image": s.image, "name": s.name,
                 "idleSeconds": round(self.clock() - s.last_used, 1), "busy": s.lock.locked()}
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


def run_validation(config: Config, driver: SandboxDriver, *, image: str, files: dict[str, str],
                   dataset: dict[str, Any], request: dict[str, Any], sort: Callable[..., list[dict[str, Any]]],
                   clock: Callable[[], float] = time.monotonic) -> ValidationResult:
    started = clock()
    deadline = started + config.validation_timeout_seconds
    spec = SandboxSpec(name=unique_name("yeh-validate"), image=image, experiment_label="validation", kind="validate")
    process = SandboxProcess(driver.start(spec), spec.name, driver)
    outputs: list[str] = []
    stage = "load"
    booted_at = started
    try:
        response = process.wait_boot(min(deadline, clock() + config.load_timeout_seconds) - clock())
        booted_at = clock()
        raise_for_failure(response, output="")
        load_deadline = min(deadline, booted_at + config.load_timeout_seconds)
        response = process.call({"op": "load", "files": files}, load_deadline - clock(), stage_name="load")
        outputs.append(response.output)
        raise_for_failure(response, output=_join_output(outputs))
        stage = "fit"
        response = process.call({"op": "fit", "dataset": dataset},
                                min(deadline, clock() + config.fit_timeout_seconds) - clock(), stage_name="fit")
        outputs.append(response.output)
        raise_for_failure(response, output=_join_output(outputs))
        stage = "rank"
        candidate_ids = [c["videoId"] for c in request["candidates"]]
        response = process.call({"op": "rank", "request": request},
                                min(deadline, clock() + config.rank_timeout_seconds) - clock(),
                                stage_name="rank", candidate_ids=candidate_ids)
        outputs.append(response.output)
        raise_for_failure(response, output=_join_output(outputs))
        ranking = sort(response.scores or {}, candidate_ids, int(request["limit"]))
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
        finished = clock()
        return ValidationResult(False, timeout.stage, str(timeout), None, None, None, _join_output(outputs),
                                round((finished - started) * 1000, 3),
                                round((finished - booted_at) * 1000 * config.sandbox_cpus, 3))
    except (SandboxDied, SandboxProtocolError) as error:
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
        process.close(grace_seconds=1.0)
