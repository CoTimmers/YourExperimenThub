"""The platform's built-in pre-filters and post-filters (re-rankers).

Project arms replace the experiment's configured filters entirely; these
functions let a project apply the same built-ins itself, in the same canonical
order and with the same math as the quick-function pipeline.

Pre-filters take candidates and return the kept candidates (input order
preserved). Post-filters take an already ranked candidate list and return the
re-ordered list. ``request`` is the dict passed to ``Recommender.rank``.
"""

from __future__ import annotations

import math
import time
from typing import Any, Iterable, Mapping, Sequence

from . import _signals as s
from .features import ParticipantHistory, candidate_features, features_by_id, participant_history

PRE_FILTER_METHODS: tuple[str, ...] = (
    "exclude-seen",
    "exclude-disliked",
    "recent-content",
    "minimum-engagement",
    "preferred-tags",
)
POST_FILTER_METHODS: tuple[str, ...] = (
    "mmr-diversity",
    "novelty",
    "serendipity",
    "provider-fairness",
    "freshness",
)

RECENT_CONTENT_MAX_AGE_SECONDS = 365 * 86_400.0


def _features_for(
    request: Mapping[str, Any],
    candidates: Sequence[Mapping[str, Any]],
    features: Iterable[Mapping[str, Any]] | None,
    now: float | None,
) -> dict[str, Mapping[str, Any]]:
    if features is None:
        features = candidate_features(request, now=now)
    index = features_by_id(features)
    missing = [s.candidate_id(candidate) for candidate in candidates if s.candidate_id(candidate) not in index]
    if missing:
        # Candidates outside the precomputed feature set (e.g. the project
        # passed a subset): compute the rest with the same history.
        extra = candidate_features(
            list(candidates), request.get("interactions", []), str(request.get("participantId", "")), now=now,
        )
        for item in extra:
            index.setdefault(str(item["video_id"]), item)
    return index


# --- pre-filters -----------------------------------------------------------


def exclude_seen(request: Mapping[str, Any], candidates: Sequence[Mapping[str, Any]] | None = None, *,
                 features: Iterable[Mapping[str, Any]] | None = None, now: float | None = None) -> list[Mapping[str, Any]]:
    """Drop videos the participant already interacted with (impressions do not count)."""
    return apply_pre_filters(request, ["exclude-seen"], candidates, features=features, now=now)


def exclude_disliked(request: Mapping[str, Any], candidates: Sequence[Mapping[str, Any]] | None = None, *,
                     features: Iterable[Mapping[str, Any]] | None = None, now: float | None = None) -> list[Mapping[str, Any]]:
    """Drop videos the participant rated negatively."""
    return apply_pre_filters(request, ["exclude-disliked"], candidates, features=features, now=now)


def recent_content(request: Mapping[str, Any], candidates: Sequence[Mapping[str, Any]] | None = None, *,
                   features: Iterable[Mapping[str, Any]] | None = None, now: float | None = None) -> list[Mapping[str, Any]]:
    """Keep videos published within the last 365 days (or without a publish date)."""
    return apply_pre_filters(request, ["recent-content"], candidates, features=features, now=now)


def minimum_engagement(request: Mapping[str, Any], candidates: Sequence[Mapping[str, Any]] | None = None, *,
                       features: Iterable[Mapping[str, Any]] | None = None, now: float | None = None) -> list[Mapping[str, Any]]:
    """Keep videos with positive engagement (or without engagement data)."""
    return apply_pre_filters(request, ["minimum-engagement"], candidates, features=features, now=now)


def preferred_tags(request: Mapping[str, Any], candidates: Sequence[Mapping[str, Any]] | None = None, *,
                   features: Iterable[Mapping[str, Any]] | None = None, now: float | None = None) -> list[Mapping[str, Any]]:
    """Keep videos sharing a word with the participant's positively rated titles
    (everything is kept when the participant has no positive history)."""
    return apply_pre_filters(request, ["preferred-tags"], candidates, features=features, now=now)


