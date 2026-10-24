"""P4 history danmaku backfill jobs (F-DM-1, F-JOB-1)."""

from __future__ import annotations

from datetime import date

from ..db.enums import Priority
from .types import JobRequest, JobType


def history_request(
    aid: int, bvid: str, *, sort_key: int = 0, until: date | None = None
) -> JobRequest:
    """`until` is fixed by the first run and carried by continuations only, so a trigger
    merged into a queued continuation never moves it."""
    payload: dict[str, object] = {"aid": aid, "bvid": bvid}
    if until is not None:
        payload["until"] = until.isoformat()
    return JobRequest(
        JobType.DANMAKU_HISTORY, str(aid), Priority.BACKFILL, payload, sort_key=sort_key
    )
