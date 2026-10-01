"""Environment builds (P3): validated requirements -> build sandbox -> clean
overlay tar -> `docker build` of ``yeh-env:<contentHash>`` on top of the base
image; plus env-image bookkeeping (size labels, global cap, deletion)."""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass, field
import json
import os
import subprocess
import tempfile
import threading
import time
import uuid
from typing import IO, Any, Callable, Protocol

from .budget import Reservation
from .config import BASE_ID, Config
from .dockercli import EGRESS_PROXY_LABEL, DockerCli, DockerError, build_run_args, proxy_hostname
from .tarclean import OverlayInfo, TarCleanError, clean_overlay_tar
from .validation import big_wheel_hint, content_hash, image_tag_for

ENV_LABEL = "yeh.env"
MAX_PACKAGES_IN_LABEL = 300


class BuildDriver(Protocol):
    def start_build(self, name: str, image: str) -> subprocess.Popen[bytes]: ...

    def kill(self, name: str) -> None: ...

    def build_image(self, tag: str, context_tar: IO[bytes], labels: dict[str, str], timeout: float) -> None: ...

    def image_labels(self, tag: str) -> dict[str, str] | None: ...

    def list_env_tags(self) -> list[str]: ...

    def remove_image(self, tag: str) -> bool: ...


class DockerBuildDriver:
    def __init__(self, cli: DockerCli, config: Config):
        self.cli = cli
        self.config = config

    def start_build(self, name: str, image: str) -> subprocess.Popen[bytes]:
        return self.cli.popen(build_run_args(self.config, name, image, self._proxy_ip()))

    def _proxy_ip(self) -> str | None:
        """The egress proxy's address on the build network, pinned into the
        build sandbox's /etc/hosts: under gVisor the sandbox cannot use
        Docker's embedded DNS, so the proxy name would not resolve. A proxy
        URL with an IP literal needs nothing; a named proxy must be the one
        running container labelled ``yeh.role=egress-proxy`` on that network."""
        if proxy_hostname(self.config.build_proxy_url) is None:
            return None
        address = self.cli.labeled_container_ip(self.config.build_network, EGRESS_PROXY_LABEL)
        if address is None:
            raise DockerError(
                f"the egress proxy is not running on the build network {self.config.build_network} "
                f"(no running container labelled {EGRESS_PROXY_LABEL})"
            )
        return address

    def kill(self, name: str) -> None:
        for action in (self.cli.kill_container, self.cli.remove_container):
            try:
                action(name)
            except Exception:  # noqa: BLE001
                pass

    def build_image(self, tag: str, context_tar: IO[bytes], labels: dict[str, str], timeout: float) -> None:
        self.cli.build_image(tag, context_tar=context_tar, labels=labels, network="none", timeout=timeout)

    def image_labels(self, tag: str) -> dict[str, str] | None:
        return self.cli.image_labels(tag)

    def list_env_tags(self) -> list[str]:
        return self.cli.list_image_tags(f"{ENV_LABEL}=1")

    def remove_image(self, tag: str) -> bool:
        return self.cli.remove_image(tag)


@dataclass
class BuildRecord:
    build_id: str
    image_tag: str
    content_hash: str
    requirements: list[str]
    tenant_id: str = ""
    status: str = "building"  # building | ready | failed
    created_at: float = 0.0
    updated_at: float = 0.0
    log: str = ""
    error: str | None = None
    size_bytes: int | None = None
    packages: list[dict[str, str]] | None = None
    duration_ms: float | None = None
    cpu_ms: float | None = None
    container_name: str = ""
    cancelled: threading.Event = field(default_factory=threading.Event)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def to_json(self) -> dict[str, Any]:
        with self.lock:
            body: dict[str, Any] = {
                "buildId": self.build_id, "imageTag": self.image_tag, "status": self.status, "log": self.log,
            }
            if self.size_bytes is not None:
                body["sizeBytes"] = self.size_bytes
            if self.packages is not None:
                body["packages"] = self.packages
            if self.error is not None:
                body["error"] = self.error
            if self.duration_ms is not None:
                body["durationMs"] = self.duration_ms
            if self.cpu_ms is not None:
                body["cpuMs"] = self.cpu_ms
            return body


class StorageFull(Exception):
    """507 ENV_STORAGE_FULL."""


class BuildQueueFull(Exception):
    """503 EXECUTOR_BUSY: too many builds pending globally or for this tenant."""

    RETRY_AFTER_SECONDS = 30


