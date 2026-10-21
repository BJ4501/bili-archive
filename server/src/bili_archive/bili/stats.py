from __future__ import annotations

import time
from collections import defaultdict
from dataclasses import dataclass
from enum import StrEnum
from typing import Any


class Outcome(StrEnum):
    OK = "ok"
    API_ERROR = "api_error"
    HTTP_ERROR = "http_error"
    RISK = "risk"


@dataclass
class EndpointCounter:
    ok: int = 0
    api_error: int = 0
    http_error: int = 0
    risk: int = 0
    last_code: int | None = None
    last_at: float | None = None

    @property
    def total(self) -> int:
        return self.ok + self.api_error + self.http_error + self.risk


class EndpointStats:
    """Per-endpoint request outcomes for /api/stats. A business error (e.g. -404) still counts
    as a successful round trip; transport errors and risk control do not."""

    def __init__(self) -> None:
        self._counters: dict[str, EndpointCounter] = defaultdict(EndpointCounter)

    def record(self, endpoint: str, outcome: Outcome, code: int | None = None) -> None:
        counter = self._counters[endpoint]
        setattr(counter, outcome.value, getattr(counter, outcome.value) + 1)
        counter.last_code = code
        counter.last_at = time.time()

    def snapshot(self) -> dict[str, dict[str, Any]]:
        result = {}
        for endpoint, c in sorted(self._counters.items()):
            answered = c.ok + c.api_error
            result[endpoint] = {
                "total": c.total,
                "ok": c.ok,
                "api_error": c.api_error,
                "http_error": c.http_error,
                "risk": c.risk,
                "success_rate": answered / c.total if c.total else None,
                "last_code": c.last_code,
                "last_at": c.last_at,
            }
        return result
