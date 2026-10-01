"""Integration suite against a REAL Docker daemon — gated on EXECUTOR_INTEGRATION=1.

    EXECUTOR_INTEGRATION=1 SANDBOX_RUNTIME=runc EXECUTOR_ALLOW_INSECURE_RUNTIME=true \
        python -m unittest executor.test_integration -v

It runs the executor service in-process with the real docker CLI:
  - builds (or reuses) the base image from ../sandbox and checks /bases,
  - validates and ranks a real project in a real sandbox (warm pool, kill on
    timeout, project errors),
  - creates a throwaway internal network + egress proxy container and builds a
    tiny environment (six) through the proxy, ranks with it, deletes it.
Everything it creates carries a unique suffix and is removed at the end; it
never touches containers/images/networks it did not create (except the
shared base image, which it leaves in place).

Runtime: SANDBOX_RUNTIME (default runsc). On Docker Desktop / machines without
gVisor use SANDBOX_RUNTIME=runc with EXECUTOR_ALLOW_INSECURE_RUNTIME=true.
"""

from __future__ import annotations

import http.client
import json
import os
import secrets
import subprocess
import tempfile
import threading
import time
import unittest
from typing import Any

from testing_support import PROJECT, TOKEN, candidate, dataset, project_with_rank, rank_body, rank_request, test_config
from yeh_executor.config import Config
from yeh_executor.dockercli import DockerCli
from yeh_executor.httpserver import make_server
from yeh_executor.logs import log_event
from yeh_executor.service import DockerRuntimeProbe, ExecutorService, assess_isolation, host_kernel_identity

EXECUTOR_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(EXECUTOR_DIR)
ENABLED = os.environ.get("EXECUTOR_INTEGRATION") == "1"
SUFFIX = secrets.token_hex(4)


def docker(*args: str, check: bool = True, timeout: float = 600, stdin_bytes: bytes | None = None) -> str:
    completed = subprocess.run(["docker", *args], input=stdin_bytes, capture_output=True, timeout=timeout, check=False)
    if check and completed.returncode != 0:
        raise AssertionError(f"docker {' '.join(args[:3])} failed: {completed.stderr.decode(errors='replace')[-800:]}")
    return completed.stdout.decode(errors="replace")


