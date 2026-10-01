#!/usr/bin/env bash
# End-to-end test of scripts/backup.sh, scripts/restore.sh and
# scripts/backup-verify.sh against a real Compose stack of this repository:
# an isolated project (unique name, frontend on 127.0.0.1:$TEST_HTTP_PORT, its
# own subnet, throwaway secrets, uploads enabled, image tags of its own),
# removed afterwards together with everything the test created in Docker.
#
#   1. builds and starts the stack; scripts/backup-test-data.mjs creates
#      accounts, an uploaded video, comments, a study with a participant,
#      interactions and questionnaire answers;
#   2. backup (unencrypted, zstd) → backup-verify (refused, before anything
#      is created, when Docker's disk lacks room); data changed after it,
#      including an account deletion, copied out by scripts/deletion-journal.sh
#      (and its off-site hook); a restore without --force is refused;
#   3. disaster: `docker compose down -v` (database and media volumes gone),
#      restore → the API shows the backed-up data again, media byte for byte,
#      and none of the later changes — the account deleted after the backup
#      is deleted again by the journal replay (with its study data);
#   4. with `age` installed: an encrypted (gzip) backup; verification without
#      the key fails (exit 3), --integrity-only passes, with the key passes
#      (without age this part is skipped, and says so); then restore --force
#      of it (else of the first backup) over the running stack scaled to two
#      api replicas: safety backup taken, replicas back, data checked again;
#      `latest` then still names that backup, not the newer safety backup;
#   5. a damaged backup is refused by backup-verify and restore (exit 1),
#      the stack untouched; a backup whose row count or media index was
#      altered (checksums recomputed) fails verification; a backup taken by
#      newer code (unknown migration) and one older than the deletion
#      journal's coverage are refused before anything changes; the off-site hook
#      (copy, then failure → exit 4); the lock (exit 75); the retention on 60
#      days of synthetic backups (plus same-day and tagged ones);
#   6. nothing printed contains the stack's secrets; nothing is left in Docker.
#
# Usage: scripts/test-backup-restore.sh
# Environment: TEST_HTTP_PORT (default 18081), TEST_EDGE_SUBNET (default: a
# free 10.24x.y.0/24), KEEP_TEST_IMAGES=1 (keep the yeh-backup-test-* images
# for a faster rerun), TEST_LOG_DIR (on failure: the stack's Compose logs and
# this test's output are copied there first — CI uploads them), TMPDIR. Needs Docker with Compose >= 2.24, Node >= 20,
# flock, sha256sum; age is optional.

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
scripts="$repo_root/scripts"
port="${TEST_HTTP_PORT:-18081}"
project="yeh-backup-test-$(date +%s)-$$"
base_url="http://127.0.0.1:$port"
work="$(mktemp -d "${TMPDIR:-/tmp}/yeh-backup-test.XXXXXX")"
chmod 700 "$work"
images=(yeh-backup-test-api:local yeh-backup-test-frontend:local yeh-backup-test-recommender:local)

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
pass() { printf '\033[32mPASS\033[0m  %s\n' "$*"; }
fail() {
  printf '\033[31mFAIL\033[0m  %s\n' "$*" >&2
  exit 1
}
# Runs a command and checks its exit status.
expect_status() {
  local expected=$1 description=$2 status=0
  shift 2
  "$@" || status=$?
  ((status == expected)) || fail "$description: exit $status, expected $expected"
  pass "$description (exit $status)"
}
random_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }

if ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1; then fail "Docker is required"; fi
command -v node >/dev/null || fail "Node.js is required"
for tool in flock sha256sum; do command -v "$tool" >/dev/null || fail "$tool is required"; done

docker_state() {
  {
    docker ps -a --format 'container {{.Names}}'
    docker volume ls --format 'volume {{.Name}}'
    docker network ls --format 'network {{.Name}}'
  } | LC_ALL=C sort
}
docker_state >"$work/docker-before"

