"""Sanitizing re-pack of the overlay tar a build sandbox streams to stdout.

The stream comes from a container that just ran researcher-chosen wheels'
install steps, so it is attacker-controlled. Nothing from it reaches
`docker build` directly: every member is checked (regular files and
directories only, normalized relative paths under ``site-packages/``, bounded
count and size) and written into a NEW archive with fixed ownership, modes
and mtimes, together with a Dockerfile the executor wrote itself. Package
names/versions are read from ``*.dist-info/METADATA`` entries on the way (from
their first MAX_METADATA_BYTES: the Name/Version headers come first).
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
END_MARKER = b"\0" * (2 * tarfile.BLOCKSIZE)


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
            counted = _Counting(source)
            with tarfile.open(fileobj=counted, mode="r|", format=tarfile.PAX_FORMAT) as dirty:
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
                    if DIST_INFO_RE.fullmatch(name):
                        head = stream.read(min(member.size, MAX_METADATA_BYTES))
                        if len(head) != min(member.size, MAX_METADATA_BYTES):
                            raise TarCleanError("truncated stream")
                        package = _package_from_metadata(head.decode("utf-8", "replace"))
                        if package:
                            info.packages.append(package)
                            normalized = normalize_name(package["name"])
                            if normalized in base_packages:
                                info.base_conflicts.append({**package, "baseVersion": base_packages[normalized]})
                        clean.addfile(entry, _Bounded(stream, member.size - len(head), head))
                    else:
                        clean.addfile(entry, _Bounded(stream, member.size))
                # tarfile ends a stream silently at a missing, partial or
                # invalid header after the first member: a stream cut short
                # (CI under gVisor once lost the overlay's last ~50 KB: a .pyc
                # and the whole *.dist-info) would pass as a smaller layer.
                # The end-of-archive marker must follow the last member.
                if not counted.has_zeros_at(dirty.offset, len(END_MARKER)):
                    raise TarCleanError(
                        f"truncated stream: no end-of-archive marker after {info.files} files, {info.bytes} bytes"
                    )
        except tarfile.TarError as error:
            raise TarCleanError(f"invalid overlay archive: {error}") from None
    info.packages.sort(key=lambda item: (item["name"].lower(), item["version"]))
    return info


class _Counting:
    """The untrusted stream, counted, with its last bytes kept for the
    end-of-archive check (tarfile reads ahead at most one 10 KB record)."""

    KEEP = 64 * 1024

    def __init__(self, raw: BinaryIO):
        self._raw = raw
        self.total = 0
        self._tail = b""

    def read(self, size: int = -1) -> bytes:
        data = self._raw.read(size)
        self.total += len(data)
        self._tail = (self._tail + data)[-self.KEEP:]
        return data

    def has_zeros_at(self, offset: int, length: int) -> bool:
        """Whether the stream holds ``length`` zero bytes at ``offset``
        (reading them now if they were not read yet)."""
        while self.total < offset + length:
            if not self.read(offset + length - self.total):
                return False
        start = offset - (self.total - len(self._tail))
        return start >= 0 and self._tail[start:start + length] == b"\0" * length


class _Bounded(io.RawIOBase):
    """Reads ``prefix`` (bytes already taken from the member), then exactly
    ``size`` more bytes from ``stream``; short reads are an error so a lying
    size header cannot desynchronize the output archive."""

    def __init__(self, stream: BinaryIO, size: int, prefix: bytes = b""):
        self._stream = stream
        self._remaining = size
        self._prefix = prefix

    def readable(self) -> bool:
        return True

    def read(self, amount: int = -1) -> bytes:  # type: ignore[override]
        # Full reads only: tarfile's copy treats a short read as the end of the data.
        out = b""
        if self._prefix:
            count = len(self._prefix) if amount < 0 else min(amount, len(self._prefix))
            out, self._prefix = self._prefix[:count], self._prefix[count:]
            if amount >= 0:
                amount -= count
                if amount == 0:
                    return out
        if self._remaining <= 0:
            return out
        chunk = self._stream.read(self._remaining if amount < 0 else min(amount, self._remaining, _COPY_CHUNK))
        if not chunk:
            raise TarCleanError("truncated stream")
        self._remaining -= len(chunk)
        return out + chunk
