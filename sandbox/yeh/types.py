"""Typed shapes of the rows a project receives (documentation + IDE support).

These are :class:`typing.TypedDict` definitions: plain dicts at run time, no
validation, no conversion. The platform sends exactly these keys.
"""

from __future__ import annotations

from typing import TypedDict


class Candidate(TypedDict):
    """One video the platform asks the project to score.

    Counters are numbers; ``tags`` is a list of strings; ``publishedAt`` is an
    ISO-8601 timestamp or an empty string; ``position`` is the 1-based position
    of the candidate in the platform's input order.
    """

    videoId: str
    title: str
    description: str
    tags: list[str]
    providerId: str
    publishedAt: str
    viewCount: float
    likeCount: float
    dislikeCount: float
    commentCount: float
    position: int
    hasEngagementData: bool


class Interaction(TypedDict):
    """One imported interaction row.

    Every field is a string exactly as imported (``rating``, ``liked`` and
    ``watchTimeMs`` included); ``metadata`` is a JSON object serialized as a
    string, or an empty string. Use :func:`yeh.interaction_weight` for the
    platform's numeric interpretation of a row.
    """

    userId: str
    videoId: str
    eventType: str
    rating: str
    liked: str
    watchTimeMs: str
    createdAt: str
    metadata: str


class Dataset(TypedDict):
    """Argument of ``Recommender.fit``: every video of the experiment and every
    imported interaction."""

    videos: list[Candidate]
    interactions: list[Interaction]


class RankRequest(TypedDict, total=False):
    """Argument of ``Recommender.rank``. ``sourceVideoId`` is only present for
    related-video requests."""

    participantId: str
    algorithmId: str
    limit: int
    sourceVideoId: str
    candidates: list[Candidate]
    interactions: list[Interaction]


class Features(TypedDict):
    """Per-candidate variables computed by :func:`yeh.candidate_features` — the
    same values the platform's quick-function mode exposes as ``candidate``."""

    video_id: str
    title: str
    description: str
    tags: list[str]
    provider_id: str
    view_count: float
    like_count: float
    dislike_count: float
    comment_count: float
    engagement: float
    has_engagement_data: bool
    age_days: float
    has_publish_date: bool
    freshness: float
    popularity: float
    tag_overlap: int
    has_preference_history: bool
    seen: bool
    disliked: bool


__all__ = ["Candidate", "Interaction", "Dataset", "RankRequest", "Features"]
