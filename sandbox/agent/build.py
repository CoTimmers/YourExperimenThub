#!/usr/bin/env python3
"""Environment build step, run by the executor inside a build sandbox (P3).

    python -I /opt/yeh/build.py   < {"requirements": "name==version\\n..."}

Installs the pinned requirements as ONE overlay next to the base image's
site-packages and streams that overlay to stdout as a tar archive; the
executor sanitizes the stream and turns it into the `yeh-env:<hash>` image.

- `pip install --only-binary=:all:` — wheels only, never an sdist build.
- `--prefix /work/overlay` instead of `--target`: `--target` implies
  `--ignore-installed` and would copy numpy & co. into every environment
  layer; with `--prefix` pip sees the base packages as already satisfied, so
  the layer holds only what the base lacks. Anything that still resolves to a
  base package (a different pinned version) is refused by the executor.
- pip's own output goes to stderr (the executor keeps the last 64 KB as the
  build log); stdout is reserved for the tar stream.
- /work and /tmp are size-capped tmpfs mounts, so a build can never fill the
  host disk; the egress proxy is the only network path (PyPI hosts only).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import sysconfig
import tarfile
import time

MAX_STDIN_BYTES = 64 * 1024
MAX_LINES = 40
OVERLAY = "/work/overlay"
REQUIREMENTS_PATH = "/work/requirements.txt"
REQUIREMENT_RE = re.compile(
    r"^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)(\[[A-Za-z0-9._,\s-]+\])?==([A-Za-z0-9!+.*_-]+)$"
)


def log(message: str) -> None:
    sys.stderr.write(message.rstrip("\n") + "\n")
    sys.stderr.flush()


def read_request(stdin_fd: int) -> str:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = os.read(stdin_fd, 65536)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_STDIN_BYTES:
            raise SystemExit("build request too large")
        chunks.append(chunk)
    try:
        message = json.loads(b"".join(chunks).decode("utf-8"))
    except ValueError as error:
        raise SystemExit(f"invalid build request: {error}") from None
    requirements = message.get("requirements") if isinstance(message, dict) else None
    if not isinstance(requirements, str):
        raise SystemExit("build request must contain a requirements string")
    return requirements


def validated_lines(requirements: str) -> list[str]:
    """Defense in depth: the executor already enforced these rules."""
    lines: list[str] = []
    for raw in requirements.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if not REQUIREMENT_RE.fullmatch(line):
            raise SystemExit(f"refusing requirement line {line[:200]!r}: only name[extras]==version is allowed")
        lines.append(line)
    if len(lines) > MAX_LINES:
        raise SystemExit(f"at most {MAX_LINES} requirement lines are allowed")
    return lines


def tar_filter(info: tarfile.TarInfo) -> tarfile.TarInfo | None:
    if not (info.isfile() or info.isdir()):
        return None  # no symlinks, devices, fifos
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    info.mtime = 0
    info.mode = 0o755 if info.isdir() or (info.mode & 0o111) else 0o644
    return info


def main() -> int:
    parser = argparse.ArgumentParser(description="YourExperimenThub environment build step")
    # The executor never passes these (the sandbox paths are fixed); they let
    # the unit tests run the real script against a temporary directory.
    parser.add_argument("--overlay", default=OVERLAY)
    parser.add_argument("--requirements", default=REQUIREMENTS_PATH)
    args = parser.parse_args()
    overlay, requirements_path = args.overlay, args.requirements

    stdin_fd = os.dup(0)
    stdout_fd = os.dup(1)
    devnull = os.open(os.devnull, os.O_RDWR)
    os.dup2(devnull, 0)
    os.dup2(2, 1)  # pip (and anything else) prints to stderr; stdout is the tar stream
    os.close(devnull)

    requirements = read_request(stdin_fd)
    os.close(stdin_fd)
    lines = validated_lines(requirements)
    os.makedirs(overlay, exist_ok=True)
    with open(requirements_path, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    log(f"[yeh-build] {len(lines)} requirement line(s); installing wheels into {overlay}")

    started = time.monotonic()
    command = [
        sys.executable, "-I", "-m", "pip", "install",
        "--only-binary=:all:",
        "--no-cache-dir",
        "--prefix", overlay,
        "--no-warn-script-location",
        "--disable-pip-version-check",
        "--no-input",
        "--no-color",
        "--progress-bar", "off",
        "-r", requirements_path,
    ]
    if lines:
        completed = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=2, stderr=2, check=False)
        if completed.returncode != 0:
            log(f"[yeh-build] pip failed with exit code {completed.returncode} after {time.monotonic() - started:.1f}s")
            return 2
    else:
        log("[yeh-build] no requirements: building an empty environment layer")

    site_dir = sysconfig.get_path("purelib", vars={"base": overlay, "platbase": overlay})
    os.makedirs(site_dir, exist_ok=True)
    subprocess.run(
        [sys.executable, "-I", "-m", "pip", "list", "--path", site_dir, "--format", "columns",
         "--disable-pip-version-check"],
        stdin=subprocess.DEVNULL, stdout=2, stderr=2, check=False,
    )

    file_count = 0
    byte_count = 0
    with os.fdopen(stdout_fd, "wb", buffering=0) as raw_out:
        with tarfile.open(fileobj=raw_out, mode="w|", format=tarfile.PAX_FORMAT) as archive:
            for root, dirs, files in os.walk(site_dir):
                dirs.sort()
                relative_root = os.path.relpath(root, site_dir)
                arc_root = "site-packages" if relative_root == "." else f"site-packages/{relative_root}"
                if relative_root != ".":
                    info = archive.gettarinfo(root, arcname=arc_root)
                    filtered = tar_filter(info)
                    if filtered is not None:
                        archive.addfile(filtered)
                for name in sorted(files):
                    path = os.path.join(root, name)
                    if os.path.islink(path) or not os.path.isfile(path):
                        continue
                    info = archive.gettarinfo(path, arcname=f"{arc_root}/{name}")
                    filtered = tar_filter(info)
                    if filtered is None:
                        continue
                    with open(path, "rb") as handle:
                        archive.addfile(filtered, handle)
                    file_count += 1
                    byte_count += info.size
    log(f"[yeh-build] streamed {file_count} files, {byte_count} bytes in {time.monotonic() - started:.1f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
