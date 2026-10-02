#!/usr/bin/env bash
# Restores a backup made by scripts/backup.sh into the Compose stack of
# YEH_DIR (this repository by default): the PostgreSQL database and the media
# volume. OPERATIONS.md "Restore" and "Disaster recovery" are the runbooks.
#
# Usage: scripts/restore.sh [--force] [--yes] [--no-safety-backup] [--no-start] [--journal FILE] [--allow-journal-gap] <backup>
#   <backup>             a backup directory, a name in BACKUP_DIR, or `latest`
#                        (the newest untagged backup; tagged ones by name only)
#   --force              replace a target that already holds data (accounts,
#                        videos, studies, media files); refused otherwise
#   --yes                do not ask for confirmation (required without a terminal)
#   --no-safety-backup   with --force: skip the backup of the data being replaced
#   --no-start           leave the stack stopped after the restore
#   --journal FILE       a deletion journal to replay besides the local one
#                        (e.g. the copy fetched from off-site on a new server)
#   --allow-journal-gap  restore a backup older than the deletion journal's
#                        coverage (accounts deleted in the gap come back)
#
# What it does, in order (no data is changed before step 4):
#   1. checks the backup: SHA256SUMS, format, and for an encrypted backup that
#      BACKUP_AGE_IDENTITY (the age identity file) opens it;
#   2. starts the postgres service alone (creating the stack's volumes on a
#      new host) and looks at the target; a target holding data — or whose
#      rows cannot be counted — is refused without --force. Refused too: a
#      backup taken by newer code (its migration is unknown to the stack's
#      image; the image missing altogether is exit 3), and a backup older
#      than the deletion journal keeps entries (the journal could not delete
#      again the accounts deleted in between) without --allow-journal-gap;
#   3. asks for confirmation, then copies the target database's deletion
#      journal (if it can still be read) into the journal file;
#   4. with --force, backs the current data up first (scripts/backup.sh --tag
#      pre-restore, subject to the normal retention);
#   5. stops every other service — api, frontend, recommender, executor, egress
#      proxy: nothing writes during the restore, and the recommender's and the
#      executor's caches (keyed by study versions the restored database may
#      reuse) start empty;
#   6. recreates the database from the dump (pg_restore in one transaction,
#      then ANALYZE) and checks the migration and every table's row count
#      against the manifest;
#   7. empties the media volume, extracts the archive, and checks every file
#      against the backup's index and the restored database's references;
#   8. runs `prisma migrate status` with the stack's own image: pending
#      migrations (a backup older than the code) are applied (by the migrate
#      service, before the journal replay);
#   8b. replays the deletion journal ($DELETION_JOURNAL_FILE and --journal,
#      OPERATIONS.md "The deletion journal"): accounts deleted after the backup
#      was taken — which the backup brings back — are deleted again, each with
#      its owner's choice, before anyone can reach the stack;
#   9. executor environments: with the executor overlay, environments whose
#      image is not on this host are marked failed so their researchers
#      rebuild them (images are not in backups: they are rebuilt from the
#      requirements stored in the database);
#  10. starts the stack and waits until it is healthy.
#
# Environment: YEH_DIR, BACKUP_DIR, BACKUP_AGE_IDENTITY, BACKUP_LOCK_WAIT_SECONDS
# (default 600), RESTORE_WAIT_TIMEOUT_SECONDS (default 900), DELETION_JOURNAL_FILE
# (default $BACKUP_DIR/deletion-journal.tsv), and the backup.sh variables for
# the safety backup.
#
# Exit status: 0 restored; 1 failed (the stack is left stopped when the data
# was already being replaced: the log ends with the exact command that
# finishes the job); 2 usage; 3 prerequisite missing (Docker, the backup, age
# or its identity, the stack's images); 4 refused: the target holds data and
# --force was not given, or the backup is older than the deletion journal's
# coverage and --allow-journal-gap was not given; 75 another backup/restore/
# verification is running.

set -euo pipefail

YEH_SCRIPT_NAME=restore
# shellcheck source-path=SCRIPTDIR source=backup-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

usage() {
  sed -n '6,17p' "${BASH_SOURCE[0]}" | sed 's/^# //'
}

