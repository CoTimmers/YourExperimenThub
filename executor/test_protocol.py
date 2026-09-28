from __future__ import annotations

import json
import unittest

from yeh_executor.protocol import MAX_LINE_BYTES, ProtocolViolation, encode_message, parse_response


def line(**fields) -> bytes:
    return json.dumps(fields).encode()


class ParseResponseTests(unittest.TestCase):
    def test_ok_rank(self) -> None:
        response = parse_response(line(ok=True, op="rank", stage="rank", durationMs=1.5, output="hi", scores={"a": 1, "b": 2.5}),
                                  expected_op="rank", candidate_ids=["a", "b"])
        self.assertEqual(response.scores, {"a": 1.0, "b": 2.5})
        self.assertEqual(response.output, "hi")

    def test_failed_response(self) -> None:
        response = parse_response(line(ok=False, op="rank", stage="output", durationMs=0, output="",
                                       error={"type": "E", "message": "m" * 5000, "traceback": "t", "location": {"file": "f", "line": 3}}),
                                  expected_op="rank")
        assert response.error is not None
        self.assertEqual(len(response.error.message), 2000)
        self.assertEqual(response.error.location, {"file": "f", "line": 3, "function": None})

    def test_violations(self) -> None:
        cases = [
            b"nope",
            b"[]",
            line(ok="yes", stage="rank"),
            line(ok=True, stage="weird", op="rank"),
            line(ok=True, stage="rank", op="fit", durationMs=0, output="", scores={}),
            line(ok=True, stage="rank", op="rank", durationMs=float("inf"), output="", scores={}),
            line(ok=True, stage="rank", op="rank", durationMs=0, output=5, scores={}),
            line(ok=True, stage="rank", op="rank", durationMs=0, output="", scores={"zzz": 1}),
            line(ok=True, stage="rank", op="rank", durationMs=0, output="", scores={"a": "1"}),
            line(ok=True, stage="rank", op="rank", durationMs=0, output="", scores={"a": True}),
            line(ok=True, stage="rank", op="rank", durationMs=0, output="", scores=[1]),
            line(ok=True, stage="init", op="load", durationMs=0, output=""),
            line(ok=False, stage="rank", op="rank", durationMs=0, output=""),
            b"x" * (MAX_LINE_BYTES + 1),
        ]
        for raw in cases:
            with self.assertRaises(ProtocolViolation, msg=raw[:80]):
                parse_response(raw, expected_op="rank", candidate_ids=["a"])

    def test_nan_in_scores_rejected(self) -> None:
        with self.assertRaises(ProtocolViolation):
            parse_response(b'{"ok": true, "op": "rank", "stage": "rank", "durationMs": 0, "output": "", "scores": {"a": NaN}}',
                           expected_op="rank", candidate_ids=["a"])

    def test_encode_message_rejects_nan(self) -> None:
        self.assertEqual(encode_message({"op": "ping"}), b'{"op":"ping"}\n')
        with self.assertRaises(ValueError):
            encode_message({"x": float("nan")})


if __name__ == "__main__":
    unittest.main()
