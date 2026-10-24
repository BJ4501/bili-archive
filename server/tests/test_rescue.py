import json
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
import respx
from sqlalchemy import select

from bili_archive.archive.metadata import CONFIRM_RECHECK, MetadataService
from bili_archive.archive.status import (
    CODE_MAP_KEY,
    load_code_map,
    observe,
    status_from_view,
)
from bili_archive.archive.storage import Storage
from bili_archive.bili import BiliClient
from bili_archive.bili.bvid import av2bv
from bili_archive.bili.errors import BiliApiError
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.db.enums import (
    ArchiveStatus,
    JobStatus,
    Priority,
    RefreshTarget,
    RemoteStatus,
)
from bili_archive.db.models import (
    BiliUser,
    FavoriteFolder,
    Page,
    RefreshSchedule,
    StatSnapshot,
    Video,
    VideoRevision,
)
from bili_archive.jobs.ordering import rescue_key
from bili_archive.jobs.queue import JobQueue
from bili_archive.jobs.registry import JobContext
from bili_archive.jobs.types import JobRequest, JobType
from bili_archive.runtime.handlers import meta_refresh, rescue
from bili_archive.settings_store import put_value

from .fav_fixtures import BASE_FAV, IMAGE, FolderServer, VideoServer, media, view_data
from .job_fakes import FakeClock

BVID = "BV1ASnE65EWM"
AID = 117465275176769
CID = 42861201238
UP = 97010777


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def videos(bili_mock: respx.MockRouter) -> VideoServer:
    return VideoServer().install(bili_mock)


@pytest.fixture
def storage(settings: Settings) -> Storage:
    return Storage(settings.data_dir)


@pytest.fixture
def services(db: Database, client: BiliClient, settings: Settings) -> SimpleNamespace:
    return SimpleNamespace(db=db, client=client, settings=settings)


@pytest.fixture
def meta(db: Database, client: BiliClient, storage: Storage, clock: FakeClock) -> MetadataService:
    return MetadataService(db, client, storage, clock)


async def run_job(
    services: SimpleNamespace, clock: FakeClock, request: JobRequest
) -> tuple[list[JobRequest], JobContext]:
    queue = JobQueue(services.db, clock)
    await queue.enqueue(request)
    [job] = await queue.claim("t", timedelta(minutes=5))
    ctx = JobContext(job=job, clock=clock, services=services, heartbeat=_beat)
    handler = rescue if job.type == JobType.RESCUE else meta_refresh
    result = await handler(ctx)
    await queue.complete(job.id, "t", result.follow_ups if result else [])
    return (result.follow_ups if result else []), ctx


async def _beat() -> bool:
    return True


def rescue_request(aid: int = AID, bvid: str = BVID, **payload: object) -> JobRequest:
    return JobRequest(
        JobType.RESCUE, str(aid), Priority.RESCUE, {"aid": aid, "bvid": bvid} | payload
    )


# --- remote status (F-FAV-5) -------------------------------------------------


def test_status_mapping() -> None:
    codes = {-404: RemoteStatus.DELETED}
    assert status_from_view(-404, None, codes) is RemoteStatus.DELETED
    assert status_from_view(-400, None, codes) is None
    assert status_from_view(0, view_data(), codes) is RemoteStatus.NORMAL
    assert status_from_view(0, view_data(is_upower_exclusive=True), codes) is (
        RemoteStatus.CHARGE_ONLY
    )
    pgc = view_data(redirect_url="https://www.bilibili.com/bangumi/play/ep1")
    assert status_from_view(0, pgc, codes) is RemoteStatus.CONVERTED_PGC


async def test_code_map_is_configurable(db: Database) -> None:
    async with db.write() as session:
        assert (await load_code_map(session))[-404] is RemoteStatus.DELETED
        await put_value(session, CODE_MAP_KEY, {"-404": "invisible", "87008": "charge_only"})
        codes = await load_code_map(session)
    assert codes[-404] is RemoteStatus.INVISIBLE and codes[87008] is RemoteStatus.CHARGE_ONLY
    assert codes[62004] is RemoteStatus.REVIEWING


def test_non_normal_needs_two_consecutive_hits() -> None:
    video = Video(
        aid=1,
        bvid="BV1",
        remote_status=RemoteStatus.NORMAL,
        remote_status_candidate=None,
        remote_status_hits=0,
    )
    first = observe(video, RemoteStatus.DELETED)
    assert first.pending and video.remote_status is RemoteStatus.NORMAL
    flip = observe(video, RemoteStatus.REVIEWING)
    assert flip.pending and video.remote_status_hits == 1
    observe(video, RemoteStatus.DELETED)
    second = observe(video, RemoteStatus.DELETED)
    assert second.confirmed and second.changed and video.remote_status is RemoteStatus.DELETED
    back = observe(video, RemoteStatus.NORMAL)
    assert back.confirmed and back.changed and video.remote_status_candidate is None


# --- rescue (P0) ---------------------------------------------------------------