force=false
assume_yes=false
safety_backup=true
start_stack=true
allow_journal_gap=false
backup_arg=""
journal_arg=""
while (($# > 0)); do
  case "$1" in
    --force) force=true; shift ;;
    --allow-journal-gap) allow_journal_gap=true; shift ;;
    --journal)
      [[ $# -ge 2 && -n $2 ]] || { usage >&2; exit "$EXIT_USAGE"; }
      journal_arg=$2
      shift 2
      ;;
    --yes) assume_yes=true; shift ;;
    --no-safety-backup) safety_backup=false; shift ;;
    --no-start) start_stack=false; shift ;;
    -h | --help) usage; exit 0 ;;
    -*) usage >&2; exit "$EXIT_USAGE" ;;
    *)
      [[ -z $backup_arg ]] || { usage >&2; exit "$EXIT_USAGE"; }
      backup_arg=$1
      shift
      ;;
  esac
done
[[ -n $backup_arg ]] || { usage >&2; exit "$EXIT_USAGE"; }

require_docker
require_cmd sha256sum flock
[[ -f $YEH_DIR/docker-compose.yml ]] || die "$EXIT_USAGE" "YEH_DIR=$YEH_DIR has no docker-compose.yml"
[[ -z $journal_arg || -r $journal_arg ]] || die "$EXIT_PREREQUISITE" "the deletion journal $journal_arg cannot be read"
ensure_backup_dir
yeh_lock "${BACKUP_LOCK_WAIT_SECONDS:-600}"

# --- 1. The backup ---------------------------------------------------------------
backup="$(resolve_backup "$backup_arg")"
manifest="$backup/manifest.txt"
[[ -f $manifest ]] || die "$EXIT_PREREQUISITE" "$backup is not a backup (no manifest.txt)"
log "checking $backup"
verify_checksums "$backup" || die "$EXIT_FAILURE" "$(basename "$backup") is damaged; choose another backup"
check_decryptable "$backup"
db_file="$(manifest_get "$manifest" file.db)"
media_file="$(manifest_get "$manifest" file.media)"
media_owner="$(manifest_get "$manifest" media_owner)"
media_mode="$(manifest_get "$manifest" media_mode)"
case "$(manifest_get "$manifest" media_compression)" in
  zstd) decompress="zstd -dc" ;;
  gzip) decompress="gzip -dc" ;;
  *) die "$EXIT_FAILURE" "unknown media_compression in the manifest" ;;
esac
# Interpolated into the helper's shell: accept only what backup.sh writes.
[[ $media_owner =~ ^[0-9]+:[0-9]+$ && $media_mode =~ ^[0-7]{3,4}$ ]] || die "$EXIT_FAILURE" "invalid media_owner/media_mode in the manifest"
created_at="$(manifest_get "$manifest" created_at)"
created_epoch="$(date -u -d "$created_at" +%s 2>/dev/null)" || die "$EXIT_FAILURE" "invalid created_at in the manifest"
backup_migration="$(manifest_get "$manifest" migration_latest)"
[[ -n $backup_migration ]] || die "$EXIT_FAILURE" "the manifest names no migration_latest"
log "backup $(basename "$backup"): taken $created_at, migration $backup_migration, commit $(manifest_get "$manifest" git_commit | cut -c1-12), encryption $(manifest_get "$manifest" encryption)"

# --- 2. The target -----------------------------------------------------------------
dc config --quiet || die "$EXIT_USAGE" "the stack's Compose configuration is invalid (see above; is its .env in place?)"
project="$(compose_project)"
mapfile -t services < <(dc config --services)
log "target: Compose project '$project' in $YEH_DIR (services: ${services[*]})"

# The deletion journal keeps an entry only so many days (journal_keep_days:
# PRIVACY_BACKUP_RETENTION_DAYS + 1 by default). A backup taken before that
# window holds accounts deleted between the backup and the window's start,
# and no journal entry deletes them again: refused unless accepted.
keep_days="$(journal_keep_days)"
if ((keep_days > 0)); then
  coverage_start=$(($(date -u +%s) - keep_days * 86400))
  if ((created_epoch < coverage_start)); then
    gap="accounts deleted between $created_at and $(date -u -d "@$coverage_start" +%Y-%m-%dT%H:%M:%SZ) are in this backup but no longer in the deletion journal (it keeps $keep_days days), so the restore would bring them back"
    [[ $allow_journal_gap == true ]] \
      || die 4 "the backup is older than the deletion journal's coverage: $gap. Restore a newer backup, or pass --allow-journal-gap and delete those accounts again by hand (OPERATIONS.md \"After a restore\"); nothing was changed"
    warn "--allow-journal-gap: $gap — delete them again by hand (OPERATIONS.md \"After a restore\")"
  fi
