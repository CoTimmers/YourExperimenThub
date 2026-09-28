"""Sanitizing re-pack of the overlay tar a build sandbox streams to stdout.

The stream comes from a container that just ran researcher-chosen wheels'
install steps, so it is attacker-controlled. Nothing from it reaches
`docker build` directly: every member is checked (regular files and
directories only, normalized relative paths under ``site-packages/``, bounded
count and size) and written into a NEW archive with fixed ownership, modes
and mtimes, together with a Dockerfile the executor wrote itself. Package
names/versions are read from ``*.dist-info/METADATA`` entries on the way.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import io
import posixpath
import re
import tarfile
from typing import BinaryIO

ROOT = "site-packages"
MAX_MEMBER_NAME = 512
MAX_METADATA_BYTES = 256 * 1024
DIST_INFO_RE = re.compile(r"^site-packages/([^/]+)\.dist-info/METADATA$")
NAME_LINE_RE = re.compile(r"^Name:\s*(.+?)\s*$", re.MULTILINE)
VERSION_LINE_RE = re.compile(r"^Version:\s*(.+?)\s*$", re.MULTILINE)
_COPY_CHUNK = 1024 * 1024


class TarCleanError(Exception):
    """The stream violated the layer rules; the build fails."""


@dataclass
class OverlayInfo:
    bytes: int = 0
    files: int = 0
    packages: list[dict[str, str]] = field(default_factory=list)
    base_conflicts: list[dict[str, str]] = field(default_factory=list)


def _normalized_name(raw: str) -> str:
    if len(raw) > MAX_MEMBER_NAME:
        raise TarCleanError("a member name is too long")
    if raw.startswith("/") or "\\" in raw or "\x00" in raw:
        raise TarCleanError(f"invalid member path {raw[:80]!r}")
    name = posixpath.normpath(raw)
    parts = name.split("/")
    if name in {".", ""} or any(part in {"", ".", ".."} for part in parts):
        raise TarCleanError(f"invalid member path {raw[:80]!r}")
    if parts[0] != ROOT:
        raise TarCleanError(f"member outside {ROOT}/: {raw[:80]!r}")
    return name


def _package_from_metadata(text: str) -> dict[str, str] | None:
    name = NAME_LINE_RE.search(text)
    version = VERSION_LINE_RE.search(text)
    if not name or not version:
        return None
    return {"name": name.group(1)[:200], "version": version.group(1)[:100]}


def clean_overlay_tar(
    source: BinaryIO,
    destination: BinaryIO,
    *,
    dockerfile: bytes,
    max_bytes: int,
    max_files: int,
    base_packages: dict[str, str] | None = None,
) -> OverlayInfo:
    """Stream ``source`` (untrusted tar) into ``destination`` (clean build
    context: ``Dockerfile`` + ``site-packages/...``). Raises TarCleanError."""
    from .validation import normalize_name  # local import: keeps this module dependency-light

    base_packages = {normalize_name(k): v for k, v in (base_packages or {}).items()}
    info = OverlayInfo()
    seen: set[str] = set()
    with tarfile.open(fileobj=destination, mode="w|", format=tarfile.PAX_FORMAT) as clean:
        dockerfile_info = tarfile.TarInfo("Dockerfile")
        dockerfile_info.size = len(dockerfile)
        dockerfile_info.mode = 0o644
        dockerfile_info.mtime = 0
        clean.addfile(dockerfile_info, io.BytesIO(dockerfile))
        root_info = tarfile.TarInfo(ROOT)
        root_info.type = tarfile.DIRTYPE
        root_info.mode = 0o755
        root_info.mtime = 0
        clean.addfile(root_info)
        seen.add(ROOT)
        try:
            with tarfile.open(fileobj=source, mode="r|", format=tarfile.PAX_FORMAT) as dirty:
                for member in dirty:
                    name = _normalized_name(member.name)
                    if name in seen:
                        if member.isdir():
                            continue  # the root (or a repeated directory entry) is harmless
                        raise TarCleanError(f"duplicate member {name[:80]!r}")
                    if member.isdir():
                        seen.add(name)
                        entry = tarfile.TarInfo(name)
                        entry.type = tarfile.DIRTYPE
                        entry.mode = 0o755
                        entry.mtime = 0
                        clean.addfile(entry)
                        continue
                    if not member.isfile():
                        raise TarCleanError(f"unsupported member type for {name[:80]!r} (only files and directories)")
                    if member.size < 0 or member.size > max_bytes:
                        raise TarCleanError(f"{name[:80]!r} exceeds the environment size cap")
                    info.files += 1
                    if info.files > max_files:
                        raise TarCleanError(f"the environment exceeds {max_files} files")
                    info.bytes += member.size
                    if info.bytes > max_bytes:
                        raise TarCleanError("the environment exceeds its size cap")
                    seen.add(name)
                    stream = dirty.extractfile(member)
                    if stream is None:
                        raise TarCleanError(f"unreadable member {name[:80]!r}")
                    entry = tarfile.TarInfo(name)
                    entry.size = member.size
                    entry.mode = 0o755 if member.mode & 0o111 else 0o644
                    entry.mtime = 0
                    metadata_match = DIST_INFO_RE.fullmatch(name)
                    if metadata_match and member.size <= MAX_METADATA_BYTES:
                        data = stream.read(member.size)
                        if len(data) != member.size:
                            raise TarCleanError("truncated stream")
                        package = _package_from_metadata(data.decode("utf-8", "replace"))
                        if package:
                            info.packages.append(package)
                            normalized = normalize_name(package["name"])
                            if normalized in base_packages:
                                info.base_conflicts.append({**package, "baseVersion": base_packages[normalized]})
                        clean.addfile(entry, io.BytesIO(data))
                    else:
                        clean.addfile(entry, _Bounded(stream, member.size))
        except tarfile.TarError as error:
            raise TarCleanError(f"invalid overlay archive: {error}") from None
    info.packages.sort(key=lambda item: (item["name"].lower(), item["version"]))
    return info


class _Bounded(io.RawIOBase):
    """Reads exactly ``size`` bytes from ``stream``; short reads are an error
    so a lying size header cannot desynchronize the output archive."""

    def __init__(self, stream: BinaryIO, size: int):
        self._stream = stream
        self._remaining = size

    def readable(self) -> bool:
        return True

    def read(self, amount: int = -1) -> bytes:  # type: ignore[override]
        if self._remaining <= 0:
            return b""
        chunk = self._stream.read(self._remaining if amount < 0 else min(amount, self._remaining, _COPY_CHUNK))
        if not chunk:
            raise TarCleanError("truncated stream")
        self._remaining -= len(chunk)
        return chunk
