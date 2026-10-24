"""`rebuild-index` (§3.2): restore video, revision, page, track, danmaku and comment rows from
the append-only /data archive. Idempotent upserts; favourites, accounts and tokens are not in
/data and come from /config/backups instead."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.exclusions import is_excluded
from ..archive.metadata import SOURCE_FAV_LIST, SOURCE_VIEW, Snapshot, cover_url, stat_row
from ..archive.storage import Storage, zstd_decompress
from ..bili.bvid import bv2av, is_bvid
from ..comments.service import DEFAULT_LIMIT, collect_replies, snapshot_total, upsert_comments
from ..danmaku.records import DanmakuRecord, from_segment, from_xml
from ..danmaku.service import merge_danmaku
from ..db import Database
from ..db.enums import ArchiveStatus, DanmakuSource, RefreshTarget, RemoteStatus, TrackKind
from ..db.models import (
    BiliUser,
    MediaTrack,
    Page,
    RefreshSchedule,
    Video,
    VideoRevision,
)
from ..download.streams import DashTrack
from ..jobs.policy import base_time, refresh_interval

log = logging.getLogger(__name__)

STAMP_FORMAT = "%Y%m%dT%H%M%S%fZ"
DANMAKU_FILE = re.compile(
    r"(?P<stamp>\d{8}T\d{12}Z)\.(?P<kind>seg(?P<n>\d+)\.pb|xml|history\.[\d-]+\.pb)\.zst"
)
STATUS_RANK = {
    ArchiveStatus.PENDING: 0,
    ArchiveStatus.UNSALVAGEABLE: 0,
    ArchiveStatus.PARTIAL: 1,
    ArchiveStatus.COMPLETE: 2,
}
SCHEDULED = (RefreshTarget.DANMAKU, RefreshTarget.COMMENT, RefreshTarget.META)


def parse_stamp(text: str) -> datetime:
    return datetime.strptime(text, STAMP_FORMAT).replace(tzinfo=UTC)


@dataclass
class RebuildReport:
    videos: int = 0
    revisions: int = 0
    pages: int = 0
    tracks: int = 0
    danmaku_files: int = 0
    danmaku_new: int = 0
    comment_files: int = 0
    comments_new: int = 0
    avatars: int = 0
    excluded: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return dict(self.__dict__)


@dataclass(frozen=True)
class RevisionFile:
    captured_at: datetime
    snapshot: Snapshot
    path: Path


@dataclass
class VideoFiles:
    bvid: str
    root: Path
    revisions: list[RevisionFile]
    tracks: list[dict[str, Any]]
    danmaku: list[tuple[int, datetime, str, int, Path]]
    comments: list[tuple[datetime, Path]]

    @property
    def view_revisions(self) -> list[RevisionFile]:
        return [r for r in self.revisions if r.snapshot.source == SOURCE_VIEW]

    def aid(self) -> int:
        for revision in reversed(self.revisions):
            raw = revision.snapshot.raw
            value = raw.get("aid") if revision.snapshot.source == SOURCE_VIEW else raw.get("id")
            if value:
                return int(value)
        for document in self.tracks:
            if document.get("aid"):
                return int(document["aid"])
        return bv2av(self.bvid)


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _revision(path: Path) -> RevisionFile:
    document = _read_json(path)
    data = document.get("data") or {}
    if document.get("source") == SOURCE_FAV_LIST:
        snapshot = Snapshot.from_fav_media(data)
    else:
        snapshot = Snapshot.from_view(data, list(document.get("tags") or []))
    captured = document.get("captured_at")
    moment = datetime.fromisoformat(captured) if captured else parse_stamp(path.stem)
    return RevisionFile(moment.astimezone(UTC), snapshot, path)


def scan_video(root: Path) -> VideoFiles:
    revisions = sorted(
        (_revision(p) for p in (root / "revisions").glob("*.json")), key=lambda r: r.captured_at
    )
    tracks = [_read_json(p) for p in sorted((root / "media").glob("p*_*/tracks.json"))]
    danmaku = []
    for path in (root / "danmaku").glob("*/*.zst"):
        match = DANMAKU_FILE.fullmatch(path.name)
        if match is None or not path.parent.name.isdigit():
            continue
        index = int(match["n"] or 0)
        danmaku.append(
            (int(path.parent.name), parse_stamp(match["stamp"]), match["kind"], index, path)
        )
    danmaku.sort(key=lambda d: (d[0], d[1], d[3]))
    comments = sorted(
        (parse_stamp(p.name.split(".")[0]), p) for p in (root / "comments").glob("*.json.zst")
    )
    return VideoFiles(root.name, root, revisions, tracks, danmaku, comments)


def video_dirs(storage: Storage, only: Iterable[str] = ()) -> list[Path]:
    wanted = set(only)
    dirs = [
        p
        for p in sorted((storage.root / "videos").glob("*/*"))
        if p.is_dir() and is_bvid(p.name) and (not wanted or p.name in wanted)
    ]
    return dirs


class IndexRebuilder:
    def __init__(self, db: Database, storage: Storage, now: datetime | None = None) -> None:
        self.db = db
        self.storage = storage
        self.now = now or datetime.now(UTC)

    async def run(self, only: Iterable[str] = ()) -> RebuildReport:
        report = RebuildReport()
        for root in video_dirs(self.storage, only):
            try:
                files = await asyncio.to_thread(scan_video, root)
                await self.video(files, report)
            except Exception as exc:
                log.exception("rebuild of %s failed", root.name)
                report.errors.append(f"{root.name}: {type(exc).__name__}: {exc}")
        await self.avatars(report)
        return report

    async def video(self, files: VideoFiles, report: RebuildReport) -> None:
        aid = files.aid()
        async with self.db.write() as session:
            if await is_excluded(session, aid):
                log.info("rebuild of %s skipped: in sync exclusion list", files.bvid)
                report.excluded.append(files.bvid)
                return
            video = await session.get(Video, aid)
            if video is None:
                video = Video(
                    aid=aid,
                    bvid=files.bvid,
                    remote_status=RemoteStatus.NORMAL,
                    archive_status=ArchiveStatus.PENDING,
                    first_seen_at=self._first_seen(files),
                )
                session.add(video)
            await self._revisions(session, video, files, report)
            await session.flush()
            await self._pages(session, aid, files, report)
            await self._tracks(session, aid, files, report)
            await session.flush()
            await self._danmaku(session, files, report)
            await self._comments(session, video, files, report)
            await self._archive_status(session, video, files)
            await self._schedules(session, video)
        report.videos += 1

    def _first_seen(self, files: VideoFiles) -> datetime:
        moments = [r.captured_at for r in files.revisions] + [c[0] for c in files.comments]
        return min(moments, default=self.now)

    async def _revisions(
        self, session: AsyncSession, video: Video, files: VideoFiles, report: RebuildReport
    ) -> None:
        known = {
            r.captured_at: r
            for r in await session.scalars(
                select(VideoRevision).where(VideoRevision.aid == video.aid)
            )
        }
        previous: VideoRevision | None = None
        for item in files.revisions:
            row = known.get(item.captured_at)
            if row is None:
                row = VideoRevision(
                    aid=video.aid,
                    title=item.snapshot.title,
                    desc=item.snapshot.desc,
                    tags_json=item.snapshot.tags,
                    raw_json=item.snapshot.raw_json(),
                    captured_at=item.captured_at,
                )
                session.add(row)
                report.revisions += 1
            cover = self.storage.cover_path(files.bvid, item.captured_at)
            if cover.is_file():
                row.cover_path = self.storage.relative(cover)
            elif (
                previous is not None
                and not row.cover_path
                and cover_url(previous) == cover_url(row)
            ):
                row.cover_path = previous.cover_path
            if item.snapshot.source == SOURCE_VIEW and item.snapshot.raw.get("stat"):
                await session.merge(stat_row(video.aid, item.snapshot.raw, item.captured_at))
            previous = row
        if files.revisions:
            latest = files.view_revisions[-1].snapshot if files.view_revisions else None
            snapshot = latest or files.revisions[-1].snapshot
            for name in ("owner_mid", "pubdate", "duration"):
                value = getattr(snapshot, name)
                if value is not None and (latest is not None or getattr(video, name) is None):
                    setattr(video, name, value)
            await self._user(session, snapshot)

    @staticmethod
    async def _user(session: AsyncSession, snapshot: Snapshot) -> None:
        if snapshot.owner_mid is None:
            return
        user = await session.get(BiliUser, snapshot.owner_mid)
        if user is None:
            user = BiliUser(mid=snapshot.owner_mid)
            session.add(user)
        user.uname = snapshot.owner_name or user.uname
        user.face_url = snapshot.owner_face or user.face_url

    async def _pages(
        self, session: AsyncSession, aid: int, files: VideoFiles, report: RebuildReport
    ) -> None:
        """Pages of the latest view revision are active; cids only in older revisions or track
        folders are kept with `removed_at` (F-DL-12)."""
        existing = {p.cid: p for p in await session.scalars(select(Page).where(Page.aid == aid))}
        seen: dict[int, tuple[dict[str, Any], datetime]] = {}
        for item in files.view_revisions:
            for entry in item.snapshot.pages:
                if entry.get("cid"):
                    cid = int(entry["cid"])
                    seen[cid] = (entry, seen[cid][1] if cid in seen else item.captured_at)
        latest = files.view_revisions[-1] if files.view_revisions else None
        active = {int(e["cid"]) for e in latest.snapshot.pages if e.get("cid")} if latest else set()
        for document in files.tracks:
            cid = int(document["cid"])
            if cid not in seen:
                entry = {"cid": cid, "page": document.get("page_no"), "part": ""}
                seen[cid] = (entry, self.now)
                if latest is None:
                    active.add(cid)
        for cid, (entry, first_seen) in seen.items():
            page = existing.get(cid)
            if page is None:
                page = Page(cid=cid, aid=aid, first_seen_at=first_seen)
                session.add(page)
                report.pages += 1
            page.page_no = int(entry.get("page") or page.page_no or 1)
            page.part_title = str(entry.get("part") or page.part_title or "")
            page.duration = entry.get("duration") or page.duration
            if cid in active:
                page.removed_at = None
            elif page.removed_at is None and latest is not None:
                page.removed_at = latest.captured_at

    async def _tracks(
        self, session: AsyncSession, aid: int, files: VideoFiles, report: RebuildReport
    ) -> None:
        known = set(
            await session.scalars(select(MediaTrack.path).join(Page).where(Page.aid == aid))
        )
        for document in files.tracks:
            cid, page_no = int(document["cid"]), int(document.get("page_no") or 1)
            folder = self.storage.media_dir(files.bvid, page_no, cid)
            for entry in document.get("tracks") or []:
                path = folder / entry["file"]
                relative = self.storage.relative(path)
                if relative in known or not path.is_file():
                    continue
                parsed = DashTrack.parse(TrackKind(entry["kind"]), entry["description"])
                captured = entry.get("captured_at")
                session.add(
                    MediaTrack(
                        cid=cid,
                        kind=parsed.kind,
                        bili_id=parsed.id,
                        codecid=parsed.codecid,
                        codecs=parsed.codecs or None,
                        bandwidth=parsed.bandwidth or None,
                        width=parsed.width,
                        height=parsed.height,
                        frame_rate=parsed.frame_rate,
                        init_range=parsed.init_range,
                        index_range=parsed.index_range,
                        path=relative,
                        size=path.stat().st_size,
                        created_at=datetime.fromisoformat(captured) if captured else self.now,
                        is_primary=bool(entry.get("is_primary", True)),
                    )
                )
                known.add(relative)
                report.tracks += 1

    async def _danmaku(
        self, session: AsyncSession, files: VideoFiles, report: RebuildReport
    ) -> None:
        cids = set(
            await session.scalars(
                select(Page.cid).where(Page.cid.in_({d[0] for d in files.danmaku}))
            )
        )
        for cid, fetched_at, kind, _, path in files.danmaku:
            if cid not in cids:
                report.errors.append(f"{files.bvid}: danmaku for unknown cid {cid}")
                continue
            content = zstd_decompress(await asyncio.to_thread(path.read_bytes))
            records, source = _danmaku_records(kind, content)
            report.danmaku_new += await merge_danmaku(session, cid, records, source, fetched_at)
            report.danmaku_files += 1

    async def _comments(
        self, session: AsyncSession, video: Video, files: VideoFiles, report: RebuildReport
    ) -> None:
        for fetched_at, path in files.comments:
            snapshot = json.loads(zstd_decompress(await asyncio.to_thread(path.read_bytes)))
            pages = list(snapshot.get("pages") or [])
            limit = snapshot.get("limit", DEFAULT_LIMIT)
            items = collect_replies(pages, None if limit is None else int(limit))
            nested = [n.get("page") or {} for n in snapshot.get("nested") or []]
            items += collect_replies(nested, None)
            _, new = await upsert_comments(session, items, fetched_at)
            report.comments_new += new
            report.comment_files += 1
            if "capped" in snapshot:
                video.comment_full_capped = bool(snapshot["capped"])
            if video.comment_fetched_at is None or video.comment_fetched_at <= fetched_at:
                video.comment_fetched_at = fetched_at
                video.comment_partial = bool(snapshot.get("partial"))
                if pages:
                    video.comment_total = snapshot_total(pages)

    @staticmethod
    async def _archive_status(session: AsyncSession, video: Video, files: VideoFiles) -> None:
        pages = list(
            await session.scalars(
                select(Page).where(Page.aid == video.aid, Page.removed_at.is_(None))
            )
        )
        with_video = set(
            await session.scalars(
                select(MediaTrack.cid).where(
                    MediaTrack.cid.in_([p.cid for p in pages]),
                    MediaTrack.kind == TrackKind.VIDEO,
                )
            )
        )
        if pages and all(p.cid in with_video for p in pages):
            status = ArchiveStatus.PARTIAL if video.incomplete_reason else ArchiveStatus.COMPLETE
        elif files.revisions or with_video:
            status = ArchiveStatus.PARTIAL
        else:
            return
        if STATUS_RANK[status] > STATUS_RANK[video.archive_status]:
            video.archive_status = status

    async def _schedules(self, session: AsyncSession, video: Video) -> None:
        """Missing refresh schedules resume after one heat interval instead of all at once."""
        status = video.remote_status or RemoteStatus.NORMAL
        reference = base_time(video.pubdate, None) or video.first_seen_at or self.now
        age = max(self.now - reference, timedelta(0))
        for target in SCHEDULED:
            if await session.get(RefreshSchedule, (target, str(video.aid))) is not None:
                continue
            interval = refresh_interval(target, age, status)
            if interval is None:
                continue
            session.add(
                RefreshSchedule(
                    target_type=target, target_id=str(video.aid), next_run_at=self.now + interval
                )
            )

    async def avatars(self, report: RebuildReport) -> None:
        paths = sorted((self.storage.root / "avatars").glob("*.jpg"))
        async with self.db.write() as session:
            for path in paths:
                if not path.stem.isdigit():
                    continue
                user = await session.get(BiliUser, int(path.stem))
                if user is None:
                    user = BiliUser(mid=int(path.stem))
                    session.add(user)
                user.face_path = self.storage.relative(path)
                report.avatars += 1


def _danmaku_records(kind: str, content: bytes) -> tuple[list[DanmakuRecord], DanmakuSource]:
    if kind == "xml":
        return from_xml(content), DanmakuSource.XML
    source = DanmakuSource.HISTORY if kind.startswith("history") else DanmakuSource.SEG
    return from_segment(content), source


async def rebuild_index(db: Database, data_dir: Path, only: Iterable[str] = ()) -> RebuildReport:
    return await IndexRebuilder(db, Storage(data_dir)).run(only)
