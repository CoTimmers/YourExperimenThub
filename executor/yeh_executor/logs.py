"""Bounded JSON logging to stderr (one event per line), like the recommender."""

from __future__ import annotations

import json
import sys
from typing import Any


def log_event(event: str, **fields: Any) -> None:
    line = json.dumps({"event": event, **fields}, separators=(",", ":"), default=str)
    if len(line) > 8192:
        line = line[:8189] + "..."
    print(line, file=sys.stderr, flush=True)
