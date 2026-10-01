#!/usr/bin/env bash
# Backs up the stateful parts of a running YourExperimenThub Compose stack —
# the PostgreSQL database and the media volume — into
# $BACKUP_DIR/yeh-<UTC timestamp>/ (format: scripts/backup-lib.sh), then
# applies the retention and runs the optional off-site hook. OPERATIONS.md
# "Backups" is the operator guide.
#
# Usage: scripts/backup.sh [--tag NAME] [--no-prune] [--no-offsite]
#        scripts/backup.sh --prune-only        # apply the retention, back up nothing
#
# Environment (systemd/cron read them from /etc/yeh-backup.env, see
# infra/backup/yeh-backup.env.example):
#   YEH_DIR                   Compose project directory (default: this repository);
#                             docker compose reads the stack's .env there, and
#                             COMPOSE_PROJECT_NAME / COMPOSE_FILE / COMPOSE_ENV_FILES
#                             are honoured like for any docker compose command
#   BACKUP_DIR                where backups go (default /var/backups/yourexperimenthub, 0700)
#   BACKUP_KEEP_DAILY         newest backup of each of the last N days (default 7)
#   BACKUP_KEEP_WEEKLY        newest backup of each of the last N ISO weeks (default 4)
#                             → a backup is deleted by the first run after it is
#                             max(DAILY, 7 x WEEKLY) days old (the newest one is
#                             always kept; details at prune_backups below)
#   BACKUP_AGE_RECIPIENTS     age1… public keys (spaces/commas): encrypt the backup
#   BACKUP_AGE_RECIPIENTS_FILE  an age recipients file (ssh keys allowed), same effect
#   BACKUP_COMPRESSION        media archive: auto (zstd when the image has it) | zstd | gzip
#   BACKUP_OFFSITE_CMD        run with `sh -c` after a successful backup; $1 and
#                             BACKUP_PATH are the new backup directory (also exported:
#                             BACKUP_NAME, BACKUP_DIR, BACKUP_RETENTION_DAYS)
#   BACKUP_OFFSITE_TIMEOUT_SECONDS  default 21600
#   BACKUP_MIN_FREE_GB        refuse to start unless this much disk would remain
#                             free in BACKUP_DIR after the backup (default 2)
#   BACKUP_LOCK_WAIT_SECONDS  wait for a running restore/verification (default 3600)
#
# Consistency: the database is dumped first, from one exported snapshot that
# also gives the manifest's row counts, so the dump and its counts are exactly
# the database at one instant. The media volume is archived after the dump.
# Uploads write their files before their database row and deletions remove
# the row before the files, so every video row of the dump had its files when
# the snapshot was taken. What happens during the archive: a video uploaded
# meanwhile is an orphan file in the archive (no row; harmless), and a video
# deleted meanwhile is a row whose file may be missing (backup-verify.sh and
# restore.sh report it; it was being deleted anyway). The upload spool tmp/
# is left out.
#
# Exit status: 0 done; 1 failed (nothing kept) — or the backup is stored but
# the retention refused to run because the clock looks wrong; 2 usage/
# configuration; 3 prerequisite missing (Docker, the running stack, age); 4 the
# backup is stored locally but the off-site hook failed; 75 another backup/
# restore/verification is running.

set -euo pipefail

YEH_SCRIPT_NAME=backup
# shellcheck source-path=SCRIPTDIR source=backup-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

usage() {
  sed -n '8,9p' "${BASH_SOURCE[0]}" | sed 's/^# //'
}

tag=""
prune=true
offsite=true
prune_only=false
take_lock=true
while (($# > 0)); do
  case "$1" in
    --tag)
      [[ $# -ge 2 && $2 =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || die "$EXIT_USAGE" "--tag needs a name of lowercase letters, digits and dashes"
      tag=$2
      shift 2
      ;;
    --no-prune) prune=false; shift ;;
    --no-offsite) offsite=false; shift ;;
    --prune-only) prune_only=true; shift ;;
    # Internal: restore.sh takes a safety backup while it holds the lock.
    --no-lock) take_lock=false; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; exit "$EXIT_USAGE" ;;
  esac
