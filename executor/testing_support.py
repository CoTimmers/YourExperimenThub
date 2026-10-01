"""Shared fakes for the executor unit tests (no Docker daemon needed).

- FakeDockerCli: records docker CLI calls, serves canned answers.
- LocalSandboxDriver: starts the REAL sandbox agent (sandbox/agent/agent.py)
  as a local `python -I` subprocess instead of a container.
- LocalBuildDriver: runs a local stand-in for the build sandbox that streams a
  tar for a chosen scenario, and keeps "images" in memory.
"""

from __future__ import annotations

import io
import os
import subprocess
import sys
import tarfile
import tempfile
import textwrap
from typing import IO, Any

from yeh_executor.config import Config
from yeh_executor.dockercli import SandboxSpec

EXECUTOR_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(EXECUTOR_DIR)
SANDBOX_DIR = os.path.join(REPO_ROOT, "sandbox")
AGENT_PATH = os.path.join(SANDBOX_DIR, "agent", "agent.py")
BOOTSTRAP = (
    "import runpy, sys; sys.path.insert(0, sys.argv[1]); sys.argv = [sys.argv[2]] + sys.argv[3:]; "
    "runpy.run_path(sys.argv[0], run_name='__main__')"
)
TOKEN = "t" * 40


def test_config(**overrides: Any) -> Config:
    base: dict[str, Any] = {
        "token": TOKEN, "sandbox_dir": SANDBOX_DIR, "scratch_dir": tempfile.mkdtemp(prefix="yeh-scratch-"),
        "sandbox_runtime": "runc", "allow_insecure_runtime": True, "log_requests": False,
        "load_timeout_seconds": 20.0, "fit_timeout_seconds": 20.0, "rank_timeout_seconds": 5.0,
        "validation_timeout_seconds": 30.0, "execution_queue_timeout_seconds": 0.3,
        "sandbox_idle_seconds": 600.0, "max_warm_sandboxes": 3, "max_concurrent_executions": 4,
        "max_concurrent_validations": 2, "build_timeout_seconds": 20.0, "env_max_mb": 16,
        "env_total_max_gb": 0.1,
    }
    base.update(overrides)
    return Config(**base)


PROJECT = {
    "recommender.py": textwrap.dedent(
        """
        import yeh

        class Recommender:
            def __init__(self):
                self.calls = 0

            def fit(self, dataset):
                self.videos = len(dataset["videos"])

            def rank(self, request):
                self.calls += 1
                print("call", self.calls)
                feats = yeh.candidate_features(request)
                return {f["video_id"]: f["view_count"] for f in feats}
        """
    ),
}


def project_with_rank(body: str, extra_imports: str = "") -> dict[str, str]:
    return {"recommender.py": f"import os, sys, time, math{extra_imports}\nclass Recommender:\n    def rank(self, request):\n"
            + textwrap.indent(textwrap.dedent(body), "        ")}


def candidate(video_id: str, views: float = 1.0) -> dict[str, Any]:
    return {"videoId": video_id, "title": f"Video {video_id}", "description": "", "tags": [], "providerId": "p",
            "publishedAt": "2026-09-01T00:00:00Z", "viewCount": views, "likeCount": 0, "dislikeCount": 0,
            "commentCount": 0, "position": 1, "hasEngagementData": True}


def rank_request(ids: list[str] | None = None, limit: int = 10) -> dict[str, Any]:
    ids = ids or ["a", "b", "c"]
    return {"participantId": "p1", "algorithmId": "proj", "limit": limit,
            "candidates": [candidate(video_id, views=index + 1) for index, video_id in enumerate(ids)],
            "interactions": []}


def dataset() -> dict[str, Any]:
    return {"videos": [candidate("a"), candidate("b")], "interactions": []}


def rank_body(**overrides: Any) -> dict[str, Any]:
    body = {"tenantId": "tenant-1", "experimentId": "exp-1", "projectHash": "h" * 64, "imageTag": None,
            "baseId": "scientific-cpu-1", "datasetVersion": "exp-1:3", "request": rank_request()}
    body.update(overrides)
    return body


def validate_body(files: dict[str, str] | None = None, **overrides: Any) -> dict[str, Any]:
    body = {"tenantId": "tenant-1", "imageTag": None, "baseId": "scientific-cpu-1", "files": files or PROJECT,
            "dataset": dataset(), "request": rank_request()}
    body.update(overrides)
    return body


