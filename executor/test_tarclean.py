from __future__ import annotations

import io
import tarfile
import unittest

from yeh_executor.tarclean import TarCleanError, clean_overlay_tar

DOCKERFILE = b"FROM base\nCOPY site-packages/ /opt/env/site-packages/\n"


def dirty_tar(members: list[tuple[str, bytes | None, int | None, int]]) -> io.BytesIO:
    """members: (name, data or None for dir, mode or None, type)."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w") as archive:
        for name, data, mode, kind in members:
            info = tarfile.TarInfo(name)
            info.type = kind
            info.uid = info.gid = 1234
            info.mtime = 99
            info.mode = mode if mode is not None else (0o755 if kind == tarfile.DIRTYPE else 0o644)
            if kind == tarfile.SYMTYPE:
                info.linkname = "/etc/passwd"
            if data is not None:
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
            else:
                archive.addfile(info)
    buffer.seek(0)
    return buffer


def clean(members, **kwargs):
    out = io.BytesIO()
    kwargs.setdefault("max_bytes", 1024 * 1024)
    kwargs.setdefault("max_files", 100)
    info = clean_overlay_tar(dirty_tar(members), out, dockerfile=DOCKERFILE, **kwargs)
    out.seek(0)
    with tarfile.open(fileobj=out, mode="r:") as archive:
        return info, {m.name: m for m in archive.getmembers()}, archive


class CleanTarTests(unittest.TestCase):
    def test_repacks_with_fixed_metadata_and_reads_packages(self) -> None:
        info, members, _ = clean([
            ("site-packages", None, None, tarfile.DIRTYPE),
            ("site-packages/pkg", None, None, tarfile.DIRTYPE),
            ("site-packages/pkg/__init__.py", b"x = 1\n", 0o600, tarfile.REGTYPE),
            ("site-packages/pkg/tool.so", b"\x7fELF", 0o755, tarfile.REGTYPE),
            ("site-packages/pkg-1.0.dist-info", None, None, tarfile.DIRTYPE),
            ("site-packages/pkg-1.0.dist-info/METADATA", b"Metadata-Version: 2.1\nName: Pkg_Name\nVersion: 1.0\n", None, tarfile.REGTYPE),
        ], base_packages={"numpy": "2.5.3"})
        self.assertEqual(set(members), {"Dockerfile", "site-packages", "site-packages/pkg", "site-packages/pkg/__init__.py",
                                        "site-packages/pkg/tool.so", "site-packages/pkg-1.0.dist-info",
                                        "site-packages/pkg-1.0.dist-info/METADATA"})
        for member in members.values():
            self.assertEqual((member.uid, member.gid, member.mtime), (0, 0, 0), member.name)
        self.assertEqual(members["site-packages/pkg/__init__.py"].mode, 0o644)
        self.assertEqual(members["site-packages/pkg/tool.so"].mode, 0o755)
        self.assertEqual(members["Dockerfile"].size, len(DOCKERFILE))
        self.assertEqual(info.packages, [{"name": "Pkg_Name", "version": "1.0"}])
        self.assertEqual(info.base_conflicts, [])
        self.assertEqual(info.files, 3)
        self.assertEqual(info.bytes, 6 + 4 + len(b"Metadata-Version: 2.1\nName: Pkg_Name\nVersion: 1.0\n"))

    def test_base_conflict_detected(self) -> None:
        info, _, _ = clean([
            ("site-packages/numpy-1.26.4.dist-info/METADATA", b"Name: numpy\nVersion: 1.26.4\n", None, tarfile.REGTYPE),
        ], base_packages={"numpy": "2.5.3"})
        self.assertEqual(info.base_conflicts, [{"name": "numpy", "version": "1.26.4", "baseVersion": "2.5.3"}])

    def test_rejects_symlinks_traversal_absolute_and_outside_root(self) -> None:
        cases = [
            [("site-packages/evil", None, None, tarfile.SYMTYPE)],
            [("site-packages/../../etc/x", b"1", None, tarfile.REGTYPE)],
            [("/etc/x", b"1", None, tarfile.REGTYPE)],
            [("other/x.py", b"1", None, tarfile.REGTYPE)],
            [("site-packages/x", None, None, tarfile.FIFOTYPE)],
            [("site-packages/a.py", b"1", None, tarfile.REGTYPE), ("site-packages/a.py", b"2", None, tarfile.REGTYPE)],
        ]
        for members in cases:
            with self.assertRaises(TarCleanError, msg=str(members)):
                clean(members)

    def test_size_and_count_caps(self) -> None:
        with self.assertRaises(TarCleanError) as caught:
            clean([("site-packages/big", b"x" * 2048, None, tarfile.REGTYPE)], max_bytes=1024)
        self.assertIn("size cap", str(caught.exception))
        with self.assertRaises(TarCleanError):
            clean([("site-packages/a", b"1", None, tarfile.REGTYPE), ("site-packages/b", b"1", None, tarfile.REGTYPE)],
                  max_files=1)

    def test_truncated_stream(self) -> None:
        buffer = dirty_tar([("site-packages/a.py", b"x" * 5000, None, tarfile.REGTYPE)])
        truncated = io.BytesIO(buffer.getvalue()[:1024])
        with self.assertRaises(TarCleanError):
            clean_overlay_tar(truncated, io.BytesIO(), dockerfile=DOCKERFILE, max_bytes=10_000, max_files=10)

    def test_garbage_is_an_error(self) -> None:
        with self.assertRaises(TarCleanError):
            clean_overlay_tar(io.BytesIO(b"not a tar at all" * 100), io.BytesIO(), dockerfile=DOCKERFILE,
                              max_bytes=10_000, max_files=10)


if __name__ == "__main__":
    unittest.main()