def apply_pre_filters(
    request: Mapping[str, Any],
    methods: Iterable[str],
    candidates: Sequence[Mapping[str, Any]] | None = None,
    *,
    features: Iterable[Mapping[str, Any]] | None = None,
    now: float | None = None,
) -> list[Mapping[str, Any]]:
    """Apply the named built-in pre-filters in the platform's canonical order
    (regardless of the order given) and return the kept candidates."""
    selected = set(methods)
    unknown = selected - set(PRE_FILTER_METHODS)
    if unknown:
        raise ValueError(f"Unknown pre-filter method(s): {', '.join(sorted(unknown))}")
    eligible = list(request.get("candidates", []) if candidates is None else candidates)
    if not selected or not eligible:
        return eligible
    now_timestamp = time.time() if now is None else float(now)
    index = _features_for(request, eligible, features, now_timestamp)
    recent_cutoff = now_timestamp - RECENT_CONTENT_MAX_AGE_SECONDS
    for method in PRE_FILTER_METHODS:
        if method not in selected:
            continue
        kept: list[Mapping[str, Any]] = []
        for candidate in eligible:
            values = index[s.candidate_id(candidate)]
            keep = True
            if method == "exclude-seen":
                keep = not values["seen"]
            elif method == "exclude-disliked":
                keep = not values["disliked"]
            elif method == "recent-content":
                published = s.parse_time(candidate.get("publishedAt"))
                keep = published is None or published >= recent_cutoff
            elif method == "minimum-engagement":
                keep = not values["has_engagement_data"] or values["engagement"] > 0
            elif method == "preferred-tags":
                keep = not values["has_preference_history"] or values["tag_overlap"] > 0
            if keep:
                kept.append(candidate)
        eligible = kept
    return eligible


# --- post-filters (re-rankers) ---------------------------------------------


def _novelty(values: Mapping[str, Any]) -> float:
    return 1.0 / (1.0 + math.log1p(max(0.0, float(values["engagement"]))))


def _serendipity(
    candidate: Mapping[str, Any],
    history: ParticipantHistory,
    experiment_id: str,
    participant_id: str,
) -> float:
    item_tokens = s.candidate_tokens(candidate)
    preference_tokens = history.preference_tokens
    if preference_tokens and item_tokens:
        similarity = len(preference_tokens & item_tokens) / max(1, min(len(preference_tokens), len(item_tokens)))
    else:
        similarity = (s.stable_hash(f"{experiment_id}:{participant_id}:{s.candidate_id(candidate)}") % 1000) / 1000.0
    return 1.0 - similarity


