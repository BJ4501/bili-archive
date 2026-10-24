import json
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
import respx
from sqlalchemy import select

from bili_archive.bili import BiliClient
from bili_archive.bili.reply import MAIN_URL, REPLY_URL
from bili_archive.comments.service import FullCursor, FullPhase
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.db.enums import JobStatus, Priority, RemoteStatus
from bili_archive.db.models import FavoriteFolder, FavoriteItem, Job, Video
from bili_archive.jobs.budget import Budget
from bili_archive.jobs.gates import Gates
from bili_archive.jobs.queue import JobQueue
from bili_archive.jobs.registry import JobContext, JobResult
from bili_archive.jobs.types import JobType, JobView
from bili_archive.runtime import handlers
from bili_archive.runtime.full_comments import full_comment_request
from bili_archive.runtime.handlers import default_registry
from bili_archive.runtime.history import fav_sort_key
from bili_archive.runtime.system import JobSystem
from bili_archive.runtime.worker import LOGIN_RETRY, Worker
from bili_archive.services import AppServices

from .job_fakes import FakeClock, Runtime
from .test_comments import AID, BVID, ReplyServer

FAV_TIME = datetime(2026, 9, 1, tzinfo=UTC)


class FakeAccounts:
    def __init__(self, logged_in: bool = True) -> None:
        self.logged_in = logged_in
        self.checks = 0

    async def check_login(self) -> bool:
        self.checks += 1
        self.logged_in = False
        return False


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
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def env(db: Database, settings: Settings, client: BiliClient, clock: FakeClock) -> JobEnv:
    return JobEnv(db, settings, client, clock)


@pytest.fixture
def replies(bili_mock: respx.MockRouter) -> ReplyServer:
    return ReplyServer().install(bili_mock)


@pytest.fixture
async def video(db: Database) -> None:
    async with db.write() as session:
        session.add(Video(aid=AID, bvid=BVID, duration=32))


def offsets(replies: ReplyServer) -> list[str]:
    return [json.loads(c["pagination_str"])["offset"] for c in replies.calls]


async def full_fetched_at(db: Database) -> datetime | None:
    async with db.read() as session:
        return (await session.get_one(Video, AID)).comment_full_fetched_at