fi

dc up -d --wait postgres >&2 || die "$EXIT_PREREQUISITE" "the postgres service does not start"
pg="$(running_container postgres)"
[[ -n $pg ]] || die "$EXIT_PREREQUISITE" "the postgres service is not running"
pg_image="$(docker inspect -f '{{.Config.Image}}' "$pg")"
wait_for_postgres "$pg" 120 || die "$EXIT_PREREQUISITE" "PostgreSQL does not accept connections"

# The stack's image must know the backup's migration. A backup taken by newer
# code is refused here, before anything changes (the migrations a backup
# predates are applied after the restore, step 8).
image_migrations="$(dc run --rm --no-deps -T migrate ls -1 prisma/migrations </dev/null 2>&1)" || {
  printf '%s\n' "$image_migrations" >&2
  if grep -qi 'no such image\|unable to find image\|pull access denied' <<<"$image_migrations"; then
    die "$EXIT_PREREQUISITE" "the stack's images are missing: run docker compose build, then restore again"
  fi
  die "$EXIT_FAILURE" "cannot list the migrations of the stack's image"
}
grep -qxF -- "$backup_migration" <<<"$image_migrations" \
  || die "$EXIT_FAILURE" "the backup was taken by a newer version (migration $backup_migration, commit $(manifest_get "$manifest" git_commit)), unknown to the stack's image: check that version (or a newer one) out, rebuild (docker compose build) and restore again; nothing was changed"
log "migrations: the stack's image knows the backup's migration"

media_volume="$(compose_volume "$project" media)"
if [[ -z $media_volume ]]; then
  # A new host: create the volume the way Compose would, so `up` adopts it.
  media_volume="${project}_media"
  docker volume create \
    --label "com.docker.compose.project=$project" \
    --label "com.docker.compose.volume=media" \
    --label "com.docker.compose.version=$(docker compose version --short 2>/dev/null || echo unknown)" \
    "$media_volume" >/dev/null
  log "created the media volume $media_volume"
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/yeh-restore.XXXXXX")"
# From step 5 on, a failure leaves the stack stopped: the log then names the
# backup being restored and the exact command that finishes the job.
replacing=false
retry_command=""
safety_name=""
# shellcheck disable=SC2317,SC2329 # run by the EXIT trap
on_exit() {
  local status=$?
  rm -rf -- "$work"
  if ((status != 0)) && [[ $replacing == true ]]; then
    log "the restore of $(basename "$backup") did not finish and the stack stays stopped.${safety_name:+ The data it was replacing is in the safety backup $safety_name.}"
    log "fix the cause, then run the restore again with exactly (same environment): $retry_command"
  fi
}
trap on_exit EXIT

# Rows in any table but the migration history, and files in the media volume.
# Fails closed: a database whose rows cannot be counted (damaged, missing)
# counts as holding data.
target_rows=0
target_counted=true
if db_row_counts "$pg" "$YEH_DB_NAME" >"$work/target-counts" 2>"$work/target-counts.err"; then
  target_rows="$(awk -F '\t' '$1 != "_prisma_migrations" { s += $2 } END { printf "%d", s }' "$work/target-counts")"
else
  target_counted=false
  warn "cannot count the rows of the target database ($(head -n 1 "$work/target-counts.err")): it counts as holding data"
fi
volume_listing "$pg_image" "$media_volume" >"$work/target-media" || die "$EXIT_FAILURE" "cannot read the media volume $media_volume"
target_files="$(wc -l <"$work/target-media")"
target_has_data=false
if [[ $target_counted != true ]] || ((target_rows > 0 || target_files > 0)); then
  target_has_data=true
  if [[ $target_counted == true ]]; then
    target_what="$target_rows database row(s), $target_files media file(s)"
  else
    target_what="a database that cannot be read, $target_files media file(s)"
  fi
  if [[ $force != true ]]; then
    die 4 "the target holds data ($target_what); pass --force to replace it (a safety backup is taken first; --no-safety-backup if the current data cannot or need not be saved)"
  fi
  log "the target holds $target_what: they will be replaced"
