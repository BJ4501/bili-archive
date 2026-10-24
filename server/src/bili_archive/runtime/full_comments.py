"""P4 full comment mode jobs (F-CM-2, F-JOB-1): requests and when to enqueue them."""

from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.exclusions import not_excluded
from ..comments.service import FullCursor
from ..db import Database
from ..db.enums import Priority, RemoteStatus, ResourceType
from ..db.models import FavoriteFolder, FavoriteItem, Video
from ..jobs.queue import JobQueue
from ..jobs.types import JobRequest, JobType, JobView
from .history import fav_sort_key


def full_comment_request(
    aid: int, bvid: str, *, sort_key: int = 0, cursor: FullCursor | None = None
) -> JobRequest:
    """The cursor (phase, TIME offset, frozen nested roots and index) is carried by
    continuations only, so a trigger merged into a queued continuation keeps it."""
    payload: dict[str, object] = {"aid": aid, "bvid": bvid}
    if cursor is not None:
        payload |= cursor.payload()
    return JobRequest(JobType.COMMENT_FULL, str(aid), Priority.BACKFILL, payload, sort_key=sort_key)


async def pending_full_comments(
    session: AsyncSession, *, aids: Sequence[int] | None = None, media_id: int | None = None
) -> list[JobRequest]:
    """Normal videos still favourited in a monitored full-comment-mode folder whose full walk
    has not finished and not excluded (F-FAV-7), newest favourite first."""
    query = (
        select(Video.aid, Video.bvid, func.max(FavoriteItem.fav_time).label("fav_time"))
        .join(
            FavoriteItem,
            (FavoriteItem.resource_id == Video.aid)
            & (FavoriteItem.resource_type == ResourceType.VIDEO)
            & FavoriteItem.unfavorited_at.is_(None),
        )
        .join(FavoriteFolder, FavoriteFolder.media_id == FavoriteItem.media_id)
        .where(
            FavoriteFolder.monitored.is_(True),
            FavoriteFolder.full_comment_mode.is_(True),
            Video.comment_full_fetched_at.is_(None),
            Video.remote_status == RemoteStatus.NORMAL,
            not_excluded(Video.aid),
        )
        .group_by(Video.aid, Video.bvid)
    )
    if aids is not None:
        query = query.where(Video.aid.in_(aids))
    if media_id is not None:
        query = query.where(FavoriteFolder.media_id == media_id)
    query = query.order_by(func.max(FavoriteItem.fav_time).desc().nulls_last(), Video.aid)
    rows = await session.execute(query)
    return [
        full_comment_request(aid, bvid, sort_key=fav_sort_key(fav_time))
        for aid, bvid, fav_time in rows
    ]


async def sweep_full_comments(db: Database, queue: JobQueue) -> list[JobView]:
    """Startup sweep: queue every pending full walk, newest favourite first."""
    created = []
    async with db.write() as session:
        for request in await pending_full_comments(session):
            job, new = await queue.enqueue_in(session, request)
            if new:
                created.append(job)
    return created
