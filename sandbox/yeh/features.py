"""Per-candidate features and participant history, identical to the values the
platform's quick-function mode exposes (``candidate`` / ``context``)."""

from __future__ import annotations

from dataclasses import dataclass, field
import math
import time
from typing import Any, Iterable, Mapping, Sequence

from . import _signals as s


@dataclass(frozen=True)
class ParticipantHistory:
    """What the interactions say about one participant.

    ``seen``: videos the participant interacted with in any way except
    impressions/unavailable events; ``positive``: videos with a positive
    weight; ``disliked``: videos with a negative weight; ``preference_tokens``:
    word tokens of the titles of positively rated videos (drives
    ``tag_overlap``); ``popularity``: summed interaction weight per video over
    ALL users; ``positive_users_by_video``: users with a positive interaction
    per video (collaborative signals).
    """

    participant_id: str
    seen: frozenset[str]
    positive: frozenset[str]
    disliked: frozenset[str]
    interaction_count: int
    positive_interaction_count: int
    preference_tokens: frozenset[str]
    popularity: dict[str, float] = field(default_factory=dict)
    positive_users_by_video: dict[str, frozenset[str]] = field(default_factory=dict)

    @property
    def has_preference_history(self) -> bool:
        return bool(self.preference_tokens)


def _request_parts(
    request_or_candidates: Mapping[str, Any] | Sequence[Mapping[str, Any]],
    interactions: Iterable[Mapping[str, Any]] | None,
    participant_id: str | None,
) -> tuple[list[Mapping[str, Any]], list[Mapping[str, Any]], str]:
    if isinstance(request_or_candidates, Mapping):
        request = request_or_candidates
        candidates = list(request.get("candidates", []))
        interaction_rows = list(request.get("interactions", [])) if interactions is None else list(interactions)
        participant = str(request.get("participantId", "")) if participant_id is None else participant_id
        return candidates, interaction_rows, participant
    candidates = list(request_or_candidates)
    interaction_rows = list(interactions or [])
    return candidates, interaction_rows, participant_id or ""


def participant_history(
    request_or_interactions: Mapping[str, Any] | Iterable[Mapping[str, Any]],
    participant_id: str | None = None,
    *,
    candidates: Iterable[Mapping[str, Any]] | None = None,
) -> ParticipantHistory:
    """Summarize interactions for one participant.

    Pass the whole ``request`` (``participantId``, ``interactions`` and
    ``candidates`` are read from it) or an iterable of interaction rows plus
    ``participant_id``. ``candidates`` (when known) contribute their titles to
    the preference tokens of positively rated videos, as the platform does.
    """
    if isinstance(request_or_interactions, Mapping):
        rows = list(request_or_interactions.get("interactions", []))
        participant = str(request_or_interactions.get("participantId", "")) if participant_id is None else participant_id
        if candidates is None:
            candidates = request_or_interactions.get("candidates", [])
    else:
        rows = list(request_or_interactions)
        participant = participant_id or ""
    popularity: dict[str, float] = {}
    positive_users: dict[str, set[str]] = {}
    seen: set[str] = set()
    disliked: set[str] = set()
    positive: set[str] = set()
    interaction_count = 0
    positive_count = 0
    history_titles: list[str] = []
    for row in rows:
        if not isinstance(row, Mapping):
            continue
        video_id = str(row.get("videoId", ""))
        user_id = s.interaction_user_id(row)
        weight = s.interaction_weight(row)
        popularity[video_id] = popularity.get(video_id, 0.0) + weight
        if weight > 0 and video_id and user_id:
            positive_users.setdefault(video_id, set()).add(user_id)
        if user_id != participant or not video_id:
            continue
        interaction_count += 1
        if s.normalized_event_type(row) not in {"impression", "videounavailable"}:
            seen.add(video_id)
        if weight > 0:
            positive_count += 1
            positive.add(video_id)
            metadata = s.parse_metadata(row.get("metadata"))
            if isinstance(metadata.get("title"), str):
                history_titles.append(metadata["title"])
        elif weight < 0:
            disliked.add(video_id)
    title_by_id = {
        s.candidate_id(candidate): str(candidate.get("title", ""))
        for candidate in (candidates or [])
        if isinstance(candidate, Mapping)
    }
    history_titles.extend(title_by_id.get(video_id, "") for video_id in positive)
    return ParticipantHistory(
        participant_id=participant,
        seen=frozenset(seen),
        positive=frozenset(positive),
        disliked=frozenset(disliked),
        interaction_count=interaction_count,
        positive_interaction_count=positive_count,
        preference_tokens=frozenset(s.tokens(" ".join(history_titles))),
        popularity=popularity,
        positive_users_by_video={key: frozenset(value) for key, value in positive_users.items()},
    )


