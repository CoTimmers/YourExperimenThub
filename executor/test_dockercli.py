"""The docker CLI driver: fixed container options (P2/P3) and argument-list
execution against a fake `docker` binary (a Python script on PATH)."""

from __future__ import annotations

import os
import stat
import tempfile
import textwrap
import unittest

from testing_support import test_config
from yeh_executor.dockercli import DockerCli, DockerError, SandboxSpec, build_run_args, proxy_hostname, sandbox_run_args

FAKE_DOCKER = textwrap.dedent(
    """\
    #!/usr/bin/env python3
    import json, sys
    args = sys.argv[1:]
    with open(sys.argv[0] + ".calls", "a") as handle:
        handle.write(json.dumps(args) + "\\n")
    if args[:2] == ["version", "--format"]:
        print("29.7.2"); sys.exit(0)
    if args[:2] == ["info", "--format"]:
        print(json.dumps({"runc": {"path": "runc"}, "runsc": {"path": "runsc"}})); sys.exit(0)
    if args[:2] == ["ps", "-aq"]:
        print("abc123\\n"); sys.exit(0)
    if args[:2] == ["ps", "-q"]:
        network = next(a.split("=", 1)[1] for a in args if a.startswith("network="))
        print({"net-one": "proxy1", "net-two": "p1\\np2", "net-none": ""}.get(network, "")); sys.exit(0)
    if args[:2] == ["inspect", "--format"]:
        print(json.dumps({"net-one": {"IPAddress": "172.20.0.5"}, "bridge": {"IPAddress": "172.17.0.9"}})); sys.exit(0)
    if args[:2] == ["image", "inspect"]:
        if args[-1] == "missing:tag":
            sys.stderr.write("Error: No such image: missing:tag\\n"); sys.exit(1)
        if args[-1] == "daemon:down":
            sys.stderr.write("Cannot connect to the Docker daemon at unix:///var/run/docker.sock\\n"); sys.exit(1)
        print(json.dumps({"yeh.env": "1"}) if "Labels" in args[3] else "123456"); sys.exit(0)
    if args[0] == "images":
        print("yeh-env:" + "a" * 32 + "\\n<none>:<none>\\n"); sys.exit(0)
    if args[0] == "rmi":
        if args[1] == "missing:tag":
            sys.stderr.write("Error response from daemon: No such image: missing:tag\\n"); sys.exit(1)
        print("Untagged"); sys.exit(0)
    if args[0] == "build":
        data = sys.stdin.buffer.read() if args[-1] == "-" else b""
        print("built", len(data)); sys.exit(0)
    if args[0] in ("kill", "rm"):
        sys.exit(0)
    sys.stderr.write("unexpected: " + " ".join(args) + "\\n"); sys.exit(3)
    """
)


class ArgumentBuilderTests(unittest.TestCase):
    def setUp(self) -> None:
        self.config = test_config(sandbox_runtime="runsc")

    def test_sandbox_run_args_are_fixed(self) -> None:
        args = sandbox_run_args(self.config, SandboxSpec(name="yeh-sandbox-x", image="yeh-sandbox-base:scientific-cpu-1",
                                                         experiment_label="exp-1", kind="rank"))
        joined = " ".join(args)
        for expected in ["run -i --rm --init", "--runtime runsc", "--network none", "--read-only",
                         "--tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777",
                         "--tmpfs /work:rw,noexec,nosuid,nodev,size=256m,uid=10001,gid=10001,mode=0700",
                         "--memory 1024m --memory-swap 1024m", "--cpus 1", "--pids-limit 64", "--cap-drop ALL",
                         "--security-opt no-new-privileges", "--user 10001:10001", "--label yeh.sandbox=1",
                         "--label yeh.experiment=exp-1", "--env OPENBLAS_NUM_THREADS=1", "--env OMP_NUM_THREADS=1",
                         "--env PYTHONDONTWRITEBYTECODE=1", "--log-driver none",
                         "yeh-sandbox-base:scientific-cpu-1 python -I /opt/yeh/agent.py --work /work/project"]:
            self.assertIn(expected, joined)
        self.assertNotIn("-v", args)
        self.assertNotIn("--volume", args)
        self.assertNotIn("--mount", args)
        self.assertNotIn("--privileged", args)
        self.assertEqual(args[-5:], ["python", "-I", "/opt/yeh/agent.py", "--work", "/work/project"])

    def test_build_run_args(self) -> None:
        config = test_config(env_max_mb=500, build_network="yeh_build", build_proxy_url="http://egress-proxy:3128")
        args = build_run_args(config, "yeh-build-x", "yeh-sandbox-base:scientific-cpu-1")
        joined = " ".join(args)
        for expected in ["--network yeh_build", "--tmpfs /work:rw,noexec,nosuid,nodev,size=500m,uid=10001,gid=10001,mode=0700",
                         "--tmpfs /tmp:rw,noexec,nosuid,nodev,size=500m,mode=1777", "--memory 2048m --memory-swap 2048m",
                         "--env HTTPS_PROXY=http://egress-proxy:3128", "--env PIP_NO_INPUT=1", "--read-only",
                         "--cap-drop ALL", "--label yeh.sandbox=1", "--label yeh.kind=build",
                         "python -I /opt/yeh/build.py"]:
            self.assertIn(expected, joined)
        self.assertNotIn("--volume", args)

    def test_build_run_args_pin_the_proxy_host(self) -> None:
        # gVisor sandboxes cannot use Docker's embedded DNS: the proxy name is
        # pinned in /etc/hosts when its address is known.
        config = test_config(build_network="yeh_build", build_proxy_url="http://egress-proxy:3128")
        joined = " ".join(build_run_args(config, "yeh-build-x", "img", "172.20.0.5"))
        self.assertIn("--network yeh_build --add-host egress-proxy:172.20.0.5", joined)
        self.assertNotIn("--add-host", build_run_args(config, "yeh-build-x", "img"))
        literal = test_config(build_proxy_url="http://10.1.2.3:3128")
        self.assertIsNone(proxy_hostname(literal.build_proxy_url))
        self.assertNotIn("--add-host", build_run_args(literal, "yeh-build-x", "img", "172.20.0.5"))
        self.assertEqual(proxy_hostname("http://egress-proxy:3128"), "egress-proxy")
        self.assertIsNone(proxy_hostname("not a url"))

    def test_env_configurable_limits(self) -> None:
        config = test_config(sandbox_memory_mb=2048, sandbox_cpus=2.0, sandbox_pids_limit=128, sandbox_runtime="kata")
        joined = " ".join(sandbox_run_args(config, SandboxSpec("n", "img", "e", "rank")))
        self.assertIn("--memory 2048m --memory-swap 2048m --cpus 2 --pids-limit 128", joined)
        self.assertIn("--runtime kata", joined)


class FakeBinaryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.binary = os.path.join(self.tmp.name, "docker")
        with open(self.binary, "w", encoding="utf-8") as handle:
            handle.write(FAKE_DOCKER)
        os.chmod(self.binary, os.stat(self.binary).st_mode | stat.S_IXUSR)
        self.cli = DockerCli(test_config(docker_binary=self.binary))

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def calls(self) -> list[str]:
        with open(self.binary + ".calls", encoding="utf-8") as handle:
            return handle.read().splitlines()

    def test_queries(self) -> None:
        self.assertEqual(self.cli.server_version(), "29.7.2")
        self.assertEqual(set(self.cli.runtimes()), {"runc", "runsc"})
        self.assertEqual(self.cli.list_containers("yeh.sandbox=1"), ["abc123"])
        self.assertEqual(self.cli.image_labels("yeh-env:" + "a" * 32), {"yeh.env": "1"})
        self.assertIsNone(self.cli.image_labels("missing:tag"))
        # A daemon error is not "image not found" (the API would mark the
        # researcher's environment failed on IMAGE_NOT_FOUND).
        with self.assertRaises(DockerError):
            self.cli.image_labels("daemon:down")
        with self.assertRaises(DockerError):
            self.cli.image_size("daemon:down")
        self.assertTrue(self.cli.image_exists("x:y"))
        self.assertEqual(self.cli.image_size("x:y"), 123456)
        self.assertEqual(self.cli.list_image_tags("yeh.env=1"), ["yeh-env:" + "a" * 32])
        self.assertTrue(self.cli.remove_image("x:y"))
        self.assertFalse(self.cli.remove_image("missing:tag"))
        self.cli.remove_containers(["abc123"])
        self.assertIn('["rm", "-f", "abc123"]', self.calls())

    def test_labeled_container_ip(self) -> None:
        self.assertEqual(self.cli.labeled_container_ip("net-one", "yeh.role=egress-proxy"), "172.20.0.5")
        self.assertIsNone(self.cli.labeled_container_ip("net-none", "yeh.role=egress-proxy"))
        with self.assertRaises(DockerError):
            self.cli.labeled_container_ip("net-two", "yeh.role=egress-proxy")
        self.assertIn('["ps", "-q", "--no-trunc", "--filter", "network=net-one", "--filter", "label=yeh.role=egress-proxy"]',
                      self.calls())

    def test_build_from_stdin_tar(self) -> None:
        import io

        output = self.cli.build_image("yeh-env:" + "b" * 32, context_tar=io.BytesIO(b"tar-bytes"),
                                      labels={"yeh.env": "1"}, network="none", timeout=10)
        self.assertIn("built 9", output)
        self.assertIn('["build", "--pull=false", "-t", "yeh-env:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "--network", "none", "--label", "yeh.env=1", "-"]', self.calls())

    def test_missing_binary_and_failures(self) -> None:
        with self.assertRaises(DockerError):
            DockerCli(test_config(docker_binary="/nonexistent/docker")).server_version()
        with self.assertRaises(DockerError):
            self.cli.run(["frobnicate"])


class DockerCliEnvironmentTests(unittest.TestCase):
    def test_every_docker_client_runs_with_a_pinned_gomaxprocs(self) -> None:
        """Attached `docker run -i` clients live in the executor's cgroup for
        a sandbox's whole life; their thread count must not follow the host's
        CPU count (the executor's pids budget)."""
        from unittest import mock

        cli = DockerCli(test_config())
        with mock.patch("subprocess.run") as run:
            run.return_value = mock.Mock(returncode=0, stdout=b"29.7.2", stderr=b"")
            cli.server_version()
        self.assertEqual(run.call_args.kwargs["env"]["GOMAXPROCS"], "2")
        with mock.patch("subprocess.Popen") as popen:
            cli.popen(["run", "-i", "x"])
        self.assertEqual(popen.call_args.kwargs["env"]["GOMAXPROCS"], "2")
        self.assertIn("PATH", popen.call_args.kwargs["env"])


if __name__ == "__main__":
    unittest.main()