class FakeDockerCli:
    """Enough of DockerCli for ExecutorService/BuildManager without a daemon."""

    def __init__(self, runtimes: dict[str, Any] | None = None, images: dict[str, dict[str, str]] | None = None):
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self._runtimes = {"runc": {}, "runsc": {}} if runtimes is None else runtimes
        self.images: dict[str, dict[str, str]] = images or {}
        self.containers: list[str] = []
        self.build_fail: str | None = None

    def server_version(self) -> str:
        self.calls.append(("server_version", ()))
        return "29.7.2-fake"

    def runtimes(self) -> dict[str, Any]:
        self.calls.append(("runtimes", ()))
        return dict(self._runtimes)

    def list_containers(self, label: str) -> list[str]:
        self.calls.append(("list_containers", (label,)))
        return list(self.containers)

    def remove_containers(self, ids: list[str]) -> None:
        self.calls.append(("remove_containers", (tuple(ids),)))
        self.containers = [c for c in self.containers if c not in ids]

    def kill_container(self, name: str) -> None:
        self.calls.append(("kill_container", (name,)))

    def remove_container(self, name: str) -> None:
        self.calls.append(("remove_container", (name,)))

    def image_labels(self, tag: str) -> dict[str, str] | None:
        self.calls.append(("image_labels", (tag,)))
        return None if tag not in self.images else dict(self.images[tag])

    def image_exists(self, tag: str) -> bool:
        return tag in self.images

    def list_image_tags(self, label: str) -> list[str]:
        key, _, value = label.partition("=")
        return sorted(tag for tag, labels in self.images.items() if labels.get(key) == value)

    def remove_image(self, tag: str) -> bool:
        self.calls.append(("remove_image", (tag,)))
        return self.images.pop(tag, None) is not None

    def build_image(self, tag: str, *, context_dir: str | None = None, context_tar: IO[bytes] | None = None,
                    labels: dict[str, str] | None = None, network: str | None = "none", timeout: float) -> str:
        self.calls.append(("build_image", (tag, context_dir, network)))
        if self.build_fail:
            from yeh_executor.dockercli import DockerError

            raise DockerError(self.build_fail, stderr=self.build_fail, returncode=1)
        self.images[tag] = dict(labels or {})
        return "ok"

    def popen(self, args: list[str]) -> subprocess.Popen[bytes]:  # pragma: no cover - drivers are injected
        raise AssertionError("FakeDockerCli.popen must not be used; inject a driver")


