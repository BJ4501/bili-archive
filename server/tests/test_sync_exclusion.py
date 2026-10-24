from datetime import timedelta
from types import SimpleNamespace

import pytest
import respx
from sqlalchemy import select

from bili_archive.archive.exclusions import unexclude
from bili_archive.archive.folders import FolderSync
from bili_archive.archive.removal import delete_video
from bili_archive.archive.storage import Storage
from bili_archive.bili import BiliClient
from bili_archive.bili.bvid import av2bv
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.db.enums import JobStatus, Priority, RemoteStatus
from bili_archive.db.models import FavoriteFolder, FavoriteItem, SyncExclusion, Video
from bili_archive.jobs.queue import JobQueue
from bili_archive.jobs.registry import JobContext, JobResult
from bili_archive.jobs.types import JobRequest, JobType, JobView
from bili_archive.runtime.full_comments import pending_full_comments
from bili_archive.runtime.handlers import default_registry
from bili_archive.runtime.history import pending_history
from bili_archive.runtime.system import JobSystem
from bili_archive.services import AppServices
from bili_archive.usecases.rebuild import rebuild_index

from .fav_fixtures import BASE_FAV, FolderServer, VideoServer, media, view_data
from .job_fakes import FakeClock
from .test_comment_full import FakeAccounts, seed_folders
from .test_danmaku_history import seed_sweep
from .test_rebuild import AID as REBUILD_AID
from .test_rebuild import BVID as REBUILD_BVID
from .test_rebuild import write_video

FOLDER = 1001
LEASE = timedelta(minutes=5)


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


async def exclude(db: Database, *aids: int) -> None:
    async with db.write() as session:
        session.add_all(SyncExclusion(aid=aid, bvid=av2bv(aid), title=f"t{aid}") for aid in aids)


async def test_folder_sync_registers_but_skips_excluded(
    db: Database, client: BiliClient, bili_mock: respx.MockRouter, clock: FakeClock
) -> None:
    server = FolderServer().install(bili_mock)
    server.set(FOLDER, [media(100 + i, BASE_FAV - i * 60) for i in range(3)])
    async with db.write() as session:
        session.add(FavoriteFolder(media_id=FOLDER, monitored=True))
    await exclude(db, 101)
    queue = JobQueue(db, clock)

    report = await FolderSync(db, client, queue, clock).run(FOLDER)

    assert report.excluded == [101] and report.jobs == 2
    async with db.read() as session:
        items = set(await session.scalars(select(FavoriteItem.resource_id)))
        videos = set(await session.scalars(select(Video.aid)))
    assert items == {100, 101, 102} and videos == {100, 102}
    assert {j.target for j in await queue.list()} == {"100", "102"}


def job_system(db: Database, settings: Settings, client: BiliClient, clock: FakeClock) -> JobSystem:
    return JobSystem(AppServices(db, settings, client, FakeAccounts()), clock=clock)  # type: ignore[arg-type]


async def test_history_pending_and_sweep_skip_excluded(
    db: Database, settings: Settings, client: BiliClient, clock: FakeClock
) -> None:
    await seed_sweep(db, clock)
    await exclude(db, 2)
    async with db.read() as session:
        assert await pending_history(session, aids=[2]) == []
    system = job_system(db, settings, client, clock)
    await system.sweep_history()
    assert [j.target for j in await system.queue.list()] == ["1"]


async def test_full_comments_pending_and_sweep_skip_excluded(
    db: Database, settings: Settings, client: BiliClient, clock: FakeClock
) -> None:
    await seed_folders(db)
    await exclude(db, 2)
    async with db.read() as session:
        assert [r.target for r in await pending_full_comments(session, media_id=1)] == ["1"]
    system = job_system(db, settings, client, clock)
    await system.sweep_full_comments()
    assert [j.target for j in await system.queue.list()] == ["1"]


def video_job(job_type: str, aid: int, clock: FakeClock) -> JobView:
    return JobView(
        id=1,
        type=job_type,
        target=str(aid),
        dedup_key=f"{job_type}:{aid}",
        priority=Priority.RESCUE,
        sort_key=0,
        payload={"aid": aid, "bvid": av2bv(aid)},
        status=JobStatus.RUNNING,
        attempts=1,
        next_run_at=clock.now(),
        lease_owner="t",
        lease_expires_at=None,
        error=None,
        created_at=clock.now(),
    )


