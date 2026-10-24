import json
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from sqlalchemy import select, update

from bili_archive.archive.storage import Storage
from bili_archive.bili import BiliClient
from bili_archive.bili.dm import (
    HISTORY_INDEX_URL,
    HISTORY_SEG_URL,
    fetch_history_index,
    fetch_history_seg,
)
from bili_archive.bili.errors import BiliApiError, NotLoggedInError
from bili_archive.config import Settings
from bili_archive.danmaku.records import from_segment
from bili_archive.danmaku.service import DanmakuService, merge_danmaku
from bili_archive.db import Database
from bili_archive.db.enums import DanmakuSource, JobStatus, Priority, RefreshTarget
from bili_archive.db.models import (
    Danmaku,
    FavoriteFolder,
    FavoriteItem,
    Job,
    Page,
    RefreshSchedule,
    Video,
)
from bili_archive.jobs.budget import Budget
from bili_archive.jobs.gates import Gates
from bili_archive.jobs.queue import JobQueue
from bili_archive.jobs.registry import JobResult
from bili_archive.jobs.types import JobType, JobView
from bili_archive.runtime import handlers
from bili_archive.runtime.handlers import danmaku as danmaku_handler
from bili_archive.runtime.handlers import default_registry
from bili_archive.runtime.history import fav_sort_key, history_request
from bili_archive.runtime.system import JobSystem
from bili_archive.runtime.worker import LOGIN_RETRY, Worker
from bili_archive.services import AppServices
from bili_archive.settings_store import update_overrides
from bili_archive.usecases.rebuild import DANMAKU_FILE

from .bili_fixtures import RAW_DIR, envelope
from .job_fakes import FakeClock, Runtime
from .test_danmaku import SegServer, elem, segment
from .test_danmaku import context as danmaku_context

CID = 42861201238
RECORDED = (RAW_DIR / "dmseg.pb").read_bytes()


def raw(name: str) -> bytes:
    return (RAW_DIR / name).read_bytes()


def json_response(name: str) -> httpx.Response:
    return httpx.Response(200, json=json.loads(raw(name)))


def proto_response(content: bytes) -> httpx.Response:
    return httpx.Response(
        200, content=content, headers={"content-type": "application/octet-stream"}
    )


def test_history_path_matches_rebuild(tmp_path: Path) -> None:
    fetched_at = datetime(2026, 10, 24, 1, 2, 3, 456789, tzinfo=UTC)
    path = Storage(tmp_path).danmaku_history_path("BV1ASnE65EWM", CID, fetched_at, "2026-09-03")
    assert path.parent == Storage(tmp_path).danmaku_dir("BV1ASnE65EWM", CID)
    assert path.name == "20261024T010203456789Z.history.2026-09-03.pb.zst"
    match = DANMAKU_FILE.fullmatch(path.name)
    assert match is not None and match["kind"].startswith("history")
    month = Storage(tmp_path).danmaku_history_month_path("BV1ASnE65EWM", CID, fetched_at, "2026-09")
    assert month.name == "20261024T010203456789Z.history.2026-09.pb.zst"
    match = DANMAKU_FILE.fullmatch(month.name)
    assert match is not None and match["kind"].startswith("history")


# --- endpoints -------------------------------------------------------------------


async def test_history_index_dates(bili_mock: respx.MockRouter, client: BiliClient) -> None:
    route = bili_mock.get(HISTORY_INDEX_URL).mock(
        return_value=json_response("dm_history_index.json")
    )
    assert await fetch_history_index(client, CID, "2026-09") == [
        "2026-09-03",
        "2026-09-04",
        "2026-09-20",
    ]
    params = dict(route.calls.last.request.url.params)
    assert params == {"type": "1", "oid": str(CID), "month": "2026-09"}


async def test_history_index_empty_month(bili_mock: respx.MockRouter, client: BiliClient) -> None:
    bili_mock.get(HISTORY_INDEX_URL).mock(return_value=json_response("dm_history_index_empty.json"))
    assert await fetch_history_index(client, CID, "2026-08") == []


async def test_history_index_not_logged_in(bili_mock: respx.MockRouter, client: BiliClient) -> None:
    bili_mock.get(HISTORY_INDEX_URL).mock(
        return_value=json_response("dm_history_not_logged_in.json")
    )
    with pytest.raises(NotLoggedInError):
        await fetch_history_index(client, CID, "2026-09")