fi

# --- 3. Confirmation ------------------------------------------------------------------
if [[ $assume_yes != true ]]; then
  [[ -t 0 ]] || die "$EXIT_USAGE" "no terminal to confirm on: pass --yes"
  printf 'Restore %s into project "%s"? The current database and media are replaced.\nType the project name to continue: ' \
    "$(basename "$backup")" "$project" >&2
  answer=""
  read -r answer || true
  [[ $answer == "$project" ]] || die "$EXIT_USAGE" "not confirmed; nothing was changed"
fi

# --- 3b. The live deletion journal ------------------------------------------------------
# Deletions since the last copy (timer, backup) are in the database about to
# be replaced: copy them first. A database too damaged to read (often why one
# restores) leaves the last copy, which is at most ~15 minutes old.
if [[ $target_has_data == true ]]; then
  journal_save_from_db "$pg" "$YEH_DB_NAME" \
    || warn "the deletion journal of the database being replaced could not be read; the last copy in $DELETION_JOURNAL_FILE is used"
fi

# --- 4. Safety backup ------------------------------------------------------------------------
if [[ $target_has_data == true && $safety_backup == true ]]; then
  log "safety backup of the data being replaced"
  bash "$yeh_scripts_dir/backup.sh" --no-lock --no-prune --no-offsite --tag pre-restore \
    || die "$EXIT_FAILURE" "the safety backup failed; nothing was changed (--no-safety-backup skips it)"
  safety_name="$(list_backups | grep -- '-pre-restore$' | tail -n 1)" || true
fi

# The command that finishes the job if a later step fails: the same backup
# (by path, never `latest`), over whatever the failure left (--force), without
# a safety backup of that half-restored state.
retry=(bash "$yeh_scripts_dir/restore.sh" --force --yes --no-safety-backup)
[[ $allow_journal_gap == true ]] && retry+=(--allow-journal-gap)
[[ $start_stack == true ]] || retry+=(--no-start)
[[ -n $journal_arg ]] && retry+=(--journal "$(cd "$(dirname "$journal_arg")" && pwd)/$(basename "$journal_arg")")
retry+=("$backup")
retry_command="$(printf '%q ' "${retry[@]}")"
retry_command="${retry_command% }"
[[ "$(manifest_get "$manifest" encryption)" == age ]] && retry_command="BACKUP_AGE_IDENTITY=$(printf '%q' "$BACKUP_AGE_IDENTITY") $retry_command"

# --- 5. Stop everything but postgres ------------------------------------------------
others=()
for service in "${services[@]}"; do
  [[ $service == postgres ]] || others+=("$service")
done
# `up` would bring a scaled api (docker compose up --scale api=N) back to one.
api_replicas="$(dc ps -q api 2>/dev/null | wc -l)"
scale=()
((api_replicas > 1)) && scale=(--scale "api=$api_replicas")
log "stopping ${others[*]}"
dc stop "${others[@]}" >/dev/null 2>&1 || die "$EXIT_FAILURE" "stopping the services failed"
replacing=true
log "services stopped: from here on a failure leaves the stack stopped"

# --- 6. Database ---------------------------------------------------------------------------------
log "database: recreating $YEH_DB_NAME and restoring $db_file"
psql_cmd "$pg" postgres "DROP DATABASE IF EXISTS \"$YEH_DB_NAME\" WITH (FORCE)" >/dev/null \
  || die "$EXIT_FAILURE" "dropping the database failed"
psql_cmd "$pg" postgres "CREATE DATABASE \"$YEH_DB_NAME\" OWNER \"$YEH_DB_USER\"" >/dev/null \
  || die "$EXIT_FAILURE" "creating the database failed"
