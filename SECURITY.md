# Security policy

YourExperimenThub stores research data about people and runs code written by
researchers. This page says how to report a vulnerability, what is
supported, and what the project does to keep its supply chain and runtime
safe. For a deployment's own security (host, TLS, logs, backups) see
[OPERATIONS.md](OPERATIONS.md); for the design, the "Security model" of
[ARCHITECTURE.md](ARCHITECTURE.md#security-model).

## Reporting a vulnerability

Please report privately — **never in a public issue, pull request or
discussion**:

- on GitHub: the repository's **Security** tab → **Report a vulnerability**
  (private vulnerability reporting), or, for collaborators, **Advisories →
  New draft security advisory**;
- otherwise, contact the maintainers directly (the repository owner's GitHub
  profile) and ask for a private channel before sending details.

Include what is affected (component, commit or version), how to reproduce
it, and the impact you see. Do not access, modify or delete data that is
not yours, and do not run the end-to-end scripts or load tests against
someone else's deployment. We aim to acknowledge a report within 5 working
days and to agree on a fix and disclosure timeline with you; credit is given
unless you prefer otherwise.

A vulnerability in a deployment run by someone else (a university, a lab)
goes to its operator: the contact on that site's `/privacy` page.

## Supported versions

The project has no releases yet. Security fixes land on `main`; run a
recent commit of `main` and update as described in
[OPERATIONS.md](OPERATIONS.md#updating-a-deployment). Once releases exist,
the latest release will be supported.

## What the project does

**Supply chain** ([CONTRIBUTING.md](CONTRIBUTING.md#dependencies-and-pins))

- Every GitHub Action is pinned to a commit SHA and every container image
  (Dockerfile bases and `COPY --from` images, Compose services, workflow
  containers) to a digest; `scripts/check-pins.py` fails CI otherwise, and
  also on a Dockerfile `ADD` of a URL without a checksum and on an install
  that bypasses a lockfile (exactly what it checks:
  [CONTRIBUTING.md](CONTRIBUTING.md#dependencies-and-pins)). The linters and
  scanners CI downloads are pinned by SHA-256 in `scripts/ci-tools.sh`,
  which refuses a mismatch.
- Dependencies install only from lockfiles: `npm ci`, and
  `pip install --require-hashes` from files that list the hash of every file
  of each pinned release. The executor and the egress proxy use the Python
  standard library only; the API image keeps no package manager at run time.
- Not pinned to exact content: the Alpine packages the API image installs
  when it is built (ffmpeg, openssl), the Debian `libgomp1` of the sandbox
  base image, the engine binaries the locked Prisma
  packages download, the runner's Node and Python (exact versions, not
  hashes), its apt packages (age, gVisor) and Trivy's vulnerability database
  (always the latest, on purpose).
- Dependabot proposes updates weekly, grouped, after a few days' cooldown
  (a compromised release is usually withdrawn within days); Dependabot
  security updates, once enabled in the repository settings (below), are
  not delayed.

**Continuous scanning** ([CONTRIBUTING.md](CONTRIBUTING.md#scanner-findings))

- `npm audit` (HIGH/CRITICAL advisories of production dependencies fail CI)
  and `pip-audit` (any known vulnerability in the hash-locked Python files
  fails CI);
- Trivy on every image the stack runs (a HIGH/CRITICAL vulnerability that
  has a fix fails CI), with reviewed exceptions in `security/` — each one
  justified, scoped to the binary or package it concerns and expiring
  within 90 days (`scripts/check-exceptions.py` enforces it);
- gitleaks over the whole git history;
- CycloneDX SBOMs of every image and of the lockfiles, published with every
  CI run; the scans also run every Monday on `main`.

**Runtime**

- Researcher code never runs in the API: custom ranking code runs in the
  recommender's validated, resource-limited sandbox
  ([recommender/README.md](recommender/README.md)), and Python projects in
  gVisor sandboxes started by the executor with no network, builds reaching
  only PyPI through an allowlisting proxy ([executor/README.md](executor/README.md),
  [sandbox/README.md](sandbox/README.md)). Researcher environments install
  packages the researcher names — that is their purpose; they are built and
  run inside the same sandboxes.
- Every container runs as a non-root user with a read-only root filesystem,
  no capabilities, `no-new-privileges` and memory/process limits; only the
  TLS edge publishes ports ([OPERATIONS.md](OPERATIONS.md#container-hardening)).
- Secrets have no defaults (the stack refuses to start without them), refresh
  tokens are `HttpOnly`/`Secure`/`SameSite=Strict` cookies, logs are scrubbed
  of credentials and email addresses, and security headers (CSP, HSTS, …) are
  set in one place ([OPERATIONS.md](OPERATIONS.md#security-headers)).
- CI runs with a read-only token, keeps no credentials in its checkouts and
  needs no secret.

## Repository settings (for the owner)

These cannot be set from the repository's files; enable them in the GitHub
settings and re-check them when the plan or visibility changes:

- [ ] **Branch protection or a ruleset on `main`**: require a pull request;
      require the status checks `lint`, `backend`, `frontend`,
      `recommender`, `executor-unit`, `executor-integration`, `audit`,
      `images`, `backup-restore` and `e2e`, and branches to be up to date
      before merging; block force pushes and deletion; include
      administrators.
- [ ] **Dependency graph**, **Dependabot alerts** and **Dependabot security
      updates** (Settings → Security / Code security). Version updates run
      from `.github/dependabot.yml` once it is on the default branch.
- [ ] **Actions → General**: allow only actions created by GitHub (all this
      workflow uses) or an explicit allowlist; **require actions to be
      pinned to a full-length commit SHA** where the policy is available;
      workflow permissions **read repository contents** (the default token
      stays read-only); require approval for workflows from outside
      collaborators.
- [ ] **Secret scanning with push protection**: free for public
      repositories; a private repository needs GitHub Secret Protection
      (paid). CI's gitleaks job covers the history either way, but only push
      protection stops a secret *before* it lands.
- [ ] **Private vulnerability reporting** (Security → Advisories) when the
      repository is public.
- [ ] Two-factor authentication required for every collaborator; the
      fewest people with admin rights.