async def test_history_seg(bili_mock: respx.MockRouter, client: BiliClient) -> None:
    route = bili_mock.get(HISTORY_SEG_URL).mock(return_value=proto_response(RECORDED))
    content = await fetch_history_seg(client, CID, "2026-09-03")
    assert len(from_segment(content)) == 84
    params = dict(route.calls.last.request.url.params)
    assert params == {"type": "1", "oid": str(CID), "date": "2026-09-03"}


@pytest.mark.parametrize("content_type", ["application/json", "application/octet-stream"])
async def test_history_seg_not_logged_in_json_body(
    bili_mock: respx.MockRouter, client: BiliClient, content_type: str
) -> None:
    body = raw("dm_history_not_logged_in.json")
    bili_mock.get(HISTORY_SEG_URL).mock(
        return_value=httpx.Response(200, content=body, headers={"content-type": content_type})
    )
    with pytest.raises(NotLoggedInError):
        await fetch_history_seg(client, CID, "2026-09-03")


async def test_history_seg_other_error_code(
    bili_mock: respx.MockRouter, client: BiliClient
) -> None:
    body = b'{"code":-400,"message":"bad request"}'
    bili_mock.get(HISTORY_SEG_URL).mock(
        return_value=httpx.Response(200, content=body, headers={"content-type": "text/plain"})
    )
    with pytest.raises(BiliApiError) as info:
        await fetch_history_seg(client, CID, "2026-09-03")
    assert not isinstance(info.value, NotLoggedInError)


# --- backfill --------------------------------------------------------------------

AID, BVID = 117465275176769, "BV1ASnE65EWM"
PUBDATE = datetime(2026, 8, 15, 2, tzinfo=UTC)
UNTIL = date(2026, 10, 24)


class HistoryServer:
    def __init__(self) -> None:
        self.index: dict[str, list[str] | None] = {}
        self.days: dict[str, bytes] = {}
        self.calls: list[str] = []
        self.on_seg: Callable[[str], httpx.Response | None] | None = None

    def _index(self, request: httpx.Request) -> httpx.Response:
        month = request.url.params["month"]
        self.calls.append(month)
        return httpx.Response(200, json=envelope(self.index.get(month)))

    def _seg(self, request: httpx.Request) -> httpx.Response:
        day = request.url.params["date"]
        self.calls.append(day)
        if self.on_seg and (response := self.on_seg(day)):
            return response
        return proto_response(self.days.get(day, b""))

    def install(self, mock: respx.MockRouter) -> "HistoryServer":
        mock.get(HISTORY_INDEX_URL).mock(side_effect=self._index)
        mock.get(HISTORY_SEG_URL).mock(side_effect=self._seg)
        return self


@pytest.fixture
def history(bili_mock: respx.MockRouter) -> HistoryServer:
    server = HistoryServer().install(bili_mock)
    server.index = {"2026-09": ["2026-09-03", "2026-09-04", "2026-09-20"]}
    server.days = {
        "2026-09-03": segment(elem(1, 1000, "a"), elem(2, 2000, "b")),
        "2026-09-04": segment(elem(2, 2000, "b"), elem(3, 3000, "c")),
        "2026-09-20": segment(elem(3, 3000, "c"), elem(4, 4000, "d")),
    }
    return server


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def dm_service(
    db: Database, client: BiliClient, settings: Settings, clock: FakeClock
) -> DanmakuService:
    return DanmakuService(db, client, Storage(settings.data_dir), clock)


async def seed_video(
    db: Database,
    pubdate: datetime | None = PUBDATE,
    first_seen_at: datetime = datetime(2026, 10, 1, tzinfo=UTC),
    **page: Any,
) -> None:
    async with db.write() as session:
        video = Video(aid=AID, bvid=BVID, duration=60, pubdate=pubdate, first_seen_at=first_seen_at)
        session.add(video)
        await session.flush()
        session.add(Page(cid=CID, aid=AID, page_no=1, duration=60, **page))


async def page_row(db: Database) -> Page:
    async with db.read() as session:
        page = await session.get(Page, CID)
        assert page is not None
        return page


async def dm_rows(db: Database) -> dict[int, Danmaku]:
    async with db.read() as session:
        return {d.dmid: d for d in await session.scalars(select(Danmaku))}


