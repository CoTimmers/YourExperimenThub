"""Tests for agent/build.py: requirement re-validation, tar sanitizing, and an
end-to-end run against a handmade wheel served from a local directory
(PIP_NO_INDEX / PIP_FIND_LINKS), so no network or Docker is needed."""

from __future__ import annotations

import importlib.util
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
import zipfile

SANDBOX_DIR = os.path.dirname(os.path.abspath(__file__))
BUILD_PATH = os.path.join(SANDBOX_DIR, "agent", "build.py")
sys.path.insert(0, SANDBOX_DIR)

from agent import build  # noqa: E402


def make_wheel(directory: str, name: str = "tinypkg", version: str = "0.1.0") -> str:
    """A minimal but valid pure-Python wheel."""
    dist_info = f"{name}-{version}.dist-info"
    files = {
        f"{name}/__init__.py": f"VERSION = {version!r}\n",
        f"{dist_info}/METADATA": f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n",
        f"{dist_info}/WHEEL": "Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
        f"{dist_info}/top_level.txt": f"{name}\n",
    }
    record = "".join(f"{path},,\n" for path in files) + f"{dist_info}/RECORD,,\n"
    files[f"{dist_info}/RECORD"] = record
    path = os.path.join(directory, f"{name}-{version}-py3-none-any.whl")
    with zipfile.ZipFile(path, "w") as archive:
        for member, content in files.items():
            archive.writestr(member, content)
    return path


class ValidationTests(unittest.TestCase):
    def test_accepts_pins_and_extras(self) -> None:
        self.assertEqual(build.validated_lines("a==1\n# c\n\nb[extra,two]==2.0.post1\n"), ["a==1", "b[extra,two]==2.0.post1"])

    def test_rejects_options_urls_and_ranges(self) -> None:
        for bad in ["a>=1", "--index-url x", "-e .", "a==1; python_version>'3'", "http://x/y.whl", "a==1 --hash=sha256:0"]:
            with self.assertRaises(SystemExit, msg=bad):
                build.validated_lines(bad)

    def test_rejects_too_many_lines(self) -> None:
        with self.assertRaises(SystemExit):
            build.validated_lines("\n".join(f"p{i}==1" for i in range(41)))


class RequestTests(unittest.TestCase):
    def read(self, data: bytes) -> str:
        with tempfile.TemporaryFile() as handle:
            handle.write(data)
            handle.flush()
            handle.seek(0)
            return build.read_request(handle.fileno())

    def test_one_line_or_up_to_eof(self) -> None:
        self.assertEqual(self.read(b'{"requirements": "a==1\\n"}\nignored after the line'), "a==1\n")
        self.assertEqual(self.read(b'{"requirements": "a==1\\n"}'), "a==1\n")

    def test_refuses_oversized_and_invalid_requests(self) -> None:
        with self.assertRaises(SystemExit):
            self.read(b"x" * (build.MAX_STDIN_BYTES + 1))
        with self.assertRaises(SystemExit):
            self.read(b'["not", "an", "object"]\n')


class TarFilterTests(unittest.TestCase):
    def test_normalizes_ownership_and_modes(self) -> None:
        info = tarfile.TarInfo("site-packages/x.py")
        info.type = tarfile.REGTYPE
        info.mode = 0o777
        info.uid = info.gid = 1000
        info.mtime = 123
        filtered = build.tar_filter(info)
        assert filtered is not None
        self.assertEqual((filtered.uid, filtered.gid, filtered.mtime, filtered.mode), (0, 0, 0, 0o755))
        plain = tarfile.TarInfo("site-packages/y.py")
        plain.type = tarfile.REGTYPE
        plain.mode = 0o600
        self.assertEqual(build.tar_filter(plain).mode, 0o644)

    def test_drops_links_and_devices(self) -> None:
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.CHRTYPE, tarfile.FIFOTYPE):
            info = tarfile.TarInfo("x")
            info.type = kind
            self.assertIsNone(build.tar_filter(info))


