#!/usr/bin/env bash
# Failure alert of the backup jobs: runs BACKUP_ALERT_CMD (from
# /etc/yeh-backup.env) with `sh -c`, the failed job as $1 and its last log
# lines on stdin. systemd: yeh-backup-alert@.service (OnFailure= of the backup
# and verification services) passes the unit name and reads the journal;
# cron: pass the log file as $2. The logs hold no secret. OPERATIONS.md "Alerts".
#
# Usage: alert.sh <failed unit or job> [log file]

set -euo pipefail

job="${1:?usage: alert.sh <failed unit or job> [log file]}"
log_file="${2:-}"
if [[ -z ${BACKUP_ALERT_CMD:-} ]]; then
  echo "yeh-backup-alert: $job failed; set BACKUP_ALERT_CMD in /etc/yeh-backup.env to be notified" >&2
  exit 0
fi
{
  echo "$job failed on $(hostname) at $(date -u +%Y-%m-%dT%H:%M:%SZ)."
  echo
  if [[ -n $log_file ]]; then
    tail -n 30 "$log_file" 2>/dev/null || true
  else
    journalctl -u "$job" -n 30 --no-pager -o cat 2>/dev/null || true
  fi
} | sh -c "$BACKUP_ALERT_CMD" yeh-alert "$job"
