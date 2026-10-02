#!/usr/bin/env python3
"""YourExperimenThub executor service entrypoint.

Runs researcher Python projects in isolated Docker sandboxes (gVisor `runsc`
by default) and builds their environments; see README.md for the API (P4),
the security model and every environment variable. Standard library only; the
Docker daemon is driven through the `docker` CLI over the mounted socket.
"""

from __future__ import annotations

import os
import signal
import sys
import threading

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from yeh_executor.config import Config, ConfigError  # noqa: E402
from yeh_executor.dockercli import DockerCli  # noqa: E402
from yeh_executor.httpserver import make_server, serve_forever  # noqa: E402
from yeh_executor.logs import log_event  # noqa: E402
from yeh_executor.service import ExecutorService  # noqa: E402

# Everything else is removed from the environment after the configuration is
# read, so the docker CLI children never inherit the executor token or a
# developer's shell secrets.
ENVIRONMENT_ALLOWLIST = frozenset({"PATH", "HOME", "USER", "LOGNAME", "TZ", "LANG", "LANGUAGE", "TMPDIR", "TEMP", "TMP"})
ENVIRONMENT_ALLOWLIST_PREFIXES = ("LC_", "DOCKER_")


def scrub_environment() -> list[str]:
    removed = sorted(
        name for name in list(os.environ)
        if name not in ENVIRONMENT_ALLOWLIST and not name.startswith(ENVIRONMENT_ALLOWLIST_PREFIXES)
    )
    for name in removed:
        del os.environ[name]
    return removed


def main() -> int:
    try:
        config = Config.from_env()
    except ConfigError as error:
        log_event("config_error", level="error", error=str(error))
        return 1
    removed = scrub_environment()
    docker_config = os.environ.get("DOCKER_CONFIG")
    if docker_config:
        os.makedirs(docker_config, exist_ok=True)
    log_event("environment_scrubbed", removedCount=len(removed), removed=removed[:50])

    def fatal(message: str) -> None:
        # The runtime canary failed after the base image was built in the
        # background: refuse to keep running (the same refusal as at startup).
        log_event("startup_refused", level="error", error=message)
        os._exit(1)

    service = ExecutorService(config, DockerCli(config), on_fatal=fatal)
    try:
        service.startup()
    except SystemExit as error:
        log_event("startup_refused", level="error", error=str(error))
        return 1
    server = make_server(service, config)
    stopping = threading.Event()

    def stop(signum: int, _frame: object) -> None:
        if stopping.is_set():
            return
        stopping.set()
        log_event("shutdown", signal=signum)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    log_event("server_started", address=f"http://{config.host}:{config.port}", runtime=config.sandbox_runtime,
              insecureRuntime=service.insecure_runtime, runtimeVerified=service.runtime_verified, maxWarmSandboxes=config.max_warm_sandboxes,
              maxConcurrentExecutions=config.max_concurrent_executions, envMaxMb=config.env_max_mb,
              envTotalMaxGb=config.env_total_max_gb)
    serve_forever(server, on_stop=service.shutdown)
    return 0


if __name__ == "__main__":
    sys.exit(main())
