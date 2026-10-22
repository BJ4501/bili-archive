"""Archived rows behind a /compat request."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.metadata import latest_revision
from ..db.enums import TrackKind
from ..db.models import MediaTrack, Page, Video, VideoRevision


@dataclass(frozen=True)
class Archived:
    video: Video
    pages: list[Page]
    latest: VideoRevision | None
    tracks: dict[int, list[MediaTrack]] = field(default_factory=dict)

    def page(self, cid: int) -> Page | None:
        return next((p for p in self.pages if p.cid == cid), None)

    def video_tracks(self, cid: int) -> list[MediaTrack]:
        return [t for t in self.tracks.get(cid, []) if t.kind is TrackKind.VIDEO]

    def audio_tracks(self, cid: int) -> list[MediaTrack]:
        return [t for t in self.tracks.get(cid, []) if t.kind is TrackKind.AUDIO]

    @property
    def live_pages(self) -> list[Page]:
        return [p for p in self.pages if p.removed_at is None]


async def load_archived(session: AsyncSession, bvid: str) -> Archived | None:
    video = await session.scalar(select(Video).where(Video.bvid == bvid))
    if video is None:
        return None
    pages = list(
        await session.scalars(
            select(Page).where(Page.aid == video.aid).order_by(Page.page_no, Page.cid)
        )
    )
    tracks: dict[int, list[MediaTrack]] = defaultdict(list)
    rows = await session.scalars(
        select(MediaTrack)
        .where(MediaTrack.cid.in_([p.cid for p in pages]))
        .order_by(MediaTrack.bili_id.desc(), MediaTrack.codecid, MediaTrack.id)
    )
    for track in rows:
        tracks[track.cid].append(track)
    return Archived(video, pages, await latest_revision(session, video.aid), dict(tracks))


def qualities(tracks: list[MediaTrack]) -> list[int]:
    return sorted({t.bili_id for t in tracks}, reverse=True)


async def video_for_oid(session: AsyncSession, oid: int) -> Video | None:
    """`reply/*` oid (PRD §5.2): an aid, also accepted as a cid of the video."""
    if video := await session.get(Video, oid):
        return video
    page = await session.get(Page, oid)
    return await session.get(Video, page.aid) if page else None


async def page_for_oid(session: AsyncSession, oid: int, pid: int | None = None) -> Page | None:
    """`dm/seg.so` oid (PRD §5.2): a cid (with `pid`=aid when given), also accepted as an aid
    meaning its first live page."""
    page = await session.get(Page, oid)
    if page is not None:
        return page if pid in (None, page.aid) else None
    return await session.scalar(
        select(Page)
        .where(Page.aid == oid, Page.removed_at.is_(None))
        .order_by(Page.page_no, Page.cid)
        .limit(1)
    )
