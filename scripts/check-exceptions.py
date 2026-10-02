#!/usr/bin/env python3
"""Reviewed scanner exceptions stay reviewed (CONTRIBUTING.md "Scanner findings").

    python3 scripts/check-exceptions.py     # part of scripts/lint.sh

Fails (exit 1, one line per problem) unless:

- every entry of security/trivyignore.yaml has an `id`, a `statement`, an
  `expired_at` date (YYYY-MM-DD) at most 90 days after today, and is scoped
  to what it concerns with `paths` or `purls` (an unscoped entry would
  silence the finding in every image);
- every entry of security/audit-exceptions.json has its ecosystem (npm or
  pip), id, package, reason and an `expires` date at most 90 days after
  today.

An entry that has already expired is only listed here: the scans deal with
it (scripts/audit-deps.py fails on it; Trivy stops ignoring it, so the image
scan fails again while the finding exists).

Standard library only; trivyignore.yaml is read line by line in the shape
its header documents. Tests: scripts/test_policy_checks.py.
"""

from __future__ import annotations

import datetime as dt
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TRIVYIGNORE = "security/trivyignore.yaml"
AUDIT_EXCEPTIONS = "security/audit-exceptions.json"
MAX_DAYS = 90


def strip_comment(line: str) -> str:
    return re.split(r"(?:^|\s)#", line, maxsplit=1)[0]


def unquote(value: str) -> str:
    return value.strip().strip("'\"")


def parse_date(value: str) -> dt.date | None:
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value or ""):
        return None
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        return None


def trivy_entries(text: str) -> list[dict]:
    """The list entries of every section (vulnerabilities, misconfigurations, …)."""
    entries: list[dict] = []
    current: dict | None = None
    last_key = None
    for number, raw in enumerate(text.splitlines(), start=1):
        code = strip_comment(raw).rstrip()
        if not code.strip():
            continue
        if not code[0].isspace() and not code.startswith("-"):
            current = None  # a top-level key: a new section
            continue
        match = re.match(r"^\s*-\s+id:\s*(.*)$", code)
        if match:
            current = {"line": number, "id": unquote(match.group(1))}
            entries.append(current)
            last_key = "id"
            continue
        if current is None:
            continue
        match = re.match(r"^\s+([a-z_]+):\s*(.*)$", code)
        if match:
            last_key = match.group(1)
            current[last_key] = unquote(match.group(2))
            continue
        match = re.match(r"^\s+-\s+(.*)$", code)
        if match and last_key in ("paths", "purls"):
            current[last_key] = f"{current.get(last_key, '')} {unquote(match.group(1))}".strip()
    return entries


def check_trivyignore(text: str, today: dt.date, problems: list[str], expired: list[str]) -> int:
    entries = trivy_entries(text)
    limit = today + dt.timedelta(days=MAX_DAYS)
    for entry in entries:
        where = f"{TRIVYIGNORE}:{entry['line']}: {entry['id'] or '(no id)'}"
        if not entry["id"]:
            problems.append(f"{where}: no id")
        if not entry.get("statement"):
            problems.append(f"{where}: no `statement` (why it is acceptable, what would change that)")
        if not any(entry.get(key, "") not in ("", "[]") for key in ("paths", "purls")):
            problems.append(f"{where}: not scoped — add `paths` (the file in the image) or `purls` (the package), or it applies to every image")
        expires = parse_date(entry.get("expired_at", ""))
        if expires is None:
            problems.append(f"{where}: `expired_at` missing or not YYYY-MM-DD (an entry without it never expires)")
        elif expires > limit:
            problems.append(f"{where}: `expired_at` {expires} is more than {MAX_DAYS} days ahead (at most {limit})")
        elif expires < today:
            expired.append(f"{where} expired on {expires}")
    return len(entries)


def check_audit_exceptions(text: str, today: dt.date, problems: list[str], expired: list[str]) -> int:
    try:
        entries = json.loads(text).get("exceptions", [])
    except (json.JSONDecodeError, AttributeError) as error:
        problems.append(f"{AUDIT_EXCEPTIONS}: not a JSON object with an `exceptions` list ({error})")
        return 0
    if not isinstance(entries, list):
        problems.append(f"{AUDIT_EXCEPTIONS}: `exceptions` is not a list")
        return 0
    limit = today + dt.timedelta(days=MAX_DAYS)
    for index, entry in enumerate(entries):
        if not isinstance(entry, dict):
            problems.append(f"{AUDIT_EXCEPTIONS}: exception #{index + 1} is not an object")
            continue
        where = f"{AUDIT_EXCEPTIONS}: {entry.get('id') or f'exception #{index + 1}'}"
        missing = [key for key in ("ecosystem", "id", "package", "reason", "expires") if not entry.get(key)]
        if missing:
            problems.append(f"{where}: lacks {', '.join(missing)}")
        if entry.get("ecosystem") and entry["ecosystem"] not in ("npm", "pip"):
            problems.append(f"{where}: ecosystem must be npm or pip")
        expires = parse_date(str(entry.get("expires", "")))
        if entry.get("expires") and expires is None:
            problems.append(f"{where}: `expires` is not YYYY-MM-DD")
        elif expires and expires > limit:
            problems.append(f"{where}: `expires` {expires} is more than {MAX_DAYS} days ahead (at most {limit})")
        elif expires and expires < today:
            expired.append(f"{where} expired on {expires}")
    return len(entries)


def main() -> int:
    today = dt.date.today()
    problems: list[str] = []
    expired: list[str] = []
    trivy_count = check_trivyignore((ROOT / TRIVYIGNORE).read_text(encoding="utf-8"), today, problems, expired)
    audit_file = ROOT / AUDIT_EXCEPTIONS
    audit_count = check_audit_exceptions(audit_file.read_text(encoding="utf-8"), today, problems, expired) if audit_file.exists() else 0
    for line in expired:
        print(f"note: {line} — the scan fails on it until it is fixed or re-reviewed")
    if problems:
        print("Scanner exceptions that are not reviewable (CONTRIBUTING.md \"Scanner findings\"):", file=sys.stderr)
        for line in problems:
            print(f"  {line}", file=sys.stderr)
        return 1
    print(f"exceptions: {trivy_count} image-scan and {audit_count} dependency-audit entries, each justified, scoped and expiring within {MAX_DAYS} days.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