class LocalSandboxDriver:
    """Starts the real agent locally; ``kill`` kills that process."""

    def __init__(self) -> None:
        self.root = tempfile.mkdtemp(prefix="yeh-work-")
        self.processes: dict[str, subprocess.Popen[bytes]] = {}
        self.started: list[SandboxSpec] = []
        self.killed: list[str] = []
        self.fail_start = False

    def start(self, spec: SandboxSpec) -> subprocess.Popen[bytes]:
        self.started.append(spec)
        if self.fail_start:
            process = subprocess.Popen(
                [sys.executable, "-c", "import sys; sys.stderr.write('docker: Error response from daemon: no such image\\n'); sys.exit(125)"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            )
        else:
            work = tempfile.mkdtemp(prefix=spec.name + "-", dir=self.root)
            process = subprocess.Popen(
                [sys.executable, "-I", "-c", BOOTSTRAP, SANDBOX_DIR, AGENT_PATH, "--work", os.path.join(work, "project")],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            )
        self.processes[spec.name] = process
        return process

    def kill(self, name: str) -> None:
        self.killed.append(name)
        process = self.processes.get(name)
        if process is not None and process.poll() is None:
            process.kill()

    def alive_count(self) -> int:
        return sum(1 for p in self.processes.values() if p.poll() is None)

    def close(self) -> None:
        for process in self.processes.values():
            if process.poll() is None:
                process.kill()
            process.wait(timeout=5)


FAKE_BUILD_SCRIPT = r"""
import io, json, os, sys, tarfile, time
scenario = sys.argv[1]
request = json.loads(sys.stdin.readline())  # one line; stdin stays open until the executor has the archive
sys.stderr.write("[fake-build] requirements: " + request["requirements"].replace("\n", " ") + "\n")
if scenario == "fail":
    sys.stderr.write("ERROR: No matching distribution found for nope==1.0\n[yeh-build] pip failed with exit code 1\n")
    sys.exit(2)
if scenario == "nospace":
    sys.stderr.write("OSError: [Errno 28] No space left on device\n")
    sys.exit(2)
if scenario == "hang":
    time.sleep(60)
    sys.exit(0)
if scenario == "slow":  # holds its memory for a moment, then succeeds
    time.sleep(1.0)
    scenario = "ok"
if scenario == "unlistable":
    sys.stderr.write("[yeh-build] cannot list the installed files: [Errno 22] Invalid argument\n")
    sys.exit(3)
out = os.fdopen(1, "wb", buffering=0)
if scenario == "truncated":  # the stream stops inside the second member's header
    whole = io.BytesIO()
    with tarfile.open(fileobj=whole, mode="w|") as archive:
        for name, data in (("site-packages/tinypkg/__init__.py", b"x = 1\n"),
                           ("site-packages/tinypkg-0.1.0.dist-info/METADATA", b"Name: TinyPkg\nVersion: 0.1.0\n")):
            info = tarfile.TarInfo(name); info.size = len(data); archive.addfile(info, io.BytesIO(data))
    out.write(whole.getvalue()[:1024 + 100])
    sys.exit(0)
if scenario == "broken":  # a layer the executor rejects, then the CLI fails on its own stdout
    out.write(b"not a tar archive" * 64)
    sys.stderr.write("write /dev/stdout: broken pipe\n")
    sys.exit(1)
tar = tarfile.open(fileobj=out, mode="w|")
def add(name, data=b"", mode=0o644, kind=None):
    info = tarfile.TarInfo(name); info.size = len(data); info.mode = mode
    if kind: info.type = kind
    tar.addfile(info, io.BytesIO(data) if kind is None else None)
add("site-packages", kind=tarfile.DIRTYPE, mode=0o755)
if scenario == "ok":
    add("site-packages/tinypkg", kind=tarfile.DIRTYPE, mode=0o755)
    add("site-packages/tinypkg/__init__.py", b"VERSION='0.1.0'\n")
    add("site-packages/tinypkg-0.1.0.dist-info", kind=tarfile.DIRTYPE, mode=0o755)
    add("site-packages/tinypkg-0.1.0.dist-info/METADATA", b"Metadata-Version: 2.1\nName: TinyPkg\nVersion: 0.1.0\n")
elif scenario == "nometadata":
    add("site-packages/tinypkg", kind=tarfile.DIRTYPE, mode=0o755)
    add("site-packages/tinypkg/__init__.py", b"VERSION='0.1.0'\n")
    add("site-packages/tinypkg-0.1.0.dist-info", kind=tarfile.DIRTYPE, mode=0o755)
elif scenario == "conflict":
    add("site-packages/numpy-1.26.4.dist-info", kind=tarfile.DIRTYPE, mode=0o755)
    add("site-packages/numpy-1.26.4.dist-info/METADATA", b"Name: numpy\nVersion: 1.26.4\n")
elif scenario == "huge":
    add("site-packages/big.bin", b"x" * (20 * 1024 * 1024))
elif scenario == "symlink":
    info = tarfile.TarInfo("site-packages/evil"); info.type = tarfile.SYMTYPE; info.linkname = "/etc/passwd"
    tar.addfile(info)
elif scenario == "traversal":
    add("site-packages/../../etc/cron.d/x", b"boom")
tar.close()
sys.stderr.write("[fake-build] done\n")
# As build.py: exit only once the executor closed stdin (it has the archive).
import select
if not select.select([sys.stdin], [], [], 10)[0] or sys.stdin.read():
    sys.stderr.write("[fake-build] the executor never confirmed the archive\n")
    sys.exit(9)
"""


class LocalBuildDriver:
    def __init__(self, scenario: str = "ok"):
        self.scenario = scenario
        self.images: dict[str, dict[str, str]] = {}
        self.contexts: dict[str, list[str]] = {}
        self.processes: dict[str, subprocess.Popen[bytes]] = {}
        self.killed: list[str] = []
        self.fail_docker_build = False

    def start_build(self, name: str, image: str) -> subprocess.Popen[bytes]:
        process = subprocess.Popen(
            [sys.executable, "-c", FAKE_BUILD_SCRIPT, self.scenario],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        self.processes[name] = process
        return process

    def kill(self, name: str) -> None:
        self.killed.append(name)
        process = self.processes.get(name)
        if process is not None and process.poll() is None:
            process.kill()

    def build_image(self, tag: str, context_tar: IO[bytes], labels: dict[str, str], timeout: float) -> None:
        data = context_tar.read()
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as archive:
            self.contexts[tag] = [member.name for member in archive.getmembers()]
        if self.fail_docker_build:
            from yeh_executor.dockercli import DockerError

            raise DockerError("docker build failed: boom", stderr="boom", returncode=1)
        self.images[tag] = dict(labels)

    def image_labels(self, tag: str) -> dict[str, str] | None:
        return None if tag not in self.images else dict(self.images[tag])

    def list_env_tags(self) -> list[str]:
        return sorted(tag for tag, labels in self.images.items() if labels.get("yeh.env") == "1")

    def remove_image(self, tag: str) -> bool:
        return self.images.pop(tag, None) is not None
