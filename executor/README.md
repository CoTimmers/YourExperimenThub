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
EXECUTOR_INTEGRATION=1 SANDBOX_RUNTIME=runc EXECUTOR_ALLOW_INSECURE_RUNTIME=true \
  python3 -m unittest executor.test_integration -v              # real daemon (drop the two runc vars where gVisor is installed)
```

## API (P4)

Base URL `EXECUTOR_URL` (compose: `http://executor:7020`). Every route except
`GET /healthz` requires `Authorization: Bearer <EXECUTOR_TOKEN>` (≥ 32 chars,
constant-time compare). JSON bodies ≤ 32 MiB; errors are
`{"error": {"code", "message", …}}`.

| Method | Path | Body → Response |
|---|---|---|
| GET | `/healthz` | `{ok: true}` (no auth; liveness) |
| GET | `/readyz` | `200`/`503` `{ready, runtime, insecureRuntime, bases: [{id, ready}], envBytes, envLimitBytes, warmSandboxes, maxWarmSandboxes, activeExecutions, maxConcurrentExecutions, dockerVersion, baseBuilding, baseError?}` |
| GET | `/bases` | `{items: [{id: "scientific-cpu-1", python, packages: [{name, version}]}]}` (from the bundled lock file) |
| POST | `/environments` | `{baseId, requirements}` → `202 {buildId, imageTag, status: "building"}` (started or already running), `200 {buildId, imageTag, status: "ready", sizeBytes, packages}` when the content-addressed image exists; `400 VALIDATION` (message names the line), `507 ENV_STORAGE_FULL` |
| GET | `/environments/builds/:buildId` | `{buildId, imageTag, status: building\|ready\|failed, log (≤ 64 KB, tail), sizeBytes?, packages?, error?, durationMs?, cpuMs?}`; `404 BUILD_NOT_FOUND` after a restart |
| GET | `/environments/images/:imageTag` | `{imageTag, sizeBytes, packages}` or `404 IMAGE_NOT_FOUND` |
| DELETE | `/environments/images/:imageTag` | `204` (stops warm sandboxes using it and cancels a running build of it first; idempotent) |
| POST | `/projects/validate` | `{imageTag\|null, baseId, files, dataset, request}` → `{valid, output, durationMs, cpuMs, ranking?}` or `{valid: false, stage: load\|init\|fit\|rank\|output, error, traceback, location, …}` |
| POST | `/rank` | `{experimentId, projectHash, imageTag\|null, baseId, datasetVersion, request, files?, dataset?}` → `{ranking: [{videoId, score}], warm, durationMs, cpuMs, fitMs?}`; `409 SANDBOX_COLD` when no warm sandbox matches and `files`/`dataset` are absent; `422 PROJECT_ERROR {stage, message, traceback, output, location}`; `503 EXECUTOR_BUSY` + `Retry-After`; `504 TIMEOUT {stage}`; `404 IMAGE_NOT_FOUND`; `503 BASE_NOT_READY` |
| DELETE | `/sandboxes/:experimentId` | `204` — stops that experiment's warm sandbox |

Notes for the API client:

- The warm-sandbox key is `(experimentId, projectHash, imageTag or "base", datasetVersion)`; `projectHash` and `datasetVersion` are opaque strings (`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$`). A new key for the same experiment replaces its sandbox.
- A `422` at stage `rank`/`output` leaves the sandbox warm (the next request is served by it); errors at `load`/`init`/`fit`, timeouts, crashes and protocol violations discard it.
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
  `no-new-privileges`, a 512 MB memory cap and a pids limit. It is on no other
  network: it does not need one (Docker is a socket, builds run in the daemon).
