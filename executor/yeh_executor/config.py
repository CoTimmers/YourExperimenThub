"""Executor configuration: every knob comes from the environment with a safe
default and hard bounds. Nothing here is ever derived from request input."""

from __future__ import annotations

from dataclasses import dataclass, field
import os
from typing import Mapping

BASE_ID = "scientific-cpu-1"
BASE_IMAGE_REPOSITORY = "yeh-sandbox-base"
ENV_IMAGE_REPOSITORY = "yeh-env"
SANDBOX_LABEL = "yeh.sandbox"
MIN_TOKEN_CHARS = 32
MAX_BODY_BYTES = 32 * 1024 * 1024
ISOLATION_KINDS = frozenset({"gvisor", "vm"})


class ConfigError(ValueError):
    """The environment is invalid; the executor refuses to start."""


def _int(env: Mapping[str, str], name: str, default: int, minimum: int, maximum: int) -> int:
    raw = env.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as error:
        raise ConfigError(f"{name} must be an integer (got {raw!r})") from error
    return min(maximum, max(minimum, value))


def _float(env: Mapping[str, str], name: str, default: float, minimum: float, maximum: float) -> float:
    raw = env.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError as error:
        raise ConfigError(f"{name} must be a number (got {raw!r})") from error
    return min(maximum, max(minimum, value))


