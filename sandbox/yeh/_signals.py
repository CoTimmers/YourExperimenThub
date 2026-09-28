"""Internal port of the platform's signal math (recommender/research_pipeline.py).

Kept numerically identical to the quick-function pipeline so a project that
reuses these helpers sees the same ``weight``, ``engagement``, ``freshness``,
``popularity`` and token similarity values as the built-in algorithms.
Standard library only.
"""

from __future__ import annotations

from datetime import datetime
import json
import math
import re
from typing import Any, Mapping

TOKEN_RE = re.compile(r"[a-z0-9]+")


def number(value: Any, default: float = 0.0) -> float:
    if isinstance(value, bool):
        return default
    try:
        result = float(value)
    except (TypeError, ValueError):
        return default
    return result if math.isfinite(result) else default


def nonnegative(value: Any) -> float:
    return max(0.0, number(value))


def parse_metadata(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    if not isinstance(value, str) or not value:
        return {}
    try:
        parsed = json.loads(value)
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def scalar_weight(value: Any) -> float:
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)) and math.isfinite(float(value)):
        return float(value)
    if not isinstance(value, str):
        return 0.0
    try:
        parsed = float(value)
        if math.isfinite(parsed):
            return parsed
    except ValueError:
        pass
    normalized = re.sub(r"[^a-z0-9]+", "", value.strip().lower())
    if normalized in {"true", "yes", "like", "liked", "positive", "relevant", "clicked", "selected"}:
        return 1.0
    if normalized in {"false", "no", "dislike", "disliked", "negative", "irrelevant"}:
        return -1.0
    return 0.0


def interaction_weight(row: Mapping[str, Any]) -> float:
    """The platform's numeric weight of one interaction row (positive = the
    participant liked/watched/clicked it, negative = disliked)."""
    weight = number(row.get("rating"))
    liked = str(row.get("liked", "")).strip().lower()
    if liked in {"true", "like", "1", "yes"}:
        weight += 4.0
    elif liked in {"false", "dislike", "-1", "no"}:
        weight -= 3.0
    watch_time = number(row.get("watchTimeMs"))
    if watch_time > 0:
        weight += min(5.0, watch_time / 30_000.0)
    event_type = re.sub(r"[^a-z0-9]+", "", str(row.get("eventType", "")).lower())
    extra = parse_metadata(row.get("metadata"))
    if weight == 0 and "feedbackValue" in extra:
        weight += scalar_weight(extra["feedbackValue"])
    if "clicked" in extra:
        weight += max(0.0, scalar_weight(extra["clicked"]))
    if event_type in {"click", "recommendationchoice"} and weight == 0:
        weight += 1.0
    return weight


def normalized_event_type(row: Mapping[str, Any]) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(row.get("eventType", "")).lower())


def interaction_user_id(row: Mapping[str, Any]) -> str:
    return str(row.get("userId", row.get("participantId", "")))


def normalize_interaction(row: Mapping[str, Any], weight: float | None = None) -> dict[str, Any]:
    """Bounded snake_case view of an interaction (what quick functions receive
    as ``context["interactions"]`` rows)."""
    return {
        "video_id": str(row.get("videoId", "")),
        "user_id": interaction_user_id(row),
        "event_type": str(row.get("eventType", "")),
        "weight": interaction_weight(row) if weight is None else weight,
        "watch_time_ms": number(row.get("watchTimeMs")),
        "rating": number(row.get("rating")),
        "created_at": str(row.get("createdAt", "")),
    }


def tokens(value: Any) -> set[str]:
    if isinstance(value, list):
        value = " ".join(str(item) for item in value)
    return set(TOKEN_RE.findall(str(value or "").lower()))


def candidate_tokens(candidate: Mapping[str, Any]) -> set[str]:
    raw_tags = candidate.get("tags", [])
    tag_text = " ".join(str(tag) for tag in raw_tags if isinstance(tag, str)) if isinstance(raw_tags, list) else ""
    return tokens(f"{candidate.get('title', '')} {candidate.get('description', '')} {tag_text}")


def token_similarity(left: set[str], right: set[str]) -> float:
    if not left or not right:
        return 0.0
    union = left | right
    return len(left & right) / len(union) if union else 0.0


def stable_hash(value: str) -> int:
    """32-bit FNV-1a; deterministic across processes (unlike ``hash``)."""
    result = 2166136261
    for byte in value.encode("utf-8"):
        result ^= byte
        result = (result * 16777619) & 0xFFFFFFFF
    return result


def parse_time(value: Any) -> float | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except (ValueError, OverflowError):
        return None


def age_and_freshness(value: Any, now_timestamp: float) -> tuple[float, bool, float]:
    published = parse_time(value)
    if published is None:
        return 0.0, False, 0.0
    age_days = max(0.0, (now_timestamp - published) / 86_400.0)
    return age_days, True, 1.0 / (1.0 + age_days / 30.0)


def ranked_relevance(index: int, total: int) -> float:
    return 1.0 if total <= 1 else 1.0 - index / (total - 1)


def candidate_id(candidate: Mapping[str, Any]) -> str:
    video_id = candidate.get("videoId", candidate.get("id", ""))
    return video_id if isinstance(video_id, str) else str(video_id)
