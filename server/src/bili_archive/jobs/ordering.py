"""Sort keys inside a priority (F-JOB-2): lower runs first."""

from __future__ import annotations

from datetime import datetime

BUCKET = 10**10
FOLDER_SYNC = -4 * BUCKET
MANUAL = -3 * BUCKET
SUSPECT = -2 * BUCKET
NORMAL = -1 * BUCKET


def newest_first(base: int, fav_time: datetime | int | None) -> int:
    """Within a bucket, the most recent favourite runs first."""
    if isinstance(fav_time, datetime):
        fav_time = int(fav_time.timestamp())
    return base - (fav_time or 0)


def rescue_key(*, suspect: bool, fav_time: datetime | int | None, manual: bool = False) -> int:
    """Sort key of a `JobType.RESCUE` job: manual first, then suspect videos, then the
    rest, newest favourite first within each bucket."""
    if manual:
        return MANUAL
    return newest_first(SUSPECT if suspect else NORMAL, fav_time)
