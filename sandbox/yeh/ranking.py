"""Helpers for producing the ``{videoId: score}`` mapping ``rank`` must return
and for turning interactions into matrices."""

from __future__ import annotations

import math
from typing import Any, Callable, Iterable, Mapping

from . import _signals as s


def candidate_ids(request: Mapping[str, Any]) -> list[str]:
    """Candidate video ids in the platform's input order."""
    return [s.candidate_id(candidate) for candidate in request.get("candidates", [])]


def scores_from_order(ordered_ids: Iterable[Any]) -> dict[str, float]:
    """Turn an ordered sequence of video ids (or candidate dicts) into a score
    mapping whose descending order reproduces that sequence. Ids that appear
    more than once keep their first position; ids left out are excluded from
    the feed (that is how a project filters)."""
    ordered = [s.candidate_id(item) if isinstance(item, Mapping) else str(item) for item in ordered_ids]
    scores: dict[str, float] = {}
    total = len(ordered)
    for position, video_id in enumerate(ordered):
        scores.setdefault(video_id, float(total - position))
    return scores


def scores_from_mapping(scores: Mapping[Any, Any], *, default: float | None = None) -> dict[str, float]:
    """Coerce a mapping (dict, pandas Series, numpy scalars…) into the plain
    ``{str: finite float}`` form. Non-finite or non-numeric values raise unless
    ``default`` is given, in which case they are replaced by it."""
    result: dict[str, float] = {}
    for key, value in scores.items():
        video_id = str(key)
        try:
            number = float(value)
        except (TypeError, ValueError):
            number = math.nan
        if isinstance(value, bool) or not math.isfinite(number):
            if default is None:
                raise ValueError(f"Score for {video_id!r} is not a finite number: {value!r}")
            number = float(default)
        result[video_id] = number
    return result


def score_candidates(
    request: Mapping[str, Any],
    score: Callable[[Mapping[str, Any]], Any],
    *,
    keep: Callable[[Mapping[str, Any]], bool] | None = None,
) -> dict[str, float]:
    """Build the result mapping by calling ``score(candidate)`` for each
    candidate (optionally only those for which ``keep(candidate)`` is true)."""
    result: dict[str, float] = {}
    for candidate in request.get("candidates", []):
        if keep is not None and not keep(candidate):
            continue
        value = score(candidate)
        number = float(value)
        if isinstance(value, bool) or not math.isfinite(number):
            raise ValueError(f"score() returned a non-finite value for {s.candidate_id(candidate)!r}: {value!r}")
        result[s.candidate_id(candidate)] = number
    return result


def user_item_triplets(
    interactions: Iterable[Mapping[str, Any]],
    *,
    weight: Callable[[Mapping[str, Any]], float] = s.interaction_weight,
) -> tuple[list[str], list[str], list[int], list[int], list[float]]:
    """Aggregate interactions into sparse-matrix triplets.

    Returns ``(user_ids, video_ids, rows, cols, values)`` where ``rows[k]`` /
    ``cols[k]`` index into ``user_ids`` / ``video_ids`` and ``values[k]`` is the
    summed ``weight`` of that (user, video) pair. Feed it to
    ``scipy.sparse.coo_matrix((values, (rows, cols)))`` or a dense numpy array.
    Rows without a user id or video id are skipped; a zero-weight pair is kept
    (explicit zero) so exposure can be told from absence.
    """
    user_index: dict[str, int] = {}
    video_index: dict[str, int] = {}
    totals: dict[tuple[int, int], float] = {}
    for row in interactions:
        if not isinstance(row, Mapping):
            continue
        user_id = s.interaction_user_id(row)
        video_id = str(row.get("videoId", ""))
        if not user_id or not video_id:
            continue
        user = user_index.setdefault(user_id, len(user_index))
        video = video_index.setdefault(video_id, len(video_index))
        totals[(user, video)] = totals.get((user, video), 0.0) + float(weight(row))
    keys = sorted(totals)
    return (
        list(user_index),
        list(video_index),
        [key[0] for key in keys],
        [key[1] for key in keys],
        [totals[key] for key in keys],
    )
