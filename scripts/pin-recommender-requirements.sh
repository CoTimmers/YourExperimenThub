#!/usr/bin/env bash
# Regenerate recommender/requirements.txt with an exact numpy pin and the
# sha256 of EVERY file PyPI publishes for that release (all CPython versions
# and platforms plus the sdist), so `pip install --require-hashes` accepts the
# reviewed artifacts only, on every supported developer/CI/Docker platform.
#
#   scripts/pin-recommender-requirements.sh 2.5.3
#
# After bumping: install (`recommender/.venv/bin/pip install --require-hashes
# -r recommender/requirements.txt`), run the recommender tests, review any
# drift reported by test_sandbox_surface.py, and only then refresh the surface
# baseline (`recommender/.venv/bin/python recommender/sandbox_surface.py --update`).

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="$repo_root/recommender/requirements.txt"
version="${1:-}"
if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+([a-z0-9.]*)$ ]]; then
  echo "usage: scripts/pin-recommender-requirements.sh <numpy version, e.g. 2.5.3>" >&2
  exit 2
fi

python3 - "$version" "$target" <<'PY'
import json
import sys
import urllib.request

version, target = sys.argv[1], sys.argv[2]
with urllib.request.urlopen(f"https://pypi.org/pypi/numpy/{version}/json", timeout=60) as response:
    release = json.load(response)
files = sorted(release["urls"], key=lambda item: item["filename"])
if not files:
    raise SystemExit(f"numpy {version}: no files published on PyPI")
if any(item.get("yanked") for item in files):
    raise SystemExit(f"numpy {version}: release contains yanked files; pick another version")

header = """\
# Scientific stack for sandboxed researcher code. numpy is the only third-party
# package on the import allowlist (see ALLOWED_IMPORT_ROOTS in
# research_pipeline.py); it covers the documented use cases (collaborative
# filtering, linear algebra, statistics) with a containable surface. scipy and
# pandas are intentionally NOT installed/allowlisted by default: their lazy
# submodule loading and file-I/O surfaces cannot be contained by the in-process
# validator. An operator who accepts that risk can add them here AND to
# ALLOWED_IMPORT_ROOTS.
#
# SUPPLY CHAIN: the sandbox's safety depends on the exact attribute surface of
# this package, so the version is pinned exactly and every published file of
# the release is hash-locked (pip enables --require-hashes automatically when
# hashes are present; the Dockerfile, CI and scripts/setup-dev.sh pass it
# explicitly). Never edit by hand — regenerate with
#   scripts/pin-recommender-requirements.sh <version>
# and follow the update procedure in recommender/README.md ("Supply chain").
"""
# pip's parser joins backslash-continued lines BEFORE stripping comments, so a
# comment may not follow a continuation: list the file names in a block above
# the requirement instead (same order as the hashes).
lines = [header, "# Release files covered by the hashes below, in the same order:"]
for item in files:
    lines.append(f"#   {item['filename']}")
lines.append(f"numpy=={version} \\")
for index, item in enumerate(files):
    trailer = " \\" if index < len(files) - 1 else ""
    lines.append(f"    --hash=sha256:{item['digests']['sha256']}{trailer}")
with open(target, "w", encoding="utf-8") as handle:
    handle.write("\n".join(lines) + "\n")
print(f"wrote {target}: numpy=={version} with {len(files)} hashes")
PY
