import asyncio
from datetime import datetime, timedelta

import pytest
import respx
from sqlalchemy import select

from bili_archive.accounts import AccountService
from bili_archive.bili import BiliClient
from bili_archive.config import Settings
from bili_archive.crypto import CredentialCipher
from bili_archive.db import Database
from bili_archive.db.enums import JobStatus, Priority, RefreshTarget, RemoteStatus
from bili_archive.db.models import (
    FavoriteFolder,
    FavoriteItem,
    OpsMetricSnapshot,
    RefreshSchedule,
    Video,
)
from bili_archive.jobs.policy import DORMANT_RECHECK
from bili_archive.jobs.queue import JobQueue
from bili_archive.jobs.schedules import ensure_refresh_schedules, schedule_quality_probe
from bili_archive.jobs.types import JobRequest, JobType
from bili_archive.runtime.scheduler import JobScheduler, Periodic
from bili_archive.runtime.system import JobSystem, maintenance_tasks
from bili_archive.services import AppServices

from .job_fakes import START, FakeClock, Runtime

D = timedelta(days=1)
AID = 170001


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def queue(db: Database, clock: FakeClock) -> JobQueue:
    return JobQueue(db, clock)


def make_scheduler(db: Database, queue: JobQueue, clock: FakeClock, **kw: object) -> JobScheduler:
    kw.setdefault("rng", lambda: 0.5)
    return JobScheduler(db, queue, clock=clock, runtime=Runtime(poll_interval="30m"), **kw)


async def add_folder(db: Database, media_id: int, *, monitored: bool = True, synced=None) -> None:
    async with db.write() as session:
        session.add(FavoriteFolder(media_id=media_id, monitored=monitored, last_synced_at=synced))


async def add_video(
    db: Database,
    aid: int = AID,
    *,
    pubdate: datetime | None = None,
    fav_time: datetime | None = None,
    status: RemoteStatus = RemoteStatus.NORMAL,
) -> None:
    async with db.write() as session:
        session.add(Video(aid=aid, bvid=f"BV{aid}", pubdate=pubdate, remote_status=status))
        if fav_time is not None:
            if await session.get(FavoriteFolder, 1) is None:
                session.add(FavoriteFolder(media_id=1))
            session.add(
                FavoriteItem(media_id=1, resource_type=2, resource_id=aid, fav_time=fav_time)
            )


async def schedules(db: Database) -> dict[RefreshTarget, RefreshSchedule]:
    async with db.read() as session:
        return {r.target_type: r for r in await session.scalars(select(RefreshSchedule))}


async def test_polls_monitored_folders_with_jitter(db: Database, queue: JobQueue, clock: FakeClock):
    await add_folder(db, 11)
    await add_folder(db, 12, monitored=False)
    await add_folder(db, 13, synced=START - timedelta(minutes=10))
    scheduler = make_scheduler(db, queue, clock, rng=lambda: 0.0)
    [job] = await scheduler.tick()
    assert (job.type, job.target, job.priority) == (JobType.FOLDER_SYNC, "11", Priority.RESCUE)
    assert job.payload == {"media_id": 11, "full": True}
    assert scheduler.folder_due[11] == START + timedelta(minutes=24)
    assert scheduler.folder_due[13] == START + timedelta(minutes=14)
    clock.advance(timedelta(minutes=14))
    [job13] = await scheduler.tick()
    assert job13.target == "13"


async def test_folder_poll_dedups_and_runs_daily_full_sync(
    db: Database, queue: JobQueue, clock: FakeClock
) -> None:
    await add_folder(db, 11)
    scheduler = make_scheduler(db, queue, clock)
    [first] = await scheduler.tick()
    assert await scheduler.tick() == []
    clock.advance(timedelta(minutes=30))
    assert await scheduler.tick() == []
    [merged] = await queue.list(statuses=[JobStatus.QUEUED])
    assert merged.id == first.id
    await queue.claim("w", timedelta(minutes=5))
    await queue.complete(first.id, "w")
    clock.advance(timedelta(minutes=30))
    [second] = await scheduler.tick()
    assert second.payload == {"media_id": 11}
    await queue.cancel(second.id)
    clock.advance(D)
    [third] = await scheduler.tick()
    assert third.payload == {"media_id": 11, "full": True}


