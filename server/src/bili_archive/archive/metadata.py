"""Metadata capture (F-DL-1, F-DL-7, F-DL-12, F-FAV-5): view -> video/page/video_revision,
revision archive, stats, uploader, cover and avatar."""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..bili.client import BiliClient
from ..bili.errors import BiliApiError, TransportError
from ..bili.video import tags as fetch_tags
from ..bili.video import view as fetch_view
from ..db import Database
from ..db.enums import ArchiveStatus, Priority, RefreshTarget, RemoteStatus, ResourceType
from ..db.models import (
    BiliUser,
    FavoriteItem,
    MediaTrack,
    Page,
    RefreshSchedule,
    StatSnapshot,
    Video,
    VideoRevision,
)
from ..jobs.clock import Clock
from ..jobs.policy import base_time, refresh_interval
from ..jobs.schedules import ensure_refresh_schedules
from .status import Observation, load_code_map, observe, status_from_view
from .storage import Storage

log = logging.getLogger(__name__)

CONFIRM_RECHECK = timedelta(hours=1)
UNFETCHABLE = frozenset({RemoteStatus.DELETED, RemoteStatus.INVISIBLE})
SOURCE_VIEW = "view"
SOURCE_FAV_LIST = "fav_list"


def _ts(value: Any) -> datetime | None:
    return datetime.fromtimestamp(int(value), UTC) if value else None


def https(url: str) -> str:
    if url.startswith("//"):
        return "https:" + url
    return "https://" + url[len("http://") :] if url.startswith("http://") else url


@dataclass(frozen=True)
class Snapshot:
    """Revision-relevant content from either view data or a favourite-list entry."""

    source: str
    title: str
    desc: str
    pic: str
    owner_mid: int | None
    owner_name: str
    owner_face: str
    pubdate: datetime | None
    duration: int | None
    tags: list[Any] = field(default_factory=list)
    pages: list[dict[str, Any]] = field(default_factory=list)
    raw: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_view(cls, data: dict[str, Any], tags: list[Any]) -> Snapshot:
        owner = data.get("owner") or {}
        return cls(
            source=SOURCE_VIEW,
            title=str(data.get("title") or ""),
            desc=str(data.get("desc") or ""),
            pic=str(data.get("pic") or ""),
            owner_mid=int(owner["mid"]) if owner.get("mid") else None,
            owner_name=str(owner.get("name") or ""),
            owner_face=str(owner.get("face") or ""),
            pubdate=_ts(data.get("pubdate")),
            duration=data.get("duration"),
            tags=tags,
            pages=list(data.get("pages") or []),
            raw=data,
        )

    @classmethod
    def from_fav_media(cls, media: dict[str, Any]) -> Snapshot:
        upper = media.get("upper") or {}
        return cls(
            source=SOURCE_FAV_LIST,
            title=str(media.get("title") or ""),
            desc=str(media.get("intro") or ""),
            pic=str(media.get("cover") or ""),
            owner_mid=int(upper["mid"]) if upper.get("mid") else None,
            owner_name=str(upper.get("name") or ""),
            owner_face=str(upper.get("face") or ""),
            pubdate=_ts(media.get("pubtime")),
            duration=media.get("duration"),
            raw=media,
        )

    def fingerprint(self) -> dict[str, Any]:
        return {
            "title": self.title,
            "desc": self.desc,
            "pic": self.pic,
            "owner": [self.owner_mid, self.owner_name],
            "tags": sorted(
                str(t.get("tag_name", t)) if isinstance(t, dict) else str(t) for t in self.tags
            ),
            "pages": [[p.get("cid"), p.get("part"), p.get("duration")] for p in self.pages],
        }

    def raw_json(self) -> dict[str, Any]:
        return {"source": self.source, "data": self.raw}


def revision_fingerprint(revision: VideoRevision) -> dict[str, Any]:
    raw = revision.raw_json or {}
    data = raw.get("data") or {}
    if raw.get("source") == SOURCE_FAV_LIST:
        snapshot = Snapshot.from_fav_media(data)
    else:
        snapshot = Snapshot.from_view(data, list(revision.tags_json or []))
    return snapshot.fingerprint()


@dataclass
class MetaResult:
    aid: int
    bvid: str
    observation: Observation
    fetched: bool
    revision_id: int | None = None
    new_revision: bool = False
    cids: list[int] = field(default_factory=list)

    @property
    def downloadable(self) -> bool:
        return self.fetched and self.observation.status is RemoteStatus.NORMAL


async def latest_revision(session: AsyncSession, aid: int) -> VideoRevision | None:
    query = (
        select(VideoRevision)
        .where(VideoRevision.aid == aid)
        .order_by(VideoRevision.captured_at.desc(), VideoRevision.id.desc())
        .limit(1)
    )
    return await session.scalar(query)


async def latest_fav_time(session: AsyncSession, aid: int) -> datetime | None:
    return await session.scalar(
        select(func.max(FavoriteItem.fav_time)).where(
            FavoriteItem.resource_type == ResourceType.VIDEO, FavoriteItem.resource_id == aid
        )
    )


