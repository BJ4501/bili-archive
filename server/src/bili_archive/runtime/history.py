"""P4 history danmaku backfill jobs (F-DM-1, F-JOB-1): requests and when to enqueue them."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date, datetime

from sqlalchemy import String, cast, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.exclusions import not_excluded
from ..db import Database
from ..db.enums import Priority, RefreshTarget, ResourceType
from ..db.models import FavoriteItem, Page, RefreshSchedule, Video
from ..jobs.queue import JobQueue
from ..jobs.types import JobRequest, JobType, JobView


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


def fav_sort_key(fav_time: datetime | None) -> int:
    """Newest favourite first."""
    return -int(fav_time.timestamp()) if fav_time is not None else 0


async def pending_history(
    session: AsyncSession, *, aids: Sequence[int] | None = None, after_full_fetch: bool = False
) -> list[JobRequest]:
    """Videos with an active page whose history backfill is not done; `after_full_fetch`
    keeps only those that already had a non-snapshot danmaku fetch. Excluded aids never
    qualify (F-FAV-7)."""
    pending = exists().where(
        Page.aid == Video.aid, Page.removed_at.is_(None), Page.history_done_at.is_(None)
    )
    fav = (
        select(FavoriteItem.resource_id, func.max(FavoriteItem.fav_time).label("fav_time"))
        .where(FavoriteItem.resource_type == ResourceType.VIDEO)
        .group_by(FavoriteItem.resource_id)
        .subquery()
    )
    query = (
        select(Video.aid, Video.bvid, fav.c.fav_time)
        .outerjoin(fav, fav.c.resource_id == Video.aid)
        .where(pending, not_excluded(Video.aid))
    )
    if aids is not None:
        query = query.where(Video.aid.in_(aids))
    if after_full_fetch:
        query = query.join(
            RefreshSchedule,
            (RefreshSchedule.target_type == RefreshTarget.DANMAKU)
            & (RefreshSchedule.target_id == cast(Video.aid, String)),
        ).where(RefreshSchedule.last_ok_at.is_not(None))
    query = query.order_by(fav.c.fav_time.desc().nulls_last(), Video.aid)
    rows = await session.execute(query)
    return [
        history_request(aid, bvid, sort_key=fav_sort_key(fav_time)) for aid, bvid, fav_time in rows
    ]


async def sweep_history(db: Database, queue: JobQueue) -> list[JobView]:
    """Startup sweep: queue the backfill of every video that already had a full danmaku fetch
    and still has a page pending, newest favourite first."""
    created = []
    async with db.write() as session:
        for request in await pending_history(session, after_full_fetch=True):
            job, new = await queue.enqueue_in(session, request)
            if new:
                created.append(job)
    return created
