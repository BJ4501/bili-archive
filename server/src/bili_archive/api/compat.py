"""Userscript compatibility API (PRD §5.2): bilibili-shaped `{code, message, ttl, data}`,
Bearer `us:read` (`us:enqueue` for enqueue), admin session also accepted (§5.3)."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable, Coroutine, Mapping
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from starlette.exceptions import HTTPException

from ..archive.storage import Storage
from ..bili.bvid import is_bvid
from ..bili.reply import ReplyMode
from ..compat.danmaku import encode_segment, segment_rows, segment_total
from ..compat.lookup import lookup_data
from ..compat.playurl import MediaMode, TrackUrl, playurl_data, proxy_url
from ..compat.records import Archived, load_archived, page_for_oid, video_for_oid
from ..compat.replies import latest_snapshot_page, main_data, parse_pagination, reply_data
from ..compat.subtitles import BCC_EXT, VTT_EXT, subtitle_file
from ..compat.view import view_data, view_sources
from ..db.models import ApiToken, MediaTrack, Page, Video
from ..download.subtitles import safe_lang, vtt_to_bcc
from ..runtime.manual import request_download
from ..settings_store import effective_runtime
from ..tokens import SCOPE_ENQUEUE, SCOPE_READ, SCOPES, UrlSigner
from .deps import database, job_queue, require_scope, scoped_token, wake_worker
from .exclusions import reject_excluded

JSON_TYPE = "application/json; charset=utf-8"
PROTOBUF_TYPE = "application/octet-stream"
ERROR_CODES = {400: -400, 401: -101, 403: -403, 404: -404, 422: -400}


def envelope(data: Any, code: int = 0, message: str = "0") -> dict[str, Any]:
    return {"code": code, "message": message, "ttl": 1, "data": data}


def error_response(
    status_code: int, message: str, headers: Mapping[str, str] | None = None
) -> JSONResponse:
    code = ERROR_CODES.get(status_code, -500)
    return JSONResponse(
        envelope(None, code, message), status_code=status_code, headers=dict(headers or {})
    )


class CompatRoute(APIRoute):
    """Errors raised by dependencies or handlers keep their HTTP status but use the envelope."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def guarded(request: Request) -> Response:
            try:
                return await handler(request)
            except HTTPException as exc:
                return error_response(exc.status_code, str(exc.detail), exc.headers)
            except RequestValidationError:
                return error_response(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid request")

        return guarded


def compat_scope(scope: str) -> Callable[[Request], Awaitable[ApiToken | None]]:
    """401 without a usable credential; 403 for a valid token lacking `scope`."""
    base = require_scope(scope)

    async def dependency(request: Request) -> ApiToken | None:
        try:
            return await base(request)
        except HTTPException as exc:
            for other in SCOPES - {scope}:
                if await scoped_token(request, other):
                    raise HTTPException(status.HTTP_403_FORBIDDEN, f"{scope} required") from exc
            raise

    return dependency


router = APIRouter(prefix="/compat", route_class=CompatRoute)
Reader = Annotated[ApiToken | None, Depends(compat_scope(SCOPE_READ))]
Enqueuer = Annotated[ApiToken | None, Depends(compat_scope(SCOPE_ENQUEUE))]


def not_found(what: str = "not archived") -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, what)


def checked_bvid(bvid: str) -> str:
    if not is_bvid(bvid):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "invalid bvid")
    return bvid


def storage(request: Request) -> Storage:
    return Storage(request.app.state.settings.data_dir)


async def archived_or_404(request: Request, bvid: str) -> Archived:
    async with database(request).read() as session:
        archived = await load_archived(session, checked_bvid(bvid))
    if archived is None:
        raise not_found()
    return archived


@router.get("/lookup")
async def lookup(bvid: str, request: Request, _: Reader) -> dict[str, Any]:
    """F-US-3: archived pages, local qualities and subtitles; 404 when not archived."""
    archived = await archived_or_404(request, bvid)
    return envelope(lookup_data(archived, storage(request)))


@router.get("/view")
async def view(bvid: str, request: Request, _: Reader) -> dict[str, Any]:
    """F-US-7: `data` of /x/web-interface/view."""
    archived = await archived_or_404(request, bvid)
    async with database(request).read() as session:
        sources = await view_sources(session, archived)
    return envelope(view_data(archived, sources))


async def track_urls(request: Request, mode: MediaMode, token: ApiToken | None) -> TrackUrl:
    """proxy: placeholder URLs fetched by the script (F-US-6); direct: signed /media/track URLs
    bound to the calling token (§5.3)."""
    if mode is MediaMode.PROXY:
        return proxy_url
    if token is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "direct mode needs a Bearer token")
    runtime = await effective_runtime(database(request), request.app.state.settings)
    base_url = runtime.public_base_url or str(request.base_url).rstrip("/")
    signer: UrlSigner = request.app.state.url_signer
    now = datetime.now(UTC)

    def signed(track: MediaTrack) -> str:
        return signer.url(base_url, f"/media/track/{track.id}", token.id, now)

    return signed


