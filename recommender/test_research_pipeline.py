from __future__ import annotations

import math
import os
import time
import unittest
from unittest.mock import patch

import research_pipeline
from research_pipeline import (
    CUSTOM_FILTER_WALL_SECONDS,
    CUSTOM_PIPELINE_WALL_SECONDS,
    DATASET_CACHE,
    DatasetCache,
    DatasetColdError,
    FilterBatchResult,
    PreparedDataset,
    RequestValidationError,
    rank_experiment,
    validate_filter_request,
)


PRE_SOURCE = '''def pre_filter(candidate, context):
    """Keep useful, unseen candidates."""
    return not candidate["seen"] and candidate["view_count"] >= 100
'''

POST_SOURCE = '''def post_filter(candidate, context):
    return candidate["base_score"] + 2 * candidate["freshness"]
'''

ALGORITHM_SOURCE = '''def score_candidate(candidate, context):
    """Prefer lower-view candidates for this test arm."""
    return -candidate["view_count"]
'''

# --- Sandbox language v2 acceptance sources (spec: researcher-python-v2) ---

NUMPY_DOT_VALIDATE_SOURCE = '''import numpy as np

def score_candidate(candidate, context):
    left = np.array(candidate["left"])
    right = np.array(candidate["right"])
    return float(np.dot(left, right))
'''

NUMPY_WEIGHTED_ALGORITHM_SOURCE = '''import numpy as np

WEIGHTS = np.array([-1.0, 0.5])

def score_candidate(candidate, context):
    features = np.array([candidate["view_count"], candidate["like_count"]])
    return float(np.dot(WEIGHTS, features))
'''

MODULE_CACHE_SOURCE = '''CACHE = {"calls": 0, "builds": 0}

def build_model():
    CACHE["builds"] = CACHE["builds"] + 1
    return {"ready": True}

def score_candidate(candidate, context):
    CACHE["calls"] = CACHE["calls"] + 1
    if "model" not in CACHE:
        CACHE["model"] = build_model()
    return CACHE["calls"] * 10.0 + CACHE["builds"]
'''

LANGUAGE_FEATURES_SOURCE = '''import math

BASE: float = 2.0

def scaled(value, factor=BASE):
    return value * factor

def positive_total(values):
    total = 0.0
    for item in values:
        if item < 0:
            continue
        total = total + item
    return total

def score_candidate(candidate, context):
    values = candidate["values"]
    squares = [item * item for item in values]
    labels = {f"v{index}" for index, item in enumerate(values)}
    try:
        ratio = positive_total(values) / candidate["divisor"]
    except ZeroDivisionError:
        ratio = -1.0
    if (bonus := len(labels)) > 0:
        ratio = ratio + bonus * 0.0
    return scaled(positive_total(squares)) + ratio + math.floor(0.5)
'''

ANNOTATED_SOURCE = '''LIMIT: float = 250.0

def clip(value: float, ceiling: float = LIMIT) -> float:
    return min(value, ceiling)

def score_candidate(candidate: dict, context: dict) -> float:
    score: float = float(candidate["view_count"])
    return clip(score)
'''

COLLABORATIVE_SOURCE = '''MODEL = {}

def liked_users_by_video(interactions):
    liked = {}
    for row in interactions:
        if row["weight"] > 0:
            users = liked.setdefault(row["video_id"], set())
            users.add(row["user_id"])
    return liked

def neighbour_users(liked, participant):
    neighbours = set()
    for video, users in liked.items():
        if participant in users:
            for user in users:
                if user != participant:
                    neighbours.add(user)
    return neighbours

def score_candidate(candidate, context):
    if "liked" not in MODEL:
        MODEL["liked"] = liked_users_by_video(context["interactions"])
        MODEL["neighbours"] = neighbour_users(MODEL["liked"], context["participant_id"])
    users = MODEL["liked"].get(candidate["video_id"], set())
    return len(users & MODEL["neighbours"]) * 100.0 + candidate["popularity"]
'''

CANDIDATES_CONTEXT_SOURCE = '''def score_candidate(candidate, context):
    total = 0.0
    for row in context["candidates"]:
        if row["video_id"] == candidate["video_id"]:
            total = row["view_count"]
    return -total
'''


def candidate(video_id: str, *, views: int, position: int, provider: str = "provider", published: str = ""):
    return {
        "videoId": video_id,
        "title": video_id,
        "description": "",
        "tags": ["science"] if video_id != "cooking" else ["cooking"],
        "channelId": provider,
        "publishedAt": published,
        "viewCount": views,
        "likeCount": 0,
        "dislikeCount": 0,
        "commentCount": 0,
        "position": position,
        "hasEngagementData": True,
    }


def liked_interaction(user_id: str, video_id: str):
    return {
        "userId": user_id,
        "videoId": video_id,
        "eventType": "feedback",
        "rating": "0",
        "liked": "true",
        "watchTimeMs": "0",
        "createdAt": "",
        "metadata": "",
    }


