"""Per-run budget shared by `Priority.BACKFILL` job handlers (history danmaku, full comments)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta


@dataclass(frozen=True)
class Budget:
    """Per-run cap of a `Priority.BACKFILL` job: at most `requests` API calls or `duration`,
    whichever first."""

    requests: int = 60
    duration: timedelta = timedelta(minutes=5)


class BudgetSpent(Exception):  # noqa: N818
    """Raised inside a `Priority.BACKFILL` handler when its `Budget` is used up."""