class ListOverlayTests(unittest.TestCase):
    def test_lists_every_directory_and_regular_file_parents_first(self) -> None:
        with tempfile.TemporaryDirectory() as site:
            os.makedirs(os.path.join(site, "pkg", "sub"))
            os.makedirs(os.path.join(site, "pkg-1.0.dist-info"))
            for relative, data in {"pkg/__init__.py": b"x = 1\n", "pkg/sub/m.py": b"", "pkg-1.0.dist-info/METADATA": b"Name: pkg\n"}.items():
                with open(os.path.join(site, relative), "wb") as handle:
                    handle.write(data)
            os.symlink("/etc/passwd", os.path.join(site, "pkg", "evil"))
            entries, skipped = build.list_overlay(site)
        names = [arcname for _, arcname, _, _ in entries]
        self.assertEqual(skipped, 1)
        self.assertEqual(set(names), {
            "site-packages/pkg", "site-packages/pkg/__init__.py", "site-packages/pkg/sub", "site-packages/pkg/sub/m.py",
            "site-packages/pkg-1.0.dist-info", "site-packages/pkg-1.0.dist-info/METADATA",
        })
        for _, arcname, is_dir, size in entries:
            parent = arcname.rsplit("/", 1)[0]
            if parent != "site-packages":
                self.assertLess(names.index(parent), names.index(arcname), arcname)
            self.assertEqual(is_dir, arcname in {"site-packages/pkg", "site-packages/pkg/sub", "site-packages/pkg-1.0.dist-info"})
        self.assertEqual({arcname: size for _, arcname, is_dir, size in entries if not is_dir}, {
            "site-packages/pkg/__init__.py": 6, "site-packages/pkg/sub/m.py": 0, "site-packages/pkg-1.0.dist-info/METADATA": 10,
        })

    @unittest.skipIf(hasattr(os, "geteuid") and os.geteuid() == 0, "root reads any directory")
    def test_an_unreadable_directory_is_an_error_not_a_silent_gap(self) -> None:
        with tempfile.TemporaryDirectory() as site:
            locked = os.path.join(site, "pkg-1.0.dist-info")
            os.makedirs(locked)
            os.chmod(locked, 0)
            try:
                with self.assertRaises(OSError):
                    build.list_overlay(site)
            finally:
                os.chmod(locked, 0o755)

    def test_the_log_names_dist_info_directories_and_missing_metadata(self) -> None:
        entries = [
            ("/x/pkg", "site-packages/pkg", True, 0),
            ("/x/pkg/__init__.py", "site-packages/pkg/__init__.py", False, 6),
            ("/x/pkg-1.0.dist-info", "site-packages/pkg-1.0.dist-info", True, 0),
            ("/x/pkg-1.0.dist-info/RECORD", "site-packages/pkg-1.0.dist-info/RECORD", False, 40),
        ]
        lines = build.describe_overlay(entries, 0)
        self.assertIn("[yeh-build]   pkg: 1 files, 6 bytes", lines)
        self.assertIn("[yeh-build] dist-info directories: pkg-1.0.dist-info (NO METADATA)", lines)
        self.assertTrue(any("WARNING" in line for line in lines), lines)
        entries.append(("/x/pkg-1.0.dist-info/METADATA", "site-packages/pkg-1.0.dist-info/METADATA", False, 30))
        lines = build.describe_overlay(entries, 0)
        self.assertIn("[yeh-build] dist-info directories: pkg-1.0.dist-info", lines)
        self.assertFalse(any("WARNING" in line for line in lines), lines)


def _isolated_pip_available() -> bool:
    """build.py runs `python -I -m pip`; -I hides a user-site pip, so probe
    exactly that (a plain find_spec("pip") would be misleading)."""
    if importlib.util.find_spec("pip") is None:
        return False
    probe = subprocess.run([sys.executable, "-I", "-m", "pip", "--version"], capture_output=True, timeout=60)
    return probe.returncode == 0