async def test_backfill_merges_days_by_dmid(
    db: Database,
    dm_service: DanmakuService,
    history: HistoryServer,
    settings: Settings,
    clock: FakeClock,
) -> None:
    await seed_video(db)
    report = await dm_service.backfill_history(AID, until=UNTIL)

    assert report.finished and (report.days, report.new, report.requests) == (3, 4, 6)
    assert history.calls == [
        "2026-08", "2026-09", "2026-09-03", "2026-09-04", "2026-09-20", "2026-10"
    ]  # fmt: skip
    rows = await dm_rows(db)
    assert sorted(rows) == [1, 2, 3, 4]
    assert {r.source for r in rows.values()} == {DanmakuSource.HISTORY}
    page = await page_row(db)
    assert page.history_backfill_to == "2026-10-24" and page.history_done_at == clock.now()
    files = sorted(p.name for p in Storage(settings.data_dir).danmaku_dir(BVID, CID).iterdir())
    assert [f.split(".", 1)[1] for f in files] == ["history.2026-09.pb.zst"]

    history.calls.clear()
    again = await dm_service.backfill_history(AID, until=UNTIL)
    assert again.finished and again.requests == 0 and history.calls == []


async def test_backfill_keeps_existing_source(
    db: Database, dm_service: DanmakuService, history: HistoryServer, clock: FakeClock
) -> None:
    await seed_video(db)
    async with db.write() as session:
        await merge_danmaku(session, CID, from_segment(segment(elem(2, 2000, "b"))),
                            DanmakuSource.SEG, clock.now())  # fmt: skip
    clock.advance(timedelta(hours=1))
    report = await dm_service.backfill_history(AID, until=UNTIL)
    assert report.new == 3
    rows = await dm_rows(db)
    assert rows[2].source is DanmakuSource.SEG and rows[2].last_seen_at == clock.now()
    assert rows[1].source is DanmakuSource.HISTORY


async def test_backfill_empty_months(
    db: Database, dm_service: DanmakuService, history: HistoryServer
) -> None:
    await seed_video(db, pubdate=None, first_seen_at=datetime(2026, 8, 31, 17, tzinfo=UTC))
    history.index = {"2026-08": None}
    report = await dm_service.backfill_history(AID, until=UNTIL)
    assert report.finished and report.days == 0
    assert history.calls == ["2026-09", "2026-10"]
    page = await page_row(db)
    assert page.history_backfill_to == "2026-10-24" and page.history_done_at is not None


async def test_backfill_skips_done_progress(
    db: Database, dm_service: DanmakuService, history: HistoryServer
) -> None:
    await seed_video(db, history_backfill_to="2026-09-04")
    report = await dm_service.backfill_history(AID, until=UNTIL)
    assert history.calls == ["2026-09", "2026-09-20", "2026-10"]
    assert report.finished and report.days == 1


async def test_backfill_ignores_days_after_until(
    db: Database, dm_service: DanmakuService, history: HistoryServer
) -> None:
    await seed_video(db)
    report = await dm_service.backfill_history(AID, until=date(2026, 9, 10))
    assert history.calls == ["2026-08", "2026-09", "2026-09-03", "2026-09-04"]
    page = await page_row(db)
    assert report.finished and page.history_backfill_to == "2026-09-10"
    assert page.history_done_at is not None


async def test_backfill_request_budget_resumes(
    db: Database, dm_service: DanmakuService, history: HistoryServer
) -> None:
    await seed_video(db)
    budget = Budget(requests=3)
    first = await dm_service.backfill_history(AID, until=UNTIL, budget=budget)
    assert not first.finished and first.requests == 3
    assert history.calls == ["2026-08", "2026-09", "2026-09-03"]
    page = await page_row(db)
    assert page.history_backfill_to == "2026-09-03" and page.history_done_at is None

    history.calls.clear()
    second = await dm_service.backfill_history(AID, until=UNTIL, budget=budget)
    assert history.calls == ["2026-09", "2026-09-04", "2026-09-20"]
    assert not second.finished
    third = await dm_service.backfill_history(AID, until=UNTIL, budget=budget)
    assert third.finished and history.calls[-1] == "2026-10"
    assert sorted(await dm_rows(db)) == [1, 2, 3, 4]


async def test_backfill_time_budget(
    db: Database, dm_service: DanmakuService, history: HistoryServer, clock: FakeClock
) -> None:
    await seed_video(db)

    def slow(day: str) -> None:
        clock.advance(timedelta(minutes=3))

    history.on_seg = slow
    report = await dm_service.backfill_history(AID, until=UNTIL)
    assert not report.finished and report.days == 2
    assert (await page_row(db)).history_backfill_to == "2026-09-04"