backup_cat "$backup" "$db_file" \
  | docker exec -i "$pg" pg_restore -U "$YEH_DB_USER" -d "$YEH_DB_NAME" --no-owner --no-privileges --single-transaction --exit-on-error \
  || die "$EXIT_FAILURE" "pg_restore failed (the database is empty); the stack stays stopped"
psql_cmd "$pg" "$YEH_DB_NAME" "ANALYZE" >/dev/null || warn "ANALYZE failed (the planner statistics fill in over time)"
check_database "$pg" "$YEH_DB_NAME" "$manifest" || die "$EXIT_FAILURE" "the restored database does not match the manifest; the stack stays stopped"
log "database: restored, migration and row counts match the manifest"

# --- 7. Media --------------------------------------------------------------------------------------
log "media: replacing the content of $media_volume with $media_file"
helper_run "$pg_image" "$media_volume" rw "find $YEH_HELPER_MOUNT -mindepth 1 -delete" </dev/null \
  || die "$EXIT_FAILURE" "emptying the media volume failed"
backup_cat "$backup" "$media_file" \
  | helper_run "$pg_image" "$media_volume" rw "set -eo pipefail
      $decompress | tar -xf - -C $YEH_HELPER_MOUNT --numeric-owner
      chown $media_owner $YEH_HELPER_MOUNT
      chmod $media_mode $YEH_HELPER_MOUNT" \
  || die "$EXIT_FAILURE" "extracting the media archive failed; the stack stays stopped"
volume_listing "$pg_image" "$media_volume" >"$work/listing"
db_media_references "$pg" "$YEH_DB_NAME" >"$work/references"
check_media "$work/listing" "$backup/$(manifest_get "$manifest" file.media_index)" "$work/references" lenient \
  || die "$EXIT_FAILURE" "the restored media files do not match the backup's index; the stack stays stopped"
log "media: $(wc -l <"$work/listing") file(s) restored"

# --- 8. Migrations -----------------------------------------------------------------------------------
log "migrations: prisma migrate status with the stack's image"
status_rc=0
status_output="$(dc run --rm --no-deps -T migrate prisma migrate status 2>&1)" || status_rc=$?
if grep -q 'not found locally' <<<"$status_output"; then
  printf '%s\n' "$status_output" >&2
  die "$EXIT_FAILURE" "the backup was taken by a newer version (commit $(manifest_get "$manifest" git_commit)): check that version (or a newer one) out, rebuild (docker compose build) and restore again"
elif grep -q 'Database schema is up to date' <<<"$status_output"; then
  log "migrations: the database matches the code's migration history"
elif grep -qi 'not yet been applied' <<<"$status_output"; then
  log "migrations: the code has migrations the backup predates; applying them now:"
  grep -A20 -i 'not yet been applied' <<<"$status_output" | sed 's/^/  /' >&2 || true
  dc run --rm --no-deps -T migrate >&2 || die "$EXIT_FAILURE" "applying the migrations failed; the stack stays stopped"
else
  printf '%s\n' "$status_output" >&2
  if grep -qi 'no such image\|unable to find image\|pull access denied' <<<"$status_output"; then
    die "$EXIT_PREREQUISITE" "the stack's images are missing: run docker compose build, then restore again"
  fi
  die "$EXIT_FAILURE" "prisma migrate status failed (exit $status_rc)"
fi

# --- 8b. Deletion journal ------------------------------------------------------------------------------
# The backup holds accounts deleted after it was taken. Replay every journal
# entry whose account the restored database has — before the stack starts,
# so nobody signs in to them or sees their study data meanwhile — through
# the API image's own deletion code (with the media volume mounted: uploads
# go too).
journal_inputs=()
[[ -s $DELETION_JOURNAL_FILE ]] && journal_inputs+=("$DELETION_JOURNAL_FILE")
[[ -n $journal_arg ]] && journal_inputs+=("$journal_arg")
if ((${#journal_inputs[@]} == 0)); then
  warn "no deletion journal ($DELETION_JOURNAL_FILE is missing, no --journal): accounts deleted after $created_at are back — fetch deletion-journal.tsv from your off-site copy and run the restore again with --journal, or follow OPERATIONS.md \"After a restore\""
else
  log "deletion journal: replaying ${journal_inputs[*]} (entries after $created_at were made after the backup)"
  replay_rc=0
  replay_output="$(cat "${journal_inputs[@]}" \
    | dc run --rm --no-deps -T api node dist/cli/deletion-journal.js replay --since "$created_at" 2>"$work/replay.log")" || replay_rc=$?
  while IFS= read -r line; do [[ -z $line ]] || log "  $line"; done <<<"$replay_output"
  case "$replay_rc" in
    0) ;;
    3) warn "some accounts of the journal are locked out but not purged yet; the API's deletion supervisor finishes them after the start (check: docker compose logs api | grep 'account deleted')" ;;
    *)
      tail -n 20 "$work/replay.log" >&2 || true
      die "$EXIT_FAILURE" "replaying the deletion journal failed (exit $replay_rc); the stack stays stopped. Fix the cause, then: cat ${journal_inputs[*]} | docker compose run --rm --no-deps -T api node dist/cli/deletion-journal.js replay; docker compose up -d"
      ;;
  esac
