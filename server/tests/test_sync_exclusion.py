import pytest
import respx
from sqlalchemy import select

from bili_archive.archive.folders import FolderSync
from bili_archive.bili import BiliClient
from bili_archive.bili.bvid import av2bv
from bili_archive.db import Database
from bili_archive.db.models import FavoriteFolder, FavoriteItem, SyncExclusion, Video
from bili_archive.config import Settings
from bili_archive.jobs import JobQueue
from bili_archive.jobs.full_comments import pending_full_comments
from bili_archive.jobs.history import pending_history
from bili_archive.jobs.system import JobSystem
from bili_archive.services import AppServices

from .fav_fixtures import BASE_FAV, FolderServer, media
from .job_fakes import FakeClock
from .test_comment_full import FakeAccounts, seed_folders
from .test_danmaku_history import seed_sweep

FOLDER = 1001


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