done

keep_daily="${BACKUP_KEEP_DAILY:-7}"
keep_weekly="${BACKUP_KEEP_WEEKLY:-4}"
min_free_gb="${BACKUP_MIN_FREE_GB:-2}"
require_uint BACKUP_KEEP_DAILY "$keep_daily"
require_uint BACKUP_KEEP_WEEKLY "$keep_weekly"
require_uint BACKUP_MIN_FREE_GB "$min_free_gb"
keep_daily=$((10#$keep_daily))
keep_weekly=$((10#$keep_weekly))
# Oldest age (days) the retention keeps, at the moment it runs.
retention_days=$((keep_daily > 7 * keep_weekly ? keep_daily : 7 * keep_weekly))

# Retention. Keeps, and deletes every other complete backup:
#   - the newest backup, whatever its age, and every backup younger than 24 h
#     (a manual backup taken during the day survives the next nightly run);
#   - daily: the newest untagged backup of each of the last $keep_daily UTC
#     days, and every tagged one (--tag, e.g. pre-restore) of those days;
#   - weekly: the newest backup of each of the last $keep_weekly ISO weeks.
# All of them are younger than max(keep_daily, 7 x keep_weekly) days when it
# runs (the newest backup excepted, when backups stopped).
# The retention trusts the clock, so it refuses to run (returns 1, deletes
# nothing) when the clock looks wrong: before 2026, or earlier than the
# newest backup's time (by more than an hour). The timers wait for time
# synchronization (After=time-sync.target).
prune_backups() {
  local now today dow week_start daily_cutoff weekly_cutoff name day backup_dow backup_week_start week keep in_daily_window
  local -A seen_day=() seen_week=()
  local -a names=() deleted=()
  now="$(date -u +%s)"
  today="$(date -u -d "@$now" +%Y%m%d)"
  dow="$(date -u -d "@$now" +%u)"
  week_start="$(date -u -d "$today -$((dow - 1)) days" +%Y%m%d)"
  daily_cutoff="$(date -u -d "$today -$((keep_daily > 0 ? keep_daily - 1 : 0)) days" +%Y%m%d)"
  weekly_cutoff="$(date -u -d "$week_start -$((keep_weekly > 0 ? (keep_weekly - 1) * 7 : 0)) days" +%Y%m%d)"
  mapfile -t names < <(list_backups | LC_ALL=C sort -r)
  ((${#names[@]} > 0)) || return 0
  # 1767225600 = 2026-01-01T00:00:00Z.
  if ((now < 1767225600 || $(backup_epoch "${names[0]}") > now + 3600)); then
    log "ERROR: retention refused, nothing deleted: the clock ($(date -u -d "@$now" +%Y-%m-%dT%H:%M:%SZ)) looks wrong — the newest backup is ${names[0]}. Check the time synchronization (timedatectl), then: bash scripts/backup.sh --prune-only"
    return 1
  fi
  for name in "${names[@]}"; do
    keep=false
    day="${name:4:8}"
    backup_dow="$(date -u -d "$day" +%u)"
    backup_week_start="$(date -u -d "$day -$((backup_dow - 1)) days" +%Y%m%d)"
    week="$(date -u -d "$day" +%G-W%V)"
    in_daily_window=false
    ((keep_daily > 0)) && [[ ! $day < $daily_cutoff ]] && in_daily_window=true
    if [[ $name == "${names[0]}" ]] || (($(backup_epoch "$name") > now - 86400)); then
      keep=true
    fi
    if [[ $in_daily_window == true ]]; then
      if [[ ${#name} -gt 20 ]]; then
        keep=true # tagged
      elif [[ -z ${seen_day[$day]:-} ]]; then
        seen_day[$day]=1
        keep=true
      fi
    fi
    if ((keep_weekly > 0)) && [[ ! $backup_week_start < $weekly_cutoff && -z ${seen_week[$week]:-} ]]; then
      seen_week[$week]=1
      keep=true
    fi
    if [[ $keep == false ]]; then
      rm -rf -- "${BACKUP_DIR:?}/$name"
      deleted+=("$name")
    fi
  done
  if ((${#deleted[@]} > 0)); then
    log "retention (daily $keep_daily, weekly $keep_weekly): deleted ${deleted[*]}"
  else
    log "retention (daily $keep_daily, weekly $keep_weekly): nothing to delete"
  fi
}

ensure_backup_dir
if [[ $take_lock == true ]]; then
  yeh_lock "${BACKUP_LOCK_WAIT_SECONDS:-3600}"
fi

if [[ $prune_only == true ]]; then
  prune_backups || exit "$EXIT_FAILURE"
  exit 0
fi

require_docker
require_cmd sha256sum tar mkfifo timeout
[[ -f $YEH_DIR/docker-compose.yml ]] || die "$EXIT_USAGE" "YEH_DIR=$YEH_DIR has no docker-compose.yml"
project="$(compose_project)"
pg="$(running_container postgres)"
[[ -n $pg ]] || die "$EXIT_PREREQUISITE" "the postgres service of project '$project' is not running (docker compose up -d)"
pg_image="$(docker inspect -f '{{.Config.Image}}' "$pg")"
media_volume="$(compose_volume "$project" media)"
[[ -n $media_volume ]] || die "$EXIT_PREREQUISITE" "project '$project' has no media volume (has the stack been started?)"

started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
name="yeh-$(date -u -d "$started_at" +%Y%m%dT%H%M%SZ)${tag:+-$tag}"
final="$BACKUP_DIR/$name"
work="$BACKUP_DIR/.partial-$name"
[[ ! -e $final ]] || die "$EXIT_FAILURE" "$final already exists"

psql_pid=""
list_pid=""
finished=false
cleanup() {
  local status=$?
  set +e # a trap must run to the end
  [[ -z $psql_pid ]] || kill "$psql_pid" 2>/dev/null
  [[ -z $list_pid ]] || kill "$list_pid" 2>/dev/null
  if [[ $finished == false ]]; then
    rm -rf -- "$work"
    ((status == 0)) || log "backup failed (exit $status); nothing was kept"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# A crash of an earlier run leaves its .partial-* directory behind (we hold
# the lock, so none of them is in progress).
rm -rf -- "$BACKUP_DIR"/.partial-yeh-*
mkdir -m 700 "$work"

encryption=none
if age_recipients_file "$work/.recipients"; then
  require_cmd age
  age -e -R "$work/.recipients" -o /dev/null </dev/null 2>/dev/null \
    || die "$EXIT_USAGE" "age rejects the configured recipients (BACKUP_AGE_RECIPIENTS / BACKUP_AGE_RECIPIENTS_FILE)"
  encryption=age
fi
suffix=""
[[ $encryption == age ]] && suffix=".age"
encrypt() {
  if [[ $encryption == age ]]; then age -e -R "$work/.recipients"; else cat; fi
}

log "backing up project '$project' into $final (encryption: $encryption)"

# --- Media volume facts and compression -------------------------------------
probe="$(helper_run "$pg_image" "$media_volume" ro "set -eu
  stat -c '%u:%g %a' $YEH_HELPER_MOUNT
  du -sk $YEH_HELPER_MOUNT | cut -f1
  if command -v zstd >/dev/null 2>&1; then echo zstd; else echo gzip; fi" </dev/null)" \
  || die "$EXIT_FAILURE" "cannot read the media volume $media_volume"
media_owner_mode="$(sed -n 1p <<<"$probe")"
media_kib="$(sed -n 2p <<<"$probe")"
compression="${BACKUP_COMPRESSION:-auto}"
case "$compression" in
  auto) compression="$(sed -n 3p <<<"$probe")" ;;
  zstd)
    [[ "$(sed -n 3p <<<"$probe")" == zstd ]] || die "$EXIT_PREREQUISITE" "BACKUP_COMPRESSION=zstd but $pg_image has no zstd"
    ;;
  gzip) ;;
  *) die "$EXIT_USAGE" "BACKUP_COMPRESSION must be auto, zstd or gzip" ;;
esac
if [[ $compression == zstd ]]; then
  compress_cmd="zstd -q -T0 -3 -c"
  media_file="media.tar.zst$suffix"
else
  compress_cmd="gzip -1 -c"
  media_file="media.tar.gz$suffix"
fi
db_file="db.dump$suffix"

# --- Database: one exported snapshot for the counts and the dump -------------
coproc YEH_PSQL { psql_in "$pg" "$YEH_DB_NAME"; }
psql_pid=$YEH_PSQL_PID
psql_in_fd=${YEH_PSQL[1]}
psql_out_fd=${YEH_PSQL[0]}

# Sends SQL to the open session and prints its output up to a sentinel.
session_query() {
  local line
  printf '%s\n' "$@" "SELECT '__yeh_end__';" >&"$psql_in_fd"
  while IFS= read -r -t "${BACKUP_QUERY_TIMEOUT_SECONDS:-3600}" line <&"$psql_out_fd"; do
    [[ $line == __yeh_end__ ]] && return 0
    printf '%s\n' "$line"
  done
  return 1
}

session_query "BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY;" "SELECT pg_export_snapshot();" >"$work/.snapshot" \
  || die "$EXIT_FAILURE" "could not open a snapshot on the database"
snapshot="$(head -n 1 "$work/.snapshot")"
[[ $snapshot =~ ^[0-9A-F-]+$ ]] || die "$EXIT_FAILURE" "unexpected snapshot id from PostgreSQL"
session_query \
  "SELECT string_agg(format('SELECT %L || chr(9) || count(*) FROM public.%I', tablename, tablename), ' UNION ALL ' ORDER BY tablename) FROM pg_tables WHERE schemaname = 'public'" \
  '\gexec' >"$work/.counts" || die "$EXIT_FAILURE" "counting rows failed"
session_query \
  "SELECT coalesce(max(migration_name) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL), '') || '|' || count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) || '|' || count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) FROM _prisma_migrations;" \
  "SELECT pg_database_size(current_database()) || '|' || current_setting('server_version');" >"$work/.facts" \
  || die "$EXIT_FAILURE" "reading the migration state failed (is this a YourExperimenThub database?)"
# '|' (not a tab): read would merge an empty first field into the next one.
IFS='|' read -r migration_latest migrations_applied migrations_failed <<<"$(sed -n 1p "$work/.facts")"
IFS='|' read -r db_bytes pg_version <<<"$(sed -n 2p "$work/.facts")"
[[ -n $migration_latest ]] || die "$EXIT_FAILURE" "the database has no applied migration"
((migrations_failed == 0)) || warn "the database records $migrations_failed failed migration(s); backing it up anyway"

# Room for the dump and the archive (upper bound: database size + media) plus
# the floor, on the disk that probably also holds the live volumes.
free_bytes="$(free_space_bytes "$BACKUP_DIR")"
need_bytes=$((db_bytes + media_kib * 1024 + min_free_gb * 1024 * 1024 * 1024))
((free_bytes >= need_bytes)) \
  || die "$EXIT_FAILURE" "not enough disk space in $BACKUP_DIR: $((free_bytes / 1048576)) MiB free, up to $((need_bytes / 1048576)) MiB needed (database $((db_bytes / 1048576)) MiB + media $((media_kib / 1024)) MiB + BACKUP_MIN_FREE_GB=$min_free_gb)"

log "database: dumping snapshot $snapshot (migration $migration_latest, $((db_bytes / 1048576)) MiB on disk)"
docker exec "$pg" pg_dump -U "$YEH_DB_USER" -d "$YEH_DB_NAME" -Fc --snapshot="$snapshot" | encrypt >"$work/$db_file" \
  || die "$EXIT_FAILURE" "pg_dump failed"
session_query "COMMIT;" >/dev/null || die "$EXIT_FAILURE" "closing the snapshot transaction failed"
printf '\\q\n' >&"$psql_in_fd"
exec {psql_in_fd}>&-
wait "$psql_pid" || true
psql_pid=""

# The deletion journal (OPERATIONS.md "The deletion journal"), refreshed with
# every backup as well as by its 15-minute timer. Not part of the backup: a
# restore needs the entries NEWER than the backup it restores.
journal_save_from_db "$pg" "$YEH_DB_NAME" || warn "the deletion journal could not be copied to $DELETION_JOURNAL_FILE (scripts/deletion-journal.sh export)"

# --- Media: tar in a read-only helper, listed on the fly, compressed, (encrypted)
log "media: archiving volume $media_volume (~$((media_kib / 1024)) MiB, $compression)"
mkfifo "$work/.tar-stream"
{
  tar -tv --numeric-owner -f - >"$work/.tar-list"
  list_status=$?
  cat >/dev/null # drain what tar does not read (end-of-archive padding)
  exit "$list_status"
} <"$work/.tar-stream" &
list_pid=$!
helper_run "$pg_image" "$media_volume" ro "cd $YEH_HELPER_MOUNT && tar -cf - --exclude ./tmp ." </dev/null \
  | tee "$work/.tar-stream" \
  | docker run --rm -i --network none --security-opt no-new-privileges --cap-drop ALL \
    --label yeh.backup-helper=1 --entrypoint /bin/sh "$pg_image" -c "$compress_cmd" \
  | encrypt >"$work/$media_file" \
  || die "$EXIT_FAILURE" "archiving the media volume failed"
wait "$list_pid" || die "$EXIT_FAILURE" "listing the media archive failed"
list_pid=""
# "<size>\t<path>" per regular file; GNU and busybox listings put the size in
# field 3 and the name after five fields.
awk '$1 ~ /^-/ { size = $3; path = $0; for (i = 0; i < 5; i++) sub(/^[^ ]+ +/, "", path); sub(/^\.\//, "", path); print size "\t" path }' \
  "$work/.tar-list" | LC_ALL=C sort -t "$(printf '\t')" -k2,2 >"$work/media-index.tsv"
media_files="$(wc -l <"$work/media-index.tsv")"
media_bytes="$(awk -F '\t' '{ s += $1 } END { printf "%d", s }' "$work/media-index.tsv")"

# --- Manifest + checksums -------------------------------------------------------
git_commit=""
git_dirty=""
if command -v git >/dev/null 2>&1 && git -c safe.directory="$YEH_DIR" -C "$YEH_DIR" rev-parse --git-dir >/dev/null 2>&1; then
  git_commit="$(git -c safe.directory="$YEH_DIR" -C "$YEH_DIR" rev-parse HEAD 2>/dev/null || true)"
  if [[ -n "$(git -c safe.directory="$YEH_DIR" -C "$YEH_DIR" status --porcelain --untracked-files=no 2>/dev/null)" ]]; then
    git_dirty=true
  else
    git_dirty=false
  fi
fi
{
  printf '# YourExperimenThub backup manifest (scripts/backup.sh, OPERATIONS.md). key=value per line.\n'
  printf 'format=%s\n' "$YEH_BACKUP_FORMAT"
  printf 'name=%s\n' "$name"
  printf 'created_at=%s\n' "$started_at"
  printf 'completed_at=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'host=%s\n' "$(hostname 2>/dev/null || echo unknown)"
  printf 'compose_project=%s\n' "$project"
  printf 'git_commit=%s\n' "$git_commit"
  printf 'git_dirty=%s\n' "$git_dirty"
  printf 'postgres_image=%s\n' "$pg_image"
  printf 'postgres_version=%s\n' "$pg_version"
  printf 'db_name=%s\n' "$YEH_DB_NAME"
  printf 'db_snapshot=%s\n' "$snapshot"
  printf 'db_bytes=%s\n' "$db_bytes"
  printf 'migration_latest=%s\n' "$migration_latest"
  printf 'migrations_applied=%s\n' "$migrations_applied"
  printf 'encryption=%s\n' "$encryption"
  printf 'media_compression=%s\n' "$compression"
  printf 'media_owner=%s\n' "${media_owner_mode% *}"
  printf 'media_mode=%s\n' "${media_owner_mode#* }"
  printf 'media_files=%s\n' "$media_files"
  printf 'media_bytes=%s\n' "$media_bytes"
  printf 'file.db=%s\n' "$db_file"
  printf 'file.media=%s\n' "$media_file"
  printf 'file.media_index=media-index.tsv\n'
  for file in "$db_file" "$media_file" media-index.tsv; do
    printf 'size.%s=%s\n' "$file" "$(stat -c %s "$work/$file")"
    printf 'sha256.%s=%s\n' "$file" "$(sha256sum "$work/$file" | cut -d ' ' -f 1)"
  done
  awk -F '\t' 'NF == 2 && $2 ~ /^[0-9]+$/ { print "count." $1 "=" $2 }' "$work/.counts" | LC_ALL=C sort
} >"$work/manifest.txt"
[[ -n "$(manifest_counts "$work/manifest.txt")" ]] || die "$EXIT_FAILURE" "no row counts were recorded"
(cd "$work" && sha256sum "$db_file" "$media_file" media-index.tsv manifest.txt >SHA256SUMS)
rm -f -- "$work/.recipients" "$work/.snapshot" "$work/.counts" "$work/.facts" "$work/.tar-stream" "$work/.tar-list"
chmod 600 "$work"/*
mv -T -- "$work" "$final"
finished=true
log "done: $name — database $(stat -c %s "$final/$db_file") bytes, media $media_files file(s) / $media_bytes bytes → $(stat -c %s "$final/$media_file") bytes"

# --- Retention ------------------------------------------------------------------------
retention_refused=false
if [[ $prune == true ]]; then
  prune_backups || retention_refused=true
fi

# The privacy notice states how long backups are kept (PRIVACY_BACKUP_RETENTION_DAYS,
# served by the API): warn when this retention (plus one daily interval) exceeds it.
api="$(running_container api)"
if [[ -n $api ]]; then
  notice_days="$(docker exec "$api" wget -q -T 5 -O - http://127.0.0.1:3001/api/v1/capabilities 2>/dev/null \
    | sed -n 's/.*"backupRetentionDays":\([0-9]*\).*/\1/p' || true)"
  if [[ -n $notice_days ]] && ((notice_days < retention_days + 1)); then
    warn "the privacy notice says backups are kept at most $notice_days days, but BACKUP_KEEP_DAILY=$keep_daily / BACKUP_KEEP_WEEKLY=$keep_weekly keep them up to $((retention_days + 1)) days — raise PRIVACY_BACKUP_RETENTION_DAYS or lower the retention (OPERATIONS.md)"
  fi
fi

# --- Off-site copy -------------------------------------------------------------------------
if [[ $offsite == true && -n ${BACKUP_OFFSITE_CMD:-} ]]; then
  log "off-site copy: running BACKUP_OFFSITE_CMD for $name"
  if env BACKUP_PATH="$final" BACKUP_NAME="$name" BACKUP_DIR="$BACKUP_DIR" BACKUP_RETENTION_DAYS="$retention_days" \
    timeout "${BACKUP_OFFSITE_TIMEOUT_SECONDS:-21600}" sh -c "$BACKUP_OFFSITE_CMD" yeh-offsite "$final"; then
    log "off-site copy: done"
  else
    status=$?
    log "ERROR: off-site copy failed (exit $status); the local backup $name is kept"
    exit 4
  fi
fi
[[ $retention_refused == false ]] || die "$EXIT_FAILURE" "the backup $name is stored, but the retention did not run (see above)"
