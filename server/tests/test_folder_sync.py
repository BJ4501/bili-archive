from datetime import UTC, datetime, timedelta

import pytest
import respx
from sqlalchemy import select

from bili_archive.archive.folders import FolderNotFoundError, FolderSync
from bili_archive.bili import BiliClient
from bili_archive.bili.bvid import av2bv
from bili_archive.db import Database
from bili_archive.db.enums import ArchiveStatus, JobStatus, Priority
from bili_archive.db.models import FavoriteFolder, FavoriteItem, Video
from bili_archive.jobs.ordering import NORMAL, SUSPECT
from bili_archive.jobs.queue import JobQueue
from bili_archive.jobs.types import JobType

from .fav_fixtures import BASE_FAV, FolderServer, media
from .job_fakes import FakeClock

FOLDER = 1001
OTHER = 2002


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def server(bili_mock: respx.MockRouter) -> FolderServer:
    return FolderServer().install(bili_mock)


@pytest.fixture
def sync(db: Database, client: BiliClient, clock: FakeClock) -> FolderSync:
    return FolderSync(db, client, JobQueue(db, clock), clock)


async def add_folder(db: Database, media_id: int = FOLDER) -> None:
    async with db.write() as session:
        session.add(FavoriteFolder(media_id=media_id, monitored=True))


def items(start: int, count: int, newest: int = BASE_FAV) -> list[dict]:
    return [media(start + i, newest - i * 60) for i in range(count)]


async def active(db: Database, media_id: int = FOLDER) -> dict[int, FavoriteItem]:
    async with db.read() as session:
        rows = await session.scalars(select(FavoriteItem).where(FavoriteItem.media_id == media_id))
        return {r.resource_id: r for r in rows}


async def rescue_jobs(db: Database, clock: FakeClock) -> list:
    jobs = await JobQueue(db, clock).list(statuses=[JobStatus.QUEUED], limit=1000)
    return [j for j in jobs if j.type == JobType.RESCUE]


async def test_first_import_scans_all_pages_and_queues_rescues(
    db: Database, server: FolderServer, sync: FolderSync, clock: FakeClock
) -> None:
    listing = items(100, 45)
    listing.append(media(500, BASE_FAV - 10_000, attr=9))
    listing.append(media(600, BASE_FAV + 5, rtype=12))
    server.set(FOLDER, listing)
    await add_folder(db)

    report = await sync.run(FOLDER)

    assert server.page_calls == [(FOLDER, 1), (FOLDER, 2), (FOLDER, 3)]
    assert server.ids_calls == 0
    assert len(report.added) == 46 and report.other_types == 1
    rows = await active(db)
    assert len(rows) == 47 and rows[600].resource_type == 12
    async with db.read() as session:
        videos = {v.aid: v for v in await session.scalars(select(Video))}
        folder = await session.get(FavoriteFolder, FOLDER)
    assert 600 not in videos  # F-FAV-3: other resource types are only registered
    assert videos[100].bvid == av2bv(100) and videos[100].archive_status is ArchiveStatus.PENDING
    assert folder.media_count == 47 and folder.last_synced_at == clock.now()

    jobs = await rescue_jobs(db, clock)
    assert len(jobs) == 46 and all(j.priority == Priority.RESCUE for j in jobs)
    order = [int(j.target) for j in jobs]
    assert order[0] == 500  # F-JOB-2: invalid entries first
    assert order[1:] == list(range(100, 145))  # then newest favourite first
    assert jobs[0].sort_key < SUSPECT and NORMAL - BASE_FAV - 1 < jobs[1].sort_key < 0
    assert jobs[0].payload["media"]["title"] == "已失效视频"
    assert jobs[1].payload["fav_time"] == BASE_FAV


async def test_unchanged_count_and_mtime_skips_listing(
    db: Database, server: FolderServer, sync: FolderSync, clock: FakeClock
) -> None:
    server.set(FOLDER, items(100, 5))
    await add_folder(db)
    await sync.run(FOLDER)
    server.page_calls.clear()
    clock.advance(timedelta(minutes=30))

    report = await sync.run(FOLDER)

    assert report.skipped and server.page_calls == []
    async with db.read() as session:
        assert (await session.get(FavoriteFolder, FOLDER)).last_synced_at == clock.now()