def request(**overrides):
    """A ranking payload; ``interactions=`` is sent as an uncached dataset
    (``datasetPartial``) so every test sees exactly the rows it passes."""
    interactions = overrides.pop("interactions", [])
    base = {
        "tenantId": "researcher-a",
        "experimentId": "experiment",
        "participantId": "participant",
        "algorithmId": "popularity",
        "limit": 10,
        "preFilterMethods": [],
        "postFilterMethods": [],
        "customPreFilter": None,
        "customAlgorithm": None,
        "customPostFilter": None,
        "candidates": [
            candidate("large", views=10_000, position=1),
            candidate("small", views=10, position=2),
            candidate("middle", views=1_000, position=3),
        ],
        "datasetKey": "test-dataset",
        "datasetInteractions": interactions,
        "datasetPartial": True,
        "ownInteractions": [],
    }
    base.update(overrides)
    return base


class FilterValidationTests(unittest.TestCase):
    def test_validates_internal_samples_when_caller_sends_none(self):
        result = validate_filter_request({"stage": "pre", "source": PRE_SOURCE, "samples": []})
        self.assertTrue(result["valid"])
        self.assertEqual(len(result["results"]), 3)

    def test_requires_exact_function_signature(self):
        result = validate_filter_request({
            "stage": "pre",
            "source": "def keep(candidate):\n    return True\n",
            "samples": [],
        })
        self.assertFalse(result["valid"])
        self.assertIn("pre_filter(candidate, context)", result["error"])

    def test_accepts_attribute_access_and_loops_lifted_in_v2(self):
        # Non-allowlisted imports and runaway loops moved to the security
        # corpus (test_sandbox_security.py); read attributes and bounded
        # loops are part of the supported language now.
        source = '''def pre_filter(candidate, context):
    total = 0
    for tag in candidate["tags"]:
        total = total + len(tag)
    return bool(candidate.get("seen") is not True and total >= 0)
'''
        result = validate_filter_request({"stage": "pre", "source": source, "samples": []})
        self.assertTrue(result["valid"], result.get("error"))
        self.assertEqual(len(result["results"]), 3)

    def test_type_annotations_are_tolerated_and_inert(self):
        result = validate_filter_request({"stage": "algorithm", "source": ANNOTATED_SOURCE, "samples": []})
        self.assertTrue(result["valid"], result.get("error"))
        self.assertEqual(len(result["results"]), 3)

    def test_entry_signature_still_rejects_defaults_and_variadics(self):
        sources = [
            "def pre_filter(candidate, context=None):\n    return True\n",
            "def pre_filter(candidate, context, extra):\n    return True\n",
            "def pre_filter(*rows, **options):\n    return True\n",
        ]
        for source in sources:
            with self.subTest(source=source):
                result = validate_filter_request({"stage": "pre", "source": source, "samples": []})
                self.assertFalse(result["valid"])
                self.assertIn("pre_filter(candidate, context)", result["error"])

    def test_numpy_dot_product_scores_are_exact_through_validation(self):
        samples = [
            {"id": "mixed", "candidate": {"left": [1.5, 2.0, -3.0], "right": [4.0, 0.5, 2.0]}, "context": {}},
            {"id": "plain", "candidate": {"left": [2.0, 3.0], "right": [5.0, 7.0]}, "context": {}},
        ]
        result = validate_filter_request({
            "stage": "algorithm",
            "source": NUMPY_DOT_VALIDATE_SOURCE,
            "samples": samples,
        })
        self.assertTrue(result["valid"], result.get("error"))
        self.assertEqual([row["value"] for row in result["results"]], [1.0, 31.0])

    def test_module_level_cache_is_reused_across_candidates(self):
        # calls increments per candidate while builds must stay at one; the
        # score encodes both, so a sandbox that re-executed the module per
        # candidate would return [11.0, 11.0, 11.0] instead.
        samples = [{"id": f"row-{index}", "candidate": {}, "context": {}} for index in range(3)]
        result = validate_filter_request({
            "stage": "algorithm",
            "source": MODULE_CACHE_SOURCE,
            "samples": samples,
        })
        self.assertTrue(result["valid"], result.get("error"))
        self.assertEqual([row["value"] for row in result["results"]], [11.0, 21.0, 31.0])

    def test_helpers_loops_comprehensions_fstrings_walrus_and_try_except(self):
        samples = [
            {"id": "guarded", "candidate": {"values": [1.0, 2.0, -3.0], "divisor": 0}, "context": {}},
            {"id": "scaled", "candidate": {"values": [1.0, 2.0, -3.0], "divisor": 2}, "context": {}},
        ]
        result = validate_filter_request({
            "stage": "algorithm",
            "source": LANGUAGE_FEATURES_SOURCE,
            "samples": samples,
        })
        self.assertTrue(result["valid"], result.get("error"))
        self.assertEqual([row["value"] for row in result["results"]], [27.0, 29.5])

    def test_numpy_scalar_bool_pre_filter_is_valid(self):
        # A pre_filter that returns a numpy boolean scalar (x > np.float64(10))
        # is accepted the same as a Python bool.
        source = (
            "import numpy as np\n"
            "\n"
            "def pre_filter(candidate, context):\n"
            '    return candidate["view_count"] > np.float64(10)\n'
        )
        samples = [
            {"id": "high", "candidate": {"view_count": 50}, "context": {}},
            {"id": "low", "candidate": {"view_count": 5}, "context": {}},
        ]
        result = validate_filter_request({"stage": "pre", "source": source, "samples": samples})
        self.assertTrue(result["valid"], result.get("error"))
        self.assertEqual([row["value"] for row in result["results"]], [True, False])
        for row in result["results"]:
            self.assertIsInstance(row["value"], bool)

    def test_numpy_scalar_number_returns_are_valid(self):
        # score_candidate returning a numpy integer/floating scalar is accepted
        # (numbers.Real) and coerced to a finite Python float.
        samples = [{"id": "one", "candidate": {"view_count": 50}, "context": {}}]
        for cast in ("np.int64", "np.float64"):
            with self.subTest(cast=cast):
                source = (
                    "import numpy as np\n"
                    "\n"
                    "def score_candidate(candidate, context):\n"
                    f'    return {cast}(candidate["view_count"])\n'
                )
                result = validate_filter_request({"stage": "algorithm", "source": source, "samples": samples})
                self.assertTrue(result["valid"], result.get("error"))
                value = result["results"][0]["value"]
                self.assertNotIsInstance(value, bool)
                self.assertIsInstance(value, (int, float))
                self.assertEqual(value, 50.0)
                self.assertTrue(math.isfinite(value))

    def test_deeply_nested_but_bounded_source_is_a_clean_rejection(self):
        # Hundreds of nested parentheses parse to a tiny AST (grouping adds no
        # nodes), so the node/depth caps never see them -- CPython's own parser
        # rejects the source first.  The pipeline must surface that as a clean
        # valid:false rather than a 500 / unhandled crash.
        depth = 300
        source = (
            "def pre_filter(candidate, context):\n"
            "    value = " + "(" * depth + "1" + ")" * depth + "\n"
            "    return True\n"
        )
        result = validate_filter_request({"stage": "pre", "source": source, "samples": []})
        self.assertFalse(result["valid"])
        self.assertTrue(result.get("error"))
        self.assertIn("nested", result["error"].lower())

    def test_rejects_wrong_result_type_and_non_finite_score(self):
        wrong_pre = validate_filter_request({
            "stage": "pre",
            "source": "def pre_filter(candidate, context):\n    return 1\n",
            "samples": [],
        })
        wrong_post = validate_filter_request({
            "stage": "post",
            "source": "def post_filter(candidate, context):\n    return 1 / 0\n",
            "samples": [],
        })
        self.assertFalse(wrong_pre["valid"])
        self.assertIn("True or False", wrong_pre["error"])
        self.assertFalse(wrong_post["valid"])
        self.assertIn("ZeroDivisionError", wrong_post["error"])

    def test_validates_custom_algorithm_scores_and_exact_signature(self):
        valid = validate_filter_request({"stage": "algorithm", "source": ALGORITHM_SOURCE, "samples": []})
        wrong_signature = validate_filter_request({
            "stage": "algorithm",
            "source": "def rank(candidate, context):\n    return 1\n",
            "samples": [],
        })
        wrong_type = validate_filter_request({
            "stage": "algorithm",
            "source": "def score_candidate(candidate, context):\n    return True\n",
            "samples": [],
        })
        self.assertTrue(valid["valid"])
        self.assertEqual(len(valid["results"]), 3)
        self.assertFalse(wrong_signature["valid"])
        self.assertIn("score_candidate(candidate, context)", wrong_signature["error"])
        self.assertFalse(wrong_type["valid"])
        self.assertIn("must return a number", wrong_type["error"])


