import pytest
import respx
from sqlalchemy import select

from bili_archive.archive.folders import FolderSync
from bili_archive.bili import BiliClient
from bili_archive.bili.bvid import av2bv
from bili_archive.db import Database
from bili_archive.db.models import FavoriteFolder, FavoriteItem, SyncExclusion, Video
from bili_archive.jobs import JobQueue

from .fav_fixtures import BASE_FAV, FolderServer, media
from .job_fakes import FakeClock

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
