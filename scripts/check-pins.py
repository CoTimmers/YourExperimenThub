#!/usr/bin/env python3
"""Supply-chain pin policy (CONTRIBUTING.md "Dependencies and pins").

    python3 scripts/check-pins.py        # from anywhere in the repository

Fails (exit 1, one line per problem) unless:

1. every GitHub Action is referenced by a full commit SHA with its release
   as a comment (`uses: owner/repo@<40 hex> # v1.2.3`); local actions
   (`./…`) are allowed, `docker://` references need a digest;
2. every base image — Dockerfile `FROM` (and `COPY --from=` of an image),
   Compose `image:` of a service that is not built locally, workflow
   `services`/`container` images — is `name:tag@sha256:<64 hex>`;
3. each image repository is pinned to ONE tag and digest across the
   repository (a grouped Dependabot update must move them together);
4. dependency installs use the lockfiles: no `npm install` / `npm i` in
   Dockerfiles or workflows (`npm ci`), every `pip install` passes
   `--require-hashes`;
5. .github/dependabot.yml covers every directory with a Dockerfile, a
   package-lock.json, the Compose files and the workflows.

Standard library only; the files are scanned line by line (no YAML parser),
which is enough for the shapes used in this repository.
"""

from __future__ import annotations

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

problems: list[str] = []
image_uses: dict[str, set[tuple[str, str]]] = defaultdict(set)  # repository -> {(ref, where)}


def problem(path: Path, line_no: int, message: str) -> None:
    problems.append(f"{path.relative_to(ROOT)}:{line_no}: {message}")


def tracked_files() -> list[Path]:
    try:
        output = subprocess.run(
            # Tracked and new (not ignored) files: a new Dockerfile is checked
            # before its first commit.
            ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            cwd=ROOT, check=True, capture_output=True,
        ).stdout.decode()
        return sorted({ROOT / name for name in output.split("\0") if name})
    except (OSError, subprocess.CalledProcessError):
        files = []
        for directory, dirs, names in os.walk(ROOT):
            dirs[:] = [d for d in dirs if d not in {".git", "node_modules", ".venv", "dist"}]
            files.extend(Path(directory) / name for name in names)
        return files


def strip_comment(line: str) -> str:
    # Enough for these files: a `#` preceded by whitespace (or at the start)
    # starts a comment; digests and URLs never contain " #".
    return re.split(r"(?:^|\s)#", line, maxsplit=1)[0]


def logical_lines(text: str) -> list[tuple[int, str]]:
    """Dockerfile lines with backslash continuations joined (1-based start line)."""
    result: list[tuple[int, str]] = []
    buffer, start = "", 0
    for number, raw in enumerate(text.splitlines(), start=1):
        stripped = raw.strip()
        if not buffer:
            start = number
        if stripped.startswith("#") and buffer:
            continue  # a comment line inside a continued RUN
        if raw.rstrip().endswith("\\"):
            buffer += raw.rstrip()[:-1] + " "
            continue
        result.append((start, buffer + raw))
        buffer = ""
    if buffer:
        result.append((start, buffer))
    return result


def record_image(path: Path, line_no: int, ref: str) -> None:
    match = DIGEST_REF.match(ref)
    if not match:
        problem(path, line_no, f"image `{ref}` is not pinned as name:tag@sha256:<digest>")
        return
    image_uses[match.group("name")].add((ref, f"{path.relative_to(ROOT)}:{line_no}"))


def check_install_commands(path: Path, line_no: int, command: str) -> None:
    code = strip_comment(command)
    if re.search(r"\bnpm\s+(?:install|i|add)\b", code):
        problem(path, line_no, "`npm install` — install from the lockfile with `npm ci`")
    if re.search(r"\bpip3?\s+install\b", code) and "--require-hashes" not in code:
        problem(path, line_no, "`pip install` without --require-hashes (install from a hash-locked file)")


def check_dockerfile(path: Path) -> None:
    stages: set[str] = set()
    for line_no, line in logical_lines(path.read_text(encoding="utf-8")):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        instruction = stripped.split(None, 1)[0].upper()
        if instruction == "FROM":
            words = [w for w in stripped.split()[1:] if not w.startswith("--")]
            ref = words[0]
            if len(words) >= 3 and words[1].lower() == "as":
                stages.add(words[2].lower())
            if ref.lower() in stages or ref == "scratch":
                continue
            record_image(path, line_no, ref)
        elif instruction == "COPY":
            for source in re.findall(r"--from=(\S+)", stripped):
                if source.lower() in stages or source.isdigit() or (":" not in source and "/" not in source and "@" not in source):
                    continue  # a stage, a stage index or a named build context
                record_image(path, line_no, source)
        elif instruction == "RUN":
            check_install_commands(path, line_no, stripped)


