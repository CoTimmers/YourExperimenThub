#!/usr/bin/env bash
# Author or verify the committed PostgreSQL migration history that production
# applies with `prisma migrate deploy` (backend/docker-entrypoint.sh).
#
#   scripts/postgres-migration.sh <name>    add backend/prisma/postgres/migrations/<UTC stamp>_<name>/migration.sql
#   scripts/postgres-migration.sh --check   exit 1 when backend/prisma/schema.prisma has drifted from the history (CI)
#
# Dev keeps using SQLite + `prisma db push`; this script is the ONLY way the
# Postgres history changes. Workflow after editing backend/prisma/schema.prisma:
#   1. npm --prefix backend run db:push          # local SQLite, as before
#   2. scripts/postgres-migration.sh add_video_captions
#   3. review the generated SQL — Prisma renders a column/table rename as
#      DROP + ADD; hand-edit to ALTER ... RENAME when data must survive, then
#      re-run `scripts/postgres-migration.sh --check` (it replays the whole
#      history on a fresh database, so a broken edit fails here, not in prod)
#   4. commit the new directory together with the schema change
#
# How it works
#   - Derives the Postgres schema from backend/prisma/schema.prisma with the
#     SAME sed as backend/Dockerfile (provider literal sqlite -> postgresql).
#   - Starts a throwaway postgres container as Prisma's shadow database (or
#     uses SHADOW_DATABASE_URL — an EMPTY database Prisma may wipe).
#   - `prisma migrate diff --from-migrations <history> --to-schema-datamodel <derived>`
#     renders the SQL that brings the replayed history to the current schema;
#     an empty history uses --from-empty (that is the baseline migration).
#   - After writing a migration it replays the complete history once more and
#     requires an empty diff.
#
# Requirements: bash, Docker (or SHADOW_DATABASE_URL), backend/node_modules
# (npm --prefix backend ci). Never touches any database but the shadow one.

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
backend_dir="$repo_root/backend"
schema_src="$backend_dir/prisma/schema.prisma"
migrations_dir="$backend_dir/prisma/postgres/migrations"
prisma_bin="${PRISMA_BIN:-$backend_dir/node_modules/.bin/prisma}"
shadow_image="${SHADOW_POSTGRES_IMAGE:-postgres:16-alpine}"

usage() {
  sed -n '2,6p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

die() {
  echo "postgres-migration: $*" >&2
  exit 1
}

mode=""
name=""
case "${1:-}" in
  --check) mode=check ;;
  ""|-h|--help|--*) usage ;;
  *) mode=create; name="$1" ;;
esac
[[ $# -le 1 ]] || usage
if [[ $mode == create && ! $name =~ ^[a-z0-9_]+$ ]]; then
  die "migration name must match ^[a-z0-9_]+$ (got '$name')"
fi

[[ -f $schema_src ]] || die "schema not found: $schema_src"
[[ -x $prisma_bin ]] || die "Prisma CLI not found at $prisma_bin — run: npm --prefix backend ci"

workdir="$(mktemp -d)"
shadow_container=""
cleanup() {
  rm -rf "$workdir"
  if [[ -n $shadow_container ]]; then
    docker rm -f "$shadow_container" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# --- 1. derive the Postgres schema (identical to backend/Dockerfile) --------
derived_schema="$workdir/schema.prisma"
sed 's/provider *= *"sqlite"/provider = "postgresql"/' "$schema_src" > "$derived_schema"
grep -q 'provider = "postgresql"' "$derived_schema" \
  || die "could not derive the Postgres schema: no 'provider = \"sqlite\"' literal in $schema_src"

# --- 2. shadow database -------------------------------------------------------
if [[ -n ${SHADOW_DATABASE_URL:-} ]]; then
  shadow_url="$SHADOW_DATABASE_URL"
else
  command -v docker >/dev/null 2>&1 \
    || die "Docker is required for the throwaway shadow database (or set SHADOW_DATABASE_URL to an empty Postgres database)"
  shadow_container="yeh-migration-shadow-$$-$RANDOM"
  docker run -d --rm --name "$shadow_container" \
    -e POSTGRES_USER=shadow -e POSTGRES_PASSWORD=shadow -e POSTGRES_DB=shadow \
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
  [[ $ready == true ]] || die "shadow database did not become ready"
fi

# --- 3. diff history -> schema -----------------------------------------------
has_history() {
  compgen -G "$migrations_dir/*/migration.sql" >/dev/null
}

run_diff() {
  # Prints SQL to stdout. Exit 0: no difference, 2: difference, 1: error.
  local args=(migrate diff --to-schema-datamodel "$derived_schema" --script --exit-code)
  if has_history; then
    args+=(--from-migrations "$migrations_dir" --shadow-database-url "$shadow_url")
  else
    args+=(--from-empty)
  fi
  # Run from the temp dir so the CLI never picks up backend/.env or the
  # Compose .env; the datamodel diff needs no DATABASE_URL at all.
  (cd "$workdir" && DATABASE_URL="postgresql://unused:unused@127.0.0.1:1/unused" "$prisma_bin" "${args[@]}")
}

set +e
run_diff > "$workdir/migration.sql"
diff_status=$?
set -e

case $diff_status in
  0)
    if has_history; then
      echo "postgres-migration: backend/prisma/schema.prisma matches the migration history — nothing to do."
    else
      echo "postgres-migration: the schema is empty and so is the history — nothing to do."
    fi
    exit 0
    ;;
  2) ;;
  *)
    die "prisma migrate diff failed (exit $diff_status)"
    ;;
esac

if [[ $mode == check ]]; then
  {
    echo "postgres-migration: backend/prisma/schema.prisma has changes that no migration covers:"
    echo
    sed 's/^/    /' "$workdir/migration.sql"
    echo
    echo "Run: scripts/postgres-migration.sh <name>   and commit the generated directory."
  } >&2
  exit 1
fi

# --- 4. write the migration and prove the history replays --------------------
stamp="$(date -u +%Y%m%d%H%M%S)"
target_dir="$migrations_dir/${stamp}_${name}"
[[ ! -e $target_dir ]] || die "$target_dir already exists"
mkdir -p "$migrations_dir"
if [[ ! -f $migrations_dir/migration_lock.toml ]]; then
  cat > "$migrations_dir/migration_lock.toml" <<'EOF'
# Please do not edit this file manually
# It should be added in your version-control system (i.e. Git)
provider = "postgresql"
EOF
fi
mkdir "$target_dir"
cp "$workdir/migration.sql" "$target_dir/migration.sql"

set +e
run_diff > "$workdir/verify.sql"
verify_status=$?
set -e
if [[ $verify_status -ne 0 ]]; then
  rm -rf "$target_dir"
  if [[ $verify_status -eq 2 ]]; then
    die "replaying the history still leaves a diff — the generated file was removed; remaining diff:
$(cat "$workdir/verify.sql")"
  fi
  die "replaying the history failed (exit $verify_status) — the generated file was removed"
fi

echo "postgres-migration: wrote ${target_dir#"$repo_root"/}"
echo
sed 's/^/    /' "$target_dir/migration.sql"
echo
echo "Review the SQL (renames appear as DROP + ADD — edit to ALTER ... RENAME when data must survive),"
echo "re-run 'scripts/postgres-migration.sh --check' after any edit, then commit the directory."
