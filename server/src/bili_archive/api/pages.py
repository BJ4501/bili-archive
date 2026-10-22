"""Per-page player resources (F-WEB-2, F-WEB-3, F-DM-5, F-DL-7)."""

from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse
from sqlalchemy import select

from ..archive.storage import Storage
from ..danmaku.export import to_ass, to_xml
from ..danmaku.query import as_json, window
from ..db import Database
from ..db.enums import TrackKind
from ..db.models import MediaTrack, Page, Video
from ..download.mpd import build_mpd
from ..download.subtitles import safe_lang
from .deps import require_admin

router = APIRouter(prefix="/api/pages", dependencies=[Depends(require_admin)])
MPD_TYPE = "application/dash+xml"
VTT_TYPE = "text/vtt; charset=utf-8"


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


async def _subtitle_dir(request: Request, cid: int) -> tuple[Path, str]:
    db: Database = request.app.state.db
    async with db.read() as session:
        page = await session.get(Page, cid)
        video = await session.get(Video, page.aid) if page else None
    if page is None or video is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown page")
    return Storage(request.app.state.settings.data_dir).subtitle_dir(video.bvid), f"{cid}."


@router.get("/{cid}/subtitles")
async def subtitles(cid: int, request: Request) -> list[dict[str, str]]:
    """WebVTT subtitles stored as subtitles/{cid}.{lang}.vtt."""
    folder, prefix = await _subtitle_dir(request, cid)
    langs = sorted(
        lang
        for path in (folder.glob(f"{prefix}*.vtt") if folder.is_dir() else [])
        if (lang := path.name.removeprefix(prefix).removesuffix(".vtt")) == safe_lang(lang)
    )
    return [{"lang": lang, "url": f"/api/pages/{cid}/subtitles/{lang}.vtt"} for lang in langs]


@router.get("/{cid}/subtitles/{lang}.vtt")
async def subtitle(cid: int, lang: str, request: Request) -> FileResponse:
    if lang != safe_lang(lang):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "bad subtitle language")
    folder, prefix = await _subtitle_dir(request, cid)
    path = folder / f"{prefix}{lang}.vtt"
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "subtitle not found")
    return FileResponse(path, media_type=VTT_TYPE)