async def test_rescue_writes_metadata_archive_and_assets(
    services: SimpleNamespace, clock: FakeClock, videos: VideoServer, storage: Storage
) -> None:
    videos.ok(BVID, view_data())
    follow_ups, _ = await run_job(services, clock, rescue_request(fav_time=BASE_FAV))

    async with services.db.read() as session:
        video = await session.get(Video, AID)
        [revision] = await session.scalars(select(VideoRevision))
        [page] = await session.scalars(select(Page))
        [stat] = await session.scalars(select(StatSnapshot))
        user = await session.get(BiliUser, UP)
        meta_row = await session.get(RefreshSchedule, (RefreshTarget.META, str(AID)))
        dm_row = await session.get(RefreshSchedule, (RefreshTarget.DANMAKU, str(AID)))
    assert video.owner_mid == UP and video.duration == 32
    assert video.archive_status is ArchiveStatus.PARTIAL and video.last_checked_at == clock.now()
    assert revision.title.startswith("走千山") and revision.tags_json[0]["tag_name"] == "工程机械"
    assert revision.raw_json["source"] == "view" and revision.raw_json["data"]["aid"] == AID
    assert (page.cid, page.page_no, page.duration) == (CID, 1, 32)
    assert stat.view == 369666 and stat.fav == 4054
    assert user.uname == "徐工集团XCMG"
    assert meta_row.last_ok_at == clock.now() and meta_row.next_run_at > clock.now()
    assert dm_row is not None and dm_row.last_ok_at is None

    archive = storage.revision_path(BVID, revision.captured_at)
    assert json.loads(archive.read_text())["data"]["bvid"] == BVID
    assert storage.resolve(revision.cover_path).read_bytes() == IMAGE
    assert revision.cover_path.startswith(f"videos/WM/{BVID}/cover_")
    assert storage.resolve(user.face_path) == storage.avatar_path(UP)

    by_type = {(r.type, r.priority): r for r in follow_ups}
    danmaku = by_type[(JobType.DANMAKU, Priority.RESCUE)]
    assert danmaku.payload["snapshot"] and danmaku.payload["cids"] == [CID]
    assert danmaku.key == f"danmaku:{AID}:snapshot"
    assert (JobType.COMMENT, Priority.RESCUE) in by_type
    download = by_type[(JobType.DOWNLOAD, Priority.DOWNLOAD)]
    assert download.sort_key == -BASE_FAV and download.target == str(AID)


async def test_unchanged_view_adds_no_revision_and_change_does(
    meta: MetadataService, videos: VideoServer, db: Database, clock: FakeClock, storage: Storage
) -> None:
    two_pages = view_data(
        pages=[
            {"cid": CID, "page": 1, "part": "p1", "duration": 16},
            {"cid": CID + 1, "page": 2, "part": "p2", "duration": 16},
        ]
    )
    videos.ok(BVID, two_pages)
    videos.ok(BVID, two_pages)
    videos.ok(BVID, view_data(title="新标题"))
    first = await meta.refresh(AID, BVID)
    clock.advance(timedelta(days=1))
    second = await meta.refresh(AID, BVID)
    assert first.new_revision and not second.new_revision
    assert second.revision_id == first.revision_id

    clock.advance(timedelta(days=1))
    third = await meta.refresh(AID, BVID)
    assert third.new_revision
    async with db.read() as session:
        revisions = list(await session.scalars(select(VideoRevision).order_by(VideoRevision.id)))
        pages = {p.cid: p for p in await session.scalars(select(Page))}
        stats = list(await session.scalars(select(StatSnapshot)))
    assert [r.title for r in revisions][-1] == "新标题" and len(revisions) == 2
    assert revisions[1].cover_path == revisions[0].cover_path  # same pic, not re-downloaded
    assert len(list((storage.video_dir(BVID) / "revisions").iterdir())) == 2
    assert pages[CID + 1].removed_at == clock.now() and pages[CID].removed_at is None  # F-DL-12
    assert len(stats) == 3


async def test_deleted_video_confirmed_after_second_check(
    services: SimpleNamespace, clock: FakeClock, videos: VideoServer, storage: Storage
) -> None:
    bvid = av2bv(500)
    videos.error(bvid, -404, "啥都木有")
    fav_media = media(500, BASE_FAV, attr=9)
    follow_ups, _ = await run_job(
        services, clock, rescue_request(500, bvid, fav_time=BASE_FAV, media=fav_media)
    )
    assert follow_ups == []  # no snapshot / download for a gone video
    async with services.db.read() as session:
        video = await session.get(Video, 500)
        [revision] = await session.scalars(select(VideoRevision))
        meta_row = await session.get(RefreshSchedule, (RefreshTarget.META, "500"))
        dm_row = await session.get(RefreshSchedule, (RefreshTarget.DANMAKU, "500"))
    assert video.remote_status is RemoteStatus.NORMAL
    assert video.remote_status_candidate is RemoteStatus.DELETED and video.remote_status_hits == 1
    assert revision.raw_json["source"] == "fav_list" and revision.title == "已失效视频"
    assert storage.resolve(revision.cover_path).read_bytes() == IMAGE
    assert meta_row.next_run_at == clock.now() + CONFIRM_RECHECK and dm_row is None
    assert video.archive_status is ArchiveStatus.PARTIAL

    clock.advance(CONFIRM_RECHECK)
    await run_job(
        services, clock, JobRequest(JobType.META_REFRESH, "500", Priority.REFRESH, {"aid": 500})
    )
    async with services.db.read() as session:
        video = await session.get(Video, 500)
        revisions = list(await session.scalars(select(VideoRevision)))
    assert video.remote_status is RemoteStatus.DELETED
    assert video.archive_status is ArchiveStatus.UNSALVAGEABLE
    assert len(revisions) == 1