fi

# --- 9. Executor environment images -------------------------------------------------------------------
ready_environments="$(psql_cmd "$pg" "$YEH_DB_NAME" "SELECT count(*) FROM \"ResearchEnvironment\" WHERE status = 'ready' AND \"imageTag\" <> ''")"
if printf '%s\n' "${services[@]}" | grep -qx executor; then
  # Same message as ENVIRONMENT_IMAGE_MISSING_MESSAGE (backend environments.ts),
  # which the API writes when the executor reports the image missing.
  mapfile -t present < <(docker images --filter label=yeh.env=1 --format '{{.Repository}}:{{.Tag}}' | grep -E '^yeh-env:[0-9a-f]{32}$' || true)
  marked="$(
    {
      printf 'CREATE TEMP TABLE yeh_present_images (tag text);\nCOPY yeh_present_images FROM STDIN;\n'
      ((${#present[@]} == 0)) || printf '%s\n' "${present[@]}"
      printf '%s\n' '\.'
      printf '%s\n' "UPDATE \"ResearchEnvironment\" SET status = 'failed', \"imageTag\" = '', error = 'The environment image is missing on the sandbox executor; rebuild the environment.', \"refreshedAt\" = now(), \"updatedAt\" = now() WHERE status = 'ready' AND \"imageTag\" <> '' AND \"imageTag\" NOT IN (SELECT tag FROM yeh_present_images) RETURNING id || ' owner ' || \"ownerId\" || ' \"' || name || '\"';"
    } | psql_in "$pg" "$YEH_DB_NAME"
  )" || die "$EXIT_FAILURE" "checking the executor environment images failed"
  if [[ -n $marked ]]; then
    log "executor: $(wc -l <<<"$marked") environment(s) had no image on this host and were marked failed; their owners rebuild them from the dashboard (Rebuild; identical requirements share one build):"
    while IFS= read -r line; do log "  $line"; done <<<"$marked"
  else
    log "executor: every ready environment's image is present on this host"
  fi
  log "executor: the base image yeh-sandbox-base:scientific-cpu-1 is built at the executor's first start when missing (a few minutes; prebuild it with: docker build -t yeh-sandbox-base:scientific-cpu-1 sandbox/)"
elif ((ready_environments > 0)); then
  log "executor: $ready_environments environment(s) reference executor images, and the executor overlay is not enabled here; once it is, environments whose image is missing are marked failed at first use and their owners rebuild them (OPERATIONS.md \"Executor images\")"
fi

# --- 10. Start -------------------------------------------------------------------------------------------
# The data is in place: a failure to start is fixed by looking at the logs
# and `docker compose up -d`, not by restoring again.
replacing=false
if [[ $start_stack == true ]]; then
  log "starting the stack"
  dc up -d --wait --wait-timeout "${RESTORE_WAIT_TIMEOUT_SECONDS:-900}" "${scale[@]}" \
    || die "$EXIT_FAILURE" "the stack did not become healthy (docker compose ps; docker compose logs api migrate)"
  log "the stack is up"
else
  log "--no-start: the stack stays stopped (docker compose up -d starts it; the migrate service runs first)"
fi
log "restored $(basename "$backup") (taken $created_at). Everything written after that time is gone — account deletions excepted, replayed from the deletion journal: OPERATIONS.md \"After a restore\""
