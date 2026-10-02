#!/usr/bin/env bash
# Verifies a backup made by scripts/backup.sh by restoring it into throwaway
# containers and volumes (never the stack's own), for a weekly timer
# (infra/backup/). OPERATIONS.md "Verifying backups" is the operator guide.
#
# Usage: scripts/backup-verify.sh [--integrity-only] [<backup>]
#   <backup>          a backup directory, a name in BACKUP_DIR, or `latest` (default:
#                     the newest untagged backup)
#   --integrity-only  checksums only (also BACKUP_VERIFY_MODE=integrity): for
#                     encrypted backups on a server that does not hold the key
#
# Checks: the latest backup is recent (BACKUP_VERIFY_MAX_AGE_HOURS, default
# 36, when no backup is named); SHA256SUMS and the manifest; then — when
# Docker's disk has room for the restored database and media plus
# BACKUP_MIN_FREE_GB (the live PostgreSQL usually shares that disk) — restored
# into a PostgreSQL container of the backup's own image (no network, memory
# limited to BACKUP_VERIFY_MEMORY, isolated volumes labelled
# yeh.backup-verify=<run>, removed afterwards): the migration
# history (latest migration = manifest, none failed), every table's row count
# = manifest, every media file = the backup's index (path and size), every
# video file and thumbnail the database references present with the size the
# database recorded.
#
# Environment: BACKUP_DIR, BACKUP_AGE_IDENTITY (encrypted backups, full mode),
# BACKUP_VERIFY_MODE (full | integrity), BACKUP_VERIFY_MAX_AGE_HOURS,
# BACKUP_VERIFY_MEMORY (default 512m), BACKUP_MIN_FREE_GB (default 2),
# BACKUP_LOCK_WAIT_SECONDS (default 3600).
#
# Exit status: 0 verified; 1 a check failed (mismatch, damage, stale latest
# backup), or not enough disk space for the restore test; 2 usage; 3
# prerequisite missing (Docker, a backup, age or the identity of an encrypted
# backup in full mode); 75 another backup/restore/verification is running.

set -euo pipefail

YEH_SCRIPT_NAME="backup-verify"
# shellcheck source-path=SCRIPTDIR source=backup-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

usage() {
  sed -n '6,10p' "${BASH_SOURCE[0]}" | sed 's/^# //'
}

mode="${BACKUP_VERIFY_MODE:-full}"
backup_arg=""
while (($# > 0)); do
  case "$1" in
    --integrity-only) mode=integrity; shift ;;
    -h | --help) usage; exit 0 ;;
    -*) usage >&2; exit "$EXIT_USAGE" ;;
    *)
      [[ -z $backup_arg ]] || { usage >&2; exit "$EXIT_USAGE"; }
      backup_arg=$1
      shift
      ;;
  esac
done
[[ $mode == full || $mode == integrity ]] || die "$EXIT_USAGE" "BACKUP_VERIFY_MODE must be full or integrity"
max_age_hours="${BACKUP_VERIFY_MAX_AGE_HOURS:-36}"
require_uint BACKUP_VERIFY_MAX_AGE_HOURS "$max_age_hours"
verify_memory="${BACKUP_VERIFY_MEMORY:-512m}"
[[ $verify_memory =~ ^[0-9]+[kmgKMG]?$ ]] || die "$EXIT_USAGE" "BACKUP_VERIFY_MEMORY must be a Docker memory size such as 512m or 1g (got '$verify_memory')"
min_free_gb="${BACKUP_MIN_FREE_GB:-2}"
require_uint BACKUP_MIN_FREE_GB "$min_free_gb"
require_cmd sha256sum

ensure_backup_dir
yeh_lock "${BACKUP_LOCK_WAIT_SECONDS:-3600}"

status=0
backup="$(resolve_backup "${backup_arg:-latest}")"
name="$(basename "$backup")"
manifest="$backup/manifest.txt"
[[ -f $manifest ]] || die "$EXIT_PREREQUISITE" "$backup is not a backup (no manifest.txt)"
log "verifying $name ($mode)"

if [[ -z $backup_arg ]]; then
  age_hours=$((($(date -u +%s) - $(backup_epoch "$name")) / 3600))
  if ((age_hours > max_age_hours)); then
    log "FAIL: the latest backup is ${age_hours}h old (limit ${max_age_hours}h): backups are not running — check the backup timer (journalctl -u yeh-backup)"
    status=1
  fi
fi

verify_checksums "$backup" || die "$EXIT_FAILURE" "$name: checksums do not match"
encryption="$(manifest_get "$manifest" encryption)"
db_file="$(manifest_get "$manifest" file.db)"
media_file="$(manifest_get "$manifest" file.media)"
if [[ $encryption == age ]]; then
  for file in "$db_file" "$media_file"; do
    [[ "$(head -c 21 "$backup/$file")" == "age-encryption.org/v1" ]] || die "$EXIT_FAILURE" "$name: $file is not an age file"
  done
fi
log "checksums and manifest: OK"

if [[ $mode == integrity ]]; then
  ((status == 0)) && log "$name: integrity verified (restore test not run: --integrity-only)"
  exit "$status"
fi

require_docker
check_decryptable "$backup"
image="$(manifest_get "$manifest" postgres_image)"
[[ -n $image ]] || die "$EXIT_FAILURE" "the manifest names no postgres_image"
case "$(manifest_get "$manifest" media_compression)" in
  zstd) decompress="zstd -dc" ;;
  gzip) decompress="gzip -dc" ;;
  *) die "$EXIT_FAILURE" "unknown media_compression in the manifest" ;;
esac

