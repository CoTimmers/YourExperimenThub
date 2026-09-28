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

for command_name in node npm python3 docker; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name" >&2
    exit 1
  fi
done

# The development database is PostgreSQL in a container (docker-compose.dev.yml).
if ! docker info >/dev/null 2>&1; then
  echo "The Docker daemon is not reachable; start Docker (the development database runs in a container)." >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 ('docker compose') is required." >&2
  exit 1
fi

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
  # Setups from before the PostgreSQL switch still point at a SQLite file.
  if grep -Eq '^[[:space:]]*DATABASE_URL=["'"'"']?file:' "$repo_root/backend/.env"; then
    dev_database_url="$(grep -E '^DATABASE_URL=' "$repo_root/backend/.env.example" | head -n 1)"
    sed -i.bak "s#^[[:space:]]*DATABASE_URL=.*#${dev_database_url}#" "$repo_root/backend/.env"
    rm -f "$repo_root/backend/.env.bak"
    echo "Replaced the former SQLite DATABASE_URL in backend/.env with the development PostgreSQL URL."
  fi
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

echo "Starting the development PostgreSQL (docker-compose.dev.yml, 127.0.0.1:${DEV_POSTGRES_PORT:-55432})…"
if ! docker compose --project-name yourexperimenthub-dev -f "$repo_root/docker-compose.dev.yml" up -d --wait postgres; then
  echo "The development database did not start. Is port ${DEV_POSTGRES_PORT:-55432} taken? Set DEV_POSTGRES_PORT" >&2
  echo "(and the port in backend/.env DATABASE_URL), or inspect: docker logs yeh-dev-postgres" >&2
  exit 1
fi

echo "Applying database migrations…"
npm --prefix "$repo_root/backend" run db:generate
npm --prefix "$repo_root/backend" run db:deploy
for legacy_db in "$repo_root"/backend/prisma/*.db "$repo_root"/backend/*.db; do
  if [[ -f "$legacy_db" ]]; then
    echo "Note: ${legacy_db#"$repo_root"/} (the former SQLite database) is no longer used; delete it once you no longer need its data."
  fi
done

if [[ "$seed_demo" == true ]]; then
  if ! command -v ffmpeg >/dev/null 2>&1; then
    echo "--seed requires ffmpeg on PATH so it can generate sample videos." >&2
    exit 1
  fi
  npm --prefix "$repo_root/backend" run seed
fi

echo
echo "Setup complete. Start all services with ./scripts/dev.sh"
