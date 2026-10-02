from __future__ import annotations

import unittest

from testing_support import rank_body, rank_request, validate_body
from yeh_executor import validation as v


class FilesTests(unittest.TestCase):
    def test_accepts_valid_project(self) -> None:
        files = {"recommender.py": "x", "a/b/c/d.py": "y", "data.csv": "1,2", "notes.md": "#", "cfg.json": "{}"}
        self.assertEqual(v.validate_files(files), files)

    def test_rejects_bad_paths(self) -> None:
        for path in ["../x.py", "/abs.py", "a//b.py", "a/b/c/d/e.py", "x.exe", ".hidden.py", "-x.py", "x y.py", "x.PY"]:
            with self.assertRaises(v.ValidationError, msg=path):
                v.validate_files({"recommender.py": "", path: ""})

    def test_limits(self) -> None:
        with self.assertRaises(v.ValidationError):
            v.validate_files({"helper.py": ""})
        with self.assertRaises(v.ValidationError):
            v.validate_files({"recommender.py": "x" * 200_001})
        with self.assertRaises(v.ValidationError):
            v.validate_files({"recommender.py": "x" * 200_000, "a.py": "x" * 200_000, "b.py": "x" * 100_001})
        with self.assertRaises(v.ValidationError):
            v.validate_files({f"m{i}.py": "" for i in range(21)} | {"recommender.py": ""})

    def test_project_hash_is_canonical(self) -> None:
        self.assertEqual(v.project_hash({"b.py": "1", "a.py": "2"}), v.project_hash({"a.py": "2", "b.py": "1"}))
        self.assertEqual(len(v.project_hash({"a.py": ""})), 64)


class RequirementsTests(unittest.TestCase):
    BASE = {"numpy": "2.5.3", "scikit-learn": "1.9.1"}

    def test_normalizes_and_sorts(self) -> None:
        lines = v.validate_requirements("Requests==2.32.0\n\n# comment\nlightgbm [ Extra ] == 4.0\nrequests==2.32.0\n", self.BASE)
        self.assertEqual(lines, ["lightgbm[extra]==4.0", "requests==2.32.0"])

    def test_rejects_options_urls_markers(self) -> None:
        for bad in ["requests>=2", "-e git+https://x", "--index-url https://x", "requests @ https://x/y.whl",
                    "./local.whl", "requests==2.0; python_version>'3'", "requests==2.0 --hash=sha256:0",
                    "requests==2.0 # c", "requests", "requests==", "==1.0", "a b==1"]:
            with self.assertRaises(v.ValidationError, msg=bad):
                v.validate_requirements(bad, self.BASE)

    def test_limits(self) -> None:
        with self.assertRaises(v.ValidationError):
            v.validate_requirements("\n".join(f"p{i}==1" for i in range(41)), self.BASE)
        with self.assertRaises(v.ValidationError):
            v.validate_requirements("a==1\n" + "#" * 4000, self.BASE)

    def test_gpu_refusal(self) -> None:
        for bad in ["nvidia-cublas-cu12==12.1", "cupy-cuda12x==13.0", "tensorflow-gpu==2.10", "jax[cuda12]==0.4",
                    "jax-cuda12-plugin==0.4", "onnxruntime-gpu==1.17", "triton==2.1", "torch[rocm]==2.0"]:
            with self.assertRaises(v.ValidationError, msg=bad) as caught:
                v.validate_requirements(bad, self.BASE)
            self.assertIn("CPU only", str(caught.exception))
        # torch itself is allowed at validation time (the size cap decides).
        self.assertEqual(v.validate_requirements("torch==2.4.0", self.BASE), ["torch==2.4.0"])

    def test_base_package_rule(self) -> None:
        self.assertEqual(v.validate_requirements("numpy==2.5.3\nscikit_learn==1.9.1", self.BASE),
                         ["numpy==2.5.3", "scikit-learn==1.9.1"])
        with self.assertRaises(v.ValidationError) as caught:
            v.validate_requirements("numpy==1.26.4", self.BASE)
        self.assertIn("provided by the base image", str(caught.exception))
        with self.assertRaises(v.ValidationError):
            v.validate_requirements("a==1\na==2", self.BASE)

    def test_content_hash_and_tag(self) -> None:
        digest = v.content_hash("scientific-cpu-1", ["a==1"])
        self.assertEqual(len(digest), 32)
        self.assertNotEqual(digest, v.content_hash("scientific-cpu-1", ["a==2"]))
        self.assertEqual(v.validate_image_tag(v.image_tag_for(digest)), f"yeh-env:{digest}")
        with self.assertRaises(v.ValidationError):
            v.validate_image_tag("yeh-env:latest")
        with self.assertRaises(v.ValidationError):
            v.validate_image_tag("alpine:" + "0" * 32)

    def test_big_wheel_hint(self) -> None:
        self.assertIn("torch", v.big_wheel_hint(["torch==2.4.0", "six==1.17.0"], 500))
        self.assertEqual(v.big_wheel_hint(["six==1.17.0"], 500), "")


