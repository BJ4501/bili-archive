"""P4 full comment mode jobs (F-CM-2, F-JOB-1): requests and when to enqueue them."""

from __future__ import annotations

from ..db.enums import Priority
from .types import JobRequest, JobType


def full_comment_request(
    aid: int,
    bvid: str,
    *,
    sort_key: int = 0,
    offset: str | None = None,
    pages: int = 0,
    part: int = 1,
) -> JobRequest:
    """The cursor is carried by continuations only, so a trigger merged into a queued
    continuation keeps it."""
    payload: dict[str, object] = {"aid": aid, "bvid": bvid}
    if offset is not None:
        payload |= {"offset": offset, "pages": pages, "part": part}
    return JobRequest(JobType.COMMENT_FULL, str(aid), Priority.BACKFILL, payload, sort_key=sort_key)
