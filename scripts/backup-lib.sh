# shellcheck shell=bash
# Shared helpers of scripts/backup.sh, scripts/restore.sh and
# scripts/backup-verify.sh (sourced, never run). OPERATIONS.md documents the
# procedures, the variables and the backup format.
#
# What a backup is (format yeh-backup/1): one directory
#   $BACKUP_DIR/yeh-<UTC yyyymmddThhmmssZ>[-<tag>]/
#     db.dump[.age]              pg_dump -Fc of the database
#     media.tar.<zst|gz>[.age]   the media volume (upload spool tmp/ excluded)
#     media-index.tsv            "<size>\t<path>" of every file in the archive
#     manifest.txt               key=value: times, git commit, migration, row
#                                counts of every table, sizes, sha256
#     SHA256SUMS                 sha256sum -c format, every file above
# written under .partial-<name>/ and renamed when complete. Only the stateful
# parts are saved: the PostgreSQL database and the media volume. Images are
# rebuilt from the repository (executor environments from the requirements
# stored in the database).

YEH_BACKUP_FORMAT="yeh-backup/1"
YEH_BACKUP_NAME_RE='^yeh-[0-9]{8}T[0-9]{6}Z(-[a-z0-9-]+)?$'
# Mount point of volumes inside helper containers: a path that does not exist
# in the helper image, so Docker never copies image content into a new volume.
YEH_HELPER_MOUNT=/yeh-volume

# Exit codes shared by the three scripts (each script documents its own extras).
EXIT_FAILURE=1       # an operation failed, or a verification found a mismatch
EXIT_USAGE=2         # bad arguments or configuration
EXIT_PREREQUISITE=3  # Docker, the stack, a tool, a key or the backup is missing
EXIT_LOCKED=75       # another backup / restore / verification holds the lock

yeh_scripts_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# The Compose project directory (docker-compose.yml + the stack's .env).
YEH_DIR="${YEH_DIR:-$(cd "$yeh_scripts_dir/.." && pwd)}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/yourexperimenthub}"
# Fixed by docker-compose.yml (POSTGRES_USER / POSTGRES_DB).
YEH_DB_USER="${YEH_DB_USER:-yeh}"
YEH_DB_NAME="${YEH_DB_NAME:-yourexperimenthub}"
YEH_SCRIPT_NAME="${YEH_SCRIPT_NAME:-$(basename "$0" .sh)}"