async def test_unmonitored_folder_is_dropped(db: Database, queue: JobQueue, clock: FakeClock):
    await add_folder(db, 11)
    scheduler = make_scheduler(db, queue, clock)
    await scheduler.tick()
    async with db.write() as session:
        (await session.get(FavoriteFolder, 11)).monitored = False  # type: ignore[union-attr]
    await scheduler.tick()
    assert scheduler.folder_due == {}


async def test_refresh_schedule_first_fetch_then_heat(
    db: Database, queue: JobQueue, clock: FakeClock
) -> None:
    await add_video(db, pubdate=START - 400 * D, fav_time=START - 10 * D)
    async with db.write() as session:
        await ensure_refresh_schedules(session, AID, START)
    scheduler = make_scheduler(db, queue, clock)
    jobs = await scheduler.tick()
    assert {(j.type, j.priority) for j in jobs} == {
        (JobType.DANMAKU, Priority.FIRST_FETCH),
        (JobType.COMMENT, Priority.FIRST_FETCH),
        (JobType.META_REFRESH, Priority.FIRST_FETCH),
    }
    assert all(j.target == str(AID) and j.payload == {"aid": AID} for j in jobs)
    rows = await schedules(db)
    assert rows[RefreshTarget.DANMAKU].next_run_at == START + 3 * D
    assert rows[RefreshTarget.COMMENT].next_run_at == START + 7 * D
    assert rows[RefreshTarget.META].next_run_at == START + 3 * D
    assert await scheduler.tick() == []


async def test_refresh_after_success_is_p3(db: Database, queue: JobQueue, clock: FakeClock):
    await add_video(db, pubdate=START - D)
    async with db.write() as session:
        session.add(
            RefreshSchedule(
                target_type=RefreshTarget.DANMAKU,
                target_id=str(AID),
                next_run_at=START,
                last_ok_at=START - D,
            )
        )
    [job] = await make_scheduler(db, queue, clock).tick()
    assert job.priority == Priority.REFRESH
    assert (await schedules(db))[RefreshTarget.DANMAKU].next_run_at == START + D


async def test_deleted_video_stops_danmaku_but_keeps_meta(
    db: Database, queue: JobQueue, clock: FakeClock
) -> None:
    await add_video(db, pubdate=START - D, status=RemoteStatus.DELETED)
    async with db.write() as session:
        await ensure_refresh_schedules(session, AID, START)
    [job] = await make_scheduler(db, queue, clock).tick()
    assert job.type == JobType.META_REFRESH
    rows = await schedules(db)
    assert rows[RefreshTarget.DANMAKU].next_run_at == START + DORMANT_RECHECK
    assert rows[RefreshTarget.META].next_run_at == START + DORMANT_RECHECK


async def test_reviewing_meta_backoff_streak(db: Database, queue: JobQueue, clock: FakeClock):
    await add_video(db, pubdate=START - D, status=RemoteStatus.REVIEWING)
    async with db.write() as session:
        session.add(
            RefreshSchedule(target_type=RefreshTarget.META, target_id=str(AID), next_run_at=START)
        )
    scheduler = make_scheduler(db, queue, clock)
    expected = [timedelta(hours=6), timedelta(hours=12), timedelta(hours=24)]
    for step, interval in enumerate(expected):
        [job] = await scheduler.tick()
        row = (await schedules(db))[RefreshTarget.META]
        assert row.interval_policy == f"reviewing:{step}"
        assert row.next_run_at == clock.now() + interval
        await queue.cancel(job.id)
        clock.advance(interval)


async def test_quality_probe_at_6_24_48_hours(db: Database, queue: JobQueue, clock: FakeClock):
    pub = START - timedelta(hours=1)
    await add_video(db, pubdate=pub)
    async with db.write() as session:
        assert await schedule_quality_probe(session, AID, pub, START)
    assert (await schedules(db))[RefreshTarget.QUALITY].next_run_at == pub + timedelta(hours=6)
    scheduler = make_scheduler(db, queue, clock)
    probe_times = []
    for hours in (6, 24, 48):
        clock.advance(pub + timedelta(hours=hours) - clock.now())
        [job] = await scheduler.tick()
        assert job.type == JobType.QUALITY_PROBE and job.priority == Priority.REFRESH
        probe_times.append(clock.now())
        await queue.cancel(job.id)
    assert probe_times == [pub + timedelta(hours=h) for h in (6, 24, 48)]
    assert RefreshTarget.QUALITY not in await schedules(db)