class ExperimentPipelineTests(unittest.TestCase):
    def test_returns_finite_final_scores_in_rank_order(self):
        result = rank_experiment(request(postFilterMethods=[
            "mmr-diversity",
            "novelty",
            "serendipity",
            "provider-fairness",
            "freshness",
        ]))
        scores = [item["score"] for item in result["items"]]
        self.assertTrue(all(math.isfinite(score) for score in scores))
        self.assertEqual(scores, sorted(scores, reverse=True))

    def test_custom_components_share_one_decreasing_request_budget(self):
        observed_timeouts: list[float] = []

        def evaluate(stage, _source, rows, *, timeout_seconds=None):
            self.assertIsNotNone(timeout_seconds)
            observed_timeouts.append(float(timeout_seconds))
            time.sleep(0.01)
            value = True if stage == "pre" else 1.0
            return FilterBatchResult([{"value": value} for _ in rows])

        with patch("research_pipeline.evaluate_filter_batch", side_effect=evaluate):
            rank_experiment(request(
                algorithmId="custom-arm",
                customPreFilter={"name": "pre", "source": PRE_SOURCE},
                customAlgorithm={"name": "custom-arm", "source": ALGORITHM_SOURCE},
                customPostFilter={"name": "post", "source": POST_SOURCE},
            ))

        self.assertEqual(len(observed_timeouts), 3)
        self.assertLessEqual(observed_timeouts[0], CUSTOM_PIPELINE_WALL_SECONDS)
        self.assertGreater(observed_timeouts[0], observed_timeouts[1])
        self.assertGreater(observed_timeouts[1], observed_timeouts[2])

    def test_runs_custom_algorithm_between_pre_and_post_stages(self):
        result = rank_experiment(request(
            algorithmId="my-discovery-arm",
            customAlgorithm={"name": "my-discovery-arm", "source": ALGORITHM_SOURCE},
        ))
        self.assertEqual([item["videoId"] for item in result["items"]], ["small", "middle", "large"])

    def test_custom_algorithm_ties_preserve_candidate_order(self):
        result = rank_experiment(request(
            algorithmId="constant-arm",
            customAlgorithm={
                "name": "constant-arm",
                "source": "def score_candidate(candidate, context):\n    return 1\n",
            },
        ))
        self.assertEqual([item["videoId"] for item in result["items"]], ["large", "small", "middle"])

    def test_numpy_weighted_algorithm_scores_exactly_through_rank(self):
        result = rank_experiment(request(
            algorithmId="numpy-arm",
            customAlgorithm={"name": "numpy-arm", "source": NUMPY_WEIGHTED_ALGORITHM_SOURCE},
        ))
        self.assertEqual([item["videoId"] for item in result["items"]], ["small", "middle", "large"])
        self.assertEqual([item["score"] for item in result["items"]], [-10.0, -1000.0, -10000.0])
        self.assertNotIn("warnings", result)

    def test_interactions_context_drives_collaborative_ordering(self):
        # peer shares the participant's taste (both liked "seed") and also
        # liked "target", so a user-based CF score must place the low-view
        # "target" first; the popularity fail-safe would rank "alpha" first.
        candidates = [
            candidate("alpha", views=10_000, position=1),
            candidate("target", views=10, position=2),
            candidate("gamma", views=1_000, position=3),
        ]
        interactions = [
            liked_interaction("participant", "seed"),
            liked_interaction("peer", "seed"),
            liked_interaction("peer", "target"),
            liked_interaction("lurker", "alpha"),
        ]
        result = rank_experiment(request(
            algorithmId="cf-arm",
            candidates=candidates,
            interactions=interactions,
            customAlgorithm={"name": "cf-arm", "source": COLLABORATIVE_SOURCE},
        ))
        self.assertEqual(result["items"][0]["videoId"], "target")
        self.assertNotIn("warnings", result)

    def test_appending_to_interactions_tuple_is_contained_per_row(self):
        # context["interactions"] is exposed as a TUPLE so one candidate's
        # evaluation cannot append to the shared pool and poison a later
        # candidate's ranking.  The append raises AttributeError, which is
        # caught per candidate and falls back to the popularity score -- no
        # cross-row corruption and no crash.
        source = '''def score_candidate(candidate, context):
    context["interactions"].append({"weight": 999})
    return candidate["view_count"]
'''
        result = rank_experiment(request(
            algorithmId="mutate-arm",
            interactions=[liked_interaction("participant", "seed")],
            customAlgorithm={"name": "mutate-arm", "source": source},
        ))
        # Every candidate hit the same contained AttributeError and fell back
        # to popularity order (large > middle > small by engagement).
        self.assertEqual([item["videoId"] for item in result["items"]], ["large", "middle", "small"])
        warning = result["warnings"][0]
        self.assertIn("popularity fail-safe", warning)
        self.assertIn("tuple", warning)

    def test_candidates_context_exposes_the_batch_variable_rows(self):
        result = rank_experiment(request(
            algorithmId="mirror-arm",
            customAlgorithm={"name": "mirror-arm", "source": CANDIDATES_CONTEXT_SOURCE},
        ))
        self.assertEqual([item["videoId"] for item in result["items"]], ["small", "middle", "large"])
        self.assertNotIn("warnings", result)

    def test_numpy_custom_algorithm_handles_full_candidate_load(self):
        candidates = [
            candidate(
                f"video-{index}",
                views=50_000 - index,
                position=index + 1,
                provider=f"provider-{index % 13}",
                published="2026-01-01T00:00:00Z",
            )
            for index in range(500)
        ]
        interactions = [
            {
                "userId": f"user-{index % 200}",
                "videoId": f"video-{index % 500}",
                "eventType": "feedback",
                "rating": "1",
                "liked": "true",
                "watchTimeMs": "0",
                "createdAt": "",
                "metadata": "",
            }
            for index in range(2_000)
        ]
        started_at = time.perf_counter()
        result = rank_experiment(request(
            algorithmId="numpy-arm",
            candidates=candidates,
            interactions=interactions,
            limit=500,
            customAlgorithm={"name": "numpy-arm", "source": NUMPY_WEIGHTED_ALGORITHM_SOURCE},
        ))
        elapsed = time.perf_counter() - started_at

        self.assertEqual(len(result["items"]), 500)
        self.assertEqual(result["items"][0]["videoId"], "video-499")
        self.assertNotIn("warnings", result)
        # Generous ceiling: absorbs the child-process spawn and the numpy
        # import on slow CI while still catching a sandbox that re-imports
        # or re-executes the module once per candidate.
        self.assertLess(elapsed, 12.0)

    def test_custom_algorithm_candidate_error_uses_popularity_fail_safe(self):
        source = '''def score_candidate(candidate, context):
    return 0.1 / candidate["comment_count"]
'''
        candidates = [
            {**candidate("popular-error", views=10_000, position=1), "commentCount": 0},
            {**candidate("valid", views=10, position=2), "commentCount": 1},
        ]
        result = rank_experiment(request(
            algorithmId="ratio-arm",
            candidates=candidates,
            customAlgorithm={"name": "ratio-arm", "source": source},
        ))
        self.assertEqual(result["items"][0]["videoId"], "popular-error")
        self.assertIn("popularity fail-safe", result["warnings"][0])

    def test_rejects_unknown_algorithm_without_stored_python(self):
        with self.assertRaises(RequestValidationError):
            rank_experiment(request(algorithmId="unknown-arm"))

    def test_runs_custom_pre_filter_after_built_ins(self):
        result = rank_experiment(request(customPreFilter={"name": "quality", "source": PRE_SOURCE}))
        self.assertEqual([item["videoId"] for item in result["items"]], ["large", "middle"])

    def test_pre_runtime_error_keeps_only_the_failed_candidate(self):
        source = '''def pre_filter(candidate, context):
    return candidate["view_count"] / candidate["comment_count"] > 100
'''
        candidates = [
            {**candidate("zero", views=5, position=1), "commentCount": 0},
            {**candidate("remove", views=5, position=2), "commentCount": 1},
        ]
        result = rank_experiment(request(candidates=candidates, customPreFilter={"name": "ratio", "source": source}))
        self.assertEqual([item["videoId"] for item in result["items"]], ["zero"])
        self.assertIn("were kept", result["warnings"][0])

    def test_post_runtime_error_preserves_prior_candidate_score(self):
        source = '''def post_filter(candidate, context):
    return candidate["base_score"] + 1 / candidate["comment_count"]
'''
        candidates = [
            {**candidate("first", views=1000, position=1), "commentCount": 0},
            {**candidate("second", views=10, position=2), "commentCount": 10},
        ]
        result = rank_experiment(request(candidates=candidates, customPostFilter={"name": "ratio", "source": source}))
        self.assertEqual([item["videoId"] for item in result["items"]], ["first", "second"])
        self.assertIn("prior ranking scores", result["warnings"][0])

    def test_composes_selected_post_filters_in_canonical_order_then_custom(self):
        fresh = "2099-01-01T00:00:00Z"
        old = "2000-01-01T00:00:00Z"
        candidates = [
            candidate("popular-old", views=100_000, position=1, provider="A", published=old),
            candidate("fresh", views=10, position=2, provider="B", published=fresh),
            candidate("repeat", views=90_000, position=3, provider="A", published=old),
        ]
        result = rank_experiment(request(
            candidates=candidates,
            postFilterMethods=["freshness", "provider-fairness", "novelty", "serendipity", "mmr-diversity"],
            customPostFilter={"name": "fresh last", "source": "def post_filter(candidate, context):\n    return candidate['freshness']\n"},
        ))
        self.assertEqual(result["items"][0]["videoId"], "fresh")

    def test_all_five_pre_filters_execute_in_python(self):
        result = rank_experiment(request(
            preFilterMethods=[
                "preferred-tags",
                "minimum-engagement",
                "recent-content",
                "exclude-disliked",
                "exclude-seen",
            ],
            interactions=[{
                "userId": "participant",
                "videoId": "large",
                "eventType": "feedback",
                "rating": "5",
                "liked": "true",
                "watchTimeMs": "0",
                "createdAt": "",
                "metadata": '{"title":"science"}',
            }],
        ))
        self.assertNotIn("large", [item["videoId"] for item in result["items"]])

    def test_supported_maximum_pipeline_completes_inside_client_budget(self):
        candidates = [
            {
                **candidate(
                    f"video-{index}",
                    views=50_000 - index,
                    position=index + 1,
                    provider=f"provider-{index % 13}",
                    published="2026-01-01T00:00:00Z",
                ),
                "title": f"Topic {index % 40} shared words",
                "description": f"Cluster {index % 17} research material",
                "tags": [f"tag-{index % 20}", f"group-{index % 7}"],
            }
            for index in range(500)
        ]
        interactions = [
            {
                "userId": "participant" if index < 100 else f"user-{index % 1_000}",
                "videoId": f"video-{index % 500}",
                "eventType": "feedback",
                "rating": "1",
                "liked": "true",
                "watchTimeMs": "0",
                "createdAt": "",
                "metadata": "",
            }
            for index in range(25_000)
        ]
        started_at = time.perf_counter()
        result = rank_experiment(request(
            algorithmId="item-knn",
            candidates=candidates,
            interactions=interactions,
            limit=500,
            postFilterMethods=[
                "mmr-diversity",
                "novelty",
                "serendipity",
                "provider-fairness",
                "freshness",
            ],
        ))
        elapsed = time.perf_counter() - started_at

        self.assertEqual(len(result["items"]), 500)
        # The Node caller defaults to a three-second timeout. This generous
        # regression ceiling leaves room for slower CI while catching the old
        # cubic MMR implementation (about 19 seconds for only 200 candidates).
        self.assertLess(elapsed, 2.5)


