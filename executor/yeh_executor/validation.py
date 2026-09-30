"""Validation of everything that enters the executor over HTTP (contracts P1,
P3, P4). The API validates first; the executor re-validates because it is the
component that actually spends CPU, disk and network on the input."""

from __future__ import annotations

import hashlib
import json
import math
import re
from typing import Any, Mapping

from .config import BASE_ID, ENV_IMAGE_REPOSITORY

MAX_FILES = 20
MAX_FILE_CHARS = 200_000
MAX_TOTAL_CHARS = 500_000
FILE_PATH_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_-]*(/[A-Za-z0-9_][A-Za-z0-9_-]*){0,3}\.(py|json|txt|csv|md)$")
ENTRY_FILE = "recommender.py"

MAX_REQUIREMENT_LINES = 40
MAX_REQUIREMENTS_CHARS = 4_000
REQUIREMENT_RE = re.compile(
    r"^(?P<name>[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)"
    r"\s*(?:\[\s*(?P<extras>[A-Za-z0-9._-]+(?:\s*,\s*[A-Za-z0-9._-]+)*)\s*\])?"
    r"\s*==\s*(?P<version>[0-9][A-Za-z0-9.!+*_-]*)$"
)
GPU_NAME_PREFIXES = ("nvidia-", "cupy", "jax-cuda", "jaxlib-cuda", "tensorrt", "mxnet-cu", "pycuda", "cuda-")
GPU_NAME_PATTERNS = (
    re.compile(r".*-gpu$"), re.compile(r".*-cuda.*"), re.compile(r".*cudnn.*"), re.compile(r".*-rocm.*"),
    re.compile(r"^triton$"), re.compile(r".*-tpu$"),
)
GPU_EXTRA_PATTERN = re.compile(r"cuda|gpu|rocm|tpu", re.IGNORECASE)
BIG_CPU_WHEELS = ("torch", "tensorflow", "tensorflow-cpu", "jax", "jaxlib", "paddlepaddle", "onnxruntime")

IMAGE_TAG_RE = re.compile(rf"^{re.escape(ENV_IMAGE_REPOSITORY)}:[0-9a-f]{{32}}$")
OPAQUE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$")
BUILD_ID_RE = re.compile(r"^[0-9a-f]{32}$")

MAX_CANDIDATES = 500
MAX_REQUEST_INTERACTIONS = 25_000
MAX_DATASET_VIDEOS = 5_000
MAX_DATASET_INTERACTIONS = 50_000


class ValidationError(ValueError):
    """Invalid input; answered with 400 VALIDATION."""


# --- helpers -----------------------------------------------------------------


def normalize_name(name: str) -> str:
    """PEP 503 normalization."""
    return re.sub(r"[-_.]+", "-", name).lower()


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ValidationError(message)


def _string(value: Any, name: str, pattern: re.Pattern[str] = OPAQUE_ID_RE) -> str:
    _require(isinstance(value, str) and bool(pattern.fullmatch(value)), f"{name} is missing or invalid")
    return value


# --- project files (P1) ---------------------------------------------------------


def validate_files(files: Any) -> dict[str, str]:
    _require(isinstance(files, dict) and len(files) > 0, "files must be a non-empty object of path -> content")
    _require(len(files) <= MAX_FILES, f"A project may contain at most {MAX_FILES} files (got {len(files)})")
    total = 0
    for path, content in files.items():
        _require(isinstance(path, str) and bool(FILE_PATH_RE.fullmatch(path)), f"Invalid project file path: {str(path)[:200]!r}")
        _require(isinstance(content, str), f"The content of {path} must be a string")
        _require(len(content) <= MAX_FILE_CHARS, f"{path} exceeds {MAX_FILE_CHARS} characters")
        total += len(content)
    _require(total <= MAX_TOTAL_CHARS, f"The project exceeds {MAX_TOTAL_CHARS} characters in total")
    _require(ENTRY_FILE in files, f"The project must contain {ENTRY_FILE}")
    return dict(files)