async def test_backfill_not_logged_in_keeps_progress(
    db: Database, dm_service: DanmakuService, history: HistoryServer
) -> None:
    await seed_video(db)
    logged_out = json_response("dm_history_not_logged_in.json")
    history.on_seg = lambda day: logged_out if day == "2026-09-04" else None
    with pytest.raises(NotLoggedInError):
        await dm_service.backfill_history(AID, until=UNTIL)
    page = await page_row(db)
    assert page.history_backfill_to == "2026-09-03" and page.history_done_at is None
    assert sorted(await dm_rows(db)) == [1, 2]


async def test_backfill_skips_removed_and_done_pages(
    db: Database, dm_service: DanmakuService, history: HistoryServer, clock: FakeClock
) -> None:
    await seed_video(db, history_done_at=clock.now())
    async with db.write() as session:
        session.add(Page(cid=CID + 1, aid=AID, page_no=2, removed_at=clock.now()))
    report = await dm_service.backfill_history(AID, until=UNTIL)
    assert report.finished and report.requests == 0


# --- job -------------------------------------------------------------------------


class FakeAccounts:
    def __init__(self, logged_in: bool = True) -> None:
        self.logged_in = logged_in


class JobEnv:
    def __init__(
        self, db: Database, settings: Settings, client: BiliClient, clock: FakeClock
    ) -> None:
        self.db = db
        self.clock = clock
        self.accounts = FakeAccounts()
        self.services = AppServices(db, settings, client, self.accounts)  # type: ignore[arg-type]
        self.queue = JobQueue(db, clock)
        self.worker = Worker(
            self.queue,
            default_registry(),
            db=db,
            clock=clock,
            gates=Gates(tz="Asia/Shanghai"),
            runtime=Runtime(),
            services=self.services,
        )

    async def run(self) -> list[JobView]:
        started = await self.worker.tick()
        await self.worker.wait_idle()
        return started

    async def jobs(self) -> list[Job]:
        async with self.db.read() as session:
            return list(await session.scalars(select(Job).order_by(Job.id)))


@pytest.fixture
def env(db: Database, settings: Settings, client: BiliClient, clock: FakeClock) -> JobEnv:
    return JobEnv(db, settings, client, clock)