# --- The isolated stack -----------------------------------------------------------
subnet="${TEST_EDGE_SUBNET:-}"
if [[ -z $subnet ]]; then
  # shellcheck disable=SC2046 # one argument per network id
  used="$(docker network inspect $(docker network ls -q) --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null || true)"
  for candidate in 10.241 10.242 10.243 10.244 10.245 10.246 10.247 10.248; do
    subnet="$candidate.$((RANDOM % 250)).0/24"
    grep -qF "$subnet" <<<"$used" || break
  done
fi
jwt_secret="$(random_hex 48)"
data_key_secret="$(random_hex 48)"
postgres_password="$(random_hex 24)"
cat >"$work/stack.env" <<EOF
JWT_SECRET=$jwt_secret
DATA_KEY_SECRET=$data_key_secret
POSTGRES_PASSWORD=$postgres_password
ALLOW_OPEN_RESEARCHER_SIGNUP=true
COOKIE_SECURE=false
PUBLIC_APP_URL=$base_url
CORS_ORIGIN=$base_url
API_IMAGE=${images[0]}
EDGE_SUBNET=$subnet
VIDEO_UPLOADS_ENABLED=true
MEDIA_MIN_FREE_GB=0
PRIVACY_OPERATOR_NAME=Backup test
PRIVACY_CONTACT_EMAIL=privacy@example.org
PRIVACY_BACKUP_RETENTION_DAYS=30
EOF
cat >"$work/override.yml" <<EOF
# scripts/test-backup-restore.sh: loopback port and image tags of its own.
services:
  frontend:
    image: ${images[1]}
    ports: !override
      - "127.0.0.1:$port:8080"
  recommender:
    image: ${images[2]}
EOF
export COMPOSE_PROJECT_NAME="$project"
export COMPOSE_FILE="$repo_root/docker-compose.yml:$work/override.yml"
export COMPOSE_ENV_FILES="$work/stack.env"
export YEH_DIR="$repo_root"
export BACKUP_DIR="$work/backups"
export BACKUP_LOCK_WAIT_SECONDS=5
unset BACKUP_AGE_RECIPIENTS BACKUP_AGE_RECIPIENTS_FILE BACKUP_AGE_IDENTITY BACKUP_OFFSITE_CMD BACKUP_COMPRESSION \
  BACKUP_KEEP_DAILY BACKUP_KEEP_WEEKLY BACKUP_VERIFY_MODE
dc() { docker compose --project-directory "$repo_root" "$@"; }

cleanup() {
  local status=$?
  set +e
  say "teardown"
  # On failure, keep what explains it (CI uploads TEST_LOG_DIR as an artifact).
  if ((status != 0)) && [[ -n ${TEST_LOG_DIR:-} ]]; then
    mkdir -p "$TEST_LOG_DIR"
    dc ps -a >"$TEST_LOG_DIR/compose-ps.txt" 2>&1
    dc logs --no-color --timestamps >"$TEST_LOG_DIR/compose.log" 2>&1
    cp "$work/output.log" "$TEST_LOG_DIR/output.log" 2>/dev/null
    echo "logs kept in $TEST_LOG_DIR"
  fi
  dc down -v --remove-orphans --timeout 20 >/dev/null 2>&1
  # Leftovers of an interrupted verification of this test's backups only.
  scope="$(printf '%s' "$BACKUP_DIR" | sha256sum | cut -c1-16)"
  docker ps -aq --filter "label=yeh.backup-verify.scope=$scope" | xargs -r docker rm -f -v >/dev/null 2>&1
  docker volume ls -q --filter "label=yeh.backup-verify.scope=$scope" | xargs -r docker volume rm -f >/dev/null 2>&1
  if [[ ${KEEP_TEST_IMAGES:-0} != 1 ]]; then
    docker image rm "${images[@]}" >/dev/null 2>&1
  fi
  # Logs without secrets: nothing the scripts printed contains the stack's.
  if grep -qF -e "$jwt_secret" -e "$postgres_password" "$work/output.log" 2>/dev/null; then
    printf '\033[31mFAIL\033[0m  a secret of the stack appears in the output\n' >&2
    status=1
  fi
  docker_state >"$work/docker-after"
  local leaked
  leaked="$(comm -13 "$work/docker-before" "$work/docker-after" | grep -E "$project|yeh-backup-verify" || true)"
  rm -rf -- "$work"
  if [[ -n $leaked ]]; then
    printf '\033[31mFAIL\033[0m  Docker resources left behind:\n%s\n' "$leaked" >&2
    status=1
  else
    echo "no Docker resource of the test is left"
  fi
  if ((status == 0)); then
    printf '\n\033[32mBackup/restore test passed.\033[0m\n'
  else
    printf '\n\033[31mBackup/restore test FAILED.\033[0m\n' >&2
  fi
  exit "$status"
}
# Everything printed is also kept, to check it for secrets at the end.
exec > >(tee "$work/output.log") 2>&1
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

