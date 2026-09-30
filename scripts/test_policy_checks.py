"""Tests of scripts/check-pins.py and scripts/check-exceptions.py (run by scripts/lint.sh).

    python3 -m unittest discover -s scripts -p 'test_*.py' -v
"""

from __future__ import annotations

import datetime as dt
import importlib.util
import tempfile
import textwrap
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(name: str):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), HERE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


check_pins = load("check-pins")
check_exceptions = load("check-exceptions")

DIGEST = "@sha256:" + "a" * 64
OTHER_DIGEST = "@sha256:" + "b" * 64
SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1"
DEPENDABOT = """\
version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
  - package-ecosystem: docker
    directories:
      - /
  - package-ecosystem: docker-compose
    directory: /
"""


class PinCheckTest(unittest.TestCase):
    def check(self, files: dict[str, str]) -> "check_pins.PinCheck":
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            files = {".github/dependabot.yml": DEPENDABOT, **files}
            for name, text in files.items():
                (root / name).parent.mkdir(parents=True, exist_ok=True)
                (root / name).write_text(textwrap.dedent(text), encoding="utf-8")
            checker = check_pins.PinCheck(root, sorted(root / name for name in files))
            checker.run()
            return checker

    def assertProblems(self, files: dict[str, str], *fragments: str) -> None:
        problems = self.check(files).problems
        for fragment in fragments:
            self.assertTrue(any(fragment in problem for problem in problems), f"{fragment!r} not in {problems}")
        if not fragments:
            self.assertEqual(problems, [])

    def test_pinned_repository_passes(self):
        self.assertProblems({
            "Dockerfile": f"""\
                FROM node:22.1.0-alpine{DIGEST} AS build
                RUN npm ci && npx --no-install prisma generate
                FROM node:22.1.0-alpine{DIGEST}
                COPY --from=build /app /app
                COPY --from=0 /x /x
                RUN pip install --require-hashes \\
                    -r requirements.txt
                ADD --checksum=sha256:{'c' * 64} https://example.org/tool.tgz /tmp/
                """,
            "docker-compose.yml": f"""\
                services:
                  db:
                    image: postgres:16.1-alpine{DIGEST}
                  api:
                    build: .
                    image: ${{API_IMAGE:-app:local}}
                  migrate:
                    image: ${{API_IMAGE:-app:local}}
                """,
            ".github/workflows/ci.yml": f"""\
                jobs:
                  test:
                    steps:
                      - uses: actions/checkout@{SHA} # v7.0.1
                      - run: python -m pip install --require-hashes -r requirements.txt
                """,
        })

    def test_dockerfile_bypasses(self):
        self.assertProblems(
            {"Dockerfile": """\
                FROM scratch
                COPY --from=alpine /bin/sh /bin/sh
                COPY --from=busybox:1.36 /bin/sh /bin/sh
                RUN --mount=type=bind,from=golang:1.22,source=/usr/local/go,target=/go true
                ADD https://example.org/tool.tgz /tmp/
                """},
            "Dockerfile:2: image `alpine` is not pinned",
            "Dockerfile:3: image `busybox:1.36` is not pinned",
            "Dockerfile:4: image `golang:1.22` is not pinned",
            "Dockerfile:5: `ADD` of a URL without --checksum",
        )

    def test_named_build_context_is_not_an_image(self):
        dockerfile = {"Dockerfile": "FROM scratch\nCOPY --from=sandbox / /app\n"}
        self.assertProblems(dockerfile, "image `sandbox` is not pinned")
        self.assertProblems({**dockerfile, "docker-compose.yml": """\
            services:
              app:
                build:
                  context: .
                  additional_contexts:
                    sandbox: ./sandbox
            """})
        self.assertProblems({**dockerfile, "scripts/build.sh": "docker build --build-context sandbox=./sandbox .\n"})

    def test_other_dockerfile_names_are_checked_and_covered(self):
        for name in ("Dockerfile.prod", "Containerfile", "api.Dockerfile"):
            self.assertProblems({name: "FROM python:3.12\n"}, f"{name}:1: image `python:3.12` is not pinned")
        self.assertProblems({"app/Dockerfile.prod": f"FROM python:3.12.1{DIGEST}\n"}, "docker does not cover /app")

    def test_compose_variants(self):
        self.assertProblems(
            {"docker-compose-extra.yml": """\
                services:
                    cache:
                        image: redis:7
                    db: {image: "postgres:16", restart: always}
                x-template: &template
                  image: nginx:latest
                """},
            "docker-compose-extra.yml:3: image `redis:7` is not pinned",
            "docker-compose-extra.yml:4: image `postgres:16` is not pinned",
            "docker-compose-extra.yml:6: image `nginx:latest` is not pinned",
        )
        # A service that only claims `pull_policy: never` is not a local build.
        self.assertProblems({"compose.yaml": "services:\n  db:\n    image: postgres:16\n    pull_policy: never\n"},
                            "compose.yaml:3: image `postgres:16` is not pinned")

    def test_workflow_images_and_installs(self):
        self.assertProblems(
            {".github/workflows/ci.yml": """\
                jobs:
                  a:
                    container: node:22
                    services:
                      pg:
                        image: postgres:16
                    steps:
                      - uses: actions/checkout@v4
                      - run: npx eslint .
                      - run: pip3.12 install ruff
                      - run: npm install
                """},
            "ci.yml:3: image `node:22` is not pinned",
            "ci.yml:6: image `postgres:16` is not pinned",
            "ci.yml:8: action `actions/checkout@v4` is not pinned",
            "ci.yml:9: `npx`",
            "ci.yml:10: `pip install` without --require-hashes",
            "ci.yml:11: `npm install`",
        )

    def test_shell_scripts(self):
        self.assertProblems(
            {"scripts/setup.sh": "#!/bin/sh\n# npm install is fine in a comment\ncd x && npx prisma migrate reset\nrm -f /usr/local/bin/npx\npip3 install -r req.txt\n"},
            "setup.sh:3: `npx`",
            "setup.sh:5: `pip install` without --require-hashes",
        )
        self.assertEqual(len(self.check({"scripts/setup.sh": "rm -f /usr/local/bin/npx\n"}).problems), 0)

    def test_one_pin_per_repository(self):
        self.assertProblems(
            {"Dockerfile": f"FROM python:3.12.1-slim{DIGEST}\n",
             "docker-compose.yml": f"services:\n  a:\n    image: python:3.12.2-slim{OTHER_DIGEST}\n"},
            "python is pinned to 2 different references",
        )

    def test_compose_images_lists_only_pulled_images(self):
        checker = self.check({"docker-compose.yml": f"""\
            services:
              db:
                image: postgres:16.1-alpine{DIGEST}
              api:
                build: .
                image: app:local
              migrate:
                image: app:local
            """})
        self.assertEqual(checker.problems, [])
        self.assertEqual(checker.compose_images, {f"postgres:16.1-alpine{DIGEST}"})


