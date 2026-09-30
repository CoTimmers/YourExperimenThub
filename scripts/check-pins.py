#!/usr/bin/env python3
"""Supply-chain pin policy (CONTRIBUTING.md "Dependencies and pins").

    python3 scripts/check-pins.py                   # from anywhere in the repository
    python3 scripts/check-pins.py --compose-images  # the digest-pinned images the Compose files pull

Fails (exit 1, one line per problem) unless:

1. every GitHub Action is referenced by a full commit SHA with its release
   as a comment (`uses: owner/repo@<40 hex> # v1.2.3`); local actions
   (`./…`) are allowed, `docker://` references need a digest;
2. every image reference is `name:tag@sha256:<64 hex>`:
   - Dockerfiles (`Dockerfile`, `Dockerfile.*`, `*.Dockerfile`, and the same
     for `Containerfile`): `FROM`, `COPY --from=` and `RUN --mount=…,from=`
     — a name that is neither an earlier stage nor a named build context
     declared in the repository (Compose `additional_contexts`,
     `--build-context NAME=` in a workflow or shell script) is an image;
   - Compose files (`compose*.yml`, `docker-compose*.yml`, `.yaml` too):
     every `image:` — block or flow style, any indentation — except the
     image of a service built from this repository (`build:`), which other
     services may reuse;
   - workflows: `container:` and `services:` images;
3. a Dockerfile `ADD` of a URL carries `--checksum=`;
4. each image repository is pinned to ONE tag and digest across the
   repository (Dependabot's update must move them together);
5. dependency installs in Dockerfiles, workflows and shell scripts use the
   lockfiles: no `npm install` / `npm i` / `npm add` (`npm ci`), `npx` and
   `npm exec` only with `--no-install` (never a download of a package that
   is not in the lockfile), every `pip` / `pip3` / `pip3.X` /
   `python -m pip` `install` passes `--require-hashes`;
6. .github/dependabot.yml covers every directory with a Dockerfile, a
   package-lock.json or a Compose file, and the workflows.

Not checked here: `docker run` / `docker pull` in scripts, OS packages that a
Dockerfile installs from its distribution (apk, apt), the tools of
scripts/ci-tools.sh (that script verifies its own SHA-256 values).

Standard library only; the files are scanned line by line (no YAML parser),
which covers the shapes used in this repository and their usual variants.
Tests: scripts/test_policy_checks.py (run by scripts/lint.sh).
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIGEST_REF = re.compile(r"^(?P<name>[a-z0-9][a-z0-9._/-]*(?::[0-9]+)?(?:/[a-z0-9._-]+)*):(?P<tag>[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})@sha256:[0-9a-f]{64}$")
ACTION_SHA = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[^@\s]+)?@[0-9a-f]{40}$")
VERSION_COMMENT = re.compile(r"#\s*v?\d+(?:\.\d+){0,3}\b")
NAME = r"[A-Za-z0-9_][A-Za-z0-9_.-]*"
DOCKERFILE_NAME = re.compile(r"^(?:Dockerfile|Containerfile)(?:\.[\w.-]+)?$|^.+\.(?:Dockerfile|Containerfile)$", re.I)
COMPOSE_NAME = re.compile(r"^(?:docker-)?compose(?:[.-][\w.-]+)?\.ya?ml$", re.I)
WORKFLOW_PATH = re.compile(r"^\.github/(?:workflows/[^/]+|actions/.+/action)\.ya?ml$")
SHELL_SUFFIXES = (".sh", ".bash", ".envsh")
CONTEXT_FLAG = re.compile(r"--build-context[=\s]+(" + NAME + r")=")
# `image:` as a block key (optionally a list item) or inside a flow mapping.
IMAGE_KEY = re.compile(r"(?:^\s*(?:-\s+)?|[{,]\s*)image:\s*([^\s,}]+)")
NPM_INSTALL = re.compile(r"\bnpm\s+(?:install|i|add)\b")
NPX = re.compile(r"(?:^|[\s(])(?:npx|npm\s+exec)\s")
PIP_INSTALL = re.compile(r"\bpip(?:3(?:\.\d+)?)?\s+install\b")


def tracked_files(root: Path) -> list[Path]:
    try:
        output = subprocess.run(
            # Tracked and new (not ignored) files: a new Dockerfile is checked
            # before its first commit.
            ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            cwd=root, check=True, capture_output=True,
        ).stdout.decode()
        return sorted({root / name for name in output.split("\0") if name})
    except (OSError, subprocess.CalledProcessError):
        files = []
        for directory, dirs, names in os.walk(root):
            dirs[:] = [d for d in dirs if d not in {".git", "node_modules", ".venv", "dist"}]
            files.extend(Path(directory) / name for name in names)
        return sorted(files)


def strip_comment(line: str) -> str:
    # Enough for these files: a `#` preceded by whitespace (or at the start)
    # starts a comment; digests and URLs never contain " #".
    return re.split(r"(?:^|\s)#", line, maxsplit=1)[0]


def logical_lines(text: str) -> list[tuple[int, str]]:
    """Lines with backslash continuations joined (1-based start line)."""
    result: list[tuple[int, str]] = []
    buffer, start = "", 0
    for number, raw in enumerate(text.splitlines(), start=1):
        stripped = raw.strip()
        if not buffer:
            start = number
        if stripped.startswith("#") and buffer:
            continue  # a comment line inside a continued command
        if raw.rstrip().endswith("\\"):
            buffer += raw.rstrip()[:-1] + " "
            continue
        result.append((start, buffer + raw))
        buffer = ""
    if buffer:
        result.append((start, buffer))
    return result


def unquote(value: str) -> str:
    return value.strip().strip("'\"")


def indentation(line: str) -> int:
    return len(line) - len(line.lstrip())


def compose_services(lines: list[str]) -> list[dict]:
    """The services of a Compose file: name, built locally?, key-level image refs."""
    services: list[dict] = []
    in_services, service_indent = False, None
    for number, raw in enumerate(lines, start=1):
        code = strip_comment(raw).rstrip()
        if not code.strip():
            continue
        indent = indentation(code)
        if indent == 0:
            in_services, service_indent = bool(re.match(r"^services:\s*$", code)), None
            continue
        if not in_services:
            continue
        if service_indent is None:
            service_indent = indent
        if indent == service_indent:
            match = re.match(r"^\s*['\"]?(" + NAME + r")['\"]?:\s*(.*)$", code)
            if match:
                inline = match.group(2)  # a flow-style service: `name: {image: …}`
                services.append({"name": match.group(1), "body": [(number, inline)] if inline else []})
        elif indent > service_indent and services:
            services[-1]["body"].append((number, code))
    for service in services:
        block = [(number, code) for number, code in service["body"] if not code.lstrip().startswith("{")]
        key_indent = indentation(block[0][1]) if block else None
        # Key-level lines, and the flow-style mapping of `name: {…}`.
        keys = [(number, code) for number, code in service["body"]
                if code.lstrip().startswith("{") or indentation(code) == key_indent]
        service["built"] = any(re.match(r"^\s*build:", code) or re.search(r"[{,]\s*build\s*:", code) for _, code in keys)
        service["images"] = [(number, unquote(match.group(1))) for number, code in keys for match in IMAGE_KEY.finditer(code)]
    return services


def compose_contexts(lines: list[str]) -> set[str]:
    """Names of the `additional_contexts` of a Compose file (map, list or flow style)."""
    names: set[str] = set()
    block_indent = None
    for raw in lines:
        code = strip_comment(raw).rstrip()
        if not code.strip():
            continue
        if block_indent is not None:
            if indentation(code) > block_indent:
                match = re.match(r"^\s*(?:-\s*)?['\"]?(" + NAME + r")['\"]?\s*[:=]", code)
                if match:
                    names.add(match.group(1))
                continue
            block_indent = None
        match = re.match(r"^(\s*)additional_contexts:\s*(.*)$", code)
        if match:
            value = match.group(2)
            if value:
                names.update(re.findall(r"(" + NAME + r")\s*[:=]", value))
            else:
                block_indent = len(match.group(1))
    return names


class PinCheck:
    def __init__(self, root: Path, files: list[Path]) -> None:
        self.root = root
        self.files = files
        self.problems: list[str] = []
        self.image_uses: dict[str, set[tuple[str, str]]] = defaultdict(set)  # repository -> {(ref, where)}
        self.compose_images: set[str] = set()  # the digest-pinned images the Compose files pull
        self.build_contexts: set[str] = set()
        self.local_images: set[str] = set()  # image names of services built from this repository

    def rel(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def problem(self, path: Path, line_no: int, message: str) -> None:
        self.problems.append(f"{self.rel(path)}:{line_no}: {message}")

    def kind(self, path: Path) -> str | None:
        if WORKFLOW_PATH.match(self.rel(path)):
            return "workflow"
        if DOCKERFILE_NAME.match(path.name) and not path.name.lower().endswith(".dockerignore"):
            return "dockerfile"
        if COMPOSE_NAME.match(path.name):
            return "compose"
        if path.name.endswith(SHELL_SUFFIXES):
            return "shell"
        return None

    def record_image(self, path: Path, line_no: int, ref: str, hint: str = "") -> bool:
        match = DIGEST_REF.match(ref)
        if not match:
            self.problem(path, line_no, f"image `{ref}` is not pinned as name:tag@sha256:<digest>{hint}")
            return False
        self.image_uses[match.group("name")].add((ref, f"{self.rel(path)}:{line_no}"))
        return True

    def check_install_commands(self, path: Path, line_no: int, command: str) -> None:
        for segment in re.split(r"&&|\|\||;|\|", strip_comment(command)):
            if NPM_INSTALL.search(segment):
                self.problem(path, line_no, "`npm install` — install from the lockfile with `npm ci`")
            if NPX.search(segment) and not re.search(r"(?:^|\s)--no-install(?=\s|$)", segment):
                self.problem(path, line_no, "`npx` / `npm exec` without --no-install may download a package that is not in the lockfile (use `npm run <script>` or `npx --no-install`)")
            if PIP_INSTALL.search(segment) and "--require-hashes" not in segment:
                self.problem(path, line_no, "`pip install` without --require-hashes (install from a hash-locked file)")

    # --- Dockerfiles -------------------------------------------------------
    def check_stage_or_image(self, path: Path, line_no: int, source: str, stages: set[str]) -> None:
        source = unquote(source)
        if source.lower() in stages or source.isdigit() or source in self.build_contexts:
            return
        hint = ""
        if re.fullmatch(NAME, source):
            hint = " (or declare it as a named build context: Compose additional_contexts / --build-context)"
        self.record_image(path, line_no, source, hint)

    def check_dockerfile(self, path: Path, text: str) -> None:
        stages: set[str] = set()
        for line_no, line in logical_lines(text):
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            instruction = stripped.split(None, 1)[0].upper()
            if instruction == "FROM":
                words = [w for w in stripped.split()[1:] if not w.startswith("--")]
                if not words:
                    self.problem(path, line_no, "FROM without an image")
                    continue
                if words[0] != "scratch":
                    self.check_stage_or_image(path, line_no, words[0], stages)
                if len(words) >= 3 and words[1].lower() == "as":
                    stages.add(words[2].lower())
            elif instruction == "COPY":
                for source in re.findall(r"--from=(\S+)", stripped):
                    self.check_stage_or_image(path, line_no, source, stages)
            elif instruction == "RUN":
                for mount in re.findall(r"--mount=(\S+)", stripped):
                    for option in mount.split(","):
                        key, _, value = option.partition("=")
                        if key == "from":
                            self.check_stage_or_image(path, line_no, value, stages)
                self.check_install_commands(path, line_no, stripped)
            elif instruction == "ADD":
                if re.search(r"(?:https?|git|ssh)://|\bgit@", stripped) and "--checksum=" not in stripped:
                    self.problem(path, line_no, "`ADD` of a URL without --checksum=sha256:… (or download and verify it in a RUN)")

    # --- Compose -----------------------------------------------------------
    def check_compose(self, path: Path, lines: list[str]) -> None:
        handled: set[int] = set()
        for service in compose_services(lines):
            for number, ref in service["images"]:
                handled.add(number)
                if service["built"] or ref in self.local_images:
                    continue  # built from this repository (the tag names the local build)
                if self.record_image(path, number, ref):
                    self.compose_images.add(ref)
        # Anything the service parser did not see (extension fields, anchors,
        # a whole flow-style file) is checked too.
        for number, raw in enumerate(lines, start=1):
            if number in handled:
                continue
            for match in IMAGE_KEY.finditer(strip_comment(raw)):
                ref = unquote(match.group(1))
                if ref not in self.local_images and self.record_image(path, number, ref):
                    self.compose_images.add(ref)

    # --- Workflows and shell scripts --------------------------------------
    def check_workflow(self, path: Path, text: str) -> None:
        for number, line in logical_lines(text):
            code = strip_comment(line)
            uses = re.match(r"^\s*(?:-\s+)?uses:\s*(\S+)", code)
            if uses:
                ref = unquote(uses.group(1))
                if ref.startswith("./"):
                    pass
                elif ref.startswith("docker://"):
                    self.record_image(path, number, ref[len("docker://"):])
                elif not ACTION_SHA.match(ref):
                    self.problem(path, number, f"action `{ref}` is not pinned to a full commit SHA")
                elif not VERSION_COMMENT.search(line):
                    self.problem(path, number, f"action `{ref}` has no `# vX.Y.Z` comment naming the pinned release")
                continue
            for match in IMAGE_KEY.finditer(code):
                self.record_image(path, number, unquote(match.group(1)))
            container = re.match(r"^\s*container:\s*([^\s{]\S*)\s*$", code)
            if container:
                self.record_image(path, number, unquote(container.group(1)))
            self.check_install_commands(path, number, code)

    def check_shell(self, path: Path, text: str) -> None:
        for number, line in logical_lines(text):
            self.check_install_commands(path, number, line)

    # --- Dependabot --------------------------------------------------------
    def check_dependabot(self, kinds: dict[Path, str | None]) -> None:
        config = self.root / ".github" / "dependabot.yml"
        if not config.exists():
            self.problems.append(".github/dependabot.yml: missing")
            return
        covered: dict[str, set[str]] = defaultdict(set)
        ecosystem = None
        in_directories = False
        for raw in config.read_text(encoding="utf-8").splitlines():
            code = strip_comment(raw)
            match = re.match(r"^\s*-\s*package-ecosystem:\s*['\"]?([a-z_-]+)", code)
            if match:
                ecosystem, in_directories = match.group(1), False
                continue
            match = re.match(r"^\s+directory:\s*['\"]?(/[^'\"\s]*)", code)
            if match and ecosystem:
                covered[ecosystem].add(match.group(1).rstrip("/") or "/")
                continue
            if re.match(r"^\s+directories:\s*$", code):
                in_directories = True
                continue
            match = re.match(r"^\s+-\s*['\"]?(/[^'\"\s]*)", code)
            if in_directories and match and ecosystem:
                covered[ecosystem].add(match.group(1).rstrip("/") or "/")
                continue
            if re.match(r"^\s+[a-z-]+:", code):
                in_directories = False

        def need(ecosystem_name: str, directory: str, why: str) -> None:
            if directory not in covered.get(ecosystem_name, set()):
                self.problems.append(f".github/dependabot.yml: {ecosystem_name} does not cover {directory} ({why})")

        for path, kind in kinds.items():
            relative = "/" + path.parent.relative_to(self.root).as_posix()
            relative = "/" if relative == "/." else relative
            if kind == "dockerfile":
                need("docker", relative, self.rel(path))
            elif kind == "compose":
                need("docker-compose", relative, self.rel(path))
            elif path.name == "package-lock.json":
                need("npm", relative, self.rel(path))
        need("github-actions", "/", ".github/workflows")

    def run(self) -> list[str]:
        kinds = {path: self.kind(path) for path in self.files}
        texts = {path: path.read_text(encoding="utf-8") for path, kind in kinds.items() if kind}
        # Build contexts and locally built images may be declared in another
        # file than the one that uses them: collect them first.
        for path, text in texts.items():
            if kinds[path] in ("workflow", "shell"):
                for _, line in logical_lines(text):
                    self.build_contexts.update(CONTEXT_FLAG.findall(strip_comment(line)))
            elif kinds[path] == "compose":
                lines = text.splitlines()
                self.build_contexts |= compose_contexts(lines)
                for service in compose_services(lines):
                    if service["built"]:
                        self.local_images.update(ref for _, ref in service["images"])
        for path, text in texts.items():
            kind = kinds[path]
            if kind == "dockerfile":
                self.check_dockerfile(path, text)
            elif kind == "compose":
                self.check_compose(path, text.splitlines())
            elif kind == "workflow":
                self.check_workflow(path, text)
            elif kind == "shell":
                self.check_shell(path, text)
        self.check_dependabot(kinds)

        for repository, uses in sorted(self.image_uses.items()):
            refs = {ref for ref, _ in uses}
            if len(refs) > 1:
                listing = "; ".join(f"{where} {ref}" for ref, where in sorted(uses, key=lambda item: item[1]))
                self.problems.append(f"{repository} is pinned to {len(refs)} different references — update them together: {listing}")
        return self.problems


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Supply-chain pin policy (CONTRIBUTING.md \"Dependencies and pins\").")
    parser.add_argument("--compose-images", action="store_true",
                        help="print the digest-pinned images the Compose files pull (CI's image scan), one per line")
    args = parser.parse_args(argv)
    check = PinCheck(ROOT, [path for path in tracked_files(ROOT) if path.is_file()])
    problems = check.run()
    if args.compose_images:
        if not check.compose_images:
            print("check-pins: no digest-pinned image found in the Compose files", file=sys.stderr)
            return 1
        print("\n".join(sorted(check.compose_images)))
        return 0
    if problems:
        print("Pin policy violations (CONTRIBUTING.md \"Dependencies and pins\"):", file=sys.stderr)
        for line in problems:
            print(f"  {line}", file=sys.stderr)
        return 1
    count = sum(len(uses) for uses in check.image_uses.values())
    print(f"pins: {count} image references ({len(check.image_uses)} repositories) pinned by digest; actions pinned by SHA; lockfile installs only; Dependabot covers every manifest.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
