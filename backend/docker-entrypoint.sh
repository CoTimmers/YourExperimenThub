#!/bin/sh
# YourExperimenThub API container entrypoint.
#
# 1. The image carries prisma/postgres/schema.prisma (derived at build time
#    from the dev SQLite schema — Prisma providers are static literals, so the
#    provider is swapped by sed) next to the COMMITTED migration history
#    prisma/postgres/migrations/ (authored with scripts/postgres-migration.sh).
# 2. A dedicated one-shot Compose service runs `prisma migrate deploy`; API
#    replicas set RUN_MIGRATIONS=false and wait for that service to complete.
#    This avoids concurrent schema writers when the API is scaled. `migrate
#    deploy` only ever applies reviewed SQL files — no diffing against the live
#    database, no implicit drop+add for renames, no surprise "destructive
#    change" refusal at boot.
# 3. START_SERVER=false exits after the schema step for the one-shot service.
#    Otherwise exec node so it receives SIGTERM directly.
# 4. Any arguments replace all of the above (`docker compose run --rm migrate
#    prisma migrate status`, or the one-time baseline for a database created
#    by the former `prisma db push` flow:
#    `docker compose run --rm migrate prisma migrate resolve --applied <migration_dir_name>`).

set -eu

export PATH="/app/node_modules/.bin:$PATH"
postgres_schema=prisma/postgres/schema.prisma
migrations_dir=prisma/postgres/migrations

if [ "$#" -gt 0 ]; then
  case "$1:${2:-}" in
    # Subcommands that take a schema get the baked Postgres one appended.
    prisma:migrate|prisma:db|prisma:validate)
      shift
      exec prisma "$@" --schema="$postgres_schema"
      ;;
    *)
      exec "$@"
      ;;
  esac
fi

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  if ! ls "$migrations_dir"/*/migration.sql >/dev/null 2>&1; then
    echo "[entrypoint] ERROR: no Postgres migrations found in $migrations_dir." >&2
    echo "[entrypoint] Generate the history with scripts/postgres-migration.sh <name> and rebuild the image." >&2
    exit 1
  fi
  echo "[entrypoint] RUN_MIGRATIONS=true -> prisma migrate deploy ($postgres_schema)"
  prisma migrate deploy --schema="$postgres_schema"
else
  echo "[entrypoint] RUN_MIGRATIONS!=true -> skipping schema sync"
fi

if [ "${START_SERVER:-true}" != "true" ]; then
  echo "[entrypoint] START_SERVER!=true -> schema task complete"
  exit 0
fi

# The uploads dir is normally a mounted volume pre-created by the image; cover
# bind-mount/first-run edge cases so /readyz's writability check can pass.
mkdir -p "${UPLOAD_DIR:-/app/uploads}" 2>/dev/null || true

exec node dist/server.js
