"""Pure timing policies: retry backoff, poll jitter, refresh heat decay, quality re-probe."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from datetime import datetime, timedelta

from ..db.enums import RefreshTarget, RemoteStatus

DAY = timedelta(days=1)

RETRY_DELAYS: tuple[timedelta, ...] = (
    timedelta(minutes=1),
    timedelta(minutes=5),
    timedelta(minutes=30),
    timedelta(hours=2),
    timedelta(hours=12),
)
POLL_JITTER = 0.2
STOPPED_STATUSES = frozenset({RemoteStatus.DELETED, RemoteStatus.INVISIBLE})
DORMANT_RECHECK = 30 * DAY
REVIEWING_BASE = timedelta(hours=6)
REVIEWING_MAX = 7 * DAY
QUALITY_PROBE_OFFSETS: tuple[timedelta, ...] = (
    timedelta(hours=6),
    timedelta(hours=24),
    timedelta(hours=48),
)

# (upper age bound, interval); the last entry applies beyond all bounds.
DANMAKU_STEPS: tuple[tuple[timedelta | None, timedelta], ...] = (
    (7 * DAY, DAY),
    (30 * DAY, 3 * DAY),
    (365 * DAY, 14 * DAY),
    (None, 60 * DAY),
)
COMMENT_STEPS: tuple[tuple[timedelta | None, timedelta], ...] = (
    (7 * DAY, DAY),
    (30 * DAY, 7 * DAY),
    (365 * DAY, 30 * DAY),
    (None, 90 * DAY),
)


def retry_delay(attempts: int) -> timedelta | None:
    """F-DL-8: delay before the next run after `attempts` failed runs; None = give up."""
    if 1 <= attempts <= len(RETRY_DELAYS):
        return RETRY_DELAYS[attempts - 1]
    return None


def jittered(
    interval: timedelta, rng: Callable[[], float], spread: float = POLL_JITTER
) -> timedelta:
    """F-FAV-2: interval × (1 ± spread), rng() in [0, 1)."""
    return interval * (1 + spread * (2 * rng() - 1))


def base_time(pubdate: datetime | None, fav_time: datetime | None) -> datetime | None:
    """F-DM-4: heat reference = max(pubdate, fav_time)."""
    known = [t for t in (pubdate, fav_time) if t is not None]
    return max(known) if known else None


def step_interval(age: timedelta, steps: Sequence[tuple[timedelta | None, timedelta]]) -> timedelta:
    """Interval of the first step whose bound exceeds `age`; a None bound matches any age."""
    for bound, interval in steps:
        if bound is None or age < bound:
            return interval
    return steps[-1][1]


def reviewing_interval(streak: int) -> timedelta:
    """F-FAV-5: `reviewing` is re-checked with exponential backoff."""
    return min(REVIEWING_MAX, REVIEWING_BASE * 2 ** max(0, streak))


def refresh_interval(
    target: RefreshTarget,
    age: timedelta,
    status: RemoteStatus = RemoteStatus.NORMAL,
    reviewing_streak: int = 0,
) -> timedelta | None:
    """Heat decay for periodic refresh (F-DM-4, F-CM-4, F-FAV-5); None = stop refreshing."""
    if target is RefreshTarget.META:
        if status is RemoteStatus.REVIEWING:
            return reviewing_interval(reviewing_streak)
        if status is not RemoteStatus.NORMAL:
            return DORMANT_RECHECK
        return step_interval(age, DANMAKU_STEPS)
    if status in STOPPED_STATUSES:
        return None
    if target is RefreshTarget.DANMAKU:
        return step_interval(age, DANMAKU_STEPS)
    if target is RefreshTarget.COMMENT:
        return step_interval(age, COMMENT_STEPS)
    raise ValueError(f"no heat policy for {target}")


def quality_probe_times(pubdate: datetime) -> list[datetime]:
    """F-DL-11: re-probe 6/24/48 h after publication."""
    return [pubdate + offset for offset in QUALITY_PROBE_OFFSETS]


def next_quality_probe(pubdate: datetime, after: datetime) -> datetime | None:
    """First of `quality_probe_times` strictly after `after`, or None when all have passed."""
    return next((t for t in quality_probe_times(pubdate) if t > after), None)
