"""Per-page player resources (F-WEB-2)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select

from ..db import Database
from ..db.enums import TrackKind
from ..db.models import MediaTrack, Page, Video
from ..download.mpd import build_mpd
from .deps import require_admin

router = APIRouter(prefix="/api/pages", dependencies=[Depends(require_admin)])
MPD_TYPE = "application/dash+xml"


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