# Logs go to stderr with a UTC timestamp (journald/cron keep them). Nothing
# secret is ever logged: no environment dump, no connection string, no key.
log() { printf '%s %s: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$YEH_SCRIPT_NAME" "$*" >&2; }
warn() { log "WARNING: $*"; }
die() {
  local code=$1
  shift
  log "ERROR: $*"
  exit "$code"
}

require_cmd() {
  local cmd
  for cmd in "$@"; do
    command -v "$cmd" >/dev/null 2>&1 || die "$EXIT_PREREQUISITE" "'$cmd' is required but not installed"
  done
}

require_uint() {
  local name=$1 value=$2
  [[ $value =~ ^[0-9]+$ ]] || die "$EXIT_USAGE" "$name must be a non-negative integer (got '$value')"
}

require_docker() {
  require_cmd docker
  docker info >/dev/null 2>&1 || die "$EXIT_PREREQUISITE" "the Docker daemon is not reachable"
}

# docker compose in the stack's project directory: it reads the stack's .env
# (secrets, COMPOSE_PROJECT_NAME, COMPOSE_FILE) itself, and honours
# COMPOSE_PROJECT_NAME / COMPOSE_FILE / COMPOSE_ENV_FILES from the environment.
dc() {
  (cd "$YEH_DIR" && docker compose --project-directory "$YEH_DIR" "$@")
}

# The Compose project name (volumes are named <project>_pgdata / _media).
compose_project() {
  local name
  # --no-interpolate: the name without resolving (or needing) the secrets.
  name="$(dc config --no-interpolate 2>/dev/null | sed -n 's/^name: *//p' | head -n 1)" || true
  if [[ -z $name ]]; then
    name="$(dc config 2>/dev/null | sed -n 's/^name: *//p' | head -n 1)" || true
  fi
  [[ -n $name ]] || die "$EXIT_USAGE" "cannot read the Compose project in $YEH_DIR (docker compose config fails: check the stack's .env / COMPOSE_FILE)"
  printf '%s\n' "$name"
}

# Id of the running container of a service, or nothing.
running_container() {
  local service=$1 id
  id="$(dc ps -q "$service" 2>/dev/null | head -n 1)" || true
  [[ -n $id ]] || return 0
  [[ "$(docker inspect -f '{{.State.Running}}' "$id" 2>/dev/null)" == true ]] && printf '%s\n' "$id"
  return 0
}

# Name of a project volume (by Compose labels), or nothing when absent.
compose_volume() {
  local project=$1 volume=$2
  docker volume ls -q \
    --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.volume=$volume" | head -n 1
}

# psql in a PostgreSQL container over its local socket (trust inside the
# container: no password anywhere), SQL on stdin. Extra arguments go to psql.
psql_in() {
  local container=$1 database=$2
  shift 2
  docker exec -i "$container" psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$YEH_DB_USER" -d "$database" "$@"
}

# One SQL command (stdin stays untouched: a terminal's typed input is not eaten).
psql_cmd() {
  local container=$1 database=$2 sql=$3
  shift 3
  psql_in "$container" "$database" "$@" -c "$sql" </dev/null
}

# Wait until a PostgreSQL container accepts TCP connections on loopback (the
# image's init phase runs a socket-only temporary server first).
wait_for_postgres() {
  local container=$1 timeout=${2:-120} waited=0
  until docker exec "$container" pg_isready -q -h 127.0.0.1 -U "$YEH_DB_USER" -d "$YEH_DB_NAME" >/dev/null 2>&1; do
    ((waited >= timeout)) && return 1
    sleep 1
    waited=$((waited + 1))
  done
}

# --- Locking -------------------------------------------------------------------
# One lock for backup, restore and verification: a backup must not run while a
# restore rewrites the database (it would save a half-restored state, then
# prune a good backup), and a verification must not see its backup pruned.
yeh_lock() {
  local wait_seconds=${1:-0} lockfile="$BACKUP_DIR/.lock"
  require_cmd flock
  exec 9<>"$lockfile" || die "$EXIT_FAILURE" "cannot open the lock file $lockfile"
  if ! flock -n 9; then
    log "waiting up to ${wait_seconds}s for the lock ($(tr '\n' ' ' <"$lockfile" 2>/dev/null))"
    flock -w "$wait_seconds" 9 || die "$EXIT_LOCKED" "another backup, restore or verification is running (lock $lockfile)"
  fi
  printf 'pid=%s script=%s since=%s\n' "$$" "$YEH_SCRIPT_NAME" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$lockfile"
}

# Free bytes of the file system that holds a path (which must exist).
free_space_bytes() {
  df -P -B1 "$1" | awk 'NR == 2 { print $4 }'
}

# --- Backup directory ------------------------------------------------------------
ensure_backup_dir() {
  umask 077
  mkdir -p "$BACKUP_DIR" || die "$EXIT_FAILURE" "cannot create BACKUP_DIR $BACKUP_DIR"
  chmod 700 "$BACKUP_DIR" 2>/dev/null || true
}

# Complete backups (directory + manifest), oldest first.
list_backups() {
  local entry name
  [[ -d $BACKUP_DIR ]] || return 0
  for entry in "$BACKUP_DIR"/yeh-*; do
    [[ -d $entry && -f $entry/manifest.txt ]] || continue
    name="$(basename "$entry")"
    [[ $name =~ $YEH_BACKUP_NAME_RE ]] && printf '%s\n' "$name"
  done | LC_ALL=C sort
}

# A backup given as a path, a name inside BACKUP_DIR, or `latest`: the newest
# UNTAGGED backup (the nightly ones). Tagged backups (--tag: pre-restore,
# before-upgrade, …) are chosen by name only — a pre-restore safety backup
# is always the newest, and `latest` must never mean the data a restore was
# replacing.
resolve_backup() {
  local arg=$1 name
  if [[ $arg == latest ]]; then
    name="$(list_backups | grep -E '^yeh-[0-9]{8}T[0-9]{6}Z$' | tail -n 1)" || true
    [[ -n $name ]] || die "$EXIT_PREREQUISITE" "no untagged backup in $BACKUP_DIR (name a tagged one explicitly)"
    printf '%s\n' "$BACKUP_DIR/$name"
  elif [[ -d $arg ]]; then
    (cd "$arg" && pwd)
  elif [[ -d $BACKUP_DIR/$arg ]]; then
    printf '%s\n' "$BACKUP_DIR/$arg"
  else
    die "$EXIT_PREREQUISITE" "backup not found: $arg (a directory, a name in $BACKUP_DIR, or latest)"
  fi
}

# Epoch seconds of a backup name (yeh-20260930T021500Z…).
backup_epoch() {
  local ts=${1#yeh-}
  date -u -d "${ts:0:4}-${ts:4:2}-${ts:6:2} ${ts:9:2}:${ts:11:2}:${ts:13:2}" +%s
}

manifest_get() {
  local manifest=$1 key=$2
  sed -n "s/^${key//./\\.}=//p" "$manifest" | head -n 1
}

# The files a manifest lists (db, media, media index), each checked against
# SHA256SUMS; fails on any mismatch, missing or unlisted file.
verify_checksums() {
  local dir=$1 listed
  [[ -f $dir/SHA256SUMS && -f $dir/manifest.txt ]] || { log "missing SHA256SUMS or manifest.txt in $dir"; return 1; }
  [[ "$(manifest_get "$dir/manifest.txt" format)" == "$YEH_BACKUP_FORMAT" ]] \
    || { log "unknown backup format in $dir/manifest.txt (expected $YEH_BACKUP_FORMAT)"; return 1; }
  for listed in "$(manifest_get "$dir/manifest.txt" file.db)" "$(manifest_get "$dir/manifest.txt" file.media)" \
    "$(manifest_get "$dir/manifest.txt" file.media_index)" manifest.txt; do
    if [[ -z $listed ]] || ! grep -Eq "^[0-9a-f]{64}  ${listed//./\\.}\$" "$dir/SHA256SUMS"; then
      log "SHA256SUMS does not cover '${listed:-?}'"
      return 1
    fi
    # The manifest's own record of each data file agrees with SHA256SUMS.
    [[ $listed == manifest.txt ]] && continue
    if [[ "$(manifest_get "$dir/manifest.txt" "sha256.$listed")" != "$(grep -E "  ${listed//./\\.}\$" "$dir/SHA256SUMS" | cut -d ' ' -f 1)" ]]; then
      log "the manifest's sha256.$listed differs from SHA256SUMS"
      return 1
    fi
  done
  (cd "$dir" && sha256sum --quiet --strict -c SHA256SUMS) >&2 || { log "checksum mismatch in $dir"; return 1; }
}

# --- Encryption (age) ----------------------------------------------------------------
# Writes the recipients (BACKUP_AGE_RECIPIENTS: age1… public keys separated by
# spaces, commas or newlines; BACKUP_AGE_RECIPIENTS_FILE: an age recipients
# file, ssh keys allowed) to $1. Returns 1 when none is configured.
age_recipients_file() {
  local out=$1 key recipients="${BACKUP_AGE_RECIPIENTS:-}"
  : >"$out"
  for key in ${recipients//,/ }; do
    [[ $key =~ ^age1[0-9a-z]{20,}$ ]] || die "$EXIT_USAGE" "BACKUP_AGE_RECIPIENTS holds something that is not an age1… public key (use BACKUP_AGE_RECIPIENTS_FILE for ssh keys)"
    printf '%s\n' "$key" >>"$out"
  done
  if [[ -n ${BACKUP_AGE_RECIPIENTS_FILE:-} ]]; then
    [[ -r $BACKUP_AGE_RECIPIENTS_FILE ]] || die "$EXIT_USAGE" "BACKUP_AGE_RECIPIENTS_FILE is not readable: $BACKUP_AGE_RECIPIENTS_FILE"
    grep -v '^[[:space:]]*\(#\|$\)' "$BACKUP_AGE_RECIPIENTS_FILE" >>"$out" || true
  fi
  [[ -s $out ]]
}

# Stream a backup file to stdout, decrypting it when the backup is encrypted
# (BACKUP_AGE_IDENTITY: path of the age identity file).
backup_cat() {
  local dir=$1 file=$2
  if [[ "$(manifest_get "$dir/manifest.txt" encryption)" == age ]]; then
    age -d -i "${BACKUP_AGE_IDENTITY:?}" "$dir/$file"
  else
    cat "$dir/$file"
  fi
}

# Before touching anything: the backup is encrypted → age and a readable
# identity are needed, and the identity must open the (small) database file.
check_decryptable() {
  local dir=$1
  [[ "$(manifest_get "$dir/manifest.txt" encryption)" == age ]] || return 0
  require_cmd age
  [[ -n ${BACKUP_AGE_IDENTITY:-} && -r ${BACKUP_AGE_IDENTITY:-} ]] \
    || die "$EXIT_PREREQUISITE" "$(basename "$dir") is encrypted: set BACKUP_AGE_IDENTITY to the path of the age identity (private key) file"
  age -d -i "$BACKUP_AGE_IDENTITY" -o /dev/null "$dir/$(manifest_get "$dir/manifest.txt" file.db)" \
    || die "$EXIT_PREREQUISITE" "BACKUP_AGE_IDENTITY cannot decrypt $(basename "$dir") (wrong key?)"
}

# --- Helper containers -----------------------------------------------------------------
# Throwaway containers of the stack's own PostgreSQL image (busybox tar, zstd,
# gzip), never networked. The volume is mounted at $YEH_HELPER_MOUNT.
helper_run() {
  local image=$1 volume=$2 mode=$3
  shift 3
  local -a caps=(--cap-drop ALL --cap-add DAC_READ_SEARCH)
  # Extraction restores owners and modes: it needs the default capabilities.
  [[ $mode == rw ]] && caps=()
  docker run --rm -i --network none --security-opt no-new-privileges "${caps[@]}" \
    --label yeh.backup-helper=1 --entrypoint /bin/sh \
    -v "$volume:$YEH_HELPER_MOUNT:$mode" "$image" -c "$@"
}

# "<size>\t<path>" of every regular file of a volume (paths relative to its
# root, upload spool tmp/ excluded), sorted by path.
volume_listing() {
  local image=$1 volume=$2
  helper_run "$image" "$volume" ro "set -eu
    cd $YEH_HELPER_MOUNT
    find . -path ./tmp -prune -o -type f -exec stat -c '%s %n' {} +" </dev/null \
    | sed -E 's#^([0-9]+) \./#\1\t#' | LC_ALL=C sort -t "$(printf '\t')" -k2,2
}

# Media files the database references (keep in step with the schema: every
# column holding a StorageAdapter key). "<kind>\t<path>\t<size>" (size -1 when
# the database does not record it).
db_media_references() {
  local container=$1 database=$2
  psql_cmd "$container" "$database" \
    "SELECT 'video', \"filePath\", \"fileSize\" FROM \"Video\"
     UNION ALL SELECT 'thumbnail', \"thumbPath\", -1 FROM \"Video\" WHERE \"thumbPath\" IS NOT NULL" \
    -F "$(printf '\t')"
}

# Compares a restored volume listing with the backup's media index and the
# restored database's references. Prints findings; returns 1 on a mismatch.
# `lenient` (restore): referenced files missing from the backup itself are a
# warning — the backup is what it is — instead of a mismatch.
check_media() {
  local listing=$1 index=$2 references=$3 mode=${4:-strict} status=0 differences dangling orphans
  differences="$(diff <(LC_ALL=C sort "$index") <(LC_ALL=C sort "$listing") | grep -c '^[<>]' || true)"
  if ((differences > 0)); then
    log "media: $differences line(s) differ between the backup's media index and the restored files:"
    diff <(LC_ALL=C sort "$index") <(LC_ALL=C sort "$listing") | grep '^[<>]' | head -n 20 >&2 || true
    status=1
  fi
  # Every referenced file present, videos with the size the database recorded.
  # FILENAME == ARGV[1], not NR == FNR: the first file may be empty.
  dangling="$(awk -F '\t' 'FILENAME == ARGV[1] { size[$2] = $1; next }
    !($2 in size) { print $1 " " $2 ": missing"; next }
    $3 >= 0 && size[$2] != $3 { print $1 " " $2 ": " size[$2] " bytes, the database says " $3 }' \
    "$listing" "$references")"
  if [[ -n $dangling ]]; then
    log "media: $(wc -l <<<"$dangling") file(s) referenced by the database are missing or have the wrong size (a video deleted while the backup ran leaves one; anything else is damage):"
    head -n 20 <<<"$dangling" >&2
    [[ $mode == lenient ]] || status=1
  fi
  orphans="$(awk -F '\t' 'FILENAME == ARGV[1] { used[$2] = 1; next } !($2 in used) { n++ } END { print n + 0 }' "$references" "$listing")"
  ((orphans == 0)) || log "media: $orphans file(s) no database row references (uploads that finished while the backup ran; harmless)"
  return "$status"
}

# Row count of every table of the public schema, "<table>\t<count>", sorted.
db_row_counts() {
  local container=$1 database=$2
  psql_in "$container" "$database" -F "$(printf '\t')" <<'SQL' | LC_ALL=C sort
SELECT string_agg(format('SELECT %L, count(*) FROM public.%I', tablename, tablename), ' UNION ALL ' ORDER BY tablename)
FROM pg_tables WHERE schemaname = 'public'
\gexec
SQL
}

# The manifest's count.<table>=<n> lines as "<table>\t<n>", sorted.
manifest_counts() {
  awk '/^count\./ { line = substr($0, 7); eq = index(line, "="); print substr(line, 1, eq - 1) "\t" substr(line, eq + 1) }' "$1" | LC_ALL=C sort
}

# Latest applied Prisma migration of a database and how many failed ones it has.
db_migration_state() {
  local container=$1 database=$2
  psql_cmd "$container" "$database" \
    "SELECT coalesce(max(migration_name) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL), ''),
            count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)
     FROM _prisma_migrations" \
    -F "$(printf '\t')"
}

# Restored database vs manifest: migration and every table's row count.
check_database() {
  local container=$1 database=$2 manifest=$3 state latest failed expected counts status=0
  state="$(db_migration_state "$container" "$database")" || { log "database: no _prisma_migrations table"; return 1; }
  latest="${state%%$'\t'*}"
  failed="${state##*$'\t'}"
  expected="$(manifest_get "$manifest" migration_latest)"
  if [[ $latest != "$expected" ]]; then
    log "database: latest migration '$latest', manifest says '$expected'"
    status=1
  fi
  if [[ $failed != 0 ]]; then
    log "database: $failed failed migration(s) recorded"
    status=1
  fi
  counts="$(db_row_counts "$container" "$database")" || { log "database: counting rows failed"; return 1; }
  if ! diff <(manifest_counts "$manifest") <(printf '%s\n' "$counts") >/dev/null; then
    log "database: row counts differ from the manifest (< manifest, > restored):"
    diff <(manifest_counts "$manifest") <(printf '%s\n' "$counts") | grep '^[<>]' | head -n 40 >&2 || true
    status=1
  fi
  return "$status"
}

# --- Deletion journal ----------------------------------------------------------------
# A copy, outside the database, of its AccountDeletionJournal table (one line
# per account deletion: time, random account id, account type, choice — no
# personal data; OPERATIONS.md "The deletion journal"). A restore brings back
# the accounts deleted after the backup was taken; restore.sh replays this
# file to delete them again. Kept next to the backups (it must survive the
# loss of the database and `docker compose down -v`), refreshed by
# scripts/deletion-journal.sh (timer, every 15 minutes), by every backup and
# by restore.sh before it replaces the database.
#
# Format yeh-deletion-journal/1 (the API's parser: backend
# src/modules/account/deletion-journal.ts), one entry per line:
#   <requestedAt, ISO 8601 UTC with ms>\t<accountId>\t<researcher|participant>\t<withdraw|anonymize|->
DELETION_JOURNAL_FILE="${DELETION_JOURNAL_FILE:-$BACKUP_DIR/deletion-journal.tsv}"
YEH_JOURNAL_HEADER="# yeh-deletion-journal/1: requestedAt, accountId, accountType, choice (tab-separated). OPERATIONS.md \"The deletion journal\"."

# The journal rows of a database, one entry per line (no header); nothing
# when the table does not exist (a database older than the journal).
db_deletion_journal() {
  local container=$1 database=$2 exists
  exists="$(psql_cmd "$container" "$database" "SELECT to_regclass('public.\"AccountDeletionJournal\"') IS NOT NULL")" || return 1
  [[ $exists == t ]] || return 0
  psql_cmd "$container" "$database" \
    "SELECT to_char(\"requestedAt\", 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') || chr(9) || \"accountId\" || chr(9) || \"accountType\" || chr(9) || coalesce(\"choice\"::text, '-')
     FROM \"AccountDeletionJournal\" ORDER BY \"requestedAt\", \"accountId\""
}

# Merges journal entries read on stdin into the journal file: the union by
# account id (the earliest entry wins), entries requested more than
# <keep_days> days ago dropped (0 = keep everything), malformed lines refused,
# written atomically (0600) under the journal's own lock. Prints the number of
# entries the file holds.
journal_merge() {
  local file=$1 keep_days=$2 cutoff="" tmp count
  require_uint "keep days" "$keep_days"
  if ((keep_days > 0)); then
    cutoff="$(date -u -d "@$(($(date -u +%s) - keep_days * 86400))" +%Y-%m-%dT%H:%M:%S.000Z)"
  fi
  mkdir -p "$(dirname "$file")"
  (
    umask 077
    exec 8<>"$(dirname "$file")/.$(basename "$file").lock" || exit 1
    flock -w 300 8 || { log "the deletion journal $file is locked by another run"; exit 1; }
    tmp="$(mktemp "$file.XXXXXX")" || exit 1
    # New entries first on stdin, then the file's: validated, deduplicated by
    # account id keeping the earliest time, pruned, sorted by time.
    if ! { cat; if [[ -f $file ]]; then grep -v '^#' "$file" || true; fi; } \
      | awk -F '\t' -v cutoff="$cutoff" '
          NF == 0 || $0 ~ /^[[:space:]]*$/ { next }
          # (No {n} intervals in these patterns: older mawk, the default awk
          # of Debian and Ubuntu, does not know them.)
          !(NF == 4 && $1 ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9](\.[0-9]+)?Z$/ \
            && $2 ~ /^[A-Za-z0-9_-]+$/ && length($2) <= 64 \
            && (($3 == "participant" && ($4 == "withdraw" || $4 == "anonymize")) || ($3 == "researcher" && $4 == "-"))) {
            printf "malformed deletion journal line: %s\n", $0 > "/dev/stderr"; bad = 1; next
          }
          !($2 in time) || $1 < time[$2] { time[$2] = $1; line[$2] = $0 }
          END {
            if (bad) exit 1
            for (id in line) if (cutoff == "" || time[id] >= cutoff) print line[id]
          }' \
      | LC_ALL=C sort -t "$(printf '\t')" -k1,1 -k2,2 >"$tmp.body"; then
      rm -f -- "$tmp" "$tmp.body"
      exit 1
    fi
    { printf '%s\n' "$YEH_JOURNAL_HEADER"; cat "$tmp.body"; } >"$tmp"
    count="$(wc -l <"$tmp.body")"
    rm -f -- "$tmp.body"
    chmod 600 "$tmp"
    mv -f -- "$tmp" "$file"
    printf '%s\n' "$count"
  )
}

# Days the journal keeps an entry: DELETION_JOURNAL_KEEP_DAYS, else the
# stack's PRIVACY_BACKUP_RETENTION_DAYS + 1 (no backup that could hold the
# account is left after that), else 0 (keep everything) when it cannot be
# read.
journal_keep_days() {
  local days
  if [[ -n ${DELETION_JOURNAL_KEEP_DAYS:-} ]]; then
    require_uint DELETION_JOURNAL_KEEP_DAYS "$DELETION_JOURNAL_KEEP_DAYS"
    printf '%s\n' "$((10#$DELETION_JOURNAL_KEEP_DAYS))"
    return 0
  fi
  days="$(dc config 2>/dev/null | sed -n 's/^ *PRIVACY_BACKUP_RETENTION_DAYS: *"\{0,1\}\([0-9][0-9]*\)"\{0,1\} *$/\1/p' | head -n 1)" || true
  if [[ -n $days ]]; then
    printf '%s\n' "$((10#$days + 1))"
  else
    printf '0\n'
  fi
}

# Saves a database's journal into the journal file (see above). Returns 1
# when the database cannot be read.
journal_save_from_db() {
  local container=$1 database=$2 entries count
  entries="$(db_deletion_journal "$container" "$database")" || return 1
  count="$(printf '%s' "${entries:+$entries$'\n'}" | journal_merge "$DELETION_JOURNAL_FILE" "$(journal_keep_days)")" || return 1
  log "deletion journal: $DELETION_JOURNAL_FILE holds $count entr$( ((count == 1)) && echo y || echo ies) ($(printf '%s' "${entries:+$entries$'\n'}" | grep -c . || true) in the database)"
}
