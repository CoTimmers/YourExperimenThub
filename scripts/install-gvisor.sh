#!/usr/bin/env bash
# Install gVisor (runsc) on a Debian/Ubuntu VPS and register it with Docker.
#
#   sudo scripts/install-gvisor.sh            # install + verify
#   sudo scripts/install-gvisor.sh --verify   # only run the smoke test
#
# What it does (each step is idempotent):
#   1. Adds gVisor's official apt repository with its signing key, verified
#      against the published fingerprint, then installs the `runsc` package.
#   2. Registers the runtime with Docker (`runsc install` writes
#      /etc/docker/daemon.json) and restarts the Docker daemon.
#   3. Verifies with `docker run --rm --runtime=runsc hello-world` and prints
#      `runsc --version`.
#
# Platform notes:
#   - gVisor's default platform is **systrap**, which needs NO /dev/kvm and no
#     nested virtualization: it works on an ordinary VPS (KVM/Xen/VMware
#     guests, bare metal). The KVM platform is faster but optional.
#   - Container-based VPS (OpenVZ, Virtuozzo, LXC/LXD containers) share the
#     host kernel and cannot run gVisor: the daemon will start but `runsc`
#     fails to create sandboxes. Use a real VM.
#   - Needs a 64-bit x86_64 or arm64 kernel >= 4.14.
#
# After this script: set SANDBOX_RUNTIME=runsc (the default) in .env and
# start the stack with the executor overlay (docker-compose.executor.yml).

set -euo pipefail

GVISOR_KEY_URL="https://gvisor.dev/archive.key"
# Fingerprint of "The gVisor Authors <gvisor-bot@google.com>" (https://gvisor.dev/archive.key).
GVISOR_KEY_FINGERPRINT="${GVISOR_KEY_FINGERPRINT:-6F1DF85E3A71C24918E727D56FC6D554E32BD943}"
GVISOR_REPO_URL="https://storage.googleapis.com/gvisor/releases"
GVISOR_RELEASE="${GVISOR_RELEASE:-release}"   # "release" (stable) or "nightly"
# The smoke-test image, pinned by digest (docker.io/library/hello-world:latest).
SMOKE_IMAGE="hello-world@sha256:5e23090353324d887c48ad5e5c56d294eab81588df9605b07d1afe895f9cc8f8"
KEYRING=/usr/share/keyrings/gvisor-archive-keyring.gpg
LIST=/etc/apt/sources.list.d/gvisor.list

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

verify() {
  log "Verifying the runsc runtime"
  command -v runsc >/dev/null 2>&1 || die "runsc is not installed"
  runsc --version
  docker info --format '{{json .Runtimes}}' | grep -q '"runsc"' \
    || die "Docker does not list the runsc runtime; check /etc/docker/daemon.json and restart Docker"
  docker run --rm --runtime=runsc "$SMOKE_IMAGE" >/dev/null \
    || die "docker run --runtime=runsc hello-world failed (container-based VPS such as OpenVZ/LXC cannot run gVisor)"
  log "gVisor works: docker run --runtime=runsc hello-world succeeded (platform: $(runsc --version | head -n1); default platform systrap, no /dev/kvm needed)"
}

if [[ "${1:-}" == "--verify" ]]; then
  verify
  exit 0
fi

[[ $EUID -eq 0 ]] || die "run as root (sudo)"
command -v docker >/dev/null 2>&1 || die "Docker is not installed; install Docker Engine first (https://docs.docker.com/engine/install/)"
# Provided by the target Linux host, absent on macOS.
# shellcheck source=/dev/null
[[ -r /etc/os-release ]] && . /etc/os-release
case "${ID:-}${ID_LIKE:-}" in
  *debian*|*ubuntu*) ;;
  *) die "this script targets Debian/Ubuntu (apt); for other distributions follow https://gvisor.dev/docs/user_guide/install/" ;;
esac
case "$(uname -m)" in
  x86_64|aarch64) ;;
  *) die "unsupported architecture $(uname -m) (gVisor supports x86_64 and arm64)" ;;
esac
if [[ -d /proc/vz && ! -d /proc/bc ]] || grep -qa 'container=lxc' /proc/1/environ 2>/dev/null; then
  die "this looks like a container-based VPS (OpenVZ/LXC); gVisor needs a real VM or bare metal"
fi

log "Installing prerequisites"
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl gnupg

log "Adding the gVisor apt repository (key verified against fingerprint $GVISOR_KEY_FINGERPRINT)"
tmp_key="$(mktemp)"
curl -fsSL "$GVISOR_KEY_URL" -o "$tmp_key"
actual_fingerprint="$(gpg --batch --with-colons --import-options show-only --import "$tmp_key" 2>/dev/null \
  | awk -F: '$1 == "fpr" { print $10; exit }')"
if [[ "$actual_fingerprint" != "$GVISOR_KEY_FINGERPRINT" ]]; then
  rm -f "$tmp_key"
  die "gVisor signing key fingerprint mismatch: got ${actual_fingerprint:-none}, expected $GVISOR_KEY_FINGERPRINT (set GVISOR_KEY_FINGERPRINT after checking https://gvisor.dev/docs/user_guide/install/)"
fi
gpg --batch --yes --dearmor -o "$KEYRING" "$tmp_key"
rm -f "$tmp_key"
chmod 0644 "$KEYRING"
echo "deb [arch=$(dpkg --print-architecture) signed-by=$KEYRING] $GVISOR_REPO_URL $GVISOR_RELEASE main" > "$LIST"

log "Installing runsc"
apt-get update -qq
apt-get install -y -qq runsc

log "Registering runsc with Docker (/etc/docker/daemon.json) and restarting Docker"
# `runsc install` adds {"runtimes": {"runsc": {"path": "/usr/bin/runsc"}}}
# and keeps the other daemon.json settings. Platform stays the default
# (systrap) — no /dev/kvm required. To try the KVM platform on a host that has
# it: runsc install --runtime runsc-kvm -- --platform=kvm
runsc install
if command -v systemctl >/dev/null 2>&1; then
  systemctl restart docker
else
  service docker restart
fi
sleep 2

verify
cat <<'EOF'

Done. Next steps:
  - keep SANDBOX_RUNTIME=runsc (default) in .env
  - enable the executor: COMPOSE_FILE=docker-compose.yml:docker-compose.executor.yml,
    EXECUTOR_TOKEN=$(openssl rand -hex 32), DOCKER_GID=$(stat -c %g /var/run/docker.sock)
  - docker compose up -d --build
EOF
