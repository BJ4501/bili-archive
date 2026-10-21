"""Danmaku fetch (F-DM-1~3): seg.so segments with XML fallback, raw responses archived
append-only, rows merged by dmid (new rows inserted, `last_seen_at` bumped, nothing deleted)."""

from __future__ import annotations

import logging
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime

from google.protobuf.message import DecodeError
from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.storage import Storage
from ..bili.client import BiliClient
from ..bili.dm import fetch_segment, fetch_xml, segment_count
from ..bili.errors import BiliApiError, TransportError
from ..db import Database
from ..db.enums import DanmakuSource, Priority
from ..db.models import Danmaku, Page, Video
from ..jobs.clock import Clock
from .records import DanmakuRecord, from_segment, from_xml

log = logging.getLogger(__name__)

BATCH = 500
FALLBACK_ERRORS = (BiliApiError, TransportError, DecodeError)


@dataclass
class PageReport:
    cid: int
    source: DanmakuSource
    segments: int = 0
    seen: int = 0
    new: int = 0


@dataclass
class DanmakuReport:
    aid: int
    pages: list[PageReport] = field(default_factory=list)

    @property
    def new(self) -> int:
        return sum(p.new for p in self.pages)

    def summary(self) -> str:
        return ", ".join(f"{p.cid}: {p.source} {p.new}/{p.seen} new" for p in self.pages)


@dataclass(frozen=True)
class PageTarget:
    bvid: str
    aid: int
    cid: int
    duration: int | None


def _chunks[T](items: Sequence[T], size: int = BATCH) -> Iterable[Sequence[T]]:
    for start in range(0, len(items), size):
        yield items[start : start + size]


async def merge_danmaku(
    session: AsyncSession,
    cid: int,
    records: Iterable[DanmakuRecord],
    source: DanmakuSource,
    now: datetime,
) -> int:
    """Upsert by dmid; returns how many were new. Existing rows only get `last_seen_at`."""
    unique = list({r.dmid: r for r in records}.values())
    new = 0
    for chunk in _chunks(unique):
        ids = [r.dmid for r in chunk]
        known = set(await session.scalars(select(Danmaku.dmid).where(Danmaku.dmid.in_(ids))))
        new += len(set(ids) - known)
        statement = insert(Danmaku).values([r.row(cid, source, now) for r in chunk])
        statement = statement.on_conflict_do_update(
            index_elements=[Danmaku.dmid], set_={"last_seen_at": statement.excluded.last_seen_at}
        )
        await session.execute(statement)
    return new


class DanmakuService:
    def __init__(self, db: Database, client: BiliClient, storage: Storage, clock: Clock) -> None:
        self.db = db
        self.client = client
        self.storage = storage
        self.clock = clock

    async def targets(self, aid: int, cids: Sequence[int] | None = None) -> list[PageTarget]:
        async with self.db.read() as session:
            video = await session.get(Video, aid)
            if video is None:
                return []
            query = select(Page).where(Page.aid == aid, Page.removed_at.is_(None))
            if cids:
                query = query.where(Page.cid.in_(cids))
            pages = list(await session.scalars(query.order_by(Page.page_no)))
        return [PageTarget(video.bvid, aid, p.cid, p.duration or video.duration) for p in pages]

    async def fetch(
        self, aid: int, *, cids: Sequence[int] | None = None, priority: int = Priority.REFRESH
    ) -> DanmakuReport:
        report = DanmakuReport(aid)
        for target in await self.targets(aid, cids):
            report.pages.append(await self.fetch_page(target, priority))
        return report

    async def fetch_page(self, target: PageTarget, priority: int) -> PageReport:
        fetched_at = self.clock.now()
        try:
            report, records = await self._segments(target, fetched_at, priority)
        except FALLBACK_ERRORS as exc:
            log.info("seg.so for %s failed (%s), falling back to XML", target.cid, exc)
            report, records = await self._xml(target, fetched_at, priority, exc)
        async with self.db.write() as session:
            report.new = await merge_danmaku(
                session, target.cid, records, report.source, self.clock.now()
            )
        report.seen = len({r.dmid for r in records})
        return report

    async def _segments(
        self, target: PageTarget, fetched_at: datetime, priority: int
    ) -> tuple[PageReport, list[DanmakuRecord]]:
        report = PageReport(target.cid, DanmakuSource.SEG)
        records: list[DanmakuRecord] = []
        for index in range(1, segment_count(target.duration) + 1):
            segment = await fetch_segment(self.client, target.aid, target.cid, index, priority)
            if segment.ended:
                break
            path = self.storage.danmaku_seg_path(target.bvid, target.cid, fetched_at, index)
            await self.storage.append_zst(path, segment.content)
            records += from_segment(segment.content)
            report.segments = index
        return report, records

    async def _xml(
        self, target: PageTarget, fetched_at: datetime, priority: int, cause: Exception
    ) -> tuple[PageReport, list[DanmakuRecord]]:
        try:
            content = await fetch_xml(self.client, target.cid, priority)
            records = from_xml(content)
        except (*FALLBACK_ERRORS, SyntaxError) as exc:
            raise cause from exc
        await self.storage.append_zst(
            self.storage.danmaku_xml_path(target.bvid, target.cid, fetched_at), content
        )
        return PageReport(target.cid, DanmakuSource.XML, segments=1), records
