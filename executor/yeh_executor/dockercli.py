"""The only module that talks to Docker.

Everything goes through the `docker` CLI with argument LISTS (never a shell),
so no request input can become an option or a command. Container options are
built by the fixed functions below (P2/P3); request input only ever travels
inside the JSON stream on the container's stdin, or as values that were
validated against strict regexes (experiment ids as label values, content
hashes as image tags).
"""

from __future__ import annotations

from dataclasses import dataclass
import ipaddress
import json
import os
import subprocess
from typing import IO, Any, Sequence
from urllib.parse import urlsplit

from .config import Config, SANDBOX_LABEL

AGENT_COMMAND = ("python", "-I", "/opt/yeh/agent.py", "--work", "/work/project")
# The runtime canary (service.verify_runtime): reports what the kernel inside
# a sandbox looks like — the kernel log (syslog(2) READ_ALL, which gVisor's
# sentry answers with its own fake boot log and no capability check),
# /proc/version and the boot id. Fixed code, no input; runs in a sandbox with
# the exact same options as researcher code.
CANARY_SCRIPT = (
    "import ctypes, json\n"
    "out = {'syslog': '', 'syslogErrno': 0, 'procVersion': '', 'bootId': ''}\n"
    "try:\n"
    "    libc = ctypes.CDLL(None, use_errno=True)\n"
    "    buf = ctypes.create_string_buffer(16384)\n"
    "    n = libc.klogctl(3, buf, 16384)\n"
    "    if n > 0:\n"
    "        out['syslog'] = buf.raw[:n].decode('utf-8', 'replace')\n"
    "    else:\n"
    "        out['syslogErrno'] = ctypes.get_errno()\n"
    "except Exception as error:\n"
    "    out['syslogErrno'] = -1\n"
    "for key, path in (('procVersion', '/proc/version'), ('bootId', '/proc/sys/kernel/random/boot_id')):\n"
    "    try:\n"
    "        with open(path) as handle:\n"
    "            out[key] = handle.read(512).strip()\n"
    "    except OSError:\n"
    "        pass\n"
    "print(json.dumps(out))\n"
)
CANARY_COMMAND = ("python", "-I", "-c", CANARY_SCRIPT)
BUILD_COMMAND = ("python", "-I", "/opt/yeh/build.py")
THREAD_CAP_ENV = (
    "OPENBLAS_NUM_THREADS=1",
    "OMP_NUM_THREADS=1",
    "MKL_NUM_THREADS=1",
    "NUMEXPR_NUM_THREADS=1",
    "VECLIB_MAXIMUM_THREADS=1",
)


# Every `docker` client is a Go process in the executor's own cgroup, and an
# attached `docker run -i` one lives as long as its sandbox: its OS thread
# count follows GOMAXPROCS, i.e. the host's CPU count by default (12+ threads
# on a large host). Pinned, so the executor's pids budget (README "Process and
# memory budget") does not depend on the machine: ~8 threads per client.
DOCKER_CLI_GOMAXPROCS = "2"


def docker_cli_env() -> dict[str, str]:
    return {**os.environ, "GOMAXPROCS": DOCKER_CLI_GOMAXPROCS}


class DockerError(Exception):
    def __init__(self, message: str, *, stderr: str = "", returncode: int | None = None):
        super().__init__(message)
        self.stderr = stderr
        self.returncode = returncode


@dataclass(frozen=True)
class SandboxSpec:
    name: str
    image: str
    experiment_label: str
    kind: str  # "rank" | "validate" | "canary"


