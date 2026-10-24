"""Favourite folders: listing per account mode (F-FAV-1) and sync/reconciliation (F-FAV-2~4)."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..bili import fav
from ..bili.bvid import av2bv
from ..bili.client import BiliClient
from ..bili.fav import FavMedia, FolderInfo
from ..db import Database
from ..db.enums import AccountMode, ArchiveStatus, Priority
from ..db.models import Account, FavoriteFolder, FavoriteItem, Video
from ..jobs.clock import Clock
from ..jobs.ordering import SUSPECT, newest_first, rescue_key
from ..jobs.queue import JobQueue
from ..jobs.types import JobRequest, JobType
from .exclusions import excluded_aids
from .status import suspect

log = logging.getLogger(__name__)

MIN_PAGES = 2
INVALID_RECHECK = timedelta(days=1)
Key = tuple[int, int]
Heartbeat = Callable[[], Awaitable[Any]]


class FolderNotFoundError(LookupError):
    pass


class FolderNotPublicError(PermissionError):
    pass


def apply_info(folder: FavoriteFolder, info: FolderInfo) -> None:
    folder.title = info.title
    folder.owner_mid = info.owner_mid
    folder.media_count = info.media_count
    folder.mtime = info.mtime


async def upsert_folder(session: AsyncSession, info: FolderInfo) -> FavoriteFolder:
    folder = await session.get(FavoriteFolder, info.media_id)
    if folder is None:
        folder = FavoriteFolder(media_id=info.media_id, monitored=False)
        session.add(folder)
        apply_info(folder, info)
    else:
        folder.title = info.title
        folder.owner_mid = info.owner_mid
    return folder


async def remote_folders(client: BiliClient, account: Account) -> list[FolderInfo]:
    """F-FAV-1/F-AUTH-8: main mode lists own folders (incl. private); alt mode lists the
    target mid's public folders only."""
    if account.mode is AccountMode.MAIN:
        if account.mid is None:
            return []
        return await fav.created_folders(client, account.mid)
    if account.target_mid is None:
        return []
    folders = await fav.created_folders(client, account.target_mid)
    return [f for f in folders if f.public]


async def add_folder(
    db: Database, client: BiliClient, account: Account, media_id: int, monitored: bool = True
) -> FavoriteFolder:
    info = await fav.folder_info(client, media_id)
    own = account.mode is AccountMode.MAIN and info.owner_mid == account.mid
    if not own and not info.public:
        raise FolderNotPublicError(media_id)
    async with db.write() as session:
        folder = await upsert_folder(session, info)
        folder.monitored = monitored
        return folder


