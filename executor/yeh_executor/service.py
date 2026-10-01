"""The operations behind the HTTP routes (P4) and the startup checks (P2/P3).

Errors are raised as HttpError(status, code, message) and rendered by the
HTTP layer; everything else is a 500 with a generic message."""

from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import os
import re
import threading
import time
from typing import Any, Callable, Iterator

from .budget import ByteBudget, Reservation, budget_report, sandbox_budget_exceeds_host
from .builds import BuildManager, BuildQueueFull, DockerBuildDriver, StorageFull
from .config import BASE_ID, SANDBOX_LABEL, Config
from .dockercli import DockerCli, DockerError, SandboxSpec, sandbox_run_args
from .logs import log_event
from .protocol import AgentResponse
from .sandbox import (
    ColdPayload,
    DockerSandboxDriver,
    PoolBusy,
    ProjectFailure,
    Sandbox,
    SandboxDied,
    SandboxDriver,
    SandboxError,
    SandboxPool,
    SandboxProtocolError,
    SandboxRevoked,
    SandboxTimeout,
    encode_payload,
    raise_for_failure,
    run_validation,
    unique_name,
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
# gVisor's sentry answers syslog(2) READ_ALL — with no capability check — with
# its own fake boot log whose first line is always this (pkg/sentry/kernel/
# syslog.go: "<6>[%11.6f] %s" with 0.0 and "Starting gVisor..."). /proc/version
# carries gVisor's fixed version string ("#1 SMP Sun Jan 10 15:06:54 PST 2016",
# release "4.4.0" in older and "4.19.0-gvisor" in newer releases), a fallback
# when a seccomp profile is enforced inside the sandbox (runsc --oci-seccomp)
# and syslog(2) is refused.
GVISOR_SYSLOG_FIRST_LINE_RE = re.compile(r"^(?:<\d+>)?\[\s*0\.0+\]\s+Starting gVisor\.\.\.\s*$")
GVISOR_VERSION_MARKERS = ("-gvisor ", "#1 SMP Sun Jan 10 15:06:54 PST 2016")
CANARY_OUTPUT_MAX_BYTES = 64 * 1024
RUNTIME_RETRY_SECONDS = 60.0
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


class _WarmSandboxGone(Exception):
    """A warm sandbox was dead before its call started (internal: retry)."""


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


def host_kernel_identity() -> dict[str, str]:
    """The executor's own kernel as seen from its container (runc shares the
    host kernel, so a sandbox showing the same boot id is not isolated)."""
    identity = {"procVersion": "", "bootId": ""}
    for key, path in (("procVersion", "/proc/version"), ("bootId", "/proc/sys/kernel/random/boot_id")):
        try:
            with open(path, encoding="utf-8", errors="replace") as handle:
                identity[key] = handle.read(512).strip()
        except OSError:
            pass
    return identity


def assess_isolation(isolation: str, probe: dict[str, Any], host: dict[str, str]) -> tuple[bool, str]:
    """Decide from a canary report whether sandboxes really run under the
    required isolation. Pure function (unit-tested with fake reports)."""
    syslog = probe.get("syslog") if isinstance(probe.get("syslog"), str) else ""
    version = probe.get("procVersion") if isinstance(probe.get("procVersion"), str) else ""
    boot_id = probe.get("bootId") if isinstance(probe.get("bootId"), str) else ""
    host_boot = host.get("bootId", "")
    if boot_id and host_boot and boot_id == host_boot:
        return False, "the sandbox runs on the executor's own (host) kernel: same boot id"
    if isolation == "vm":
        if not boot_id or not host_boot:
            return False, "could not compare the sandbox's boot id with the host's"
        return True, f"separate kernel ({version[:120] or 'unknown version'})"
    if version and version == host.get("procVersion"):
        return False, "the sandbox reports the executor's own (host) kernel version"
    first_line = syslog.strip().splitlines()[0] if syslog.strip() else ""
    if GVISOR_SYSLOG_FIRST_LINE_RE.match(first_line):
        return True, "gVisor kernel log signature (\"Starting gVisor...\")"
    if any(marker in version for marker in GVISOR_VERSION_MARKERS):
        return True, f"gVisor kernel version signature ({version[:120]})"
    seen = first_line[:120] or f"no kernel log (errno {probe.get('syslogErrno')})"
    return False, f"no gVisor signature: kernel log starts with {seen!r}, /proc/version is {version[:120]!r}"


class DockerRuntimeProbe:
    """Runs the fixed canary command in a sandbox started with exactly the
    options of a researcher sandbox and returns its JSON report."""

    def __init__(self, cli: DockerCli, config: Config):
        self.cli = cli
        self.config = config

    def __call__(self) -> dict[str, Any]:
        spec = SandboxSpec(name=unique_name("yeh-canary"), image=self.config.base_image_tag,
                           experiment_label="canary", kind="canary")
        try:
            completed = self.cli.run(sandbox_run_args(self.config, spec), timeout=self.config.runtime_check_timeout_seconds)
        finally:
            for action in (self.cli.kill_container, self.cli.remove_container):
                try:
                    action(spec.name)
                except Exception:  # noqa: BLE001 - already gone (--rm)
                    pass
        raw = completed.stdout[-CANARY_OUTPUT_MAX_BYTES:].decode("utf-8", "replace").strip().splitlines()
        try:
            report = json.loads(raw[-1]) if raw else None
        except ValueError:
            report = None
        if not isinstance(report, dict):
            raise ValueError("the runtime canary printed no report")
        return report


class ExecutorService:
    def __init__(self, config: Config, cli: DockerCli, *, sandbox_driver: SandboxDriver | None = None,
                 build_driver: Any = None, clock: Callable[[], float] = time.monotonic,
                 log: Callable[..., None] = log_event,
                 runtime_probe: Callable[[], dict[str, Any]] | None = None,
                 host_identity: Callable[[], dict[str, str]] = host_kernel_identity,
                 on_fatal: Callable[[str], None] | None = None):
        self.config = config
        self.cli = cli
        self.clock = clock
        self.log = log
        # Where the startup budget check reads the cgroup limits (tests point it elsewhere).
        self.cgroup_root = "/"
        self.base_packages, self.base_python = read_base_manifest(config.sandbox_dir)
        self.pool = SandboxPool(config, sandbox_driver or DockerSandboxDriver(cli, config), clock, log)
        self.runtime_probe = runtime_probe or DockerRuntimeProbe(cli, config)
        self.host_identity = host_identity
        self.on_fatal = on_fatal
        self.runtime_verified = False
        self.runtime_detail = "not checked yet"
        self.runtime_checked_at: float | None = None
        self.fatal_error: str | None = None
        # Builds take their memory from the pool's sandbox memory budget.
        self.builds = BuildManager(config, build_driver or DockerBuildDriver(cli, config), config.base_image_tag,
                                   self.base_packages, clock, log, reserve_memory=self.pool.reserve_memory)
        # C-2: request bodies are admitted against this budget before they
        # are read (httpserver) and give it back as they are handed over.
        self.body_budget = ByteBudget(config.body_budget_bytes)
        self._execution_slots = threading.BoundedSemaphore(config.max_concurrent_executions)
        self._validation_slots = threading.BoundedSemaphore(config.max_concurrent_validations)
        self._active = 0
        self._active_lock = threading.Lock()
        self._tenant_active: dict[str, int] = {}
        self._tenant_cond = threading.Condition()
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
            self.runtime_detail = f"{config.sandbox_runtime}: no kernel isolation (EXECUTOR_ALLOW_INSECURE_RUNTIME=true)"
            self.log("insecure_runtime", level="warning", runtime=config.sandbox_runtime, detail=(
                "Researcher code runs under runc with only namespaces/seccomp between it and the host kernel. "
                "NEVER use this in production; install gVisor."
            ))
        removed = self.cleanup_orphans()
        self.log("startup", dockerVersion=self.docker_version, runtime=config.sandbox_runtime,
                 registeredRuntimes=registered, orphanSandboxesRemoved=removed, baseImage=config.base_image_tag,
                 basePython=self.base_python, basePackages=len(self.base_packages))
        self._check_scratch_dir()
        self.builds.env_bytes(fresh=True)  # /readyz reports the cached value
        fits, budget = budget_report(config, self.cgroup_root)
        if fits:
            self.log("resource_budget_ok", **budget)
            if sandbox_budget_exceeds_host(config, self.cgroup_root):
                self.log("sandbox_memory_budget_exceeds_host", level="warning", **budget, detail=(
                    "The sandbox memory budget alone is larger than this machine's RAM: set SANDBOX_MEMORY_BUDGET_MB "
                    "(or lower MAX_WARM_SANDBOXES, MAX_CONCURRENT_VALIDATIONS, SANDBOX_MEMORY_MB, BUILD_MEMORY_MB) to "
                    "what the host can give the sandboxes beside the rest of the stack (OPERATIONS.md \"Sizing\")."))
        else:
            detail = (
                "The container's mem_limit / pids_limit is below the executor's worst case: raise EXECUTOR_MEM_LIMIT "
                "(pids_limit) or lower EXECUTOR_BODY_BUDGET_MB, MAX_WARM_SANDBOXES, MAX_CONCURRENT_VALIDATIONS, "
                "MAX_CONCURRENT_BUILDS or MAX_CONNECTION_THREADS (executor/README.md \"Process and memory budget\").")
            self.log("resource_budget_exceeds_limits", level="error", **budget, detail=detail)
            # REVIEW-2A P-A2: an over-committed budget ends in an OOM kill under load; refuse instead.
            raise SystemExit(f"refusing to start: {detail}")
        building = self.ensure_base_image() if ensure_base else False
        # A background base build runs the canary itself once it is done.
        if self.needs_runtime_check and self.base_ready and not building:
            refusal = self.verify_runtime()
            if refusal:
                raise SystemExit(refusal)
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

    def ensure_base_image(self) -> bool:
        """Marks the base ready, or starts building it in the background
        (returns True then)."""
        expected = base_content_hash(self.config.sandbox_dir)
        labels = self.cli.image_labels(self.config.base_image_tag)
        if labels is not None and labels.get(BASE_CONTENT_LABEL) == expected:
            self.base_ready = True
            self.log("base_image_ready", tag=self.config.base_image_tag, contentHash=expected)
            return False
        reason = "missing" if labels is None else "content changed"
        self.log("base_image_build_started", tag=self.config.base_image_tag, reason=reason, contentHash=expected)
        self.base_building = True
        threading.Thread(target=self._build_base, args=(expected,), name="base-build", daemon=True).start()
        return True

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
            if self.needs_runtime_check:
                refusal = self.verify_runtime()
                if refusal:
                    self._fatal(refusal)
        finally:
            self.base_building = False

    # -- runtime verification (the canary) ------------------------------------------------

    @property
    def needs_runtime_check(self) -> bool:
        """Every runtime not explicitly accepted as insecure must prove its
        isolation: the runtime name alone proves nothing (a daemon can
        register runc under any name)."""
        return self.config.sandbox_runtime not in INSECURE_RUNTIMES

    @property
    def runtime_ok(self) -> bool:
        return self.fatal_error is None and (self.runtime_verified or self.insecure_runtime)

    def check_runtime(self) -> tuple[bool | None, str]:
        """(True, detail) isolation proven; (False, detail) the canary ran
        and showed no isolation; (None, detail) the canary could not run."""
        try:
            report = self.runtime_probe()
        except (DockerError, ValueError, OSError) as error:
            return None, f"the runtime canary could not run: {str(error)[:300]}"
        return assess_isolation(self.config.sandbox_isolation, report, self.host_identity())

    def verify_runtime(self) -> str | None:
        """Runs the canary and updates the runtime state. Returns a refusal
        message when the executor must not accept work (and may not start)."""
        config = self.config
        verified, detail = self.check_runtime()
        self.runtime_checked_at = self.clock()
        if verified:
            self.runtime_verified = True
            self.insecure_runtime = False
            self.runtime_detail = detail
            self.log("runtime_verified", runtime=config.sandbox_runtime, isolation=config.sandbox_isolation, detail=detail)
            return None
        self.runtime_verified = False
        self.runtime_detail = detail
        if config.allow_insecure_runtime:
            self.insecure_runtime = True
            self.log("insecure_runtime", level="warning", runtime=config.sandbox_runtime, detail=(
                f"SANDBOX_RUNTIME={config.sandbox_runtime!r} did not prove {config.sandbox_isolation} isolation "
                f"({detail}); accepted because EXECUTOR_ALLOW_INSECURE_RUNTIME=true. NEVER use this in production."
            ))
            return None
        message = (
            f"SANDBOX_RUNTIME={config.sandbox_runtime!r} did not prove {config.sandbox_isolation} isolation: {detail}. "
            "Researcher code is refused. Check that gVisor is installed and registered under that name "
            "(scripts/install-gvisor.sh, `docker run --rm --runtime=runsc busybox dmesg` must print \"Starting gVisor...\"), "
            "or — for a development machine only — set SANDBOX_RUNTIME=runc and EXECUTOR_ALLOW_INSECURE_RUNTIME=true."
        )
        self.log("runtime_verification_failed", level="error", runtime=config.sandbox_runtime, detail=detail)
        return message

    def _fatal(self, message: str) -> None:
        self.fatal_error = message
        self.log("startup_refused", level="error", error=message)
        if self.on_fatal is not None:
            self.on_fatal(message)

    def _recheck_runtime(self) -> None:
        """Periodic re-verification: a runtime that stops proving isolation
        stops accepting work; a canary that cannot run keeps the last verdict
        and is retried soon."""
        if not self.needs_runtime_check or self.insecure_runtime or not self.base_ready or self.fatal_error:
            return
        now = self.clock()
        interval = self.config.runtime_recheck_seconds if self.runtime_verified else RUNTIME_RETRY_SECONDS
        if self.runtime_checked_at is not None and now - self.runtime_checked_at < interval:
            return
        verified, detail = self.check_runtime()
        self.runtime_checked_at = self.clock()
        if verified is None:
            self.log("runtime_recheck_failed", level="warning", detail=detail)
            if self.runtime_verified:
                self.runtime_checked_at = now - self.config.runtime_recheck_seconds + RUNTIME_RETRY_SECONDS
            return
        if verified and not self.runtime_verified:
            self.log("runtime_verified", runtime=self.config.sandbox_runtime, detail=detail)
        elif not verified and self.runtime_verified:
            self.log("runtime_verification_lost", level="error", runtime=self.config.sandbox_runtime, detail=detail)
            # Refuse new work first, then kill everything that runs and bump
            # the pool generation: a request that passed its check before
            # this line can neither keep nor create a sandbox (P-2).
            self.runtime_verified = False
            self.runtime_detail = detail
            self.pool.close_all(revoke=True)
        self.runtime_verified = bool(verified)
        self.runtime_detail = detail

    def _reaper(self) -> None:
        while not self._stop.wait(5.0):
            try:
                reaped = self.pool.reap_idle()
                if reaped:
                    self.log("sandboxes_reaped", count=reaped)
                self.builds.prune()
                self._recheck_runtime()
            except Exception as error:  # noqa: BLE001
                self.log("reaper_error", level="warning", error=str(error))

    def shutdown(self) -> None:
        self._stop.set()
        self.pool.close_all()

    # -- readiness ---------------------------------------------------------------------

    def readiness(self) -> tuple[int, dict[str, Any]]:
        env_bytes = self.builds.env_bytes(cached=True)
        with self._active_lock:
            active = self._active
        ready = self.base_ready and self.runtime_ok and active < self.config.max_concurrent_executions
        body: dict[str, Any] = {
            "ready": ready,
            "runtime": self.config.sandbox_runtime,
            # True unless the canary proved kernel isolation (or while it has
            # not run yet): never claims isolation that was not observed.
            "insecureRuntime": self.insecure_runtime or not self.runtime_verified,
            "runtimeVerified": self.runtime_verified,
            "runtimeIsolation": "none" if self.insecure_runtime else self.config.sandbox_isolation,
            "runtimeDetail": (self.fatal_error or self.runtime_detail)[:500],
            "bases": [{"id": BASE_ID, "ready": self.base_ready}],
            "envBytes": env_bytes,
            "envLimitBytes": self.config.env_total_max_bytes,
            "warmSandboxes": len(self.pool),
            "maxWarmSandboxes": self.config.max_warm_sandboxes,
            "activeExecutions": active,
            "maxConcurrentExecutions": self.config.max_concurrent_executions,
            "maxExecutionsPerTenant": self.config.max_executions_per_tenant,
            "maxWarmSandboxesPerTenant": self.config.max_warm_sandboxes_per_tenant,
            "pendingBuilds": self.builds.pending_count(),
            "maxPendingBuilds": self.config.max_pending_builds,
            "bodyBytesInFlight": self.body_budget.in_use,
            "bodyBudgetBytes": self.config.body_budget_bytes,
            "sandboxMemoryInUseMb": self.pool.memory.in_use,
            "sandboxMemoryBudgetMb": self.config.sandbox_memory_budget_mb,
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

    def _require_base_ready(self) -> int:
        """Admission check; returns the pool generation the request runs
        under. The generation is read BEFORE the verdict: a revocation flips
        the verdict before it bumps the generation, so a request can never
        carry the new generation without having seen the lost verdict."""
        generation = self.pool.generation
        if not self.base_ready:
            raise HttpError(503, "BASE_NOT_READY", "The sandbox base image is not ready yet"
                            + (f": {self.base_error}" if self.base_error else "."), headers={"Retry-After": "30"})
        if not self.runtime_ok:
            raise self._runtime_unverified()
        return generation

    def _runtime_unverified(self) -> HttpError:
        return HttpError(503, "RUNTIME_UNVERIFIED",
                         f"The sandbox runtime has not proven its isolation: {self.fatal_error or self.runtime_detail}",
                         headers={"Retry-After": "30"})

    def _require_generation(self, generation: int) -> None:
        """Re-checked in the held slot right before researcher code is
        called (P-2): the verdict still holds and nothing was revoked since
        the request was admitted."""
        if not self.runtime_ok or generation != self.pool.generation:
            raise SandboxRevoked()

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
    def _tenant_slot(self, tenant_id: str) -> Iterator[None]:
        """At most MAX_EXECUTIONS_PER_TENANT rank/validate calls in flight per
        researcher, so one researcher cannot hold every execution slot."""
        limit = self.config.max_executions_per_tenant
        # Real time, like the global semaphore's wait (self.clock is the
        # injectable clock of the warm pool's bookkeeping).
        deadline = time.monotonic() + self.config.execution_queue_timeout_seconds
        with self._tenant_cond:
            while self._tenant_active.get(tenant_id, 0) >= limit:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise HttpError(503, "EXECUTOR_BUSY",
                                    f"This researcher already has {limit} sandbox executions in flight; retry shortly.",
                                    headers={"Retry-After": "1"})
                self._tenant_cond.wait(remaining)
            self._tenant_active[tenant_id] = self._tenant_active.get(tenant_id, 0) + 1
        try:
            yield
        finally:
            with self._tenant_cond:
                left = self._tenant_active.get(tenant_id, 1) - 1
                if left > 0:
                    self._tenant_active[tenant_id] = left
                else:
                    self._tenant_active.pop(tenant_id, None)
                self._tenant_cond.notify_all()

    @contextmanager
    def _execution_slot(self, tenant_id: str) -> Iterator[None]:
        # The tenant's own cap first: a tenant over it never waits on (or
        # holds) one of the global slots.
        with self._tenant_slot(tenant_id):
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
        if isinstance(error, SandboxRevoked):
            return self._runtime_unverified()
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

    @staticmethod
    def _shrink_to(reservation: Reservation | None, nbytes: int) -> Callable[[], None]:
        def shrink() -> None:
            if reservation is not None:
                reservation.shrink(nbytes)
        return shrink

    def validate_project(self, body: Any, *, reservation: Reservation | None = None) -> dict[str, Any]:
        try:
            data = validate_validate_body(body)
        except ValidationError as error:
            raise HttpError(400, "VALIDATION", str(error)) from None
        del body  # the parsed body lives on only through `data`, part by part
        generation = self._require_base_ready()
        image = self._resolve_image(data["imageTag"])
        request = data.pop("request")
        candidate_ids = [candidate["videoId"] for candidate in request["candidates"]]
        limit = int(request["limit"])
        rank_message = encode_payload({"op": "rank", "request": request})
        del request
        # Files and dataset are dropped once written to the sandbox; the
        # body reservation then only covers the encoded rank request.
        payload = ColdPayload(data.pop("files"), data.pop("dataset"),
                              on_sent=self._shrink_to(reservation, len(rank_message)))
        try:
            with self._execution_slot(data["tenantId"]):
                if not self._validation_slots.acquire(timeout=self.config.execution_queue_timeout_seconds):
                    raise HttpError(503, "EXECUTOR_BUSY", "Too many validations are running; retry shortly.",
                                    headers={"Retry-After": "2"})
                try:
                    try:
                        result = run_validation(self.config, self.pool, image=image, payload=payload,
                                                rank_message=rank_message, candidate_ids=candidate_ids, limit=limit,
                                                sort=sorted_ranking, generation=generation, clock=self.clock,
                                                guard=lambda: self._require_generation(generation),
                                                tenant_id=data["tenantId"])
                    except SandboxError as error:
                        raise self._map_sandbox_error(error, "load") from None
                finally:
                    self._validation_slots.release()
        finally:
            payload.discard()
        response: dict[str, Any] = {
            "valid": result.valid, "output": result.output, "durationMs": result.duration_ms, "cpuMs": result.cpu_ms,
        }
        if result.valid:
            response["ranking"] = result.ranking
        else:
            response.update({"stage": result.stage, "error": result.error, "traceback": result.traceback or "",
                             "location": result.location})
        return response

    def rank(self, body: Any, *, reservation: Reservation | None = None) -> dict[str, Any]:
        try:
            data = validate_rank_body(body)
        except ValidationError as error:
            raise HttpError(400, "VALIDATION", str(error)) from None
        del body  # the parsed body lives on only through `data`, part by part
        generation = self._require_base_ready()
        image = self._resolve_image(data["imageTag"])
        key = (data["tenantId"], data["experimentId"], data["projectHash"], data["imageTag"] or "base",
               data["datasetVersion"])
        request = data.pop("request")
        candidate_ids = [candidate["videoId"] for candidate in request["candidates"]]
        limit = int(request["limit"])
        # Encoded once: the rank call needs only these bytes, not the objects.
        rank_message = encode_payload({"op": "rank", "request": request})
        del request
        files, dataset = data.pop("files"), data.pop("dataset")
        shrink = self._shrink_to(reservation, len(rank_message))
        payload = ColdPayload(files, dataset, on_sent=shrink) if files is not None else None
        del files, dataset
        if payload is None:
            shrink()
        started = self.clock()
        try:
            with self._execution_slot(data["tenantId"]):
                response, warm, fit_ms, charged_seconds = self._rank_in_slot(
                    key, image, payload, rank_message, candidate_ids, generation)
        finally:
            if payload is not None:
                payload.discard()
        result: dict[str, Any] = {
            "ranking": sorted_ranking(response.scores or {}, candidate_ids, limit),
            "warm": warm,
            "durationMs": round((self.clock() - started) * 1000, 3),
            "cpuMs": round(charged_seconds * 1000 * self.config.sandbox_cpus, 3),
        }
        if fit_ms is not None:
            result["fitMs"] = fit_ms
        return result

    def _rank_in_slot(self, key: tuple[str, str, str, str, str], image: str, payload: ColdPayload | None,
                      rank_message: bytes, candidate_ids: list[str], generation: int,
                      ) -> tuple[AgentResponse, bool, float | None, float]:
        """Warm sandbox (checked out) or a fresh one, then the rank call.
        A warm sandbox found dead before its call is dropped and the request
        retried once on a fresh sandbox (409 SANDBOX_COLD when the request
        carries no files to start one): an infrastructure death is never
        the researcher's PROJECT_ERROR (P-1)."""
        charged_seconds = 0.0
        fit_ms: float | None = None
        for attempt in (1, 2):
            sandbox = self.pool.acquire(key)
            fresh = False
            if sandbox is None:
                sandbox = self.pool.wait_for_creation(key, self.config.execution_queue_timeout_seconds)
            if sandbox is None:
                if self.pool.is_creating(key):
                    # Another request (possibly one whose client already gave
                    # up) is loading + fitting this key; that work continues
                    # in its thread and the sandbox becomes warm when done.
                    # Do not pile more threads/slots onto the same key.
                    raise HttpError(503, "EXECUTOR_BUSY", "The sandbox for this experiment is being prepared; retry shortly.",
                                    headers={"Retry-After": "5"})
                if payload is None or payload.consumed:
                    raise HttpError(409, "SANDBOX_COLD", "No warm sandbox for this experiment; resend with files and dataset.")
                creation_started = self.clock()
                deadline = creation_started + self.config.load_timeout_seconds + self.config.fit_timeout_seconds
                try:
                    sandbox = self.pool.create(key, image, payload, deadline=deadline, generation=generation)
                except SandboxError as error:
                    raise self._map_sandbox_error(error, "load") from None
                charged_seconds += self.clock() - creation_started
                fit_ms = sandbox.fit_ms
                fresh = True
            try:
                response, seconds = self._call_rank(sandbox, rank_message, candidate_ids, generation, fresh=fresh)
            except _WarmSandboxGone:
                if attempt == 1:
                    continue
                raise HttpError(409, "SANDBOX_COLD", "No warm sandbox for this experiment; resend with files and dataset.") from None
            finally:
                self.pool.release(sandbox)
            charged_seconds += seconds
            return response, not fresh, fit_ms, charged_seconds
        raise AssertionError("unreachable")  # pragma: no cover

    def _call_rank(self, sandbox: Sandbox, rank_message: bytes, candidate_ids: list[str], generation: int, *,
                   fresh: bool) -> tuple[AgentResponse, float]:
        if not sandbox.lock.acquire(timeout=self.config.execution_queue_timeout_seconds):
            raise HttpError(503, "EXECUTOR_BUSY", "The experiment's sandbox is busy; retry shortly.",
                            headers={"Retry-After": "1"})
        rank_started = self.clock()
        try:
            try:
                self._require_generation(generation)
                response = sandbox.process.send(lambda: rank_message, op="rank", timeout=self.config.rank_timeout_seconds,
                                                stage_name="rank", candidate_ids=candidate_ids)
            except SandboxError as error:
                self.pool.discard(sandbox)
                if isinstance(error, SandboxRevoked) or generation != self.pool.generation or not self.runtime_ok:
                    raise self._runtime_unverified() from None
                if isinstance(error, SandboxDied) and error.before_call and not fresh:
                    self.log("warm_sandbox_lost", level="warning", sandbox=sandbox.name, exitCode=error.exit_code)
                    raise _WarmSandboxGone() from None
                raise self._map_sandbox_error(error, "rank") from None
            finally:
                sandbox.last_used = self.clock()
        finally:
            sandbox.lock.release()
        seconds = self.clock() - rank_started
        try:
            raise_for_failure(response, output=response.output)
        except SandboxProtocolError as error:
            self.pool.discard(sandbox)
            raise self._map_sandbox_error(error, "rank") from None
        except ProjectFailure as error:
            raise self._map_sandbox_error(error, "rank") from None
        return response, seconds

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
            return self.builds.request(data["requirements"], data["tenantId"])
        except StorageFull as error:
            raise HttpError(507, "ENV_STORAGE_FULL", str(error)) from None
        except BuildQueueFull as error:
            raise HttpError(503, "EXECUTOR_BUSY", str(error),
                            headers={"Retry-After": str(BuildQueueFull.RETRY_AFTER_SECONDS)}) from None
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