- **Researcher code never runs in the executor.** It runs in sandboxes the
  executor starts with a *fixed, code-defined* option list
  (`dockercli.sandbox_run_args` / `build_run_args`): runtime `SANDBOX_RUNTIME`,
  `--network none`, `--read-only`, tmpfs `/tmp` (64 MB, `mode=1777`) and
  `/work` (256 MB, owned by the sandbox uid, `mode=0700` — explicit because
  Docker otherwise copies the image mountpoint's root-owned mode),
  `--memory 1024m --memory-swap 1024m` (no swap), `--cpus 1`, `--pids-limit 64`,
  `--cap-drop ALL`, `--security-opt no-new-privileges`, `--user 10001:10001`,
  `--init`, `--ulimit core=0`, `--log-driver none`, no mounts, no Docker socket,
  minimal environment (thread caps = 1). Docker is always invoked with
  **argument lists, never a shell**. Request input only ever travels inside the
  JSON stream written to the container's stdin, or as values validated against
  strict regexes before they become a label value (`experimentId`) or an image
  tag (`yeh-env:<32 hex>`). Nothing from a request can become a docker option.
- **Everything a sandbox sends back is treated as hostile**: the agent's
  stdout is read with a 4 MiB line cap, parsed with exact shapes, finite
  numbers and known candidate ids (`protocol.py`); any violation kills the
  sandbox. The environment overlay a build streams out is re-packed member by
  member (regular files and directories only, normalized paths under
  `site-packages/`, bounded size and count, fixed ownership/modes/mtimes) into
  a context the executor wrote itself before `docker build --network none`
  ever sees it (`tarclean.py`). Package names come from `*.dist-info/METADATA`
  in that stream, not from pip's output.
- **Kernel isolation is gVisor's job.** `runc` gives researcher code a
  namespaced view of the *host kernel*; `runsc` interposes a user-space kernel
  (systrap platform, no `/dev/kvm` needed). At startup the executor checks that
  `SANDBOX_RUNTIME` is registered with the daemon, refuses `runc` unless
  `EXECUTOR_ALLOW_INSECURE_RUNTIME=true` (logged loudly, reported by `/readyz`
  as `insecureRuntime: true` — development only) and removes every leftover
  container labelled `yeh.sandbox=1`.
- **Builds** run in the same sandbox configuration with two differences: the
  network is the internal `yeh_build` network whose only other member is the
  egress proxy (CONNECT to `pypi.org:443` and `files.pythonhosted.org:443`,
  nothing else — TLS stays end-to-end so the proxy cannot alter packages), and
  the tmpfs mounts are `ENV_MAX_MB` each with 2 GB of memory. pip runs with
  `--only-binary=:all:` (no sdist builds) and `--no-cache-dir`; requirements
  are re-validated (≤ 40 lines, `name[extras]==version`, PEP 503 names, no
  URLs/paths/options/markers/hashes, GPU packages refused, base packages only
  at their base version) both in the executor and in the sandbox.
- The executor scrubs its own environment after reading its configuration so
  the docker CLI children never inherit the token; `/tmp` (tmpfs) holds the
  CLI's state (`DOCKER_CONFIG`).
- Phase 3 (dedicated execution hosts, Kata/Firecracker) removes the socket
  from the application host altogether; see "Switching runtimes".

## Limits (all env-configurable, defaults)

| Variable | Default | Meaning |
|---|---|---|
| `EXECUTOR_TOKEN` | — (required, ≥ 32 chars) | Bearer token shared with the API |
| `HOST`, `PORT` | `0.0.0.0`, `7020` | Listen address |
| `LOG_REQUESTS` | `1` | One JSON access-log line per request |
| `REQUEST_SOCKET_TIMEOUT_SECONDS` | `30` | Socket timeout and deadline for reading one request body |
| `DOCKER_BINARY`, `DOCKER_COMMAND_TIMEOUT_SECONDS` | `docker`, `60` | CLI binary and timeout for short docker commands |
| `SANDBOX_RUNTIME` | `runsc` | OCI runtime for every sandbox; must be registered with the daemon |
| `EXECUTOR_ALLOW_INSECURE_RUNTIME` | `false` | Accept `runc` (development only) |
| `EXECUTOR_SANDBOX_DIR` | `/app/sandbox` | Bundled base-image build context |
| `EXECUTOR_SCRATCH_DIR` | `/scratch` | Spool for overlay tars during builds (disk) |
| `SANDBOX_MEMORY_MB` | `1024` | Memory = swap of an execution sandbox |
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
| `BUILD_NETWORK` | `yeh_build` | Docker network of build sandboxes (egress proxy lives there) |
| `BUILD_PROXY_URL` | `http://egress-proxy:3128` | Proxy URL given to pip |
| `ENV_MAX_MB` | `500` | Per-environment layer cap = tmpfs size of `/work` and `/tmp` in a build |
| `ENV_TOTAL_MAX_GB` | `20` | Cap on all `yeh-env:*` images together (`507` when a build could exceed it) |
| `BUILD_TIMEOUT_SECONDS` | `600` | Whole build (pip + streaming + image assembly) |
| `BUILD_MEMORY_MB`, `BUILD_CPUS`, `BUILD_PIDS_LIMIT` | `2048`, `1`, `128` | Build sandbox resources |
| `MAX_CONCURRENT_BUILDS` | `1` | Builds run one at a time (queued in-process) |
| `BUILD_LOG_MAX_BYTES` | `65536` | Kept tail of pip's output |

Host sizing: `MAX_WARM_SANDBOXES × SANDBOX_MEMORY_MB + MAX_CONCURRENT_VALIDATIONS ×
SANDBOX_MEMORY_MB + MAX_CONCURRENT_BUILDS × BUILD_MEMORY_MB` (defaults: 6 + 2 + 2 GB)
must fit in RAM beside the rest of the stack; sandboxes are separate
containers, not children of the executor's cgroup.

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

- **Readiness**: `/readyz` is `503` until the base image exists and while
  every execution slot is taken. `baseError` carries the tail of a failed base
  build (usually: no network to pull `python:3.12.14-slim`/PyPI).
- **Garbage collection of environments** is driven by the API: when no
  environment row references an image any more it calls
  `DELETE /environments/images/:imageTag`. The executor removes the image (and
  stops sandboxes using it). `docker images --filter label=yeh.env=1` lists
  them on the host; `envBytes`/`envLimitBytes` show the budget.
- **Orphans**: every sandbox carries `yeh.sandbox=1` (+ `yeh.kind`,
  `yeh.experiment`); the executor removes all of them at startup and on
  shutdown (`SIGTERM` closes the warm pool). `docker ps --filter label=yeh.sandbox=1`
  shows what is running.
- **Logs**: JSON lines on stderr (`startup`, `insecure_runtime`,
  `base_image_build_started/ready/failed`, `http_request`, `build_finished`,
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
2. Set `SANDBOX_RUNTIME=kata-runtime` (whatever name `docker info` lists);
   nothing else in the executor changes — the option list (`--read-only`,
   tmpfs, memory, CPUs, pids, caps) is runtime-independent. Memory/CPU limits
   become VM sizing under Kata; tune `SANDBOX_MEMORY_MB`/`BUILD_MEMORY_MB`
   accordingly and re-run `executor/test_integration.py` on that host.
3. For dedicated execution hosts, run the executor (and only it) there,
   point the API's `EXECUTOR_URL` at it over a private network with TLS
   termination in front (the executor speaks plain HTTP with a bearer token),
   and drop the Docker socket mount from the application host entirely.
