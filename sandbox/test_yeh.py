"""Unit tests for the `yeh` SDK, including a parity check against the
platform's quick-function pipeline (recommender/research_pipeline.py)."""

from __future__ import annotations

import importlib.util
import math
import os
import random
import sys
import unittest
from typing import Any

SANDBOX_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SANDBOX_DIR)

import yeh  # noqa: E402
from yeh import _signals as signals  # noqa: E402

NOW = 1_790_000_000.0  # fixed reference time (2026-09-…)


def iso(days_ago: float) -> str:
    from datetime import datetime, timezone

    return datetime.fromtimestamp(NOW - days_ago * 86_400, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def candidate(video_id: str, **extra: Any) -> dict[str, Any]:
    row = {
        "videoId": video_id, "title": f"Title {video_id}", "description": "desc", "tags": ["science"],
        "providerId": "prov-1", "publishedAt": iso(10), "viewCount": 100, "likeCount": 5, "dislikeCount": 1,
        "commentCount": 2, "position": 1, "hasEngagementData": True,
    }
    row.update(extra)
    return row


def interaction(user: str, video: str, **extra: Any) -> dict[str, Any]:
    row = {"userId": user, "videoId": video, "eventType": "like", "rating": "", "liked": "true",
           "watchTimeMs": "", "createdAt": iso(1), "metadata": ""}
    row.update(extra)
    return row


class SignalTests(unittest.TestCase):
    def test_interaction_weight(self) -> None:
        self.assertEqual(yeh.interaction_weight(interaction("u", "v")), 4.0)
        self.assertEqual(yeh.interaction_weight(interaction("u", "v", liked="false")), -3.0)
        self.assertEqual(yeh.interaction_weight(interaction("u", "v", liked="", rating="2.5")), 2.5)
        self.assertEqual(yeh.interaction_weight(interaction("u", "v", liked="", watchTimeMs="300000")), 5.0)
        self.assertEqual(yeh.interaction_weight(interaction("u", "v", liked="", eventType="click")), 1.0)
        self.assertEqual(
            yeh.interaction_weight(interaction("u", "v", liked="", metadata='{"feedbackValue": "relevant"}')), 1.0,
        )
        self.assertEqual(yeh.interaction_weight(interaction("u", "v", liked="", eventType="impression")), 0.0)

    def test_tokens_and_hash(self) -> None:
        self.assertEqual(yeh.tokens("Hello, World! hello"), {"hello", "world"})
        self.assertEqual(yeh.stable_hash("abc"), yeh.stable_hash("abc"))
        self.assertNotEqual(yeh.stable_hash("abc"), yeh.stable_hash("abd"))
        self.assertIsNone(yeh.parse_time("not a date"))
        self.assertAlmostEqual(yeh.parse_time("1970-01-01T00:00:10Z"), 10.0)


class FeatureTests(unittest.TestCase):
    def setUp(self) -> None:
        self.request = {
            "participantId": "p1",
            "algorithmId": "proj",
            "limit": 5,
            "candidates": [
                candidate("a", title="Space science documentary"),
                candidate("b", title="Cooking pasta", tags=["food"], viewCount=0, likeCount=0, commentCount=0,
                          hasEngagementData=True),
                candidate("c", title="Science of sleep", publishedAt=iso(400), providerId="prov-2"),
                candidate("d", title="No date", tags=["misc"], publishedAt=""),
            ],
            "interactions": [
                interaction("p1", "a"),
                interaction("p1", "c", liked="false"),
                interaction("p1", "d", liked="", eventType="impression"),
                interaction("p2", "b"),
            ],
        }

    def test_history(self) -> None:
        history = yeh.participant_history(self.request)
        self.assertEqual(history.seen, frozenset({"a", "c"}))
        self.assertEqual(history.positive, frozenset({"a"}))
        self.assertEqual(history.disliked, frozenset({"c"}))
        self.assertEqual(history.interaction_count, 3)
        self.assertEqual(history.positive_interaction_count, 1)
        self.assertEqual(history.preference_tokens, frozenset({"space", "science", "documentary"}))
        self.assertEqual(history.popularity["a"], 4.0)
        self.assertEqual(history.positive_users_by_video["b"], frozenset({"p2"}))

    def test_features(self) -> None:
        feats = yeh.candidate_features(self.request, now=NOW)
        by_id = yeh.features_by_id(feats)
        self.assertEqual([f["video_id"] for f in feats], ["a", "b", "c", "d"])
        a = by_id["a"]
        self.assertEqual(a["engagement"], 100 + 4 * 5 + 2 * 2 + 4.0)
        self.assertAlmostEqual(a["age_days"], 10.0)
        self.assertAlmostEqual(a["freshness"], 1 / (1 + 10 / 30))
        self.assertEqual(a["popularity"], 1.0)  # the most engaged item
        self.assertEqual(a["tag_overlap"], 3)
        self.assertTrue(a["seen"])
        self.assertFalse(a["disliked"])
        self.assertTrue(by_id["c"]["disliked"])
        self.assertEqual(by_id["c"]["tag_overlap"], 1)  # "science"
        self.assertFalse(by_id["d"]["has_publish_date"])
        self.assertEqual(by_id["d"]["freshness"], 0.0)
        self.assertEqual(by_id["b"]["engagement"], 4.0)  # only p2's like

    def test_pre_filters(self) -> None:
        ids = lambda rows: [r["videoId"] for r in rows]  # noqa: E731
        self.assertEqual(ids(yeh.exclude_seen(self.request, now=NOW)), ["b", "d"])
        self.assertEqual(ids(yeh.exclude_disliked(self.request, now=NOW)), ["a", "b", "d"])
        self.assertEqual(ids(yeh.recent_content(self.request, now=NOW)), ["a", "b", "d"])
        self.assertEqual(ids(yeh.minimum_engagement(self.request, now=NOW)), ["a", "b", "c", "d"])
        self.assertEqual(ids(yeh.preferred_tags(self.request, now=NOW)), ["a", "c"])
        self.assertEqual(ids(yeh.apply_pre_filters(self.request, ["preferred-tags", "exclude-seen"], now=NOW)), [])
        self.assertEqual(ids(yeh.apply_pre_filters(self.request, [], now=NOW)), ["a", "b", "c", "d"])
        with self.assertRaises(ValueError):
            yeh.apply_pre_filters(self.request, ["nope"])

    def test_post_filters_change_order_deterministically(self) -> None:
        ranked = list(self.request["candidates"])
        for method in yeh.POST_FILTER_METHODS:
            result = yeh.apply_post_filters(self.request, ranked, [method], now=NOW)
            self.assertEqual(sorted(r["videoId"] for r in result), ["a", "b", "c", "d"])
            self.assertEqual(result, yeh.apply_post_filters(self.request, ranked, [method], now=NOW))
        # Provider fairness: with six items the 0.25 penalty per prior
        # exposure lifts the first prov-2 item above the second prov-1 item.
        six = {"participantId": "p1", "interactions": [], "candidates": [
            candidate(f"e{i}", providerId="prov-2" if i == 3 else "prov-1") for i in range(1, 7)
        ]}
        fair = yeh.provider_fairness(six, six["candidates"], now=NOW)
        self.assertEqual([r["videoId"] for r in fair][:3], ["e1", "e3", "e2"])
        # Freshness re-ranks d (no date, freshness 0) last; a first.
        fresh = yeh.freshness(self.request, ranked, now=NOW)
        self.assertEqual(fresh[0]["videoId"], "a")
        self.assertEqual(fresh[-1]["videoId"], "d")
        self.assertEqual(yeh.apply_post_filters(self.request, ranked[:1], ["novelty"]), ranked[:1])
        with self.assertRaises(ValueError):
            yeh.apply_post_filters(self.request, ranked, ["nope"])


class ResultHelperTests(unittest.TestCase):
    def test_scores_from_order(self) -> None:
        self.assertEqual(yeh.scores_from_order(["b", "a", "b"]), {"b": 3.0, "a": 2.0})
        self.assertEqual(yeh.scores_from_order([{"videoId": "x"}]), {"x": 1.0})

    def test_scores_from_mapping(self) -> None:
        self.assertEqual(yeh.scores_from_mapping({"a": 1, "b": 2.5}), {"a": 1.0, "b": 2.5})
        with self.assertRaises(ValueError):
            yeh.scores_from_mapping({"a": math.nan})
        self.assertEqual(yeh.scores_from_mapping({"a": math.nan, "b": True}, default=0.0), {"a": 0.0, "b": 0.0})

    def test_score_candidates(self) -> None:
        request = {"candidates": [candidate("a", viewCount=1), candidate("b", viewCount=2)]}
        scores = yeh.score_candidates(request, lambda c: c["viewCount"], keep=lambda c: c["videoId"] != "a")
        self.assertEqual(scores, {"b": 2.0})
        self.assertEqual(yeh.candidate_ids(request), ["a", "b"])
        with self.assertRaises(ValueError):
            yeh.score_candidates(request, lambda c: math.inf)

    def test_user_item_triplets(self) -> None:
        rows = [interaction("u1", "v1"), interaction("u1", "v1", liked="", rating="1"), interaction("u2", "v2"),
                interaction("", "v3"), interaction("u3", "")]
        users, videos, r, c, values = yeh.user_item_triplets(rows)
        self.assertEqual((users, videos), (["u1", "u2"], ["v1", "v2"]))
        self.assertEqual(list(zip(r, c, values)), [(0, 0, 5.0), (1, 1, 4.0)])


@unittest.skipUnless(
    os.path.exists(os.path.join(SANDBOX_DIR, "..", "recommender", "research_pipeline.py")),
    "recommender pipeline not available",
)
class PipelineParityTests(unittest.TestCase):
    """The SDK must reproduce the quick-function pipeline's numbers."""

    @classmethod
    def setUpClass(cls) -> None:
        path = os.path.join(SANDBOX_DIR, "..", "recommender", "research_pipeline.py")
        recommender_dir = os.path.dirname(os.path.abspath(path))
        if recommender_dir not in sys.path:
            sys.path.insert(0, recommender_dir)  # research_pipeline imports sandbox_pool
        spec = importlib.util.spec_from_file_location("research_pipeline", path)
        module = importlib.util.module_from_spec(spec)
        assert spec.loader is not None
        sys.modules["research_pipeline"] = module  # dataclasses resolve the module by name
        spec.loader.exec_module(module)
        cls.pipeline = module

    def rank(self, request: dict[str, Any]) -> dict[str, Any]:
        """The pipeline's ranking for ``request``: its interactions travel as
        an uncached dataset (the recommender's dataset protocol)."""
        payload = {key: value for key, value in request.items() if key != "interactions"}
        payload.update({"tenantId": "parity-tenant", "datasetKey": "parity", "datasetInteractions": request["interactions"],
                        "datasetPartial": True, "ownInteractions": []})
        return self.pipeline.rank_experiment(payload)

    def random_request(self, seed: int) -> dict[str, Any]:
        rng = random.Random(seed)
        words = ["science", "space", "cooking", "music", "history", "cats", "python", "travel"]
        candidates = []
        for index in range(rng.randint(2, 12)):
            candidates.append(candidate(
                f"v{index}",
                title=" ".join(rng.sample(words, 3)),
                tags=rng.sample(words, 2),
                providerId=f"prov-{rng.randint(1, 3)}",
                publishedAt=iso(rng.uniform(0, 800)) if rng.random() > 0.15 else "",
                viewCount=rng.randint(0, 5000), likeCount=rng.randint(0, 300), commentCount=rng.randint(0, 40),
                dislikeCount=rng.randint(0, 20), hasEngagementData=rng.random() > 0.2, position=index + 1,
            ))
        interactions = []
        for _ in range(rng.randint(0, 25)):
            interactions.append(interaction(
                rng.choice(["p1", "p2", "p3"]), rng.choice(candidates)["videoId"],
                liked=rng.choice(["true", "false", "", ""]),
                rating=rng.choice(["", "", "1", "4.5"]),
                watchTimeMs=rng.choice(["", "12000", "90000"]),
                eventType=rng.choice(["like", "click", "impression", "rating", "recommendationChoice"]),
                metadata=rng.choice(["", '{"title": "space cats"}', '{"clicked": true}']),
            ))
        return {"experimentId": "exp", "participantId": "p1", "algorithmId": "popularity", "limit": 50,
                "candidates": candidates, "interactions": interactions,
                "preFilterMethods": [], "postFilterMethods": [], "customAlgorithm": None,
                "customPreFilter": None, "customPostFilter": None}

    def test_weights_match(self) -> None:
        for seed in range(20):
            for row in self.random_request(seed)["interactions"]:
                self.assertEqual(yeh.interaction_weight(row), self.pipeline._interaction_weight(row))
                self.assertEqual(yeh.normalize_interaction(row), self.pipeline._normalized_interaction(row))

    def test_pre_filters_match_pipeline(self) -> None:
        """Every pre-filter subset must keep the same candidates as the
        pipeline (whose popularity algorithm returns everything eligible)."""
        subsets = [[], ["exclude-seen"], ["exclude-disliked"], ["recent-content"], ["minimum-engagement"],
                   ["preferred-tags"], list(yeh.PRE_FILTER_METHODS), ["exclude-seen", "preferred-tags"]]
        for seed in range(15):
            request = self.random_request(seed)
            for methods in subsets:
                request["preFilterMethods"] = methods
                expected = {item["videoId"] for item in self.rank(request)["items"]}
                actual = {row["videoId"] for row in yeh.apply_pre_filters(request, methods)}
                self.assertEqual(actual, expected, f"seed={seed} methods={methods}")

    def test_features_match_pipeline_popularity_scores(self) -> None:
        """The pipeline's popularity algorithm scores popularity + 0.01 x
        position bias; rebuilding that from SDK features must reproduce its
        scores and order exactly."""
        for seed in range(15):
            request = self.random_request(seed)
            items = self.rank(request)["items"]
            features = yeh.features_by_id(yeh.candidate_features(request))
            max_position = max(c["position"] for c in request["candidates"])
            expected = {
                c["videoId"]: features[c["videoId"]]["popularity"] + (max_position - c["position"]) / max_position * 0.01
                for c in request["candidates"]
            }
            for item in items:
                self.assertAlmostEqual(item["score"], expected[item["videoId"]], places=9, msg=f"seed={seed}")
            order = sorted(request["candidates"], key=lambda c: (-expected[c["videoId"]], c["position"]))
            self.assertEqual([item["videoId"] for item in items], [c["videoId"] for c in order], f"seed={seed}")

    def test_post_filters_match_pipeline(self) -> None:
        for seed in range(15):
            request = self.random_request(seed)
            base_order = [item["videoId"] for item in self.rank(request)["items"]]
            ranked = [next(c for c in request["candidates"] if c["videoId"] == video_id) for video_id in base_order]
            for method in yeh.POST_FILTER_METHODS:
                request["postFilterMethods"] = [method]
                expected = [item["videoId"] for item in self.rank(request)["items"]]
                actual = [row["videoId"] for row in yeh.apply_post_filters(request, ranked, [method], experiment_id="exp")]
                self.assertEqual(actual, expected, f"seed={seed} method={method}")
            request["postFilterMethods"] = list(yeh.POST_FILTER_METHODS)
            expected = [item["videoId"] for item in self.rank(request)["items"]]
            actual = [row["videoId"] for row in yeh.apply_post_filters(
                request, ranked, yeh.POST_FILTER_METHODS, experiment_id="exp")]
            self.assertEqual(actual, expected, f"seed={seed} all methods")


if __name__ == "__main__":
    unittest.main()
