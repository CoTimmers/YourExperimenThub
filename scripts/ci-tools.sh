#!/usr/bin/env bash
# The command-line tools CI runs, pinned by version AND SHA-256, so a local
# run uses exactly the same binaries:
#
#   scripts/ci-tools.sh list                          # the pinned versions
#   scripts/ci-tools.sh install DIR TOOL...           # e.g. ~/.local/bin shellcheck actionlint
#   scripts/ci-tools.sh install DIR all
#
# Each archive is downloaded over HTTPS from the project's GitHub release,
# checked against the SHA-256 below (a mismatch aborts before anything is
# extracted) and its binary installed into DIR. Linux x86_64 only (GitHub's
# ubuntu runners); elsewhere install the same versions yourself.
#
# Updating a tool (Dependabot does not see these): pick the release, take the
# SHA-256 of the linux x86_64 archive from the release's checksum file AND
# compare it with the digest GitHub shows for the asset, change VERSION/URL/
# SHA256 below, run `scripts/lint.sh` and the scans locally, and commit.
# Prefer releases that are a few days old (compromised releases are usually
# pulled within days — Trivy v0.69.4 was, in March 2026).

set -euo pipefail

tools=(shellcheck actionlint gitleaks trivy)

spec() { # name -> "version url sha256 path-in-archive"
  case $1 in
    shellcheck)
      echo "0.11.0" \
        "https://github.com/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.linux.x86_64.tar.xz" \
        "8c3be12b05d5c177a04c29e3c78ce89ac86f1595681cab149b65b97c4e227198" \
        "shellcheck-v0.11.0/shellcheck"
      ;;
    actionlint)
      echo "1.7.12" \
        "https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz" \
        "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8" \
        "actionlint"
      ;;
    gitleaks)
      echo "8.30.1" \
        "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz" \
        "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb" \
        "gitleaks"
      ;;
    trivy)
      echo "0.74.0" \
        "https://github.com/aquasecurity/trivy/releases/download/v0.74.0/trivy_0.74.0_Linux-64bit.tar.gz" \
        "2ae6fe3ee734b7fdf11335663e18c75ea12dccc76062f09f164a3b0f8be4371a" \
        "trivy"
      ;;
    *) return 1 ;;
  esac
}

die() {
  echo "ci-tools: $*" >&2
  exit 1
}

install_tool() {
  local name=$1 dir=$2 version url sha256 member work
  spec "$name" >/dev/null || die "unknown tool: $name (known: ${tools[*]})"
  read -r version url sha256 member <<<"$(spec "$name")"
  work="$scratch/$name"
  mkdir "$work"
  curl -fsSL --proto '=https' --tlsv1.2 --retry 3 --retry-delay 2 -o "$work/archive" "$url" \
    || die "$name $version: download failed ($url)"
  echo "$sha256  $work/archive" | sha256sum --check --quiet --strict - \
    || die "$name $version: SHA-256 mismatch — refusing to install ($url)"
  case $url in
    *.tar.xz) tar -xJf "$work/archive" -C "$work" "$member" ;;
    *.tar.gz) tar -xzf "$work/archive" -C "$work" "$member" ;;
    *) die "$name: unsupported archive $url" ;;
  esac
  install -m 0755 "$work/$member" "$dir/$name"
  rm -rf -- "$work"
  echo "installed $name $version -> $dir/$name (sha256 verified)"
}

case ${1:-} in
  list)
    for name in "${tools[@]}"; do
      read -r version url _ _ <<<"$(spec "$name")"
      printf '%-11s %-8s %s\n' "$name" "$version" "$url"
    done
    ;;
  install)
    [[ $# -ge 3 ]] || die "usage: scripts/ci-tools.sh install DIR TOOL... (or all)"
    dir=$2
    shift 2
    [[ $(uname -s)/$(uname -m) == Linux/x86_64 ]] || die "the pinned archives are for Linux x86_64 (this is $(uname -s)/$(uname -m))"
    mkdir -p "$dir"
    scratch="$(mktemp -d)"
    trap 'rm -rf -- "$scratch"' EXIT
    if [[ $1 == all ]]; then set -- "${tools[@]}"; fi
    for name in "$@"; do install_tool "$name" "$dir"; done
    ;;
  *)
    die "usage: scripts/ci-tools.sh list | install DIR TOOL... (tools: ${tools[*]}, or all)"
    ;;
esac