@unittest.skipUnless(_isolated_pip_available(), "pip is not available to `python -I` in this interpreter")
class EndToEndTests(unittest.TestCase):
    def run_build(self, requirements: str, env_extra: dict[str, str]) -> tuple[int, bytes, str]:
        with tempfile.TemporaryDirectory() as tmp:
            overlay = os.path.join(tmp, "overlay")
            env = {k: v for k, v in os.environ.items() if k in {"PATH", "HOME", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR"}}
            env.update({"PIP_NO_INDEX": "1", "PIP_DISABLE_PIP_VERSION_CHECK": "1", **env_extra})
            completed = subprocess.run(
                [sys.executable, "-I", BUILD_PATH, "--overlay", overlay, "--requirements", os.path.join(tmp, "req.txt")],
                input=json.dumps({"requirements": requirements}).encode("utf-8"),
                capture_output=True, env=env, timeout=180,
            )
            return completed.returncode, completed.stdout, completed.stderr.decode("utf-8", "replace")

    def test_installs_wheel_and_streams_site_packages(self) -> None:
        with tempfile.TemporaryDirectory() as wheels:
            make_wheel(wheels)
            code, stdout, stderr = self.run_build("tinypkg==0.1.0\n", {"PIP_FIND_LINKS": wheels})
        self.assertEqual(code, 0, stderr)
        self.assertNotIn(b"Successfully installed", stdout, "pip output must go to stderr, not the tar stream")
        self.assertIn("streamed", stderr)
        self.assertIn("[yeh-build] dist-info directories: tinypkg-0.1.0.dist-info\n", stderr)
        with tarfile.open(fileobj=io.BytesIO(stdout), mode="r:") as archive:
            members = {member.name: member for member in archive.getmembers()}
        self.assertIn("site-packages/tinypkg/__init__.py", members)
        self.assertIn("site-packages/tinypkg-0.1.0.dist-info/METADATA", members)
        for member in members.values():
            self.assertTrue(member.isfile() or member.isdir(), member.name)
            self.assertEqual((member.uid, member.gid, member.mtime), (0, 0, 0), member.name)
            self.assertTrue(member.name.startswith("site-packages"), member.name)

    def test_waits_for_the_executor_to_close_stdin_after_the_archive(self) -> None:
        """The executor sends one request line, reads the archive, then
        closes stdin; build.py must not exit before that (under gVisor the
        end of a container's output was lost at exit)."""
        with tempfile.TemporaryDirectory() as tmp:
            env = {k: v for k, v in os.environ.items() if k in {"PATH", "HOME", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR"}}
            process = subprocess.Popen(
                [sys.executable, "-I", BUILD_PATH, "--overlay", os.path.join(tmp, "overlay"),
                 "--requirements", os.path.join(tmp, "req.txt")],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
            )
            try:
                assert process.stdin is not None and process.stdout is not None
                process.stdin.write(json.dumps({"requirements": "# nothing\n"}).encode("utf-8") + b"\n")
                process.stdin.flush()
                with tarfile.open(fileobj=process.stdout, mode="r|") as archive:
                    self.assertEqual([member.name for member in archive], [])
                time.sleep(1.0)
                self.assertIsNone(process.poll(), "build.py exited before the executor confirmed the archive")
                process.stdin.close()
                self.assertEqual(process.wait(timeout=30), 0)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
                for stream in (process.stdout, process.stderr):
                    if stream is not None:
                        stream.close()

    def test_empty_requirements_produce_an_empty_layer(self) -> None:
        code, stdout, stderr = self.run_build("# nothing\n", {})
        self.assertEqual(code, 0, stderr)
        with tarfile.open(fileobj=io.BytesIO(stdout), mode="r:") as archive:
            self.assertEqual([m.name for m in archive.getmembers() if m.isfile()], [])

    def test_pip_failure_is_reported(self) -> None:
        code, stdout, stderr = self.run_build("definitely-not-a-package-xyz==1.0\n", {})
        self.assertEqual(code, 2)
        self.assertEqual(stdout, b"")
        self.assertIn("pip failed", stderr)

    def test_invalid_line_is_refused_before_pip(self) -> None:
        code, stdout, stderr = self.run_build("--index-url http://evil\n", {})
        self.assertNotEqual(code, 0)
        self.assertIn("refusing requirement line", stderr)


if __name__ == "__main__":
    unittest.main()
