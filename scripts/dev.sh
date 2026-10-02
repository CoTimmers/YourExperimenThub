#!/usr/bin/env bash

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
venv_dir="${RECOMMENDER_VENV:-$repo_root/recommender/.venv}"

required_files=(
  "$repo_root/backend/.env"
  "$repo_root/backend/node_modules/.bin/tsx"
  "$repo_root/frontend/node_modules/.bin/vite"
  "$venv_dir/bin/python"
)

for required_file in "${required_files[@]}"; do
  if [[ ! -e "$required_file" ]]; then
    echo "Development setup is incomplete. Run ./scripts/setup-dev.sh first." >&2
    exit 1
  fi
done

# The development PostgreSQL (docker-compose.dev.yml): start it if needed, then
# apply migrations committed since the last run (a no-op when up to date;
# scripts/db-deploy.sh explains how to recreate a database from before the
# 2026-09-29 migration-history reset).
if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "Docker is required for the development database (docker-compose.dev.yml); start Docker and retry." >&2
  exit 1
fi
if ! compose_output="$(docker compose --project-name yourexperimenthub-dev -f "$repo_root/docker-compose.dev.yml" up -d --wait postgres 2>&1)"; then
  echo "$compose_output" >&2
  echo "The development database did not start; inspect it with: docker logs yeh-dev-postgres" >&2
  exit 1
fi
if ! bash "$repo_root/scripts/db-deploy.sh"; then
  exit 1
fi

# WSL delivers no file-change events for Windows drives (/mnt/c/...): the
# backend's `tsx watch` would never reload there, so it polls (the frontend's
# Vite config does the same on its own).
if [[ "$repo_root" == /mnt/* ]] && grep -qi microsoft /proc/version 2>/dev/null; then
  export CHOKIDAR_USEPOLLING="${CHOKIDAR_USEPOLLING:-1}"
  # Polling a Windows drive is costly: once a second is plenty for a reload.
  export CHOKIDAR_INTERVAL="${CHOKIDAR_INTERVAL:-1000}"
fi
pids=()
names=()

cleanup() {
  local pid
  trap - EXIT
  for pid in "${pids[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${pids[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

(
  cd "$repo_root/recommender"
  exec "$venv_dir/bin/python" main.py
) &
pids+=("$!")
names+=("recommender")

# Optional: the Python-project executor, when a Docker daemon is reachable and
# DEV_EXECUTOR=1. Development only: sandboxes run under runc (no gVisor on
# Docker Desktop), which the executor accepts solely because
# EXECUTOR_ALLOW_INSECURE_RUNTIME=true is set here. The first start builds the
# sandbox base image (a few minutes); /readyz reports when it is usable.
# Environment builds need the egress proxy: start it once with
#   docker network create --internal yeh_build
#   docker run -d --name egress-proxy --label yeh.role=egress-proxy --network yeh_build --restart unless-stopped \
#     $(docker build -q infra/egress-proxy) && docker network connect bridge egress-proxy
# The backend reaches it through EXECUTOR_URL/EXECUTOR_TOKEN: this script
# passes the local executor's address and token to the backend unless the
# shell or backend/.env sets a non-empty EXECUTOR_URL.
executor_enabled=false
if [[ "${DEV_EXECUTOR:-0}" == "1" ]]; then
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    executor_enabled=true
    (
      cd "$repo_root/executor"
      exec env \
        HOST=127.0.0.1 \
        PORT="${EXECUTOR_PORT:-7020}" \
        EXECUTOR_TOKEN="${EXECUTOR_TOKEN:-dev-executor-token-dev-executor-token-0000}" \
        SANDBOX_RUNTIME="${SANDBOX_RUNTIME:-runc}" \
        EXECUTOR_ALLOW_INSECURE_RUNTIME="${EXECUTOR_ALLOW_INSECURE_RUNTIME:-true}" \
        EXECUTOR_SANDBOX_DIR="$repo_root/sandbox" \
        EXECUTOR_SCRATCH_DIR="${EXECUTOR_SCRATCH_DIR:-${TMPDIR:-/tmp}/yeh-executor-scratch}" \
        BUILD_NETWORK="${BUILD_NETWORK:-yeh_build}" \
        BUILD_PROXY_URL="${BUILD_PROXY_URL:-http://egress-proxy:3128}" \
        "$venv_dir/bin/python" main.py
    ) &
    pids+=("$!")
    names+=("executor")
  else
    echo "DEV_EXECUTOR=1 but no Docker daemon is reachable; starting without the executor." >&2
  fi
fi

# NODE_ENV defaults to production in the backend (fail closed: strong
# JWT_SECRET required, researcher sign-up closed, Secure cookies). This script
# is the development launcher, so it says so explicitly (backend/.env from
# backend/.env.example sets the same value).
# Video uploads are off unless enabled (VIDEO_UPLOADS_ENABLED); development
# accepts them unless the shell or backend/.env (an older copy may not name
# it) says otherwise.
backend_env=(NODE_ENV="${NODE_ENV:-development}")
if [[ -z "${VIDEO_UPLOADS_ENABLED:-}" ]] && ! grep -qE '^[[:space:]]*VIDEO_UPLOADS_ENABLED[[:space:]]*=' "$repo_root/backend/.env"; then
  backend_env+=(VIDEO_UPLOADS_ENABLED=true)
fi
if [[ "$executor_enabled" == true && -z "${EXECUTOR_URL:-}" ]] \
  && ! grep -qE '^[[:space:]]*EXECUTOR_URL[[:space:]]*=[[:space:]]*[^[:space:]#]' "$repo_root/backend/.env"; then
  backend_env+=(
    EXECUTOR_URL="http://127.0.0.1:${EXECUTOR_PORT:-7020}"
    EXECUTOR_TOKEN="${EXECUTOR_TOKEN:-dev-executor-token-dev-executor-token-0000}"
  )
fi
(
  cd "$repo_root/backend"
  exec env "${backend_env[@]}" node_modules/.bin/tsx watch src/server.ts
) &
pids+=("$!")
names+=("backend")

(
  cd "$repo_root/frontend"
  exec node_modules/.bin/vite
) &
pids+=("$!")
names+=("frontend")

if [[ "$executor_enabled" == true ]]; then
  echo "Starting recommender :7010, executor :${EXECUTOR_PORT:-7020} (runc, development only), API :3001, and web app :5173"
else
  echo "Starting recommender :7010, API :3001, and web app :5173 (DEV_EXECUTOR=1 also starts the Python-project executor)"
fi
echo "Press Ctrl+C to stop all services."

while true; do
  for index in "${!pids[@]}"; do
    pid="${pids[$index]}"
    if ! kill -0 "$pid" 2>/dev/null; then
      if wait "$pid"; then
        status=0
      else
        status=$?
      fi
      echo "${names[$index]} stopped (exit $status); stopping the other services." >&2
      exit "$status"
    fi
  done
  sleep 1
done