def sandbox_run_args(config: Config, spec: SandboxSpec) -> list[str]:
    """`docker run` arguments for an execution sandbox (P2). Fixed options,
    code-defined values; the only inputs are the validated name/label/image."""
    args = [
        "run", "-i", "--rm", "--init",
        "--name", spec.name,
        "--label", f"{SANDBOX_LABEL}=1",
        "--label", f"yeh.experiment={spec.experiment_label}",
        "--label", f"yeh.kind={spec.kind}",
        "--runtime", config.sandbox_runtime,
        "--network", "none",
        "--read-only",
        # Explicit ownership/mode: Docker otherwise copies the mode of the
        # image's mountpoint directory (0755 root) and the sandbox user could
        # not write. /work belongs to the sandbox user only.
        "--tmpfs", f"/tmp:rw,noexec,nosuid,nodev,size={config.sandbox_tmp_mb}m,mode=1777",
        "--tmpfs", f"/work:rw,noexec,nosuid,nodev,size={config.sandbox_work_mb}m,"
                   f"uid={config.sandbox_uid},gid={config.sandbox_uid},mode=0700",
        "--memory", f"{config.sandbox_memory_mb}m",
        "--memory-swap", f"{config.sandbox_memory_mb}m",
        "--cpus", f"{config.sandbox_cpus:g}",
        "--pids-limit", str(config.sandbox_pids_limit),
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "--user", f"{config.sandbox_uid}:{config.sandbox_uid}",
        "--ulimit", "core=0:0",
        "--log-driver", "none",
        "--workdir", "/work",
        "--env", "HOME=/tmp",
        "--env", "PYTHONDONTWRITEBYTECODE=1",
        "--env", "PYTHONUNBUFFERED=1",
    ]
    for variable in THREAD_CAP_ENV:
        args += ["--env", variable]
    args.append(spec.image)
    args += list(CANARY_COMMAND if spec.kind == "canary" else AGENT_COMMAND)
    return args


def build_run_args(config: Config, name: str, image: str, proxy_ip: str | None = None) -> list[str]:
    """`docker run` arguments for an environment build sandbox (P3): same
    hardening, the build network + egress proxy instead of `--network none`,
    larger tmpfs mounts (the overlay and pip's temp files), 2 GB memory.

    ``proxy_ip`` pins the proxy's host name in the sandbox's /etc/hosts
    (``--add-host``): gVisor does not reach Docker's embedded DNS on a
    user-defined network, so a build under runsc could not resolve it."""
    proxy_host = proxy_hostname(config.build_proxy_url)
    host_args = ["--add-host", f"{proxy_host}:{proxy_ip}"] if proxy_ip and proxy_host else []
    args = [
        "run", "-i", "--rm", "--init",
        "--name", name,
        "--label", f"{SANDBOX_LABEL}=1",
        "--label", "yeh.kind=build",
        "--runtime", config.sandbox_runtime,
        "--network", config.build_network,
        *host_args,
        "--read-only",
        "--tmpfs", f"/tmp:rw,noexec,nosuid,nodev,size={config.env_max_mb}m,mode=1777",
        "--tmpfs", f"/work:rw,noexec,nosuid,nodev,size={config.env_max_mb}m,"
                   f"uid={config.sandbox_uid},gid={config.sandbox_uid},mode=0700",
        "--memory", f"{config.build_memory_mb}m",
        "--memory-swap", f"{config.build_memory_mb}m",
        "--cpus", f"{config.build_cpus:g}",
        "--pids-limit", str(config.build_pids_limit),
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "--user", f"{config.sandbox_uid}:{config.sandbox_uid}",
        "--ulimit", "core=0:0",
        "--log-driver", "none",
        "--workdir", "/work",
        "--env", "HOME=/tmp",
        "--env", "TMPDIR=/tmp",
        "--env", f"HTTPS_PROXY={config.build_proxy_url}",
        "--env", f"https_proxy={config.build_proxy_url}",
        "--env", f"HTTP_PROXY={config.build_proxy_url}",
        "--env", f"http_proxy={config.build_proxy_url}",
        "--env", "NO_PROXY=",
        "--env", "PIP_NO_INPUT=1",
        "--env", "PIP_DISABLE_PIP_VERSION_CHECK=1",
        "--env", "PIP_NO_CACHE_DIR=1",
        "--env", "PIP_PROGRESS_BAR=off",
        "--env", "PIP_NO_COLOR=1",
        "--env", "PIP_ROOT_USER_ACTION=ignore",
        "--env", "PYTHONDONTWRITEBYTECODE=1",
        "--env", "PYTHONUNBUFFERED=1",
        image,
        *BUILD_COMMAND,
    ]
    return args



