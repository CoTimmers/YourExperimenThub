#!/usr/bin/env bash
# Applies the committed migrations (backend/prisma/migrations/) to the database
# of backend/.env with `prisma migrate deploy`; scripts/setup-dev.sh and
# scripts/dev.sh run it. Quiet on success unless --verbose.
#
# The migration history was reset on 2026-09-29 (CONTRIBUTING.md "Database
# migrations"). A database created before the reset holds objects the single
# init migration creates again, and no migration upgrades it: Prisma refuses a
# non-empty schema without a history (P3005), or the init migration fails on
# the existing objects (P3018) and is then recorded as failed (P3009 on every
# later run). Those cases end with the reset command, not Prisma's raw error.
#
# Usage: bash scripts/db-deploy.sh [--verbose]
# Exit status: 0 applied or up to date, 1 failed.

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
verbose=false
case "${1:-}" in
  "") ;;
  --verbose) verbose=true ;;
  *)
    echo "Usage: bash scripts/db-deploy.sh [--verbose]" >&2
    exit 2
    ;;
esac

migrations_dir="$repo_root/backend/prisma/migrations"
init_migration=""
for dir in "$migrations_dir"/*_init/; do
  if [[ -d $dir ]]; then
    init_migration="$(basename "$dir")"
    break
  fi
done
[[ -n $init_migration ]] || { echo "db-deploy: no *_init migration in $migrations_dir" >&2; exit 1; }

output="$(mktemp)"
trap 'rm -f "$output"' EXIT

if npm --prefix "$repo_root/backend" run --silent db:deploy >"$output" 2>&1; then
  if [[ $verbose == true ]]; then cat "$output"; fi
  exit 0
fi

if grep -Eq 'P3005|not found locally' "$output" \
  || { grep -Eq 'P3009|P3018' "$output" && grep -Fq "$init_migration" "$output"; }; then
  cat >&2 <<EOF
The database of backend/.env (DATABASE_URL) was created before the migration
history was reset on 2026-09-29 and cannot be migrated (CONTRIBUTING.md
"Database migrations"). Recreate it; this deletes its data. From the
repository root:

  docker compose --project-name yourexperimenthub-dev -f docker-compose.dev.yml down -v
  ./scripts/setup-dev.sh            # add --seed for the demo data

If DATABASE_URL points at another PostgreSQL server, drop and recreate that
database instead.
EOF
  exit 1
fi

cat "$output" >&2
cat >&2 <<'EOF'

Applying migrations failed (Prisma output above). If the development database
drifted from backend/prisma/migrations, reset it (deletes its data):
  cd backend && npx --no-install prisma migrate reset
EOF
exit 1
