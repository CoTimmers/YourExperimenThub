#!/usr/bin/env bash

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
venv_dir="${RECOMMENDER_VENV:-$repo_root/recommender/.venv}"
python_bin="$venv_dir/bin/python"

if [[ ! -x "$python_bin" ]]; then
  echo "Missing recommender virtual environment. Run ./scripts/setup-dev.sh first." >&2
  exit 1
fi

echo "Checking backend…"
# The tests run on PostgreSQL: TEST_DATABASE_URL when set, otherwise the
# harness starts (or reuses) the disposable yeh-test-postgres container.
npm --prefix "$repo_root/backend" test
npm --prefix "$repo_root/backend" run typecheck
npm --prefix "$repo_root/backend" run build
# Schema changes must come with a migration (throwaway shadow database).
if [[ -n "${SHADOW_DATABASE_URL:-}" ]] || { command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; }; then
  npm --prefix "$repo_root/backend" run db:check
else
  echo "Skipping db:check: it needs Docker or SHADOW_DATABASE_URL."
fi

echo "Checking frontend…"
npm --prefix "$repo_root/frontend" run lint
npm --prefix "$repo_root/frontend" test
npm --prefix "$repo_root/frontend" run build

echo "Checking recommender…"
"$python_bin" -m unittest discover -s "$repo_root/recommender" -p 'test_*.py' -v

# Sandbox agent + yeh SDK + build script, executor (fake docker driver) and
# the build egress proxy: all standard library, no Docker needed.
echo "Checking sandbox (agent, yeh SDK, build script)…"
"$python_bin" -m unittest discover -s "$repo_root/sandbox" -p 'test_*.py' -v

echo "Checking executor…"
"$python_bin" -m unittest discover -s "$repo_root/executor" -p 'test_*.py' -v

echo "Checking egress proxy…"
"$python_bin" -m unittest discover -s "$repo_root/infra/egress-proxy" -p 'test_*.py' -v

if command -v docker >/dev/null 2>&1; then
  echo "Validating Docker Compose configuration (development database)…"
  docker compose --project-directory "$repo_root" -f "$repo_root/docker-compose.dev.yml" config --quiet
  echo "Validating Docker Compose configuration (default stack)…"
  env \
    JWT_SECRET=12345678901234567890123456789012 \
    POSTGRES_PASSWORD=validation-only \
    docker compose --project-directory "$repo_root" config --quiet
  echo "Validating Docker Compose configuration (with the executor overlay)…"
  env \
    JWT_SECRET=12345678901234567890123456789012 \
    POSTGRES_PASSWORD=validation-only \
    EXECUTOR_TOKEN=12345678901234567890123456789012 \
    DOCKER_GID=0 \
    docker compose --project-directory "$repo_root" \
      -f "$repo_root/docker-compose.yml" -f "$repo_root/docker-compose.executor.yml" config --quiet
  # Real-daemon integration suite (builds the sandbox base image, runs real
  # sandboxes and a tiny environment build). Opt in with EXECUTOR_INTEGRATION=1;
  # without gVisor on this machine add SANDBOX_RUNTIME=runc
  # EXECUTOR_ALLOW_INSECURE_RUNTIME=true.
  if [[ "${EXECUTOR_INTEGRATION:-0}" == "1" ]]; then
    echo "Running the executor integration suite against the Docker daemon…"
    (cd "$repo_root/executor" && "$python_bin" -m unittest test_integration -v)
  else
    echo "Skipping the executor integration suite (set EXECUTOR_INTEGRATION=1 to run it)."
  fi
else
  echo "Docker is not installed; skipping Compose validation."
fi

echo "All available checks passed."
