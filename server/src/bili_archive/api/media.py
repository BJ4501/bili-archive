"""Media files (PRD §5.1/§5.3): track bytes with Range, on-demand MP4 export. Access by admin
session, Bearer token (`us:read`) or signed URL."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse
from sqlalchemy import select

from ..admin import SESSION_COOKIE
from ..archive.storage import Storage
from ..db import Database
from ..db.enums import TrackKind
from ..db.models import MediaTrack, Page, Video
from ..download.export import export_mp4, pick_audio, pick_video
from ..settings_store import effective_runtime
from ..tokens import SCOPE_READ, UrlSigner, active_token, bearer_token
from .deps import admin_auth

router = APIRouter(prefix="/media")


def _db(request: Request) -> Database:
    return request.app.state.db


def _storage(request: Request) -> Storage:
    return Storage(request.app.state.settings.data_dir)


Db = Annotated[Database, Depends(_db)]


def _signed_params(request: Request) -> tuple[int, int, str] | None:
    params = request.query_params
    exp, tid, sig = params.get("exp"), params.get("tid"), params.get("sig")
    if not (exp and tid and sig and exp.isdigit() and tid.isdigit()):
        return None
    return int(exp), int(tid), sig


async def require_media_access(request: Request, db: Db) -> None:
    if admin_auth(request).validate(request.cookies.get(SESSION_COOKIE)):
        return
    scheme, _, credential = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "bearer" and credential:
        async with db.read() as session:
            if await bearer_token(session, credential.strip(), SCOPE_READ):
                return
    if signed := _signed_params(request):
        exp, tid, sig = signed
        signer: UrlSigner = request.app.state.url_signer
        if signer.verify(request.url.path, exp, tid, sig, datetime.now(UTC)):
            async with db.read() as session:
                if await active_token(session, tid):
                    return
    raise HTTPException(status.HTTP_401_UNAUTHORIZED, "media access denied")


Access = Depends(require_media_access)


@router.api_route("/track/{track_id}", methods=["GET", "HEAD"], dependencies=[Access])
async def track(track_id: int, request: Request, db: Db) -> FileResponse:
    async with db.read() as session:
        row = await session.get(MediaTrack, track_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown track")
    path = _storage(request).resolve(row.path)
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "track file missing")
    media_type = "video/mp4" if row.kind is TrackKind.VIDEO else "audio/mp4"
    return FileResponse(path, media_type=media_type)


@router.get("/export/{cid}.mp4", dependencies=[Access])
async def export(cid: int, request: Request, db: Db, qn: int | None = None) -> FileResponse:
    async with db.read() as session:
        page = await session.get(Page, cid)
        video = await session.get(Video, page.aid) if page else None
        tracks = list(await session.scalars(select(MediaTrack).where(MediaTrack.cid == cid)))
    if page is None or video is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown page")
    runtime = await effective_runtime(db, request.app.state.settings)
    chosen = pick_video(tracks, qn, runtime.codec_preference)
    if chosen is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no video track")
    path = await export_mp4(
        _storage(request), request.app.state.services.media, chosen, pick_audio(tracks)
    )
    filename = f"{video.bvid}_p{page.page_no}_{chosen.bili_id}.mp4"
    return FileResponse(path, media_type="video/mp4", filename=filename)
