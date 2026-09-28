"""The operations behind the HTTP routes (P4) and the startup checks (P2/P3).

Errors are raised as HttpError(status, code, message) and rendered by the
HTTP layer; everything else is a 500 with a generic message."""

from __future__ import annotations

from contextlib import contextmanager
import hashlib
import os
import re
import threading
import time
from typing import Any, Callable, Iterator

from .builds import BuildManager, DockerBuildDriver, StorageFull
from .config import BASE_ID, SANDBOX_LABEL, Config
from .dockercli import DockerCli, DockerError
from .logs import log_event
from .sandbox import (
    DockerSandboxDriver,
    PoolBusy,
    ProjectFailure,
    SandboxDied,
    SandboxDriver,
    SandboxError,
    SandboxPool,
    SandboxProtocolError,
    SandboxTimeout,
    raise_for_failure,
    run_validation,
)
from .validation import (
    ValidationError,
    sorted_ranking,
    validate_build_id,
    validate_environment_body,
    validate_experiment_id,
    validate_image_tag,
    validate_rank_body,
    validate_validate_body,
)

BASE_CONTENT_LABEL = "yeh.base.contentHash"
BASE_BUILD_TIMEOUT_SECONDS = 1800.0
INSECURE_RUNTIMES = frozenset({"runc", "io.containerd.runc.v2"})
LOCK_REQUIREMENT_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s\\]+)")
DOCKERFILE_PYTHON_RE = re.compile(r"^FROM\s+python:(\d+\.\d+\.\d+)-slim", re.MULTILINE)


