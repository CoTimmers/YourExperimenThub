#!/usr/bin/env bash
# Fails when backend/prisma/schema.prisma has changes that no migration in
# backend/prisma/migrations/ covers. CI runs it; run it before committing a
# schema change:
#
#   npm --prefix backend run db:check        (same as: bash scripts/db-check.sh)
#
# Prisma replays the committed migration history on a *shadow* database and
# diffs the result against the schema (`prisma migrate diff --exit-code`).
# SHADOW_DATABASE_URL names an EMPTY PostgreSQL database that Prisma may wipe;
# when it is unset, a throwaway container of the stack's pinned PostgreSQL
# image (the `image:` of docker-compose.yml's postgres service, or
# SHADOW_POSTGRES_IMAGE) is started on a random loopback port and removed on
# exit. Never touches any other database.
#
# Fixing a failure: npm --prefix backend run db:migrate -- --name <change>,
# review the generated SQL, commit it together with the schema change
# (CONTRIBUTING.md "Database migrations").
#
# Exit status: 0 covered, 1 uncovered changes or error.

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
backend_dir="$repo_root/backend"
prisma_bin="${PRISMA_BIN:-$backend_dir/node_modules/.bin/prisma}"
# The production image, pinned by digest in one place (docker-compose.yml).
compose_postgres_image="$(sed -n 's/^[[:space:]]*image:[[:space:]]*\(postgres:[^[:space:]#]*\).*/\1/p' "$repo_root/docker-compose.yml" | head -n 1)"
shadow_image="${SHADOW_POSTGRES_IMAGE:-$compose_postgres_image}"

die() {
  echo "db:check: $*" >&2
  exit 1
}

[[ -n $shadow_image ]] || die "no postgres image in docker-compose.yml; set SHADOW_POSTGRES_IMAGE"
[[ -x $prisma_bin ]] || die "Prisma CLI not found at $prisma_bin — run: npm --prefix backend ci"

shadow_container=""
cleanup() {
  if [[ -n $shadow_container ]]; then
    docker rm -f "$shadow_container" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [[ -n ${SHADOW_DATABASE_URL:-} ]]; then
  shadow_url="$SHADOW_DATABASE_URL"
else
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    die "Docker is required for the throwaway shadow database (or set SHADOW_DATABASE_URL to an empty PostgreSQL database)"
  fi
  shadow_container="yeh-db-check-shadow-$$-$RANDOM"
  docker run -d --rm --name "$shadow_container" \
    --label com.yourexperimenthub.purpose=db-check-shadow \
    -e POSTGRES_USER=shadow -e POSTGRES_PASSWORD=shadow -e POSTGRES_DB=shadow \
    --tmpfs /var/lib/postgresql/data \
    -p 127.0.0.1::5432 "$shadow_image" >/dev/null
  shadow_port="$(docker port "$shadow_container" 5432/tcp | head -n 1 | sed 's/.*://')"
  [[ -n $shadow_port ]] || die "could not determine the shadow database port"
  shadow_url="postgresql://shadow:shadow@127.0.0.1:${shadow_port}/shadow"
  # -h 127.0.0.1 on purpose: the image's init phase runs a socket-only
  # temporary server that would satisfy a socket pg_isready too early.
  ready=false
  for _ in $(seq 1 60); do
    if docker exec "$shadow_container" pg_isready -q -h 127.0.0.1 -U shadow -d shadow 2>/dev/null; then
      ready=true
      break
    fi
    sleep 1
  done
  [[ $ready == true ]] || die "the shadow database did not become ready"
fi

diff_output="$(mktemp)"
trap 'rm -f "$diff_output"; cleanup' EXIT

set +e
(
  cd "$backend_dir"
  # The datamodel diff never connects to DATABASE_URL; a placeholder keeps the
  # schema's env("DATABASE_URL") resolvable when backend/.env is absent.
  DATABASE_URL="${DATABASE_URL:-postgresql://unused:unused@127.0.0.1:1/unused}" \
    "$prisma_bin" migrate diff \
      --from-migrations prisma/migrations \
      --to-schema-datamodel prisma/schema.prisma \
      --shadow-database-url "$shadow_url" \
      --script --exit-code
) >"$diff_output"
status=$?
set -e

case $status in
  0)
    echo "db:check: backend/prisma/schema.prisma matches backend/prisma/migrations/."
    ;;
  2)
    {
      echo "db:check: backend/prisma/schema.prisma has changes that no migration covers:"
      echo
      sed 's/^/    /' "$diff_output"
      echo
      echo "Run: npm --prefix backend run db:migrate -- --name <change>   and commit the generated migration."
    } >&2
    exit 1
    ;;
  *)
    die "prisma migrate diff failed (exit $status)"
    ;;
esac