async def test_quality_probe_not_scheduled_for_old_videos(db: Database) -> None:
    async with db.write() as session:
        assert not await schedule_quality_probe(session, AID, START - 3 * D, START)
        assert not await schedule_quality_probe(session, AID, None, START)


async def test_orphan_schedule_removed(db: Database, queue: JobQueue, clock: FakeClock) -> None:
    async with db.write() as session:
        session.add(
            RefreshSchedule(target_type=RefreshTarget.META, target_id="999", next_run_at=START)
        )
    assert await make_scheduler(db, queue, clock).tick() == []
    assert await schedules(db) == {}


async def test_periodic_tasks_respect_interval_and_circuit(
    db: Database, queue: JobQueue, clock: FakeClock
) -> None:
    calls: list[str] = []
    paused = False

    async def action() -> None:
        calls.append("run")
        raise RuntimeError("transient")

    task = Periodic("wbi", timedelta(hours=1), action, jitter=0.0)
    scheduler = make_scheduler(db, queue, clock, periodic=[task], api_paused=lambda: paused)
    await scheduler.tick()
    await scheduler.tick()
    assert calls == ["run"]
    clock.advance(timedelta(hours=1))
    paused = True
    await scheduler.tick()
    assert calls == ["run"]
    paused = False
    await scheduler.tick()
    assert calls == ["run", "run"]


async def test_wakes_worker_on_new_jobs(db: Database, queue: JobQueue, clock: FakeClock):
    woken: list[bool] = []
    await add_folder(db, 11)
    scheduler = make_scheduler(db, queue, clock, on_enqueue=lambda: woken.append(True))
    await scheduler.tick()
    await scheduler.tick()
    assert woken == [True]


class FakeAccounts:
    def __init__(self, logged_in: bool) -> None:
        self.logged_in = logged_in
        self.calls: list[str] = []

    async def check_login(self) -> bool:
        self.calls.append("check_login")
        return True

    async def refresh_if_needed(self) -> bool:
        self.calls.append("refresh")
        return False


class FakeClient:
    def __init__(self) -> None:
        self.calls: list[str] = []

    async def ensure_ready(self) -> None:
        self.calls.append("ensure_ready")

    async def refresh_wbi_keys(self) -> None:
        self.calls.append("wbi")


@pytest.mark.parametrize("logged_in", [True, False])
async def test_maintenance_tasks(logged_in: bool, settings: Settings) -> None:
    accounts, client = FakeAccounts(logged_in), FakeClient()
    services = AppServices(None, settings, client, accounts)  # type: ignore[arg-type]
    for task in maintenance_tasks(services):
        await task.action()
    assert client.calls == ["ensure_ready", "wbi"]
    assert accounts.calls == (["check_login", "refresh"] if logged_in else [])


async def test_job_system_samples_ops_metrics(
    db: Database, settings: Settings, client: BiliClient
) -> None:
    clock = FakeClock()
    settings = settings.model_copy(update={"ops_snapshot_interval": timedelta(minutes=5)})
    system = JobSystem(AppServices(db, settings, client, None), clock=clock)  # type: ignore[arg-type]
    await system.queue.enqueue(JobRequest(JobType.DANMAKU, "1", Priority.BACKFILL))
    [task] = [t for t in system.scheduler.periodic if t.name == "ops_snapshot"]
    assert task.interval == timedelta(minutes=5) and not task.uses_api
    await system.scheduler.run_periodic(clock.now())
    await system.scheduler.run_periodic(clock.now() + timedelta(minutes=1))
    async with db.read() as session:
        [row] = await session.scalars(select(OpsMetricSnapshot))
    assert row.captured_at == clock.now()
    assert row.payload_json["queue_by_priority"]["4"] == 1


async def test_job_system_start_stop(
    db: Database, settings: Settings, client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    accounts = AccountService(db, CredentialCipher(settings.app_secret_key), client)
    await accounts.start()
    system = JobSystem(AppServices(db, settings, client, accounts))
    await system.queue.enqueue(JobRequest(JobType.DANMAKU, "1", Priority.REFRESH))
    await system.start()
    for _ in range(50):
        jobs = await system.queue.list(statuses=[JobStatus.SUCCEEDED])
        if jobs:
            break
        await asyncio.sleep(0.02)
    await system.stop()
    assert [j.target for j in jobs] == ["1"]