@pytest.mark.parametrize(("new", "pages"), [(3, 2), (25, 2), (45, 3)])
async def test_incremental_scans_two_pages_then_until_known(
    db: Database, server: FolderServer, sync: FolderSync, clock: FakeClock, new: int, pages: int
) -> None:
    old = items(1000, 100)
    server.set(FOLDER, old)
    await add_folder(db)
    await sync.run(FOLDER)
    server.page_calls.clear()

    server.set(FOLDER, old + items(5000, new, newest=BASE_FAV + 100_000))
    report = await sync.run(FOLDER)

    assert [pn for _, pn in server.page_calls] == list(range(1, pages + 1))
    assert sorted(report.added) == list(range(5000, 5000 + new))
    assert not report.reconciled and server.ids_calls == 0
    assert len(await rescue_jobs(db, clock)) == 100 + new


async def test_count_mismatch_triggers_ids_reconciliation(
    db: Database, server: FolderServer, sync: FolderSync, clock: FakeClock
) -> None:
    old = items(1000, 60)
    server.set(FOLDER, old)
    await add_folder(db)
    await sync.run(FOLDER)

    removed = {1050, 1051}
    server.set(FOLDER, [m for m in old if m["id"] not in removed])
    clock.advance(timedelta(hours=1))
    report = await sync.run(FOLDER)

    assert report.reconciled and server.ids_calls == 1
    assert sorted(report.removed) == sorted(removed)
    rows = await active(db)
    assert len(rows) == 60  # F-FAV-4: rows are kept, only flagged
    assert {aid for aid, r in rows.items() if r.unfavorited_at} == removed
    assert rows[1050].unfavorited_at == clock.now()


async def test_full_reconciliation_detects_move_and_readd(
    db: Database, server: FolderServer, sync: FolderSync, clock: FakeClock
) -> None:
    old = items(1000, 50)
    server.set(FOLDER, old)
    server.set(OTHER, [])
    await add_folder(db)
    await add_folder(db, OTHER)
    await sync.run(FOLDER)
    await sync.run(OTHER)

    moved = media(1040, BASE_FAV + 500)
    server.set(OTHER, [moved])
    await sync.run(OTHER)
    tail_new = media(7000, BASE_FAV - 999_999)
    server.set(FOLDER, [m for m in old if m["id"] != 1040] + [tail_new])
    clock.advance(timedelta(days=1))
    report = await sync.run(FOLDER, full=True)

    assert report.reconciled and server.ids_calls == 1
    assert report.removed == [1040] and report.moved == [1040]
    assert report.added == [7000]
    rows = await active(db)
    assert rows[7000].fav_time is None  # known only from the ids endpoint

    server.set(FOLDER, [media(1040, BASE_FAV + 900)] + old[1:])
    report = await sync.run(FOLDER, full=True)
    assert report.readded == [1040] and report.removed == [1000, 7000]
    assert (await active(db))[1040].unfavorited_at is None


async def test_newly_invalid_archived_video_gets_status_check(
    db: Database, server: FolderServer, sync: FolderSync, clock: FakeClock
) -> None:
    server.set(FOLDER, items(100, 3))
    await add_folder(db)
    await sync.run(FOLDER)
    async with db.write() as session:
        (await session.get(Video, 101)).archive_status = ArchiveStatus.COMPLETE
    queue = JobQueue(db, clock)
    for job in await queue.list():
        await queue.cancel(job.id)

    listing = items(100, 3)
    listing[1] = media(101, listing[1]["fav_time"], attr=1)
    server.set(FOLDER, listing, mtime=BASE_FAV + 99)
    report = await sync.run(FOLDER, full=True)

    assert report.invalid == [101]
    [job] = await queue.list(statuses=[JobStatus.QUEUED])
    assert job.type == JobType.META_REFRESH and job.priority == Priority.RESCUE
    assert job.sort_key < NORMAL - BASE_FAV


async def test_unknown_folder_raises(sync: FolderSync, server: FolderServer) -> None:
    with pytest.raises(FolderNotFoundError):
        await sync.run(424242)


async def test_scheduler_folder_sync_runs_before_rescues(db: Database, clock: FakeClock) -> None:
    from bili_archive.jobs.ordering import FOLDER_SYNC, rescue_key

    assert rescue_key(suspect=False, fav_time=None, manual=True) > FOLDER_SYNC
    assert rescue_key(suspect=False, fav_time=None, manual=True) < rescue_key(
        suspect=True, fav_time=datetime(2030, 1, 1, tzinfo=UTC)
    )
