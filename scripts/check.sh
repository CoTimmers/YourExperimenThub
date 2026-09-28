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
npm --prefix "$repo_root/backend" test
npm --prefix "$repo_root/backend" run typecheck
npm --prefix "$repo_root/backend" run build

echo "Checking frontend…"
npm --prefix "$repo_root/frontend" run lint
npm --prefix "$repo_root/frontend" test
npm --prefix "$repo_root/frontend" run build

echo "Checking recommender…"
"$python_bin" -m unittest discover -s "$repo_root/recommender" -p 'test_*.py' -v

if command -v docker >/dev/null 2>&1; then
  echo "Validating Docker Compose configuration…"
  env \
    JWT_SECRET=12345678901234567890123456789012 \
    POSTGRES_PASSWORD=validation-only \
    docker compose --project-directory "$repo_root" config --quiet
else
  echo "Docker is not installed; skipping Compose validation."
fi

echo "All available checks passed."
