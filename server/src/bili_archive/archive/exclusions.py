"""F-FAV-7 「不再同步」list: manual deletions skipped by sync, sweeps, rebuild and manual
enqueues until removed from the list."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import ColumnElement, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import Database
from ..db.enums import Priority, ResourceType
from ..db.models import FavoriteFolder, FavoriteItem, SyncExclusion, Video, VideoRevision
from ..jobs.ordering import rescue_key
from ..jobs.queue import JobQueue
from ..jobs.types import JobRequest, JobType, JobView

MANUAL_REASON = "manual"
EXCLUDED_MESSAGE = "该视频已在不再同步列表，请先移出"


def not_excluded(aid: Any) -> ColumnElement[bool]:
    return aid.not_in(select(SyncExclusion.aid))


async def is_excluded(session: AsyncSession, aid: int) -> bool:
    return await session.get(SyncExclusion, aid) is not None


async def excluded_aids(session: AsyncSession) -> set[int]:
    return set(await session.scalars(select(SyncExclusion.aid)))


async def exclude(session: AsyncSession, video: Video) -> SyncExclusion:
    title = await session.scalar(
        select(VideoRevision.title)
        .where(VideoRevision.aid == video.aid)
        .order_by(VideoRevision.captured_at.desc(), VideoRevision.id.desc())
        .limit(1)
    )
    row = await session.get(SyncExclusion, video.aid)
    if row is None:
        row = SyncExclusion(aid=video.aid, bvid=video.bvid, reason=MANUAL_REASON)
        session.add(row)
    row.bvid = video.bvid
    row.title = title
    row.reason = MANUAL_REASON
    await session.flush()
    return row


def _item(row: SyncExclusion) -> dict[str, Any]:
    return {
        "aid": str(row.aid),
        "bvid": row.bvid,
        "title": row.title,
        "reason": row.reason,
        "created_at": row.created_at,
    }


async def list_exclusions(
    session: AsyncSession, q: str | None, page: int, page_size: int
) -> dict[str, Any]:
    query = select(SyncExclusion)
    if q:
        pattern = f"%{q}%"
        query = query.where(
            or_(SyncExclusion.bvid.ilike(pattern), SyncExclusion.title.ilike(pattern))
        )
    total = await session.scalar(select(func.count()).select_from(query.subquery())) or 0
    rows = await session.scalars(
        query.order_by(SyncExclusion.created_at.desc(), SyncExclusion.aid.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": [_item(r) for r in rows],
    }


@dataclass(frozen=True)
class Unexcluded:
    aid: int
    bvid: str
    rescue: JobView | None


async def _monitored_fav_time(session: AsyncSession, aid: int) -> tuple[bool, Any]:
    row = (
        await session.execute(
            select(func.count(), func.max(FavoriteItem.fav_time))
            .join(FavoriteFolder, FavoriteFolder.media_id == FavoriteItem.media_id)
            .where(
                FavoriteFolder.monitored.is_(True),
                FavoriteItem.resource_type == ResourceType.VIDEO,
                FavoriteItem.resource_id == aid,
                FavoriteItem.unfavorited_at.is_(None),
            )
        )
    ).one()
    return bool(row[0]), row[1]


async def unexclude(db: Database, queue: JobQueue, aid: int) -> Unexcluded | None:
    """Drop the entry; still favourited in a monitored folder → P0 rescue right away (the
    rescue recreates the video row of an unknown aid)."""
    async with db.write() as session:
        row = await session.get(SyncExclusion, aid)
        if row is None:
            return None
        bvid = row.bvid
        await session.delete(row)
        monitored, fav_time = await _monitored_fav_time(session, aid)
        if not monitored:
            return Unexcluded(aid, bvid, None)
        payload: dict[str, Any] = {"aid": aid, "bvid": bvid}
        if fav_time is not None:
            payload["fav_time"] = int(fav_time.timestamp())
        job, _ = await queue.enqueue_in(
            session,
            JobRequest(
                JobType.RESCUE,
                str(aid),
                Priority.RESCUE,
                payload,
                sort_key=rescue_key(suspect=False, fav_time=fav_time),
            ),
        )
    return Unexcluded(aid, bvid, job)
