"""yeh — helpers for YourExperimenThub Python projects.

A project's ``recommender.py`` defines ``class Recommender`` with
``rank(self, request) -> {videoId: score}`` (and optionally ``fit(self,
dataset)``). This package is preinstalled in every sandbox image and offers:

- :func:`candidate_features` / :func:`participant_history` — the same
  per-candidate variables (engagement, freshness, popularity, tag_overlap,
  seen, disliked, …) and participant signals the quick-function mode exposes;
- :func:`interaction_weight` — the platform's numeric reading of one
  interaction row (ratings, likes, watch time, clicks);
- the built-in pre-filters (:func:`apply_pre_filters`, :func:`exclude_seen`,
  :func:`exclude_disliked`, :func:`recent_content`, :func:`minimum_engagement`,
  :func:`preferred_tags`) and post-filters (:func:`apply_post_filters`,
  :func:`mmr_diversity`, :func:`novelty`, :func:`serendipity`,
  :func:`provider_fairness`, :func:`freshness`) — project arms replace the
  experiment's configured filters, so apply the ones you want yourself;
- result helpers: :func:`scores_from_order`, :func:`scores_from_mapping`,
  :func:`score_candidates`, :func:`candidate_ids`;
- :func:`user_item_triplets` — interactions as sparse-matrix triplets.

Everything is standard-library Python; numpy/scipy/pandas/scikit-learn are
available in the base image for your own code. Row shapes: :mod:`yeh.types`.
"""

from __future__ import annotations

from ._signals import interaction_weight, normalize_interaction, parse_time, stable_hash, tokens
from .features import ParticipantHistory, candidate_features, engagement, features_by_id, participant_history
from .filters import (
    POST_FILTER_METHODS,
    PRE_FILTER_METHODS,
    apply_post_filters,
    apply_pre_filters,
    exclude_disliked,
    exclude_seen,
    freshness,
    minimum_engagement,
    mmr_diversity,
    novelty,
    preferred_tags,
    provider_fairness,
    recent_content,
    serendipity,
)
from .ranking import candidate_ids, score_candidates, scores_from_mapping, scores_from_order, user_item_triplets
from .types import Candidate, Dataset, Features, Interaction, RankRequest

__version__ = "1.0.0"

__all__ = [
    "__version__",
    # types
    "Candidate", "Interaction", "Dataset", "RankRequest", "Features",
    # signals
    "interaction_weight", "normalize_interaction", "parse_time", "stable_hash", "tokens",
    # features
    "ParticipantHistory", "candidate_features", "engagement", "features_by_id", "participant_history",
    # filters
    "PRE_FILTER_METHODS", "POST_FILTER_METHODS", "apply_pre_filters", "apply_post_filters",
    "exclude_seen", "exclude_disliked", "recent_content", "minimum_engagement", "preferred_tags",
    "mmr_diversity", "novelty", "serendipity", "provider_fairness", "freshness",
    # results
    "candidate_ids", "scores_from_order", "scores_from_mapping", "score_candidates", "user_item_triplets",
]
