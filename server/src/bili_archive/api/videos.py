"""Video list, detail, manual rescue, history danmaku backfill and full comment walk (F-WEB-1,
F-WEB-4, F-FAV-6, F-DM-1, F-CM-2)."""

from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel

from ..archive.catalog import (
    MAX_PAGE_SIZE,
    SortField,
    SortOrder,
    VideoFilter,
    aid_of,
    list_videos,
    stat_series,
    video_by_bvid,
    video_detail,
)
from ..archive.removal import delete_video, delete_video_files
from ..bili.bvid import bv2av, is_bvid
from ..comments.query import CommentSort, list_comments, parse_cursor
from ..config import Settings
from ..db import Database
from ..db.enums import ArchiveStatus, Priority, RemoteStatus
from ..jobs.ordering import MANUAL
from ..jobs.queue import JobQueue
from ..jobs.types import JobRequest, JobType
from ..runtime.full_comments import full_comment_request
from ..runtime.history import pending_history
from ..runtime.manual import request_download
from ..settings_store import effective_runtime
from .deps import database, job_queue, require_admin, settings, storage, wake_worker
from .exclusions import reject_excluded
from .params import moment

router = APIRouter(prefix="/api/videos", dependencies=[Depends(require_admin)])
Queue = Annotated[JobQueue, Depends(job_queue)]
Db = Annotated[Database, Depends(database)]
Config = Annotated[Settings, Depends(settings)]


class Owner(BaseModel):
    mid: int | None
    name: str | None


class VideoItem(BaseModel):
    aid: str
    bvid: str
    title: str | None
    cover: str | None
    owner: Owner
    duration: int | None
    pages: int | None
    pubdate: datetime | None
    fav_time: datetime | None
    view: int | None
    remote_status: str
    archive_status: str


class VideoList(BaseModel):
    """Response of `list_videos`: one page of `VideoItem`s and the filtered total."""

    total: int
    page: int
    page_size: int
    items: list[VideoItem]


class DetailOwner(Owner):
    face_path: str | None


class Stat(BaseModel):
    view: int | None
    like: int | None
    coin: int | None
    fav: int | None
    danmaku: int | None
    reply: int | None
    captured_at: datetime


class FolderEntry(BaseModel):
    media_id: int
    title: str
    fav_time: datetime | None
    unfavorited_at: datetime | None


class Revision(BaseModel):
    id: int
    title: str
    desc: str
    tags: list[Any]
    cover_path: str | None
    source: Any
    captured_at: datetime


class Track(BaseModel):
    id: int
    kind: str
    qn: int
    codecid: int | None
    codecs: str | None
    bandwidth: int | None
    width: int | None
    height: int | None
    frame_rate: str | None
    size: int | None
    is_primary: bool
    created_at: datetime


class PageEntry(BaseModel):
    cid: str
    page_no: int
    part_title: str
    duration: int | None
    first_seen_at: datetime
    removed_at: datetime | None
    media_tracks: list[Track]


class VideoDetail(BaseModel):
    """Response of `video_detail` (F-WEB-4)."""

    aid: str
    bvid: str
    title: str | None
    desc: str | None
    tags: list[Any]
    cover: str | None
    url: str
    owner: DetailOwner
    pubdate: datetime | None
    duration: int | None
    remote_status: str
    remote_status_candidate: str | None
    archive_status: str
    incomplete_reason: str | None
    first_seen_at: datetime
    last_checked_at: datetime | None
    stat: Stat | None
    folders: list[FolderEntry]
    revisions: list[Revision]
    pages: list[PageEntry]


def _enums[E: (RemoteStatus, ArchiveStatus)](cls: type[E], value: str | None) -> list[E] | None:
    if not value:
        return None
    try:
        return [cls(v.strip()) for v in value.split(",") if v.strip()]
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc


def _bvid(bvid: str) -> str:
    if not is_bvid(bvid):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid bvid")
    return bvid


@router.get("", response_model=VideoList)
async def videos(
    db: Db,
    q: str | None = None,
    folder: int | None = None,
    up: int | None = None,
    remote_status: str | None = None,
    archive_status: str | None = None,
    qn: int | None = None,
    codec: str | None = None,
    dur_min: int | None = Query(default=None, ge=0),
    dur_max: int | None = Query(default=None, ge=0),
    fav_from: str | None = None,
    fav_to: str | None = None,
    sort: SortField = SortField.FAV_TIME,
    order: SortOrder = SortOrder.DESC,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=30, ge=1, le=MAX_PAGE_SIZE),
) -> dict[str, Any]:
    flt = VideoFilter(
        q=q,
        folder=folder,
        up=up,
        remote_status=_enums(RemoteStatus, remote_status),
        archive_status=_enums(ArchiveStatus, archive_status),
        qn=qn,
        codec=codec,
        dur_min=dur_min,
        dur_max=dur_max,
        fav_from=moment(fav_from),
        fav_to=moment(fav_to),
        sort=sort,
        order=order,
        page=page,
        page_size=page_size,
    )
    async with db.read() as session:
        return await list_videos(session, flt)


@router.get("/{bvid}", response_model=VideoDetail)
async def video(bvid: str, db: Db) -> dict[str, Any]:
    async with db.read() as session:
        detail = await video_detail(session, _bvid(bvid))
    if detail is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown video")
    return detail


