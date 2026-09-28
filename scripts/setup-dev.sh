#!/usr/bin/env bash

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
seed_demo=false

case "${1:-}" in
  "") ;;
  --seed) seed_demo=true ;;
  *)
    echo "Usage: ./scripts/setup-dev.sh [--seed]" >&2
    exit 2
    ;;
esac

for command_name in node npm python3; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name" >&2
    exit 1
  fi
done

node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 20 || (major === 20 && minor < 19)) {
    console.error(`Node.js 20.19+ is required; found ${process.versions.node}`);
    process.exit(1);
  }
'

python3 -c '
import sys
if sys.version_info < (3, 10):
    raise SystemExit(f"Python 3.10+ is required; found {sys.version.split()[0]}")
'

if [[ ! -f "$repo_root/backend/.env" ]]; then
  cp "$repo_root/backend/.env.example" "$repo_root/backend/.env"
  echo "Created backend/.env from the development template."
else
  echo "Keeping existing backend/.env."
fi

echo "Installing backend dependencies…"
npm --prefix "$repo_root/backend" ci

echo "Installing frontend dependencies…"
npm --prefix "$repo_root/frontend" ci

venv_dir="${RECOMMENDER_VENV:-$repo_root/recommender/.venv}"
if [[ ! -x "$venv_dir/bin/python" ]]; then
  echo "Creating Python virtual environment…"
  python3 -m venv "$venv_dir"
fi

echo "Installing recommender dependencies…"
"$venv_dir/bin/python" -m pip install --require-hashes -r "$repo_root/recommender/requirements.txt"
if ! "$venv_dir/bin/python" -c 'import numpy' >/dev/null 2>&1; then
  echo "The existing recommender virtual environment is incompatible with this machine." >&2
  echo "Remove $venv_dir and rerun this script." >&2
  exit 1
fi

echo "Preparing the local SQLite database…"
npm --prefix "$repo_root/backend" run db:generate
npm --prefix "$repo_root/backend" run db:push

if [[ "$seed_demo" == true ]]; then
  if ! command -v ffmpeg >/dev/null 2>&1; then
    echo "--seed requires ffmpeg on PATH so it can generate sample videos." >&2
    exit 1
  fi
  npm --prefix "$repo_root/backend" run seed
fi

echo
echo "Setup complete. Start all services with ./scripts/dev.sh"
