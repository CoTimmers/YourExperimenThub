# Executor

Runs researcher **Python projects** in isolated Docker sandboxes (gVisor
`runsc` by default) and builds their **environments** (pinned extra packages)
as small image layers on a shared base. It is a small, standard-library
Python 3.12 HTTP service that drives Docker through the `docker` CLI over the
host socket. The Node API is its only client (contract P4); researchers never
talk to it directly.

```
API ──bearer token──▶ executor ──docker CLI──▶ Docker daemon
                                                 ├── yeh-sandbox-<id>  (runsc, --network none, read-only, 1 GB, 1 CPU)
                                                 ├── yeh-validate-<id> (same, ephemeral)
                                                 └── yeh-build-<id>    (runsc, network yeh_build → egress-proxy → PyPI only)
```

- `main.py` — entrypoint; `yeh_executor/` — `config`, `validation`,
  `dockercli`, `protocol`, `sandbox`, `tarclean`, `builds`, `service`,
  `httpserver` (see each module's docstring).
- `../sandbox/` — the base image, the in-sandbox agent and the `yeh` SDK
  (bundled into the executor image so it can build the base image itself).
- `../infra/egress-proxy/` — the CONNECT proxy that is the only network path
  out of a build sandbox.
- `../docker-compose.executor.yml` — the opt-in Compose overlay;
  `../scripts/install-gvisor.sh` — gVisor on the VPS.

## Running

Production: enable the overlay (see `.env.example`, section "Python projects"):

```bash
sudo scripts/install-gvisor.sh                                  # once, on the VPS
echo "COMPOSE_FILE=docker-compose.yml:docker-compose.executor.yml" >> .env
echo "EXECUTOR_TOKEN=$(openssl rand -hex 32)" >> .env
echo "DOCKER_GID=$(stat -c %g /var/run/docker.sock)" >> .env
docker compose up -d --build
```

The first start builds `yeh-sandbox-base:scientific-cpu-1` (a few minutes;
`/readyz` is 503 with `bases[0].ready=false` meanwhile, and the API reports
`pythonProjects: false` until it is ready). Prebuilding
`docker build -t yeh-sandbox-base:scientific-cpu-1 sandbox/` skips that wait.

Development (Docker Desktop, no gVisor): `DEV_EXECUTOR=1 ./scripts/dev.sh`
starts the executor on `127.0.0.1:7020` with `SANDBOX_RUNTIME=runc` and
`EXECUTOR_ALLOW_INSECURE_RUNTIME=true`; the backend reaches it through
`EXECUTOR_URL`/`EXECUTOR_TOKEN` in `backend/.env`. Environment builds
additionally need the egress proxy (commands in `scripts/dev.sh`).

Tests:

```bash
python3 -m unittest discover -s executor -p 'test_*.py' -v      # no Docker: fake docker CLI + real agent locally
                                                               # (test_hardening.py: output discipline, nonces,
                                                               #  tenant caps, build queue, runtime canary;
                                                               #  test_memory_budget.py: the shared sandbox memory
                                                               #  budget and the documented small-host profiles)
EXECUTOR_INTEGRATION=1 SANDBOX_RUNTIME=runc EXECUTOR_ALLOW_INSECURE_RUNTIME=true \
  python3 -m unittest executor.test_integration -v              # real daemon (drop the two runc vars where gVisor is installed)
```

## API (P4)

Base URL `EXECUTOR_URL` (compose: `http://executor:7020`). Every route except
`GET /healthz` requires `Authorization: Bearer <EXECUTOR_TOKEN>` (≥ 32 chars,
constant-time compare). JSON bodies ≤ 32 MiB; errors are
`{"error": {"code", "message", …}}`. Two capacity answers can come before a
route runs: `503 EXECUTOR_BUSY` + `Retry-After: 1` when the request bodies in
flight have reached `EXECUTOR_BODY_BUDGET_MB` (the body is then drained
unparsed and the keep-alive connection stays usable; see "Process and memory
budget"), and the same code from the accept loop, with `Connection: close`,
when `MAX_CONNECTION_THREADS` connections are already being served. A request
refused before its body was read (`401`, `404`, `405`, `413`, …) closes the
connection, so its body can never be parsed as a next request; the body is
drained briefly first (≤ 0.5 s; 0.1 s for an accept-loop refusal) so the
client reads the answer instead of a reset. A kept-alive connection may idle
at most 2 s between requests (advertised `Keep-Alive: timeout=2`; the body
read keeps its own, longer deadline), and when fewer than 4 connection
threads are free an answer closes its connection instead of keeping it
alive, so idle sockets never hold the threads (REVIEW-2A P-A3). Request
bodies are admitted first come, first served against the body budget.

| Method | Path | Body → Response |
|---|---|---|
| GET | `/healthz` | `{ok: true}` (no auth; liveness) |
| GET | `/readyz` | `200`/`503` `{ready, runtime, insecureRuntime, runtimeVerified, runtimeIsolation, runtimeDetail, bases: [{id, ready}], envBytes, envLimitBytes, warmSandboxes, maxWarmSandboxes, activeExecutions, maxConcurrentExecutions, maxExecutionsPerTenant, maxWarmSandboxesPerTenant, pendingBuilds, maxPendingBuilds, bodyBytesInFlight, bodyBudgetBytes, sandboxMemoryInUseMb, sandboxMemoryBudgetMb, dockerVersion, baseBuilding, baseError?}` — `insecureRuntime` is `true` unless the runtime canary proved kernel isolation (see Security model); `ready` requires the base image and a verified (or explicitly accepted insecure) runtime. It never waits on Docker: `envBytes` is the value the executor keeps up to date itself (at startup and after every build or deletion), so the API's 2 s readiness timeout holds even when `docker images` is slow |
| GET | `/bases` | `{items: [{id: "scientific-cpu-1", python, packages: [{name, version}]}]}` (from the bundled lock file) |
| POST | `/environments` | `{tenantId, baseId, requirements}` → `202 {buildId, imageTag, status: "building"}` (started or already running), `200 {buildId, imageTag, status: "ready", sizeBytes, packages}` when the content-addressed image exists; `400 VALIDATION` (message names the line), `507 ENV_STORAGE_FULL`, `503 EXECUTOR_BUSY` + `Retry-After: 30` when `MAX_PENDING_BUILDS` builds are queued or running, or `MAX_BUILDS_PER_TENANT` for this tenant (joining a build of the same requirements that is already running is never refused) |
| GET | `/environments/builds/:buildId` | `{buildId, imageTag, status: building\|ready\|failed, log (≤ 64 KB, tail), sizeBytes?, packages?, error?, durationMs?, cpuMs?}`; `404 BUILD_NOT_FOUND` after a restart |
| GET | `/environments/images/:imageTag` | `{imageTag, sizeBytes, packages}` or `404 IMAGE_NOT_FOUND` |
| DELETE | `/environments/images/:imageTag` | `204` (stops warm sandboxes using it and cancels a running build of it first; idempotent) |
| POST | `/projects/validate` | `{tenantId, imageTag\|null, baseId, files, dataset, request}` → `{valid, output, durationMs, cpuMs, ranking?}` or `{valid: false, stage: load\|init\|fit\|rank\|output, error, traceback, location, …}` |
| POST | `/rank` | `{tenantId, experimentId, projectHash, imageTag\|null, baseId, datasetVersion, request, files?, dataset?}` → `{ranking: [{videoId, score}], warm, durationMs, cpuMs, fitMs?}`; `409 SANDBOX_COLD` when no warm sandbox matches and `files`/`dataset` are absent; `422 PROJECT_ERROR {stage, message, traceback, output, location}`; `503 EXECUTOR_BUSY` + `Retry-After`; `504 TIMEOUT {stage}`; `404 IMAGE_NOT_FOUND`; `503 BASE_NOT_READY`; `503 RUNTIME_UNVERIFIED` |
| DELETE | `/sandboxes/:experimentId` | `204` — stops that experiment's warm sandbox |

Notes for the API client:

- `tenantId` (required on `/rank`, `/projects/validate` and `/environments`) is the researcher the work runs for — the experiment owner for `/rank`; same format as the other opaque ids. It is used for fairness only (never as a Docker option or label): at most `MAX_EXECUTIONS_PER_TENANT` rank/validate calls in flight per tenant (a tenant over it waits `EXECUTION_QUEUE_TIMEOUT_SECONDS` without holding a global slot, then `503 EXECUTOR_BUSY`), `MAX_WARM_SANDBOXES_PER_TENANT` warm sandboxes (a tenant at its cap replaces its own least recently used idle sandbox; only a tenant below its cap may evict another tenant's — the global LRU idle one — when the pool is full), and `MAX_BUILDS_PER_TENANT` pending builds. The sandbox memory budget (below) evicts the tenant's own idle sandboxes before other tenants' ones.
- **Sandbox memory budget** (`SANDBOX_MEMORY_BUDGET_MB`): every sandbox container — a warm sandbox being created, a validation run, a build — reserves its `--memory` (`SANDBOX_MEMORY_MB`, or `BUILD_MEMORY_MB` for a build) from one shared budget before `docker run`, and gives it back once the container is gone, on every path (success, project error, timeout, crash, start failure, revocation, cancellation). When a new one does not fit, idle warm sandboxes are evicted to make room — dead ones first, then the requesting researcher's own, then everyone's, least recently used first; never a checked-out one, and none at all when the idle ones together would not free enough. Still not enough: the request waits up to `EXECUTION_QUEUE_TIMEOUT_SECONDS` (FIFO: an earlier waiter, e.g. a build, is served first) and then gets `503 EXECUTOR_BUSY` + `Retry-After: 2` (the API falls back for that impression, or asks the researcher to retry a validation). A build waits in its background thread instead (the `POST /environments` already answered `202`), at most `BUILD_TIMEOUT_SECONDS`, and fails then with "No sandbox memory became free…"; the wait is not part of its `durationMs`/`cpuMs`, and deleting the environment meanwhile cancels it. A warm sandbox reuse (`warm: true`) reserves nothing more. The default (unset) is the sum of the per-kind caps, `(MAX_WARM_SANDBOXES + MAX_CONCURRENT_VALIDATIONS) × SANDBOX_MEMORY_MB + MAX_CONCURRENT_BUILDS × BUILD_MEMORY_MB` (10 240 MB with the defaults), which never binds — so a large host behaves as before; a small host sets it lower and lets the kinds share it (OPERATIONS.md "Sizing": 1 536 MB = one build and one warm sandbox, or two warm sandboxes, on a 4 GB VPS). The runtime canary (one fixed script, a second at most, every 30 min) is not counted.
- The warm-sandbox key is `(tenantId, experimentId, projectHash, imageTag or "base", datasetVersion)`; `projectHash` and `datasetVersion` are opaque strings (`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$`). A new key for the same experiment replaces its sandbox.
- A `422` at stage `rank`/`output` leaves the sandbox warm (the next request is served by it); errors at `load`/`init`/`fit`, timeouts, crashes and protocol violations discard it.
- A warm sandbox is **checked out** by the request that found it, atomically under the pool lock: another tenant's eviction, the idle reaper or a replacement never takes it before that request's call has ended (a replaced sandbox of the same experiment is closed by its last user). A warm sandbox found dead before its call started (the container died for an infrastructure reason: daemon restart, OOM kill from outside, …) is dropped and the request is retried once on a fresh sandbox — with the request's `files`/`dataset` when it carries them, otherwise `409 SANDBOX_COLD` asks the API to resend them — never reported as the researcher's `422 PROJECT_ERROR`.
- `datasetVersion` identifies the data a sandbox was fitted on; the API sends `<dataEpoch>:<syncVersion>` (a server-generated incarnation token of the experiment row plus its save counter), so a recreated experiment id never matches a sandbox fitted on the previous incarnation's data.
- A cold `/rank` keeps loading + fitting **even if the API aborts the HTTP request** (the API's cold-rank timeout is shorter than `SANDBOX_LOAD_TIMEOUT_SECONDS + SANDBOX_FIT_TIMEOUT_SECONDS`); the sandbox becomes warm when the work finishes. While that creation is in progress, other requests for the same key wait `EXECUTION_QUEUE_TIMEOUT_SECONDS` and then get `503 EXECUTOR_BUSY` with `Retry-After: 5` instead of starting a second creation (the API falls back for that impression and the next request finds the warm sandbox).
- `DELETE /environments/images/:imageTag` while that image's build is still running **cancels the build**: the build sandbox is killed, the build record ends as `failed` ("The build was cancelled (environment deleted)."), no image is kept, and a later `POST /environments` with the same requirements starts a fresh build.
- `GET /environments/builds/:buildId` carries `cpuMs` (and `durationMs`) once the build is `ready` or `failed`; a request that reused an existing image reports `cpuMs: 0`.
- `cpuMs` is **wall-clock time the sandbox was busy on the researcher's behalf × `SANDBOX_CPUS`** (for `/rank`: load + fit + rank on a cold start, rank only when warm; for validation: from agent boot to completion; for builds: build duration × `BUILD_CPUS`). The sandbox is pinned to `SANDBOX_CPUS` CPUs, so this is an upper bound of CPU time. The docker CLI exposes no per-call cumulative CPU counter and anything the sandbox reports about itself is attacker-controlled, so this conservative measure is used deliberately.
- Every extra field beyond contract P4 (`traceback`, `location`, `output` in errors; `durationMs`/`cpuMs` on builds; readiness details) is additive.

## Security model

**The executor is the most privileged component of the stack.** It mounts
`/var/run/docker.sock`; whoever controls that socket is root on the host.
Consequences and mitigations:

- It is reachable only from the API over the internal `executor_internal`
  network (no gateway), authenticates every call with a ≥ 32-char bearer token
  compared in constant time, runs as a non-root user (docker group via
  `DOCKER_GID`) in a read-only container with all capabilities dropped,
  `no-new-privileges`, a 640 MB memory cap and a pids limit. It is on no other
  network: it does not need one (Docker is a socket, builds run in the daemon).
- **Researcher code never runs in the executor.** It runs in sandboxes the
  executor starts with a *fixed, code-defined* option list
  (`dockercli.sandbox_run_args` / `build_run_args`): runtime `SANDBOX_RUNTIME`,
  `--network none`, `--read-only`, tmpfs `/tmp` (64 MB, `mode=1777`) and
  `/work` (256 MB, owned by the sandbox uid, `mode=0700` — explicit because
  Docker otherwise copies the image mountpoint's root-owned mode),
  `--memory 1024m --memory-swap 1024m` (no swap; `SANDBOX_MEMORY_MB`), `--cpus 1`, `--pids-limit 64`,
  `--cap-drop ALL`, `--security-opt no-new-privileges`, `--user 10001:10001`,
  `--init`, `--ulimit core=0`, `--log-driver none`, no mounts, no Docker socket,
  minimal environment (thread caps = 1). Docker is always invoked with
  **argument lists, never a shell**. Request input only ever travels inside the
  JSON stream written to the container's stdin, or as values validated against
  strict regexes before they become a label value (`experimentId`) or an image
  tag (`yeh-env:<32 hex>`). Nothing from a request can become a docker option.
- **Everything a sandbox sends back is treated as hostile.** Researcher code
  shares the agent's process, so it can write to the protocol descriptor
  too. The executor therefore enforces an **output discipline** on the
  agent's stdout (`sandbox.SandboxProcess`): a window opens when a request is
  written (and at start, for the boot line) and closes when exactly one line
  has arrived. Any byte while no call is in flight (a background thread
  writing while the sandbox sits warm), a second line in a window, or a line
  over 4 MiB is a protocol violation: the sandbox is killed immediately (the
  kill runs on its own thread while the readers keep draining, so a flooding
  container cannot stall it) and the call — or the next request, which then
  goes cold — fails. The reader never buffers more than one line and the
  line queue is bounded, so no sandbox can grow the executor's memory
  (before this, a background writer grew it by ~500 MB/s until the 512 MB
  executor and every tenant's sandboxes died). More than
  `SANDBOX_IDLE_STDERR_BUDGET_BYTES` (1 MiB) on stderr between calls, or more
  than `SANDBOX_CALL_STDERR_BUDGET_BYTES` (8 MiB) during one call, is a
  violation as well (the executor drains every stderr byte and keeps a 4 KiB
  tail, so these bound the CPU a sandbox can make it burn: three sandboxes
  flooding stderr during an 8 s `fit()` used to cost 16 s of executor CPU; the
  call now fails at once with `422 PROJECT_ERROR` "more than … bytes on
  stderr during one call"). Every reply is then parsed with exact shapes, finite
  numbers and known candidate ids (`protocol.py`), and must echo the
  **per-call nonce** (128 random bits) the request carried: a well-formed
  reply prepared before the call — by a background thread, or left over from
  an earlier call — does not answer this request and kills the sandbox. The
  boot line must announce protocol 2. *Residual risk (accepted):* code that
  runs during the call itself (inside `rank()`, or a thread reading the
  request from the agent's input descriptor) can learn the nonce and forge
  the reply — but only to its own experiment's request, whose ranking it
  controls anyway, and the forged reply is still validated like any other.
  The environment overlay a build streams out is re-packed member by
  member (regular files and directories only, normalized paths under
  `site-packages/`, bounded size and count, fixed ownership/modes/mtimes) into
  a context the executor wrote itself before `docker build --network none`
  ever sees it (`tarclean.py`). Package names come from `*.dist-info/METADATA`
  in that stream, not from pip's output. A stream that ends without the tar
  end-of-archive marker (cut short) fails the build, and so does a layer
  with files but no METADATA (its packages could be neither listed nor
  checked against the base).
- **Kernel isolation is gVisor's job — and it is verified, not assumed.**
  `runc` gives researcher code a namespaced view of the *host kernel*;
  `runsc` interposes a user-space kernel (systrap platform, no `/dev/kvm`
  needed). A runtime *name* proves nothing (a daemon can register runc under
  any name), so before accepting work the executor starts a **canary
  sandbox** with the configured runtime and exactly the options of a
  researcher sandbox, running a fixed script that reports the kernel log
  (`syslog(2)` READ_ALL), `/proc/version` and the boot id. With
  `SANDBOX_ISOLATION=gvisor` (default) it requires gVisor's signature — the
  sentry answers `syslog(2)` without a capability check with its own fake
  boot log whose first line is always `Starting gVisor...` (fallback when a
  seccomp profile hides syslog: gVisor's fixed version string
  `#1 SMP Sun Jan 10 15:06:54 PST 2016` / a `-gvisor` release in
  `/proc/version`) — and a boot id different from the executor's own (runc
  shares the host kernel, hence its boot id). `SANDBOX_ISOLATION=vm`
  (Kata/Firecracker) requires only a kernel other than the host's. The canary
  runs at startup when the base image exists, otherwise right after the
  background base build, and again every `RUNTIME_RECHECK_SECONDS` (30 min;
  a canary that cannot run is retried after 60 s and keeps the last verdict;
  a canary that runs and shows no isolation stops all work: new requests are
  refused first, then every container the executor runs is killed — warm
  sandboxes in use or not, sandboxes being created, validation runs — and the
  pool's *generation* is bumped. A request admitted before the verdict flipped
  can neither keep nor create a sandbox: a sandbox created under an older
  generation is killed instead of entering the pool, and the verdict and
  generation are re-checked in the held slot right before every call of
  researcher code (`503 RUNTIME_UNVERIFIED`, never a `PROJECT_ERROR`)). Until
  the runtime is verified `/readyz` is `503` with
  `insecureRuntime: true` and work is refused (`503 RUNTIME_UNVERIFIED`); a
  failed verification **refuses to start** (exit 1 with a message naming
  what the canary saw). `runc`/`io.containerd.runc.v2` skip the canary and
  are refused unless `EXECUTOR_ALLOW_INSECURE_RUNTIME=true`; with that flag a
  runtime that fails the canary is accepted too — logged loudly and reported
  by `/readyz` as `insecureRuntime: true`, development only. The API, in
  production, disables Python projects while the executor reports
  `insecureRuntime: true` unless its own `ALLOW_INSECURE_EXECUTOR=true`.
  *Verification status:* the canary logic is unit-tested with fake reports
  and integration-tested with runc (refused: same boot id); the real `runsc`
  path must be verified on the gVisor host (run the integration suite there
  without the two runc variables — `test_08b` then requires the gVisor
  signature — or check `/readyz`: `runtimeVerified: true`,
  `runtimeDetail` naming the signature). At startup the executor also
  removes every leftover container labelled `yeh.sandbox=1`.
- **Builds** run in the same sandbox configuration with two differences: the
  network is the internal `yeh_build` network whose only other member is the
  egress proxy (CONNECT to `pypi.org:443` and `files.pythonhosted.org:443`,
  nothing else — TLS stays end-to-end so the proxy cannot alter packages;
  the executor finds the one running container labelled `yeh.role=egress-proxy`
  on that network and pins its address with `--add-host`, because gVisor
  sandboxes cannot use Docker's embedded DNS — a build fails with a clear
  error when no such proxy runs), and
  the tmpfs mounts are `ENV_MAX_MB` each with 2 GB of memory. pip runs with
  `--only-binary=:all:` (no sdist builds) and `--no-cache-dir`; requirements
  are re-validated (≤ 40 lines, `name[extras]==version`, PEP 503 names, no
  URLs/paths/options/markers/hashes, GPU packages refused, base packages only
  at their base version) both in the executor and in the sandbox.
- The executor scrubs its own environment after reading its configuration so
  the docker CLI children never inherit the token; `/tmp` (tmpfs) holds the
  CLI's state (`DOCKER_CONFIG`). The docker clients run with `GOMAXPROCS=2`
  (see "Process and memory budget").
- A build container is only started once everything the executor itself
  needs for the build exists (the scratch spool); from then on it is killed
  in a `finally` whatever fails, so a failed build never leaves its container
  running beyond `MAX_CONCURRENT_BUILDS`.
- Phase 3 (dedicated execution hosts, Kata/Firecracker) removes the socket
  from the application host altogether; see "Switching runtimes".

## Limits (all env-configurable, defaults)

| Variable | Default | Meaning |
|---|---|---|
| `EXECUTOR_TOKEN` | — (required, ≥ 32 chars) | Bearer token shared with the API |
| `HOST`, `PORT` | `0.0.0.0`, `7020` | Listen address |
| `LOG_REQUESTS` | `1` | One JSON access-log line per request |
| `REQUEST_SOCKET_TIMEOUT_SECONDS` | `30` | Socket timeout and deadline for reading one request body |
| `EXECUTOR_BODY_BUDGET_MB` | `48` (≥ 32, the body limit) | Request-body MiB admitted at once (reserved from `Content-Length` before the body is read; `503 EXECUTOR_BUSY`, `Retry-After: 1` beyond it after `EXECUTION_QUEUE_TIMEOUT_SECONDS`) |
| `MAX_CONNECTION_THREADS` | `32` (4–1024) | Connections served at once (one thread each); beyond it the accept loop answers `503 EXECUTOR_BUSY` (Compose: `EXECUTOR_MAX_CONNECTION_THREADS`) |
| `DOCKER_BINARY`, `DOCKER_COMMAND_TIMEOUT_SECONDS` | `docker`, `60` | CLI binary and timeout for short docker commands |
| `SANDBOX_RUNTIME` | `runsc` | OCI runtime for every sandbox; must be registered with the daemon |
| `EXECUTOR_ALLOW_INSECURE_RUNTIME` | `false` | Accept `runc`, or a runtime that fails the canary (development only) |
| `SANDBOX_ISOLATION` | `gvisor` | What the runtime canary must prove: `gvisor` (gVisor's kernel signature) or `vm` (a kernel other than the host's, e.g. Kata) |
| `RUNTIME_CHECK_TIMEOUT_SECONDS` | `60` | Timeout of one canary run |
| `RUNTIME_RECHECK_SECONDS` | `1800` | Re-verification interval of a verified runtime |
| `EXECUTOR_SANDBOX_DIR` | `/app/sandbox` | Bundled base-image build context |
| `EXECUTOR_SCRATCH_DIR` | `/scratch` | Spool for overlay tars during builds (disk) |
| `SANDBOX_MEMORY_MB` | `1024` | Memory = swap of an execution sandbox (Compose: set `EXECUTOR_SANDBOX_MEMORY_MB` in `.env`; the recommender's children have their own `RECOMMENDER_SANDBOX_MEMORY_MB`) |
| `SANDBOX_MEMORY_BUDGET_MB` | sum of the caps (`10240`) | One memory budget for every sandbox container (warm, validation, build), reserved before `docker run`; idle warm sandboxes are evicted to make room, then `503 EXECUTOR_BUSY` (see the API notes). Must be ≥ max(`SANDBOX_MEMORY_MB`, `BUILD_MEMORY_MB`) |
| `SANDBOX_CPUS` | `1` | CPUs of an execution sandbox (also the `cpuMs` multiplier) |
| `SANDBOX_PIDS_LIMIT` | `64` | Processes per sandbox |
| `SANDBOX_TMP_MB`, `SANDBOX_WORK_MB` | `64`, `256` | tmpfs sizes (`/work` holds the project files) |
| `SANDBOX_LOAD_TIMEOUT_SECONDS` | `30` | Container start + import + `Recommender()` |
| `SANDBOX_FIT_TIMEOUT_SECONDS` | `120` | `fit(dataset)` |
| `SANDBOX_RANK_TIMEOUT_SECONDS` | `5` | One `rank(request)` |
| `SANDBOX_VALIDATION_TIMEOUT_SECONDS` | `90` | One whole validation |
| `SANDBOX_IDLE_SECONDS` | `600` | Warm sandbox idle lifetime (reaper every 5 s) |
| `MAX_WARM_SANDBOXES` | `6` | Global warm pool size (LRU eviction of idle sandboxes; `503` when all are busy) |
| `MAX_CONCURRENT_EXECUTIONS` | `4` | rank + validate calls in flight (`503 EXECUTOR_BUSY`, `Retry-After: 1`) |
| `MAX_CONCURRENT_VALIDATIONS` | `2` | of which validations (each is a fresh sandbox) |
| `EXECUTION_QUEUE_TIMEOUT_SECONDS` | `0.5` | How long a request waits for a slot / a busy sandbox |
| `MAX_EXECUTIONS_PER_TENANT` | `2` | rank + validate calls in flight per researcher (`503 EXECUTOR_BUSY`, `Retry-After: 1`) |
| `MAX_WARM_SANDBOXES_PER_TENANT` | `3` | Warm sandboxes per researcher (own LRU evicted first) |
| `SANDBOX_IDLE_STDERR_BUDGET_BYTES` | `1048576` | stderr bytes a sandbox may write between calls before it is killed |
| `SANDBOX_CALL_STDERR_BUDGET_BYTES` | `8388608` (64 KiB–1 GiB) | stderr bytes a sandbox may write during one call before it is killed |
| `BUILD_NETWORK` | `yeh_build` | Docker network of build sandboxes (egress proxy lives there) |
| `BUILD_PROXY_URL` | `http://egress-proxy:3128` | Proxy URL given to pip |
| `ENV_MAX_MB` | `500` | Per-environment layer cap = tmpfs size of `/work` and `/tmp` in a build |
| `ENV_TOTAL_MAX_GB` | `20` | Cap on all `yeh-env:*` images together (`507` when a build could exceed it) |
| `BUILD_TIMEOUT_SECONDS` | `600` | Whole build (pip + streaming + image assembly) |
| `BUILD_MEMORY_MB`, `BUILD_CPUS`, `BUILD_PIDS_LIMIT` | `2048`, `1`, `128` | Build sandbox resources |
| `MAX_CONCURRENT_BUILDS` | `1` | Builds run one at a time (queued in-process) |
| `MAX_PENDING_BUILDS` | `8` | Queued + running builds (one thread each); more → `503 EXECUTOR_BUSY`, `Retry-After: 30` |
| `MAX_BUILDS_PER_TENANT` | `1` | Queued + running builds per researcher |
| `BUILD_LOG_MAX_BYTES` | `65536` | Kept tail of pip's output |

Host sizing: the sandboxes are separate containers, not children of the
executor's cgroup; together they never hold more than
`SANDBOX_MEMORY_BUDGET_MB` of `--memory` (default: the sum of the caps,
`MAX_WARM_SANDBOXES × SANDBOX_MEMORY_MB + MAX_CONCURRENT_VALIDATIONS ×
SANDBOX_MEMORY_MB + MAX_CONCURRENT_BUILDS × BUILD_MEMORY_MB` = 6 + 2 + 2 GB),
which must fit in RAM beside the rest of the stack. A build's two tmpfs
mounts (charged to its memory) hold up to 2 × `ENV_MAX_MB` next to pip's
~150 MB: keep `BUILD_MEMORY_MB` ≥ 2 × `ENV_MAX_MB` + 150 (measured: a
275 MB environment — polars, statsmodels, lightgbm, xgboost-cpu — peaked
at 442 MiB under runc). Under gVisor a sandbox also holds the pages of the
libraries it imports in the sentry's memory (they are not shared host page
cache): a probe of a pandas + scikit-learn project reported 327 MiB inside
gVisor against 144 MiB natively (OPERATIONS.md "Sizing").

## Process and memory budget

The executor container itself (Compose `mem_limit: ${EXECUTOR_MEM_LIMIT:-640m}`,
`pids_limit: 256`) must hold, at worst:

- **Request bodies.** A body is admitted against `EXECUTOR_BODY_BUDGET_MB`
  (48) from its `Content-Length` **before a byte of it is read**; beyond the
  budget it waits `EXECUTION_QUEUE_TIMEOUT_SECONDS`, then is drained unparsed
  and refused (`503 EXECUTOR_BUSY`, `Retry-After: 1`). It is read into one
  buffer of its exact size, decoded, and the raw bytes are dropped before the
  JSON objects are built. The peak of a cold `/rank` body is later, while
  its dataset is encoded for the sandbox (the parsed objects, the JSON text
  and the encoded bytes coexist with the reservation still held): measured
  **4.55 × the body size** under tracemalloc (REVIEW-2A P-A2; RSS adds
  allocator fragmentation), budgeted **6 ×**. A
  request gives its reservation back as it hands its bulk over: the project
  files and the dataset are encoded, written to the sandbox and dropped as
  soon as the fit request is sent (not when the fit ends), leaving only the
  encoded rank request reserved; everything is released with the answer.
- **Docker clients.** Every sandbox is attached through a `docker run -i`
  client for its whole life — warm sandboxes, validation runs, the canary —
  and builds add a `docker run` and a `docker build` client. Each is a Go
  process in the executor's cgroup: ~6.5 MB of private memory (the binary's
  ~24 MB of pages are shared) and ~8 threads with the `GOMAXPROCS=2` the
  executor gives them (12+ on a large host otherwise).
- **Threads.** One per connection (at most `MAX_CONNECTION_THREADS`), two
  readers and a close thread per sandbox, a watchdog and a log reader per
  build, the reaper.

```
memory ≈ 64 (interpreter) + 6 × EXECUTOR_BODY_BUDGET_MB + 24 (docker binary)
         + 10 × (MAX_WARM_SANDBOXES + MAX_CONCURRENT_VALIDATIONS + 1
                 + 2 × MAX_CONCURRENT_BUILDS + 4 transient clients)
         + 64 (/tmp tmpfs)                         = 590 MB  ≤ 640 MB
pids   ≈ 16 + MAX_CONNECTION_THREADS
         + 11 × (MAX_WARM_SANDBOXES + MAX_CONCURRENT_VALIDATIONS + 1)
         + 18 × MAX_CONCURRENT_BUILDS + 32 (transient clients)
                                                   = 197      ≤ 256
```

(`yeh_executor/budget.py`; `test_capacity.py` checks the Compose defaults.)
At startup the executor logs `resource_budget_ok` with both figures and the
cgroup limits it found, or `resource_budget_exceeds_limits` (an error) and
**refuses to start** when `mem_limit`/`pids_limit` are below them: raise `EXECUTOR_MEM_LIMIT` (and
`pids_limit`) or lower `EXECUTOR_BODY_BUDGET_MB`, `MAX_WARM_SANDBOXES`,
`MAX_CONCURRENT_VALIDATIONS`, `MAX_CONCURRENT_BUILDS` or
`MAX_CONNECTION_THREADS`. The same lines carry the sandbox memory budget
(`sandboxMemoryBudgetMb`, `sandboxMemoryBudgetAuto`) and the machine's RAM
(`hostMemoryMb`, from `/proc/meminfo`): a budget below the largest sandbox
(max(`SANDBOX_MEMORY_MB`, `BUILD_MEMORY_MB`)) is a configuration error (exit
1), and a budget larger than the RAM logs `sandbox_memory_budget_exceeds_host`
(a warning — e.g. the defaults' 10 GB on a 4 GB VPS: set
`SANDBOX_MEMORY_BUDGET_MB`).

## Disk model

- **One shared base** `yeh-sandbox-base:scientific-cpu-1` (~500 MB): Python
  3.12.14 + numpy/scipy/pandas/scikit-learn (hash-locked) + the `yeh` SDK +
  the agent. Stored once, read-only for every container. Rebuilt by the
  executor when `sandbox/` changes (label `yeh.base.contentHash`).
- **Small per-environment layers** `yeh-env:<hash>`: `FROM` the base plus
  `COPY site-packages/ /opt/env/site-packages/`, containing only packages the
  base lacks (pip is run with `--prefix` so base packages are "already
  satisfied"; a resolution that would replace a base package fails the build).
  `hash = sha256(baseId + normalized requirements)[:32]`, so identical
  requirement sets share one image; `sizeBytes` (label `yeh.env.sizeBytes`)
  is the measured size of the layer content, independent of the storage
  driver's accounting. The sum over all env images is `envBytes`, capped by
  `ENV_TOTAL_MAX_GB`.
- **tmpfs-only writes**: an execution sandbox can write to `/tmp` (64 MB) and
  `/work` (256 MB) only, both in memory and gone when the container stops; a
  build sandbox to `/tmp` and `/work` (`ENV_MAX_MB` each). Nothing a
  researcher's code does can consume host disk; the only persistent artefacts
  are the env image layers, which the executor sizes and caps.
- The executor itself keeps no state on disk except the transient spool in
  `/scratch` (≤ `ENV_MAX_MB` per running build, deleted after each build).
  Build records live in memory: after a restart `GET /environments/builds/:id`
  is `404` and the API marks the environment as interrupted.

## Operations

- **Readiness**: `/readyz` is `503` until the base image exists and the
  runtime canary passed, and while every execution slot is taken.
  `baseError` carries the tail of a failed base build (usually: no network to
  pull the pinned `python:3.12.14-slim@sha256:…` base or reach PyPI); `runtimeDetail` what the canary saw.
- **Protocol upgrades**: the agent protocol is versioned (boot line
  `protocol: 2`, nonce echo). Environment images embed the base layers they
  were built on, agent included, so after an agent change they must be
  rebuilt (the API's rebuild endpoint); an image with an older agent fails
  its first boot with a protocol error naming the version.
- **Garbage collection of environments** is driven by the API: when no
  environment row references an image any more it calls
  `DELETE /environments/images/:imageTag`. The executor removes the image (and
  stops sandboxes using it). `docker images --filter label=yeh.env=1` lists
  them on the host; `envBytes`/`envLimitBytes` show the budget.
- **Orphans**: every sandbox carries `yeh.sandbox=1` (+ `yeh.kind`,
  `yeh.experiment`); the executor removes all of them at startup and on
  shutdown (`SIGTERM` kills every container it runs: warm, being created,
  validations). `docker ps --filter label=yeh.sandbox=1` shows what is running.
- **Logs**: JSON lines on stderr (`startup`, `resource_budget_ok` /
  `resource_budget_exceeds_limits`, `sandbox_memory_budget_exceeds_host`,
  `sandboxes_evicted_for_memory`, `insecure_runtime`,
  `runtime_verified`, `runtime_verification_failed`/`_lost`,
  `startup_refused`, `base_image_build_started/ready/failed`, `http_request`,
  `build_finished`, `sandbox_protocol_violation`, `warm_sandbox_lost`,
  `sandboxes_reaped`, `image_deleted`, …).
- **Upgrading the scientific stack**: edit `sandbox/requirements.in`, run
  `scripts/pin-sandbox-requirements.sh`, run the sandbox/executor tests,
  commit; the executor rebuilds the base on its next start. Existing env
  images keep their old base layers until they are deleted and rebuilt (the
  API's rebuild endpoint).

### Switching runtimes (Phase 3: Kata / Firecracker, dedicated hosts)

The runtime is a configuration switch: `SANDBOX_RUNTIME` is passed verbatim as
`docker run --runtime …` for every sandbox and build, and checked against
`docker info` at startup. To move to Kata Containers later:

1. Install Kata on the execution host and register it with Docker
   (`kata-runtime`, or `io.containerd.kata.v2` with containerd shims).
2. Set `SANDBOX_RUNTIME=kata-runtime` (whatever name `docker info` lists) and
   `SANDBOX_ISOLATION=vm` (the canary then requires a guest kernel instead of
   gVisor's signature); nothing else in the executor changes — the option list (`--read-only`,
   tmpfs, memory, CPUs, pids, caps) is runtime-independent. Memory/CPU limits
   become VM sizing under Kata; tune `SANDBOX_MEMORY_MB`/`BUILD_MEMORY_MB`
   accordingly and re-run `executor/test_integration.py` on that host.
3. For dedicated execution hosts, run the executor (and only it) there,
   point the API's `EXECUTOR_URL` at it over a private network with TLS
   termination in front (the executor speaks plain HTTP with a bearer token),
   and drop the Docker socket mount from the application host entirely.