def _bool(env: Mapping[str, str], name: str, default: bool = False) -> bool:
    raw = env.get(name, "").strip().lower()
    if not raw:
        return default
    return raw in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Config:
    # HTTP
    host: str = "0.0.0.0"
    port: int = 7020
    token: str = ""
    log_requests: bool = True
    request_socket_timeout_seconds: float = 30.0
    max_body_bytes: int = MAX_BODY_BYTES
    # Connections served at once (one thread each, counted by pids_limit);
    # beyond it the accept loop answers 503 EXECUTOR_BUSY itself.
    max_connection_threads: int = 32
    # Docker
    docker_binary: str = "docker"
    docker_command_timeout_seconds: float = 60.0
    sandbox_runtime: str = "runsc"
    allow_insecure_runtime: bool = False
    # Kernel isolation the runtime canary must prove before any work is
    # accepted: "gvisor" (the gVisor sentry's signature) or "vm" (a guest
    # kernel distinct from the host's, e.g. Kata). Ignored for runc.
    sandbox_isolation: str = "gvisor"
    runtime_check_timeout_seconds: float = 60.0
    runtime_recheck_seconds: float = 1800.0
    sandbox_dir: str = "/app/sandbox"
    scratch_dir: str = "/scratch"
    # Sandbox containers (P2)
    sandbox_memory_mb: int = 1024
    sandbox_cpus: float = 1.0
    sandbox_pids_limit: int = 64
    sandbox_tmp_mb: int = 64
    sandbox_work_mb: int = 256
    sandbox_uid: int = 10001
    # Timeouts (seconds)
    load_timeout_seconds: float = 30.0
    fit_timeout_seconds: float = 120.0
    rank_timeout_seconds: float = 5.0
    validation_timeout_seconds: float = 90.0
    # Warm pool and concurrency
    sandbox_idle_seconds: float = 600.0
    max_warm_sandboxes: int = 6
    max_concurrent_executions: int = 4
    max_concurrent_validations: int = 2
    execution_queue_timeout_seconds: float = 0.5
    # Per-tenant fairness (tenantId = the researcher the work runs for).
    max_executions_per_tenant: int = 2
    max_warm_sandboxes_per_tenant: int = 3
    # Sandbox output discipline: bytes a sandbox may write to stderr while no
    # call is in flight, and during one call, before it is killed (stdout
    # while idle is always a protocol violation). The executor drains every
    # byte (only a 4 KiB tail is kept), so these bound its CPU, not memory.
    idle_stderr_budget_bytes: int = 1024 * 1024
    call_stderr_budget_bytes: int = 8 * 1024 * 1024
    # Raw request-body bytes admitted at once (read + parsed + held); see
    # budget.py and README.md "Memory budget". At least max_body_bytes.
    body_budget_bytes: int = 48 * 1024 * 1024
    # Environment builds (P3)
    build_network: str = "yeh_build"
    build_proxy_url: str = "http://egress-proxy:3128"
    env_max_mb: int = 500
    env_total_max_gb: float = 20.0
    build_timeout_seconds: float = 600.0
    build_memory_mb: int = 2048
    build_cpus: float = 1.0
    build_pids_limit: int = 128
    max_concurrent_builds: int = 1
    # Build records waiting or running (each one is a thread): beyond this a
    # new build is refused with 503 EXECUTOR_BUSY instead of queueing.
    max_pending_builds: int = 8
    max_builds_per_tenant: int = 1
    build_log_max_bytes: int = 64 * 1024
    max_env_files: int = 200_000
    build_history_size: int = 200
    # One memory budget (MB) shared by every sandbox container — warm or
    # executing, validation, build: each reserves its --memory from it before
    # `docker run` (idle warm sandboxes are evicted to make room). 0 = auto:
    # the sum of the per-kind caps, (MAX_WARM_SANDBOXES +
    # MAX_CONCURRENT_VALIDATIONS) x SANDBOX_MEMORY_MB + MAX_CONCURRENT_BUILDS
    # x BUILD_MEMORY_MB, which never binds (the behaviour before the budget).
    # Resolved in __post_init__; sandbox_memory_budget_auto tells which.
    sandbox_memory_budget_mb: int = 0
    sandbox_memory_budget_auto: bool = field(default=False, init=False)
    extra: dict[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.body_budget_bytes < self.max_body_bytes:
            raise ConfigError(
                f"EXECUTOR_BODY_BUDGET_MB ({self.body_budget_bytes // (1024 * 1024)} MB) must be at least the "
                f"{self.max_body_bytes // (1024 * 1024)} MB request body limit"
            )
        if self.sandbox_memory_budget_mb <= 0:
            object.__setattr__(self, "sandbox_memory_budget_mb", self.sandbox_memory_caps_mb)
            object.__setattr__(self, "sandbox_memory_budget_auto", True)
        largest = max(self.sandbox_memory_mb, self.build_memory_mb)
        if self.sandbox_memory_budget_mb < largest:
            raise ConfigError(
                f"SANDBOX_MEMORY_BUDGET_MB ({self.sandbox_memory_budget_mb} MB) must hold the largest sandbox: "
                f"max(SANDBOX_MEMORY_MB, BUILD_MEMORY_MB) = {largest} MB"
            )

    @property
    def sandbox_memory_caps_mb(self) -> int:
        """Every sandbox the per-kind caps allow at once (the auto budget)."""
        return ((self.max_warm_sandboxes + self.max_concurrent_validations) * self.sandbox_memory_mb
                + self.max_concurrent_builds * self.build_memory_mb)

    @property
    def base_image_tag(self) -> str:
        return f"{BASE_IMAGE_REPOSITORY}:{BASE_ID}"

    @property
    def env_max_bytes(self) -> int:
        return self.env_max_mb * 1024 * 1024

    @property
    def env_total_max_bytes(self) -> int:
        return int(self.env_total_max_gb * 1024 * 1024 * 1024)

    @staticmethod
    def from_env(env: Mapping[str, str] | None = None, *, require_token: bool = True) -> "Config":
        env = os.environ if env is None else env
        token = env.get("EXECUTOR_TOKEN", "").strip()
        if require_token and len(token) < MIN_TOKEN_CHARS:
            raise ConfigError(
                f"EXECUTOR_TOKEN must be at least {MIN_TOKEN_CHARS} characters (generate one with: openssl rand -hex 32)"
            )
        runtime = env.get("SANDBOX_RUNTIME", "runsc").strip() or "runsc"
        if not runtime.replace("-", "").replace(".", "").replace("_", "").isalnum():
            raise ConfigError(f"SANDBOX_RUNTIME has an invalid value: {runtime!r}")
        isolation = env.get("SANDBOX_ISOLATION", "gvisor").strip().lower() or "gvisor"
        if isolation not in ISOLATION_KINDS:
            raise ConfigError(f"SANDBOX_ISOLATION must be one of {', '.join(sorted(ISOLATION_KINDS))} (got {isolation!r})")
        return Config(
            host=env.get("HOST", "0.0.0.0").strip() or "0.0.0.0",
            port=_int(env, "PORT", 7020, 1, 65535),
            token=token,
            log_requests=_bool(env, "LOG_REQUESTS", True),
            request_socket_timeout_seconds=_float(env, "REQUEST_SOCKET_TIMEOUT_SECONDS", 30.0, 1.0, 300.0),
            max_connection_threads=_int(env, "MAX_CONNECTION_THREADS", 32, 4, 1024),
            docker_binary=env.get("DOCKER_BINARY", "docker").strip() or "docker",
            docker_command_timeout_seconds=_float(env, "DOCKER_COMMAND_TIMEOUT_SECONDS", 60.0, 5.0, 600.0),
            sandbox_runtime=runtime,
            allow_insecure_runtime=_bool(env, "EXECUTOR_ALLOW_INSECURE_RUNTIME", False),
            sandbox_isolation=isolation,
            runtime_check_timeout_seconds=_float(env, "RUNTIME_CHECK_TIMEOUT_SECONDS", 60.0, 5.0, 600.0),
            runtime_recheck_seconds=_float(env, "RUNTIME_RECHECK_SECONDS", 1800.0, 60.0, 86400.0),
            sandbox_dir=env.get("EXECUTOR_SANDBOX_DIR", "/app/sandbox").strip() or "/app/sandbox",
            scratch_dir=env.get("EXECUTOR_SCRATCH_DIR", "/scratch").strip() or "/scratch",
            sandbox_memory_mb=_int(env, "SANDBOX_MEMORY_MB", 1024, 256, 16384),
            sandbox_cpus=_float(env, "SANDBOX_CPUS", 1.0, 0.25, 8.0),
            sandbox_pids_limit=_int(env, "SANDBOX_PIDS_LIMIT", 64, 8, 1024),
            sandbox_tmp_mb=_int(env, "SANDBOX_TMP_MB", 64, 8, 4096),
            sandbox_work_mb=_int(env, "SANDBOX_WORK_MB", 256, 16, 4096),
            load_timeout_seconds=_float(env, "SANDBOX_LOAD_TIMEOUT_SECONDS", 30.0, 5.0, 600.0),
            fit_timeout_seconds=_float(env, "SANDBOX_FIT_TIMEOUT_SECONDS", 120.0, 5.0, 3600.0),
            rank_timeout_seconds=_float(env, "SANDBOX_RANK_TIMEOUT_SECONDS", 5.0, 0.5, 120.0),
            validation_timeout_seconds=_float(env, "SANDBOX_VALIDATION_TIMEOUT_SECONDS", 90.0, 5.0, 3600.0),
            sandbox_idle_seconds=_float(env, "SANDBOX_IDLE_SECONDS", 600.0, 5.0, 86400.0),
            max_warm_sandboxes=_int(env, "MAX_WARM_SANDBOXES", 6, 1, 64),
            max_concurrent_executions=_int(env, "MAX_CONCURRENT_EXECUTIONS", 4, 1, 64),
            max_concurrent_validations=_int(env, "MAX_CONCURRENT_VALIDATIONS", 2, 1, 16),
            execution_queue_timeout_seconds=_float(env, "EXECUTION_QUEUE_TIMEOUT_SECONDS", 0.5, 0.0, 30.0),
            max_executions_per_tenant=_int(env, "MAX_EXECUTIONS_PER_TENANT", 2, 1, 64),
            max_warm_sandboxes_per_tenant=_int(env, "MAX_WARM_SANDBOXES_PER_TENANT", 3, 1, 64),
            idle_stderr_budget_bytes=_int(env, "SANDBOX_IDLE_STDERR_BUDGET_BYTES", 1024 * 1024, 4096, 64 * 1024 * 1024),
            call_stderr_budget_bytes=_int(env, "SANDBOX_CALL_STDERR_BUDGET_BYTES", 8 * 1024 * 1024, 64 * 1024,
                                          1024 * 1024 * 1024),
            body_budget_bytes=_int(env, "EXECUTOR_BODY_BUDGET_MB", 48, 1, 16384) * 1024 * 1024,
            build_network=env.get("BUILD_NETWORK", "yeh_build").strip() or "yeh_build",
            build_proxy_url=env.get("BUILD_PROXY_URL", "http://egress-proxy:3128").strip() or "http://egress-proxy:3128",
            env_max_mb=_int(env, "ENV_MAX_MB", 500, 16, 8192),
            env_total_max_gb=_float(env, "ENV_TOTAL_MAX_GB", 20.0, 0.1, 10000.0),
            build_timeout_seconds=_float(env, "BUILD_TIMEOUT_SECONDS", 600.0, 30.0, 7200.0),
            build_memory_mb=_int(env, "BUILD_MEMORY_MB", 2048, 512, 32768),
            build_cpus=_float(env, "BUILD_CPUS", 1.0, 0.25, 8.0),
            build_pids_limit=_int(env, "BUILD_PIDS_LIMIT", 128, 16, 1024),
            max_concurrent_builds=_int(env, "MAX_CONCURRENT_BUILDS", 1, 1, 8),
            max_pending_builds=_int(env, "MAX_PENDING_BUILDS", 8, 1, 256),
            max_builds_per_tenant=_int(env, "MAX_BUILDS_PER_TENANT", 1, 1, 64),
            build_log_max_bytes=_int(env, "BUILD_LOG_MAX_BYTES", 64 * 1024, 4096, 1024 * 1024),
            sandbox_memory_budget_mb=_int(env, "SANDBOX_MEMORY_BUDGET_MB", 0, 0, 1024 * 1024),
        )