say "starting project $project on $base_url (subnet $subnet)"
dc up -d --build --wait --wait-timeout 900 || { dc ps; dc logs --tail 50; fail "the stack did not start"; }
pass "stack healthy"

latest_backup() { find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name 'yeh-*' | LC_ALL=C sort | tail -n 1; }
manifest() { sed -n "s/^$2=//p" "$1/manifest.txt"; }
sql() { dc exec -T postgres psql -X -q -A -t -U yeh -d yourexperimenthub -c "$1"; }
# Runs a script, keeping its output in $1 too, and checks its exit status.
expect_status_logged() {
  local expected=$1 description=$2 log_file=$3 status
  shift 3
  set +e
  "$@" 2>&1 | tee "$log_file"
  status=${PIPESTATUS[0]}
  set -e
  ((status == expected)) || fail "$description: exit $status, expected $expected"
  pass "$description (exit $status)"
}
# The account deleted after the first backup: gone from the database, and
# its deletion recorded in the restored database's journal.
check_leaver_deleted() {
  local leaver
  leaver="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).leaver.id)' "$work/state.json")"
  [[ "$(sql "SELECT count(*) FROM \"User\" WHERE id = '$leaver'")" == 0 ]] || fail "the account deleted after the backup is back ($1)"
  [[ "$(sql "SELECT count(*) FROM \"AccountDeletionJournal\" WHERE \"accountId\" = '$leaver' AND choice = 'withdraw'")" == 1 ]] \
    || fail "the restored database's journal lacks the replayed deletion ($1)"
  pass "the account deleted after the backup stays deleted ($1)"
}

say "seed data through the API"
node "$scripts/backup-test-data.mjs" seed "$base_url" "$work/state.json" || fail "seeding failed"

say "unencrypted backup + verification"
expect_status 0 "backup.sh (zstd, unencrypted)" env BACKUP_COMPRESSION=zstd bash "$scripts/backup.sh"
plain="$(latest_backup)"
[[ "$(manifest "$plain" encryption)" == none && "$(manifest "$plain" media_compression)" == zstd ]] || fail "unexpected manifest: $(cat "$plain/manifest.txt")"
[[ "$(stat -c %a "$BACKUP_DIR")" == 700 && "$(stat -c %a "$plain")" == 700 ]] || fail "backup directories must be 0700"
[[ -z "$(find "$plain" -type f ! -perm 600)" ]] || fail "backup files must be 0600: $(find "$plain" -type f ! -perm 600)"
(cd "$plain" && sha256sum --quiet -c SHA256SUMS) || fail "SHA256SUMS does not match"
[[ "$(manifest "$plain" count.User)" == 3 && "$(manifest "$plain" count.Video)" == 1 && "$(manifest "$plain" media_files)" == 2 ]] \
  || fail "manifest counts: User=$(manifest "$plain" count.User) Video=$(manifest "$plain" count.Video) media_files=$(manifest "$plain" media_files)"
[[ -n "$(manifest "$plain" migration_latest)" && -n "$(manifest "$plain" git_commit)" ]] || fail "manifest lacks the migration or the commit"
[[ "$(manifest "$plain" db_bytes)" =~ ^[1-9][0-9]*$ ]] || fail "manifest db_bytes: '$(manifest "$plain" db_bytes)'"
pass "manifest: $(manifest "$plain" migration_latest), database $(manifest "$plain" db_bytes) bytes, $(manifest "$plain" media_files) media files, permissions 0700/0600"
expect_status 0 "backup-verify.sh (latest)" bash "$scripts/backup-verify.sh"
# Room for the restore test (database + media + BACKUP_MIN_FREE_GB) is checked
# before anything is created; Docker's data directory must be on this machine
# to be measured (not under Docker Desktop or a remote daemon).
docker_root="$(docker info --format '{{.DockerRootDir}}')"
if [[ -d $docker_root ]]; then
  expect_status_logged 1 "backup-verify.sh when Docker's disk lacks room for the restore test" "$work/verify-space.log" \
    env BACKUP_MIN_FREE_GB=1000000 bash "$scripts/backup-verify.sh"
  grep -q "not enough disk space for the restore test" "$work/verify-space.log" || fail "the refusal does not name the cause"
else
  say "Docker's data directory ($docker_root) is not on this machine: the free-space refusal is NOT tested"
fi

say "changes after the backup (an account deletion among them); a restore onto data needs --force"
node "$scripts/backup-test-data.mjs" mutate "$base_url" "$work/state.json" || fail "post-backup changes failed"
leaver="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).leaver.id)' "$work/state.json")"
[[ "$(sql "SELECT count(*) FROM \"User\" WHERE id = '$leaver'")" == 0 ]] || fail "the account deletion did not complete"
# What yeh-deletion-journal.timer does every 15 minutes, with an off-site hook.
mkdir -m 700 "$work/journal-offsite"
# shellcheck disable=SC2016 # $1 and $JOURNAL_OFFSITE are expanded by the hook's sh -c
expect_status 0 "deletion-journal.sh export (with an off-site hook)" \
  env JOURNAL_OFFSITE="$work/journal-offsite" DELETION_JOURNAL_OFFSITE_CMD='cp "$1" "$JOURNAL_OFFSITE/"' bash "$scripts/deletion-journal.sh" export
journal="$BACKUP_DIR/deletion-journal.tsv"
grep -q "^# yeh-deletion-journal/1" "$journal" || fail "the journal file has no format header"
grep -qE "^[0-9T:.Z-]+"$'\t'"$leaver"$'\t'"participant"$'\t'"withdraw\$" "$journal" || fail "the journal file lacks the deletion: $(cat "$journal")"
[[ "$(stat -c %a "$journal")" == 600 ]] || fail "the journal file must be 0600"
cmp -s "$journal" "$work/journal-offsite/deletion-journal.tsv" || fail "the off-site copy of the journal differs"
! grep -qF "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).leaver.email)' "$work/state.json")" "$journal" \
  || fail "the journal holds an email address"
pass "journal: the deletion is in $(basename "$journal") (0600, no personal data) and its off-site copy"
expect_status 4 "restore.sh without --force onto a stack that holds data" bash "$scripts/restore.sh" --yes "$(basename "$plain")"

say "disaster: volumes deleted, restore from the backup"
dc down -v --timeout 20
[[ -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$project")" ]] || fail "volumes still exist"
expect_status_logged 0 "restore.sh --yes latest onto an empty host" "$work/restore-1.log" bash "$scripts/restore.sh" --yes latest
grep -q "deleted again: account $leaver (participant, withdraw" "$work/restore-1.log" || fail "the restore did not report the replayed deletion"
grep -q "1 account(s) deleted again" "$work/restore-1.log" || fail "the restore's journal summary is missing"
check_leaver_deleted "disaster restore"
node "$scripts/backup-test-data.mjs" verify "$base_url" "$work/state.json" || fail "restored data differs"
pass "restored data identical through the API"

# The backup the next restore uses: the encrypted one when age is available.
target="$plain"
restore_env=()
expected_safety=none
if command -v age >/dev/null 2>&1 && command -v age-keygen >/dev/null 2>&1; then
  say "encrypted backup (age, gzip)"
  age-keygen -o "$work/age.key" 2>/dev/null
  recipient="$(age-keygen -y "$work/age.key")"
  expect_status 0 "backup.sh (age, gzip)" env BACKUP_AGE_RECIPIENTS="$recipient" BACKUP_COMPRESSION=gzip bash "$scripts/backup.sh"
  target="$(latest_backup)"
  [[ "$(manifest "$target" encryption)" == age && -f $target/db.dump.age && -f $target/media.tar.gz.age ]] \
    || fail "the encrypted backup has unexpected files: $(ls "$target")"
  [[ "$(head -c 21 "$target/db.dump.age")" == age-encryption.org/v1 ]] || fail "the dump is not an age file"
  expect_status 3 "backup-verify.sh without the identity" bash "$scripts/backup-verify.sh"
  expect_status 0 "backup-verify.sh --integrity-only without the identity" bash "$scripts/backup-verify.sh" --integrity-only
  expect_status 0 "backup-verify.sh with the identity" env BACKUP_AGE_IDENTITY="$work/age.key" bash "$scripts/backup-verify.sh"
  expect_status 3 "restore.sh of an encrypted backup without the identity" bash "$scripts/restore.sh" --yes --force latest
  # The safety backup of the next restore is encrypted like the others.
  restore_env=(BACKUP_AGE_IDENTITY="$work/age.key" BACKUP_AGE_RECIPIENTS="$recipient")
  expected_safety=age
else
  say "age is not installed: the encrypted path is NOT tested (install age to cover it)"
fi

say "restore --force over the running stack (two api replicas)"
node "$scripts/backup-test-data.mjs" mutate "$base_url" "$work/state.json" || fail "post-backup changes failed"
dc up -d --wait --wait-timeout 300 --scale api=2 >/dev/null 2>&1 || fail "scaling the api failed"
expect_status_logged 0 "restore.sh --force $(basename "$target")" "$work/restore-2.log" env "${restore_env[@]}" bash "$scripts/restore.sh" --yes --force "$(basename "$target")"
grep -q "deletion journal: .* entr" "$work/restore-2.log" || fail "the forced restore did not replay the journal"
check_leaver_deleted "forced restore"
safety="$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name 'yeh-*-pre-restore' | head -n 1)"
[[ -n $safety && "$(manifest "$safety" encryption)" == "$expected_safety" ]] || fail "no pre-restore safety backup (encryption $expected_safety)"
pass "safety backup $(basename "$safety") (encryption $expected_safety)"
[[ "$(dc ps -q api | wc -l)" == 2 ]] || fail "the api runs $(dc ps -q api | wc -l) replica(s) after the restore, not 2"
pass "both api replicas are back"
node "$scripts/backup-test-data.mjs" verify "$base_url" "$work/state.json" || fail "restored data differs"
pass "restored data identical through the API"
# `latest` = the newest UNTAGGED backup, never the safety backup that is now
# the newest of all (a failed restore re-run with `latest` would otherwise
# restore the data it was replacing).
expect_status_logged 0 "backup-verify.sh --integrity-only (latest) after the restore" "$work/verify-latest.log" \
  bash "$scripts/backup-verify.sh" --integrity-only
grep -q "verifying $(basename "$target") (integrity)" "$work/verify-latest.log" \
  || fail "latest is not $(basename "$target"): $(grep -m 1 'verifying' "$work/verify-latest.log")"
pass "latest is $(basename "$target"), not the safety backup $(basename "$safety")"

say "damaged backup"
damaged="$BACKUP_DIR/yeh-20000101T000000Z"
cp -a "$plain" "$damaged"
media_file="$damaged/$(manifest "$damaged" file.media)"
printf '\x00' | dd of="$media_file" bs=1 seek=$(($(stat -c %s "$media_file") / 2)) conv=notrunc status=none
expect_status 1 "backup-verify.sh of a damaged backup" bash "$scripts/backup-verify.sh" "$damaged"
expect_status 1 "restore.sh of a damaged backup" bash "$scripts/restore.sh" --yes --force "$damaged"
rm -rf -- "$damaged"
# Consistent checksums, wrong content: the restore checks themselves must fail.
tampered="$BACKUP_DIR/yeh-20000102T000000Z"
cp -a "$plain" "$tampered"
sed -i 's/^count\.Comment=.*/count.Comment=99/' "$tampered/manifest.txt"
(cd "$tampered" && sha256sum "$(manifest "$tampered" file.db)" "$(manifest "$tampered" file.media)" media-index.tsv manifest.txt >SHA256SUMS)
expect_status 1 "backup-verify.sh when a table's row count differs from the manifest" bash "$scripts/backup-verify.sh" "$tampered"
cp "$plain/manifest.txt" "$tampered/manifest.txt"
awk -F '\t' 'BEGIN { OFS = "\t" } NR == 1 { $1 = $1 + 1 } { print }' "$plain/media-index.tsv" >"$tampered/media-index.tsv"
sed -i "s/^sha256\.media-index\.tsv=.*/sha256.media-index.tsv=$(sha256sum "$tampered/media-index.tsv" | cut -d ' ' -f 1)/" "$tampered/manifest.txt"
(cd "$tampered" && sha256sum "$(manifest "$tampered" file.db)" "$(manifest "$tampered" file.media)" media-index.tsv manifest.txt >SHA256SUMS)
expect_status 1 "backup-verify.sh when a media file's size differs from the index" bash "$scripts/backup-verify.sh" "$tampered"
rm -rf -- "$tampered"
# Refused before anything changes: a backup taken by newer code (its
# migration unknown to the stack's image), and one older than the deletion
# journal keeps entries (PRIVACY_BACKUP_RETENTION_DAYS + 1 = 31 days here).
reseal() { (cd "$1" && sha256sum "$(manifest "$1" file.db)" "$(manifest "$1" file.media)" media-index.tsv manifest.txt >SHA256SUMS); }
newer="$BACKUP_DIR/yeh-20000103T000000Z"
cp -a "$plain" "$newer"
sed -i 's/^migration_latest=.*/migration_latest=29991231000000_from_newer_code/' "$newer/manifest.txt"
reseal "$newer"
expect_status_logged 1 "restore.sh --force of a backup taken by newer code" "$work/restore-newer.log" bash "$scripts/restore.sh" --yes --force "$newer"
grep -q "taken by a newer version" "$work/restore-newer.log" || fail "the refusal does not name the cause"
! grep -q "services stopped" "$work/restore-newer.log" || fail "the stack was stopped before the migration check"
rm -rf -- "$newer"
old="$BACKUP_DIR/yeh-20000104T000000Z"
cp -a "$plain" "$old"
sed -i 's/^created_at=.*/created_at=2000-01-04T00:00:00Z/' "$old/manifest.txt"
reseal "$old"
expect_status 4 "restore.sh --force of a backup older than the deletion journal's coverage" bash "$scripts/restore.sh" --yes --force "$old"
rm -rf -- "$old"
node "$scripts/backup-test-data.mjs" verify "$base_url" "$work/state.json" || fail "a refused restore changed the data"
pass "the stack is untouched"

say "off-site hook and lock"
mkdir -m 700 "$work/offsite"
# shellcheck disable=SC2016 # $1 and $OFFSITE are expanded by the hook's sh -c
expect_status 0 "backup.sh with BACKUP_OFFSITE_CMD" env OFFSITE="$work/offsite" BACKUP_OFFSITE_CMD='cp -a "$1" "$OFFSITE/"' bash "$scripts/backup.sh"
copied="$work/offsite/$(basename "$(latest_backup)")"
(cd "$copied" && sha256sum --quiet -c SHA256SUMS) || fail "the off-site copy does not verify"
pass "off-site copy verifies"
before="$(latest_backup)"
expect_status 4 "backup.sh with a failing off-site hook" env BACKUP_OFFSITE_CMD='exit 7' bash "$scripts/backup.sh"
[[ "$(latest_backup)" != "$before" ]] || fail "the local backup was not kept"
(
  flock -n 9 || exit 1
  expect_status 75 "backup.sh while another run holds the lock" bash "$scripts/backup.sh"
) 9<>"$BACKUP_DIR/.lock"

say "retention on synthetic backups"
prune_dir="$work/prune"
mkdir -m 700 "$prune_dir"
now="$(date -u +%s)"
# One backup a day for 60 days, plus: an extra one 30 min ago, an extra and a
# tagged one on the day 3 days ago, a tagged one 10 days ago.
synthetic="$(for days in $(seq 0 59); do echo "$((now - days * 86400 - 60))"; done
  echo "$((now - 1800))"
  echo "$((now - 3 * 86400 - 120))"
  echo "$((now - 3 * 86400 - 180)) pre-restore"
  echo "$((now - 10 * 86400 - 120)) manual")"
while read -r epoch tag; do
  name="yeh-$(date -u -d "@$epoch" +%Y%m%dT%H%M%SZ)${tag:+-$tag}"
  mkdir "$prune_dir/$name"
  echo "format=yeh-backup/1" >"$prune_dir/$name/manifest.txt"
done <<<"$synthetic"
expect_status 0 "backup.sh --prune-only (7 daily, 4 weekly)" env BACKUP_DIR="$prune_dir" BACKUP_KEEP_DAILY=7 BACKUP_KEEP_WEEKLY=4 bash "$scripts/backup.sh" --prune-only
# A second implementation of the documented rules (backup.sh prune_backups):
# newest, younger than 24 h, daily window (tagged: all; untagged: newest of the
# day), weekly window (newest of the ISO week).
expected="$(node -e '
  const now = Number(process.argv[1]) * 1000; const day = 86400000;
  const utcDay = (t) => Math.floor(t / day) * day;
  const monday = (t) => utcDay(t) - ((new Date(t).getUTCDay() + 6) % 7) * day;
  const backups = process.argv[2].trim().split("\n").map((line) => {
    const [epoch, tag] = line.split(" ");
    const t = Number(epoch) * 1000;
    return { t, tag, name: "yeh-" + new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z") + (tag ? "-" + tag : "") };
  }).sort((a, b) => (a.name < b.name ? 1 : -1));
  const seenDay = new Set(); const seenWeek = new Set(); const keep = [];
  backups.forEach((b, index) => {
    let kept = index === 0 || now - b.t < day;
    if (utcDay(b.t) > utcDay(now) - 7 * day) {
      if (b.tag) kept = true;
      else if (!seenDay.has(utcDay(b.t))) { seenDay.add(utcDay(b.t)); kept = true; }
    }
    if (monday(b.t) > monday(now) - 4 * 7 * day && !seenWeek.has(monday(b.t))) { seenWeek.add(monday(b.t)); kept = true; }
    if (kept) keep.push(b.name);
  });
  console.log(keep.sort().join("\n"));
' "$now" "$synthetic")"
actual="$(find "$prune_dir" -mindepth 1 -maxdepth 1 -type d -name 'yeh-*' -printf '%f\n' | LC_ALL=C sort)"
[[ $actual == "$expected" ]] || fail "retention kept:
$actual
expected:
$expected"
oldest="$(head -n 1 <<<"$actual")"
oldest_days=$(((now - $(date -u -d "${oldest:4:4}-${oldest:8:2}-${oldest:10:2} ${oldest:13:2}:${oldest:15:2}:${oldest:17:2}" +%s)) / 86400))
((oldest_days < 28)) || fail "a kept backup is $oldest_days days old (limit 28)"
grep -q -- '-pre-restore$' <<<"$actual" || fail "the tagged backup of 3 days ago was deleted"
pass "retention kept $(wc -l <<<"$actual") of $(wc -l <<<"$synthetic") backups, the oldest $oldest_days days old"