# Throwaway resources: unique names, labelled with this run and with the
# BACKUP_DIR they verify (its lock serializes runs). Leftovers of an
# interrupted run for the same BACKUP_DIR are removed first; nothing else is
# ever touched.
run_id="yeh-backup-verify-$(date -u +%Y%m%d%H%M%S)-$$"
scope="$(printf '%s' "$BACKUP_DIR" | sha256sum | cut -c1-16)"
remove_verify_resources() {
  local filter=$1 ids
  ids="$(docker ps -aq --filter "$filter")"
  [[ -z $ids ]] || xargs docker rm -f -v <<<"$ids" >/dev/null 2>&1 || true
  ids="$(docker volume ls -q --filter "$filter")"
  [[ -z $ids ]] || xargs docker volume rm -f <<<"$ids" >/dev/null 2>&1 || true
}
remove_verify_resources "label=yeh.backup-verify.scope=$scope"

# Room for the restore test (leftovers removed above): Docker's disk takes
# the restored database (at most its size when backed up, db_bytes; its WAL
# stays within BACKUP_MIN_FREE_GB) and every media file (media_bytes), and
# must keep BACKUP_MIN_FREE_GB free — the live PostgreSQL usually writes to
# the same disk. The scratch directory only takes file listings.
db_bytes="$(manifest_get "$manifest" db_bytes)"
media_bytes="$(manifest_get "$manifest" media_bytes)"
[[ $db_bytes =~ ^[0-9]+$ && $media_bytes =~ ^[0-9]+$ ]] || die "$EXIT_FAILURE" "invalid db_bytes/media_bytes in the manifest"
need_bytes=$((db_bytes + media_bytes + min_free_gb * 1024 * 1024 * 1024))
docker_root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)" || docker_root=""
if [[ -n $docker_root && -d $docker_root ]]; then
  free_bytes="$(free_space_bytes "$docker_root")"
  ((free_bytes >= need_bytes)) \
    || die "$EXIT_FAILURE" "not enough disk space for the restore test in $docker_root (Docker's data): $((free_bytes / 1048576)) MiB free, $((need_bytes / 1048576)) MiB needed (database $((db_bytes / 1048576)) MiB + media $((media_bytes / 1048576)) MiB + BACKUP_MIN_FREE_GB=$min_free_gb); free some space, or verify on another machine (OPERATIONS.md \"Verifying backups\")"
else
  warn "cannot measure the free space of Docker's data directory ('$docker_root' is not on this machine: a remote or virtualized daemon); the restore test needs about $((need_bytes / 1048576)) MiB there"
fi
scratch_dir="${TMPDIR:-/tmp}"
free_bytes="$(free_space_bytes "$scratch_dir")"
index_bytes="$(stat -c %s "$backup/$(manifest_get "$manifest" file.media_index)")"
((free_bytes >= 3 * index_bytes + 64 * 1024 * 1024)) \
  || die "$EXIT_FAILURE" "not enough disk space in $scratch_dir (TMPDIR) for the file listings: $((free_bytes / 1048576)) MiB free"

work="$(mktemp -d "${TMPDIR:-/tmp}/yeh-backup-verify.XXXXXX")"
# shellcheck disable=SC2317,SC2329 # run by the EXIT trap
cleanup() {
  remove_verify_resources "label=yeh.backup-verify=$run_id"
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

labels=(--label "yeh.backup-verify=$run_id" --label "yeh.backup-verify.scope=$scope")
docker volume create "${labels[@]}" "$run_id-pgdata" >/dev/null
docker volume create "${labels[@]}" "$run_id-media" >/dev/null
docker run -d --name "$run_id-postgres" "${labels[@]}" --network none --memory "$verify_memory" \
  -e POSTGRES_USER="$YEH_DB_USER" -e POSTGRES_DB="$YEH_DB_NAME" -e POSTGRES_HOST_AUTH_METHOD=trust \
  -v "$run_id-pgdata:/var/lib/postgresql/data" "$image" >/dev/null \
  || die "$EXIT_FAILURE" "cannot start a PostgreSQL container from $image"
wait_for_postgres "$run_id-postgres" 180 || die "$EXIT_FAILURE" "the throwaway PostgreSQL did not start"

log "database: restoring $db_file into $run_id-postgres"
backup_cat "$backup" "$db_file" \
  | docker exec -i "$run_id-postgres" pg_restore -U "$YEH_DB_USER" -d "$YEH_DB_NAME" --no-owner --no-privileges --single-transaction --exit-on-error \
  || die "$EXIT_FAILURE" "$name: pg_restore failed"
if check_database "$run_id-postgres" "$YEH_DB_NAME" "$manifest"; then
  log "database: migration $(manifest_get "$manifest" migration_latest) and $(manifest_counts "$manifest" | wc -l) table row counts match the manifest"
else
  status=1
fi

log "media: extracting $media_file"
backup_cat "$backup" "$media_file" \
  | helper_run "$image" "$run_id-media" rw "set -eo pipefail
      $decompress | tar -xf - -C $YEH_HELPER_MOUNT --numeric-owner" \
  || die "$EXIT_FAILURE" "$name: extracting the media archive failed"
volume_listing "$image" "$run_id-media" >"$work/listing"
db_media_references "$run_id-postgres" "$YEH_DB_NAME" >"$work/references"
if check_media "$work/listing" "$backup/$(manifest_get "$manifest" file.media_index)" "$work/references" strict; then
  log "media: $(wc -l <"$work/listing") file(s), $(awk -F '\t' '{ s += $1 } END { printf "%d", s }' "$work/listing") bytes; every referenced file present with its recorded size"
else
  status=1
fi

if ((status == 0)); then
  log "$name: verified"
else
  log "$name: VERIFICATION FAILED (see above)"
fi
exit "$status"
