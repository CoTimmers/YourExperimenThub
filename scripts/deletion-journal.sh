#!/usr/bin/env bash
# Keeps the deletion journal outside the database (OPERATIONS.md "The
# deletion journal"): merges the running stack's AccountDeletionJournal table
# into $DELETION_JOURNAL_FILE (default $BACKUP_DIR/deletion-journal.tsv; the
# format is described in scripts/backup-lib.sh), drops entries no backup can
# need any more, and runs the off-site hook when the file changed. A restore
# (scripts/restore.sh) replays the file, deleting again the accounts a backup
# brings back. The journal holds no personal data: time, random account id,
# account type, choice.
#
# Usage: scripts/deletion-journal.sh export   # run every 15 min by yeh-deletion-journal.timer
#        scripts/deletion-journal.sh show     # print the file
#
# Environment (/etc/yeh-backup.env): YEH_DIR, BACKUP_DIR, DELETION_JOURNAL_FILE,
# DELETION_JOURNAL_KEEP_DAYS (default: the stack's PRIVACY_BACKUP_RETENTION_DAYS
# + 1), DELETION_JOURNAL_OFFSITE_CMD (run with `sh -c`, the file as $1, when
# it changed; e.g. 'bash /opt/yourexperimenthub/infra/backup/offsite-rclone.sh').
#
# Exit status: 0 done (also when the stack is not running: nothing can be
# deleted then); 1 failed; 2 usage; 3 Docker missing; 4 the file is up to date
# but the off-site copy failed. `export` reports a failure (non-zero, which
# fires the alert) only on the 4th failed run in a row — an hour of the timer
# — and then once a day while it keeps failing, so a Docker outage or a
# restore that has the database dropped for a while does not alert every 15
# minutes; the runs in between log the error and exit 0.

set -euo pipefail

YEH_SCRIPT_NAME=deletion-journal
# shellcheck source-path=SCRIPTDIR source=backup-lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

usage() {
  sed -n '12,13p' "${BASH_SOURCE[0]}" | sed 's/^# //'
}

case "${1:-}" in
  show)
    [[ -f $DELETION_JOURNAL_FILE ]] || die "$EXIT_PREREQUISITE" "no deletion journal at $DELETION_JOURNAL_FILE"
    cat "$DELETION_JOURNAL_FILE"
    exit 0
    ;;
  export) ;;
  -h | --help) usage; exit 0 ;;
  *) usage >&2; exit "$EXIT_USAGE" ;;
esac

# Consecutive failed runs, counted in a file next to the journal; a success
# removes it. See "Exit status" above.
failures_file="$(dirname "$DELETION_JOURNAL_FILE")/.$(basename "$DELETION_JOURNAL_FILE").failures"
# shellcheck disable=SC2317,SC2329 # run by the EXIT trap
count_failures() {
  local status=$? failures
  trap - EXIT
  if ((status == 0)); then
    rm -f -- "$failures_file"
    exit 0
  fi
  failures="$(cat "$failures_file" 2>/dev/null || true)"
  [[ $failures =~ ^[0-9]+$ ]] || failures=0
  failures=$((failures + 1))
  { printf '%s\n' "$failures" >"$failures_file"; } 2>/dev/null || true
  if ((failures == 4 || failures % 96 == 0)); then
    log "failed $failures times in a row (every 15 minutes): alerting"
    exit "$status"
  fi
  log "failed (exit $status), $failures time(s) in a row; the alert fires at the 4th, then once a day"
  exit 0
}
trap count_failures EXIT

require_docker
require_cmd flock sha256sum
[[ -f $YEH_DIR/docker-compose.yml ]] || die "$EXIT_USAGE" "YEH_DIR=$YEH_DIR has no docker-compose.yml"
ensure_backup_dir

pg="$(running_container postgres)"
if [[ -z $pg ]]; then
  log "the postgres service is not running: nothing to export (no account can be deleted meanwhile)"
  exit 0
fi
journal_save_from_db "$pg" "$YEH_DB_NAME" || die "$EXIT_FAILURE" "reading the journal from the database failed"

# Off-site copy, when the file changed since the last successful one.
if [[ -n ${DELETION_JOURNAL_OFFSITE_CMD:-} ]]; then
  marker="$(dirname "$DELETION_JOURNAL_FILE")/.$(basename "$DELETION_JOURNAL_FILE").offsite-sha256"
  current="$(sha256sum "$DELETION_JOURNAL_FILE" | cut -d ' ' -f 1)"
  if [[ -f $marker && "$(cat "$marker")" == "$current" ]]; then
    log "off-site copy: unchanged since the last copy"
  elif env BACKUP_PATH="$DELETION_JOURNAL_FILE" BACKUP_DIR="$BACKUP_DIR" \
    timeout "${BACKUP_OFFSITE_TIMEOUT_SECONDS:-600}" sh -c "$DELETION_JOURNAL_OFFSITE_CMD" yeh-journal "$DELETION_JOURNAL_FILE"; then
    printf '%s\n' "$current" >"$marker"
    log "off-site copy: done"
  else
    log "ERROR: off-site copy of the deletion journal failed (exit $?)"
    exit 4
  fi
fi
