"""Danmaku time-window queries for the player and exports (F-WEB-3)."""

from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db.models import Danmaku, Page


async def page_aid(session: AsyncSession, cid: int) -> int | None:
    """The aid owning page `cid`, or None when the page is unknown."""
    page = await session.get(Page, cid)
    return page.aid if page else None


async def window(
    session: AsyncSession, cid: int, from_ms: int | None = None, to_ms: int | None = None
) -> list[Danmaku]:
    """Danmaku with from_ms <= progress_ms < to_ms (open-ended when a bound is None)."""
    query = select(Danmaku).where(Danmaku.cid == cid)
    if from_ms is not None:
        query = query.where(Danmaku.progress_ms >= from_ms)
    if to_ms is not None:
        query = query.where(Danmaku.progress_ms < to_ms)
    return list(await session.scalars(query.order_by(Danmaku.progress_ms, Danmaku.dmid)))


def as_json(dm: Danmaku) -> dict[str, Any]:
    return {
        "dmid": str(dm.dmid),
        "progress_ms": dm.progress_ms,
        "mode": dm.mode,
        "fontsize": dm.fontsize,
        "color": dm.color,
        "ctime": int(dm.ctime.timestamp()) if dm.ctime else None,
        "mid_hash": dm.mid_hash,
        "content": dm.content,
        "pool": dm.pool,
        "weight": dm.weight,
        "attr": dm.attr,
    }