def project_hash(files: Mapping[str, str]) -> str:
    """sha256 of the canonical JSON of the files (sorted keys, compact)."""
    canonical = json.dumps(files, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


# --- requirements (P3) ---------------------------------------------------------


def _gpu_reason(name: str, extras: list[str]) -> str | None:
    if name.startswith(GPU_NAME_PREFIXES) or any(pattern.fullmatch(name) for pattern in GPU_NAME_PATTERNS):
        return f"{name} is a GPU package"
    for extra in extras:
        if GPU_EXTRA_PATTERN.search(extra):
            return f"the extra [{extra}] of {name} selects a GPU build"
    return None


def validate_requirements(text: Any, base_packages: Mapping[str, str] | None = None) -> list[str]:
    """Return the normalized requirement lines (``name[extras]==version``,
    lower-case normalized names, sorted, deduplicated) or raise with a message
    that names the offending line."""
    _require(isinstance(text, str), "requirements must be a string")
    _require(len(text) <= MAX_REQUIREMENTS_CHARS, f"requirements exceed {MAX_REQUIREMENTS_CHARS} characters")
    base_packages = {normalize_name(k): v for k, v in (base_packages or {}).items()}
    normalized: dict[str, str] = {}
    lines = [line.strip() for line in text.splitlines()]
    lines = [line for line in lines if line and not line.startswith("#")]
    _require(len(lines) <= MAX_REQUIREMENT_LINES, f"At most {MAX_REQUIREMENT_LINES} requirement lines are allowed (got {len(lines)})")
    for number, line in enumerate(lines, start=1):
        shown = line[:120]
        if line.startswith("-"):
            raise ValidationError(f"Line {number} ({shown!r}): options such as -e, --index-url or --hash are not allowed")
        if "://" in line or line.startswith((".", "/", "~")) or "\\" in line:
            raise ValidationError(f"Line {number} ({shown!r}): URLs and paths are not allowed; pin a PyPI release with name==version")
        if ";" in line:
            raise ValidationError(f"Line {number} ({shown!r}): environment markers are not allowed")
        if "@" in line or "#" in line:
            raise ValidationError(f"Line {number} ({shown!r}): direct references and inline comments are not allowed")
        match = REQUIREMENT_RE.fullmatch(line)
        if not match:
            raise ValidationError(f"Line {number} ({shown!r}): use exactly name==version (optionally name[extra]==version)")
        name = normalize_name(match.group("name"))
        extras = sorted({normalize_name(extra.strip()) for extra in (match.group("extras") or "").split(",") if extra.strip()})
        version = match.group("version")
        gpu = _gpu_reason(name, extras)
        if gpu:
            raise ValidationError(
                f"Line {number} ({shown!r}): {gpu}. This platform is CPU only; GPU packages are not supported."
            )
        if name in base_packages and base_packages[name] != version:
            raise ValidationError(
                f"Line {number} ({shown!r}): {name} is provided by the base image at version {base_packages[name]}; "
                f"remove the line or pin that exact version"
            )
        canonical = f"{name}[{','.join(extras)}]=={version}" if extras else f"{name}=={version}"
        previous = normalized.get(name)
        if previous is not None and previous != canonical:
            raise ValidationError(f"Line {number} ({shown!r}): {name} is pinned twice with different versions")
        normalized[name] = canonical
    return sorted(normalized.values())


def big_wheel_hint(lines: list[str], env_max_mb: int) -> str:
    """Appended to size-cap failures so researchers understand why torch & co.
    cannot be installed."""
    names = [normalize_name(line.split("[")[0].split("==")[0]) for line in lines]
    heavy = [name for name in names if name in BIG_CPU_WHEELS]
    if not heavy:
        return ""
    return (
        f" Note: {', '.join(heavy)} wheels from PyPI exceed the {env_max_mb} MB environment cap even in their "
        f"CPU-only variants, so they cannot be installed on this platform."
    )


def content_hash(base_id: str, lines: list[str]) -> str:
    """Content address of an environment: base id + normalized requirements."""
    digest = hashlib.sha256(("\n".join([base_id, *lines]) + "\n").encode("utf-8")).hexdigest()
    return digest[:32]


def image_tag_for(hash_hex: str) -> str:
    return f"{ENV_IMAGE_REPOSITORY}:{hash_hex}"


def validate_image_tag(value: Any) -> str:
    _require(isinstance(value, str) and bool(IMAGE_TAG_RE.fullmatch(value)), "imageTag is invalid")
    return value


def validate_optional_image_tag(value: Any) -> str | None:
    if value is None:
        return None
    return validate_image_tag(value)


def validate_base_id(value: Any) -> str:
    _require(value == BASE_ID, f"baseId must be {BASE_ID!r}")
    return BASE_ID


def validate_build_id(value: Any) -> str:
    _require(isinstance(value, str) and bool(BUILD_ID_RE.fullmatch(value)), "buildId is invalid")
    return value


# --- ranking payloads (P1/P4) ----------------------------------------------


def _rows(value: Any, name: str, minimum: int, maximum: int) -> list[dict[str, Any]]:
    _require(isinstance(value, list), f"{name} must be a list")
    _require(minimum <= len(value) <= maximum, f"{name} must contain {minimum} to {maximum} rows")
    _require(all(isinstance(row, dict) for row in value), f"every {name} row must be an object")
    return value


def validate_request(value: Any) -> dict[str, Any]:
    _require(isinstance(value, dict), "request must be an object")
    _string(value.get("participantId"), "request.participantId", re.compile(r"^.{1,500}$", re.DOTALL))
    _string(value.get("algorithmId"), "request.algorithmId", re.compile(r"^.{1,160}$", re.DOTALL))
    limit = value.get("limit")
    _require(isinstance(limit, int) and not isinstance(limit, bool) and 1 <= limit <= MAX_CANDIDATES,
             f"request.limit must be an integer from 1 to {MAX_CANDIDATES}")
    if "sourceVideoId" in value and value["sourceVideoId"] is not None:
        _string(value["sourceVideoId"], "request.sourceVideoId", re.compile(r"^.{1,500}$", re.DOTALL))
    candidates = _rows(value.get("candidates"), "request.candidates", 1, MAX_CANDIDATES)
    seen: set[str] = set()
    for candidate in candidates:
        video_id = candidate.get("videoId")
        _require(isinstance(video_id, str) and 0 < len(video_id) <= 500, "every candidate needs a videoId")
        _require(video_id not in seen, "candidate videoIds must be unique")
        seen.add(video_id)
    _rows(value.get("interactions", []), "request.interactions", 0, MAX_REQUEST_INTERACTIONS)
    return value


def validate_dataset(value: Any) -> dict[str, Any]:
    _require(isinstance(value, dict), "dataset must be an object")
    _rows(value.get("videos"), "dataset.videos", 0, MAX_DATASET_VIDEOS)
    _rows(value.get("interactions"), "dataset.interactions", 0, MAX_DATASET_INTERACTIONS)
    return value


def validate_tenant_id(value: Any) -> str:
    """The researcher the work runs for (contract C19); used for per-tenant
    fairness, never as a Docker option or a label."""
    return _string(value, "tenantId")


def validate_validate_body(body: Any) -> dict[str, Any]:
    _require(isinstance(body, dict), "body must be an object")
    return {
        "tenantId": validate_tenant_id(body.get("tenantId")),
        "imageTag": validate_optional_image_tag(body.get("imageTag")),
        "baseId": validate_base_id(body.get("baseId")),
        "files": validate_files(body.get("files")),
        "dataset": validate_dataset(body.get("dataset")),
        "request": validate_request(body.get("request")),
    }


def validate_rank_body(body: Any) -> dict[str, Any]:
    _require(isinstance(body, dict), "body must be an object")
    result = {
        "tenantId": validate_tenant_id(body.get("tenantId")),
        "experimentId": _string(body.get("experimentId"), "experimentId"),
        "projectHash": _string(body.get("projectHash"), "projectHash"),
        "imageTag": validate_optional_image_tag(body.get("imageTag")),
        "baseId": validate_base_id(body.get("baseId")),
        "datasetVersion": _string(body.get("datasetVersion"), "datasetVersion"),
        "request": validate_request(body.get("request")),
        "files": None,
        "dataset": None,
    }
    has_files = body.get("files") is not None
    has_dataset = body.get("dataset") is not None
    _require(has_files == has_dataset, "files and dataset must be sent together")
    if has_files:
        result["files"] = validate_files(body["files"])
        result["dataset"] = validate_dataset(body["dataset"])
    return result


def validate_environment_body(body: Any, base_packages: Mapping[str, str]) -> dict[str, Any]:
    _require(isinstance(body, dict), "body must be an object")
    return {
        "tenantId": validate_tenant_id(body.get("tenantId")),
        "baseId": validate_base_id(body.get("baseId")),
        "requirements": validate_requirements(body.get("requirements"), base_packages),
    }


def validate_experiment_id(value: Any) -> str:
    return _string(value, "experimentId")


def finite_scores(scores: Mapping[str, Any], candidate_ids: list[str]) -> dict[str, float]:
    """Executor-side re-check of an agent's scores (the agent is untrusted)."""
    known = set(candidate_ids)
    result: dict[str, float] = {}
    for key, value in scores.items():
        if not isinstance(key, str) or key not in known:
            raise ValueError("unknown video id in scores")
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(float(value)):
            raise ValueError("non-finite score")
        result[key] = float(value)
    return result


def sorted_ranking(scores: Mapping[str, float], candidate_ids: list[str], limit: int) -> list[dict[str, Any]]:
    """Sort by score desc, ties by candidate order, truncate to ``limit``."""
    order = {video_id: index for index, video_id in enumerate(candidate_ids)}
    ranked = sorted(scores.items(), key=lambda item: (-item[1], order[item[0]]))
    return [{"videoId": video_id, "score": score} for video_id, score in ranked[:limit]]
