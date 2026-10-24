"""Video list/detail queries and stat series (F-WEB-1, F-WEB-4; PRD §5.1, M3 stat curves)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    ColumnElement,
    Select,
    Text,
    cast,
    column,
    exists,
    func,
    literal_column,
    or_,
    select,
    table,
)
from sqlalchemy.ext.asyncio import AsyncSession

from ..db.enums import ArchiveStatus, RemoteStatus, ResourceType, TrackKind
from ..db.fts import MIN_TRIGRAM_CHARS, VIDEO_FTS, phrase
from ..db.models import (
    BiliUser,
    FavoriteFolder,
    FavoriteItem,
    MediaTrack,
    Page,
    StatSnapshot,
    Video,
    VideoRevision,
)

CODEC_IDS = {"avc": 7, "hevc": 12, "av1": 13}
MAX_PAGE_SIZE = 100


class SortField(StrEnum):
    FAV_TIME = "fav_time"
    PUBDATE = "pubdate"
    VIEW = "view"
    DURATION = "duration"


class SortOrder(StrEnum):
    ASC = "asc"
    DESC = "desc"


@dataclass(frozen=True)
class VideoFilter:
    q: str | None = None
    folder: int | None = None
    up: int | None = None
    remote_status: list[RemoteStatus] | None = None
    archive_status: list[ArchiveStatus] | None = None
    qn: int | None = None
    codec: str | None = None
    dur_min: int | None = None
    dur_max: int | None = None
    fav_from: datetime | None = None
    fav_to: datetime | None = None
    sort: SortField = SortField.FAV_TIME
    order: SortOrder = SortOrder.DESC
    page: int = 1
    page_size: int = 30


def _active_fav(folder: int | None) -> list[ColumnElement[bool]]:
    clauses = [
        FavoriteItem.resource_type == ResourceType.VIDEO,
        FavoriteItem.resource_id == Video.aid,
        FavoriteItem.unfavorited_at.is_(None),
    ]
    if folder is not None:
        clauses.append(FavoriteItem.media_id == folder)
    return clauses


def _latest_revision_ids() -> Any:
    return (
        select(VideoRevision.aid, func.max(VideoRevision.id).label("rid"))
        .group_by(VideoRevision.aid)
        .subquery()
    )


def _track_exists(*clauses: ColumnElement[bool]) -> ColumnElement[bool]:
    return exists(
        select(MediaTrack.id)
        .join(Page, Page.cid == MediaTrack.cid)
        .where(Page.aid == Video.aid, MediaTrack.kind == TrackKind.VIDEO, *clauses)
    )


def _filters(f: VideoFilter, revision: Any, fav_time: Any) -> list[ColumnElement[bool]]:
    clauses: list[ColumnElement[bool]] = []
    if f.folder is not None:
        clauses.append(exists(select(FavoriteItem.media_id).where(*_active_fav(f.folder))))
    if f.up is not None:
        clauses.append(Video.owner_mid == f.up)
    if f.remote_status:
        clauses.append(Video.remote_status.in_(f.remote_status))
    if f.archive_status:
        clauses.append(Video.archive_status.in_(f.archive_status))
    if f.qn is not None:
        clauses.append(_track_exists(MediaTrack.bili_id == f.qn))
    if f.codec:
        codec_id = CODEC_IDS.get(f.codec.lower())
        clauses.append(
            _track_exists(MediaTrack.codecid == codec_id)
            if codec_id is not None
            else _track_exists(MediaTrack.codecs.like(f"{f.codec}%"))
        )
    if f.dur_min is not None:
        clauses.append(Video.duration >= f.dur_min)
    if f.dur_max is not None:
        clauses.append(Video.duration <= f.dur_max)
    if f.fav_from is not None:
        clauses.append(fav_time >= f.fav_from)
    if f.fav_to is not None:
        clauses.append(fav_time <= f.fav_to)
    if f.q and f.q.strip():
        clauses.append(_search(f.q.strip(), revision))
    return clauses


def _search(q: str, revision: Any) -> ColumnElement[bool]:
    """F-WEB-1: FTS5 trigram MATCH from 3 characters, LIKE below that."""
    if len(q) >= MIN_TRIGRAM_CHARS:
        fts = table(VIDEO_FTS, column("rowid"))
        matches = select(fts.c.rowid).where(literal_column(VIDEO_FTS).op("MATCH")(phrase(q)))
        return Video.aid.in_(matches)
    pattern = f"%{q}%"
    return or_(
        revision.c.title.like(pattern),
        revision.c.desc.like(pattern),
        cast(revision.c.tags_json, Text).like(pattern),
        BiliUser.uname.like(pattern),
    )


def _list_query(f: VideoFilter) -> tuple[Select[Any], Select[Any]]:
    latest = _latest_revision_ids()
    revision = (
        select(
            VideoRevision.aid,
            VideoRevision.title,
            VideoRevision.desc,
            VideoRevision.tags_json,
            VideoRevision.cover_path,
        )
        .join(latest, latest.c.rid == VideoRevision.id)
        .subquery()
    )
    fav_time = (
        select(func.max(FavoriteItem.fav_time)).where(*_active_fav(f.folder)).scalar_subquery()
    )
    view = (
        select(StatSnapshot.view)
        .where(StatSnapshot.aid == Video.aid)
        .order_by(StatSnapshot.captured_at.desc())
        .limit(1)
        .scalar_subquery()
    )
    pages = (
        select(func.count(Page.cid))
        .where(Page.aid == Video.aid, Page.removed_at.is_(None))
        .scalar_subquery()
    )
    base = (
        select(Video)
        .outerjoin(revision, revision.c.aid == Video.aid)
        .outerjoin(BiliUser, BiliUser.mid == Video.owner_mid)
        .where(*_filters(f, revision, fav_time))
    )
    sort_column = {
        SortField.FAV_TIME: fav_time,
        SortField.PUBDATE: Video.pubdate,
        SortField.VIEW: view,
        SortField.DURATION: Video.duration,
    }[f.sort]
    ordering = sort_column.asc() if f.order is SortOrder.ASC else sort_column.desc()
    rows = (
        base.add_columns(
            revision.c.title,
            revision.c.cover_path,
            BiliUser.uname,
            fav_time.label("fav_time"),
            view.label("view"),
            pages.label("pages"),
        )
        .order_by(ordering.nulls_last(), Video.aid.desc())
        .limit(f.page_size)
        .offset((f.page - 1) * f.page_size)
    )
    total = select(func.count()).select_from(base.subquery())
    return rows, total


async def list_videos(session: AsyncSession, f: VideoFilter) -> dict[str, Any]:
    rows_query, total_query = _list_query(f)
    total = await session.scalar(total_query) or 0
    items = []
    for video, title, cover_path, uname, fav_time, view, pages in await session.execute(rows_query):
        items.append(
            {
                "aid": str(video.aid),
                "bvid": video.bvid,
                "title": title,
                "cover": f"/media/covers/{video.bvid}" if cover_path else None,
                "owner": {"mid": video.owner_mid, "name": uname},
                "duration": video.duration,
                "pages": pages,
                "pubdate": video.pubdate,
                "fav_time": fav_time,
                "view": view,
                "remote_status": video.remote_status.value,
                "archive_status": video.archive_status.value,
            }
        )
    return {"total": total, "page": f.page, "page_size": f.page_size, "items": items}


def _track(track: MediaTrack) -> dict[str, Any]:
    return {
        "id": track.id,
        "kind": track.kind.value,
        "qn": track.bili_id,
        "codecid": track.codecid,
        "codecs": track.codecs,
        "bandwidth": track.bandwidth,
        "width": track.width,
        "height": track.height,
        "frame_rate": track.frame_rate,
        "size": track.size,
        "is_primary": track.is_primary,
        "created_at": track.created_at,
    }


async def video_by_bvid(session: AsyncSession, bvid: str) -> Video | None:
    """The stored `Video` for `bvid`, or None when it is unknown."""
    return await session.scalar(select(Video).where(Video.bvid == bvid))


async def aid_of(session: AsyncSession, bvid: str) -> int | None:
    """The stored aid for `bvid`, or None when the video is unknown."""
    return await session.scalar(select(Video.aid).where(Video.bvid == bvid))


async def video_detail(session: AsyncSession, bvid: str) -> dict[str, Any] | None:
    """Detail page payload (F-WEB-4), or None for an unknown bvid.

    Title, description, tags and cover come from the newest `VideoRevision`; `revisions`
    lists every revision newest first. Also returns the owner, the latest `StatSnapshot`,
    the favourite folders holding the video, and pages in order with their stored media
    tracks. Ids that may exceed JS integer precision (`aid`, `cid`) are strings.
    """
    video = await session.scalar(select(Video).where(Video.bvid == bvid))
    if video is None:
        return None
    revisions = list(
        await session.scalars(
            select(VideoRevision)
            .where(VideoRevision.aid == video.aid)
            .order_by(VideoRevision.captured_at.desc(), VideoRevision.id.desc())
        )
    )
    pages = list(
        await session.scalars(select(Page).where(Page.aid == video.aid).order_by(Page.page_no))
    )
    tracks: dict[int, list[MediaTrack]] = {}
    if pages:
        for track in await session.scalars(
            select(MediaTrack).where(MediaTrack.cid.in_([p.cid for p in pages]))
        ):
            tracks.setdefault(track.cid, []).append(track)
    folders = await session.execute(
        select(FavoriteItem, FavoriteFolder.title)
        .join(FavoriteFolder, FavoriteFolder.media_id == FavoriteItem.media_id)
        .where(
            FavoriteItem.resource_type == ResourceType.VIDEO,
            FavoriteItem.resource_id == video.aid,
        )
    )
    stat = await session.scalar(
        select(StatSnapshot)
        .where(StatSnapshot.aid == video.aid)
        .order_by(StatSnapshot.captured_at.desc())
        .limit(1)
    )
    owner = await session.get(BiliUser, video.owner_mid) if video.owner_mid else None
    latest = revisions[0] if revisions else None
    return {
        "aid": str(video.aid),
        "bvid": video.bvid,
        "title": latest.title if latest else None,
        "desc": latest.desc if latest else None,
        "tags": latest.tags_json if latest else [],
        "cover": f"/media/covers/{video.bvid}" if latest and latest.cover_path else None,
        "url": f"https://www.bilibili.com/video/{video.bvid}",
        "owner": {
            "mid": video.owner_mid,
            "name": owner.uname if owner else None,
            "face_path": owner.face_path if owner else None,
        },
        "pubdate": video.pubdate,
        "duration": video.duration,
        "remote_status": video.remote_status.value,
        "remote_status_candidate": (
            video.remote_status_candidate.value if video.remote_status_candidate else None
        ),
        "archive_status": video.archive_status.value,
        "incomplete_reason": video.incomplete_reason,
        "first_seen_at": video.first_seen_at,
        "last_checked_at": video.last_checked_at,
        "stat": None
        if stat is None
        else {
            "view": stat.view,
            "like": stat.like,
            "coin": stat.coin,
            "fav": stat.fav,
            "danmaku": stat.danmaku,
            "reply": stat.reply,
            "captured_at": stat.captured_at,
        },
        "folders": [
            {
                "media_id": item.media_id,
                "title": title,
                "fav_time": item.fav_time,
                "unfavorited_at": item.unfavorited_at,
            }
            for item, title in folders
        ],
        "revisions": [
            {
                "id": r.id,
                "title": r.title,
                "desc": r.desc,
                "tags": r.tags_json,
                "cover_path": r.cover_path,
                "source": (r.raw_json or {}).get("source"),
                "captured_at": r.captured_at,
            }
            for r in revisions
        ],
        "pages": [
            {
                "cid": str(p.cid),
                "page_no": p.page_no,
                "part_title": p.part_title,
                "duration": p.duration,
                "first_seen_at": p.first_seen_at,
                "removed_at": p.removed_at,
                "media_tracks": [_track(t) for t in tracks.get(p.cid, [])],
            }
            for p in pages
        ],
    }


STAT_FIELDS = ("view", "like", "coin", "fav", "danmaku", "reply")


async def stat_series(
    session: AsyncSession, aid: int, start: datetime | None, end: datetime | None
) -> list[dict[str, Any]]:
    """stat_snapshot rows oldest first; null counters stay null (no zero filling)."""
    query = select(StatSnapshot).where(StatSnapshot.aid == aid)
    if start is not None:
        query = query.where(StatSnapshot.captured_at >= start)
    if end is not None:
        query = query.where(StatSnapshot.captured_at <= end)
    rows = await session.scalars(query.order_by(StatSnapshot.captured_at))
    return [
        {"captured_at": row.captured_at} | {name: getattr(row, name) for name in STAT_FIELDS}
        for row in rows
    ]