class _LogTail:
    def __init__(self, limit: int):
        self.limit = limit
        self._buffer = bytearray()
        self._lock = threading.Lock()

    def feed(self, chunk: bytes) -> None:
        with self._lock:
            self._buffer += chunk
            if len(self._buffer) > self.limit:
                del self._buffer[: len(self._buffer) - self.limit]

    def text(self) -> str:
        with self._lock:
            return bytes(self._buffer).decode("utf-8", "replace")


class BuildManager:
    """``reserve_memory(mb, tenant_id, timeout, abort=...)`` takes a build's
    BUILD_MEMORY_MB from the shared sandbox memory budget (the pool's, which
    evicts idle warm sandboxes to make room) once the build holds its slot;
    it is given back after the build container is gone."""

    def __init__(self, config: Config, driver: BuildDriver, base_image: str, base_packages: dict[str, str],
                 clock: Callable[[], float] = time.monotonic, log: Callable[..., None] | None = None,
                 reserve_memory: Callable[..., Reservation | None] | None = None):
        self.config = config
        self.reserve_memory = reserve_memory
        self.driver = driver
        self.base_image = base_image
        self.base_packages = base_packages
        self.clock = clock
        self.log = log or (lambda *_args, **_kwargs: None)
        self._records: OrderedDict[str, BuildRecord] = OrderedDict()
        self._by_tag: dict[str, BuildRecord] = {}
        self._lock = threading.Lock()
        self._slots = threading.BoundedSemaphore(config.max_concurrent_builds)
        self._env_bytes_cache: tuple[float, int] = (0.0, 0)

    # -- bookkeeping ------------------------------------------------------------------

    def env_bytes(self, *, fresh: bool = False, cached: bool = False) -> int:
        """The size of every environment image. ``cached``: the last value,
        never a docker call — for /readyz, which must answer within the
        API's 2 s readiness timeout while `docker images` alone can take
        seconds on a busy daemon. The executor refreshes the value itself
        whenever it adds or removes an image (and at startup)."""
        cached_at, value = self._env_bytes_cache
        if cached or (not fresh and self.clock() - cached_at < 10.0):
            return value
        total = 0
        try:
            for tag in self.driver.list_env_tags():
                labels = self.driver.image_labels(tag) or {}
                try:
                    total += int(labels.get("yeh.env.sizeBytes", "0"))
                except ValueError:
                    continue
        except DockerError as error:
            self.log("env_bytes_failed", level="warning", error=str(error))
            return value
        self._env_bytes_cache = (self.clock(), total)
        return total

    def image_info(self, tag: str) -> dict[str, Any] | None:
        labels = self.driver.image_labels(tag)
        if labels is None or labels.get(ENV_LABEL) != "1":
            return None
        try:
            size = int(labels.get("yeh.env.sizeBytes", "0"))
        except ValueError:
            size = 0
        try:
            packages = json.loads(labels.get("yeh.env.packages", "[]"))
        except ValueError:
            packages = []
        if not isinstance(packages, list):
            packages = []
        return {"imageTag": tag, "sizeBytes": size, "packages": packages}

    def delete_image(self, tag: str) -> bool:
        """Remove the image; a build still running for that tag is cancelled
        (its sandbox is killed and the record ends as `failed`)."""
        with self._lock:
            record = self._by_tag.pop(tag, None)
        if record is not None and record.status == "building":
            record.cancelled.set()
            if record.container_name:
                self.driver.kill(record.container_name)
            self.log("build_cancelled", buildId=record.build_id, imageTag=tag)
        removed = self.driver.remove_image(tag)
        self.env_bytes(fresh=True)
        return removed

    def status(self, build_id: str) -> dict[str, Any] | None:
        with self._lock:
            record = self._records.get(build_id)
        return record.to_json() if record else None

    def prune(self) -> None:
        """Forget the oldest finished builds beyond the history size (running
        builds are always kept so their status stays queryable)."""
        with self._lock:
            excess = len(self._records) - self.config.build_history_size
            for build_id in [b for b, r in self._records.items() if r.status != "building"]:
                if excess <= 0:
                    break
                record = self._records.pop(build_id)
                if self._by_tag.get(record.image_tag) is record:
                    del self._by_tag[record.image_tag]
                excess -= 1

    # -- requests ----------------------------------------------------------------------

    def pending_count(self, tenant_id: str | None = None) -> int:
        """Build records waiting for or holding a build slot (one thread each)."""
        with self._lock:
            return self._pending_locked(tenant_id)

    def _pending_locked(self, tenant_id: str | None = None) -> int:
        return sum(1 for r in self._records.values()
                   if r.status == "building" and (tenant_id is None or r.tenant_id == tenant_id))

    def request(self, lines: list[str], tenant_id: str) -> tuple[int, dict[str, Any]]:
        """Returns (http status, body): 200 when the image already exists,
        202 when a build is running or was started; raises StorageFull, or
        BuildQueueFull when MAX_PENDING_BUILDS records are pending globally or
        MAX_BUILDS_PER_TENANT for this tenant (a request for requirements that
        are already building joins that build and is never refused)."""
        digest = content_hash(BASE_ID, lines)
        tag = image_tag_for(digest)
        with self._lock:
            active = self._by_tag.get(tag)
            if active is not None and active.status == "building":
                return 202, {"buildId": active.build_id, "imageTag": tag, "status": "building"}
        existing = self.image_info(tag)
        if existing is not None:
            record = self._register(BuildRecord(
                build_id=digest, image_tag=tag, content_hash=digest, requirements=lines, tenant_id=tenant_id,
                status="ready", created_at=self.clock(), updated_at=self.clock(), size_bytes=existing["sizeBytes"],
                packages=existing["packages"], log="(image already existed)", duration_ms=0.0, cpu_ms=0.0,
            ))
            return 200, {"buildId": record.build_id, "imageTag": tag, "status": "ready",
                         "sizeBytes": existing["sizeBytes"], "packages": existing["packages"]}
        if self.env_bytes(fresh=True) + self.config.env_max_bytes > self.config.env_total_max_bytes:
            raise StorageFull(
                f"Environment storage is full ({self.env_bytes() // (1024 * 1024)} MB used of "
                f"{int(self.config.env_total_max_gb * 1024)} MB); delete unused environments first."
            )
        record = BuildRecord(
            build_id=uuid.uuid4().hex, image_tag=tag, content_hash=digest, requirements=lines, tenant_id=tenant_id,
            created_at=self.clock(), updated_at=self.clock(),
        )
        with self._lock:
            # Re-checked under the lock: the checks above ran without it.
            active = self._by_tag.get(tag)
            if active is not None and active.status == "building":
                return 202, {"buildId": active.build_id, "imageTag": tag, "status": "building"}
            if self._pending_locked() >= self.config.max_pending_builds:
                raise BuildQueueFull(
                    f"{self.config.max_pending_builds} environment builds are already queued or running; retry later."
                )
            if self._pending_locked(tenant_id) >= self.config.max_builds_per_tenant:
                raise BuildQueueFull(
                    f"This researcher already has {self.config.max_builds_per_tenant} environment build(s) queued or "
                    "running; wait for it to finish."
                )
            self._records[record.build_id] = record
            self._by_tag[record.image_tag] = record
        self.prune()
        threading.Thread(target=self._worker, args=(record,), name=f"build-{record.build_id[:8]}", daemon=True).start()
        return 202, {"buildId": record.build_id, "imageTag": tag, "status": "building"}

    def _register(self, record: BuildRecord) -> BuildRecord:
        with self._lock:
            self._records[record.build_id] = record
            self._by_tag[record.image_tag] = record
        self.prune()
        return record

    # -- the build itself ---------------------------------------------------------------

    def _finish(self, record: BuildRecord, *, status: str, error: str | None = None, log: str = "",
                size_bytes: int | None = None, packages: list[dict[str, str]] | None = None,
                started: float | None = None) -> None:
        finished = self.clock()
        if status == "ready":
            # Before the status flips: once a client sees "ready", /readyz
            # (which reports the cached total) counts the new image. Only a
            # ready build adds one; the build container is killed right after
            # this returns, so this must stay the only slow step here.
            self.env_bytes(fresh=True)
        with record.lock:
            record.status = status
            record.error = error
            record.log = log[-self.config.build_log_max_bytes:]
            record.size_bytes = size_bytes
            record.packages = packages
            record.updated_at = self.clock()
            if started is not None:
                record.duration_ms = round((finished - started) * 1000, 3)
                record.cpu_ms = round(record.duration_ms * self.config.build_cpus, 3)
        self.log("build_finished", buildId=record.build_id, imageTag=record.image_tag, status=status,
                 error=error, sizeBytes=size_bytes, durationMs=record.duration_ms)

    def _worker(self, record: BuildRecord) -> None:
        self._slots.acquire()
        started = self.clock()
        reservation: Reservation | None = None
        try:
            if self.reserve_memory is not None:
                # Waits (in this background thread; the request got its 202)
                # until enough warm sandboxes are idle to be evicted or other
                # sandboxes end; the wait is not charged to the researcher.
                reservation = self.reserve_memory(self.config.build_memory_mb, record.tenant_id,
                                                  self.config.build_timeout_seconds, abort=record.cancelled)
                started = self.clock()
                if reservation is None:
                    self._finish(record, status="failed", started=started, error=(
                        "The build was cancelled (environment deleted)." if record.cancelled.is_set() else
                        f"No sandbox memory became free for the build within {self.config.build_timeout_seconds:g} "
                        "seconds (the executor is busy); retry later."))
                    return
            self._build(record, started)
        except Exception as error:  # noqa: BLE001 - never let a build thread die silently
            self._finish(record, status="failed", error=f"Build failed: {str(error)[:500]}", started=started,
                         log=record.log)
        finally:
            # After _build: its container is gone by now (killed in its finally).
            if reservation is not None:
                reservation.release()
            self._slots.release()

    def _build(self, record: BuildRecord, started: float) -> None:
        config = self.config
        name = f"yeh-build-{record.build_id[:12]}"
        record.container_name = name
        if record.cancelled.is_set():
            self._finish(record, status="failed", error="The build was cancelled (environment deleted).", started=started)
            return
        tail = _LogTail(config.build_log_max_bytes)
        dockerfile = (
            f"FROM {self.base_image}\n"
            "COPY site-packages/ /opt/env/site-packages/\n"
        ).encode("utf-8")
        # Everything that can fail on the executor's side (scratch full or
        # unmounted, no descriptor left) happens BEFORE the build container
        # exists; from its start on, the finally below kills it whatever
        # happens (REVIEW-2 P-3: a leaked build container outlived the slot).
        os.makedirs(config.scratch_dir, exist_ok=True)
        spool = tempfile.NamedTemporaryFile(prefix="yeh-env-", suffix=".tar", dir=config.scratch_dir, delete=False)
        process: subprocess.Popen[bytes] | None = None
        done = threading.Event()
        try:
            process = self.driver.start_build(name, self.base_image)
            self._run_build(record, started, name, process, spool, tail, dockerfile, done)
        finally:
            done.set()
            if process is not None:
                # The container first, whatever its CLI did: `docker run --rm`
                # removed a finished one already (the kill is then a no-op); a
                # failure or a CLI that died must not leave it running. Then
                # the CLI, and only then its pipes: closing a pipe that the
                # stderr reader is blocked on waits for that read to end.
                self.driver.kill(name)
                if process.poll() is None:
                    try:
                        process.kill()
                    except OSError:
                        pass
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    pass
                for stream in (process.stdin, process.stdout, process.stderr):
                    try:
                        if stream:
                            stream.close()
                    except OSError:
                        pass
            spool.close()
            try:
                os.unlink(spool.name)
            except OSError:
                pass

    def _run_build(self, record: BuildRecord, started: float, name: str, process: subprocess.Popen[bytes],
                   spool: IO[bytes], tail: "_LogTail", dockerfile: bytes, done: threading.Event) -> None:
        config = self.config
        if record.cancelled.is_set():  # cancelled between the check and the start
            self.driver.kill(name)
        timed_out = threading.Event()

        def watchdog() -> None:
            if not done.wait(config.build_timeout_seconds):
                timed_out.set()
                self.driver.kill(name)
                try:
                    process.kill()
                except OSError:
                    pass

        def drain_stderr() -> None:
            assert process.stderr is not None
            while True:
                chunk = process.stderr.read1(65536) if hasattr(process.stderr, "read1") else process.stderr.read(65536)
                if not chunk:
                    return
                tail.feed(chunk)

        threading.Thread(target=watchdog, name=f"{name}-watchdog", daemon=True).start()
        stderr_reader = threading.Thread(target=drain_stderr, name=f"{name}-stderr", daemon=True)
        stderr_reader.start()
        info: OverlayInfo | None = None
        clean_error: str | None = None
        assert process.stdin is not None and process.stdout is not None
        try:
            # One JSON line; stdin stays open: build.py exits only after we
            # close it, once the whole archive is here (below), so the end of
            # its output can never be lost to the container's exit.
            process.stdin.write(json.dumps({"requirements": "\n".join(record.requirements) + "\n"}).encode("utf-8") + b"\n")
            process.stdin.flush()
        except (BrokenPipeError, OSError):
            pass
        try:
            info = clean_overlay_tar(
                process.stdout, spool, dockerfile=dockerfile, max_bytes=config.env_max_bytes,
                max_files=config.max_env_files, base_packages=self.base_packages,
            )
        except TarCleanError as error:
            clean_error = str(error)
            try:
                process.stdout.close()
            except OSError:
                pass
        finally:
            try:
                process.stdin.close()
            except OSError:
                pass
        exit_code = process.wait()
        done.set()
        # The last lines (build.py's "streamed N files" summary) may still be
        # in the pipe: read it to its end (the process has exited) first.
        stderr_reader.join(timeout=5)
        spool.flush()
        log = tail.text()
        if record.cancelled.is_set():
            self._finish(record, status="failed", log=log, started=started,
                         error="The build was cancelled (environment deleted).")
            return
        if timed_out.is_set():
            self._finish(record, status="failed", log=log, started=started,
                         error=f"The build exceeded its {config.build_timeout_seconds:g} second limit.")
            return
        if exit_code != 0 or clean_error or info is None:
            hint = big_wheel_hint(record.requirements, config.env_max_mb)
            if "No space left on device" in log or (clean_error and "size cap" in clean_error):
                message = f"The environment exceeds the {config.env_max_mb} MB size cap.{hint}"
            elif exit_code in (125, 126, 127):
                message = "The build sandbox could not be started."
            elif exit_code == 2:  # build.py: pip failed
                message = "pip could not install the requirements; see the build log for the failing package."
            elif exit_code == 3:
                message = "The build could not list the installed files; see the build log."
            elif clean_error:
                # Checked before a generic non-zero exit: when the layer is
                # rejected we stop reading, and the docker CLI then fails on
                # its own stdout ("broken pipe") with an exit code of its own.
                message = f"The build produced an invalid layer: {clean_error}"
            elif exit_code != 0:
                message = f"The build sandbox failed (exit code {exit_code}); see the build log."
            else:
                message = "The build produced an invalid layer: empty stream"
            self._finish(record, status="failed", error=message, log=log, started=started)
            return
        if info.files and not info.packages:
            # Every installed wheel has a *.dist-info/METADATA; without one
            # the packages can be neither listed nor checked against the base.
            # The received counts against build.py's "streamed N files" line
            # tell a truncated stream from a listing that missed the files.
            self._finish(record, status="failed", log=log, started=started, error=(
                "The build installed files but no package metadata (*.dist-info/METADATA) reached the executor "
                f"({info.files} files, {info.bytes} bytes received); see the build log."
            ))
            return
        if info.base_conflicts:
            conflict = info.base_conflicts[0]
            self._finish(record, status="failed", log=log, started=started, error=(
                f"Dependency resolution installed {conflict['name']} {conflict['version']}, but the base image "
                f"provides {conflict['name']} {conflict['baseVersion']}. Pin packages that are compatible with the "
                f"base versions (see /bases)."
            ))
            return
        if self.env_bytes(fresh=True) + info.bytes > config.env_total_max_bytes:
            self._finish(record, status="failed", log=log, started=started, error=(
                "Environment storage is full; delete unused environments before building new ones."
            ))
            return
        packages = info.packages[:MAX_PACKAGES_IN_LABEL]
        labels = {
            ENV_LABEL: "1",
            "yeh.env.hash": record.content_hash,
            "yeh.env.base": BASE_ID,
            "yeh.env.sizeBytes": str(info.bytes),
            "yeh.env.files": str(info.files),
            "yeh.env.packages": json.dumps(packages, separators=(",", ":")),
            "yeh.env.requirements": json.dumps(record.requirements, separators=(",", ":")),
        }
        spool.seek(0)
        try:
            self.driver.build_image(record.image_tag, spool, labels, timeout=config.build_timeout_seconds)
        except DockerError as error:
            self._finish(record, status="failed", log=log + "\n" + error.stderr[-2000:], started=started,
                         error="Assembling the environment image failed; see the build log.")
            return
        if record.cancelled.is_set():  # deleted while the image was being assembled
            try:
                self.driver.remove_image(record.image_tag)
            except DockerError:
                pass
            self._finish(record, status="failed", log=log, started=started,
                         error="The build was cancelled (environment deleted).")
            return
        self._finish(record, status="ready", log=log, started=started, size_bytes=info.bytes, packages=packages)
