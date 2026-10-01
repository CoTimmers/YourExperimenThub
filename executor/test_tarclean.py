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

    def test_metadata_of_any_size_is_read_and_copied_whole(self) -> None:
        """tabulate's METADATA is 34 KB (more than one copy block); some
        projects ship one larger than MAX_METADATA_BYTES. Both are listed,
        checked against the base, and copied byte for byte."""
        from yeh_executor.tarclean import MAX_METADATA_BYTES

        medium = b"Metadata-Version: 2.1\nName: tabulate\nVersion: 0.9.0\n\n" + b"d" * 34_000
        large = b"Metadata-Version: 2.1\nName: numpy\nVersion: 1.26.4\n\n" + b"e" * (MAX_METADATA_BYTES + 40_000)
        source = dirty_tar([
            ("site-packages/tabulate-0.9.0.dist-info/METADATA", medium, None, tarfile.REGTYPE),
            ("site-packages/numpy-1.26.4.dist-info/METADATA", large, None, tarfile.REGTYPE),
            ("site-packages/tabulate/__init__.py", b"x = 1\n", None, tarfile.REGTYPE),
        ])
        out = io.BytesIO()
        info = clean_overlay_tar(source, out, dockerfile=DOCKERFILE, max_bytes=4 * 1024 * 1024, max_files=10,
                                 base_packages={"numpy": "2.5.3"})
        self.assertEqual(info.packages, [{"name": "numpy", "version": "1.26.4"}, {"name": "tabulate", "version": "0.9.0"}])
        self.assertEqual(info.base_conflicts, [{"name": "numpy", "version": "1.26.4", "baseVersion": "2.5.3"}])
        self.assertEqual(info.bytes, len(medium) + len(large) + 6)
        out.seek(0)
        with tarfile.open(fileobj=out, mode="r:") as archive:
            self.assertEqual(archive.extractfile("site-packages/tabulate-0.9.0.dist-info/METADATA").read(), medium)
            self.assertEqual(archive.extractfile("site-packages/numpy-1.26.4.dist-info/METADATA").read(), large)
            self.assertEqual(archive.extractfile("site-packages/tabulate/__init__.py").read(), b"x = 1\n")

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

    def test_a_stream_cut_short_at_or_inside_a_header_is_truncated(self) -> None:
        """tarfile itself ends a stream silently when it stops at a member
        boundary or inside a header: CI under gVisor received the overlay
        without its last 275-byte .pyc and *.dist-info and built it."""
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode="w|", format=tarfile.PAX_FORMAT) as archive:  # as build.py writes it
            for name, data in [("site-packages/pkg/__init__.py", b"x" * 95290),
                               ("site-packages/pkg/__pycache__/__init__.cpython-312.pyc", b"y" * 91773),
                               ("site-packages/pkg/__pycache__/version.cpython-312.pyc", b"z" * 275),
                               ("site-packages/pkg-1.0.dist-info/METADATA", b"Name: pkg\nVersion: 1.0\n")]:
                entry = tarfile.TarInfo(name)
                entry.size = len(data)
                archive.addfile(entry, io.BytesIO(data))
        whole = buffer.getvalue()
        with tarfile.open(fileobj=io.BytesIO(whole), mode="r:") as archive:
            members = archive.getmembers()
        third = members[2].offset  # header of version.cpython-312.pyc
        after_last = members[3].offset_data + (members[3].size + 511) // 512 * 512
        info = clean_overlay_tar(io.BytesIO(whole), io.BytesIO(), dockerfile=DOCKERFILE, max_bytes=10**6, max_files=10)
        self.assertEqual((info.files, info.packages), (4, [{"name": "pkg", "version": "1.0"}]))
        # At the third member's header, inside it, and after the last member
        # (every member there, the end-of-archive marker missing).
        for cut, received in ((third, "2 files, 187063 bytes"), (third + 100, "2 files, 187063 bytes"),
                              (after_last, "4 files")):
            with self.subTest(cut=cut), self.assertRaises(TarCleanError) as caught:
                clean_overlay_tar(io.BytesIO(whole[:cut]), io.BytesIO(), dockerfile=DOCKERFILE, max_bytes=10**6, max_files=10)
            self.assertIn("truncated stream", str(caught.exception))
            self.assertIn(received, str(caught.exception))

    def test_an_empty_archive_is_complete(self) -> None:
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode="w|", format=tarfile.PAX_FORMAT):
            pass
        info = clean_overlay_tar(io.BytesIO(buffer.getvalue()), io.BytesIO(), dockerfile=DOCKERFILE, max_bytes=10, max_files=1)
        self.assertEqual((info.files, info.bytes), (0, 0))
        with self.assertRaises(TarCleanError):
            clean_overlay_tar(io.BytesIO(buffer.getvalue()[:512]), io.BytesIO(), dockerfile=DOCKERFILE, max_bytes=10, max_files=1)

    def test_garbage_is_an_error(self) -> None:
        with self.assertRaises(TarCleanError):
            clean_overlay_tar(io.BytesIO(b"not a tar at all" * 100), io.BytesIO(), dockerfile=DOCKERFILE,
                              max_bytes=10_000, max_files=10)


if __name__ == "__main__":
    unittest.main()
