#!/bin/sh
# YourExperimenThub API container entrypoint.
#
# 1. Derive prisma/schema.postgres.prisma from the dev (SQLite) schema —
#    Prisma providers are static literals, so the provider is swapped by sed.
#    The models are otherwise identical (the schema deliberately avoids
#    enums/arrays for exactly this portability — see ARCHITECTURE.md).
# 2. A dedicated one-shot Compose service runs `prisma db push`; API replicas
#    set RUN_MIGRATIONS=false and wait for that service to complete. This avoids
#    concurrent schema writers when the API is scaled. `db push` intentionally
#    has no --accept-data-loss flag, so potentially destructive changes fail.
# 3. START_SERVER=false exits after schema sync for the one-shot service.
#    Otherwise exec node so it receives SIGTERM directly.

set -eu

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  runtime_schema=/tmp/schema.postgres.prisma
  sed 's/provider *= *"sqlite"/provider = "postgresql"/' prisma/schema.prisma > "$runtime_schema"
  echo "[entrypoint] RUN_MIGRATIONS=true -> prisma db push ($runtime_schema)"
  ./node_modules/.bin/prisma db push --schema="$runtime_schema" --skip-generate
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
