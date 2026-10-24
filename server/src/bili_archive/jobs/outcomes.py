"""In-process job outcome counters (metrics, consecutive-failure alert)."""

from __future__ import annotations

from collections import Counter
from enum import StrEnum
from typing import Any


class JobOutcome(StrEnum):
    """Result of one job run as counted by `JobOutcomes`."""

    SUCCEEDED = "succeeded"
    FAILED = "failed"
    DEFERRED = "deferred"


class JobOutcomes:
    """In-process job outcome counters since start; `streak` = consecutive failed runs."""

    def __init__(self) -> None:
        self.counts: Counter[tuple[str, JobOutcome]] = Counter()
        self.streak = 0
        self.last_error: str | None = None

    def record(self, job_type: str, outcome: JobOutcome, error: str | None = None) -> None:
        self.counts[(job_type, outcome)] += 1
        if outcome is JobOutcome.FAILED:
            self.streak += 1
            self.last_error = error
        elif outcome is JobOutcome.SUCCEEDED:
            self.streak = 0

    def failure_streak(self) -> tuple[int, str | None]:
        return self.streak, self.last_error

    def snapshot(self) -> dict[str, Any]:
        by_type: dict[str, dict[str, int]] = {}
        for (job_type, outcome), count in sorted(self.counts.items()):
            by_type.setdefault(job_type, {})[outcome.value] = count
        return {"by_type": by_type, "failure_streak": self.streak, "last_error": self.last_error}
