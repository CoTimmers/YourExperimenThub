# Operations: deployment, hardening, logs, backups, restore, disaster recovery

This guide is for the person who runs a YourExperimenThub installation: one
VPS with the Docker Compose stack of [README.md](README.md#production-deployment-docker-compose)
(optionally the executor overlay, gVisor without `/dev/kvm`), one operator.
It covers the server itself (host setup, HTTPS with Let's Encrypt, security
headers, container hardening, sizing), email delivery, administrators,
updating a deployment, the logs and how long they are kept,
what to back up, how backups run and are verified, how to restore
(including onto a new server), the encryption keys, off-site copies, the
deletion journal, and what backups mean for personal data (GDPR).

The tools are in the repository:

| File | Role |
|---|---|
| [`docker-compose.tls.yml`](docker-compose.tls.yml), [`infra/caddy/Caddyfile`](infra/caddy/Caddyfile) | HTTPS: Caddy with Let's Encrypt, the only public entrypoint |
| [`infra/nginx.conf`](infra/nginx.conf), [`infra/nginx-main.conf`](infra/nginx-main.conf) | the frontend nginx: security headers, rate limits, access log |
| [`scripts/install-gvisor.sh`](scripts/install-gvisor.sh) | gVisor (`runsc`) for the executor overlay |
| [`scripts/backup.sh`](scripts/backup.sh) | takes a backup, applies the retention, runs the off-site hook |
| [`scripts/restore.sh`](scripts/restore.sh) | restores a backup into the stack and replays the deletion journal |
| [`scripts/backup-verify.sh`](scripts/backup-verify.sh) | restores a backup into throwaway containers and checks it |
| [`scripts/deletion-journal.sh`](scripts/deletion-journal.sh) | copies the deletion journal out of the database (every 15 minutes) |
| [`scripts/backup-lib.sh`](scripts/backup-lib.sh) | shared code, the backup and journal formats |
| [`infra/backup/`](infra/backup/) | systemd units and timers, cron alternative, `/etc/yeh-backup.env` example, off-site hook (rclone), failure alerts |
| [`scripts/test-backup-restore.sh`](scripts/test-backup-restore.sh) | end-to-end test of the backup tools and the journal replay on a throwaway stack |

## Setting up the server

### Host checklist (fresh Ubuntu 24.04 / Debian 12 VPS)

A real VM (KVM, Xen, Hyper-V, VMware — not an OpenVZ/LXC container, where
gVisor cannot run); `/dev/kvm` is not needed. As root on the new server:

1. **An administrator with an SSH key, no password logins, no root login.**
   ```bash
   adduser ops && usermod -aG sudo ops
   install -d -m 700 -o ops -g ops /home/ops/.ssh
   install -m 600 -o ops -g ops /root/.ssh/authorized_keys /home/ops/.ssh/authorized_keys   # or paste your public key
   cat >/etc/ssh/sshd_config.d/10-yeh.conf <<'CONF'
   PasswordAuthentication no
   KbdInteractiveAuthentication no
   PermitRootLogin no
   PubkeyAuthentication yes
   CONF
   sshd -t && systemctl reload ssh      # keep this session open; test a new login as ops first
   ```
2. **Updates, automatically.** `apt update && apt full-upgrade -y && apt
   install -y unattended-upgrades && dpkg-reconfigure -plow
   unattended-upgrades`. Security updates then install daily. Kernel updates
   need a reboot: either reboot in a quiet hour yourself
   (`/var/run/reboot-required` says when) or set
   `Unattended-Upgrade::Automatic-Reboot "true";` and
   `Unattended-Upgrade::Automatic-Reboot-Time "04:30";` in
   `/etc/apt/apt.conf.d/52yeh-reboot` — every service restarts by itself
   (`restart: unless-stopped`). Docker's own packages come from
   download.docker.com, which unattended-upgrades leaves alone unless you add
   its origin: upgrade Docker by hand after reading its release notes.
3. **Firewall: SSH, HTTP, HTTPS, HTTP/3.**
   ```bash
   apt install -y ufw
   ufw default deny incoming && ufw default allow outgoing
   ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp
   ufw enable
   ```
   Read [Docker and the firewall](#docker-and-the-firewall): ufw does not
   filter ports Docker publishes.
4. **fail2ban (optional)** — with password logins off, SSH brute force
   cannot succeed; fail2ban only quiets the logs:
   `apt install -y fail2ban`, then `/etc/fail2ban/jail.d/sshd.local` with
   `[sshd]`, `enabled = true`, `backend = systemd`.
5. **Time.** `timedatectl` must say `System clock synchronized: yes`
   (`timedatectl set-ntp true`, systemd-timesyncd; or chrony). Certificates,
   session expiry, backup names and retention depend on it. Also
   `systemctl enable systemd-time-wait-sync.service` (with chrony:
   `chrony-wait.service`), so that the backup timers, which wait for
   `time-sync.target`, never run on an unsynchronized clock after a boot.
6. **Swap** — a buffer against a memory spike, not extra capacity (the
   container limits of [Sizing](#sizing) are what bounds memory):
   ```bash
   fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
   echo '/swapfile none swap sw 0 0' >>/etc/fstab
   echo 'vm.swappiness=10' >/etc/sysctl.d/90-yeh-swap.conf && sysctl --system
   ```
7. **Docker Engine** ≥ 27 (the TLS overlay's IPv6 network) with the Compose
   plugin (≥ 2.24) from Docker's apt
   repository (docs.docker.com, "Install Docker Engine on Ubuntu/Debian"),
   then the [daemon settings](#docker-daemon-settings) below.
8. **With Python projects:** `sudo scripts/install-gvisor.sh` after cloning
   the repository ([gVisor](#gvisor-python-projects)).
9. **Logs:** [the journald retention](#logs) if the privacy notice is to state
   how long logs are kept.
10. **Backups:** [Install (once)](#install-once), after the stack runs.

### Docker daemon settings

`/etc/docker/daemon.json` (then `systemctl restart docker`, before the stack
runs):

```json
{
  "live-restore": true,
  "userland-proxy": false,
  "no-new-privileges": true,
  "log-driver": "local",
  "log-opts": { "max-size": "20m", "max-file": "5" }
}
```

- `live-restore` — containers keep running while the Docker daemon restarts
  (an upgrade), instead of all stopping at once.
- `userland-proxy: false` — published ports are forwarded by iptables, not by
  a `docker-proxy` process: the client's address reaches Caddy unchanged
  (the rate limits need it) and there is one process less per port. IPv6
  clients reach Caddy because the TLS overlay's `public` network has IPv6
  ([Client addresses](#client-addresses-and-rate-limits)).
- `no-new-privileges` — the default for every container, including ones
  started by hand; the Compose services set it themselves anyway.
- `log-driver` / `log-opts` — rotation for containers started outside
  Compose (the executor's sandboxes log nothing: `--log-driver none`). The
  stack's own services choose their driver through `LOG_DRIVER`
  ([Logs](#logs)); with `LOG_DRIVER=local` (the default), these
  `log-opts` set their sizes too.

### Docker and the firewall

Ports that a container publishes (`ports:`) are forwarded by Docker's own
iptables rules **before** ufw's rules see the traffic: `ufw deny 8080` does
not close a port a container publishes on `0.0.0.0:8080`. Hence:

- with the TLS overlay only Caddy publishes anything (80, 443, 443/udp —
  the ports ufw opens anyway);
- without it the frontend publishes on `127.0.0.1:8080` only
  (`FRONTEND_BIND`); never set `FRONTEND_BIND=0.0.0.0` on a server;
- no other service publishes a port (the database, the API, the recommender
  and the executor are on internal networks only);
- to filter published ports anyway (an allow-list of client networks, say),
  add rules to the `DOCKER-USER` iptables chain, which Docker evaluates
  first.

Check from another machine: `nmap -Pn -p- <server>` shows 22, 80 and 443
(and `nmap -sU -p 443` the HTTP/3 port) — nothing else.

### gVisor (Python projects)

The executor overlay runs researcher projects in gVisor sandboxes.
`sudo scripts/install-gvisor.sh` installs `runsc` from gVisor's apt
repository, registers it with Docker and configures the **systrap**
platform, which needs no `/dev/kvm` (the usual VPS). At its start and every
30 minutes the executor proves the runtime with a canary sandbox and refuses
researcher code otherwise ([executor/README.md](executor/README.md)).

## HTTPS with Let's Encrypt (the TLS overlay)

[`docker-compose.tls.yml`](docker-compose.tls.yml) adds **Caddy** in front of
the frontend nginx. Caddy is then the only container that publishes ports:
80 (the ACME HTTP challenge and the redirect to HTTPS), 443 (HTTPS; HTTP/1.1
and HTTP/2) and 443/udp (HTTP/3). It obtains the certificate of
`PUBLIC_HOSTNAME` from Let's Encrypt, renews it by itself (about 30 days
before expiry) and proxies everything to nginx over the internal `ingress`
network. The frontend's loopback port disappears.

```bash
# DNS first: an A record (and AAAA if the server has IPv6) for the name.
cat >>.env <<'ENV'
COMPOSE_FILE=docker-compose.yml:docker-compose.tls.yml
PUBLIC_HOSTNAME=experiments.example.org
ACME_EMAIL=ops@example.org
# First deployment: Let's Encrypt's staging CA (untrusted certificates,
# generous rate limits) until everything works — then remove this line.
ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory
ENV
docker compose up -d --build
docker compose logs -f caddy          # "certificate obtained successfully"
```

Then remove `ACME_CA`, `docker compose up -d` (Caddy restarts and gets the
real certificate). The staging step matters: Let's Encrypt allows 5
certificates for the same name per week and pauses an account after repeated
failed validations; a wrong DNS record or a closed port 80 burns through
that quickly on the production CA.

What the overlay sets: `PUBLIC_APP_URL` and `CORS_ORIGIN` =
`https://PUBLIC_HOSTNAME` (whatever `.env` says), `COOKIE_SECURE=true`, nginx
trusting `X-Forwarded-For`/`X-Forwarded-Proto` from the `ingress` network
only (`INGRESS_SUBNET`, default `10.214.0.0/24`), and HSTS on
([HSTS](#hsts)). With the executor:
`COMPOSE_FILE=docker-compose.yml:docker-compose.executor.yml:docker-compose.tls.yml`.

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_HOSTNAME` | — (required) | the site's DNS name |
| `ACME_EMAIL` | — (required) | contact address of the ACME account |
| `ACME_CA` | Let's Encrypt production | ACME directory; staging for first tries |
| `CADDY_TLS` | `acme` | `internal`: Caddy's own local CA, for tests without a public name |
| `CADDY_PROTOCOLS` | `h1 h2 h3` | `h1 h2` switches HTTP/3 off |
| `HTTP_PORT`, `HTTPS_PORT` | `80`, `443` | `[address:]port` published on the host |
| `STRICT_TRANSPORT_SECURITY` | `max-age=31536000` | the HSTS header; empty = none |
| `INGRESS_SUBNET` | `10.214.0.0/24` | the Caddy → nginx network (nginx trusts it) |
| `PUBLIC_IPV6` | `true` | IPv6 on Caddy's network (Docker Engine ≥ 27 picks its subnet; older engines refuse it); `false` if the host kernel has IPv6 disabled |
| `CADDY_MEM_LIMIT` | `256m` | Caddy's memory limit |

The certificates, their keys and the ACME account are in the `caddy_data`
volume. Backing it up is optional ([What to protect](#what-to-protect)):
Caddy obtains new certificates on a new server — within the rate limits
above. Caddy's own log holds certificate events and errors, without client
addresses, request headers or query strings; it keeps no access log
([Logs](#logs)). It has no admin API: a changed Caddyfile takes
`docker compose restart caddy`.

### Testing the TLS setup locally

Without a public name, Caddy issues from its own CA (`CADDY_TLS=internal`).
`localhost` resolves everywhere; `max-age=0` keeps HSTS out of your
browser:

```bash
cat >yeh-tls-test.env <<'ENV'
JWT_SECRET=<openssl rand -hex 48>
DATA_KEY_SECRET=<openssl rand -hex 48>
POSTGRES_PASSWORD=<openssl rand -hex 32>
ALLOW_OPEN_RESEARCHER_SIGNUP=true
CADDY_TLS=internal
PUBLIC_HOSTNAME=localhost
ACME_EMAIL=test@example.org
HTTP_PORT=127.0.0.1:18080
HTTPS_PORT=127.0.0.1:18443
STRICT_TRANSPORT_SECURITY=max-age=0
EDGE_SUBNET=10.231.0.0/24
TRUST_PROXY=127.0.0.1,::1,10.231.0.0/24
INGRESS_SUBNET=10.232.0.0/24
ENV
docker compose -p yeh-tls-test --env-file yeh-tls-test.env \
  -f docker-compose.yml -f docker-compose.tls.yml up -d --build --wait
docker cp yeh-tls-test-caddy-1:/data/caddy/pki/authorities/local/root.crt ./yeh-test-ca.crt
curl --cacert yeh-test-ca.crt -I https://localhost:18443/          # headers
curl -I http://localhost:18080/                                    # 308 to https://
NODE_EXTRA_CA_CERTS=./yeh-test-ca.crt node scripts/e2e-smoke.mjs https://localhost:18443
docker compose -p yeh-tls-test --env-file yeh-tls-test.env -f docker-compose.yml -f docker-compose.tls.yml down -v
```

For another name, `curl --resolve name:18443:127.0.0.1` (or an
`/etc/hosts` line) points it at the machine.

### Alternative: host nginx + certbot

If the server already runs nginx for other sites, keep it as the TLS edge
instead of the overlay:

- Stack: the base `docker-compose.yml` only (the frontend listens on
  `127.0.0.1:8080`). In `.env`: `PUBLIC_APP_URL` and `CORS_ORIGIN` =
  `https://experiments.example.org`, `STRICT_TRANSPORT_SECURITY=max-age=31536000`
  (the container's nginx sends it — the host nginx adds no security header,
  or browsers would receive them twice), and
  `NGINX_TRUSTED_PROXIES=10.213.0.1` — the address the host's connections to
  `127.0.0.1:8080` arrive from, the `edge` network's gateway (`EDGE_SUBNET`
  with `.1`). Check it: the access log (`docker compose logs frontend`) must
  show real client addresses; if every line shows one internal address,
  trust that one instead.
- Certificate: `apt install certbot python3-certbot-nginx`, then
  `certbot --nginx -d experiments.example.org` (the package's timer renews).
- The site (`/etc/nginx/sites-available/yourexperimenthub`):
  ```nginx
  server {
      listen 443 ssl; listen [::]:443 ssl;
      http2 on;
      server_name experiments.example.org;
      ssl_certificate     /etc/letsencrypt/live/experiments.example.org/fullchain.pem;
      ssl_certificate_key /etc/letsencrypt/live/experiments.example.org/privkey.pem;
      include /etc/letsencrypt/options-ssl-nginx.conf;
      access_log off;                   # the container's nginx keeps the one access log
      client_max_body_size 520m;        # uploads (MAX_UPLOAD_MB + headroom)
      proxy_request_buffering off;      # stream uploads through
      proxy_buffering off;              # stream media
      location / {
          proxy_pass http://127.0.0.1:8080;
          proxy_http_version 1.1;
          proxy_set_header Host $host;
          proxy_set_header X-Forwarded-For $remote_addr;   # OVERWRITE: never pass on what the client sent
          proxy_set_header X-Forwarded-Proto https;
          proxy_read_timeout 300s;
          proxy_send_timeout 300s;
      }
  }
  server {
      listen 80; listen [::]:80;
      server_name experiments.example.org;
      location /.well-known/acme-challenge/ { root /var/www/html; }
      location / { return 308 https://$host$request_uri; }
  }
  ```
- ufw filters a host nginx normally (80/443 open, as above).

### Security headers

Every response of the site carries the same headers, set in one place — the
frontend nginx ([`infra/nginx.conf`](infra/nginx.conf)); neither Caddy nor a
host proxy adds any to them. The only responses nginx never sees — Caddy's
redirect to HTTPS and its own 502/504 while nginx is down — get a strict
baseline from the Caddyfile instead (`default-src 'none'` CSP, `nosniff`,
`DENY`, `no-referrer`, CORP):

| Header | Value | Why |
|---|---|---|
| `Content-Security-Policy` | `default-src 'self'`; scripts from this origin and `https://www.youtube.com` (the IFrame API); frames from `youtube-nocookie.com` / `youtube.com`; **media and images from this origin and any `https:` origin**; `connect-src 'self'`; `frame-ancestors 'none'`; `object-src 'none'`; `base-uri`/`form-action 'self'`; inline styles allowed — plus exactly the origins of an [optional Google service](#optional-google-services) that is on | only this origin's code runs, and it talks only to its API |
| `Strict-Transport-Security` | `max-age=31536000` with the TLS overlay | [HSTS](#hsts) |
| `X-Content-Type-Options` | `nosniff` | no MIME sniffing |
| `X-Frame-Options` | `DENY` | no framing (old browsers; CSP `frame-ancestors` for the rest) |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | other sites see the origin, never a path; YouTube embeds need the origin (`no-referrer` breaks them) |
| `Permissions-Policy` | camera, microphone, geolocation, payment, USB, … off; autoplay, fullscreen, picture-in-picture, encrypted media, sensors and clipboard-write for this origin and the YouTube embed only (features the header does not name, such as web-share, keep the browser default: this origin, delegable to the embed) | the player's features, nothing else |
| `Cross-Origin-Opener-Policy` | `same-origin` | no window handle across origins |
| `Cross-Origin-Resource-Policy` | `same-origin` | other sites cannot embed media, thumbnails or API answers |

The media/image trade-off: researchers configure direct video URLs and
thumbnails on hosts of their choice (a lab server, an institutional CDN),
unknown in advance, so `media-src` and `img-src` accept any HTTPS origin.
Those hosts receive the viewer's IP address when their file is shown — the
privacy notice says so ("Other services"). Everything an injected script
would need stays locked down: script sources, `connect-src`, frames, forms,
plugins. An installation that only uses YouTube and uploaded videos can
narrow both to `'self' https://i.ytimg.com` (images) and `'self'` (media) in
`infra/nginx.conf`.

### Optional Google services

reCAPTCHA v3 and Google Analytics 4 are off unless `.env` sets
`RECAPTCHA_SITE_KEY` + `RECAPTCHA_SECRET_KEY`, or `GA_MEASUREMENT_ID`
(what they do, where they run, how to create the keys and what they mean
for GDPR: [README.md](README.md#optional-google-services)). Compose passes
the same variables to the API and to the frontend nginx, whose entrypoint
(`infra/docker-entrypoint.d/15-yeh-edge.envsh`) adds to the CSP exactly what
an enabled service needs — fixed origins, chosen only by whether the
variable is set, never its value — and logs what it allowed at startup:

| Service | Added to the CSP |
|---|---|
| reCAPTCHA | `script-src https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/`; `frame-src https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/`; `connect-src https://www.google.com/recaptcha/` (Google's reCAPTCHA FAQ) |
| Google Analytics | `script-src https://www.googletagmanager.com`; `connect-src https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com` (images are already allowed from `https:`). Google's CSP guide lists `https://*.google.com` for `connect-src`; the narrower `*.analytics.google.com` covers GA4's collection endpoints without opening every `google.com` service to scripts |

Both unset, the policy is the one above, byte for byte
(`scripts/test_nginx_csp.py` renders it for each configuration; CI checks
the live header of the default stack). Behind your own proxy, do not add a
CSP there: this one is the only one. Turning a service on or off needs
`docker compose up -d` (the frontend container re-renders its configuration;
the API re-reads `.env`), and asks every signed-in person to accept the
Terms of Use again ([Terms of Use](#terms-of-use)).

### HSTS

`Strict-Transport-Security` tells browsers to use HTTPS only for this host
for `max-age` seconds — also when someone types `http://`. Safe rollout:

1. First deployment: `STRICT_TRANSPORT_SECURITY=max-age=300` (5 minutes), and
   check that the site, sign-in and media work over HTTPS.
2. Then the default, `max-age=31536000` (one year), and `docker compose up -d`.
3. `includeSubDomains` only if every name under `PUBLIC_HOSTNAME` serves
   HTTPS (it covers `*.experiments.example.org`, not sibling names).
4. **Never `preload`** unless you control the whole registrable domain and
   every subdomain will serve HTTPS forever: preload lists ship inside
   browsers and take months to leave.

Once a browser has seen the header, turning HTTPS off for that name breaks
the site for that browser until `max-age` runs out. Browsers ignore the
header over plain HTTP, so it is harmless on `http://localhost`.

### Client addresses and rate limits

The rate limits (nginx: sign-in 10/min, session upkeep, research routes; API:
per user, or per client address for anonymous traffic) are only as good as
the client address they see. The chain:

1. **Caddy** sees the real client: Docker forwards published ports with
   iptables (`userland-proxy: false`), keeping the source address, and the
   `public` network has IPv6, so IPv6 clients keep theirs too. Caddy sets
   `X-Forwarded-For` to that address and **ignores** any `X-Forwarded-*` the
   client sent (nothing is trusted in front of it).
2. **nginx** trusts `X-Forwarded-For` and `X-Forwarded-Proto` only from
   `INGRESS_SUBNET` (the realip module; `NGINX_TRUSTED_PROXIES`); a request
   from anywhere else is identified by its peer address. It keys its limits
   on the IPv4 address, or on the **/64** of an IPv6 address (one
   subscriber's network — a client can use any of its 2^64 addresses), and
   overwrites `X-Forwarded-For` with the client address for the API.
3. **The API** trusts `X-Forwarded-For` only from `TRUST_PROXY`: loopback and
   the `edge` subnet (`EDGE_SUBNET`), where only nginx talks to it — never
   the recommender's or the database's networks. `TRUST_PROXY` accepts
   addresses and CIDR blocks only (a hop count or `true` is refused at
   start). Its per-address limits key IPv6 by /64 too.

Checked by the live test ([Testing the TLS setup](#testing-the-tls-setup-locally)):
a client sending its own `X-Forwarded-For` keeps its own budget; two clients
get separate budgets. Behind a CDN or a load balancer in front of Caddy,
Caddy would need that proxy in `trusted_proxies` — not configured here.

### Timeouts and request sizes

A dead upstream fails fast instead of holding the client:

- **Caddy → nginx:** 502 when nginx cannot be reached within 5 s
  (`dial_timeout`); 504 when response headers do not come within 330 s of
  the request being sent (`response_header_timeout`) — a backstop for a
  connection that died without a reset, longer than any wait nginx allows
  itself, so nginx's own 504 answers first otherwise.
- **nginx → API:** 5 s to connect (`proxy_connect_timeout`: a replica that
  is gone gives 502/504 at once); 75 s to answer, except the Python-project
  validation (180 s) and the upload (300 s); `/media` streams.
- **Request bodies:** 8 MB by default (the API's JSON routes take ≤ 3 MB).
  The study save (`PUT /api/v1/research/experiments/<id>/database`) allows
  33 MB — the API's 32 MiB, a large imported history — and the upload
  route `MAX_UPLOAD_MB` + 20 MB; both stream to the API without being
  spooled in nginx's tmpfs (the API authenticates before it reads them). A
  save above 256 KB must reach the API within 60 s (API-CONTRACT.md "Saving
  a study"; the web app retries a dropped save).

## Container hardening

Every service of the stack runs with the same baseline, and each one has
been checked to start and become healthy under it (`docker inspect`):

| Service | User | Root filesystem | Writable | Capabilities | Limits (pids / memory) | Health | Network exposure |
|---|---|---|---|---|---|---|---|
| caddy | 10004 | read-only | `caddy_data` volume, tmpfs `/tmp`, `/config` | `NET_BIND_SERVICE` only¹ | 256 / 256m | `:2020/healthz` (loopback) | publishes 80, 443, 443/udp |
| frontend (nginx) | nginx (101) | read-only | tmpfs `/tmp` (pid, temp files, rendered config) | none | 64 / 256m | `/healthz` | `127.0.0.1:8080` (none with the TLS overlay) |
| api | node (1000) | read-only | `media` volume, tmpfs `/tmp` | none | 256 / 2g | `/api/v1/readyz` | none |
| migrate (one-shot) | node (1000) | read-only | tmpfs `/tmp` | none | 128 / 512m | exit status | none |
| recommender | 10001 | read-only | tmpfs `/tmp` | none | 128 / 3g | `/readyz` | none (internal network) |
| postgres | postgres (70) | read-only | `pgdata` volume, tmpfs socket dir and `/tmp` | none | 256 / 2g | `pg_isready` | none (internal network) |
| executor | 10002 + the socket's group | read-only | `executor_scratch` volume, tmpfs `/tmp` | none — but the **Docker socket**² | 256 / 640m | `/healthz` | none (internal network) |
| egress-proxy | 10003 | read-only | tmpfs `/tmp` | none | 64 / 128m | CONNECT probe | none (build network + its own way out) |

All of them: `no-new-privileges`, `restart: unless-stopped` (migrate: no),
the rotated [logs](#logs). Networks: `database_internal`,
`recommender_internal`, `executor_internal`, `build` and `ingress` are
internal (no route out); `edge` (nginx ↔ API) keeps a route out because the
API calls the email provider, OpenRouter and YouTube's oEmbed; `public` is
Caddy's; `egress` is the egress proxy's (PyPI only).

¹ The `caddy` binary carries the `cap_net_bind_service` file capability, so
executing it requires that capability in the bounding set; binding 80/443
itself needs none (Docker sets `net.ipv4.ip_unprivileged_port_start=0` in
containers).
² The executor controls the Docker daemon (root-equivalent), see
[executor/README.md](executor/README.md) "Security model"; its sandboxes run
under gVisor with their own, stricter limits.

To look for yourself:
`docker inspect -f '{{.Name}} user={{.Config.User}} ro={{.HostConfig.ReadonlyRootfs}} capdrop={{.HostConfig.CapDrop}} capadd={{.HostConfig.CapAdd}} nnp={{.HostConfig.SecurityOpt}} pids={{.HostConfig.PidsLimit}} mem={{.HostConfig.Memory}}' $(docker compose ps -q)`.

## Sizing

The container limits are ceilings, not reservations: the host needs RAM for
what runs at the same time, plus ~0.5 GB for the system and Docker. The
worst case is the sum of the limits plus those 0.5 GB; keep it at or below
the RAM (swap is a buffer, not capacity) — or, where a profile below
overcommits, know which ceilings can really be reached together (it says).
Limits and budgets come from the Compose files and the services' own
startup checks (recommender and executor refuse to start when their budget
does not fit their limit).

**Memory, per service (defaults):**

| Service | Limit | What it covers | Knobs |
|---|---|---|---|
| postgres | 2 GB | `shared_buffers` 512 MB + `/dev/shm` 256 MB + autovacuum 3 × 256 MB + working memory | `POSTGRES_MEM_LIMIT`, `POSTGRES_SHARED_BUFFERS`, `POSTGRES_MAINTENANCE_WORK_MEM`, `POSTGRES_WORK_MEM`, `POSTGRES_MAX_CONNECTIONS`, `POSTGRES_SHM_SIZE` |
| api (each replica) | 2 GB | Node with **study saves**: a maximum-size save (25 000 imported rows + 25 000 described videos, ~27 MiB) peaks at ~0.86 GB, two at once (`RESEARCH_MAX_CONCURRENT_LARGE_SAVES`, 2) at ~1.6 GB (measured, uploads off); with uploads, 2 ffmpeg on a 4K upload + tmpfs | `API_MEM_LIMIT`, `RESEARCH_MAX_CONCURRENT_LARGE_SAVES`, `MAX_UPLOAD_MB` |
| recommender | 3 GB | research slots × (512 + 160 MB) + 128 MB dataset cache + 256 MB = 2 400 MB | `RECOMMENDER_MEM_LIMIT`, `RECOMMENDER_MAX_CONCURRENT_RESEARCH_REQUESTS` (1 slot: 1 056 MB, 2: 1 728 MB), `RECOMMENDER_DATASET_CACHE_MB` |
| frontend | 256 MB | nginx, rate-limit zones, spooled request bodies | `FRONTEND_MEM_LIMIT` |
| caddy (TLS overlay) | 256 MB | TLS, HTTP/3 | `CADDY_MEM_LIMIT` |
| migrate | 512 MB | a few seconds at each start, before the api replicas start: never adds to their peak | — |
| backup verification (weekly, full mode) | 512 MB | the throwaway PostgreSQL of `backup-verify.sh` (its tar helpers need little) | `BACKUP_VERIFY_MEMORY` |
| system and Docker | ~0.5 GB | always | — |
| executor (overlay) | 640 MB | the executor process and its docker clients (590 MB budget); during a build the overlay spooled to `/scratch` adds page cache (reclaimable) | `EXECUTOR_MEM_LIMIT`, `EXECUTOR_BODY_BUDGET_MB` |
| executor sandboxes | `SANDBOX_MEMORY_BUDGET_MB`: by default the sum of the caps, 6 × 1 GB warm + 2 × 1 GB validations + 1 × 2 GB build = **10 GB** | researcher projects, environment builds | `SANDBOX_MEMORY_BUDGET_MB`, `EXECUTOR_SANDBOX_MEMORY_MB`, `BUILD_MEMORY_MB`, `MAX_WARM_SANDBOXES`, `MAX_CONCURRENT_VALIDATIONS`, `MAX_CONCURRENT_BUILDS` |
| egress-proxy (overlay) | 128 MB | builds' PyPI traffic | — |

**The sandboxes share one memory budget.** Every sandbox container — a
warm project sandbox, a validation run, an environment build — reserves its
`--memory` (`EXECUTOR_SANDBOX_MEMORY_MB`, or `BUILD_MEMORY_MB` for a build)
from `SANDBOX_MEMORY_BUDGET_MB` before it starts and gives it back when it
is gone. A sandbox that does not fit first evicts idle warm sandboxes (the
researcher's own before other researchers', least recently used first;
never one in use), then waits a moment and is refused (`503
EXECUTOR_BUSY`: participants get the study's fallback order for that
impression, a researcher's validation asks to retry; a build waits in the
background instead). So a small budget holds *either* a build and a warm
sandbox, *or* several warm sandboxes — whatever is needed at the moment —
and the sandboxes together never exceed it (a project that allocates more
than its sandbox is killed alone: "The sandbox was killed, most likely for
exceeding its memory limit"). Unset, the budget is the sum of the caps and
never binds; the executor warns at startup (`sandbox_memory_budget_exceeds_host`)
when it is larger than the machine's RAM. Details:
[executor/README.md](executor/README.md) ("Sandbox memory budget").

**Profiles** (the `.env` lines are below the table; GB as Docker counts
them: 1g = 1024m):

| | 2 GB | 4 GB with Python projects | 8 GB | Large |
|---|---|---|---|---|
| Host | 2 GB RAM, 1–2 vCPU, 2 GB swap | 4 GB RAM, 2–4 vCPU, 2 GB swap, no `/dev/kvm` (gVisor systrap) | 8 GB RAM, 4 vCPU, 2 GB swap | 32 GB RAM, 8 vCPU |
| Python projects (executor) | no | yes, one build *or* a second warm sandbox at a time | yes | yes, defaults |
| Sum of limits + system | 2.6 GB (over RAM: see below) | 5.1 GB (over RAM: see below) | 7.75 GB | 2 + 4 + 3 + 0.5 + 10.8 + 0.5 + 0.5 (verification) = **21.3 GB** |
| Backup verification on the server | `BACKUP_VERIFY_MODE=integrity` (the full restore test in the monthly drill, on your workstation) | same | same | full (default) |
| Disk | 40 GB (uploads off) | 40 GB (uploads off; `ENV_TOTAL_MAX_GB=5`) | 100 GB, or a second volume for backups | 500 GB+, backups on their own volume |

The figures under "Measured" come from the full production stack (base +
executor overlay + TLS overlay with Caddy, uploads off) on Docker 29 with
runc (no gVisor on the measuring machine; see "gVisor" below), sampling
`docker stats` (working set) every 1–2 s and reading each container's
cgroup `memory.peak` (high-water mark including page cache) afterwards,
during: idle; the three end-to-end journeys (`scripts/e2e-smoke.mjs`,
`e2e-research-algorithm.mjs`, `e2e-python-project.mjs`); a load test of 20
participants ranking every 10 s for 2 minutes (10 on a Python-project arm,
10 on a quick-function arm, each with a 300-video, 3 000-interaction
study, plus a rating event per ranking) with an environment build (polars,
statsmodels, lightgbm, xgboost-cpu: a 275 MB layer) and two validations in
parallel; and two maximum-size study saves.

### 4 GB with Python projects

```bash
# PostgreSQL
POSTGRES_MEM_LIMIT=512m
POSTGRES_SHARED_BUFFERS=128MB
POSTGRES_EFFECTIVE_CACHE_SIZE=512MB
POSTGRES_WORK_MEM=8MB
POSTGRES_MAINTENANCE_WORK_MEM=64MB
POSTGRES_SHM_SIZE=128m
POSTGRES_MAX_CONNECTIONS=40
# API (uploads off): one maximum-size study save at a time
API_MEM_LIMIT=768m
RESEARCH_MAX_CONCURRENT_LARGE_SAVES=1
# Recommender: one research slot, 1 x (512 + 160) + 64 + 256 = 992 MB
RECOMMENDER_MAX_CONCURRENT_RESEARCH_REQUESTS=1
RECOMMENDER_DATASET_CACHE_MB=64
RECOMMENDER_MEM_LIMIT=1g
FRONTEND_MEM_LIMIT=128m
CADDY_MEM_LIMIT=128m
# Executor process: 64 + 6 x 32 + 24 + 10 x (2 + 1 + 1 + 2 + 4) + 64 = 444 MB
EXECUTOR_MEM_LIMIT=448m
EXECUTOR_BODY_BUDGET_MB=32
EXECUTOR_MAX_CONNECTION_THREADS=16
# Sandboxes: 1 536 MB shared = a build + a warm sandbox, or 2 warm sandboxes
SANDBOX_MEMORY_BUDGET_MB=1536
EXECUTOR_SANDBOX_MEMORY_MB=768
BUILD_MEMORY_MB=768
ENV_MAX_MB=300
ENV_TOTAL_MAX_GB=5
MAX_WARM_SANDBOXES=2
MAX_CONCURRENT_EXECUTIONS=2
MAX_CONCURRENT_VALIDATIONS=1
```

Every startup check accepts it (executor `resource_budget_ok` 444 ≤ 448 MB
with `sandboxMemoryBudgetMb` 1 536; recommender `memory_budget_ok` 992 ≤
1 024 MB), and the three end-to-end journeys pass with it. Without Python
projects, leave the executor lines out (the limits then sum to 3.0 GB with
the system).

**Measured** (MiB; working set = `docker stats`, peak = cgroup `memory.peak`):

| Container | Limit | Idle | Peak, e2e journeys | Peak, load test | Peak, 2 max-size saves | `memory.peak` |
|---|---|---|---|---|---|---|
| postgres | 512 | 53 | 68 | 97 | 300 | 512 (page cache, reclaimed; no OOM) |
| api | 768 | 40 | 109 | 129 | 768 (+178 swap) | 768 |
| recommender | 1 024 | 61 | 75 | 77 | 68 | 93 |
| frontend | 128 | 7 | 10 | 15 | 15 | 20 |
| caddy | 128 | 14 | 17 | 21 | 22 | 26 |
| egress-proxy | 128 | 9 | 10 | 13 | 10 | 24 |
| executor | 448 | 23 | 42 | 64 | 53 | 354 (incl. the build's spooled layer in page cache) |
| warm project sandbox | 768 each | — | 100 | 106 | — | — |
| validation sandbox | 768 | — | 68 | 107–135 | — | — |
| build sandbox (275 MB environment) | 768 | — | 25 (tabulate) | 433–442 | — | — |
| **whole stack** | | **210** | **242–323** | **747–837** | **1 237** | |

- **The limits overcommit the RAM by ~1 GB** (4.56 GB of limits + 0.5 GB
  system on 4 GB), on purpose: most ceilings are worst cases that cannot
  coincide. What researchers can drive to a hard ceiling — all sandboxes
  at the budget (1.5 GB, their `--memory` has no swap) and a quick
  function at the recommender's full budget (1 GB) — plus every other
  service at its measured peak and the system comes to ~3.4 GB; only if a
  maximum-size study import runs at that very moment (the API at its
  768 MB) does it reach ~4.1 GB, the excess going to swap. The whole stack
  under the load test used under 0.9 GB.
- **A maximum-size study save** (25 000 rows + 25 000 described videos)
  takes ~9 s and pushes the API to its limit with ~0.2 GB of swap; a
  second one waits for the first (`RESEARCH_MAX_CONCURRENT_LARGE_SAVES=1`,
  then `503 SAVE_BUSY` after 30 s). With `API_MEM_LIMIT=1g` it would fit
  in RAM (alone, without a limit, one peaks at ~0.86 GB); with 512m it
  takes ~0.35 GB of swap, and with 512m and two at once the API was
  OOM-killed (restart, 502) — keep the knob at 1 on small hosts.

**What researchers get, compared with the defaults:**

- **Concurrency:** 2 warm project sandboxes (6), 2 sandbox calls at once
  (4), 1 validation at a time (2), 1 quick-function slot (3). With 20
  participants ranking at once: project arm p50 0.6–1.1 s / p95
  1.1–1.8 s, quick-function arm p50 0.8–1.5 s / p95 1.5–2.3 s (requests
  queue on the one sandbox / slot; an idle server answers a warm ranking
  in ~0.1 s).
- **Warm starts:** a validation or build that needs the memory evicts an
  idle warm sandbox; that study's next ranking is a cold start (load + fit,
  ~5–10 s; the API serves the fallback order meanwhile) and a request that
  finds the budget full while a build and a validation run is refused
  (fallback). In the load test 18–28 of 120 project-arm rankings fell back,
  including the very first cold start.
- **Memory per project sandbox:** 768 MB (1 024). Under gVisor, importing
  numpy/pandas/scikit-learn takes ~330–400 MB of it (below), leaving
  ~350 MB for the researcher's data and model.
- **Environment size:** 300 MB per environment (500), 5 GB in total (20).
  polars + statsmodels + lightgbm + xgboost-cpu (275 MB; the last two
  install but do not import: the base image has no `libgomp`) fit and built in
  75–155 s, peaking at 442 MiB (1.6 × the layer) in their 768 MB build
  sandbox. A build's two tmpfs mounts hold up to 2 × `ENV_MAX_MB`
  (downloaded wheels and the installed tree) next to pip's ~150 MB: keep
  `BUILD_MEMORY_MB` ≥ 2 × `ENV_MAX_MB` + 150 (a build over its memory fails
  alone).

**gVisor.** The measurements ran under runc (Docker Desktop cannot run
gVisor). Under gVisor a sandbox keeps the pages of the libraries it
imports in the sentry's own memory instead of the shared host page cache:
a `runsc --rootless do` probe of the load test's project reported 327 MiB
inside gVisor against 144 MiB natively. Hence 768 MB sandboxes rather than
512 MB on this profile; check `docker stats` of a warm `yeh-sandbox-*` on
your VPS and raise `EXECUTOR_SANDBOX_MEMORY_MB` (with
`SANDBOX_MEMORY_BUDGET_MB`) if your researchers' projects need more.

### 2 GB (no Python projects)

```bash
POSTGRES_MEM_LIMIT=384m
POSTGRES_SHARED_BUFFERS=96MB
POSTGRES_EFFECTIVE_CACHE_SIZE=384MB
POSTGRES_WORK_MEM=4MB
POSTGRES_MAINTENANCE_WORK_MEM=32MB
POSTGRES_SHM_SIZE=64m
POSTGRES_MAX_CONNECTIONS=30
API_MEM_LIMIT=512m
RESEARCH_MAX_CONCURRENT_LARGE_SAVES=1
RECOMMENDER_MAX_CONCURRENT_RESEARCH_REQUESTS=1
RECOMMENDER_DATASET_CACHE_MB=64
RECOMMENDER_MEM_LIMIT=1g
FRONTEND_MEM_LIMIT=128m
CADDY_MEM_LIMIT=128m
```

Measured (base + TLS overlays): idle 155–170 MiB for the whole stack, the
smoke and research journeys pass (peak 236 MiB), 20 participants on a
quick-function arm peak at 240 MiB (p50 0.7 s, p95 1.2 s). The limits (2.1
GB + 0.5 GB system) overcommit 2 GB; a quick function at the
recommender's full budget plus the measured rest stays under ~1.8 GB, and
a maximum-size study import puts ~0.35 GB of the API into swap (measured
at 512m; it completes in ~10 s). **The executor does not fit:** its
smallest useful setting — one 768 MB sandbox *or* one build at a time —
plus a quick function at the recommender's budget plus the system already
come to 2.3 GB, before PostgreSQL, the API, the executor process and the
proxy.

### 8 GB and larger

8 GB: the 4 GB profile's recommender, frontend and Caddy lines, and the
executor with its default process limit and a 3.25 GB budget that four
warm sandboxes, a validation and a build share:

```bash
POSTGRES_MEM_LIMIT=1g
POSTGRES_SHARED_BUFFERS=256MB
POSTGRES_EFFECTIVE_CACHE_SIZE=1GB
POSTGRES_MAINTENANCE_WORK_MEM=128MB
POSTGRES_SHM_SIZE=128m
POSTGRES_MAX_CONNECTIONS=50
API_MEM_LIMIT=1g
RESEARCH_MAX_CONCURRENT_LARGE_SAVES=1
SANDBOX_MEMORY_BUDGET_MB=3328
EXECUTOR_SANDBOX_MEMORY_MB=768
BUILD_MEMORY_MB=1280
MAX_WARM_SANDBOXES=4
MAX_CONCURRENT_EXECUTIONS=2
MAX_CONCURRENT_VALIDATIONS=1
```

(1 + 1 + 1 + 0.125 + 0.125 + 0.625 + 0.125 + 3.25 + 0.5 = 7.75 GB.)
Large: the defaults, `--scale api=2`.

CPU: nothing is CPU-capped but the sandboxes (`SANDBOX_CPUS`, `BUILD_CPUS`,
1 each). A recommender research slot keeps one core busy while it ranks, so
more slots than cores only queue; nginx runs 2 workers; PostgreSQL uses one
core per active query (`POSTGRES_MAX_PARALLEL_WORKERS_PER_GATHER`, 1).

**Disk:**

| What | Size |
|---|---|
| System, Docker images and build cache | ~10 GB (`docker builder prune` after upgrades); with the executor + the ~500 MB sandbox base image |
| Researcher environment images (executor) | ≤ `ENV_TOTAL_MAX_GB` (20); the build spool `executor_scratch` ≤ `ENV_MAX_MB` × `MAX_CONCURRENT_BUILDS` |
| Database | grows with studies: interactions, answers, synthetic-run audit rows (roughly 1 GB per few million interactions) |
| Media | ≤ `MEDIA_TOTAL_MAX_GB` (50), and uploads keep `MEDIA_MIN_FREE_GB` (5) free |
| Local backups | up to `BACKUP_KEEP_DAILY` + `BACKUP_KEEP_WEEKLY` (11) × (compressed dump + media archive); media barely compresses, so with 50 GB of media plan ~550 GB — or keep fewer local copies (e.g. `BACKUP_KEEP_DAILY=3`, `BACKUP_KEEP_WEEKLY=0`) and the rest off-site |
| Backup verification (full mode, while it runs) | on Docker's disk: the restored database (≈ its live size) + every media file uncompressed, + `BACKUP_MIN_FREE_GB` (2) kept free — `backup-verify.sh` checks it before it starts and fails otherwise; with 50 GB of media, plan 50+ GB free on that disk or verify in integrity mode |
| Logs | `local`: ≤ 100 MB per container (5 × 20 MB, compressed when rotated), ~1 GB for the whole stack; `journald`: `SystemMaxUse` |
| Caddy's certificates | < 10 MB |

A small VPS: set its profile's variables, keep uploads off (or a low
`MEDIA_TOTAL_MAX_GB`), verify backups in integrity mode on the server (and
fully in the monthly drill), and move backups to a second volume or reduce
local retention as above.

## Logs

Every service writes its log to its container log (stdout/stderr); nothing
else writes log files. What a line holds:

| Service | What it logs | Personal data |
|---|---|---|
| caddy (TLS overlay) | certificate management (issuance, renewal), start and stop, proxy errors — filtered in the Caddyfile: no client address, no request headers, no query string. No access log | none |
| frontend (nginx) | **access log**: client address, time, method, path **without its query string**, status, bytes, duration, request id — no referer, no user agent; **error log**: critical conditions only (`error_log stderr crit` — nginx's ordinary error lines repeat the full request line, query string included; rate-limited and failed requests show in the access log as 429, 502, 504) | **IP addresses** |
| api | per request: method, path without query string, status, duration, request id — no client address; background jobs; errors; account deletions as an audit line (random id, account type, choice, counts); administrators' actions as audit lines (`admin_action`: the action, the administrator's id, the target's id). Passwords, tokens (access, refresh, media `?t=`, invitation, password reset and email confirmation links), API keys, cookies, `Authorization` headers and email addresses are masked in every line, whatever the call site passes ([`backend/src/lib/logging.ts`](backend/src/lib/logging.ts): pino `redact` + a scrubbing hook, tested) | random ids in paths (videos, studies, accounts) and study codes; no IP, no email |
| recommender | request id, path, status, duration; start-up budget checks; its own errors — never request bodies, participant ids or researcher code output | none |
| executor, egress proxy | request path (experiment, build and image ids), status; sandbox and build lifecycle; the host:port a build connects to. Researcher code output goes back to the researcher, never to a log; sandboxes log nothing (`--log-driver none`) | none |
| postgres | start, checkpoints, errors — with `log_error_verbosity=terse` (`POSTGRES_LOG_ERROR_VERBOSITY`): without the DETAIL lines that quote row values, such as a duplicate email address | none expected |
| migrate | the migrations it applies | none |

The privacy notice (`/privacy`, four languages) describes exactly this.
Change the formats, change the notice ([frontend/src/lib/i18n/privacy/](frontend/src/lib/i18n/privacy/)).

**Retention.** One setting for every service of the stack, `LOG_DRIVER`
(the `x-logging` anchor of the Compose files):

- **`local`** (default) — Docker rotates each container's log by **size**:
  5 files of 20 MB, rotated files compressed, so at most 100 MB per
  container and ~1 GB for the whole stack (8–10 containers). Other sizes:
  the daemon's `log-opts` ([Docker daemon settings](#docker-daemon-settings);
  they apply because the daemon's default driver is `local` too). Size is
  not time: a line stays until 100 MB of newer lines push it out — days on
  a busy server, months on a quiet one (nginx writes ~150 bytes per
  request: 10 000 requests a day fill 100 MB in two months). The notice
  then says logs are deleted "after a limited time, according to the
  operator's rules" (`PRIVACY_LOG_RETENTION_DAYS` unset).
- **`journald`** (recommended on a server) — the logs go to the host's
  systemd journal, which deletes them by **age**, so the notice can state a
  number of days. `/etc/systemd/journald.conf.d/90-yeh-retention.conf`:
  ```ini
  [Journal]
  Storage=persistent
  SystemMaxUse=2G
  MaxFileSec=1day
  MaxRetentionSec=13day
  ```
  `systemctl restart systemd-journald`. journald starts a new file every day
  and deletes a file once all of it is older than `MaxRetentionSec`, at the
  next daily cut: a line is gone at most `MaxRetentionSec` + `MaxFileSec`
  after it was written — 14 days here. Then, in the stack's `.env`,
  `LOG_DRIVER=journald` and `PRIVACY_LOG_RETENTION_DAYS=14`, and
  `docker compose up -d` (it recreates the containers; their old `local`
  logs go with them). journald rate-limits each systemd unit, and every
  container logs through `docker.service`: on a busy platform lift it with
  `systemctl edit docker` → `[Service]` `LogRateLimitIntervalSec=0`. The
  retention applies to the whole journal (sshd, sudo — which hold IP
  addresses too).

The API warns at start when `PRIVACY_LOG_RETENTION_DAYS` is set but
`LOG_DRIVER` is not `journald`. Choose the number of days with your data
protection officer: long enough to investigate abuse, no longer.
`docker compose logs` reads either driver; with journald also
`journalctl CONTAINER_NAME=<project>-frontend-1 --since today`. Never
`LOG_DRIVER=json-file`: without the options the anchor cannot carry, it
keeps everything forever.

## Email

The platform sends four kinds of email, all from `EMAIL_FROM` through
[Resend](https://resend.com) (`RESEND_API_KEY`): participant invitations,
email confirmation links (at registration, and on request), password reset
links ("Forgot your password?") and a "your password was changed" notice
after a reset or a password change (no link; it tells the person to reset
the password and contact you — `PRIVACY_CONTACT_EMAIL` — if it was not
them). Subjects are fixed, the texts are the
platform's in English, French, Dutch or German, and the links point to
`PUBLIC_APP_URL` — set it to the public `https://` address.

**Set it up once.**
1. A sending domain you control, ideally a subdomain used only for this
   (`mail.experiments.example.org`), so its reputation is the platform's own.
2. Add the domain in Resend and create the DNS records it shows: **SPF** (a
   TXT record on Resend's bounce subdomain authorizing its servers),
   **DKIM** (the TXT record with Resend's public key) and, for the domain,
   a **DMARC** policy — start with `_dmarc.<domain> TXT "v=DMARC1; p=none;
   rua=mailto:dmarc@example.org"`, then tighten to `p=quarantine` once the
   reports show only Resend sending. Wait until Resend shows the domain as
   verified.
3. An API key with *sending access* only, for that domain:
   `RESEND_API_KEY=re_…` and `EMAIL_FROM="Experiments <no-reply@mail.experiments.example.org>"`
   in `.env`; `docker compose up -d`. Check: register an account, confirm
   with the link received, then "Forgot your password?".

Resend processes the recipients' addresses on your behalf: name it in your
records of processing and, where required, sign its data processing
agreement; check that the privacy notice's "Other services" fits
([README.md](README.md#privacy--gdpr)).

**Without email delivery** (no `RESEND_API_KEY`) a production server sends
nothing: no invitation email (researchers share the links themselves), no
email confirmation and no password reset (`503 EMAIL_DELIVERY_UNAVAILABLE`;
the web app hides "Forgot your password?"). The API says so at every start
(`WARNING: EMAIL DELIVERY IS NOT CONFIGURED`). Researchers then cannot
confirm their address, which they need to create or publish studies, send
invitations, upload videos or build environments — unless you set
`EMAIL_VERIFICATION_REQUIRED=false` (they are then not asked to; keep
researcher sign-up behind `RESEARCHER_SIGNUP_CODE`). Development and test
servers print the confirmation and reset links on the API's output instead,
marked `[dev-only]`; a production server never prints or logs a link.

**A link by hand.** For a person whose mailbox never receives the platform's
emails (or a server without delivery), issue the link and give it to them
through a channel you trust — it is printed, not emailed, and works like the
emailed one (single use; the person's earlier link of that kind stops
working):

```bash
docker compose exec -T api node dist/cli/account-links.js verify-email person@example.org
docker compose exec -T api node dist/cli/account-links.js reset-password person@example.org --language fr
```

Exit status 3: no account with that address. Opening a confirmation link
yourself confirms the address — do that only for someone whose identity you
checked otherwise.

**Limits.** An account receives at most 3 links of each kind per hour,
whoever asks; `POST /auth/password/forgot` accepts 10 requests per 15 minutes
per client address (and nginx's auth limit applies); invitations follow
`RESEARCH_MAX_INVITATION_EMAILS_PER_DAY`. Delivery failures are logged by
the API without the address or the link (`account email delivery failed`,
`invitation delivery failed`).

## Administrators

The web app has a small administration page (`/admin`, "Administration" in
the account menu) for accounts the operator chose. **Only the operator grants
or revokes the role**, from the server — there is no way to do it through the
web:

```bash
docker compose exec -T api node dist/cli/admin.js grant person@example.org
docker compose exec -T api node dist/cli/admin.js list
docker compose exec -T api node dist/cli/admin.js revoke person@example.org
```

`grant` takes effect at the person's next page load, `revoke` at once (every
request re-reads the role). An administrator keeps their account type — a
researcher administrator still has their studies, a participant one their
participations. Exit status: 0 done (or nothing to change), 2 usage, 3 no
account with that address. Keep the role to a few people you trust: they see
every account's email address.

**What administrators can do** (API-CONTRACT.md "Administration"):
- **Accounts** — list and search by email or handle (type, confirmed or not,
  creation date, suspension, numbers of studies and videos), and:
  - *suspend*: every session of the account ends at once and it can no
    longer sign in ("This account is suspended", only shown after the right
    password), refresh a session or use a token; *unsuspend* lifts it. Its
    videos and studies stay as they are — published studies keep accepting
    participants and videos stay visible — until an administrator removes or
    archives them separately;
  - *confirm the email address* (a support case: the person proved the
    address another way);
  - *send a password reset link* (emailed, in English, through the usual
    path: one hour, single use, at most 3 an hour; on a server without email
    use `dist/cli/account-links.js` instead, [Email](#email));
  - *delete the account* with the self-service deletion's purge (journal
    entry included, [The deletion journal](#the-deletion-journal)); a
    participant's study data is withdrawn.
- **Videos** — list and search (private ones included) and *remove* one:
  the owner's own deletion (media file, comments, likes, views; studies that
  use it keep an unplayable row without its details).
- **Studies** — list and search by name, code or owner, and *archive* one:
  it stops accepting participants and stops being a shared dataset; its data
  stays with its owner, who can publish it again.

**Moderating an abusive owner**: archiving or removing alone is easy to undo
— the owner can publish the study again or upload the video again. First
*suspend* the account (it can no longer sign in or act), then archive its
studies and remove its videos; delete the account when it should go for
good. Unsuspend only once the matter is settled.

An administrator cannot suspend or delete their own account, and two
administrators acting on each other at the same moment cannot leave the
platform without one. Everyone who is not an administrator — signed in or
not — gets the answer of an unknown address from these routes and pages.
Every action writes one log line (`"event":"admin_action"`, the action, the
administrator's id, the target's id — no address, name or title); read them
with `docker compose logs api | grep admin_action`. The routes are
rate-limited (120 reads and 30 actions a minute per administrator).

A suspended person cannot download or delete their data themselves: answer
such a request by email — delete the account from the administration page,
or lift the suspension while they download their data.

## Terms of Use

The web app's Terms of Use (`/terms`, in English, French, Dutch and German)
are accepted at registration. They make researchers the controllers of
their studies' data and the operator their processor (with GDPR Article 28
data processing terms), describe acceptable use, licences, the service "as
is" and the limits of liability, suspension and changes
([README.md](README.md#terms-of-use) summarizes them).

> **They are a template, not legal advice.** Before opening the platform,
> have them reviewed by a lawyer for your institution and country (in
> particular liability, governing law and jurisdiction, consumer rules, and
> whether your institution needs a separate data processing agreement with
> its researchers), and adapt the texts in
> `frontend/src/lib/i18n/terms/` (keep the four languages in step).

**Settings** (`.env`): the operator named is the privacy notice's
(`PRIVACY_OPERATOR_NAME`, `PRIVACY_CONTACT_EMAIL`); `TERMS_GOVERNING_LAW`
and `TERMS_JURISDICTION` are shown as written — write them as they should
read in every language (e.g. `Belgium`, `the courts of Brussels`). Unset,
the page uses generic wording ("the law of the country where the operator
is established") and the API warns at startup.

**Publishing a new version.** Edit the texts, bump `TERMS_VERSION` (a date)
in both `frontend/src/lib/terms.ts` and `backend/src/modules/account/terms.ts`
(a test keeps them equal), and deploy. Every account is then asked to accept
the new version at its next visit, in a dialog that replaces the page;
until it accepts, the API refuses its changes (`403 TERMS_NOT_ACCEPTED`) —
participants' study answers wait on their device and are sent once they
accept. Reading, downloading the account's data and deleting the account
stay possible. Announce substantial changes beforehand (by email to your
researchers, for example). Each account stores the version and the time it
accepted (also in its data download); nothing else needs migrating.

**Optional Google services.** The terms include a clause for each
[optional Google service](#optional-google-services) that is on (reCAPTCHA:
registration and password reset are protected by it, Google's Privacy
Policy and Terms of Service apply; Google Analytics: audience of the public
and researcher pages with consent only, never in studies). The version in
force is `TERMS_VERSION` plus one suffix per enabled service
(`2026-10-02+recaptcha+analytics`, `GET /capabilities` → `terms.version`),
so enabling or disabling one is a new version: every account accepts it
again as above, and the acceptance records which services the text named.
Tell your researchers before you turn one on.

The terms tell researchers that the operator informs them of intended
changes of other processors (hosting, email delivery, backup storage) so
they can object: do so (an email to researchers or an updated privacy
notice) before you change provider — Google, once you enable one of its
services, is one of them.

## Updating a deployment

Updates are commits of this repository: code, migrations and — since every
base image is pinned by digest and every application dependency by
lockfile — the images' bases and packages too. The exception: the API
image's Alpine packages (ffmpeg, openssl) are whatever Alpine serves when
you build. Nothing updates itself (no auto-pull, no `latest`); Dependabot's
weekly pull requests, once merged and green in CI, are what you deploy.
Deploy often: security fixes arrive the same way.

**1. Decide what you deploy.** A commit of `main` whose CI run is green
(the `images` job scanned images built from the same Dockerfiles, pins and
lockfiles; yours can differ by newer Alpine packages in the API image, and
advisories published since the run are not covered). See what changes and
whether it brings migrations or new settings:

```bash
cd /opt/yourexperimenthub
git fetch origin
git log --oneline HEAD..origin/main
git diff --stat HEAD..origin/main -- backend/prisma/migrations .env.example docker-compose*.yml
git rev-parse HEAD > /root/yeh-previous-commit    # for a rollback
```

New variables in `.env.example` have defaults unless the change says
otherwise; read the changed Compose files and this guide's sections they
point to.

**2. Back up first.** A migration is applied at start and is not
reversible otherwise:

```bash
sudo -i
set -a; . /etc/yeh-backup.env; set +a
cd /opt/yourexperimenthub
bash scripts/backup.sh --tag before-upgrade && bash scripts/backup-verify.sh
```

**3. Update.**

```bash
git merge --ff-only origin/main          # or: git checkout <commit>
python3 scripts/check-pins.py            # every image pinned by digest, lockfile installs only
docker compose pull --ignore-buildable   # the pinned postgres image; Caddy is rebuilt below with Alpine security updates
APP_COMMIT=$(git rev-parse --short HEAD) docker compose build   # our images, from their pinned bases and lockfiles (study exports name the commit)
docker compose up -d --wait              # migrate runs first, then the API replicas
docker compose ps; docker compose logs --tail 20 migrate
```

Docker checks every layer it pulls against the pinned digest, so a
registry cannot substitute other content. With the executor overlay, a
change of `sandbox/` makes the executor rebuild its base image at start
(Python projects report "unavailable" for a few minutes; researcher
environments keep working afterwards).

**4. Check** as a user: open the site, sign in, play a video, open a study
dashboard; `curl -fsS https://<host>/api/v1/readyz`. Then reclaim disk:
`docker image prune -f && docker builder prune -f --filter until=168h`.

**Rolling back.** Without a new migration: `git checkout "$(cat
/root/yeh-previous-commit)" && docker compose build && docker compose up -d
--wait`. With one, the old code cannot run on the migrated database:
restore the `before-upgrade` backup after checking out the previous commit
([Restore](#restore), `--force`) — everything written since the update is
lost, so decide quickly, and prefer fixing forward when the problem is
small.

**PostgreSQL major versions** (16 → 17) are never proposed by Dependabot:
the data directory of one major does not start under the next. The path is a
dump and restore, which is what the backup tools do: take and verify a
backup, stop the stack (`docker compose down`), remove the database volume
(`docker volume rm <project>_pgdata` — only after the backup is verified
and copied off-site), deploy the commit that pins the new major, then
`bash scripts/restore.sh --force <backup>`. The project does not test this
path; rehearse it on a copy of the server first.

## What to protect

| What | Where | In the backups? | How it comes back |
|---|---|---|---|
| Database: accounts, consents, studies, participation, interactions, comments, … | `pgdata` volume | **yes** (`pg_dump`) | `restore.sh` |
| Media: uploaded videos and thumbnails | `media` volume (`/app/uploads`) | **yes** (tar; the upload spool `tmp/` is left out) | `restore.sh` |
| The deletion journal: account deletions (random ids, no personal data) | `$BACKUP_DIR/deletion-journal.tsv`, copied every 15 minutes; off-site with `DELETION_JOURNAL_OFFSITE_CMD` | no — it must outlive them | `restore.sh` replays it ([The deletion journal](#the-deletion-journal)) |
| The stack's `.env` (`DATA_KEY_SECRET`, `JWT_SECRET`, `POSTGRES_PASSWORD`, privacy operator, …) | repository checkout | **no** | keep a copy in your password manager (below) |
| `/etc/yeh-backup.env`, systemd units, rclone configuration | the server | no | reinstall from `infra/backup/` and your notes |
| The age **private key** of encrypted backups | never on the server | no | your password manager + an offline copy |
| Images: api, frontend, recommender, executor, egress proxy, Caddy | Docker | no | rebuilt from the repository (`docker compose build`) at the backup's commit |
| Executor base image `yeh-sandbox-base:scientific-cpu-1` | Docker | no | rebuilt by the executor at its first start |
| Researchers' environment images (`yeh-env:<hash>`) | Docker | no | rebuilt from the requirements stored in the database ([below](#executor-images)) |
| TLS certificates and the ACME account (`caddy_data` volume, TLS overlay) | Docker | no (optional) | Caddy obtains new ones at its first start — within Let's Encrypt's rate limits (5 certificates per name and week); copy the volume if you move servers often |
| `executor_scratch` volume, recommender and API caches, sessions in flight | | no | transient |
| Container logs, nginx access logs | Docker or journald | no | not needed to recover; they have their own retention ([Logs](#logs)) |

### Secrets

**Keep the stack's `.env` safe, `DATA_KEY_SECRET` above all.** The two
application secrets have different lives:

- `JWT_SECRET` signs sessions and media links only. Rotate it whenever it may
  have leaked: everybody is signed out, nothing stored changes.
- `DATA_KEY_SECRET` keys every identifier the platform stores or publishes:
  server-derived participant ids (`p-…`, `invite-…`), the pseudonyms and row
  order of shared datasets, table cursors and the anonymous view
  de-duplication codes. **Generate it once and never change it after the
  first study data exists**: with another key, participants who join later
  get ids that no longer match their earlier rows' scheme, and researchers who
  copied a shared dataset see different pseudonyms than before. It is not in
  the backups — a restore needs the same value, so keep it with the `.env` in
  your password manager (and an offline copy). If it ever leaks, it does not
  let anyone sign in, but someone who also knows account ids could recompute
  participant ids: treat that as a personal-data incident.
- `RECAPTCHA_SECRET_KEY` (only with the [optional reCAPTCHA](#optional-google-services))
  goes to Google's siteverify and nowhere else (never logged). If it leaks,
  create a new key pair in the reCAPTCHA console and replace both keys.

The API refuses to start in production without both (≥ 32 characters) or with
the same value for both. `POSTGRES_PASSWORD` may change (a restore creates the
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

# 3. Timers: a backup every night, a verification every Sunday, the deletion
#    journal copied every 15 minutes, alerts on failure. The units see a
#    read-only file system except BACKUP_DIR: create it first (another
#    BACKUP_DIR: change ReadWritePaths= in the three .service files too). They
#    wait for time-sync.target (host checklist, "Time").
sudo install -d -m 700 -o root -g root /var/backups/yourexperimenthub
sudo cp /opt/yourexperimenthub/infra/backup/yeh-*.service \
        /opt/yourexperimenthub/infra/backup/yeh-*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now yeh-backup.timer yeh-backup-verify.timer yeh-deletion-journal.timer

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
   any argument, environment or log. Right after the dump, the
   [deletion journal](#the-deletion-journal) is copied into
   `deletion-journal.tsv` too.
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
   than the configured one, and runs the off-site hook. The retention trusts
   the clock, so it deletes nothing — and the run fails, which alerts — when
   the clock looks wrong: the newest backup dated more than an hour in the
   future (the clock went back), or a date before 2026. Fix the time
   (`timedatectl`), then `bash scripts/backup.sh --prune-only`.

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
`postgres_image` and `postgres_version`, `db_bytes` (the database's size on
disk), `migration_latest` (the last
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
bash scripts/backup-verify.sh                 # verify the latest untagged backup (or: … <name>)
bash scripts/backup.sh --prune-only           # apply the retention now (after lowering it)
journalctl -u yeh-backup -n 50                # the last runs
```

Take a tagged backup before every upgrade of the stack
([Updating a deployment](#updating-a-deployment)): the migration is applied
at start and is not reversible otherwise.

### Exit codes

| Code | `backup.sh` | `restore.sh` | `backup-verify.sh` |
|---|---|---|---|
| 0 | backup stored (and copied off-site) | restored, stack healthy | verified |
| 1 | failed, nothing kept — or stored, but the retention refused to run (clock) | failed (a failure after the services stopped leaves the stack stopped, and the log ends with the command that finishes the job) | a check failed: damage, mismatch, the latest backup is too old, or not enough disk space for the restore test |
| 2 | usage / configuration | usage / configuration, or not confirmed | usage / configuration |
| 3 | Docker, the running stack or `age` missing | Docker, the backup, `age`, the identity or the stack's images missing | Docker, a backup, `age` or the identity (full mode, encrypted backup) missing |
| 4 | stored locally, **off-site copy failed** | refused: the target holds data (or cannot be read) and `--force` was not given, or the backup is older than the deletion journal's coverage and `--allow-journal-gap` was not given | — |
| 75 | another backup / restore / verification holds the lock | same | same |

### Alerts

A backup that silently stops is the usual way to lose data. The services
run [`infra/backup/alert.sh`](infra/backup/alert.sh) on failure
(`OnFailure=yeh-backup-alert@%n.service`; the cron file calls it too). The
deletion journal copy runs every 15 minutes, so it alerts only when it failed
4 times in a row (an hour; e.g. Docker down, or a long restore with the
database dropped), then once a day while it keeps failing — the runs in
between log the error. Set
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

**Checksums detect damage, not tampering.** `SHA256SUMS` and the manifest
are not signed, and age encrypts to public keys: whoever can write the
off-site location could replace a backup with one of their own making that
verifies, decrypts and restores. The protection is the same as above:
credentials that cannot overwrite or delete (object lock / append-only), so
a stored copy stays what the server wrote. After a compromise of the server
(whose credentials could still add new copies), restore from a copy taken
before it. (Signing would need a key on the server — exactly what a
compromised server would give away.)

If the media store grows large (tens of GB), daily full archives become
expensive to keep off-site; a deduplicating tool (restic, borg, kopia) for
the media volume, with the same retention, is then the better off-site
path. Provider snapshots of the whole VPS are a useful complement, never a
replacement: they are not application-consistent across the two volumes,
live with the same provider and account, and their retention must be
counted in the privacy notice too.

## Verifying backups

`yeh-backup-verify.timer` runs [`scripts/backup-verify.sh`](scripts/backup-verify.sh)
every Sunday. In `full` mode (default) it restores the latest backup (the
newest untagged one: a nightly, never a `pre-restore` copy) into a
PostgreSQL container of the backup's own image, with its own volumes (label
`yeh.backup-verify`, no network, memory capped at `BACKUP_VERIFY_MEMORY`,
512 MB, removed afterwards, never the stack's), and checks:

- the latest backup is younger than `BACKUP_VERIFY_MAX_AGE_HOURS`;
- `SHA256SUMS` and the manifest (format, the manifest's own checksums);
- the dump restores in one transaction; the migration history ends with the
  manifest's `migration_latest` and has no failed migration; **every
  table's row count equals the manifest's**;
- every media file of the archive is extracted with the size of the index,
  and every video file and thumbnail the database references exists — video
  files with the size the database recorded.

Before creating anything it checks that Docker's disk (`docker info`'s
`DockerRootDir`, usually the disk of the live database) can take the
restored database and every media file and still keep `BACKUP_MIN_FREE_GB`
free — otherwise it fails (exit 1, alert) rather than fill the disk under
PostgreSQL ([Sizing](#sizing)). With a remote or virtualized Docker daemon
whose directory is not on this machine it can only warn.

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

## The deletion journal

A backup taken before an account was deleted still holds the account: on
its own, a restore would bring it back — its sign-in, and the study data
its owner withdrew. So every account deletion is recorded in a journal, and
a restore applies it again.

- **What it records:** one entry per deletion — when it was requested, the
  account's random id, the account type, and the participant's choice
  (withdraw or anonymize). No email, name or content. It is written in the
  transaction that locks the account out (table `AccountDeletionJournal`).
- **Where it lives:** the table is in the database, which a restore
  replaces, so [`scripts/deletion-journal.sh`](scripts/deletion-journal.sh)
  copies it into `$BACKUP_DIR/deletion-journal.tsv` (0600, next to the
  backups, outside Docker's volumes: it survives `docker compose down -v`)
  every 15 minutes (`yeh-deletion-journal.timer`); every backup refreshes
  it too, and `restore.sh` saves the live journal before it replaces the
  database. With `DELETION_JOURNAL_OFFSITE_CMD` each changed copy goes
  off-site (the rclone hook writes `<remote>/deletion-journal.tsv`).
- **Replay:** `restore.sh`, once the database is restored and migrated and
  before the stack starts, runs the API image's
  `node dist/cli/deletion-journal.js replay` on the file (plus
  `--journal FILE`, e.g. the off-site copy on a new server): every account
  of the journal that the restored database holds is locked out and deleted
  again — the participant's choice applied, uploads removed — and the
  restore log lists them (`deleted again: account … (participant, withdraw,
  deletion requested …)`). Accounts already gone are skipped; running it
  twice changes nothing. By hand:
  `docker compose run --rm --no-deps -T api node dist/cli/deletion-journal.js replay < "$BACKUP_DIR/deletion-journal.tsv"`.
- **Retention:** an entry is kept `PRIVACY_BACKUP_RETENTION_DAYS` + 1 days —
  by then no backup that could hold the account is left — in the database
  (the API's daily retention job) and in the file (`DELETION_JOURNAL_KEEP_DAYS`).
  A backup older than that (a copy kept longer than the notice says, a
  provider snapshot) holds accounts whose deletion the journal no longer
  records: `restore.sh` refuses it (exit 4) unless `--allow-journal-gap` —
  then [After a restore](#after-a-restore) says what to do.
- **The remaining window:** deletions not yet copied when the database is
  lost at once (a failed disk, a mistaken `docker compose down -v`): at most
  the last 15 minutes; for a lost server, those not yet copied off-site
  (also 15 minutes when the off-site hook is set). A restore over a database
  that can still be read loses none. Other changes made after the backup
  are not journaled — withdrawn contact consents, studies researchers
  deleted, deleted videos: [After a restore](#after-a-restore).

## Restore

A restore replaces **all** the data of the stack by the backup: everything
since the backup is lost, for everybody. To recover one study or one account
after a mistake, restore into a separate project on another machine (as in
the drill above), export what is needed there, and leave production alone.

```bash
sudo -i
set -a; . /etc/yeh-backup.env; set +a
cd /opt/yourexperimenthub
bash scripts/restore.sh yeh-20261001T021503Z   # or `latest` (the newest untagged backup), or a directory path
```

For an encrypted backup, bring the private key for the duration of the
restore and remove it afterwards:
`BACKUP_AGE_IDENTITY=/root/restore.key bash scripts/restore.sh …; shred -u /root/restore.key`.

What it does (no data changes before step 4):

1. checks `SHA256SUMS`, the format and, for an encrypted backup, that the
   identity opens it;
2. refuses a backup older than the [deletion journal](#the-deletion-journal)
   keeps entries (exit 4, `--allow-journal-gap` to accept); starts the
   `postgres` service alone (creating the volumes on a new host); refuses a
   backup whose migration the stack's image does not know — taken by newer
   code: check out its `git_commit` or later, `docker compose build`, and
   run it again (exit 1; the image missing altogether: exit 3); and looks
   at the target: if it holds any data — a row in any table, a media file —
   or its rows cannot even be counted, it stops with exit 4 unless you pass
   `--force` (add `--no-safety-backup` if the current database cannot be
   backed up);
3. asks you to type the project name (`--yes` skips it; without a terminal
   `--yes` is required), then copies the target database's deletion journal
   into the journal file (if the database can still be read);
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
   migrations (the code is newer than the backup) are applied now;
   then replays the [deletion journal](#the-deletion-journal) (the local
   copy, plus `--journal FILE`): accounts deleted after the backup was taken
   are deleted again, before the stack starts;
9. with the executor overlay, marks environments whose image is missing on
   this host as failed ([below](#executor-images));
10. starts the stack and waits until every service is healthy (`--no-start`
    leaves it stopped).

A failure from step 5 on leaves the stack stopped; the log ends with the
backup being restored, the safety backup (if one was taken), and the exact
command that finishes the job — the same backup by its path (never
`latest`), `--force --yes --no-safety-backup` (a safety backup of the
half-restored state would be useless). Fix the cause and run it, or restore
the safety backup instead.

### After a restore

The platform is now as it was at the backup's `created_at`. For personal
data this matters as much as for research data:

- **Account deletions made after the backup are applied again** from the
  [deletion journal](#the-deletion-journal): the restore log lists them
  (`deletion journal: N entries (M after <backup time>): X account(s)
  deleted again`). If it warned that no journal was found (a new server
  where the off-site copy was not fetched), fetch `deletion-journal.tsv`
  and replay it before anyone uses the site. Deletions in the journal's
  window (the last ≤ 15 minutes before the database was lost) are not in
  it.
- **With `--allow-journal-gap`** (a backup older than the journal's
  coverage), accounts deleted between the backup and the start of that
  coverage — the restore log gives both times — are back and nothing
  deletes them again: find them in your records (privacy requests, the
  API's `account deleted` log lines if still kept), delete them again — a
  journal line per account (`<time>\t<account id>\t<researcher|participant>\t<withdraw|anonymize|->`)
  replayed with the command of [The deletion journal](#the-deletion-journal)
  — and record it.
- **Other changes made after the backup are undone** — consent
  withdrawals, studies or videos deleted, everything participants and
  researchers did. Note the backup time and the incident in your records;
  tell researchers which period of their studies is lost; publish a notice
  (e.g. on the sign-in page or by mail to your researchers) asking anyone
  who withdrew a consent or deleted data after that time — or deleted their
  account in the journal's window — to do it again; and handle again the
  privacy requests you received by email since then.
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
   VM for gVisor), set up with the [host checklist](#host-checklist-fresh-ubuntu-2404--debian-12-vps).
   Lower your DNS record's TTL now if the old server is still reachable.
2. **Docker.** Install Docker Engine with the Compose plugin (docs.docker.com,
   "Install Docker Engine on Ubuntu"); with the executor overlay also
   `sudo scripts/install-gvisor.sh` (after step 3).
3. **Code.** `sudo git clone <repository> /opt/yourexperimenthub`, then
   `git -C /opt/yourexperimenthub checkout <git_commit>` — the commit in the
   backup's `manifest.txt` (or a later release: its migrations are applied
   forward).
4. **Secrets.** Restore the stack's `.env` from your password manager (the
   same `DATA_KEY_SECRET` above all; `JWT_SECRET` may be new — [Secrets](#secrets)).
   Adapt what belongs to the host: `DOCKER_GID` (executor overlay:
   `stat -c %g /var/run/docker.sock`), `PUBLIC_APP_URL` / `CORS_ORIGIN` if
   the address changes.
5. **Images.** `cd /opt/yourexperimenthub && docker compose build` (with the
   executor overlay, optionally prebuild the sandbox base:
   `docker build -t yeh-sandbox-base:scientific-cpu-1 sandbox/`).
6. **Backup and journal.** Fetch the newest off-site copy and the deletion
   journal, e.g. `sudo rclone config` (credentials from your password
   manager), then
   `sudo rclone copy offsite:yourexperimenthub-backups/yeh-<time> /var/backups/yourexperimenthub/yeh-<time>`
   and `sudo rclone copyto offsite:yourexperimenthub-backups/deletion-journal.tsv /var/backups/yourexperimenthub/deletion-journal.tsv`.
7. **Restore.** Copy the age private key to `/root/restore.key` (`0600`),
   then `sudo BACKUP_AGE_IDENTITY=/root/restore.key bash scripts/restore.sh
   /var/backups/yourexperimenthub/yeh-<time>` — on the empty host no
   `--force` is needed; the journal in `/var/backups/yourexperimenthub` is
   replayed — and `sudo shred -u /root/restore.key`.
8. **Traffic.** Point the DNS record to the new address and wait for the
   TTL; with the TLS overlay (`COMPOSE_FILE` in the restored `.env`) Caddy
   obtains a certificate as soon as the name resolves to the new server
   ([HTTPS](#https-with-lets-encrypt-the-tls-overlay)); a host nginx needs
   certbot again ([Alternative](#alternative-host-nginx--certbot)).
9. **Check** as a user: open the site, `/privacy` names the operator, sign in
   with an account you know, play an uploaded video, open a study dashboard.
   (The e2e scripts create accounts: do not run them against production.)
10. **Backups again.** Install `/etc/yeh-backup.env` and the units
    ([Install](#install-once)), run a backup and a verification, and check
    that `yeh-deletion-journal.timer` runs.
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
- **A restore does not undo account deletions**: the
  [deletion journal](#the-deletion-journal) applies them again (other
  changes made after the backup are undone: [After a restore](#after-a-restore)).
  The journal holds random account ids, account types, choices and times,
  and expires with the backups.
- **Records of processing:** list backups as an operation of their own —
  purpose (availability and recovery), what they contain (all data of the
  platform), where (the server, the off-site location and its provider),
  how long (the retention above), and how they are protected (encryption,
  access, verification).
- If backups stop, pruning stops too (it runs after a successful backup, so
  that a broken backup job never deletes the last good copies): the alert
  and the verification's age check are what keep the retention promise.

Logs are separate: the nginx access log contains IP addresses and follows
the log retention you configure ([Logs](#logs)); the notice states it
(`PRIVACY_LOG_RETENTION_DAYS`, or "according to the operator's rules").

## Testing the tools

[`scripts/test-backup-restore.sh`](scripts/test-backup-restore.sh) runs the
whole cycle on a throwaway stack: an isolated Compose project (unique name,
frontend on `127.0.0.1:18081`, its own subnet, fresh secrets, uploads on);
data created through the API (accounts, an uploaded video, comments, a study
with two participants, interactions and questionnaire answers); an
unencrypted backup and its verification; changes after it — one
participant deletes their account, and `deletion-journal.sh` copies the
journal (and runs an off-site hook); a refused restore without `--force`;
`docker compose down -v` and a restore onto the empty host, which must
delete that account again from the journal; with
`age` installed an encrypted backup, verifications with and without the key,
and a `--force` restore over the running stack with its safety backup; after
each restore the API must show the backed-up state — accounts sign in, the
video and its thumbnail byte for byte, comments, the study's result tables,
progress — and none of the later changes; `latest` still naming the
restored backup, not the newer safety backup; damaged and tampered backups
refused, and — before anything changes — a backup taken by newer code and
one older than the deletion journal's coverage; the off-site hook, the
lock, and the retention on synthetic backups. Everything it created in Docker is removed at the end, and it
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
| `BACKUP_MIN_FREE_GB` | 2 | disk to keep free after a backup, and on Docker's disk during a full verification |
| `BACKUP_LOCK_WAIT_SECONDS` | 3600 (restore: 600) | wait for another run |
| `BACKUP_VERIFY_MODE` | `full` | `full` (restore test) or `integrity` (checksums) |
| `BACKUP_VERIFY_MAX_AGE_HOURS` | 36 | the latest backup must be younger |
| `BACKUP_VERIFY_MEMORY` | `512m` | memory limit of the verification's throwaway PostgreSQL |
| `BACKUP_ALERT_CMD` | — | failure notification (`$1` = job, log on stdin) |
| `RESTORE_WAIT_TIMEOUT_SECONDS` | 900 | how long `restore.sh` waits for the stack to become healthy |
| `DELETION_JOURNAL_FILE` | `$BACKUP_DIR/deletion-journal.tsv` | the copy of the deletion journal |
| `DELETION_JOURNAL_KEEP_DAYS` | the stack's `PRIVACY_BACKUP_RETENTION_DAYS` + 1 | days an entry is kept (0 = all) |
| `DELETION_JOURNAL_OFFSITE_CMD` | — | off-site hook for the journal (`sh -c`, the file as `$1`; the rclone hook accepts it) |

The stack's `.env` ([.env.example](.env.example)): `JWT_SECRET` and
`DATA_KEY_SECRET` ([Secrets](#secrets): the data key must be restored
unchanged); `PRIVACY_BACKUP_RETENTION_DAYS`
(default 30) — the backup retention the privacy notice states (and the
deletion journal's); `PRIVACY_LOG_RETENTION_DAYS` — the log retention it
states ([Logs](#logs)); `LOG_DRIVER`; `RESEND_API_KEY`, `EMAIL_FROM`,
`EMAIL_VERIFICATION_REQUIRED` ([Email](#email)); `TERMS_GOVERNING_LAW`,
`TERMS_JURISDICTION` ([Terms of Use](#terms-of-use)); `RECAPTCHA_SITE_KEY`,
`RECAPTCHA_SECRET_KEY`, `RECAPTCHA_MIN_SCORE` (default 0.5) and
`GA_MEASUREMENT_ID` ([Optional Google services](#optional-google-services);
off when empty); `APP_COMMIT` (a build
argument: the commit study exports name); the TLS overlay's variables
([HTTPS](#https-with-lets-encrypt-the-tls-overlay)); the memory limits
([Sizing](#sizing)).
