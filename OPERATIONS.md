# Operations: backups, restore, disaster recovery

This guide is for the person who runs a YourExperimenThub installation: one
VPS with the Docker Compose stack of [README.md](README.md#production-deployment-docker-compose)
(optionally the executor overlay, gVisor without `/dev/kvm`), one operator.
It covers what to back up, how backups run and are verified, how to restore
(including onto a new server), the encryption keys, off-site copies, and what
backups mean for personal data (GDPR).

The tools are in the repository:

| File | Role |
|---|---|
| [`scripts/backup.sh`](scripts/backup.sh) | takes a backup, applies the retention, runs the off-site hook |
| [`scripts/restore.sh`](scripts/restore.sh) | restores a backup into the stack |
| [`scripts/backup-verify.sh`](scripts/backup-verify.sh) | restores a backup into throwaway containers and checks it |
| [`scripts/backup-lib.sh`](scripts/backup-lib.sh) | shared code and the backup format |
| [`infra/backup/`](infra/backup/) | systemd units and timers, cron alternative, `/etc/yeh-backup.env` example, off-site hook (rclone), failure alerts |
| [`scripts/test-backup-restore.sh`](scripts/test-backup-restore.sh) | end-to-end test of all of the above on a throwaway stack |

## What to protect

| What | Where | In the backups? | How it comes back |
|---|---|---|---|
| Database: accounts, consents, studies, participation, interactions, comments, … | `pgdata` volume | **yes** (`pg_dump`) | `restore.sh` |
| Media: uploaded videos and thumbnails | `media` volume (`/app/uploads`) | **yes** (tar; the upload spool `tmp/` is left out) | `restore.sh` |
| The stack's `.env` (`JWT_SECRET`, `POSTGRES_PASSWORD`, privacy operator, …) | repository checkout | **no** | keep a copy in your password manager (below) |
| `/etc/yeh-backup.env`, systemd units, rclone configuration | the server | no | reinstall from `infra/backup/` and your notes |
| The age **private key** of encrypted backups | never on the server | no | your password manager + an offline copy |
| Images: api, frontend, recommender, executor, egress proxy | Docker | no | rebuilt from the repository (`docker compose build`) at the backup's commit |
| Executor base image `yeh-sandbox-base:scientific-cpu-1` | Docker | no | rebuilt by the executor at its first start |
| Researchers' environment images (`yeh-env:<hash>`) | Docker | no | rebuilt from the requirements stored in the database ([below](#executor-images)) |
| `executor_scratch` volume, recommender and API caches, sessions in flight | | no | transient |
| Container logs, nginx access logs | Docker | no | not needed to recover; they have their own retention |

**Keep the stack's `.env` safe, `JWT_SECRET` above all.** It signs sessions
and media links (a new secret only signs everybody out), but it also keys
the pseudonyms of shared datasets, the order of shared tables and the
participant ids of joins to come: with another secret, researchers who
copied a shared dataset see different pseudonyms than before. Restore it
with the backups; `POSTGRES_PASSWORD` may change (a restore creates the
database anew).

## Backups

### Install (once)

On the server, as root, with the repository in `/opt/yourexperimenthub` (adapt
the paths otherwise: `YEH_DIR` in the env file and the units' `ExecStart`):

```bash
# 1. Settings (root-only). Read every line; see "Encryption keys" and "Off-site copies".
sudo install -m 600 -o root -g root /opt/yourexperimenthub/infra/backup/yeh-backup.env.example /etc/yeh-backup.env
sudo editor /etc/yeh-backup.env

# 2. Optional tools: age (encryption) and rclone (off-site copies), from the distribution.
sudo apt install age rclone

# 3. Timers: a backup every night, a verification every Sunday, alerts on failure.
sudo cp /opt/yourexperimenthub/infra/backup/yeh-backup*.service \
        /opt/yourexperimenthub/infra/backup/yeh-backup*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now yeh-backup.timer yeh-backup-verify.timer

# 4. A first backup, then its verification (a oneshot `start` waits for the end).
sudo systemctl start yeh-backup.service && sudo systemctl start yeh-backup-verify.service
journalctl -u yeh-backup -u yeh-backup-verify --since today
systemctl list-timers 'yeh-*'
```

Without systemd, install [`infra/backup/yeh-backup.cron`](infra/backup/yeh-backup.cron)
as `/etc/cron.d/yeh-backup` instead (never both), and rotate
`/var/log/yeh-backup.log` (a `logrotate` entry with `weekly`, `rotate 8`).

`BACKUP_DIR` (default `/var/backups/yourexperimenthub`, created `0700`,
files `0600`) should be on another disk than Docker's volumes when the VPS
has one; either way a backup on the server itself does not survive the loss
of the server — the [off-site copy](#off-site-copies) does.

### What a run does

1. Takes the lock `$BACKUP_DIR/.lock` (another backup, restore or
   verification in progress makes it wait up to `BACKUP_LOCK_WAIT_SECONDS`,
   then exit 75), and refuses to start when the disk would keep less than
   `BACKUP_MIN_FREE_GB` free (the backup disk is usually the database's
   disk: filling it would stop PostgreSQL).
2. **Database**: opens a read-only `REPEATABLE READ` transaction in the
   running `postgres` service, exports its snapshot, counts the rows of every
   table in it, and runs `pg_dump -Fc --snapshot` on that same snapshot — the
   dump and the manifest's counts describe exactly one instant. It goes
   through `docker exec` over the container's local socket: no password in
   any argument, environment or log.
3. **Media**: a throwaway container of the stack's own PostgreSQL image (no
   network, the volume mounted read-only, capabilities dropped) streams a tar
   of the volume without `tmp/`; it is listed on the fly (the backup's
   `media-index.tsv`: size and path of every file) and compressed (zstd,
   else gzip).
4. With `BACKUP_AGE_RECIPIENTS`, both archives are encrypted with age as they
   are written; nothing unencrypted touches the disk.
5. Writes `manifest.txt` and `SHA256SUMS`, renames `.partial-<name>/` to
   `<name>/` (an interrupted run leaves no half backup), applies the
   retention, warns when the privacy notice promises a shorter retention
   than the configured one, and runs the off-site hook.

**Consistency between database and media.** The dump comes first. Uploads
write their files before their database row, and deletions remove the row
before the files, so every video in the dump had its files when the snapshot
was taken. During the few minutes of the media archive: a video uploaded
meanwhile is in the archive without a row (an orphan file: harmless,
reported by the checks), and a video *deleted* meanwhile may have a row in
the dump but no file in the archive (reported by `backup-verify.sh` as a
failure and by `restore.sh` as a warning; the video was being deleted
anyway). Nothing else can be inconsistent: media files are never modified
in place.

### The backup format (`yeh-backup/1`)

```
/var/backups/yourexperimenthub/
  yeh-20261001T021503Z/            one backup (UTC time; -<tag> for tagged ones, e.g. -pre-restore)
    db.dump[.age]                  pg_dump custom format
    media.tar.zst[.age]            or media.tar.gz[.age]
    media-index.tsv                <size>\t<path> of every media file
    manifest.txt                   key=value (below)
    SHA256SUMS                     sha256sum -c format, every file above
```

`manifest.txt` records: `created_at`, `completed_at`, `host`,
`compose_project`, `git_commit` (+ `git_dirty`) of the code that took it,
`postgres_image` and `postgres_version`, `migration_latest` (the last
applied Prisma migration) and `migrations_applied`, `encryption`
(`none`/`age`), `media_compression`, the media volume's owner and mode,
`media_files`, `media_bytes`, the name, `size.*` and `sha256.*` of every file,
and `count.<table>` for every table. It holds no personal data and stays
readable when the backup is encrypted, so backups can be checked without the
key.

### Everyday commands

```bash
# The environment of the timers, for a manual run:
sudo -i
set -a; . /etc/yeh-backup.env; set +a
cd /opt/yourexperimenthub

bash scripts/backup.sh --tag before-upgrade   # a tagged backup (kept 7 days like the dailies)
ls -l "$BACKUP_DIR"                           # the backups
bash scripts/backup-verify.sh                 # verify the latest (or: … <name>)
bash scripts/backup.sh --prune-only           # apply the retention now (after lowering it)
journalctl -u yeh-backup -n 50                # the last runs
```

Take a tagged backup before every upgrade of the stack (`git pull` +
`docker compose up -d --build`): the migration is applied at start and is not
reversible otherwise.

### Exit codes

| Code | `backup.sh` | `restore.sh` | `backup-verify.sh` |
|---|---|---|---|
| 0 | backup stored (and copied off-site) | restored, stack healthy | verified |
| 1 | failed, nothing kept | failed (a failure after the services stopped leaves the stack stopped) | a check failed: damage, mismatch, or the latest backup is too old |
| 2 | usage / configuration | usage / configuration, or not confirmed | usage / configuration |
| 3 | Docker, the running stack or `age` missing | Docker, the backup, `age`, the identity or the stack's images missing | Docker, a backup, `age` or the identity (full mode, encrypted backup) missing |
| 4 | stored locally, **off-site copy failed** | refused: the target holds data and `--force` was not given | — |
| 75 | another backup / restore / verification holds the lock | same | same |

### Alerts

A backup that silently stops is the usual way to lose data. Both services
run [`infra/backup/alert.sh`](infra/backup/alert.sh) on failure
(`OnFailure=yeh-backup-alert@%n.service`; the cron file calls it too). Set
`BACKUP_ALERT_CMD` in `/etc/yeh-backup.env` to anything that reaches you —
mail, an ntfy/Matrix/Slack webhook — it gets the failed job as `$1` and its
last log lines on stdin. The weekly verification also fails when the newest
backup is older than `BACKUP_VERIFY_MAX_AGE_HOURS` (36), which catches a
timer that no longer runs. An external dead-man's switch (e.g. a
healthchecks.io ping in a drop-in `ExecStartPost=`) additionally catches a
server that is down altogether.

## Encryption keys

Encrypt as soon as a copy leaves the server (and preferably always): backups
hold everything the platform stores about everyone, including data deleted
since. [age](https://age-encryption.org) encrypts to **public keys**, so the
server can write backups it cannot read.

1. **Create the key on your own machine, not on the server:**
   `age-keygen -o yeh-backup-2026.key` prints the public key (`age1…`).
2. Put the public key in `/etc/yeh-backup.env`:
   `BACKUP_AGE_RECIPIENTS=age1…` (several keys: separated by spaces; SSH
   public keys: `BACKUP_AGE_RECIPIENTS_FILE`).
3. Store the private key file in **two** places off the server: your password
   manager and an offline copy (printed or on a USB key in a safe). As the
   only operator, also leave a sealed copy with someone at your institution:
   a key only you can reach is a single point of failure. **A lost key means
   every encrypted backup is lost.**
4. Prove it works: decrypt a real backup with it during the first
   [recovery drill](#verifying-backups).

Rotation: add the new public key next to the old one (`BACKUP_AGE_RECIPIENTS`
takes several), wait until every backup encrypted only to the old key has
expired (the retention: 28 days with the defaults), then remove the old
public key and destroy the old private key.

The weekly verification needs the private key to restore an encrypted
backup. Two choices:

- **Key off the server (recommended):** set `BACKUP_VERIFY_MODE=integrity` —
  the timer then checks checksums and the manifest only — and run the full
  verification yourself, monthly, from a machine that holds the key
  ([Verifying backups](#verifying-backups)).
- **A dedicated verification key on the server** (a second recipient whose
  private key is `/root/yeh-backup-verify.key`, `0600`,
  `BACKUP_AGE_IDENTITY` pointing to it): automatic full verifications, at a
  price — whoever takes over the server also reads every backup it can
  reach, older data and data deleted since included, instead of only the
  live data.

## Off-site copies

A copy on another provider (or at least another region and account) is what
survives a lost VPS, a provider incident, a mistaken `docker compose down -v`
or a compromised server. `BACKUP_OFFSITE_CMD` runs after each successful
backup (`sh -c`, the new backup directory as `$1` and `BACKUP_PATH`); when it
fails the run exits 4 and the alert fires, the local backup is kept.

[`infra/backup/offsite-rclone.sh`](infra/backup/offsite-rclone.sh) is a
ready hook for [rclone](https://rclone.org) (S3-compatible storage, SFTP, a
Nextcloud/WebDAV share of your institution, …):

```bash
sudo rclone config                         # as root: a remote named e.g. "offsite"
# /etc/yeh-backup.env:
BACKUP_OFFSITE_CMD='bash /opt/yourexperimenthub/infra/backup/offsite-rclone.sh'
BACKUP_OFFSITE_REMOTE=offsite:yourexperimenthub-backups
```

It refuses unencrypted backups, copies with `--immutable`, checks the copy,
and deletes remote backups older than `BACKUP_OFFSITE_KEEP_DAYS` (default:
the local retention, 28 days) — by the time in their name, never "because
they are missing locally", so a new empty server after a disaster deletes
nothing recent. Remote copies are daily and not thinned: they cost up to
28 × one backup of storage.

Choosing the target: a provider and region your institution allows for
personal data (EU/EEA, or covered by a transfer mechanism), with a data
processing agreement; credentials that can only write that bucket or path.
Against ransomware or a compromised server, prefer a bucket with versioning
and object lock (or append-only credentials) whose retention equals yours,
and set `BACKUP_OFFSITE_PRUNE=false` so the provider's lifecycle rule, not
the server, deletes old copies.

If the media store grows large (tens of GB), daily full archives become
expensive to keep off-site; a deduplicating tool (restic, borg, kopia) for
the media volume, with the same retention, is then the better off-site
path. Provider snapshots of the whole VPS are a useful complement, never a
replacement: they are not application-consistent across the two volumes,
live with the same provider and account, and their retention must be
counted in the privacy notice too.

## Verifying backups

`yeh-backup-verify.timer` runs [`scripts/backup-verify.sh`](scripts/backup-verify.sh)
every Sunday. In `full` mode (default) it restores the latest backup into a
PostgreSQL container of the backup's own image, with its own volumes (label
`yeh.backup-verify`, no network, removed afterwards, never the stack's), and
checks:

- the latest backup is younger than `BACKUP_VERIFY_MAX_AGE_HOURS`;
- `SHA256SUMS` and the manifest (format, the manifest's own checksums);
- the dump restores in one transaction; the migration history ends with the
  manifest's `migration_latest` and has no failed migration; **every
  table's row count equals the manifest's**;
- every media file of the archive is extracted with the size of the index,
  and every video file and thumbnail the database references exists — video
  files with the size the database recorded.

`integrity` mode (`BACKUP_VERIFY_MODE=integrity` or `--integrity-only`) stops
after the checksums: that is all a server without the key can do.

**Recovery drill, monthly (and after any change to this setup):** on your
workstation (Docker and age installed, repository checked out), fetch a
recent off-site copy and verify it with the key — this tests the off-site
copy, the key and the procedure, off the server:

```bash
rclone copy offsite:yourexperimenthub-backups/yeh-20261001T021503Z ~/yeh-drill/yeh-20261001T021503Z
BACKUP_DIR=~/yeh-drill BACKUP_AGE_IDENTITY=~/keys/yeh-backup-2026.key \
  bash scripts/backup-verify.sh ~/yeh-drill/yeh-20261001T021503Z
rm -rf ~/yeh-drill                         # it holds everyone's personal data
```

To look at the data itself, restore it into a throwaway project on the
workstation (a copy of `.env.example` with fresh secrets, another
`COMPOSE_PROJECT_NAME` and port) with `restore.sh`, then `docker compose down
-v` it.

## Restore

A restore replaces **all** the data of the stack by the backup: everything
since the backup is lost, for everybody. To recover one study or one account
after a mistake, restore into a separate project on another machine (as in
the drill above), export what is needed there, and leave production alone.

```bash
sudo -i
set -a; . /etc/yeh-backup.env; set +a
cd /opt/yourexperimenthub
bash scripts/restore.sh yeh-20261001T021503Z   # or `latest`, or a directory path
```

For an encrypted backup, bring the private key for the duration of the
restore and remove it afterwards:
`BACKUP_AGE_IDENTITY=/root/restore.key bash scripts/restore.sh …; shred -u /root/restore.key`.

What it does (no data changes before step 4):

1. checks `SHA256SUMS`, the format and, for an encrypted backup, that the
   identity opens it;
2. starts the `postgres` service alone (creating the volumes on a new host)
   and looks at the target: if it holds any data — a row in any table, a
   media file — it stops with exit 4 unless you pass `--force`;
3. asks you to type the project name (`--yes` skips it; without a terminal
   `--yes` is required);
4. with `--force`, takes a **safety backup** of the data it is about to
   replace (`…-pre-restore`, encrypted like the others, kept 7 days;
   `--no-safety-backup` skips it);
5. stops every other service (api, frontend, recommender, executor, egress
   proxy): nothing writes during the restore, and the recommender's and the
   executor's caches — keyed by study versions the restored database may
   reuse — start empty;
6. drops and recreates the database, restores the dump in one transaction,
   runs `ANALYZE`, and checks the migration and every row count against the
   manifest;
7. empties the media volume, extracts the archive, and checks every file
   against the index and the restored database's references;
8. runs `prisma migrate status` with the stack's own image: pending
   migrations (the code is newer than the backup) are applied by the
   `migrate` service at start; migrations the code does not know (the backup
   is newer than the checkout) stop the restore — check out the manifest's
   `git_commit` or later, `docker compose build`, and run it again;
9. with the executor overlay, marks environments whose image is missing on
   this host as failed ([below](#executor-images));
10. starts the stack and waits until every service is healthy (`--no-start`
    leaves it stopped).

A failure from step 5 on leaves the stack stopped with a message; fix the
cause and run the restore again (`--force`), or restore the safety backup.

### After a restore

The platform is now as it was at the backup's `created_at`. For personal
data this matters as much as for research data:

- **Account deletions, study withdrawals and consent changes made after the
  backup are undone.** The platform keeps no list of deleted accounts (such a
  list would itself be personal data), so it cannot replay them. Note the
  backup time and the incident in your records; tell researchers which period
  of their studies is lost; publish a notice (e.g. on the sign-in page or by
  mail to your researchers) asking anyone who deleted their account, withdrew
  from a study or changed a consent after that time to do it again; and
  handle again the privacy requests you received by email since then.
- **Registrations, uploads, study data and sessions after the backup are
  gone.** People who signed up since must register again; everybody signed
  in since must sign in again.
- If the incident lost or exposed personal data, it may be a personal data
  breach (loss of availability counts): assess it, document it, and notify
  the supervisory authority within 72 hours unless it is unlikely to result
  in a risk (GDPR art. 33). Your institution's data protection officer
  decides with you.
- The pre-restore safety backup expires with the retention (7 days). Delete
  it earlier (`rm -rf "$BACKUP_DIR"/yeh-…-pre-restore`) once you know you
  will not need it.

## Disaster recovery: a new server

Targets with the defaults: at most 24 hours of data lost (the nightly
backup; run the timer more often, e.g. `OnCalendar=*-*-* 00/6:15:00 UTC`, to
lose less — the retention rules still bound the privacy notice), and a few
hours to be back, most of it building images and downloading the backup.

1. **Server.** A VPS with at least the old disk size (Debian/Ubuntu, a real
   VM for gVisor), SSH keys, a firewall allowing 22/80/443. Lower your DNS
   record's TTL now if the old server is still reachable.
2. **Docker.** Install Docker Engine with the Compose plugin (docs.docker.com,
   "Install Docker Engine on Ubuntu"); with the executor overlay also
   `sudo scripts/install-gvisor.sh` (after step 3).
3. **Code.** `sudo git clone <repository> /opt/yourexperimenthub`, then
   `git -C /opt/yourexperimenthub checkout <git_commit>` — the commit in the
   backup's `manifest.txt` (or a later release: its migrations are applied
   forward).
4. **Secrets.** Restore the stack's `.env` from your password manager (same
   `JWT_SECRET`). Adapt what belongs to the host: `DOCKER_GID` (executor
   overlay: `stat -c %g /var/run/docker.sock`), `PUBLIC_APP_URL` /
   `CORS_ORIGIN` if the address changes.
5. **Images.** `cd /opt/yourexperimenthub && docker compose build` (with the
   executor overlay, optionally prebuild the sandbox base:
   `docker build -t yeh-sandbox-base:scientific-cpu-1 sandbox/`).
6. **Backup.** Fetch the newest off-site copy, e.g.
   `sudo rclone config` (credentials from your password manager), then
   `sudo rclone copy offsite:yourexperimenthub-backups/yeh-<time> /var/backups/yourexperimenthub/yeh-<time>`.
7. **Restore.** Copy the age private key to `/root/restore.key` (`0600`),
   then `sudo BACKUP_AGE_IDENTITY=/root/restore.key bash scripts/restore.sh
   /var/backups/yourexperimenthub/yeh-<time>` — on the empty host no
   `--force` is needed — and `sudo shred -u /root/restore.key`.
8. **Traffic.** Set up TLS in front of nginx as on the old server, point the
   DNS record to the new address, wait for the TTL.
9. **Check** as a user: open the site, `/privacy` names the operator, sign in
   with an account you know, play an uploaded video, open a study dashboard.
   (The e2e scripts create accounts: do not run them against production.)
10. **Backups again.** Install `/etc/yeh-backup.env` and the units
    ([Install](#install-once)), run a backup and a verification.
11. **Afterwards.** The GDPR steps of [After a restore](#after-a-restore);
    have the old server's disks wiped or destroyed through the provider.

## Executor images

Backups contain no Docker image. With the executor overlay:

- the **base image** `yeh-sandbox-base:scientific-cpu-1` is rebuilt by the
  executor at its first start when it is missing (a few minutes, Python
  projects report unavailable meanwhile); `docker build -t
  yeh-sandbox-base:scientific-cpu-1 sandbox/` prebuilds it;
- **environment images** (`yeh-env:<hash>`, a researcher's pinned packages
  on top of the base) are content-addressed from the requirements stored in
  the database. `restore.sh` marks every `ready` environment whose image is
  not on this host as `failed` ("The environment image is missing on the
  sandbox executor; rebuild the environment.") and lists them with their
  owner ids; each owner clicks **Rebuild** in the dashboard (identical
  requirements share one build). Until then, studies whose arms use them
  fall back (ranking events with reason `unavailable`), so tell those
  researchers before their running studies resume. Without the overlay
  (Python projects off) nothing runs them; if you enable it later, the API
  marks an environment failed the first time the executor reports its image
  missing.

## Retention and GDPR

Backups are copies of the personal data the platform stores, including data
deleted since: storage limitation applies to them. The rules this setup
follows:

- **Bounded retention, stated in the privacy notice.** A deletion (account
  deletion, study withdrawal, researcher deleting a study) removes data from
  the live database and media store at once; it reaches backups only when
  they expire. The notice says so and gives the longest time:
  `PRIVACY_BACKUP_RETENTION_DAYS` in the stack's `.env` (default 30), shown
  on `/privacy` in all four languages. It must be at least the longest time
  any copy lives:
  - local backups: `max(BACKUP_KEEP_DAILY, 7 × BACKUP_KEEP_WEEKLY)` days + 1
    day between two nightly runs — 28 + 1 = 29 with the defaults;
  - off-site copies: `BACKUP_OFFSITE_KEEP_DAYS` + 1 (the same by default),
    or your provider's lifecycle rule;
  - any other copy you keep (provider snapshots, a drill left on a laptop).

  `backup.sh` warns in its log when the notice promises less than the local
  retention. When you change one, change the other; after lowering the
  retention run `bash scripts/backup.sh --prune-only` (the off-site hook
  catches up at the next backup).
- **Backups are used only to recover the platform** — never to answer
  queries, never restored to "undelete" one person's data. Access is limited
  to the operator (root-only files, encryption, a key off the server).
- **A restore undoes deletions** made after the backup: see
  [After a restore](#after-a-restore) for what to do.
- **Records of processing:** list backups as an operation of their own —
  purpose (availability and recovery), what they contain (all data of the
  platform), where (the server, the off-site location and its provider),
  how long (the retention above), and how they are protected (encryption,
  access, verification).
- If backups stop, pruning stops too (it runs after a successful backup, so
  that a broken backup job never deletes the last good copies): the alert
  and the verification's age check are what keep the retention promise.

Logs are separate: nginx access logs contain IP addresses and follow the
Docker log retention you configure (README.md "Privacy / GDPR"); the notice
states their retention as "according to the operator's rules".

## Testing the tools

[`scripts/test-backup-restore.sh`](scripts/test-backup-restore.sh) runs the
whole cycle on a throwaway stack: an isolated Compose project (unique name,
frontend on `127.0.0.1:18081`, its own subnet, fresh secrets, uploads on);
data created through the API (accounts, an uploaded video, comments, a study
with a participant, interactions and questionnaire answers); an unencrypted
backup and its verification; changes after it; a refused restore without
`--force`; `docker compose down -v` and a restore onto the empty host; with
`age` installed an encrypted backup, verifications with and without the key,
and a `--force` restore over the running stack with its safety backup; after
each restore the API must show the backed-up state — accounts sign in, the
video and its thumbnail byte for byte, comments, the study's result tables,
progress — and none of the later changes; damaged and tampered backups
refused; the off-site hook, the lock, and the retention on synthetic
backups. Everything it created in Docker is removed at the end, and it
fails if anything is left.

```bash
scripts/test-backup-restore.sh               # ~5 minutes once the images are built
KEEP_TEST_IMAGES=1 scripts/test-backup-restore.sh   # keep the yeh-backup-test-* images for the next run
```

It needs Docker with Compose ≥ 2.24, Node ≥ 20, `flock` and `sha256sum`;
without `age` the encrypted part is skipped (and says so).

## Reference: variables

`/etc/yeh-backup.env` ([example](infra/backup/yeh-backup.env.example)):

| Variable | Default | Meaning |
|---|---|---|
| `YEH_DIR` | the scripts' repository | Compose project directory (`docker-compose.yml` + the stack's `.env`) |
| `BACKUP_DIR` | `/var/backups/yourexperimenthub` | where backups are kept (`0700`) |
| `BACKUP_KEEP_DAILY` | 7 | newest backup of each of the last N days (and every tagged one of those days) |
| `BACKUP_KEEP_WEEKLY` | 4 | newest backup of each of the last N ISO weeks |
| `BACKUP_AGE_RECIPIENTS` | — | age public keys: encrypt backups |
| `BACKUP_AGE_RECIPIENTS_FILE` | — | age recipients file (SSH keys allowed) |
| `BACKUP_AGE_IDENTITY` | — | private key file, for restore / full verification of encrypted backups (not in this file, unless you chose a verification key on the server) |
| `BACKUP_COMPRESSION` | `auto` | media archive: `auto`, `zstd`, `gzip` |
| `BACKUP_OFFSITE_CMD` | — | off-site hook (`sh -c`, `$1` = the new backup) |
| `BACKUP_OFFSITE_TIMEOUT_SECONDS` | 21600 | the hook's time limit |
| `BACKUP_OFFSITE_REMOTE`, `BACKUP_OFFSITE_KEEP_DAYS`, `BACKUP_OFFSITE_PRUNE`, `BACKUP_OFFSITE_ALLOW_PLAINTEXT` | —, local retention, `true`, `false` | settings of `infra/backup/offsite-rclone.sh` |
| `BACKUP_MIN_FREE_GB` | 2 | disk to keep free after a backup |
| `BACKUP_LOCK_WAIT_SECONDS` | 3600 (restore: 600) | wait for another run |
| `BACKUP_VERIFY_MODE` | `full` | `full` (restore test) or `integrity` (checksums) |
| `BACKUP_VERIFY_MAX_AGE_HOURS` | 36 | the latest backup must be younger |
| `BACKUP_ALERT_CMD` | — | failure notification (`$1` = job, log on stdin) |
| `RESTORE_WAIT_TIMEOUT_SECONDS` | 900 | how long `restore.sh` waits for the stack to become healthy |

The stack's `.env` ([.env.example](.env.example)): `PRIVACY_BACKUP_RETENTION_DAYS`
(default 30) — the backup retention the privacy notice states.
