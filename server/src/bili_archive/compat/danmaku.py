"""`/compat/dm/seg.so` (F-US-8): archived danmaku as a protobuf `DmSegMobileReply` segment."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from ..bili.dm import SEGMENT_SECONDS, DmSegMobileReply, segment_count
from ..danmaku.query import window
from ..db.models import Danmaku, Page

SEGMENT_MS = SEGMENT_SECONDS * 1000


def segment_total(page: Page, video_duration: int | None) -> int:
    return segment_count(page.duration or video_duration)


def capped(rows: list[Danmaku], limit: int) -> list[Danmaku]:
    """Above `limit`, keep the heaviest (then newest) danmaku, still in playback order."""
    if len(rows) <= limit:
        return rows
    kept = sorted(rows, key=lambda d: (-d.weight, -d.dmid))[:limit]
    return sorted(kept, key=lambda d: (d.progress_ms, d.dmid))


async def segment_rows(session: AsyncSession, cid: int, index: int, limit: int) -> list[Danmaku]:
    start = (index - 1) * SEGMENT_MS
    return capped(await window(session, cid, start, start + SEGMENT_MS), limit)


def encode_segment(rows: list[Danmaku]) -> bytes:
    reply = DmSegMobileReply()
    for dm in rows:
        elem = reply.elems.add()
        elem.id = dm.dmid
        elem.idStr = str(dm.dmid)
        elem.progress = dm.progress_ms
        elem.mode = dm.mode
        elem.fontsize = dm.fontsize
        elem.color = dm.color
        elem.midHash = dm.mid_hash or ""
        elem.content = dm.content
        elem.ctime = int(dm.ctime.timestamp()) if dm.ctime else 0
        elem.weight = dm.weight
        elem.pool = dm.pool
        elem.attr = dm.attr
    return reply.SerializeToString()