async def test_unmapped_error_is_retried(meta: MetadataService, videos: VideoServer) -> None:
    videos.error(BVID, -400, "请求错误")
    with pytest.raises(BiliApiError):
        await meta.refresh(AID, BVID)


async def test_reviewing_recovers_to_normal(
    meta: MetadataService, videos: VideoServer, db: Database, clock: FakeClock
) -> None:
    videos.error(BVID, 62004, "稿件审核中")
    videos.error(BVID, 62004, "稿件审核中")
    videos.ok(BVID, view_data())
    await meta.refresh(AID, BVID)
    second = await meta.refresh(AID, BVID)
    assert second.observation.status is RemoteStatus.REVIEWING and second.observation.confirmed
    third = await meta.refresh(AID, BVID)
    assert third.downloadable
    async with db.read() as session:
        video = await session.get(Video, AID)
    assert video.remote_status is RemoteStatus.NORMAL and video.archive_status is (
        ArchiveStatus.PARTIAL
    )


async def test_cover_failure_retries_and_resumes(
    meta: MetadataService, videos: VideoServer, bili_mock: respx.MockRouter, db: Database
) -> None:
    import httpx

    from bili_archive.bili.errors import TransportError

    videos.ok(BVID, view_data())
    bili_mock.routes["images"].mock(return_value=httpx.Response(503))
    with pytest.raises(TransportError):
        await meta.refresh(AID, BVID)
    bili_mock.routes["images"].mock(return_value=httpx.Response(200, content=IMAGE))
    result = await meta.refresh(AID, BVID)
    assert not result.new_revision
    async with db.read() as session:
        [revision] = await session.scalars(select(VideoRevision))
    assert revision.cover_path is not None


# --- priorities (F-JOB-1/2/7) ------------------------------------------------


async def test_first_import_priority_order(
    services: SimpleNamespace,
    clock: FakeClock,
    bili_mock: respx.MockRouter,
    videos: VideoServer,
) -> None:
    from bili_archive.archive.folders import FolderSync

    server = FolderServer().install(bili_mock)
    listing = [media(100 + i, BASE_FAV - i * 3600) for i in range(4)]
    listing.append(media(900, BASE_FAV - 99 * 3600, attr=1))
    server.set(7, listing)
    for item in listing:
        if item["attr"]:
            videos.error(item["bvid"], -404)
        else:
            videos.ok(item["bvid"], view_data(aid=item["id"], bvid=item["bvid"], pages=[]))
    async with services.db.write() as session:
        session.add(FavoriteFolder(media_id=7, monitored=True))
    queue = JobQueue(services.db, clock)
    await FolderSync(services.db, services.client, queue, clock).run(7)

    order = []
    while jobs := await queue.claim("t", timedelta(minutes=5), priorities=[Priority.RESCUE]):
        [job] = jobs
        ctx = JobContext(job=job, clock=clock, services=services, heartbeat=_beat)
        result = await rescue(ctx) if job.type == JobType.RESCUE else None
        await queue.complete(job.id, "t", result.follow_ups if result else [])
        order.append((job.type, int(job.target)))
    rescues = [aid for t, aid in order if t == JobType.RESCUE]
    assert rescues == [900, 100, 101, 102, 103]

    downloads = await queue.list(statuses=[JobStatus.QUEUED], priority=Priority.DOWNLOAD)
    assert [int(j.target) for j in downloads] == [100, 101, 102, 103]  # newest favourite first
    assert all(j.type == JobType.DOWNLOAD for j in downloads)


def test_manual_rescue_ahead_of_suspect() -> None:
    assert rescue_key(suspect=False, fav_time=0, manual=True) < rescue_key(
        suspect=True, fav_time=BASE_FAV
    )


def test_storage_paths(tmp_path: Path) -> None:
    storage = Storage(tmp_path)
    assert storage.avatar_path(5) == tmp_path / "avatars" / "5.jpg"
    assert storage.video_dir(BVID) == tmp_path / "videos" / "WM" / BVID


def test_bvid_conversion() -> None:
    from bili_archive.bili.bvid import bv2av, is_bvid

    assert bv2av(BVID) == AID and av2bv(AID) == BVID
    assert av2bv(170001) == "BV17x411w7KC" and bv2av("BV17x411w7KC") == 170001
    assert not is_bvid("BV1ASnE65EW0") and not is_bvid("av170001")