def apply_post_filters(
    request: Mapping[str, Any],
    ranked: Sequence[Mapping[str, Any]],
    methods: Iterable[str],
    *,
    features: Iterable[Mapping[str, Any]] | None = None,
    now: float | None = None,
    experiment_id: str = "",
) -> list[Mapping[str, Any]]:
    """Re-rank an ordered candidate list with the named built-in post-filters,
    applied in the platform's canonical order. Lists of 0 or 1 items are
    returned unchanged. ``experiment_id`` only seeds the serendipity fallback
    for participants without positive history."""
    selected = set(methods)
    unknown = selected - set(POST_FILTER_METHODS)
    if unknown:
        raise ValueError(f"Unknown post-filter method(s): {', '.join(sorted(unknown))}")
    ranked_list = list(ranked)
    if not selected or len(ranked_list) <= 1:
        return ranked_list
    now_timestamp = time.time() if now is None else float(now)
    index = _features_for(request, ranked_list, features, now_timestamp)
    participant_id = str(request.get("participantId", ""))
    history = participant_history(request)
    tokens_by_id = {s.candidate_id(candidate): s.candidate_tokens(candidate) for candidate in ranked_list}

    for method in POST_FILTER_METHODS:
        if method not in selected:
            continue
        total = len(ranked_list)
        if method in {"novelty", "serendipity", "freshness"}:
            utilities: list[tuple[float, int, Mapping[str, Any]]] = []
            for position, candidate in enumerate(ranked_list):
                relevance = s.ranked_relevance(position, total)
                values = index[s.candidate_id(candidate)]
                if method == "novelty":
                    utility = relevance * 0.75 + _novelty(values) * 0.25
                elif method == "serendipity":
                    utility = relevance * 0.8 + _serendipity(candidate, history, experiment_id, participant_id) * 0.2
                else:
                    utility = relevance * 0.8 + float(values["freshness"]) * 0.2
                utilities.append((utility, position, candidate))
            ranked_list = [item for _, _, item in sorted(utilities, key=lambda row: (-row[0], row[1]))]
            continue
        relevance_by_id = {
            s.candidate_id(candidate): s.ranked_relevance(position, total) for position, candidate in enumerate(ranked_list)
        }
        remaining = list(ranked_list)
        selected_items: list[Mapping[str, Any]] = []
        if method == "provider-fairness":
            provider_counts: dict[str, int] = {}
            while remaining:
                best_index, best_utility = 0, -math.inf
                for position, candidate in enumerate(remaining):
                    video_id = s.candidate_id(candidate)
                    provider = index[video_id]["provider_id"] or f"item:{video_id}"
                    utility = relevance_by_id[video_id] - provider_counts.get(provider, 0) * 0.25
                    if utility > best_utility:
                        best_utility, best_index = utility, position
                chosen = remaining.pop(best_index)
                selected_items.append(chosen)
                chosen_id = s.candidate_id(chosen)
                provider = index[chosen_id]["provider_id"] or f"item:{chosen_id}"
                provider_counts[provider] = provider_counts.get(provider, 0) + 1
            ranked_list = selected_items
            continue
        # mmr-diversity
        max_similarity = {s.candidate_id(candidate): 0.0 for candidate in remaining}
        while remaining:
            best_index, best_utility = 0, -math.inf
            for position, candidate in enumerate(remaining):
                video_id = s.candidate_id(candidate)
                utility = relevance_by_id[video_id] * 0.55 - max_similarity[video_id] * 0.45
                if utility > best_utility:
                    best_utility, best_index = utility, position
            chosen = remaining.pop(best_index)
            selected_items.append(chosen)
            chosen_tokens = tokens_by_id[s.candidate_id(chosen)]
            for candidate in remaining:
                video_id = s.candidate_id(candidate)
                similarity = s.token_similarity(tokens_by_id[video_id], chosen_tokens)
                if similarity > max_similarity[video_id]:
                    max_similarity[video_id] = similarity
        ranked_list = selected_items
    return ranked_list


def mmr_diversity(request: Mapping[str, Any], ranked: Sequence[Mapping[str, Any]], **kwargs: Any) -> list[Mapping[str, Any]]:
    """Maximal-marginal-relevance re-ranking on title/description/tag tokens."""
    return apply_post_filters(request, ranked, ["mmr-diversity"], **kwargs)


def novelty(request: Mapping[str, Any], ranked: Sequence[Mapping[str, Any]], **kwargs: Any) -> list[Mapping[str, Any]]:
    """Blend rank relevance (0.75) with low-engagement novelty (0.25)."""
    return apply_post_filters(request, ranked, ["novelty"], **kwargs)


def serendipity(request: Mapping[str, Any], ranked: Sequence[Mapping[str, Any]], **kwargs: Any) -> list[Mapping[str, Any]]:
    """Blend rank relevance (0.8) with dissimilarity to the participant's history (0.2)."""
    return apply_post_filters(request, ranked, ["serendipity"], **kwargs)


def provider_fairness(request: Mapping[str, Any], ranked: Sequence[Mapping[str, Any]], **kwargs: Any) -> list[Mapping[str, Any]]:
    """Greedy re-ranking penalizing repeated providers (0.25 per prior exposure)."""
    return apply_post_filters(request, ranked, ["provider-fairness"], **kwargs)


def freshness(request: Mapping[str, Any], ranked: Sequence[Mapping[str, Any]], **kwargs: Any) -> list[Mapping[str, Any]]:
    """Blend rank relevance (0.8) with publish-date freshness (0.2)."""
    return apply_post_filters(request, ranked, ["freshness"], **kwargs)
