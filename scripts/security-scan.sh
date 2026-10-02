#!/usr/bin/env bash
# Vulnerability and secret scans — exactly what CI's `audit` and `images`
# jobs run (CONTRIBUTING.md "Scanner findings", SECURITY.md):
#
#   scripts/security-scan.sh deps                npm audit (backend, frontend) + pip-audit of the
#                                                hash-locked Python files (scripts/audit-deps.py)
#   scripts/security-scan.sh secrets             gitleaks over the whole git history (all refs)
#   scripts/security-scan.sh images IMAGE...     Trivy: fails on a HIGH/CRITICAL vulnerability that
#                                                has a fix; with REPORT_DIR also writes, per image, a
#                                                CycloneDX SBOM and the full vulnerability report
#   scripts/security-scan.sh sbom-source DIR     CycloneDX SBOM of the repository's lockfiles
#
# Tools on PATH, at the versions CI pins: gitleaks and trivy
# (scripts/ci-tools.sh install ~/.local/bin gitleaks trivy), pip-audit
# (pip install --require-hashes -r security/pip-audit/requirements.txt), npm.
# Policies and reviewed exceptions live in security/.

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

die() {
  echo "security-scan: $*" >&2
  exit 2
}
need() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is not on PATH (scripts/ci-tools.sh install DIR $1)"
}

# Trivy: quiet, and the vulnerability database from its default (mirrored)
# location; the image layers are analysed once and cached for the next runs.
trivy_common=(--quiet --no-progress)

case ${1:-} in
  deps)
    exec python3 scripts/audit-deps.py
    ;;

  secrets)
    need gitleaks
    # --redact: a finding never prints the secret itself (CI logs are
    # readable by every collaborator).
    exec gitleaks git --config security/gitleaks.toml --redact --no-banner --verbose \
      --log-opts="--all" .
    ;;

  images)
    shift
    [[ $# -gt 0 ]] || die "usage: scripts/security-scan.sh images IMAGE..."
    need trivy
    report_dir="${REPORT_DIR:-}"
    [[ -z $report_dir ]] || mkdir -p "$report_dir"
    failed=()
    for image in "$@"; do
      echo "== $image"
      # An image built here (no digest) is read from the Docker daemon only,
      # never looked up in a registry under the same name; a digest-pinned
      # third-party image may be fetched by its digest.
      image_src=(--image-src docker)
      [[ $image != *@sha256:* ]] || image_src=()
      # The gate: HIGH/CRITICAL with a fixed version available (in the
      # distribution or the language ecosystem), minus the reviewed,
      # expiring exceptions of security/trivyignore.yaml.
      # gosu (postgres image) is skipped: see security/trivyignore.yaml.
      if ! trivy image "${trivy_common[@]}" "${image_src[@]}" --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed \
        --ignorefile security/trivyignore.yaml --skip-files usr/local/bin/gosu \
        --exit-code 1 --format table "$image"; then
        failed+=("$image")
      fi
      if [[ -n $report_dir ]]; then
        name="$(printf '%s' "$image" | sed 's/@sha256:.*//; s#[/:]#_#g')"
        # Everything, including unfixed and lower severities, for review.
        trivy image "${trivy_common[@]}" "${image_src[@]}" --scanners vuln --format json \
          --output "$report_dir/$name.vulnerabilities.json" "$image"
        trivy image "${trivy_common[@]}" "${image_src[@]}" --format cyclonedx \
          --output "$report_dir/$name.cdx.json" "$image"
      fi
    done
    if ((${#failed[@]})); then
      echo "security-scan: fixable HIGH/CRITICAL vulnerabilities in: ${failed[*]}" >&2
      echo "security-scan: update the base image / dependency, or add a reviewed exception to security/trivyignore.yaml" >&2
      exit 1
    fi
    echo "security-scan: no fixable HIGH/CRITICAL vulnerability in $# image(s)."
    ;;

  sbom-source)
    [[ $# -eq 2 ]] || die "usage: scripts/security-scan.sh sbom-source DIR"
    need trivy
    mkdir -p "$2"
    # Development dependencies included (they build and test what ships);
    # sandbox/requirements.lock is a pip file under a name Trivy does not
    # recognise by default. Installed trees (node_modules, .venv) are skipped:
    # the lockfiles are the source of truth.
    trivy fs "${trivy_common[@]}" --format cyclonedx --output "$2/repository.cdx.json" \
      --include-dev-deps --file-patterns 'pip:requirements\.lock$' \
      --skip-dirs '**/node_modules' --skip-dirs '**/.venv' --skip-dirs '**/dist' .
    echo "security-scan: wrote $2/repository.cdx.json"
    ;;

  *)
    die "usage: scripts/security-scan.sh deps | secrets | images IMAGE... | sbom-source DIR"
    ;;
esac