@router.delete("/{bvid}")
async def remove(bvid: str, db: Db, request: Request, files: bool = False) -> dict[str, Any]:
    """F-FAV-7: move the video to the 「不再同步」list, cancel its active jobs and delete its
    records; `files=true` also removes /data/videos/…/{bvid}/. Nothing is enqueued."""
    bvid = _bvid(bvid)
    async with db.write() as session:
        video = await video_by_bvid(session, bvid)
        if video is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown video")
        removal = await delete_video(session, video)
    if files:
        await asyncio.to_thread(delete_video_files, storage(request), bvid)
    return {
        "aid": str(removal.aid),
        "bvid": bvid,
        "cancelled_jobs": removal.cancelled_jobs,
        "files_deleted": files,
    }


@router.post("/{bvid}/download", status_code=status.HTTP_202_ACCEPTED)
async def download(bvid: str, db: Db, queue: Queue, request: Request) -> dict[str, Any]:
    """F-FAV-6: manual P1 download; an unknown video is rescued first (P0 -> P1)."""
    bvid = _bvid(bvid)
    await reject_excluded(db, bvid)
    result = await request_download(db, queue, bvid)
    wake_worker(request)
    return {
        "id": result.job.id,
        "type": result.job.type,
        "status": result.job.status.value,
        "created": result.created,
        "aid": str(result.aid),
    }


@router.post("/{bvid}/rescue", status_code=status.HTTP_202_ACCEPTED)
async def rescue(bvid: str, db: Db, queue: Queue, request: Request) -> dict[str, Any]:
    """F-FAV-6: manual P0 rescue of any BV id, ahead of queued rescues; P1 download follows."""
    bvid = _bvid(bvid)
    await reject_excluded(db, bvid)
    async with db.read() as session:
        known = await aid_of(session, bvid)
    aid = known or bv2av(bvid)
    job, created = await queue.enqueue(
        JobRequest(
            JobType.RESCUE,
            str(aid),
            Priority.RESCUE,
            {"aid": aid, "bvid": bvid},
            sort_key=MANUAL,
        )
    )
    wake_worker(request)
    return {"id": job.id, "status": job.status.value, "created": created, "aid": str(aid)}


@router.post("/{bvid}/danmaku/history", status_code=status.HTTP_202_ACCEPTED)
async def danmaku_history(
    bvid: str, db: Db, config: Config, queue: Queue, request: Request
) -> dict[str, Any]:
    """F-DM-1: queue the P4 history backfill now, ahead of other backfills."""
    bvid = _bvid(bvid)
    await reject_excluded(db, bvid)
    if not (await effective_runtime(db, config)).history_danmaku_enabled:
        raise HTTPException(status.HTTP_409_CONFLICT, "history danmaku is disabled")
    async with db.read() as session:
        aid = await aid_of(session, bvid)
        if aid is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown video")
        pending = await pending_history(session, aids=[aid])
    if not pending:
        raise HTTPException(status.HTTP_409_CONFLICT, "no page awaits history backfill")
    job, created = await queue.enqueue(replace(pending[0], sort_key=MANUAL))
    wake_worker(request)
    return {"id": job.id, "status": job.status.value, "created": created, "aid": str(aid)}


@router.post("/{bvid}/comments/full", status_code=status.HTTP_202_ACCEPTED)
async def comments_full(bvid: str, db: Db, queue: Queue, request: Request) -> dict[str, Any]:
    """F-CM-2: queue the P4 full comment walk now, ahead of other backfills, whatever the
    folder setting; a finished walk is done again."""
    bvid = _bvid(bvid)
    await reject_excluded(db, bvid)
    async with db.read() as session:
        video = await video_by_bvid(session, bvid)
    if video is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown video")
    if video.remote_status is not RemoteStatus.NORMAL:
        raise HTTPException(status.HTTP_409_CONFLICT, "comments of this video are unavailable")
    job, created = await queue.enqueue(full_comment_request(video.aid, bvid, sort_key=MANUAL))
    wake_worker(request)
    return {"id": job.id, "status": job.status.value, "created": created, "aid": str(video.aid)}


@router.get("/{bvid}/stats/series")
async def stats_series(
    bvid: str,
    db: Db,
    start: Annotated[str | None, Query(alias="from")] = None,
    end: Annotated[str | None, Query(alias="to")] = None,
) -> dict[str, Any]:
    """M3 stat curves: the video's stat_snapshot rows within [from, to]."""
    bvid = _bvid(bvid)
    since, until = moment(start), moment(end)
    async with db.read() as session:
        aid = await aid_of(session, bvid)
        if aid is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown video")
        items = await stat_series(session, aid, since, until)
    return {"aid": str(aid), "bvid": bvid, "items": items}


@router.get("/{bvid}/comments")
async def comments(
    bvid: str, db: Db, sort: CommentSort = CommentSort.HOT, cursor: str | None = None
) -> dict[str, Any]:
    """Stored top-level comments (F-WEB-4); `cursor` is the opaque `next_cursor`."""
    bvid = _bvid(bvid)
    try:
        offset = parse_cursor(cursor)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
    async with db.read() as session:
        video = await video_by_bvid(session, bvid)
        if video is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown video")
        return await list_comments(session, video, sort, offset)
