"""Video download (F-DL-2~8, F-DL-11/12): per page playurl -> track selection -> Range fetch
into /data/tmp -> validation (segment_base, ffprobe duration) -> atomic move -> media_track +
tracks.json. Non-DASH sources are concatenated and re-packaged as fMP4 tracks."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import select, update

from ..archive.metadata import latest_revision
from ..archive.storage import Storage
from ..bili.client import BiliClient
from ..bili.errors import NotLoggedInError, TransportError
from ..bili.playurl import playurl as fetch_playurl
from ..config import RuntimeSettings
from ..db import Database
from ..db.enums import ArchiveStatus, Priority, ResourceType, TrackKind
from ..db.models import FavoriteFolder, FavoriteItem, MediaTrack, Page, Video
from ..db.types import utcnow
from ..jobs.clock import Clock
from ..jobs.schedules import schedule_quality_probe
from .fetcher import Locator, RangeFetcher, StreamGoneError, discard
from .fmp4 import verify_segment_base
from .select import (
    Preferences,
    available_qn,
    higher_undownloaded,
    looks_logged_out,
    select_tracks,
    strongest_policy,
)
from .streams import DashTrack, Playurl, RemoteFile, expiring, parse_playurl
from .subtitles import SubtitleFetcher
from .tools import MediaTools, TrackInfo

log = logging.getLogger(__name__)

INTERACTIVE = "interactive"
QUALITY_WINDOW = timedelta(hours=48)
DURATION_TOLERANCE = 2.0
DURATION_TOLERANCE_RATIO = 0.01
DURL_AUDIO_IDS = ((80_000, 30216), (150_000, 30232))
DURL_AUDIO_BEST = 30280


class NoStreamError(TransportError):
    pass


class ValidationError(TransportError):
    pass


def file_size(path: Path) -> int:
    return path.stat().st_size


def durl_audio_id(bandwidth: int) -> int:
    return next((qn for limit, qn in DURL_AUDIO_IDS if bandwidth <= limit), DURL_AUDIO_BEST)


def duration_ok(actual: float, expected: int | None) -> bool:
    if actual <= 0:
        return False
    if not expected:
        return True
    return abs(actual - expected) <= max(DURATION_TOLERANCE, expected * DURATION_TOLERANCE_RATIO)


def is_interactive(raw_json: dict[str, Any] | None) -> bool:
    raw = raw_json or {}
    rights = (raw.get("data") or {}).get("rights") or {}
    return raw.get("source") == "view" and bool(rights.get("is_stein_gate"))


class PlayurlSource:
    """Current playurl of one page; re-fetched when its URLs expire within 10 minutes."""

    def __init__(self, fetch: Callable[[], Awaitable[Playurl]], clock: Clock) -> None:
        self._fetch = fetch
        self.clock = clock
        self.current: Playurl | None = None
        self.fetches = 0

    async def get(self, force: bool = False) -> Playurl:
        current = self.current
        if force or current is None or expiring(current.deadline, self.clock.now()):
            current = self.current = await self._fetch()
            self.fetches += 1
        return current

    def track(self, key: tuple[str, int, int]) -> Locator:
        async def locate(force: bool) -> RemoteFile:
            track = (await self.get(force)).find(key)
            if track is None:
                raise StreamGoneError(f"track {key} no longer offered")
            return track.remote

        return locate

    def segment(self, order: int) -> Locator:
        async def locate(force: bool) -> RemoteFile:
            segment = (await self.get(force)).segment(order)
            if segment is None:
                raise StreamGoneError(f"durl segment {order} no longer offered")
            return segment.remote

        return locate


@dataclass
class NewTrack:
    kind: TrackKind
    bili_id: int
    codecid: int
    codecs: str | None
    bandwidth: int | None
    width: int | None
    height: int | None
    frame_rate: str | None
    init_range: str | None
    index_range: str | None
    path: str
    size: int
    main: bool
    source: str
    description: dict[str, Any] = field(default_factory=dict)

    def row(self, cid: int, primary: bool) -> MediaTrack:
        return MediaTrack(
            cid=cid,
            kind=self.kind,
            bili_id=self.bili_id,
            codecid=self.codecid,
            codecs=self.codecs,
            bandwidth=self.bandwidth,
            width=self.width,
            height=self.height,
            frame_rate=self.frame_rate,
            init_range=self.init_range,
            index_range=self.index_range,
            path=self.path,
            size=self.size,
            created_at=utcnow(),
            is_primary=primary,
        )


@dataclass(frozen=True)
class PageRef:
    aid: int
    bvid: str
    cid: int
    page_no: int
    duration: int | None


@dataclass
class DownloadReport:
    pages: dict[int, int | None] = field(default_factory=dict)
    accept_quality: dict[int, list[int]] = field(default_factory=dict)
    new_tracks: int = 0
    incomplete_reason: str | None = None

    @property
    def min_qn(self) -> int | None:
        known = [q for q in self.pages.values() if q is not None]
        return min(known) if known else None

    def wants_quality_probe(self, prefs: Preferences) -> bool:
        """F-DL-11: some page fetched this run was offered an allowed quality above its own."""
        return any(
            qn is not None and higher_undownloaded(self.accept_quality.get(cid, ()), qn, prefs)
            for cid, qn in self.pages.items()
        )


class DownloadService:
    def __init__(
        self,
        db: Database,
        client: BiliClient,
        storage: Storage,
        clock: Clock,
        *,
        runtime: RuntimeSettings,
        fetcher: RangeFetcher,
        tools: MediaTools,
        logged_in: Callable[[], bool] = lambda: True,
        on_logged_out: Callable[[], Awaitable[Any]] | None = None,
        priority: int = Priority.DOWNLOAD,
    ) -> None:
        self.db = db
        self.client = client
        self.storage = storage
        self.clock = clock
        self.runtime = runtime
        self.fetcher = fetcher
        self.tools = tools
        self.logged_in = logged_in
        self.on_logged_out = on_logged_out
        self.priority = priority
        self.subtitles = SubtitleFetcher(client, storage)

    def _require_login(self) -> None:
        if not self.logged_in():
            raise NotLoggedInError("download", -101, "a logged-in account is required (F-DL-3)")

    async def download(self, aid: int, *, upgrade: bool = False) -> DownloadReport:
        """Download every active page still missing its tracks; `upgrade` re-probes pages that
        already have tracks for a better quality (F-DL-11)."""
        self._require_login()
        video, pages, interactive, prefs = await self._load(aid)
        report = DownloadReport(incomplete_reason=INTERACTIVE if interactive else None)
        targets = pages[:1] if interactive else pages
        for page in targets:
            report.pages[page.cid] = await self._page(page, prefs, upgrade, report)
        await self._finish(video.aid, report, prefs, len(targets))
        return report

    async def better_available(self, aid: int) -> bool:
        """F-DL-11 probe: a page lacks tracks, or playurl lists a higher allowed quality and its
        streams really carry it."""
        self._require_login()
        _, pages, interactive, prefs = await self._load(aid)
        for page in pages[:1] if interactive else pages:
            current = await self._primary_qn(page.cid)
            if current is None:
                return True
            playurl = await self._checked(self._source(page, prefs), prefs)
            if not higher_undownloaded(playurl.accept_quality, current, prefs):
                continue
            if available_qn(playurl, prefs) > current:
                return True
        return False

    async def _checked(self, source: PlayurlSource, prefs: Preferences) -> Playurl:
        playurl = await source.get()
        if looks_logged_out(playurl, prefs):
            if self.on_logged_out:
                await self.on_logged_out()
            raise NotLoggedInError("playurl", -101, "only guest qualities offered (F-DL-3)")
        return playurl

    async def _load(self, aid: int) -> tuple[Video, list[PageRef], bool, Preferences]:
        async with self.db.read() as session:
            video = await session.get(Video, aid)
            if video is None:
                raise LookupError(f"video {aid} unknown")
            rows = await session.scalars(
                select(Page)
                .where(Page.aid == aid, Page.removed_at.is_(None))
                .order_by(Page.page_no)
            )
            pages = [PageRef(aid, video.bvid, p.cid, p.page_no, p.duration) for p in rows]
            revision = await latest_revision(session, aid)
            overrides = await session.scalars(
                select(FavoriteFolder.quality_policy)
                .join(FavoriteItem, FavoriteItem.media_id == FavoriteFolder.media_id)
                .where(
                    FavoriteItem.resource_type == ResourceType.VIDEO,
                    FavoriteItem.resource_id == aid,
                    FavoriteItem.unfavorited_at.is_(None),
                )
            )
            policy = strongest_policy(self.runtime.quality_policy, list(overrides))
        prefs = Preferences.from_runtime(self.runtime, policy)
        return video, pages, is_interactive(revision.raw_json if revision else None), prefs

    async def _primary_qn(self, cid: int) -> int | None:
        async with self.db.read() as session:
            return await session.scalar(
                select(MediaTrack.bili_id)
                .where(
                    MediaTrack.cid == cid,
                    MediaTrack.kind == TrackKind.VIDEO,
                    MediaTrack.is_primary.is_(True),
                )
                .order_by(MediaTrack.bili_id.desc())
                .limit(1)
            )

    def _source(self, page: PageRef, prefs: Preferences) -> PlayurlSource:
        async def fetch() -> Playurl:
            data = await fetch_playurl(
                self.client, page.bvid, page.cid, prefs.request_qn, self.priority
            )
            return parse_playurl(data)

        return PlayurlSource(fetch, self.clock)

    async def _page(
        self, page: PageRef, prefs: Preferences, upgrade: bool, report: DownloadReport
    ) -> int | None:
        current = await self._primary_qn(page.cid)
        if current is not None and not upgrade:
            return current
        source = self._source(page, prefs)
        playurl = await self._checked(source, prefs)
        report.accept_quality[page.cid] = playurl.accept_quality
        if playurl.is_dash:
            tracks = await self._dash(page, playurl, prefs, source, current)
        elif playurl.durl:
            tracks = await self._durl(page, playurl, source, current)
        else:
            raise NoStreamError(f"{page.bvid}/{page.cid}: playurl has neither dash nor durl")
        if tracks:
            report.new_tracks += await self._commit(page, tracks)
            await self._write_tracks_json(page, playurl, tracks)
        await self.subtitles.fetch(page.aid, page.bvid, page.cid, self.priority)
        return await self._primary_qn(page.cid)

    async def _dash(
        self,
        page: PageRef,
        playurl: Playurl,
        prefs: Preferences,
        source: PlayurlSource,
        current: int | None,
    ) -> list[NewTrack]:
        selection = select_tracks(playurl, prefs)
        if selection is None:
            raise NoStreamError(f"{page.bvid}/{page.cid}: no selectable video track")
        if current is not None and selection.video.id <= current:
            return []
        main = {selection.video.key} | ({selection.audio.key} if selection.audio else set())
        return [
            await self._fetch_dash(page, track, source, track.key in main)
            for track in selection.tracks
        ]

    async def _fetch_dash(
        self, page: PageRef, track: DashTrack, source: PlayurlSource, main: bool
    ) -> NewTrack:
        final = self.storage.track_path(
            page.bvid, page.page_no, page.cid, track.kind.value, track.id, track.codecid
        )
        new = NewTrack(
            kind=track.kind,
            bili_id=track.id,
            codecid=track.codecid,
            codecs=track.codecs or None,
            bandwidth=track.bandwidth or None,
            width=track.width,
            height=track.height,
            frame_rate=track.frame_rate,
            init_range=track.init_range,
            index_range=track.index_range,
            path=self.storage.relative(final),
            size=0,
            main=main,
            source="dash",
            description=track.description(),
        )
        if final.exists():
            new.size = file_size(final)
            return new
        part = self.storage.download_dir(page.cid) / f"{final.name}.part"
        new.size = await self.fetcher.fetch(part, source.track(track.key))
        if not verify_segment_base(part, track.init_range, track.index_range):
            discard(part)
            raise ValidationError(f"{final.name}: bytes do not match segment_base")
        await self._check_duration(part, page)
        await self.storage.move_into_place(part, final)
        discard(part)
        return new

    async def _check_duration(self, path: Path, page: PageRef) -> None:
        actual = await self.tools.duration(path)
        if not duration_ok(actual, page.duration):
            discard(path)
            raise ValidationError(f"{path.name}: duration {actual:.2f}s != {page.duration}s")

    async def _durl(
        self, page: PageRef, playurl: Playurl, source: PlayurlSource, current: int | None
    ) -> list[NewTrack]:
        """F-DL-4 fallback: concat durl segments, split into fMP4 tracks with sidx."""
        if current is not None and playurl.quality <= current:
            return []
        workdir = self.storage.download_dir(page.cid)
        parts = []
        for segment in playurl.durl:
            part = workdir / f"durl_{playurl.quality}_{segment.order}.part"
            await self.fetcher.fetch(part, source.segment(segment.order))
            parts.append(part)
        merged = workdir / f"durl_{playurl.quality}.mp4"
        video_tmp = workdir / "durl_video.m4s"
        audio_tmp = workdir / "durl_audio.m4s"
        try:
            await self.tools.concat(parts, merged)
            has_audio = await self.tools.has_audio(merged)
            await self.tools.split(merged, video_tmp, audio_tmp if has_audio else None)
            tracks = [await self._durl_track(page, video_tmp, TrackKind.VIDEO, playurl.quality)]
            if has_audio:
                tracks.append(await self._durl_track(page, audio_tmp, TrackKind.AUDIO, 0))
        finally:
            for path in (merged, video_tmp, audio_tmp):
                path.unlink(missing_ok=True)
        for part in parts:
            discard(part)
        return tracks

    async def _durl_track(
        self, page: PageRef, path: Path, kind: TrackKind, quality: int
    ) -> NewTrack:
        info = await self.tools.describe(path, kind)
        if not duration_ok(info.duration, page.duration):
            raise ValidationError(f"{path.name}: duration {info.duration:.2f}s != {page.duration}s")
        bili_id = quality if kind is TrackKind.VIDEO else durl_audio_id(info.bandwidth)
        final = self.storage.track_path(
            page.bvid, page.page_no, page.cid, kind.value, bili_id, info.codecid
        )
        if not final.exists():
            await self.storage.move_into_place(path, final)
        size = file_size(final)
        return NewTrack(
            kind=kind,
            bili_id=bili_id,
            codecid=info.codecid,
            codecs=info.codecs,
            bandwidth=info.bandwidth,
            width=info.width,
            height=info.height,
            frame_rate=info.frame_rate,
            init_range=info.init_range,
            index_range=info.index_range,
            path=self.storage.relative(final),
            size=size,
            main=True,
            source="durl",
            description=_durl_description(bili_id, info),
        )

    async def _commit(self, page: PageRef, tracks: list[NewTrack]) -> int:
        """Insert new rows; a new main track becomes primary, older ones of that kind are kept
        as earlier versions (F-DL-11)."""
        added = 0
        async with self.db.write() as session:
            for track in tracks:
                existing = await session.scalar(
                    select(MediaTrack).where(MediaTrack.path == track.path)
                )
                if track.main:
                    await session.execute(
                        update(MediaTrack)
                        .where(
                            MediaTrack.cid == page.cid,
                            MediaTrack.kind == track.kind,
                            MediaTrack.path != track.path,
                        )
                        .values(is_primary=False)
                    )
                if existing is not None:
                    existing.is_primary = existing.is_primary or track.main
                    continue
                session.add(track.row(page.cid, track.main))
                added += 1
        return added

    async def _write_tracks_json(
        self, page: PageRef, playurl: Playurl, tracks: list[NewTrack]
    ) -> None:
        """Track descriptions next to the files so rebuild-index can restore media_track."""
        path = self.storage.tracks_json_path(page.bvid, page.page_no, page.cid)
        previous = {}
        if path.exists():
            raw = await asyncio.to_thread(path.read_text)
            previous = {t["file"]: t for t in json.loads(raw).get("tracks", [])}
        now = self.clock.now().isoformat()
        for track in tracks:
            name = Path(track.path).name
            previous.setdefault(
                name,
                {
                    "file": name,
                    "kind": track.kind.value,
                    "size": track.size,
                    "source": track.source,
                    "captured_at": now,
                    "playurl": playurl.summary(),
                    "description": track.description,
                },
            )
        async with self.db.read() as session:
            rows = await session.scalars(select(MediaTrack).where(MediaTrack.cid == page.cid))
            primary = {Path(r.path).name: r.is_primary for r in rows}
        entries = [
            entry | {"is_primary": primary.get(name, False)} for name, entry in previous.items()
        ]
        document = {
            "aid": page.aid,
            "bvid": page.bvid,
            "cid": page.cid,
            "page_no": page.page_no,
            "tracks": entries,
        }
        await self.storage.write_json(path, document)

    async def _finish(
        self, aid: int, report: DownloadReport, prefs: Preferences, target_count: int
    ) -> None:
        now = self.clock.now()
        async with self.db.write() as session:
            video = await session.get(Video, aid)
            if video is None:
                return
            complete = len([q for q in report.pages.values() if q is not None]) == target_count
            video.incomplete_reason = report.incomplete_reason
            if complete and target_count:
                video.archive_status = (
                    ArchiveStatus.PARTIAL if report.incomplete_reason else ArchiveStatus.COMPLETE
                )
            fresh = video.pubdate is not None and now - video.pubdate < QUALITY_WINDOW
            if fresh and report.wants_quality_probe(prefs):
                await schedule_quality_probe(session, aid, video.pubdate, now)


def _durl_description(bili_id: int, info: TrackInfo) -> dict[str, Any]:
    description: dict[str, Any] = {
        "id": bili_id,
        "codecid": info.codecid,
        "codecs": info.codecs,
        "bandwidth": info.bandwidth,
        "mime_type": f"{info.kind.value}/mp4",
        "segment_base": {"initialization": info.init_range, "index_range": info.index_range},
    }
    if info.kind is TrackKind.VIDEO:
        description |= {"width": info.width, "height": info.height, "frame_rate": info.frame_rate}
    return description