def history_rows(count: int, *, user_prefix: str = "user", video_count: int = 3, offset: int = 0):
    videos = ["large", "small", "middle"][:video_count]
    return [
        {**liked_interaction(f"{user_prefix}-{(index + offset) % 7}", videos[(index + offset) % len(videos)]),
         "rating": str((index + offset) % 5), "createdAt": f"2026-01-01T00:00:{index % 60:02d}Z"}
        for index in range(count)
    ]


class DatasetProtocolTests(unittest.TestCase):
    """The imported history travels once per (tenantId, experimentId,
    datasetKey); a ranking then carries only the participant's own rows."""

    def setUp(self):
        DATASET_CACHE.clear()

    def ranking(self, **overrides):
        payload = request(**overrides)
        for key in ("datasetInteractions", "datasetPartial"):
            if overrides.get(key, ...) is ...:
                payload.pop(key, None)
        return payload

    def test_cold_then_cached_then_scoped_by_experiment(self):
        dataset = history_rows(40)
        warm = self.ranking(datasetKey="exp:3", ownInteractions=[])
        with self.assertRaises(DatasetColdError):
            rank_experiment(warm)
        cold = rank_experiment(self.ranking(datasetKey="exp:3", datasetInteractions=dataset, ownInteractions=[]))
        self.assertEqual(rank_experiment(warm), cold)
        self.assertEqual(DATASET_CACHE.stats()["entries"], 1)
        # The same key under another experiment is another dataset.
        with self.assertRaises(DatasetColdError):
            rank_experiment({**warm, "experimentId": "other-experiment"})
        # ... and so is the same experiment and key of another researcher.
        with self.assertRaises(DatasetColdError):
            rank_experiment({**warm, "tenantId": "researcher-b"})
        # A new version of the experiment is a new key.
        with self.assertRaises(DatasetColdError):
            rank_experiment({**warm, "datasetKey": "exp:4"})

    def test_partial_dataset_is_used_once_and_never_cached(self):
        rank_experiment(self.ranking(datasetKey="exp:1", datasetInteractions=history_rows(5), datasetPartial=True,
                                     ownInteractions=[]))
        self.assertEqual(DATASET_CACHE.stats()["entries"], 0)
        with self.assertRaises(DatasetColdError):
            rank_experiment(self.ranking(datasetKey="exp:1", ownInteractions=[]))

    def test_cached_split_ranks_exactly_like_the_full_history(self):
        # Parity: dataset + own rows from the cache give the same ranking as
        # the same rows sent together as one uncached dataset.
        dataset = history_rows(300)
        own = [liked_interaction("participant", "small"), {**liked_interaction("participant", "large"), "liked": "false"}]
        for algorithm in ("popularity", "item-knn", "content-tags", "recency", "epsilon-greedy", "python-http"):
            with self.subTest(algorithm=algorithm):
                DATASET_CACHE.clear()
                common = {"algorithmId": algorithm, "preFilterMethods": ["exclude-seen", "exclude-disliked"],
                          "postFilterMethods": ["mmr-diversity", "novelty"]}
                expected = rank_experiment(request(interactions=dataset + own, **common))
                rank_experiment(self.ranking(datasetKey="exp:9", datasetInteractions=dataset, ownInteractions=own, **common))
                self.assertEqual(rank_experiment(self.ranking(datasetKey="exp:9", ownInteractions=own, **common)), expected)

    def test_own_rows_displace_the_oldest_imported_rows_at_the_cap(self):
        seen: list[int] = []

        def capture(stage, _source, rows, *, timeout_seconds=None):
            seen.append(len(rows[0][1]["interactions"]))
            return FilterBatchResult([{"value": 1.0} for _ in rows])

        with patch.object(research_pipeline, "MAX_INTERACTIONS", 10), \
                patch("research_pipeline.evaluate_filter_batch", side_effect=capture):
            rank_experiment(self.ranking(
                datasetKey="exp:2", datasetInteractions=history_rows(10), ownInteractions=history_rows(3, user_prefix="participant"),
                algorithmId="custom", customAlgorithm={"name": "custom", "source": "def score_candidate(candidate, context):\n    return 1.0\n"},
            ))
        self.assertEqual(seen, [10])
        with patch.object(research_pipeline, "MAX_INTERACTIONS", 10):
            history = research_pipeline._ranking_history(
                self.ranking(datasetKey="exp:2", ownInteractions=history_rows(3, user_prefix="participant")),
                "researcher-a", "experiment")
        self.assertEqual([row.user_id for row in history][-3:], ["participant-0", "participant-1", "participant-2"])
        self.assertEqual(len(history), 10)
        # The 7 newest imported rows (of 10) are kept, oldest first.
        self.assertEqual([row.normalized["created_at"] for row in history[:7]],
                         [f"2026-01-01T00:00:{index:02d}Z" for index in range(3, 10)])

    def test_protocol_validation(self):
        with self.assertRaisesRegex(RequestValidationError, "interactions is not accepted"):
            rank_experiment({**self.ranking(datasetKey="k", ownInteractions=[]), "interactions": []})
        for bad in ({"datasetKey": ""}, {"datasetKey": "k" * 201}, {"datasetKey": None}, {"ownInteractions": None},
                    {"ownInteractions": ["x"]}, {"datasetInteractions": "rows"},
                    {"datasetInteractions": [], "datasetPartial": "yes"}):
            with self.subTest(bad=bad):
                payload = {**self.ranking(datasetKey="k", ownInteractions=[]), **bad}
                with self.assertRaises(RequestValidationError):
                    rank_experiment(payload)
        with self.assertRaisesRegex(RequestValidationError, "datasetPartial requires"):
            rank_experiment({**self.ranking(datasetKey="k", ownInteractions=[]), "datasetPartial": True})
        with patch.object(research_pipeline, "MAX_INTERACTIONS", 2):
            with self.assertRaises(RequestValidationError):
                rank_experiment(self.ranking(datasetKey="k", datasetInteractions=history_rows(3), ownInteractions=[]))

    def test_tenant_is_required_and_bounded(self):
        for bad in ({"tenantId": None}, {"tenantId": ""}, {"tenantId": "  "}, {"tenantId": 7}, {"tenantId": "t" * 201}):
            with self.subTest(bad=bad):
                with self.assertRaisesRegex(RequestValidationError, "tenantId"):
                    rank_experiment({**self.ranking(datasetKey="k", ownInteractions=[]), **bad})
        payload = self.ranking(datasetKey="k", ownInteractions=[])
        del payload["tenantId"]
        with self.assertRaisesRegex(RequestValidationError, "tenantId"):
            rank_experiment(payload)

    def test_a_recreated_experiment_never_sees_the_previous_incarnations_history(self):
        """REVIEW-1 M1 / REVIEW-2 C-3: researcher A's experiment X is deleted
        and researcher B creates an experiment with the same id. B's rankings
        must never be served A's cached history — neither under B's own key
        (the API's datasetKey carries a new server-generated epoch) nor if a
        key ever collided (the owner is part of the cache key)."""
        secret = [{**liked_interaction("user-of-a", "large"), "metadata": '{"note": "SECRET-OF-A"}'}]
        a_key = "X:epoch-of-a:1"
        rank_experiment(self.ranking(tenantId="researcher-a", experimentId="X", datasetKey=a_key,
                                     datasetInteractions=secret, ownInteractions=[]))
        self.assertEqual(DATASET_CACHE.stats()["entries"], 1)
        for tenant, key in (("researcher-b", "X:epoch-of-b:1"), ("researcher-b", a_key)):
            with self.subTest(key=key):
                with self.assertRaises(DatasetColdError):
                    rank_experiment(self.ranking(tenantId=tenant, experimentId="X", datasetKey=key, ownInteractions=[]))
        # B's cold resend holds B's (empty) imports; A's entry is never read.
        own = [liked_interaction("participant", "small")]
        history = research_pipeline._ranking_history(
            self.ranking(tenantId="researcher-b", experimentId="X", datasetKey=a_key, datasetInteractions=[],
                         ownInteractions=own), "researcher-b", "X")
        self.assertEqual([row.user_id for row in history], ["participant"])
        history = research_pipeline._ranking_history(
            self.ranking(tenantId="researcher-b", experimentId="X", datasetKey=a_key, ownInteractions=own),
            "researcher-b", "X")
        self.assertNotIn("SECRET-OF-A", repr([row.metadata for row in history]))
        self.assertEqual([row.user_id for row in history], ["participant"])

    def test_other_validation_errors_come_before_a_cold_answer(self):
        with self.assertRaises(RequestValidationError):
            rank_experiment(self.ranking(datasetKey="unknown", ownInteractions=[], algorithmId="not-an-algorithm"))

    def test_cache_is_bounded_by_entries_and_bytes(self):
        cache = DatasetCache(max_entries=2, max_bytes=10 * 1024 * 1024)
        small = PreparedDataset.build(history_rows(10))
        for key in ("a", "b", "c"):
            cache.put(("t", "exp", key), small)
        self.assertIsNone(cache.get(("t", "exp", "a")))
        self.assertIsNotNone(cache.get(("t", "exp", "c")))
        tight = DatasetCache(max_entries=10, max_bytes=small.approx_bytes * 2)
        for key in ("a", "b", "c"):
            tight.put(("t", "exp", key), small)
        self.assertEqual(tight.stats()["entries"], 2)
        huge = PreparedDataset.build(history_rows(10))
        tiny = DatasetCache(max_entries=10, max_bytes=huge.approx_bytes - 1)
        tiny.put(("t", "exp", "x"), huge)
        self.assertEqual(tiny.stats()["entries"], 0, "a dataset larger than the whole budget is served, not kept")

    def test_entries_expire_after_the_ttl(self):
        now = [1000.0]
        cache = DatasetCache(max_entries=10, max_bytes=10 * 1024 * 1024, ttl_seconds=600.0, clock=lambda: now[0])
        dataset = PreparedDataset.build(history_rows(5))
        cache.put(("t", "exp", "k"), dataset)
        now[0] += 599
        self.assertIs(cache.get(("t", "exp", "k")), dataset)
        cache.put(("t", "exp", "other"), dataset)
        now[0] += 2  # "k" is 601 s old (reads do not extend its life), "other" 2 s
        self.assertIsNone(cache.get(("t", "exp", "k")))
        self.assertEqual(cache.stats()["entries"], 1)
        now[0] += 600
        cache.put(("t", "exp", "third"), dataset)  # a put also drops what expired meanwhile
        self.assertEqual(cache.stats()["entries"], 1)
        self.assertEqual(cache.stats()["expired"], 2)
        self.assertEqual(cache.stats()["approxMb"], round(dataset.approx_bytes / (1024 * 1024), 1))

    def test_prepared_rows_are_shared_and_never_mutated_by_a_ranking(self):
        rank_experiment(self.ranking(datasetKey="exp:5", datasetInteractions=history_rows(20), ownInteractions=[]))
        cached = DATASET_CACHE.get(("researcher-a", "experiment", "exp:5"))
        snapshot = [dict(row.normalized) for row in cached.rows]
        rank_experiment(self.ranking(
            datasetKey="exp:5", ownInteractions=[], algorithmId="custom",
            customAlgorithm={"name": "custom", "source": "def score_candidate(candidate, context):\n    context['interactions'][0]['weight'] = 99\n    return 1.0\n"},
        ))
        self.assertEqual([dict(row.normalized) for row in cached.rows], snapshot)


