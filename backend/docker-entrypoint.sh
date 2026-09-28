#!/bin/sh
# YourExperimenThub API container entrypoint.
#
# 1. The image carries prisma/schema.prisma and the COMMITTED migration history
#    prisma/migrations/ (authored with `npm run db:migrate`, see
#    CONTRIBUTING.md "Database migrations").
# 2. A dedicated one-shot Compose service runs `prisma migrate deploy`; API
#    replicas set RUN_MIGRATIONS=false and wait for that service to complete.
#    This avoids concurrent schema writers when the API is scaled. `migrate
#    deploy` only ever applies reviewed SQL files — no diffing against the live
#    database, no implicit drop+add for renames, no surprise "destructive
#    change" refusal at boot.
# 3. START_SERVER=false exits after the schema step for the one-shot service.
#    Otherwise exec node so it receives SIGTERM directly.
# 4. Any arguments replace all of the above, e.g.
#    `docker compose run --rm migrate prisma migrate status`.

set -eu

export PATH="/app/node_modules/.bin:$PATH"
migrations_dir=prisma/migrations

if [ "$#" -gt 0 ]; then
  exec "$@"
fi

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  if ! ls "$migrations_dir"/*/migration.sql >/dev/null 2>&1; then
    echo "[entrypoint] ERROR: no migrations found in $migrations_dir; the image was built without the committed history." >&2
    exit 1
  fi
  echo "[entrypoint] RUN_MIGRATIONS=true -> prisma migrate deploy"
  prisma migrate deploy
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