class BodyTests(unittest.TestCase):
    def test_rank_body_roundtrip(self) -> None:
        data = v.validate_rank_body(rank_body())
        self.assertIsNone(data["files"])
        self.assertEqual(data["imageTag"], None)
        data = v.validate_rank_body(rank_body(files={"recommender.py": ""}, dataset={"videos": [], "interactions": []}))
        self.assertIsNotNone(data["files"])

    def test_rank_body_rejects(self) -> None:
        for override in [{"experimentId": "bad id"}, {"baseId": "other"}, {"imageTag": "yeh-env:xyz"},
                         {"tenantId": None}, {"tenantId": ""}, {"tenantId": "../x"}, {"tenantId": "t" * 161},
                         {"projectHash": ""}, {"datasetVersion": None}, {"files": {"recommender.py": ""}},
                         {"request": rank_request(limit=0)}, {"request": {**rank_request(), "candidates": []}},
                         {"request": rank_request(["a", "a"])}]:
            with self.assertRaises(v.ValidationError, msg=str(override)):
                v.validate_rank_body(rank_body(**override))

    def test_validate_body(self) -> None:
        data = v.validate_validate_body(validate_body())
        self.assertEqual(set(data), {"tenantId", "imageTag", "baseId", "files", "dataset", "request"})
        self.assertEqual(data["tenantId"], "tenant-1")
        with self.assertRaises(v.ValidationError):
            v.validate_validate_body(validate_body(dataset={"videos": "no"}))
        for tenant in (None, "", "bad tenant", 5):
            with self.assertRaises(v.ValidationError, msg=repr(tenant)):
                v.validate_validate_body(validate_body(tenantId=tenant))

    def test_environment_body_requires_a_tenant(self) -> None:
        data = v.validate_environment_body({"tenantId": "0b7a1c9e-3f0d-4a55-9d7e-1f2a3b4c5d6e", "baseId": "scientific-cpu-1",
                                            "requirements": "six==1.16.0"}, {})
        self.assertEqual(data["tenantId"], "0b7a1c9e-3f0d-4a55-9d7e-1f2a3b4c5d6e")
        with self.assertRaises(v.ValidationError):
            v.validate_environment_body({"baseId": "scientific-cpu-1", "requirements": "six==1.16.0"}, {})

    def test_request_bounds(self) -> None:
        request = rank_request()
        request["interactions"] = [{}] * (v.MAX_REQUEST_INTERACTIONS + 1)
        with self.assertRaises(v.ValidationError):
            v.validate_request(request)
        request = rank_request([f"v{i}" for i in range(501)])
        with self.assertRaises(v.ValidationError):
            v.validate_request(request)

    def test_sorted_ranking(self) -> None:
        ranking = v.sorted_ranking({"a": 1.0, "b": 3.0, "c": 3.0, "d": 2.0}, ["c", "b", "a", "d"], 3)
        self.assertEqual([r["videoId"] for r in ranking], ["c", "b", "d"])
        self.assertEqual(v.finite_scores({"a": 1}, ["a"]), {"a": 1.0})
        with self.assertRaises(ValueError):
            v.finite_scores({"z": 1}, ["a"])


if __name__ == "__main__":
    unittest.main()
