#!/usr/bin/env bash
# Static checks of the repository's automation — CI's `lint` job, and part of
# ./scripts/check.sh:
#
#   1. pin policy (scripts/check-pins.py): actions by commit SHA, images by
#      digest, lockfile-only installs, Dependabot coverage; the scanner
#      exceptions are justified, scoped and expire within 90 days
#      (scripts/check-exceptions.py); both checkers' tests, and the frontend
#      nginx's CSP per optional Google service (scripts/test_nginx_csp.py);
#   2. every shell script: `bash -n`/`sh -n`, then ShellCheck (`-x`, all
#      severities);
#   3. the Node scripts under scripts/: `node --check`;
#   4. the GitHub workflows: actionlint (which also runs ShellCheck on every
#      `run:` block);
#   5. the Compose files, alone and with each overlay: `docker compose config`.
#
#   scripts/lint.sh               # skips a missing tool (says so)
#   LINT_STRICT=1 scripts/lint.sh # CI: a missing tool is a failure
#
# Tools: python3, node, git; Bash 4+ for Linux backup-script syntax checks;
# ShellCheck and actionlint at the versions CI uses
# (scripts/ci-tools.sh install ~/.local/bin shellcheck actionlint); docker
# with Compose v2 for step 5.

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
strict="${LINT_STRICT:-0}"
skipped=()

missing_tool() {
  if [[ $strict == 1 ]]; then
    echo "lint: $1 is required (LINT_STRICT=1): $2" >&2
    exit 1
  fi
  echo "lint: $1 is not installed; skipping $2."
  skipped+=("$1")
}

echo "Checking pins and scanner exceptions…"
python3 scripts/check-pins.py
python3 scripts/check-exceptions.py
if ! tests="$(PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts -p 'test_*.py' 2>&1)"; then
  echo "$tests" >&2
  exit 1
fi
echo "checker tests: $(grep -m 1 '^Ran ' <<<"$tests"), OK"

echo "Checking shell scripts…"
if ((BASH_VERSINFO[0] < 4)); then
  missing_tool "Bash 4+" "Bash syntax checks (the Linux backup scripts use coproc); ShellCheck still checks them when installed"
fi
# Tracked and new (not ignored) files, so a script is linted before its first commit.
shell_scripts=()
# macOS ships Bash 3.2, which has no mapfile. NUL-delimited paths also keep
# names containing whitespace intact.
while IFS= read -r -d '' script; do
  shell_scripts+=("$script")
done < <(git ls-files --cached --others --exclude-standard -z '*.sh' '*.envsh')
for script in "${shell_scripts[@]}"; do
  case "$(head -n 1 "$script")" in
    *bash*)
      if ((BASH_VERSINFO[0] >= 4)); then "$BASH" -n "$script"; fi
      ;;
    *) sh -n "$script" ;;
  esac
done
if command -v shellcheck >/dev/null 2>&1; then
  shellcheck --version | sed -n 's/^version: /shellcheck /p'
  shellcheck -x "${shell_scripts[@]}"
else
  missing_tool shellcheck "ShellCheck of ${#shell_scripts[@]} scripts"
fi

echo "Checking Node scripts…"
for script in scripts/*.mjs; do node --check "$script"; done

echo "Checking GitHub workflows…"
if command -v actionlint >/dev/null 2>&1; then
  echo "actionlint $(actionlint -version | head -n 1)"
  actionlint -no-color
else
  missing_tool actionlint "the workflow lint"
fi

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  echo "Validating Docker Compose configurations…"
  # Each configuration gets only the variables it requires, so a base stack
  # that suddenly needs an overlay's variable fails here (--env-file
  # /dev/null: a developer's .env is not read).
  base=(JWT_SECRET=12345678901234567890123456789012 DATA_KEY_SECRET=abcdefghijklmnopqrstuvwxyz012345 POSTGRES_PASSWORD=validation-only)
  executor=(EXECUTOR_TOKEN=12345678901234567890123456789012 DOCKER_GID=0)
  tls=(PUBLIC_HOSTNAME=yeh.example.org ACME_EMAIL=ops@example.org)
  validate() { # label, then VAR=value… -- compose arguments
    local label=$1 compose_env=(env -u COMPOSE_FILE -u COMPOSE_PROFILES)
    shift
    while [[ $1 != -- ]]; do compose_env+=("$1"); shift; done
    shift
    "${compose_env[@]}" \
      docker compose --project-directory "$repo_root" --env-file /dev/null "$@" config --quiet
    echo "  $label: valid"
  }
  validate "development database" -- -f docker-compose.dev.yml
  validate "default stack" "${base[@]}" -- -f docker-compose.yml
  validate "with the executor overlay" "${base[@]}" "${executor[@]}" -- \
    -f docker-compose.yml -f docker-compose.executor.yml
  validate "with the TLS overlay" "${base[@]}" "${tls[@]}" -- \
    -f docker-compose.yml -f docker-compose.tls.yml
  validate "with the executor and TLS overlays" "${base[@]}" "${executor[@]}" "${tls[@]}" -- \
    -f docker-compose.yml -f docker-compose.executor.yml -f docker-compose.tls.yml
else
  missing_tool "docker compose" "the Compose validation"
fi

if ((${#skipped[@]})); then
  echo "Static checks passed (skipped: ${skipped[*]})."
else
  echo "Static checks passed."
fi