@router.get("/playurl")
async def playurl(
    bvid: str,
    cid: int,
    request: Request,
    token: Reader,
    qn: int | None = None,
    mode: MediaMode = MediaMode.PROXY,
) -> dict[str, Any]:
    """F-US-5: `data` of /x/player/wbi/playurl with only local qualities; no `durl`."""
    archived = await archived_or_404(request, bvid)
    page = archived.page(cid)
    if page is None:
        raise not_found("unknown cid")
    url_for = await track_urls(request, mode, token)
    runtime = await effective_runtime(database(request), request.app.state.settings)
    data = playurl_data(archived, page, qn, url_for, list(runtime.codec_preference))
    if data is None:
        raise not_found("no local tracks")
    return envelope(data)


@router.get("/dm/seg.so")
async def dm_segment(
    oid: int,
    segment_index: int,
    request: Request,
    _: Reader,
    pid: int | None = None,
) -> Response:
    """F-US-8: 6-minute segment `segment_index` (1-based) from all stored danmaku; past the
    last segment an empty 304 like bilibili."""
    if segment_index < 1:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "bad segment_index")
    async with database(request).read() as session:
        page = await page_for_oid(session, oid, pid)
        video = await session.get(Video, page.aid) if page else None
        if page is None or video is None:
            raise not_found()
        if segment_index > segment_total(page, video.duration):
            return Response(status_code=status.HTTP_304_NOT_MODIFIED)
        limit = request.app.state.settings.compat_dm_seg_limit
        rows = await segment_rows(session, page.cid, segment_index, limit)
    return Response(encode_segment(rows), media_type=PROTOBUF_TYPE)


async def snapshot_page(request: Request, video: Video) -> dict[str, Any] | None:
    return await asyncio.to_thread(latest_snapshot_page, storage(request), video.bvid)


@router.get("/reply/main")
async def reply_main(
    oid: int,
    request: Request,
    _: Reader,
    mode: ReplyMode = ReplyMode.HOT,
    pagination_str: str | None = None,
) -> dict[str, Any]:
    """F-US-9: `data` of /x/v2/reply/wbi/main; mode 3 hot, mode 2 by time."""
    try:
        offset = parse_pagination(pagination_str, mode)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "bad pagination_str") from exc
    async with database(request).read() as session:
        video = await video_for_oid(session, oid)
        if video is None:
            raise not_found()
        snapshot = await snapshot_page(request, video)
        return envelope(await main_data(session, video, mode, offset, snapshot))


@router.get("/reply/reply")
async def reply_reply(
    oid: int,
    root: int,
    request: Request,
    _: Reader,
    pn: Annotated[int, Query(ge=1)] = 1,
    ps: Annotated[int, Query(ge=1, le=49)] = 10,
) -> dict[str, Any]:
    """F-US-9: `data` of /x/v2/reply/reply from the stored sub-replies of `root`."""
    async with database(request).read() as session:
        video = await video_for_oid(session, oid)
        if video is None:
            raise not_found()
        snapshot = await snapshot_page(request, video)
        data = await reply_data(session, video, root, pn, ps, snapshot)
    if data is None:
        raise not_found("unknown root")
    return envelope(data)


@router.get("/subtitle/{cid}/{lang}.json")
async def subtitle(cid: int, lang: str, request: Request, _: Reader) -> Response:
    """F-US-10: BCC JSON; the stored .bcc.json as is, else converted from the .vtt."""
    if lang != safe_lang(lang):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "bad subtitle language")
    async with database(request).read() as session:
        page = await session.get(Page, cid)
        video = await session.get(Video, page.aid) if page else None
    if video is None:
        raise not_found()
    store = storage(request)
    if bcc := subtitle_file(store, video.bvid, cid, lang, BCC_EXT):
        return Response(await asyncio.to_thread(bcc.read_bytes), media_type=JSON_TYPE)
    if vtt := subtitle_file(store, video.bvid, cid, lang, VTT_EXT):
        text = await asyncio.to_thread(vtt.read_text, encoding="utf-8")
        body = json.dumps(vtt_to_bcc(text, lang), ensure_ascii=False)
        return Response(body, media_type=JSON_TYPE)
    raise not_found("subtitle not found")


@router.post("/enqueue", status_code=status.HTTP_202_ACCEPTED)
async def enqueue(bvid: str, request: Request, _: Enqueuer) -> dict[str, Any]:
    """F-US-12: same as the admin download button; repeated calls reuse the active job."""
    bvid = checked_bvid(bvid)
    await reject_excluded(database(request), bvid)
    result = await request_download(database(request), job_queue(request), bvid)
    wake_worker(request)
    return envelope(
        {
            "id": result.job.id,
            "type": result.job.type,
            "status": result.job.status.value,
            "created": result.created,
            "aid": result.aid,
            "bvid": bvid,
        }
    )