@pytest.mark.usefixtures("video")
async def test_job_continues_under_same_key(
    db: Database, env: JobEnv, replies: ReplyServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(handlers, "FULL_COMMENT_BUDGET", Budget(requests=5))
    await env.queue.enqueue(full_comment_request(AID, BVID, sort_key=-7))
    await env.run()

    first, second = await env.jobs()
    assert first.status is JobStatus.SUCCEEDED and second.status is JobStatus.QUEUED
    assert second.dedup_key == first.dedup_key == f"comment_full:{AID}"
    assert second.priority == Priority.BACKFILL and second.sort_key == -7
    assert second.payload_json == {
        "aid": AID,
        "bvid": BVID,
        "phase": "main",
        "offset": "p6",
        "pages": 5,
        "part": 2,
        "nested_roots": [],
        "nested_index": 0,
    }
    assert await full_fetched_at(db) is None

    await env.queue.enqueue(full_comment_request(AID, BVID))
    assert (await env.jobs())[1].payload_json["offset"] == "p6"

    while any(j.status is JobStatus.QUEUED for j in await env.jobs()):
        env.clock.advance(timedelta(seconds=1))
        await env.run()
    jobs = await env.jobs()
    assert len(jobs) == 3 and all(j.status is JobStatus.SUCCEEDED for j in jobs)
    assert offsets(replies) == ["", *[f"p{n}" for n in range(2, 13)]]
    assert await full_fetched_at(db) == env.clock.now()


@pytest.mark.usefixtures("video")
async def test_job_not_logged_in_defers(db: Database, env: JobEnv, replies: ReplyServer) -> None:
    env.accounts.logged_in = False
    await env.queue.enqueue(full_comment_request(AID, BVID))
    await env.run()
    (job,) = await env.jobs()
    assert job.status is JobStatus.QUEUED and job.attempts == 0
    assert job.next_run_at == env.clock.now() + LOGIN_RETRY
    assert replies.calls == []


@pytest.mark.usefixtures("video")
async def test_job_logged_out_by_api_keeps_cursor(
    db: Database, env: JobEnv, bili_mock: respx.MockRouter
) -> None:
    bili_mock.get(MAIN_URL).mock(
        return_value=httpx.Response(200, json={"code": -101, "message": "账号未登录"})
    )
    cursor = FullCursor(offset="p9", pages_done=8, part=2)
    await env.queue.enqueue(full_comment_request(AID, BVID, cursor=cursor))
    await env.run()
    (job,) = await env.jobs()
    assert job.status is JobStatus.QUEUED and job.attempts == 0
    assert FullCursor.from_payload(job.payload_json) == cursor and env.accounts.checks == 1
    async with db.read() as session:
        row = await session.get_one(Video, AID)
    assert row.comment_fetched_at is None and row.comment_full_fetched_at is None


@pytest.mark.usefixtures("video")
async def test_job_nested_cursor_survives_merge_and_logout(
    db: Database, env: JobEnv, replies: ReplyServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(handlers, "FULL_COMMENT_BUDGET", Budget(requests=5))
    replies.total_pages = 2
    replies.rcounts = {10_000 + n: 10 + n for n in range(6)}
    await env.queue.enqueue(full_comment_request(AID, BVID))
    await env.run()
    queued = (await env.jobs())[1]
    cursor = FullCursor.from_payload(queued.payload_json)
    assert cursor.phase is FullPhase.NESTED and cursor.nested_index == 3
    assert cursor.nested_roots == tuple(10_000 + n for n in reversed(range(6)))

    await env.queue.enqueue(full_comment_request(AID, BVID, sort_key=-9))
    jobs = await env.jobs()
    assert len(jobs) == 2 and FullCursor.from_payload(jobs[1].payload_json) == cursor

    replies.rcounts[10_002] = 0
    env.accounts.logged_in = False
    env.clock.advance(timedelta(seconds=1))
    await env.run()
    job = (await env.jobs())[1]
    assert job.status is JobStatus.QUEUED and job.attempts == 0
    assert FullCursor.from_payload(job.payload_json) == cursor and await full_fetched_at(db) is None

    env.accounts.logged_in = True
    env.clock.advance(LOGIN_RETRY)
    await env.run()
    assert [int(c["root"]) for c in replies.nested_calls] == [10_005 - n for n in range(6)]
    assert len(replies.calls) == 2 and await full_fetched_at(db) == env.clock.now()


@pytest.mark.usefixtures("video")
async def test_job_nested_logged_out_by_api_defers(
    db: Database, env: JobEnv, replies: ReplyServer, bili_mock: respx.MockRouter
) -> None:
    bili_mock.get(REPLY_URL).mock(
        return_value=httpx.Response(200, json={"code": -101, "message": "账号未登录"})
    )
    cursor = FullCursor(FullPhase.NESTED, "", 12, 4, (10_001, 10_002), 1)
    await env.queue.enqueue(full_comment_request(AID, BVID, cursor=cursor))
    await env.run()
    (job,) = await env.jobs()
    assert job.status is JobStatus.QUEUED and job.attempts == 0 and env.accounts.checks == 1
    assert FullCursor.from_payload(job.payload_json) == cursor and replies.calls == []


# --- triggers --------------------------------------------------------------------


async def seed_folders(db: Database) -> None:
    """aid 1/2 in monitored full-mode folder 1 (2 favourited later); 3 in a plain folder;
    4 unfavourited; 5 already done; 6 in an unmonitored full-mode folder; 7 deleted."""
    async with db.write() as session:
        session.add(
            FavoriteFolder(media_id=1, title="full", monitored=True, full_comment_mode=True)
        )
        session.add(FavoriteFolder(media_id=2, title="hot", monitored=True))
        session.add(FavoriteFolder(media_id=3, title="off", full_comment_mode=True))
        for aid in range(1, 8):
            session.add(
                Video(
                    aid=aid,
                    bvid=f"BV{aid}",
                    comment_full_fetched_at=FAV_TIME if aid == 5 else None,
                    remote_status=RemoteStatus.DELETED if aid == 7 else RemoteStatus.NORMAL,
                )
            )
            media_id = {3: 2, 6: 3}.get(aid, 1)
            session.add(
                FavoriteItem(
                    media_id=media_id,
                    resource_type=2,
                    resource_id=aid,
                    fav_time=FAV_TIME + timedelta(days=aid),
                    unfavorited_at=FAV_TIME if aid == 4 else None,
                )
            )
        session.add(FavoriteItem(media_id=2, resource_type=2, resource_id=1, fav_time=FAV_TIME))


async def run_comment(env: JobEnv, aid: int, **payload: Any) -> JobResult:
    env.clock.advance(timedelta(seconds=1))
    job = JobView(
        id=1,
        type=JobType.COMMENT,
        target=str(aid),
        dedup_key=f"comment:{aid}",
        priority=Priority.REFRESH,
        sort_key=0,
        payload={"aid": aid, "bvid": f"BV{aid}"} | payload,
        status=JobStatus.RUNNING,
        attempts=1,
        next_run_at=env.clock.now(),
        lease_owner="t",
        lease_expires_at=None,
        error=None,
        created_at=env.clock.now(),
    )

    async def beat() -> bool:
        return True

    ctx = JobContext(job=job, clock=env.clock, services=env.services, heartbeat=beat)
    return await handlers.comment(ctx)


async def test_full_comment_fetch_queues_full_mode(
    db: Database, env: JobEnv, replies: ReplyServer
) -> None:
    await seed_folders(db)
    assert (await run_comment(env, 1, snapshot=True)).follow_ups == []
    (request,) = (await run_comment(env, 1)).follow_ups
    assert request.type == JobType.COMMENT_FULL and request.key == "comment_full:1"
    assert request.priority == Priority.BACKFILL and request.payload == {"aid": 1, "bvid": "BV1"}
    assert request.sort_key == fav_sort_key(FAV_TIME + timedelta(days=1))
    for aid in range(3, 8):
        assert (await run_comment(env, aid)).follow_ups == [], aid


async def test_startup_sweep(
    db: Database, settings: Settings, client: BiliClient, clock: FakeClock
) -> None:
    await seed_folders(db)
    system = JobSystem(AppServices(db, settings, client, FakeAccounts()), clock=clock)  # type: ignore[arg-type]
    await system.sweep_full_comments()
    jobs = await system.queue.list()
    assert [(j.target, j.sort_key) for j in sorted(jobs, key=lambda j: j.sort_key)] == [
        ("2", fav_sort_key(FAV_TIME + timedelta(days=2))),
        ("1", fav_sort_key(FAV_TIME + timedelta(days=1))),
    ]
    assert {(j.type, j.priority) for j in jobs} == {(JobType.COMMENT_FULL, Priority.BACKFILL)}

    await system.sweep_full_comments()
    assert len(await system.queue.list()) == 2
