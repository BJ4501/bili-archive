"""Danmaku fetch (F-DM-1~3): seg.so segments with XML fallback, raw responses archived
append-only, rows merged by dmid (new rows inserted, `last_seen_at` bumped, nothing deleted).
History backfill (F-DM-1, P4): month date index, then one history seg.so per day."""

from __future__ import annotations

import logging
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any

from google.protobuf.message import DecodeError
from sqlalchemy import select, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.storage import Storage
from ..bili.client import BiliClient
from ..bili.dm import (
    fetch_history_index,
    fetch_history_seg,
    fetch_segment,
    fetch_xml,
    segment_count,
)
from ..bili.errors import BiliApiError, TransportError
from ..db import Database
from ..db.enums import DanmakuSource, Priority
from ..db.models import Danmaku, Page, Video
from ..jobs.clock import Clock
from .history_archive import archive_history_day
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


@dataclass(frozen=True)
class Budget:
    """Per-run cap of a P4 job: at most `requests` API calls or `duration`, whichever first."""

    requests: int = 60
    duration: timedelta = timedelta(minutes=5)


@dataclass
class HistoryReport:
    aid: int
    requests: int = 0
    days: int = 0
    new: int = 0
    finished: bool = True

    def summary(self) -> str:
        state = "done" if self.finished else "to be continued"
        return f"{self.days} days, {self.new} new, {self.requests} requests, {state}"


@dataclass(frozen=True)
class HistoryTarget:
    bvid: str
    cid: int
    start: date
    backfilled_to: date | None


class BudgetSpent(Exception):  # noqa: N818
    pass


class _Meter:
    def __init__(self, budget: Budget, clock: Clock, report: HistoryReport) -> None:
        self.budget = budget
        self.clock = clock
        self.report = report
        self.deadline = clock.now() + budget.duration

    def spend(self) -> None:
        if self.report.requests >= self.budget.requests or self.clock.now() >= self.deadline:
            raise BudgetSpent
        self.report.requests += 1


def _months(first: date, last: date) -> Iterable[date]:
    month = first.replace(day=1)
    while month <= last:
        yield month
        month = (month + timedelta(days=32)).replace(day=1)


def _month_end(month: date) -> date:
    return (month + timedelta(days=32)).replace(day=1) - timedelta(days=1)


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

    async def history_targets(
        self, aid: int, cids: Sequence[int] | None = None
    ) -> list[HistoryTarget]:
        """Active pages not yet backfilled; the range starts at the pubdate month (else the
        day the video was first seen)."""
        async with self.db.read() as session:
            video = await session.get(Video, aid)
            if video is None:
                return []
            query = select(Page).where(
                Page.aid == aid, Page.removed_at.is_(None), Page.history_done_at.is_(None)
            )
            if cids:
                query = query.where(Page.cid.in_(cids))
            pages = list(await session.scalars(query.order_by(Page.page_no)))
        start = (video.pubdate or video.first_seen_at).astimezone(self.client.tz).date()
        return [
            HistoryTarget(
                video.bvid,
                p.cid,
                start,
                date.fromisoformat(p.history_backfill_to) if p.history_backfill_to else None,
            )
            for p in pages
        ]

    async def backfill_history(
        self,
        aid: int,
        *,
        until: date,
        cids: Sequence[int] | None = None,
        priority: int = Priority.BACKFILL,
        budget: Budget | None = None,
    ) -> HistoryReport:
        """History danmaku of [start month, `until`] per cid; progress is committed after
        every day, so an unfinished run (budget spent) resumes where it stopped."""
        report = HistoryReport(aid)
        meter = _Meter(budget or Budget(), self.clock, report)
        try:
            for target in await self.history_targets(aid, cids):
                await self._backfill_page(target, until, priority, meter)
        except BudgetSpent:
            report.finished = False
        return report

    async def _backfill_page(
        self, target: HistoryTarget, until: date, priority: int, meter: _Meter
    ) -> None:
        done = target.backfilled_to
        first = target.start if done is None else max(target.start, done + timedelta(days=1))
        if first > until:
            await self._save_progress(target.cid, done or until, finished=True)
            return
        for month in _months(first, until):
            meter.spend()
            days = await fetch_history_index(
                self.client, target.cid, month.strftime("%Y-%m"), priority
            )
            for day in sorted({date.fromisoformat(d) for d in days}):
                if (done is None or day > done) and day <= until:
                    await self._backfill_day(target, day, priority, meter)
                    done = day
            done = min(_month_end(month), until)
            await self._save_progress(target.cid, done, finished=done >= until)

    async def _backfill_day(
        self, target: HistoryTarget, day: date, priority: int, meter: _Meter
    ) -> None:
        meter.spend()
        fetched_at = self.clock.now()
        content = await fetch_history_seg(self.client, target.cid, day.isoformat(), priority)
        await archive_history_day(
            self.storage, target.bvid, target.cid, fetched_at, day.isoformat(), content
        )
        records = from_segment(content)
        async with self.db.write() as session:
            meter.report.new += await merge_danmaku(
                session, target.cid, records, DanmakuSource.HISTORY, self.clock.now()
            )
            await self._progress(session, target.cid, day, finished=False)
        meter.report.days += 1

    async def _save_progress(self, cid: int, day: date, *, finished: bool) -> None:
        async with self.db.write() as session:
            await self._progress(session, cid, day, finished=finished)

    async def _progress(
        self, session: AsyncSession, cid: int, day: date, *, finished: bool
    ) -> None:
        values: dict[str, Any] = {"history_backfill_to": day.isoformat()}
        if finished:
            values["history_done_at"] = self.clock.now()
        await session.execute(update(Page).where(Page.cid == cid).values(**values))