class HttpError(Exception):
    def __init__(self, status: int, code: str, message: str, *, headers: dict[str, str] | None = None,
                 extra: dict[str, Any] | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.headers = headers or {}
        self.extra = extra or {}


def read_base_manifest(sandbox_dir: str) -> tuple[dict[str, str], str]:
    """(packages {name: version}, python version) from the bundled sandbox/."""
    packages: dict[str, str] = {}
    with open(os.path.join(sandbox_dir, "requirements.lock"), encoding="utf-8") as handle:
        for line in handle:
            match = LOCK_REQUIREMENT_RE.match(line.strip())
            if match:
                packages[match.group(1)] = match.group(2)
    with open(os.path.join(sandbox_dir, "Dockerfile"), encoding="utf-8") as handle:
        match = DOCKERFILE_PYTHON_RE.search(handle.read())
    if not match or not packages:
        raise RuntimeError(f"{sandbox_dir} does not look like the sandbox build context")
    return packages, match.group(1)


def base_content_hash(sandbox_dir: str) -> str:
    """Hash of every file that ends up in the base image (build inputs)."""
    digest = hashlib.sha256()
    for relative in ("Dockerfile", "requirements.lock"):
        digest.update(relative.encode() + b"\0")
        with open(os.path.join(sandbox_dir, relative), "rb") as handle:
            digest.update(handle.read())
    for root_name in ("agent", "yeh"):
        root = os.path.join(sandbox_dir, root_name)
        for directory, dirs, files in os.walk(root):
            dirs[:] = sorted(d for d in dirs if d != "__pycache__")
            for name in sorted(files):
                if not name.endswith(".py"):
                    continue
                path = os.path.join(directory, name)
                digest.update(os.path.relpath(path, sandbox_dir).encode() + b"\0")
                with open(path, "rb") as handle:
                    digest.update(handle.read())
    return digest.hexdigest()[:32]


class ExecutorService:
    def __init__(self, config: Config, cli: DockerCli, *, sandbox_driver: SandboxDriver | None = None,
                 build_driver: Any = None, clock: Callable[[], float] = time.monotonic,
                 log: Callable[..., None] = log_event):
        self.config = config
        self.cli = cli
        self.clock = clock
        self.log = log
        self.base_packages, self.base_python = read_base_manifest(config.sandbox_dir)
        self.pool = SandboxPool(config, sandbox_driver or DockerSandboxDriver(cli, config), clock)
        self.builds = BuildManager(config, build_driver or DockerBuildDriver(cli, config), config.base_image_tag,
                                   self.base_packages, clock, log)
        self._execution_slots = threading.BoundedSemaphore(config.max_concurrent_executions)
        self._validation_slots = threading.BoundedSemaphore(config.max_concurrent_validations)
        self._active = 0
        self._active_lock = threading.Lock()
        self._image_cache: dict[str, float] = {}
        self._stop = threading.Event()
        self.base_ready = False
        self.base_building = False
        self.base_error: str | None = None
        self.docker_version = ""
        self.insecure_runtime = False

    # -- startup / shutdown -----------------------------------------------------------

    def startup(self, *, ensure_base: bool = True, start_reaper: bool = True) -> None:
        config = self.config
        try:
            self.docker_version = self.cli.server_version()
            runtimes = self.cli.runtimes()
        except DockerError as error:
            raise SystemExit(f"cannot reach the Docker daemon: {error}") from None
        registered = sorted(runtimes)
        if config.sandbox_runtime not in runtimes:
            raise SystemExit(
                f"SANDBOX_RUNTIME={config.sandbox_runtime!r} is not registered with the Docker daemon "
                f"(registered: {', '.join(registered) or 'none'}). Install gVisor with scripts/install-gvisor.sh, "
                "or — for development only — set SANDBOX_RUNTIME=runc and EXECUTOR_ALLOW_INSECURE_RUNTIME=true."
            )
        if config.sandbox_runtime in INSECURE_RUNTIMES:
            if not config.allow_insecure_runtime:
                raise SystemExit(
                    f"SANDBOX_RUNTIME={config.sandbox_runtime!r} offers no kernel isolation for researcher code and is "
                    "refused. Install gVisor (scripts/install-gvisor.sh) or set EXECUTOR_ALLOW_INSECURE_RUNTIME=true "
                    "for a development machine only."
                )
            self.insecure_runtime = True
            self.log("insecure_runtime", level="warning", runtime=config.sandbox_runtime, detail=(
                "Researcher code runs under runc with only namespaces/seccomp between it and the host kernel. "
                "NEVER use this in production; install gVisor."
            ))
        removed = self.cleanup_orphans()
        self.log("startup", dockerVersion=self.docker_version, runtime=config.sandbox_runtime,
                 registeredRuntimes=registered, orphanSandboxesRemoved=removed, baseImage=config.base_image_tag,
                 basePython=self.base_python, basePackages=len(self.base_packages))
        self._check_scratch_dir()
        if ensure_base:
            self.ensure_base_image()
        if start_reaper:
            threading.Thread(target=self._reaper, name="reaper", daemon=True).start()

    def _check_scratch_dir(self) -> None:
        """Environment layers are spooled here during builds; refuse to start
        rather than fail every build later (the container's rootfs is
        read-only — mount a volume or tmpfs at EXECUTOR_SCRATCH_DIR)."""
        path = self.config.scratch_dir
        try:
            os.makedirs(path, exist_ok=True)
            probe = os.path.join(path, ".write-probe")
            with open(probe, "wb") as handle:
                handle.write(b"ok")
            os.unlink(probe)
        except OSError as error:
            raise SystemExit(
                f"EXECUTOR_SCRATCH_DIR={path!r} is not writable ({error}); mount a volume (compose: executor_scratch) "
                "or a tmpfs there."
            ) from None
        # Leftover spools from a previous crash.
        for name in os.listdir(path):
            if name.startswith("yeh-env-") and name.endswith(".tar"):
                try:
                    os.unlink(os.path.join(path, name))
                except OSError:
                    pass

    def cleanup_orphans(self) -> int:
        ids = self.cli.list_containers(f"{SANDBOX_LABEL}=1")
        if ids:
            self.cli.remove_containers(ids)
        return len(ids)

    def ensure_base_image(self) -> None:
        expected = base_content_hash(self.config.sandbox_dir)
        labels = self.cli.image_labels(self.config.base_image_tag)
        if labels is not None and labels.get(BASE_CONTENT_LABEL) == expected:
            self.base_ready = True
            self.log("base_image_ready", tag=self.config.base_image_tag, contentHash=expected)
            return
        reason = "missing" if labels is None else "content changed"
        self.log("base_image_build_started", tag=self.config.base_image_tag, reason=reason, contentHash=expected)
        self.base_building = True
        threading.Thread(target=self._build_base, args=(expected,), name="base-build", daemon=True).start()

    def _build_base(self, expected: str) -> None:
        started = self.clock()
        try:
            self.cli.build_image(self.config.base_image_tag, context_dir=self.config.sandbox_dir,
                                 labels={"yeh.base.id": BASE_ID, BASE_CONTENT_LABEL: expected}, network=None,
                                 timeout=BASE_BUILD_TIMEOUT_SECONDS)
        except DockerError as error:
            self.base_error = str(error)[-1000:]
            self.log("base_image_build_failed", level="error", error=self.base_error)
        else:
            self.base_ready = True
            self.base_error = None
            self.log("base_image_ready", tag=self.config.base_image_tag, contentHash=expected,
                     durationMs=round((self.clock() - started) * 1000))
        finally:
            self.base_building = False

    def _reaper(self) -> None:
        while not self._stop.wait(5.0):
            try:
                reaped = self.pool.reap_idle()
                if reaped:
                    self.log("sandboxes_reaped", count=reaped)
                self.builds.prune()
            except Exception as error:  # noqa: BLE001
                self.log("reaper_error", level="warning", error=str(error))

    def shutdown(self) -> None:
        self._stop.set()
        self.pool.close_all()

    # -- readiness ---------------------------------------------------------------------

    def readiness(self) -> tuple[int, dict[str, Any]]:
        env_bytes = self.builds.env_bytes()
        with self._active_lock:
            active = self._active
        ready = self.base_ready and active < self.config.max_concurrent_executions
        body: dict[str, Any] = {
            "ready": ready,
            "runtime": self.config.sandbox_runtime,
            "insecureRuntime": self.insecure_runtime,
            "bases": [{"id": BASE_ID, "ready": self.base_ready}],
            "envBytes": env_bytes,
            "envLimitBytes": self.config.env_total_max_bytes,
            "warmSandboxes": len(self.pool),
            "maxWarmSandboxes": self.config.max_warm_sandboxes,
            "activeExecutions": active,
            "maxConcurrentExecutions": self.config.max_concurrent_executions,
            "dockerVersion": self.docker_version,
            "baseBuilding": self.base_building,
        }
        if self.base_error:
            body["baseError"] = self.base_error
        return (200 if ready else 503), body

    def bases(self) -> dict[str, Any]:
        packages = [{"name": name, "version": version} for name, version in sorted(self.base_packages.items())]
        return {"items": [{"id": BASE_ID, "python": self.base_python, "packages": packages}]}

    # -- helpers -----------------------------------------------------------------------

    def _require_base_ready(self) -> None:
        if not self.base_ready:
            raise HttpError(503, "BASE_NOT_READY", "The sandbox base image is not ready yet"
                            + (f": {self.base_error}" if self.base_error else "."), headers={"Retry-After": "30"})

    def _resolve_image(self, image_tag: str | None) -> str:
        if image_tag is None:
            return self.config.base_image_tag
        now = self.clock()
        if self._image_cache.get(image_tag, 0.0) > now:
            return image_tag
        labels = self.builds.driver.image_labels(image_tag)
        if labels is None or labels.get("yeh.env") != "1":
            raise HttpError(404, "IMAGE_NOT_FOUND", f"Environment image {image_tag} does not exist on this executor.")
        self._image_cache[image_tag] = now + 60.0
        return image_tag

    @contextmanager
    def _execution_slot(self) -> Iterator[None]:
        if not self._execution_slots.acquire(timeout=self.config.execution_queue_timeout_seconds):
            raise HttpError(503, "EXECUTOR_BUSY", "The executor is at its concurrency limit; retry shortly.",
                            headers={"Retry-After": "1"})
        with self._active_lock:
            self._active += 1
        try:
            yield
        finally:
            with self._active_lock:
                self._active -= 1
            self._execution_slots.release()

    def _map_sandbox_error(self, error: SandboxError, stage: str) -> HttpError:
        if isinstance(error, ProjectFailure):
            return HttpError(422, "PROJECT_ERROR", error.args[0] if error.args else str(error), extra={
                "stage": error.stage, "traceback": error.traceback, "output": error.output, "location": error.location,
            })
        if isinstance(error, SandboxTimeout):
            return HttpError(504, "TIMEOUT", str(error), extra={"stage": error.stage})
        if isinstance(error, PoolBusy):
            return HttpError(503, "EXECUTOR_BUSY", str(error), headers={"Retry-After": "2"})
        if isinstance(error, SandboxDied) and error.exit_code in (125, 126, 127):
            self.log("sandbox_start_failed", level="error", detail=error.stderr_tail[-500:])
            return HttpError(500, "SANDBOX_START_FAILED", "The sandbox could not be started; see executor logs.")
        if isinstance(error, (SandboxDied, SandboxProtocolError)):
            return HttpError(422, "PROJECT_ERROR", str(error), extra={
                "stage": stage, "traceback": "",
                "output": (error.stderr_tail[-2000:] if isinstance(error, SandboxDied) else ""),
                "location": None,
            })
        return HttpError(500, "INTERNAL", "Sandbox execution failed.")

    # -- operations ----------------------------------------------------------------------

    def validate_project(self, body: Any) -> dict[str, Any]:
        try:
            data = validate_validate_body(body)
        except ValidationError as error:
            raise HttpError(400, "VALIDATION", str(error)) from None
        self._require_base_ready()
        image = self._resolve_image(data["imageTag"])
        with self._execution_slot():
            if not self._validation_slots.acquire(timeout=self.config.execution_queue_timeout_seconds):
                raise HttpError(503, "EXECUTOR_BUSY", "Too many validations are running; retry shortly.",
                                headers={"Retry-After": "2"})
            try:
                try:
                    result = run_validation(self.config, self.pool.driver, image=image, files=data["files"],
                                            dataset=data["dataset"], request=data["request"], sort=sorted_ranking,
                                            clock=self.clock)
                except SandboxError as error:
                    raise self._map_sandbox_error(error, "load") from None
            finally:
                self._validation_slots.release()
        response: dict[str, Any] = {
            "valid": result.valid, "output": result.output, "durationMs": result.duration_ms, "cpuMs": result.cpu_ms,
        }
        if result.valid:
            response["ranking"] = result.ranking
        else:
            response.update({"stage": result.stage, "error": result.error, "traceback": result.traceback or "",
                             "location": result.location})
        return response

    def rank(self, body: Any) -> dict[str, Any]:
        try:
            data = validate_rank_body(body)
        except ValidationError as error:
            raise HttpError(400, "VALIDATION", str(error)) from None
        self._require_base_ready()
        image = self._resolve_image(data["imageTag"])
        key = (data["experimentId"], data["projectHash"], data["imageTag"] or "base", data["datasetVersion"])
        request = data["request"]
        candidate_ids = [candidate["videoId"] for candidate in request["candidates"]]
        started = self.clock()
        with self._execution_slot():
            sandbox = self.pool.acquire(key)
            warm = sandbox is not None
            charged_seconds = 0.0
            fit_ms: float | None = None
            if sandbox is None:
                sandbox = self.pool.wait_for_creation(key, self.config.execution_queue_timeout_seconds)
                if sandbox is not None:
                    warm = True
            if sandbox is None:
                if self.pool.is_creating(key):
                    # Another request (possibly one whose client already gave
                    # up) is loading + fitting this key; that work continues
                    # in its thread and the sandbox becomes warm when done.
                    # Do not pile more threads/slots onto the same key.
                    raise HttpError(503, "EXECUTOR_BUSY", "The sandbox for this experiment is being prepared; retry shortly.",
                                    headers={"Retry-After": "5"})
                if data["files"] is None:
                    raise HttpError(409, "SANDBOX_COLD", "No warm sandbox for this experiment; resend with files and dataset.")
                creation_started = self.clock()
                deadline = creation_started + self.config.load_timeout_seconds + self.config.fit_timeout_seconds
                try:
                    sandbox = self.pool.create(key, image, data["files"], data["dataset"], deadline=deadline)
                except SandboxError as error:
                    raise self._map_sandbox_error(error, "load") from None
                charged_seconds += self.clock() - creation_started
                fit_ms = sandbox.fit_ms
            if not sandbox.lock.acquire(timeout=self.config.execution_queue_timeout_seconds):
                raise HttpError(503, "EXECUTOR_BUSY", "The experiment's sandbox is busy; retry shortly.",
                                headers={"Retry-After": "1"})
            try:
                rank_started = self.clock()
                try:
                    response = sandbox.process.call({"op": "rank", "request": request},
                                                    self.config.rank_timeout_seconds, stage_name="rank",
                                                    candidate_ids=candidate_ids)
                except SandboxError as error:
                    self.pool.discard(sandbox)
                    raise self._map_sandbox_error(error, "rank") from None
                finally:
                    charged_seconds += self.clock() - rank_started
                    sandbox.last_used = self.clock()
            finally:
                sandbox.lock.release()
            try:
                raise_for_failure(response, output=response.output)
            except SandboxProtocolError as error:
                self.pool.discard(sandbox)
                raise self._map_sandbox_error(error, "rank") from None
            except ProjectFailure as error:
                raise self._map_sandbox_error(error, "rank") from None
        result: dict[str, Any] = {
            "ranking": sorted_ranking(response.scores or {}, candidate_ids, int(request["limit"])),
            "warm": warm,
            "durationMs": round((self.clock() - started) * 1000, 3),
            "cpuMs": round(charged_seconds * 1000 * self.config.sandbox_cpus, 3),
        }
        if fit_ms is not None:
            result["fitMs"] = fit_ms
        return result

    def delete_sandboxes(self, experiment_id: Any) -> None:
        try:
            experiment = validate_experiment_id(experiment_id)
        except ValidationError as error:
            raise HttpError(400, "VALIDATION", str(error)) from None
        removed = self.pool.remove_experiment(experiment)
        self.log("sandboxes_removed", experimentId=experiment, count=removed)

    def create_environment(self, body: Any) -> tuple[int, dict[str, Any]]:
        try:
            data = validate_environment_body(body, self.base_packages)
        except ValidationError as error:
            raise HttpError(400, "VALIDATION", str(error)) from None
        self._require_base_ready()
        try:
            return self.builds.request(data["requirements"])
        except StorageFull as error:
            raise HttpError(507, "ENV_STORAGE_FULL", str(error)) from None
        except DockerError as error:
            self.log("environment_request_failed", level="error", error=str(error))
            raise HttpError(500, "INTERNAL", "Could not start the environment build.") from None

    def build_status(self, build_id: Any) -> dict[str, Any]:
        try:
            identifier = validate_build_id(build_id)
        except ValidationError as error:
            raise HttpError(400, "VALIDATION", str(error)) from None
        status = self.builds.status(identifier)
        if status is None:
            raise HttpError(404, "BUILD_NOT_FOUND", "Unknown build (the executor may have restarted); start it again.")
        return status

    def image_info(self, image_tag: Any) -> dict[str, Any]:
        try:
            tag = validate_image_tag(image_tag)
        except ValidationError as error:
            raise HttpError(400, "VALIDATION", str(error)) from None
        info = self.builds.image_info(tag)
        if info is None:
            raise HttpError(404, "IMAGE_NOT_FOUND", f"Environment image {tag} does not exist on this executor.")
        return info

    def delete_image(self, image_tag: Any) -> None:
        try:
            tag = validate_image_tag(image_tag)
        except ValidationError as error:
            raise HttpError(400, "VALIDATION", str(error)) from None
        stopped = self.pool.remove_using_image(tag)
        self._image_cache.pop(tag, None)
        try:
            removed = self.builds.delete_image(tag)
        except DockerError as error:
            self.log("image_delete_failed", level="error", imageTag=tag, error=str(error))
            raise HttpError(500, "INTERNAL", "Could not delete the environment image; see executor logs.") from None
        self.log("image_deleted", imageTag=tag, removed=removed, sandboxesStopped=stopped)
