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

(
  cd "$repo_root/backend"
  exec node_modules/.bin/tsx watch src/server.ts
) &
pids+=("$!")
names+=("backend")

(
  cd "$repo_root/frontend"
  exec node_modules/.bin/vite
) &
pids+=("$!")
names+=("frontend")

echo "Starting recommender :7010, API :3001, and web app :5173"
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