async def test_video_jobs_of_excluded_aid_are_noops(db: Database, clock: FakeClock) -> None:
    await exclude(db, 7)
    registry = default_registry()
    services = SimpleNamespace(db=db)

    async def beat() -> bool:
        return True

    for job_type in set(registry.types) - {JobType.FOLDER_SYNC}:
        ctx = JobContext(video_job(job_type, 7, clock), clock, services, beat)
        assert await registry.get(job_type).handler(ctx) == JobResult(), job_type


async def test_rebuild_skips_excluded_dirs(db: Database, settings: Settings) -> None:
    await write_video(Storage(settings.data_dir))
    await exclude(db, REBUILD_AID)

    report = await rebuild_index(db, settings.data_dir)

    assert report.videos == 0 and report.excluded == [REBUILD_BVID] and not report.errors
    async with db.read() as session:
        assert await session.get(Video, REBUILD_AID) is None


async def run_next(db: Database, clock: FakeClock, services: SimpleNamespace) -> JobView:
    queue = JobQueue(db, clock)
    [job] = await queue.claim("t", LEASE)

    async def beat() -> bool:
        return True

    ctx = JobContext(job, clock, services, beat)
    result = await default_registry().get(job.type).handler(ctx)
    await queue.complete(job.id, "t", [])
    assert result is not None
    return job


async def test_unexclude_rescues_while_folder_is_unchanged(
    db: Database,
    client: BiliClient,
    bili_mock: respx.MockRouter,
    settings: Settings,
    clock: FakeClock,
) -> None:
    server = FolderServer().install(bili_mock)
    server.set(FOLDER, [media(100 + i, BASE_FAV - i * 60) for i in range(2)])
    async with db.write() as session:
        session.add(FavoriteFolder(media_id=FOLDER, monitored=True))
    queue = JobQueue(db, clock)
    sync = FolderSync(db, client, queue, clock)
    await sync.run(FOLDER)
    for job in await queue.list():
        await queue.cancel(job.id)
    async with db.write() as session:
        await delete_video(session, await session.get(Video, 101))

    assert (await sync.run(FOLDER)).skipped
    assert await queue.list(statuses=[JobStatus.QUEUED]) == []

    result = await unexclude(db, queue, 101)
    assert result is not None and result.rescue is not None
    assert result.rescue.payload == {"aid": 101, "bvid": av2bv(101), "fav_time": BASE_FAV - 60}
    assert (await sync.run(FOLDER)).skipped

    VideoServer().install(bili_mock).ok(av2bv(101), view_data(aid=101, bvid=av2bv(101)))
    services = SimpleNamespace(db=db, client=client, settings=settings)
    assert (await run_next(db, clock, services)).target == "101"
    async with db.read() as session:
        video = await session.get(Video, 101)
    assert video is not None and video.remote_status is RemoteStatus.NORMAL
    assert await unexclude(db, queue, 101) is None


async def test_remote_deletion_never_excludes(
    db: Database,
    client: BiliClient,
    bili_mock: respx.MockRouter,
    settings: Settings,
    clock: FakeClock,
) -> None:
    """F-FAV-5: 远端已失效 only updates remote_status."""
    videos = VideoServer().install(bili_mock)
    videos.error(av2bv(500), -404, "啥都木有")
    queue = JobQueue(db, clock)
    services = SimpleNamespace(db=db, client=client, settings=settings)
    await queue.enqueue(
        JobRequest(JobType.RESCUE, "500", Priority.RESCUE, {"aid": 500, "bvid": av2bv(500)})
    )
    await run_next(db, clock, services)
    await queue.enqueue(JobRequest(JobType.META_REFRESH, "500", Priority.REFRESH, {"aid": 500}))
    await run_next(db, clock, services)
    async with db.read() as session:
        video = await session.get(Video, 500)
        exclusions = list(await session.scalars(select(SyncExclusion)))
    assert video.remote_status is RemoteStatus.DELETED and exclusions == []