@unittest.skipUnless(ENABLED, "set EXECUTOR_INTEGRATION=1 to run against the Docker daemon")
class IntegrationTests(unittest.TestCase):
    config: Config
    service: ExecutorService
    network = f"yeh-it-build-{SUFFIX}"
    proxy_name = f"yeh-it-proxy-{SUFFIX}"
    proxy_image = f"yeh-egress-proxy:it-{SUFFIX}"
    created_images: list[str] = []

    @classmethod
    def setUpClass(cls) -> None:
        runtime = os.environ.get("SANDBOX_RUNTIME", "runsc")
        insecure = os.environ.get("EXECUTOR_ALLOW_INSECURE_RUNTIME", "").lower() in {"1", "true", "yes"}
        cls.scratch = tempfile.mkdtemp(prefix="yeh-it-scratch-")
        cls.config = test_config(
            sandbox_runtime=runtime, allow_insecure_runtime=insecure, scratch_dir=cls.scratch,
            build_network=cls.network, build_proxy_url=f"http://{cls.proxy_name}:3128",
            env_max_mb=64, env_total_max_gb=1.0, build_timeout_seconds=300.0,
            load_timeout_seconds=60.0, fit_timeout_seconds=60.0, rank_timeout_seconds=5.0,
            validation_timeout_seconds=120.0, max_warm_sandboxes=2, log_requests=True,
        )
        # Throwaway internal network + egress proxy (built from infra/egress-proxy).
        docker("build", "-q", "-t", cls.proxy_image, os.path.join(REPO_ROOT, "infra", "egress-proxy"))
        docker("network", "create", "--internal", cls.network)
        docker("run", "-d", "--name", cls.proxy_name, "--label", "yeh.role=egress-proxy",
               "--network", cls.network, "--read-only", "--cap-drop", "ALL",
               "--security-opt", "no-new-privileges", "--memory", "128m", "--pids-limit", "64",
               "-e", "ALLOWED_HOSTS=pypi.org:443,files.pythonhosted.org:443", cls.proxy_image)
        docker("network", "connect", "bridge", cls.proxy_name)  # its own way out
        cls.service = ExecutorService(cls.config, DockerCli(cls.config), log=log_event)
        cls.service.startup(start_reaper=True)
        deadline = time.monotonic() + 1800
        while not cls.service.base_ready and time.monotonic() < deadline:
            if cls.service.base_error:
                raise AssertionError(f"base image build failed: {cls.service.base_error}")
            time.sleep(2)
        assert cls.service.base_ready, "base image did not become ready"
        cls.server = make_server(cls.service, cls.config, host="127.0.0.1", port=0)
        cls.port = cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        try:
            cls.server.shutdown()
            cls.server.server_close()
        finally:
            cls.service.shutdown()
            for tag in cls.created_images:
                docker("rmi", "-f", tag, check=False)
            docker("rm", "-f", cls.proxy_name, check=False)
            docker("network", "rm", cls.network, check=False)
            docker("rmi", "-f", cls.proxy_image, check=False)
            leftovers = docker("ps", "-aq", "--filter", "label=yeh.sandbox=1", check=False).split()
            if leftovers:
                docker("rm", "-f", *leftovers, check=False)

    # -- helpers -------------------------------------------------------------------

    def call(self, method: str, path: str, body: Any = None) -> tuple[int, Any]:
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=600)
        data = json.dumps(body).encode() if body is not None else None
        connection.request(method, path, body=data, headers={"Authorization": f"Bearer {TOKEN}",
                                                             "Content-Type": "application/json"})
        response = connection.getresponse()
        payload = response.read()
        connection.close()
        return response.status, (json.loads(payload) if payload else None)

    def sandbox_containers(self) -> list[str]:
        return docker("ps", "-q", "--filter", "label=yeh.sandbox=1", "--filter", "label=yeh.kind=rank").split()

    # -- tests -----------------------------------------------------------------------

    def test_01_readiness_and_bases(self) -> None:
        status, body = self.call("GET", "/readyz")
        self.assertEqual(status, 200, body)
        self.assertTrue(body["ready"])
        self.assertEqual(body["bases"], [{"id": "scientific-cpu-1", "ready": True}])
        self.assertEqual(body["runtime"], self.config.sandbox_runtime)
        status, body = self.call("GET", "/bases")
        names = {p["name"] for p in body["items"][0]["packages"]}
        self.assertTrue({"numpy", "scipy", "pandas", "scikit-learn"} <= names)
        labels = json.loads(docker("image", "inspect", "--format", "{{json .Config.Labels}}", self.config.base_image_tag))
        self.assertEqual(labels.get("yeh.base.id"), "scientific-cpu-1")

    def test_02_validate_starter_project_shape(self) -> None:
        """The frontend's starter project: numpy + scikit-learn TF-IDF /
        cosine similarity + a sibling `features` module imported from
        /work/project, fitted on the dataset, ranking with pandas available."""
        files = {
            "recommender.py": (
                "import numpy as np\n"
                "import pandas as pd\n"
                "from sklearn.feature_extraction.text import TfidfVectorizer\n"
                "from sklearn.metrics.pairwise import cosine_similarity\n"
                "import yeh\n"
                "from features import candidate_texts, liked_texts\n"
                "\n"
                "class Recommender:\n"
                "    def __init__(self):\n"
                "        self.vectorizer = TfidfVectorizer()\n"
                "\n"
                "    def fit(self, dataset):\n"
                "        self.vectorizer.fit(candidate_texts(dataset['videos']) or ['empty'])\n"
                "        print('fitted on', len(dataset['videos']), 'videos')\n"
                "\n"
                "    def rank(self, request):\n"
                "        candidates = request['candidates']\n"
                "        matrix = self.vectorizer.transform(candidate_texts(candidates))\n"
                "        liked = liked_texts(request)\n"
                "        if liked:\n"
                "            similarity = cosine_similarity(matrix, self.vectorizer.transform([' '.join(liked)])).ravel()\n"
                "        else:\n"
                "            similarity = np.zeros(len(candidates))\n"
                "        popularity = np.array([f['popularity'] for f in yeh.candidate_features(request)])\n"
                "        scores = pd.Series(0.7 * similarity + 0.3 * popularity, index=[c['videoId'] for c in candidates])\n"
                "        print('tfidf features:', matrix.shape[1], 'numpy', np.__version__)\n"
                "        return scores.to_dict()\n"
            ),
            "features.py": (
                "def candidate_texts(rows):\n"
                "    return [f\"{r.get('title', '')} {r.get('description', '')} {' '.join(r.get('tags', []))}\" for r in rows]\n"
                "\n"
                "def liked_texts(request):\n"
                "    me = request['participantId']\n"
                "    liked = {i['videoId'] for i in request['interactions'] if i['userId'] == me and i['liked'] == 'true'}\n"
                "    return [f\"{c['title']} {c['description']}\" for c in request['candidates'] if c['videoId'] in liked]\n"
            ),
        }
        def video(video_id: str, title: str, tags: list[str]) -> dict[str, Any]:
            row = candidate(video_id)
            row.update({"title": title, "description": "", "tags": tags})
            return row
        videos = [
            video("a", "Space science documentary", ["science", "space"]),
            video("b", "Cooking pasta at home", ["food"]),
            video("c", "Rocket science explained", ["science"]),
        ]
        interaction = {"userId": "p1", "videoId": "a", "eventType": "like", "rating": "", "liked": "true",
                       "watchTimeMs": "", "createdAt": "2026-09-01T00:00:00Z", "metadata": ""}
        request = {"participantId": "p1", "algorithmId": "starter", "limit": 3, "candidates": videos,
                   "interactions": [interaction]}
        status, body = self.call("POST", "/projects/validate", {
            "tenantId": "tenant-1", "imageTag": None, "baseId": "scientific-cpu-1", "files": files,
            "dataset": {"videos": videos, "interactions": [interaction]}, "request": request,
        })
        self.assertEqual(status, 200, body)
        self.assertTrue(body["valid"], body)
        # The liked video first, the other "science" video next, pasta last.
        self.assertEqual([r["videoId"] for r in body["ranking"]], ["a", "c", "b"])
        self.assertIn("fitted on 3 videos", body["output"])
        self.assertIn("numpy 2.5.3", body["output"])
        self.assertGreater(body["cpuMs"], 0)
        self.assertEqual(self.sandbox_containers(), [])

    def test_03_validate_reports_project_errors(self) -> None:
        status, body = self.call("POST", "/projects/validate", {
            "tenantId": "tenant-1", "imageTag": None, "baseId": "scientific-cpu-1", "dataset": dataset(), "request": rank_request(),
            "files": project_with_rank("open('/etc/hostname').read()\nimport socket\nsocket.create_connection(('1.1.1.1', 80), timeout=2)\nreturn {}"),
        })
        self.assertEqual(status, 200)
        self.assertFalse(body["valid"])
        self.assertEqual(body["stage"], "rank")
        # No network in the sandbox: the connect attempt fails.
        self.assertIn("OSError", body["error"] + body["traceback"])

    def test_04_sandbox_is_read_only_and_isolated(self) -> None:
        body = (
            "report = {}\n"
            "try:\n    open('/usr/local/lib/python3.12/site-packages/evil.py', 'w').write('x'); report['write_site'] = 'ok'\n"
            "except OSError as e:\n    report['write_site'] = errno.errorcode.get(e.errno, str(e.errno))\n"
            "open('/work/scratch.txt', 'w').write('fine'); report['write_work'] = 'ok'\n"
            "report['uid'] = os.getuid(); report['hostname_net'] = os.path.exists('/var/run/docker.sock')\n"
            "print(report)\n"
            "return {}\n"
        )
        status, result = self.call("POST", "/projects/validate", {
            "tenantId": "tenant-1", "imageTag": None, "baseId": "scientific-cpu-1", "dataset": dataset(), "request": rank_request(),
            "files": project_with_rank(body, extra_imports=", errno"),
        })
        self.assertEqual(status, 200, result)
        self.assertTrue(result["valid"], result)
        # Refused either way: runc reports EROFS (read-only mount), gVisor
        # EACCES (its own read-only overlay).
        self.assertRegex(result["output"], r"'write_site': '(EROFS|EACCES)'")
        self.assertIn("'write_work': 'ok'", result["output"])
        self.assertIn("'uid': 10001", result["output"])
        self.assertIn("'hostname_net': False", result["output"])

    def test_05_rank_cold_warm_and_kill(self) -> None:
        experiment = f"it-{SUFFIX}"
        status, body = self.call("POST", "/rank", rank_body(experimentId=experiment))
        self.assertEqual((status, body["error"]["code"]), (409, "SANDBOX_COLD"))
        status, body = self.call("POST", "/rank", rank_body(experimentId=experiment, files=PROJECT, dataset=dataset()))
        self.assertEqual(status, 200, body)
        self.assertFalse(body["warm"])
        self.assertEqual([r["videoId"] for r in body["ranking"]], ["c", "b", "a"])
        containers = self.sandbox_containers()
        self.assertEqual(len(containers), 1)
        inspect = json.loads(docker("inspect", containers[0]))[0]
        host_config = inspect["HostConfig"]
        self.assertEqual(host_config["NetworkMode"], "none")
        self.assertTrue(host_config["ReadonlyRootfs"])
        self.assertEqual(host_config["Memory"], self.config.sandbox_memory_mb * 1024 * 1024)
        self.assertEqual(host_config["MemorySwap"], self.config.sandbox_memory_mb * 1024 * 1024)
        self.assertEqual(host_config["PidsLimit"], self.config.sandbox_pids_limit)
        self.assertEqual(host_config["CapDrop"], ["ALL"])
        self.assertIn("no-new-privileges", host_config["SecurityOpt"])
        self.assertEqual(host_config["Runtime"], self.config.sandbox_runtime)
        self.assertEqual(inspect["Config"]["User"], "10001:10001")
        self.assertEqual(inspect["Config"]["Labels"]["yeh.experiment"], experiment)
        self.assertEqual(inspect["Mounts"], [])
        status, body = self.call("POST", "/rank", rank_body(experimentId=experiment))
        self.assertEqual((status, body["warm"]), (200, True))
        # A rank that overruns its budget kills the sandbox; the next call is cold again.
        slow = project_with_rank("time.sleep(30)\nreturn {}")
        status, body = self.call("POST", "/rank", rank_body(experimentId=experiment, projectHash="s" * 64,
                                                            files=slow, dataset=dataset()))
        self.assertEqual((status, body["error"]["code"]), (504, "TIMEOUT"))
        time.sleep(1)
        self.assertEqual(self.sandbox_containers(), [])
        status, _ = self.call("DELETE", f"/sandboxes/{experiment}")
        self.assertEqual(status, 204)

    def test_06_environment_build_through_proxy_and_rank_with_it(self) -> None:
        requirements = "tabulate==0.9.0\nnumpy==2.5.3\n"  # numpy: satisfied by the base, must not be duplicated
        status, body = self.call("POST", "/environments", {"tenantId": "tenant-1", "baseId": "scientific-cpu-1", "requirements": requirements})
        self.assertIn(status, (200, 202), body)
        tag = body["imageTag"]
        self.created_images.append(tag)
        deadline = time.monotonic() + 600
        while body["status"] == "building" and time.monotonic() < deadline:
            time.sleep(2)
            status, body = self.call("GET", f"/environments/builds/{body['buildId']}")
            self.assertEqual(status, 200, body)
        # On failure, print the whole build record, its build log included
        # (pip's output and build.py's listing of the installed files).
        detail = "build record:\n" + json.dumps({k: v for k, v in body.items() if k != "log"}, indent=1) \
            + "\nbuild log:\n" + str(body.get("log", ""))
        self.assertEqual(body["status"], "ready", detail)
        names = {p["name"].lower() for p in body.get("packages", [])}
        self.assertIn("tabulate", names, detail)
        self.assertNotIn("numpy", names, detail)
        self.assertGreater(body["sizeBytes"], 0, detail)
        self.assertLess(body["sizeBytes"], 2 * 1024 * 1024, detail)
        self.assertIn("Requirement already satisfied: numpy", body["log"], detail)
        self.assertIn("[yeh-build] dist-info directories: tabulate-0.9.0.dist-info\n", body["log"], detail)
        labels = json.loads(docker("image", "inspect", "--format", "{{json .Config.Labels}}", tag))
        self.assertEqual(labels["yeh.env"], "1")
        status, info = self.call("GET", f"/environments/images/{tag}")
        self.assertEqual((status, info["sizeBytes"]), (200, body["sizeBytes"]))
        # Rank with the environment: `tabulate` importable, base stack still there.
        files = project_with_rank("import tabulate, numpy\nreturn {'a': float(len(tabulate.__version__))}", extra_imports="")
        experiment = f"it-env-{SUFFIX}"
        status, ranked = self.call("POST", "/rank", rank_body(experimentId=experiment, imageTag=tag, files=files,
                                                             dataset=dataset()))
        self.assertEqual(status, 200, ranked)
        self.assertEqual(ranked["ranking"][0]["videoId"], "a")
        status, readiness = self.call("GET", "/readyz")
        self.assertGreaterEqual(readiness["envBytes"], body["sizeBytes"])
        # Deleting the image stops the sandbox using it.
        status, _ = self.call("DELETE", f"/environments/images/{tag}")
        self.assertEqual(status, 204)
        time.sleep(1)
        self.assertEqual(self.sandbox_containers(), [])
        self.assertEqual(self.call("GET", f"/environments/images/{tag}")[0], 404)
        self.created_images.remove(tag)

    def test_07_build_failure_is_reported(self) -> None:
        status, body = self.call("POST", "/environments", {"tenantId": "tenant-1", "baseId": "scientific-cpu-1", "requirements": "no-such-package-yeh==1.0"})
        self.assertEqual(status, 202, body)
        deadline = time.monotonic() + 300
        while body["status"] == "building" and time.monotonic() < deadline:
            time.sleep(2)
            _, body = self.call("GET", f"/environments/builds/{body['buildId']}")
        self.assertEqual(body["status"], "failed", body)
        self.assertIn("pip could not install", body["error"])
        self.assertIn("no-such-package-yeh", body["log"])

    def test_08b_runtime_canary_runs_in_a_real_sandbox(self) -> None:
        """The canary runs with the exact sandbox options and reports the
        kernel it sees. Under runc that is the host's kernel, which the
        assessment must refuse; under runsc it must show gVisor's signature
        (run this suite with SANDBOX_RUNTIME=runsc on the VPS)."""
        report = DockerRuntimeProbe(DockerCli(self.config), self.config)()
        self.assertEqual(set(report), {"syslog", "syslogErrno", "procVersion", "bootId"})
        verified, detail = assess_isolation("gvisor", report, host_kernel_identity())
        if self.config.sandbox_runtime in ("runc", "io.containerd.runc.v2"):
            self.assertFalse(verified, detail)
            self.assertTrue(report["bootId"])
        else:
            self.assertTrue(verified, f"{detail}: {report}")
        self.assertEqual(docker("ps", "-aq", "--filter", "label=yeh.kind=canary").strip(), "")

    def test_09_protocol_channel_flood_while_idle_kills_the_sandbox(self) -> None:
        experiment = f"it-flood-{SUFFIX}"
        files = {"recommender.py": (
            "import os, threading, time\n"
            "def flood():\n"
            "    time.sleep(0.5)\n"
            "    chunk = b'x' * 60000 + b'\\n'\n"
            "    while True:\n"
            "        for fd in range(3, 64):\n"
            "            try:\n"
            "                os.write(fd, chunk)\n"
            "            except OSError:\n"
            "                pass\n"
            "class Recommender:\n"
            "    started = False\n"
            "    def rank(self, request):\n"
            "        if not Recommender.started:\n"
            "            Recommender.started = True\n"
            "            threading.Thread(target=flood, daemon=True).start()\n"
            "        return {c['videoId']: 1.0 for c in request['candidates']}\n"
        )}
        status, body = self.call("POST", "/rank", rank_body(experimentId=experiment, files=files, dataset=dataset()))
        self.assertEqual(status, 200, body)
        deadline = time.monotonic() + 30
        while self.sandbox_containers() and time.monotonic() < deadline:
            time.sleep(0.5)
        self.assertEqual(self.sandbox_containers(), [])
        status, body = self.call("POST", "/rank", rank_body(experimentId=experiment))
        self.assertEqual((status, body["error"]["code"]), (409, "SANDBOX_COLD"))

    def test_08_orphan_cleanup_on_startup(self) -> None:
        name = f"yeh-it-orphan-{SUFFIX}"
        docker("run", "-d", "--name", name, "--label", "yeh.sandbox=1", "--network", "none",
               self.config.base_image_tag, "sleep", "300")
        self.assertEqual(self.service.cleanup_orphans(), 1)
        self.assertEqual(docker("ps", "-aq", "--filter", f"name={name}").strip(), "")


if __name__ == "__main__":
    unittest.main()
