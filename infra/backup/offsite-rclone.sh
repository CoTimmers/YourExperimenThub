#!/usr/bin/env bash
# Example off-site hook for scripts/backup.sh (BACKUP_OFFSITE_CMD, see
# yeh-backup.env.example and OPERATIONS.md "Off-site copies"): copies the new
# backup to an rclone remote, checks the copy, and deletes remote backups
# older than the retention, so off-site copies expire like the local ones and
# the privacy notice's backup retention (PRIVACY_BACKUP_RETENTION_DAYS) holds
# for both.
#
# Needs rclone configured for root (`rclone config`: a provider and region you
# have a data processing agreement for) and, in /etc/yeh-backup.env:
#   BACKUP_OFFSITE_REMOTE     e.g. offsite:yourexperimenthub-backups (a path
#                             holding nothing else)
#   BACKUP_OFFSITE_KEEP_DAYS  remote backups older than this are deleted
#                             (default: BACKUP_RETENTION_DAYS from backup.sh,
#                             28 with the defaults)
#   BACKUP_OFFSITE_PRUNE      true (default) | false when the remote expires
#                             objects itself (lifecycle rule, object lock) and
#                             the server's credentials cannot delete
# Remote backups are selected by the timestamp in their name, never by what
# is missing locally: a new, empty server after a disaster deletes nothing
# recent. Unencrypted backups are refused (set BACKUP_AGE_RECIPIENTS) unless
# BACKUP_OFFSITE_ALLOW_PLAINTEXT=true.
#
# Also the off-site hook of scripts/deletion-journal.sh
# (DELETION_JOURNAL_OFFSITE_CMD): given a FILE (the deletion journal) instead
# of a backup directory, it replaces <remote>/<file name> with it and checks
# the copy. The journal holds no personal data (time, random account id,
# account type, choice), so it is copied as is.

set -euo pipefail

src="${1:-${BACKUP_PATH:?BACKUP_PATH is not set: this hook is run by scripts/backup.sh}}"
remote="${BACKUP_OFFSITE_REMOTE:?set BACKUP_OFFSITE_REMOTE, e.g. offsite:yourexperimenthub-backups}"
remote="${remote%/}"
name="$(basename "$src")"

if [[ -f $src ]]; then
  command -v rclone >/dev/null 2>&1 || { echo "offsite-rclone: rclone is not installed" >&2; exit 1; }
  rclone copyto "$src" "$remote/$name"
  rclone cat "$remote/$name" | cmp -s - "$src" || { echo "offsite-rclone: the remote copy of $name differs" >&2; exit 1; }
  echo "offsite-rclone: copied $name to $remote"
  exit 0
fi
keep_days="${BACKUP_OFFSITE_KEEP_DAYS:-${BACKUP_RETENTION_DAYS:-28}}"
[[ $keep_days =~ ^[0-9]+$ ]] || { echo "offsite-rclone: BACKUP_OFFSITE_KEEP_DAYS must be a number of days" >&2; exit 2; }
command -v rclone >/dev/null 2>&1 || { echo "offsite-rclone: rclone is not installed" >&2; exit 1; }

if ! grep -qx 'encryption=age' "$src/manifest.txt" && [[ ${BACKUP_OFFSITE_ALLOW_PLAINTEXT:-false} != true ]]; then
  echo "offsite-rclone: $name is not encrypted; set BACKUP_AGE_RECIPIENTS (or BACKUP_OFFSITE_ALLOW_PLAINTEXT=true)" >&2
  exit 1
fi

rclone copy --immutable "$src" "$remote/$name"
rclone check --one-way "$src" "$remote/$name"
echo "offsite-rclone: copied $name to $remote"

if [[ ${BACKUP_OFFSITE_PRUNE:-true} == true ]]; then
  cutoff=$(($(date -u +%s) - keep_days * 86400))
  rclone lsf --dirs-only "$remote" | while IFS= read -r dir; do
    dir="${dir%/}"
    [[ $dir =~ ^yeh-([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z(-[a-z0-9-]+)?$ ]] || continue
    taken="$(date -u -d "${BASH_REMATCH[1]}-${BASH_REMATCH[2]}-${BASH_REMATCH[3]} ${BASH_REMATCH[4]}:${BASH_REMATCH[5]}:${BASH_REMATCH[6]}" +%s)"
    if ((taken < cutoff)) && [[ $dir != "$name" ]]; then
      rclone purge "$remote/$dir"
      echo "offsite-rclone: deleted $dir (older than $keep_days days)"
    fi
  done
fi