@dataclass
class SyncReport:
    media_id: int
    skipped: bool = False
    pages: int = 0
    reconciled: bool = False
    added: list[int] = field(default_factory=list)
    readded: list[int] = field(default_factory=list)
    removed: list[int] = field(default_factory=list)
    moved: list[int] = field(default_factory=list)
    invalid: list[int] = field(default_factory=list)
    excluded: list[int] = field(default_factory=list)
    other_types: int = 0
    jobs: int = 0

    def summary(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Scan:
    medias: dict[Key, FavMedia] = field(default_factory=dict)
    pages: int = 0
    complete: bool = False

    def add(self, items: list[FavMedia]) -> None:
        for media in items:
            self.medias.setdefault(media.key, media)


class FolderSync:
    def __init__(
        self,
        db: Database,
        client: BiliClient,
        queue: JobQueue,
        clock: Clock,
        heartbeat: Heartbeat | None = None,
    ) -> None:
        self.db = db
        self.client = client
        self.queue = queue
        self.clock = clock
        self.heartbeat = heartbeat

    async def run(self, media_id: int, *, full: bool = False) -> SyncReport:
        async with self.db.read() as session:
            folder = await session.get(FavoriteFolder, media_id)
            if folder is None:
                raise FolderNotFoundError(media_id)
            known = await _active_keys(session, media_id)
            first_sync = folder.last_synced_at is None
            unchanged = (folder.media_count, folder.mtime)
        info = await fav.folder_info(self.client, media_id)
        report = SyncReport(media_id)
        if not full and not first_sync and (info.media_count, info.mtime) == unchanged:
            report.skipped = True
            await self._finish(media_id, info, None, report)
            return report
        scan = await self._scan(media_id, known)
        report.pages = scan.pages
        listing: set[Key] | None = set(scan.medias) if scan.complete else None
        if listing is None and (full or len(known | set(scan.medias)) != info.media_count):
            ids = await fav.folder_ids(self.client, media_id)
            scan.add(ids)
            listing = {m.key for m in ids}
            report.reconciled = True
        await self._finish(media_id, info, (scan, listing), report)
        return report

    async def _scan(self, media_id: int, known: set[Key]) -> Scan:
        """Newest first: at least MIN_PAGES pages, then until a page contains a known entry."""
        scan = Scan()
        pn = 1
        while True:
            page = await fav.folder_page(self.client, media_id, pn)
            scan.pages = pn
            scan.add(page.medias)
            if not page.has_more or not page.medias:
                scan.complete = True
                return scan
            if pn >= MIN_PAGES and any(m.key in known for m in page.medias):
                return scan
            pn += 1
            if self.heartbeat is not None:
                await self.heartbeat()

    async def _finish(
        self,
        media_id: int,
        info: FolderInfo,
        result: tuple[Scan, set[Key] | None] | None,
        report: SyncReport,
    ) -> None:
        now = self.clock.now()
        async with self.db.write() as session:
            folder = await session.get(FavoriteFolder, media_id)
            if folder is None:
                raise FolderNotFoundError(media_id)
            apply_info(folder, info)
            folder.last_synced_at = now
            if result is None:
                return
            scan, listing = result
            await self._apply(session, media_id, scan, listing, now, report)

    async def _apply(
        self,
        session: AsyncSession,
        media_id: int,
        scan: Scan,
        listing: set[Key] | None,
        now: datetime,
        report: SyncReport,
    ) -> None:
        rows = {
            (r.resource_type, r.resource_id): r
            for r in await session.scalars(
                select(FavoriteItem).where(FavoriteItem.media_id == media_id)
            )
        }
        excluded = await excluded_aids(session)
        for key, media in scan.medias.items():
            row = rows.get(key)
            fresh = row is None or row.unfavorited_at is not None
            if row is None:
                session.add(
                    FavoriteItem(
                        media_id=media_id,
                        resource_type=media.resource_type,
                        resource_id=media.resource_id,
                        fav_time=media.fav_time,
                    )
                )
            else:
                row.unfavorited_at = None
                if media.fav_time is not None:
                    row.fav_time = media.fav_time
            if not media.is_video:
                report.other_types += int(fresh)
                continue
            if fresh:
                (report.added if row is None else report.readded).append(media.resource_id)
            if media.resource_id in excluded:
                report.excluded.append(media.resource_id)
                continue
            await self._track_video(session, media, fresh, report)
        if listing is not None:
            await self._mark_removed(session, media_id, rows, listing, now, report)

    async def _track_video(
        self, session: AsyncSession, media: FavMedia, fresh: bool, report: SyncReport
    ) -> None:
        """F-FAV-3: only type=2 creates a video; new videos go to P0 rescue (F-JOB-2/7)."""
        aid = media.resource_id
        video = await session.get(Video, aid)
        if video is None:
            upper = media.raw.get("upper") or {}
            video = Video(
                aid=aid,
                bvid=media.bvid or av2bv(aid),
                owner_mid=int(upper["mid"]) if upper.get("mid") else None,
                duration=media.raw.get("duration"),
                first_seen_at=self.clock.now(),
            )
            session.add(video)
            await session.flush()
        flagged = media.invalid or suspect(video)
        if media.invalid:
            report.invalid.append(aid)
        if fresh and video.archive_status is ArchiveStatus.PENDING:
            await self._enqueue(session, _rescue_request(video, media, flagged), report)
        elif media.invalid and not suspect(video) and self._recheck_due(video):
            await self._enqueue(session, _recheck_request(video, media), report)

    def _recheck_due(self, video: Video) -> bool:
        checked = video.last_checked_at
        return checked is None or self.clock.now() - checked >= INVALID_RECHECK

    async def _enqueue(
        self, session: AsyncSession, request: JobRequest, report: SyncReport
    ) -> None:
        _, created = await self.queue.enqueue_in(session, request)
        report.jobs += int(created)

    @staticmethod
    async def _mark_removed(
        session: AsyncSession,
        media_id: int,
        rows: dict[Key, FavoriteItem],
        listing: set[Key],
        now: datetime,
        report: SyncReport,
    ) -> None:
        """F-FAV-4: unfavourited entries are only flagged; still active elsewhere = moved."""
        gone = [r for k, r in rows.items() if r.unfavorited_at is None and k not in listing]
        for row in gone:
            row.unfavorited_at = now
            report.removed.append(row.resource_id)
        if not gone:
            return
        elsewhere = await session.execute(
            select(FavoriteItem.resource_type, FavoriteItem.resource_id).where(
                FavoriteItem.media_id != media_id,
                FavoriteItem.unfavorited_at.is_(None),
                FavoriteItem.resource_id.in_([r.resource_id for r in gone]),
            )
        )
        active = {(t, i) for t, i in elsewhere}
        report.moved = [r.resource_id for r in gone if (r.resource_type, r.resource_id) in active]


async def _active_keys(session: AsyncSession, media_id: int) -> set[Key]:
    rows = await session.execute(
        select(FavoriteItem.resource_type, FavoriteItem.resource_id).where(
            FavoriteItem.media_id == media_id, FavoriteItem.unfavorited_at.is_(None)
        )
    )
    return {(t, i) for t, i in rows}


def _rescue_request(video: Video, media: FavMedia, flagged: bool) -> JobRequest:
    payload: dict[str, Any] = {"aid": video.aid, "bvid": video.bvid}
    if media.fav_time is not None:
        payload["fav_time"] = int(media.fav_time.timestamp())
    if media.raw.get("title") is not None:
        payload["media"] = media.raw
    return JobRequest(
        type=JobType.RESCUE,
        target=str(video.aid),
        priority=Priority.RESCUE,
        payload=payload,
        sort_key=rescue_key(suspect=flagged, fav_time=media.fav_time),
    )


def _recheck_request(video: Video, media: FavMedia) -> JobRequest:
    """An archived video now listed as 已失效: check its status at P0, ahead of new items."""
    return JobRequest(
        type=JobType.META_REFRESH,
        target=str(video.aid),
        priority=Priority.RESCUE,
        payload={"aid": video.aid, "bvid": video.bvid},
        sort_key=newest_first(SUSPECT, media.fav_time),
    )
