from __future__ import annotations

import json
import unittest

from yeh_executor.protocol import MAX_LINE_BYTES, PROTOCOL_VERSION, ProtocolViolation, encode_message, new_nonce, parse_response

NONCE = "0123456789abcdef0123456789abcdef"


def line(**fields) -> bytes:
    return json.dumps(fields).encode()


class ParseResponseTests(unittest.TestCase):
    def test_ok_rank(self) -> None:
        response = parse_response(line(ok=True, op="rank", stage="rank", nonce=NONCE, durationMs=1.5, output="hi",
                                       scores={"a": 1, "b": 2.5}),
                                  expected_op="rank", candidate_ids=["a", "b"], expected_nonce=NONCE)
        self.assertEqual(response.scores, {"a": 1.0, "b": 2.5})
        self.assertEqual(response.output, "hi")

    def test_failed_response(self) -> None:
        response = parse_response(line(ok=False, op="rank", stage="output", nonce=NONCE, durationMs=0, output="",
                                       error={"type": "E", "message": "m" * 5000, "traceback": "t", "location": {"file": "f", "line": 3}}),
                                  expected_op="rank", expected_nonce=NONCE)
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
                parse_response(raw, expected_op="rank", candidate_ids=["a"], expected_nonce=NONCE)

    def test_reply_must_echo_this_calls_nonce(self) -> None:
        # A well-formed reply prepared without the nonce (by a background
        # thread, or replayed from an earlier call) is a protocol violation.
        forged = dict(ok=True, op="rank", stage="rank", durationMs=0, output="", scores={"a": 99})
        for nonce in (None, "", "f" * 32, 5):
            payload = dict(forged) if nonce is None else {**forged, "nonce": nonce}
            with self.assertRaises(ProtocolViolation, msg=repr(nonce)) as caught:
                parse_response(line(**payload), expected_op="rank", candidate_ids=["a"], expected_nonce=NONCE)
            self.assertIn("nonce", str(caught.exception))
        # Without an expected nonce only the boot line is acceptable.
        with self.assertRaises(ProtocolViolation):
            parse_response(line(**{**forged, "nonce": NONCE}), expected_op="rank", candidate_ids=["a"])
        self.assertEqual(len(new_nonce()), 32)
        self.assertNotEqual(new_nonce(), new_nonce())

    def test_boot_requires_the_current_protocol(self) -> None:
        boot = parse_response(line(ok=True, op="boot", stage="boot", protocol=PROTOCOL_VERSION, python="3.12.16",
                                   durationMs=0, output=""), expected_op="boot")
        self.assertEqual(boot.extra["protocol"], PROTOCOL_VERSION)
        for protocol in (1, None, True, "2"):
            with self.assertRaises(ProtocolViolation, msg=repr(protocol)):
                parse_response(line(ok=True, op="boot", stage="boot", protocol=protocol, durationMs=0, output=""),
                               expected_op="boot")

    def test_nan_in_scores_rejected(self) -> None:
        with self.assertRaises(ProtocolViolation):
            parse_response(b'{"ok": true, "op": "rank", "stage": "rank", "nonce": "' + NONCE.encode()
                           + b'", "durationMs": 0, "output": "", "scores": {"a": NaN}}',
                           expected_op="rank", candidate_ids=["a"], expected_nonce=NONCE)

    def test_encode_message_rejects_nan(self) -> None:
        self.assertEqual(encode_message({"op": "ping"}), b'{"op":"ping"}\n')
        with self.assertRaises(ValueError):
            encode_message({"x": float("nan")})


if __name__ == "__main__":
    unittest.main()