class ExceptionsTest(unittest.TestCase):
    TODAY = dt.date(2026, 10, 1)

    def trivy(self, text: str) -> tuple[list[str], list[str]]:
        problems, expired = [], []
        check_exceptions.check_trivyignore(textwrap.dedent(text), self.TODAY, problems, expired)
        return problems, expired

    def audit(self, entries: str) -> list[str]:
        problems, expired = [], []
        check_exceptions.check_audit_exceptions('{"exceptions": [%s]}' % entries, self.TODAY, problems, expired)
        return problems

    def test_valid_entries(self):
        problems, expired = self.trivy("""\
            vulnerabilities:
              - id: CVE-1
                paths: [usr/bin/caddy]
                statement: "not reachable"
                expired_at: 2026-12-30
              - id: CVE-2
                purls:
                  - pkg:deb/debian/openssl@3.5.7-1
                statement: "waiting for the rebuilt base"
                expired_at: 2026-09-30
            """)
        self.assertEqual(problems, [])
        self.assertEqual(len(expired), 1)

    def test_invalid_trivy_entries(self):
        problems, _ = self.trivy("""\
            vulnerabilities:
              - id: CVE-1
                statement: "unscoped"
                expired_at: 2026-10-31
              - id: CVE-2
                paths: [usr/bin/x]
                expired_at: 2026-10-31
              - id: CVE-3
                paths: [usr/bin/x]
                statement: "never expires"
              - id: CVE-4
                purls: []
                statement: "too far ahead"
                expired_at: 2027-06-01
            """)
        joined = "\n".join(problems)
        self.assertIn("CVE-1: not scoped", joined)
        self.assertIn("CVE-2: no `statement`", joined)
        self.assertIn("CVE-3: `expired_at` missing", joined)
        self.assertIn("CVE-4: not scoped", joined)
        self.assertIn("CVE-4: `expired_at` 2027-06-01 is more than 90 days ahead", joined)

    def test_audit_exceptions(self):
        valid = '{"ecosystem": "npm", "id": "GHSA-x", "package": "lib", "project": "backend", "reason": "r", "expires": "2026-12-01"}'
        self.assertEqual(self.audit(valid), [])
        self.assertIn("more than 90 days ahead", "\n".join(self.audit(valid.replace("2026-12-01", "2027-02-01"))))
        self.assertIn("lacks reason", "\n".join(self.audit(valid.replace('"reason": "r", ', ""))))
        self.assertIn("not YYYY-MM-DD", "\n".join(self.audit(valid.replace("2026-12-01", "soon"))))


if __name__ == "__main__":
    unittest.main()