class MetadataService:
    def __init__(self, db: Database, client: BiliClient, storage: Storage, clock: Clock) -> None:
        self.db = db
        self.client = client
        self.storage = storage
        self.clock = clock

    async def refresh(
        self,
        aid: int,
        bvid: str,
        *,
        priority: int = Priority.RESCUE,
        fallback: dict[str, Any] | None = None,
    ) -> MetaResult:
        response = await fetch_view(self.client, bvid, priority)
        async with self.db.read() as session:
            code_map = await load_code_map(session)
        status = status_from_view(response.code, response.data, code_map)
        if status is None:
            raise BiliApiError(
                "view",
                response.code or -1,
                str((response.payload or {}).get("message", "unmapped view response")),
            )
        data = response.data if response.code == 0 and isinstance(response.data, dict) else None
        snapshot = None
        if data is not None:
            snapshot = Snapshot.from_view(data, await self._tags(bvid, priority))
            aid = int(data.get("aid") or aid)
        elif fallback:
            snapshot = Snapshot.from_fav_media(fallback)
        result = await self._store(aid, bvid, status, snapshot)
        await self._fetch_assets(result, strict=result.downloadable)
        return result

    async def _tags(self, bvid: str, priority: int) -> list[Any]:
        try:
            return await fetch_tags(self.client, bvid, priority)
        except BiliApiError as exc:
            log.info("tags for %s unavailable: %s", bvid, exc)
            return []

    async def _store(
        self, aid: int, bvid: str, status: RemoteStatus, snapshot: Snapshot | None
    ) -> MetaResult:
        now = self.clock.now()
        fetched = snapshot is not None and snapshot.source == SOURCE_VIEW
        async with self.db.write() as session:
            video = await session.get(Video, aid)
            if video is None:
                video = Video(aid=aid, bvid=bvid, first_seen_at=now)
                session.add(video)
            obs = observe(video, status)
            video.last_checked_at = now
            result = MetaResult(aid, video.bvid, obs, fetched)
            if snapshot is not None:
                self._apply_video_fields(video, snapshot, overwrite=fetched)
                await session.flush()
                if fetched:
                    result.cids = await self._sync_pages(session, aid, snapshot.pages, now)
                    await session.merge(stat_row(aid, snapshot.raw, now))
                await self._upsert_user(session, snapshot)
                await self._maybe_revise(session, video, snapshot, now, result)
            await self._update_archive_status(session, video, obs)
            await self._touch_meta_schedule(session, video, obs, now)
            await session.flush()
            if fetched and obs.status is RemoteStatus.NORMAL:
                await ensure_refresh_schedules(session, aid, now)
        return result

    @staticmethod
    def _apply_video_fields(video: Video, snapshot: Snapshot, *, overwrite: bool) -> None:
        for name, value in (
            ("owner_mid", snapshot.owner_mid),
            ("pubdate", snapshot.pubdate),
            ("duration", snapshot.duration),
        ):
            if value is not None and (overwrite or getattr(video, name) is None):
                setattr(video, name, value)

    @staticmethod
    async def _sync_pages(
        session: AsyncSession, aid: int, pages: list[dict[str, Any]], now: datetime
    ) -> list[int]:
        """F-DL-5/F-DL-12: upsert pages by cid; vanished cids keep their row with removed_at."""
        existing = {p.cid: p for p in await session.scalars(select(Page).where(Page.aid == aid))}
        cids = []
        for item in pages:
            cid = int(item["cid"])
            cids.append(cid)
            page = existing.get(cid)
            if page is None:
                page = Page(cid=cid, aid=aid, first_seen_at=now)
                session.add(page)
            page.page_no = int(item.get("page") or len(cids))
            page.part_title = str(item.get("part") or "")
            page.duration = item.get("duration")
            page.removed_at = None
        for cid, page in existing.items():
            if cid not in cids and page.removed_at is None:
                page.removed_at = now
        return cids

    @staticmethod
    async def _upsert_user(session: AsyncSession, snapshot: Snapshot) -> None:
        if snapshot.owner_mid is None:
            return
        user = await session.get(BiliUser, snapshot.owner_mid)
        if user is None:
            user = BiliUser(mid=snapshot.owner_mid)
            session.add(user)
        if snapshot.owner_name:
            user.uname = snapshot.owner_name
        if snapshot.owner_face and snapshot.owner_face != user.face_url:
            user.face_url = snapshot.owner_face
            user.face_path = None

    async def _maybe_revise(
        self,
        session: AsyncSession,
        video: Video,
        snapshot: Snapshot,
        now: datetime,
        result: MetaResult,
    ) -> None:
        latest = await latest_revision(session, video.aid)
        if latest is not None and (
            snapshot.source == SOURCE_FAV_LIST
            or revision_fingerprint(latest) == snapshot.fingerprint()
        ):
            result.revision_id = latest.id
            return
        archive = {
            "captured_at": now.isoformat(),
            "source": snapshot.source,
            "data": snapshot.raw,
            "tags": snapshot.tags,
        }
        await self.storage.write_json(self.storage.revision_path(video.bvid, now), archive)
        revision = VideoRevision(
            aid=video.aid,
            title=snapshot.title,
            desc=snapshot.desc,
            cover_path=latest.cover_path if latest and cover_url(latest) == snapshot.pic else None,
            tags_json=snapshot.tags,
            raw_json=snapshot.raw_json(),
            captured_at=now,
        )
        session.add(revision)
        await session.flush()
        result.revision_id = revision.id
        result.new_revision = True

    @staticmethod
    async def _update_archive_status(session: AsyncSession, video: Video, obs: Observation) -> None:
        has_tracks = await session.scalar(
            select(func.count(MediaTrack.id)).join(Page).where(Page.aid == video.aid)
        )
        has_revision = await latest_revision(session, video.aid) is not None
        if obs.confirmed and obs.status in UNFETCHABLE and not has_tracks:
            video.archive_status = ArchiveStatus.UNSALVAGEABLE
        elif video.archive_status in (ArchiveStatus.PENDING, ArchiveStatus.UNSALVAGEABLE):
            if has_revision or has_tracks:
                video.archive_status = ArchiveStatus.PARTIAL
            elif video.archive_status is ArchiveStatus.UNSALVAGEABLE:
                video.archive_status = ArchiveStatus.PENDING

    @staticmethod
    async def _touch_meta_schedule(
        session: AsyncSession, video: Video, obs: Observation, now: datetime
    ) -> None:
        """Mark the meta schedule fresh; an unconfirmed non-normal reading is re-checked soon."""
        key = (RefreshTarget.META, str(video.aid))
        row = await session.get(RefreshSchedule, key)
        if row is None:
            reference = base_time(video.pubdate, await latest_fav_time(session, video.aid)) or now
            interval = refresh_interval(
                RefreshTarget.META, max(now - reference, timedelta(0)), video.remote_status
            )
            row = RefreshSchedule(
                target_type=RefreshTarget.META,
                target_id=str(video.aid),
                next_run_at=now + (interval or CONFIRM_RECHECK),
            )
            session.add(row)
        row.last_ok_at = now
        if obs.pending:
            row.next_run_at = min(row.next_run_at, now + CONFIRM_RECHECK)

    async def _fetch_assets(self, result: MetaResult, *, strict: bool) -> None:
        """F-DL-7 cover + uploader avatar; retried on the next run if a download fails."""
        async with self.db.read() as session:
            revision = await latest_revision(session, result.aid)
            video = await session.get(Video, result.aid)
            user = (
                await session.get(BiliUser, video.owner_mid) if video and video.owner_mid else None
            )
        try:
            if revision is not None and not self._has_file(revision.cover_path):
                await self._fetch_cover(result.bvid, revision)
            if user is not None and user.face_url and not self._has_file(user.face_path):
                await self._fetch_avatar(user)
        except TransportError as exc:
            if strict:
                raise
            log.info("assets for %s unavailable: %s", result.bvid, exc)

    def _has_file(self, relative: str | None) -> bool:
        return relative is not None and self.storage.resolve(relative).is_file()

    async def _download(self, url: str) -> bytes:
        try:
            response = await self.client.cdn.get(https(url))
        except httpx.HTTPError as exc:
            raise TransportError(f"{url}: {type(exc).__name__}") from exc
        if response.status_code != 200:
            raise TransportError(f"{url}: HTTP {response.status_code}")
        return response.content

    async def _fetch_cover(self, bvid: str, revision: VideoRevision) -> None:
        url = cover_url(revision)
        if not url:
            return
        path = self.storage.cover_path(bvid, revision.captured_at)
        await self.storage.write_bytes(path, await self._download(url))
        async with self.db.write() as session:
            row = await session.get(VideoRevision, revision.id)
            if row is not None:
                row.cover_path = self.storage.relative(path)

    async def _fetch_avatar(self, user: BiliUser) -> None:
        assert user.face_url
        path = self.storage.avatar_path(user.mid)
        await self.storage.write_bytes(path, await self._download(user.face_url))
        async with self.db.write() as session:
            row = await session.get(BiliUser, user.mid)
            if row is not None and row.face_url == user.face_url:
                row.face_path = self.storage.relative(path)


def cover_url(revision: VideoRevision) -> str:
    raw = revision.raw_json or {}
    data = raw.get("data") or {}
    return str(data.get("cover" if raw.get("source") == SOURCE_FAV_LIST else "pic") or "")


def stat_row(aid: int, data: dict[str, Any], now: datetime) -> StatSnapshot:
    stat = data.get("stat") or {}
    return StatSnapshot(
        aid=aid,
        captured_at=now,
        view=stat.get("view"),
        like=stat.get("like"),
        coin=stat.get("coin"),
        fav=stat.get("favorite"),
        danmaku=stat.get("danmaku"),
        reply=stat.get("reply"),
    )
