"""Per-page player resources (F-WEB-2, F-WEB-3, F-DM-5)."""

from __future__ import annotations

from enum import StrEnum
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy import select

from ..danmaku.export import to_ass, to_xml
from ..danmaku.query import as_json, window
from ..db import Database
from ..db.enums import TrackKind
from ..db.models import MediaTrack, Page, Video
from ..download.mpd import build_mpd
from .deps import require_admin

router = APIRouter(prefix="/api/pages", dependencies=[Depends(require_admin)])
MPD_TYPE = "application/dash+xml"


class DanmakuFormat(StrEnum):
    JSON = "json"
    XML = "xml"
    ASS = "ass"


@router.get("/{cid}/manifest.mpd")
async def manifest(cid: int, request: Request, qn: int | None = None) -> Response:
    db: Database = request.app.state.db
    async with db.read() as session:
        page = await session.get(Page, cid)
        video = await session.get(Video, page.aid) if page else None
        tracks = list(await session.scalars(select(MediaTrack).where(MediaTrack.cid == cid)))
    if page is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown page")
    if qn is not None:
        tracks = [t for t in tracks if t.kind is TrackKind.AUDIO or t.bili_id == qn]
    if not any(t.kind is TrackKind.VIDEO for t in tracks):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no video track")
    duration = page.duration or (video.duration if video else None) or 0
    body = build_mpd(tracks, float(duration), lambda t: f"/media/track/{t.id}")
    return Response(body, media_type=MPD_TYPE)


def _ms(seconds: float | None) -> int | None:
    return None if seconds is None else round(seconds * 1000)


@router.get("/{cid}/danmaku", response_model=None)
async def danmaku(
    cid: int,
    request: Request,
    from_: float | None = Query(default=None, alias="from", ge=0),
    to: float | None = Query(default=None, ge=0),
    format: DanmakuFormat = DanmakuFormat.JSON,
) -> dict[str, Any] | Response:
    """Time window in seconds: from <= t < to."""
    db: Database = request.app.state.db
    async with db.read() as session:
        page = await session.get(Page, cid)
        if page is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown page")
        items = await window(session, cid, _ms(from_), _ms(to))
    if format is DanmakuFormat.XML:
        return Response(to_xml(cid, items), media_type="application/xml")
    if format is DanmakuFormat.ASS:
        headers = {"Content-Disposition": f'attachment; filename="{cid}.ass"'}
        return Response(to_ass(items), media_type="text/x-ssa; charset=utf-8", headers=headers)
    return {
        "cid": str(cid),
        "aid": str(page.aid),
        "from": from_,
        "to": to,
        "count": len(items),
        "items": [as_json(dm) for dm in items],
    }
