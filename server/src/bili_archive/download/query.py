"""Stored page media lookups for the player manifest, MP4 export and subtitles (F-WEB-2, F-DL-4,
F-DL-7)."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db.models import MediaTrack, Page, Video


async def page_video(session: AsyncSession, cid: int) -> tuple[Page | None, Video | None]:
    """The `Page` for `cid` and its `Video`; either is None when unknown."""
    page = await session.get(Page, cid)
    video = await session.get(Video, page.aid) if page else None
    return page, video


async def page_tracks(session: AsyncSession, cid: int) -> list[MediaTrack]:
    """Every stored `MediaTrack` of the page `cid`."""
    return list(await session.scalars(select(MediaTrack).where(MediaTrack.cid == cid)))