def engagement(candidate: Mapping[str, Any], popularity: Mapping[str, float] | None = None) -> float:
    """views + 4 x likes + 2 x comments + max(0, summed interaction weight)."""
    popularity = popularity or {}
    return (
        s.nonnegative(candidate.get("viewCount"))
        + 4.0 * s.nonnegative(candidate.get("likeCount"))
        + 2.0 * s.nonnegative(candidate.get("commentCount"))
        + max(0.0, popularity.get(s.candidate_id(candidate), 0.0))
    )


def candidate_features(
    request_or_candidates: Mapping[str, Any] | Sequence[Mapping[str, Any]],
    interactions: Iterable[Mapping[str, Any]] | None = None,
    participant_id: str | None = None,
    *,
    now: float | None = None,
    history: ParticipantHistory | None = None,
) -> list[dict[str, Any]]:
    """Compute the platform's per-candidate variables for every candidate, in
    input order (see :class:`yeh.types.Features` for the keys).

    Pass the ``request`` dict, or an explicit candidate list with
    ``interactions`` and ``participant_id``. ``now`` (seconds since the epoch)
    fixes the reference time for ``age_days``/``freshness``.
    """
    candidates, rows, participant = _request_parts(request_or_candidates, interactions, participant_id)
    if history is None:
        history = participant_history(rows, participant, candidates=candidates)
    now_timestamp = time.time() if now is None else float(now)
    engagements = [engagement(candidate, history.popularity) for candidate in candidates]
    maximum_engagement = max(engagements + [0.0])
    features: list[dict[str, Any]] = []
    for candidate, item_engagement in zip(candidates, engagements):
        video_id = s.candidate_id(candidate)
        age_days, has_publish_date, freshness = s.age_and_freshness(candidate.get("publishedAt"), now_timestamp)
        item_tokens = s.candidate_tokens(candidate)
        popularity_score = (
            math.log1p(item_engagement) / math.log1p(maximum_engagement) if maximum_engagement > 0 else 0.0
        )
        raw_tags = candidate.get("tags", [])
        features.append({
            "video_id": video_id,
            "title": str(candidate.get("title", "")),
            "description": str(candidate.get("description", "")),
            "tags": [str(tag) for tag in raw_tags] if isinstance(raw_tags, list) else [],
            "provider_id": str(candidate.get("channelId", candidate.get("providerId", ""))),
            "view_count": s.nonnegative(candidate.get("viewCount")),
            "like_count": s.nonnegative(candidate.get("likeCount")),
            "dislike_count": s.nonnegative(candidate.get("dislikeCount")),
            "comment_count": s.nonnegative(candidate.get("commentCount")),
            "engagement": item_engagement,
            "has_engagement_data": bool(candidate.get("hasEngagementData", False)),
            "age_days": age_days,
            "has_publish_date": has_publish_date,
            "freshness": freshness,
            "popularity": popularity_score,
            "tag_overlap": len(history.preference_tokens & item_tokens),
            "has_preference_history": history.has_preference_history,
            "seen": video_id in history.seen,
            "disliked": video_id in history.disliked,
        })
    return features


def features_by_id(features: Iterable[Mapping[str, Any]]) -> dict[str, Mapping[str, Any]]:
    """Index a feature list by ``video_id``."""
    return {str(item["video_id"]): item for item in features}