EGRESS_PROXY_LABEL = "yeh.role=egress-proxy"


def proxy_hostname(proxy_url: str) -> str | None:
    """The host name of the build proxy URL, or None when it is an IP literal
    (nothing to resolve) or unparsable."""
    host = urlsplit(proxy_url).hostname
    if not host:
        return None
    try:
        ipaddress.ip_address(host)
        return None
    except ValueError:
        return host


def _raise_unless_missing_image(completed: "subprocess.CompletedProcess[bytes]", action: str) -> None:
    """`docker image inspect` exits 1 both for a missing image and for daemon
    errors; only the former may be reported as "image not found" (an API that
    hears IMAGE_NOT_FOUND marks the researcher's environment as failed)."""
    stderr = completed.stderr.decode("utf-8", "replace").strip()
    if "no such image" in stderr.lower():
        return
    raise DockerError(f"docker {action} failed ({completed.returncode}): {stderr[:500]}",
                      stderr=stderr, returncode=completed.returncode)

class DockerCli:
    """Thin wrapper: runs `docker <args>` and returns stdout, raising
    DockerError on failure. Long-running attachments use ``popen``."""

    def __init__(self, config: Config):
        self.binary = config.docker_binary
        self.timeout = config.docker_command_timeout_seconds

    def run(self, args: Sequence[str], *, timeout: float | None = None, stdin: IO[bytes] | None = None,
            ok_codes: Sequence[int] = (0,)) -> subprocess.CompletedProcess[bytes]:
        input_bytes: bytes | None = None
        stdin_handle: IO[bytes] | int = subprocess.DEVNULL
        if stdin is not None:
            try:
                stdin.fileno()
                stdin_handle = stdin
            except (AttributeError, OSError, ValueError):
                input_bytes = stdin.read()  # in-memory buffers (tests) have no descriptor
                stdin_handle = subprocess.PIPE
        try:
            completed = subprocess.run(
                [self.binary, *args],
                stdin=stdin_handle if input_bytes is None else None,
                input=input_bytes,
                capture_output=True,
                timeout=self.timeout if timeout is None else timeout,
                check=False,
                env=docker_cli_env(),
            )
        except FileNotFoundError as error:
            raise DockerError(f"docker binary not found: {self.binary}") from error
        except subprocess.TimeoutExpired as error:
            raise DockerError(f"docker {' '.join(args[:2])} timed out") from error
        if completed.returncode not in ok_codes:
            stderr = completed.stderr.decode("utf-8", "replace").strip()
            raise DockerError(
                f"docker {' '.join(args[:2])} failed ({completed.returncode}): {stderr[:500]}",
                stderr=stderr, returncode=completed.returncode,
            )
        return completed

    def popen(self, args: Sequence[str]) -> subprocess.Popen[bytes]:
        try:
            return subprocess.Popen(
                [self.binary, *args],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                env=docker_cli_env(),
            )
        except FileNotFoundError as error:
            raise DockerError(f"docker binary not found: {self.binary}") from error

    # -- daemon ----------------------------------------------------------------

    def server_version(self) -> str:
        return self.run(["version", "--format", "{{.Server.Version}}"]).stdout.decode().strip()

    def runtimes(self) -> dict[str, Any]:
        raw = self.run(["info", "--format", "{{json .Runtimes}}"]).stdout.decode().strip()
        try:
            parsed = json.loads(raw or "{}")
        except ValueError as error:
            raise DockerError("could not parse docker info runtimes") from error
        return parsed if isinstance(parsed, dict) else {}

    # -- containers ----------------------------------------------------------------

    def list_containers(self, label: str) -> list[str]:
        out = self.run(["ps", "-aq", "--no-trunc", "--filter", f"label={label}"]).stdout.decode()
        return [line.strip() for line in out.splitlines() if line.strip()]

    def remove_containers(self, ids: Sequence[str]) -> None:
        if ids:
            self.run(["rm", "-f", *ids], ok_codes=(0, 1))

    def kill_container(self, name: str) -> None:
        self.run(["kill", name], ok_codes=(0, 1), timeout=20)

    def remove_container(self, name: str) -> None:
        self.run(["rm", "-f", name], ok_codes=(0, 1), timeout=20)

    def labeled_container_ip(self, network: str, label: str) -> str | None:
        """IPv4 address on ``network`` of the one running container carrying
        ``label``; None when there is none; DockerError when it is ambiguous."""
        out = self.run(["ps", "-q", "--no-trunc", "--filter", f"network={network}", "--filter", f"label={label}"]).stdout.decode()
        ids = [line.strip() for line in out.splitlines() if line.strip()]
        if not ids:
            return None
        if len(ids) > 1:
            raise DockerError(f"{len(ids)} running containers carry {label} on network {network}; expected one")
        raw = self.run(["inspect", "--format", "{{json .NetworkSettings.Networks}}", ids[0]]).stdout.decode().strip()
        try:
            networks = json.loads(raw or "null")
        except ValueError as error:
            raise DockerError("could not parse docker inspect networks") from error
        entry = networks.get(network) if isinstance(networks, dict) else None
        address = entry.get("IPAddress") if isinstance(entry, dict) else None
        if not isinstance(address, str) or not address:
            return None
        try:
            ipaddress.ip_address(address)
        except ValueError as error:
            raise DockerError(f"unexpected container address {address[:60]!r}") from error
        return address

    # -- images ------------------------------------------------------------------

    def image_labels(self, tag: str) -> dict[str, str] | None:
        completed = self.run(["image", "inspect", "--format", "{{json .Config.Labels}}", tag], ok_codes=(0, 1))
        if completed.returncode != 0:
            _raise_unless_missing_image(completed, "image inspect")
            return None
        try:
            labels = json.loads(completed.stdout.decode().strip() or "null")
        except ValueError:
            return {}
        return {str(k): str(v) for k, v in labels.items()} if isinstance(labels, dict) else {}

    def image_exists(self, tag: str) -> bool:
        return self.image_labels(tag) is not None

    def image_size(self, tag: str) -> int | None:
        completed = self.run(["image", "inspect", "--format", "{{.Size}}", tag], ok_codes=(0, 1))
        if completed.returncode != 0:
            _raise_unless_missing_image(completed, "image inspect")
            return None
        try:
            return int(completed.stdout.decode().strip())
        except ValueError:
            return None

    def list_image_tags(self, label: str) -> list[str]:
        out = self.run(["images", "--filter", f"label={label}", "--format", "{{.Repository}}:{{.Tag}}"]).stdout.decode()
        return sorted({line.strip() for line in out.splitlines() if line.strip() and "<none>" not in line})

    def remove_image(self, tag: str) -> bool:
        completed = self.run(["rmi", tag], ok_codes=(0, 1), timeout=120)
        if completed.returncode == 0:
            return True
        stderr = completed.stderr.decode("utf-8", "replace")
        if "No such image" in stderr or "not found" in stderr.lower():
            return False
        raise DockerError(f"docker rmi failed: {stderr.strip()[:300]}", stderr=stderr)

    def build_image(self, tag: str, *, context_dir: str | None = None, context_tar: IO[bytes] | None = None,
                    labels: dict[str, str] | None = None, network: str | None = "none",
                    timeout: float) -> str:
        """Build an image; returns the combined build output (bounded by the
        caller). ``context_tar`` is streamed on stdin (`docker build -`)."""
        args = ["build", "--pull=false", "-t", tag]
        if network:
            args += ["--network", network]
        for key, value in (labels or {}).items():
            args += ["--label", f"{key}={value}"]
        if context_tar is not None:
            args.append("-")
            completed = self.run(args, stdin=context_tar, timeout=timeout, ok_codes=(0, 1))
        elif context_dir is not None:
            args.append(context_dir)
            completed = self.run(args, timeout=timeout, ok_codes=(0, 1))
        else:
            raise ValueError("a build context is required")
        output = (completed.stdout + b"\n" + completed.stderr).decode("utf-8", "replace")
        if completed.returncode != 0:
            raise DockerError(f"docker build failed: {output.strip()[-800:]}", stderr=output, returncode=completed.returncode)
        return output
