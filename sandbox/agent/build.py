#!/usr/bin/env python3
"""Environment build step, run by the executor inside a build sandbox (P3).

    python -I /opt/yeh/build.py   < {"requirements": "name==version\\n..."}  (one line)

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
- The process exits only when its stdin reaches EOF (or after a minute): the
  executor closes it once it has read the archive's end-of-archive marker,
  so output still on its way out is never cut off by the container's exit
  (under gVisor, CI once received an archive without its last ~50 KB).
- The installed tree is listed in full before anything is streamed, each
  entry classified with lstat (never a directory entry's d_type): a listing
  error fails the build (exit 3) instead of silently dropping a subtree such
  as a package's *.dist-info, and the log names what was found.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import select
import stat
import subprocess
import sys
import sysconfig
import tarfile
import time

MAX_STDIN_BYTES = 64 * 1024
RECEIPT_TIMEOUT_SECONDS = 60.0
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
    """The JSON request: its first line (the executor keeps stdin open after
    it, see wait_for_receipt), or everything up to EOF."""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = os.read(stdin_fd, 65536)
        if not chunk:
            break
        newline = chunk.find(b"\n")
        if newline >= 0:
            chunk = chunk[:newline]
        total += len(chunk)
        if total > MAX_STDIN_BYTES:
            raise SystemExit("build request too large")
        chunks.append(chunk)
        if newline >= 0:
            break
    try:
        message = json.loads(b"".join(chunks).decode("utf-8"))
    except ValueError as error:
        raise SystemExit(f"invalid build request: {error}") from None
    requirements = message.get("requirements") if isinstance(message, dict) else None
    if not isinstance(requirements, str):
        raise SystemExit("build request must contain a requirements string")
    return requirements


def wait_for_receipt(stdin_fd: int, timeout: float = RECEIPT_TIMEOUT_SECONDS) -> bool:
    """Block until stdin reaches EOF — the executor closes it once it holds
    the whole archive — so that the container never exits with the end of
    its output still on the way. False after ``timeout`` seconds."""
    deadline = time.monotonic() + timeout
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return False
        readable, _, _ = select.select([stdin_fd], [], [], remaining)
        if readable and not os.read(stdin_fd, 4096):
            return True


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


def list_overlay(site_dir: str) -> tuple[list[tuple[str, str, bool, int]], int]:
    """Every directory and regular file under ``site_dir`` as (path, archive
    name, is_dir, size), parents before their contents, and the number of other
    entries skipped (symlinks, devices, fifos). Types come from lstat, not
    from the directory entry's d_type; an unreadable directory or entry
    raises OSError (os.walk would silently skip it)."""
    entries: list[tuple[str, str, bool, int]] = []
    skipped = 0
    pending = [(site_dir, "site-packages")]
    while pending:
        directory, arc_dir = pending.pop()
        subdirectories: list[tuple[str, str]] = []
        for name in sorted(os.listdir(directory)):
            path = os.path.join(directory, name)
            arcname = f"{arc_dir}/{name}"
            status = os.lstat(path)
            if stat.S_ISDIR(status.st_mode):
                entries.append((path, arcname, True, 0))
                subdirectories.append((path, arcname))
            elif stat.S_ISREG(status.st_mode):
                entries.append((path, arcname, False, status.st_size))
            else:
                skipped += 1
        pending.extend(reversed(subdirectories))
    return entries, skipped


def describe_overlay(entries: list[tuple[str, str, bool, int]], skipped: int) -> list[str]:
    """Build-log lines: files and bytes per top-level entry of site-packages,
    and every *.dist-info directory with whether it holds METADATA (the
    executor reads package names and versions from it)."""
    files: dict[str, int] = {}
    sizes: dict[str, int] = {}
    dist_infos: dict[str, bool] = {}
    for _path, arcname, is_dir, size in entries:
        parts = arcname.split("/")
        top = parts[1]
        files.setdefault(top, 0)
        sizes.setdefault(top, 0)
        if top.endswith(".dist-info"):
            dist_infos.setdefault(top, False)
        if is_dir:
            continue
        files[top] += 1
        sizes[top] += size
        if len(parts) == 3 and top.endswith(".dist-info") and parts[2] == "METADATA":
            dist_infos[top] = True
    total_files = sum(files.values())
    lines = [f"[yeh-build] site-packages: {len(files)} top-level entries, {total_files} files, "
             f"{sum(sizes.values())} bytes, {skipped} non-regular entries skipped"]
    for top in sorted(files)[:200]:
        lines.append(f"[yeh-build]   {top}: {files[top]} files, {sizes[top]} bytes")
    found = [f"{name}{'' if has_metadata else ' (NO METADATA)'}" for name, has_metadata in sorted(dist_infos.items())]
    lines.append(f"[yeh-build] dist-info directories: {', '.join(found) if found else 'none'}")
    if total_files and not any(dist_infos.values()):
        lines.append("[yeh-build] WARNING: files were installed but no *.dist-info/METADATA was found")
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

    # The whole listing first: an error here fails the build before a single
    # byte of the archive is written (the executor sees exit code 3).
    try:
        entries, skipped = list_overlay(site_dir)
        for line in describe_overlay(entries, skipped):
            log(line)
    except OSError as error:
        log(f"[yeh-build] cannot list the installed files: {error}")
        return 3

    file_count = 0
    byte_count = 0
    # Buffered on purpose: under gVisor a blocking write to a pipe can write
    # only part of the data, and tarfile ignores the count a raw (unbuffered)
    # file returns, so the stream lost bytes mid-member (CI: executor-
    # integration and e2e). BufferedWriter retries until every byte is out.
    with os.fdopen(stdout_fd, "wb") as raw_out:
        with tarfile.open(fileobj=raw_out, mode="w|", format=tarfile.PAX_FORMAT) as archive:
            for path, arcname, _is_dir, _size in entries:
                filtered = tar_filter(archive.gettarinfo(path, arcname=arcname))
                if filtered is None:
                    continue  # replaced by a link or a device since the listing
                if filtered.isdir():
                    archive.addfile(filtered)
                    continue
                with open(path, "rb") as handle:
                    archive.addfile(filtered, handle)
                file_count += 1
                byte_count += filtered.size
    log(f"[yeh-build] streamed {file_count} files, {byte_count} bytes in {time.monotonic() - started:.1f}s")
    if not wait_for_receipt(stdin_fd):
        log(f"[yeh-build] the executor did not confirm the archive within {RECEIPT_TIMEOUT_SECONDS:g}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
