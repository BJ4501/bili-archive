"""Stored page media and cover lookups for the player manifest, MP4 export, subtitles and
covers (F-WEB-2, F-DL-4, F-DL-7)."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db.models import MediaTrack, Page, Video, VideoRevision


async def page_video(session: AsyncSession, cid: int) -> tuple[Page | None, Video | None]:
    """The `Page` for `cid` and its `Video`; either is None when unknown."""
    page = await session.get(Page, cid)
    video = await session.get(Video, page.aid) if page else None
    return page, video


async def page_tracks(session: AsyncSession, cid: int) -> list[MediaTrack]:
    """Every stored `MediaTrack` of the page `cid`."""
    return list(await session.scalars(select(MediaTrack).where(MediaTrack.cid == cid)))


async def latest_cover_path(session: AsyncSession, bvid: str) -> str | None:
    """Cover path of the newest `VideoRevision` of `bvid`, or None."""
    return await session.scalar(
        select(VideoRevision.cover_path)
        .join(Video, Video.aid == VideoRevision.aid)
        .where(Video.bvid == bvid)
        .order_by(VideoRevision.id.desc())
        .limit(1)
    )