def check_compose(path: Path) -> None:
    lines = path.read_text(encoding="utf-8").splitlines()
    in_services = False
    service_blocks: list[tuple[str, int, list[tuple[int, str]]]] = []
    for number, raw in enumerate(lines, start=1):
        if re.match(r"^\S", raw):
            in_services = raw.startswith("services:")
            continue
        if not in_services:
            continue
        match = re.match(r"^  ([A-Za-z0-9_.-]+):\s*$", raw)
        if match:
            service_blocks.append((match.group(1), number, []))
        elif service_blocks:
            service_blocks[-1][2].append((number, raw))
    for _name, _start, body in service_blocks:
        text = "\n".join(line for _, line in body)
        built_locally = re.search(r"^    build:", text, re.M) or re.search(r"^    pull_policy:\s*never\b", text, re.M)
        for number, raw in body:
            match = re.match(r"^    image:\s*(\S+)", raw)
            if not match:
                continue
            ref = match.group(1).strip("'\"")
            if built_locally:
                continue  # built from this repository (the tag names the local build)
            record_image(path, number, ref)


def check_workflow(path: Path) -> None:
    for number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        code = strip_comment(raw)
        uses = re.match(r"^\s*(?:-\s+)?uses:\s*(\S+)", code)
        if uses:
            ref = uses.group(1).strip("'\"")
            if ref.startswith("./"):
                pass
            elif ref.startswith("docker://"):
                record_image(path, number, ref[len("docker://"):])
            elif not ACTION_SHA.match(ref):
                problem(path, number, f"action `{ref}` is not pinned to a full commit SHA")
            elif not VERSION_COMMENT.search(raw):
                problem(path, number, f"action `{ref}` has no `# vX.Y.Z` comment naming the pinned release")
            continue
        image = re.match(r"^\s*image:\s*(\S+)", code)
        if image:
            record_image(path, number, image.group(1).strip("'\""))
            continue
        check_install_commands(path, number, raw)


def check_dependabot(files: list[Path]) -> None:
    config = ROOT / ".github" / "dependabot.yml"
    if not config.exists():
        problems.append(".github/dependabot.yml: missing")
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
            problems.append(f".github/dependabot.yml: {ecosystem_name} does not cover {directory} ({why})")

    for path in files:
        relative = "/" + str(path.parent.relative_to(ROOT)).replace(os.sep, "/")
        relative = "/" if relative == "/." else relative
        if path.name == "Dockerfile":
            need("docker", relative, path.relative_to(ROOT).as_posix())
        elif path.name == "package-lock.json":
            need("npm", relative, path.relative_to(ROOT).as_posix())
        elif re.match(r"^(docker-)?compose(\.[\w-]+)?\.ya?ml$", path.name):
            need("docker-compose", relative, path.relative_to(ROOT).as_posix())
    need("github-actions", "/", ".github/workflows")


def main() -> int:
    files = [path for path in tracked_files() if path.is_file()]
    for path in files:
        name = path.name
        relative = path.relative_to(ROOT).as_posix()
        if name == "Dockerfile" or name.endswith(".Dockerfile"):
            check_dockerfile(path)
        elif re.match(r"^(docker-)?compose(\.[\w-]+)?\.ya?ml$", name):
            check_compose(path)
        elif re.match(r"^\.github/(workflows/[^/]+|actions/.+/action)\.ya?ml$", relative):
            check_workflow(path)
    check_dependabot(files)

    for repository, uses in sorted(image_uses.items()):
        refs = {ref for ref, _ in uses}
        if len(refs) > 1:
            listing = "; ".join(f"{where} {ref}" for ref, where in sorted(uses, key=lambda item: item[1]))
            problems.append(f"{repository} is pinned to {len(refs)} different references — update them together: {listing}")

    if problems:
        print("Pin policy violations (CONTRIBUTING.md \"Dependencies and pins\"):", file=sys.stderr)
        for line in problems:
            print(f"  {line}", file=sys.stderr)
        return 1
    count = sum(len(uses) for uses in image_uses.values())
    print(f"pins: {count} image references ({len(image_uses)} repositories) pinned by digest; actions pinned by SHA; lockfile installs only; Dependabot covers every manifest.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