class DatasetAccountingTests(unittest.TestCase):
    """REVIEW-2 C-3: approx_bytes is an upper bound of the heap a cached
    dataset keeps alive (tracemalloc, measured after the request payload is
    freed, like the review), within ~10 %, whatever the row shape — so
    RESEARCH_DATASET_CACHE_MB really caps the cache."""

    @staticmethod
    def body(count: int, *, id_length: int = 12, metadata: str = "", event: str = "rating") -> bytes:
        import json

        rows = [{"userId": ("u%0*d" % (id_length - 1, index))[-id_length:],
                 "videoId": ("v%0*d" % (id_length - 1, index))[-id_length:],
                 "eventType": event, "rating": "4", "liked": "true", "watchTimeMs": "30000",
                 "createdAt": "2026-08-01T10:00:00.000Z", "metadata": metadata} for index in range(count)]
        return json.dumps({"datasetInteractions": rows}, ensure_ascii=False).encode()

    def retained(self, body: bytes) -> tuple[PreparedDataset, int]:
        import gc
        import json
        import tracemalloc

        gc.collect()
        tracemalloc.start()
        try:
            parsed = json.loads(body.decode("utf-8"))["datasetInteractions"]
            dataset = PreparedDataset.build(parsed)
            del parsed
            gc.collect()
            current, _peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        return dataset, current

    def test_accounting_is_a_tight_upper_bound(self):
        shapes = {
            "short ids": {},
            "500-char ids": {"id_length": 500},
            "1-char ids, empty event type": {"id_length": 1, "event": ""},
            "ascii metadata": {"metadata": "x" * 200},
            "emoji metadata": {"metadata": "\U0001F600" * 60},
            "500-char ids + emoji metadata": {"id_length": 500, "metadata": "\U0001F600" * 100},
            "latin-1 metadata": {"metadata": "\u00e9" * 300},
        }
        for label, shape in shapes.items():
            with self.subTest(shape=label):
                dataset, retained = self.retained(self.body(4000, **shape))
                ratio = dataset.approx_bytes / retained
                self.assertGreaterEqual(ratio, 1.0, f"{label}: {dataset.approx_bytes} accounted < {retained} retained")
                self.assertLessEqual(ratio, 1.10, f"{label}: {dataset.approx_bytes} accounted vs {retained} retained")

    def test_non_string_metadata_is_counted_deeply(self):
        rows = [{"userId": "u", "videoId": "v", "eventType": "e", "metadata": {"note": "n" * 1000, "tags": ["t" * 500] * 4}}]
        self.assertGreater(PreparedDataset.build(rows).approx_bytes, 3000)


class SandboxBudgetTests(unittest.TestCase):
    @unittest.skipIf(
        bool(os.getenv("SANDBOX_STAGE_WALL_SECONDS") or os.getenv("SANDBOX_PIPELINE_WALL_SECONDS")),
        "budget environment overrides hide the shipped defaults",
    )
    def test_budgets_default_to_the_v2_contract_values(self):
        self.assertEqual(CUSTOM_FILTER_WALL_SECONDS, 3.0)
        self.assertEqual(CUSTOM_PIPELINE_WALL_SECONDS, 8.0)

    def test_pipeline_budget_covers_at_least_one_full_stage(self):
        self.assertGreaterEqual(CUSTOM_PIPELINE_WALL_SECONDS, CUSTOM_FILTER_WALL_SECONDS)


if __name__ == "__main__":
    unittest.main()
