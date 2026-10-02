#!/usr/bin/env python3
"""Dependency vulnerability audit — CI's `audit` job (scripts/security-scan.sh deps).

    python3 scripts/audit-deps.py

Blocking (exit 1):
  - npm: a HIGH or CRITICAL advisory affecting the PRODUCTION dependencies of
    backend/ or frontend/ (`npm audit --omit=dev`): they ship in the API
    image and in the web app's bundle;
  - pip: any known vulnerability in the hash-locked Python files — those that
    ship in images (recommender/requirements.txt, sandbox/requirements.lock)
    and pip-audit's own lock (security/pip-audit/requirements.txt);
  - an exception of security/audit-exceptions.json that has expired.
Reported, not blocking (warnings): lower npm severities, advisories that only
affect development dependencies (build and test tooling, never shipped —
Dependabot proposes their fixes), exceptions that no longer match anything.
On GitHub Actions, errors and warnings are also written to the job summary.

pip-audit runs once per lock file (it refuses a package pinned at two
versions in one run, and numpy is pinned separately by the recommender and
the sandbox); a run that fails, or that audits no package, is an error.

A finding is fixed by upgrading (lockfile update, Dependabot PR, or
regenerating a hash lock); when no fix exists yet, or the vulnerable code is
unreachable here, add a reviewed, expiring exception (CONTRIBUTING.md
"Scanner findings").

Needs npm (and network access to the npm registry) and pip-audit on PATH
(pip install --require-hashes -r security/pip-audit/requirements.txt).
Standard library only.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXCEPTIONS_FILE = ROOT / "security" / "audit-exceptions.json"
NPM_PROJECTS = ("backend", "frontend")
PIP_LOCKS = ("recommender/requirements.txt", "sandbox/requirements.lock", "security/pip-audit/requirements.txt")
BLOCKING_NPM = {"high", "critical"}
ON_GITHUB = os.environ.get("GITHUB_ACTIONS") == "true"

errors: list[str] = []
warnings: list[str] = []


def annotate(kind: str, message: str) -> None:
    (errors if kind == "error" else warnings).append(message)
    if ON_GITHUB:
        print(f"::{kind}::{message}")
    else:
        print(f"{kind.upper()}: {message}")


def load_exceptions() -> list[dict]:
    if not EXCEPTIONS_FILE.exists():
        return []
    data = json.loads(EXCEPTIONS_FILE.read_text(encoding="utf-8"))
    entries = data.get("exceptions", [])
    today = dt.date.today()
    for entry in entries:
        missing = [key for key in ("ecosystem", "id", "package", "reason", "expires") if not entry.get(key)]
        if missing:
            annotate("error", f"{EXCEPTIONS_FILE.relative_to(ROOT)}: exception {entry.get('id', '?')} lacks {', '.join(missing)}")
            continue
        entry["_used"] = False
        entry["_expired"] = dt.date.fromisoformat(entry["expires"]) < today
        if entry["_expired"]:
            annotate("error", f"exception {entry['id']} ({entry['package']}) expired on {entry['expires']}: fix it or renew it after a new review")
    return entries


def excepted(exceptions: list[dict], ecosystem: str, ids: set[str], package: str, project: str | None = None) -> bool:
    for entry in exceptions:
        if entry.get("ecosystem") != ecosystem or entry.get("_expired") or "_used" not in entry:
            continue
        if entry["id"] not in ids or entry["package"] != package:
            continue
        if project and entry.get("project") not in (None, project):
            continue
        entry["_used"] = True
        return True
    return False


def npm_advisories(project: str, omit_dev: bool) -> dict[tuple[str, str], dict]:
    """{(advisory id, package): advisory} from `npm audit --json`."""
    command = ["npm", "audit", "--json"] + (["--omit=dev"] if omit_dev else [])
    result = subprocess.run(command, cwd=ROOT / project, capture_output=True, text=True)
    try:
        report = json.loads(result.stdout or "{}")
    except json.JSONDecodeError:
        report = {"error": {"summary": result.stdout[-500:] or result.stderr[-500:]}}
    if "error" in report or "vulnerabilities" not in report:
        summary = report.get("error", {}).get("summary") or result.stderr.strip()[-500:] or "no report"
        annotate("error", f"npm audit failed in {project}/: {summary}")
        return {}
    advisories: dict[tuple[str, str], dict] = {}
    for vulnerability in report["vulnerabilities"].values():
        for via in vulnerability.get("via", []):
            if not isinstance(via, dict):
                continue  # the name of another vulnerable package it depends on
            url = via.get("url", "")
            advisory_id = url.rsplit("/", 1)[-1] if "/advisories/" in url else str(via.get("source"))
            advisories[(advisory_id, via.get("name", vulnerability["name"]))] = {
                "severity": via.get("severity", vulnerability.get("severity", "unknown")),
                "title": via.get("title", ""),
                "url": url,
                "range": via.get("range", ""),
                "fix": vulnerability.get("fixAvailable"),
            }
    return advisories


def audit_npm(exceptions: list[dict]) -> None:
    for project in NPM_PROJECTS:
        production = npm_advisories(project, omit_dev=True)
        everything = npm_advisories(project, omit_dev=False)
        for (advisory_id, package), advisory in sorted(production.items()):
            label = f"{project}: {package} {advisory['range']} — {advisory_id} ({advisory['severity']}) {advisory['title']} {advisory['url']}"
            if advisory["severity"] not in BLOCKING_NPM:
                annotate("warning", f"npm production dependency, {label}")
            elif excepted(exceptions, "npm", {advisory_id}, package, project):
                annotate("warning", f"npm production dependency, accepted exception: {label}")
            else:
                fix = " (a fix is available: npm audit fix)" if advisory["fix"] else " (no fix available yet)"
                annotate("error", f"npm production dependency, {label}{fix}")
        for key, advisory in sorted(everything.items()):
            if key in production:
                continue
            advisory_id, package = key
            annotate("warning", f"npm development dependency, {project}: {package} {advisory['range']} — {advisory_id} ({advisory['severity']}) {advisory['title']} {advisory['url']}")
        print(f"npm audit {project}/: {len(production)} advisory(ies) in production dependencies, {len(everything) - len(production)} in development-only ones")


def pip_audit(lock: str) -> list[dict] | None:
    """The audited dependencies of one lock file, or None after reporting an error."""
    command = ["pip-audit", "--strict", "--disable-pip", "--require-hashes", "--progress-spinner", "off",
               "--format", "json", "--requirement", str(ROOT / lock)]
    result = subprocess.run(command, capture_output=True, text=True)
    try:
        report = json.loads(result.stdout) if result.stdout.strip() else None
    except json.JSONDecodeError:
        report = None
    dependencies = report.get("dependencies") if isinstance(report, dict) else None
    found = any(dependency.get("vulns") for dependency in dependencies or [])
    # pip-audit exits 1 both when it finds vulnerabilities (listed in the
    # report) and when it fails: a non-zero exit without a finding is a failure.
    if not isinstance(dependencies, list) or (result.returncode != 0 and not found):
        detail = (result.stderr or result.stdout).strip()[-800:] or "no report"
        annotate("error", f"pip-audit failed on {lock} (exit {result.returncode}): {detail}")
        return None
    if not dependencies:
        annotate("error", f"pip-audit audited no package in {lock}: an empty report is not a pass")
        return None
    return dependencies


def audit_pip(exceptions: list[dict]) -> None:
    if not shutil.which("pip-audit"):
        annotate("error", "pip-audit is not on PATH (pip install --require-hashes -r security/pip-audit/requirements.txt)")
        return
    counts = []
    for lock in PIP_LOCKS:
        dependencies = pip_audit(lock)
        if dependencies is None:
            continue
        counts.append(f"{len(dependencies)} in {lock}")
        for dependency in dependencies:
            if dependency.get("skip_reason"):
                annotate("error", f"pip-audit could not audit {dependency['name']} ({lock}): {dependency['skip_reason']}")
            for vuln in dependency.get("vulns", []):
                ids = {vuln["id"], *vuln.get("aliases", [])}
                fixes = ", ".join(vuln.get("fix_versions", [])) or "none yet"
                label = f"{lock}: {dependency['name']}=={dependency['version']} — {vuln['id']} (aliases: {', '.join(vuln.get('aliases', [])) or '-'}; fixed in: {fixes})"
                if excepted(exceptions, "pip", ids, dependency["name"]):
                    annotate("warning", f"pip, accepted exception: {label}")
                else:
                    annotate("error", f"pip: {label} — regenerate the lock with a fixed version")
    print(f"pip-audit: pinned packages audited: {'; '.join(counts) or 'none'}")


def write_job_summary() -> None:
    """Errors and warnings on the run's summary page (annotations alone are easy to miss)."""
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    verdict = "FAILED" if errors else "passed"
    lines = ["## Dependency audit", "", f"**{verdict}**: {len(errors)} blocking finding(s), {len(warnings)} warning(s)."]
    for title, items in (("Blocking", errors), ("Warnings (not blocking)", warnings)):
        if items:
            lines += ["", f"### {title}", ""] + [f"- {item.replace('<', '&lt;')}" for item in items]
    with open(path, "a", encoding="utf-8") as summary:
        summary.write("\n".join(lines) + "\n")


def main() -> int:
    sys.stdout.reconfigure(line_buffering=True)
    exceptions = load_exceptions()
    audit_npm(exceptions)
    audit_pip(exceptions)
    for entry in exceptions:
        if entry.get("_used") is False and not entry.get("_expired"):
            annotate("warning", f"exception {entry['id']} ({entry['package']}) matches no current finding: remove it")
    write_job_summary()
    if errors:
        print(f"\nDependency audit FAILED: {len(errors)} blocking finding(s), {len(warnings)} warning(s).", file=sys.stderr)
        return 1
    print(f"\nDependency audit passed ({len(warnings)} warning(s)).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