async def test_job_continues_under_same_key_with_fixed_until(
    db: Database, env: JobEnv, history: HistoryServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    await seed_video(db)
    monkeypatch.setattr(handlers, "HISTORY_BUDGET", Budget(requests=3))
    await env.queue.enqueue(history_request(AID, BVID, sort_key=-5))
    assert [j.type for j in await env.run()] == [JobType.DANMAKU_HISTORY]

    first, second = await env.jobs()
    assert first.status is JobStatus.SUCCEEDED and second.status is JobStatus.QUEUED
    assert second.dedup_key == first.dedup_key == f"danmaku_history:{AID}"
    assert second.priority == Priority.BACKFILL and second.sort_key == -5
    assert second.payload_json["until"] == "2026-10-21"  # FakeClock start, Asia/Shanghai

    env.clock.advance(timedelta(days=3))
    while any(j.status is JobStatus.QUEUED for j in await env.jobs()):
        await env.run()
    jobs = await env.jobs()
    assert all(j.status is JobStatus.SUCCEEDED for j in jobs) and len(jobs) == 3
    page = await page_row(db)
    assert page.history_backfill_to == "2026-10-21" and page.history_done_at is not None


async def test_job_not_logged_in_defers(db: Database, env: JobEnv, history: HistoryServer) -> None:
    await seed_video(db)
    env.accounts.logged_in = False
    await env.queue.enqueue(history_request(AID, BVID))
    await env.run()
    (job,) = await env.jobs()
    assert job.status is JobStatus.QUEUED and job.attempts == 0
    assert job.next_run_at == env.clock.now() + LOGIN_RETRY
    assert history.calls == []


async def test_job_logged_out_by_api_defers(
    db: Database, env: JobEnv, history: HistoryServer
) -> None:
    await seed_video(db)
    logged_out = json_response("dm_history_not_logged_in.json")
    history.on_seg = lambda day: logged_out if day == "2026-09-04" else None
    await env.queue.enqueue(history_request(AID, BVID))
    await env.run()
    (job,) = await env.jobs()
    assert job.status is JobStatus.QUEUED and job.attempts == 0
    assert (await page_row(db)).history_backfill_to == "2026-09-03"


async def test_job_disabled_is_noop(
    db: Database, env: JobEnv, history: HistoryServer, settings: Settings
) -> None:
    await seed_video(db)
    await update_overrides(db, settings, {"history_danmaku_enabled": False})
    await env.queue.enqueue(history_request(AID, BVID))
    await env.run()
    (job,) = await env.jobs()
    assert job.status is JobStatus.SUCCEEDED and history.calls == []


# --- triggers --------------------------------------------------------------------


@pytest.fixture
def seg(bili_mock: respx.MockRouter) -> SegServer:
    server = SegServer().install(bili_mock)
    server.segments = {1: segment(elem(9, 100, "x"))}
    return server


async def run_danmaku(env: JobEnv, **payload: Any) -> JobResult:
    env.clock.advance(timedelta(seconds=1))
    ctx = danmaku_context(env.services, env.clock, **payload)
    return await danmaku_handler(ctx)


async def test_full_danmaku_fetch_queues_history(
    db: Database, env: JobEnv, seg: SegServer, clock: FakeClock
) -> None:
    await seed_video(db)
    async with db.write() as session:
        session.add(FavoriteItem(media_id=1, resource_type=2, resource_id=AID,
                                 fav_time=datetime(2026, 9, 1, tzinfo=UTC)))  # fmt: skip
        session.add(FavoriteFolder(media_id=1, title="f"))

    assert (await run_danmaku(env, snapshot=True)).follow_ups == []
    (request,) = (await run_danmaku(env)).follow_ups
    assert request.type == JobType.DANMAKU_HISTORY and request.key == f"danmaku_history:{AID}"
    assert request.priority == Priority.BACKFILL and "until" not in request.payload
    assert request.sort_key == -int(datetime(2026, 9, 1, tzinfo=UTC).timestamp())

    async with db.write() as session:
        await session.execute(update(Page).values(history_done_at=clock.now()))
    assert (await run_danmaku(env)).follow_ups == []


async def test_full_fetch_skips_history_when_disabled(
    db: Database, env: JobEnv, seg: SegServer, settings: Settings
) -> None:
    await seed_video(db)
    await update_overrides(db, settings, {"history_danmaku_enabled": False})
    assert (await run_danmaku(env)).follow_ups == []


async def seed_sweep(db: Database, clock: FakeClock) -> None:
    """aid 1/2: pending after a full fetch (2 favourited later); 3: never fully fetched;
    4: backfill done; 5: only a removed page left."""
    now = clock.now()
    async with db.write() as session:
        session.add(FavoriteFolder(media_id=1, title="f"))
        for aid in range(1, 6):
            session.add(Video(aid=aid, bvid=f"BV{aid}", pubdate=PUBDATE))
        await session.flush()
        for aid in range(1, 6):
            session.add(
                Page(
                    cid=aid * 10,
                    aid=aid,
                    page_no=1,
                    history_done_at=now if aid == 4 else None,
                    removed_at=now if aid == 5 else None,
                )
            )
            session.add(
                RefreshSchedule(
                    target_type=RefreshTarget.DANMAKU,
                    target_id=str(aid),
                    next_run_at=now,
                    last_ok_at=None if aid == 3 else now,
                )
            )
            fav_time = datetime(2026, 9, aid, tzinfo=UTC)
            session.add(
                FavoriteItem(media_id=1, resource_type=2, resource_id=aid, fav_time=fav_time)
            )


async def test_startup_sweep(
    db: Database, settings: Settings, client: BiliClient, clock: FakeClock
) -> None:
    await seed_sweep(db, clock)
    system = JobSystem(AppServices(db, settings, client, FakeAccounts()), clock=clock)  # type: ignore[arg-type]
    await system.sweep_history()
    jobs = await system.queue.list()
    assert sorted((j.sort_key, j.target) for j in jobs) == [
        (fav_sort_key(datetime(2026, 9, 2, tzinfo=UTC)), "2"),
        (fav_sort_key(datetime(2026, 9, 1, tzinfo=UTC)), "1"),
    ]
    assert {j.type for j in jobs} == {JobType.DANMAKU_HISTORY}
    assert {j.priority for j in jobs} == {Priority.BACKFILL}

    await system.sweep_history()
    assert len(await system.queue.list()) == 2


async def test_startup_sweep_disabled(
    db: Database, settings: Settings, client: BiliClient, clock: FakeClock
) -> None:
    await seed_sweep(db, clock)
    await update_overrides(db, settings, {"history_danmaku_enabled": False})
    system = JobSystem(AppServices(db, settings, client, FakeAccounts()), clock=clock)  # type: ignore[arg-type]
    await system.sweep_history()
    assert await system.queue.list() == []
