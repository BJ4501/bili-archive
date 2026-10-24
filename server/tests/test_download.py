import json
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
import respx
from sqlalchemy import select

from bili_archive.archive.storage import Storage
from bili_archive.bili import BiliClient
from bili_archive.bili.errors import NotLoggedInError, TransportError
from bili_archive.config import RuntimeSettings, Settings
from bili_archive.db import Database
from bili_archive.db.enums import ArchiveStatus, JobStatus, Priority, RefreshTarget, TrackKind
from bili_archive.db.models import (
    FavoriteFolder,
    FavoriteItem,
    MediaTrack,
    Page,
    RefreshSchedule,
    Video,
    VideoRevision,
)
from bili_archive.download.fetcher import RangeFetcher
from bili_archive.download.fmp4 import derive_segment_base, sidx_references_moofs
from bili_archive.download.service import INTERACTIVE, DownloadService, ValidationError
from bili_archive.download.streams import RemoteFile
from bili_archive.download.tools import MediaTools
from bili_archive.jobs.registry import JobContext
from bili_archive.jobs.types import JobType, JobView
from bili_archive.runtime.handlers import download, meta_refresh, quality_probe
from bili_archive.services import AppServices

from .fav_fixtures import VideoServer, view_data
from .job_fakes import START, FakeClock
from .media_fixtures import (
    FakeCdn,
    MediaSet,
    PlayerServer,
    audio_track,
    dash_track,
    durl_data,
    playurl_data,
    subtitle_ref,
)

AID = 117465275176769
BVID = "BV1ASnE65EWM"
CID = 42861201238
CID2 = 42861201239
CHUNK = 64 * 1024
DEADLINE = int((START + timedelta(hours=2)).timestamp())


class Accounts:
    def __init__(self, logged_in: bool = True) -> None:
        self.logged_in = logged_in
        self.checks = 0

    async def check_login(self) -> bool:
        self.checks += 1
        return self.logged_in


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def storage(settings: Settings) -> Storage:
    return Storage(settings.data_dir)


@pytest.fixture
def cdn(bili_mock: respx.MockRouter, media: MediaSet) -> FakeCdn:
    server = FakeCdn().install(bili_mock)
    server.put("v80.m4s", media.video.read_bytes())
    server.put("v80h.m4s", media.video_alt.read_bytes())
    server.put("v64.m4s", media.video.read_bytes())
    server.put("a30280.m4s", media.audio.read_bytes())
    server.put("a30216.m4s", media.audio.read_bytes())
    return server


@pytest.fixture
def player(bili_mock: respx.MockRouter) -> PlayerServer:
    return PlayerServer().install(bili_mock)


def video_entry(media: MediaSet, qn: int, codecid: int, name: str, **kw: Any) -> dict[str, Any]:
    path = media.video_alt if name.startswith("v80h") else media.video
    kw.setdefault("deadline", DEADLINE)
    return dash_track(qn, codecid, name, segment_base=media.segment_base(path), **kw)


def audio_entry(media: MediaSet, qn: int, name: str, **kw: Any) -> dict[str, Any]:
    kw.setdefault("deadline", DEADLINE)
    return audio_track(qn, name, segment_base=media.segment_base(media.audio), **kw)


def standard_playurl(media: MediaSet, **kw: Any) -> dict[str, Any]:
    video = [
        video_entry(media, 120, 7, "v120.m4s", **kw),
        video_entry(media, 80, 12, "v80h.m4s", codecs="hvc1.1.6.L120.90", **kw),
        video_entry(media, 80, 7, "v80.m4s", **kw),
        video_entry(media, 64, 7, "v64.m4s", **kw),
    ]
    audio = [
        audio_entry(media, 30216, "a30216.m4s", bandwidth=64_000, **kw),
        audio_entry(media, 30280, "a30280.m4s", bandwidth=128_000, **kw),
    ]
    return playurl_data(video, audio)


async def seed(
    db: Database,
    pages: list[int] = [CID],  # noqa: B006
    *,
    duration: int = 4,
    interactive: bool = False,
    pubdate_age: timedelta = timedelta(days=30),
    folder_policy: str | None = None,
) -> None:
    async with db.write() as session:
        session.add(Video(aid=AID, bvid=BVID, duration=duration, pubdate=START - pubdate_age))
        await session.flush()
        for n, cid in enumerate(pages, start=1):
            session.add(Page(cid=cid, aid=AID, page_no=n, part_title=f"P{n}", duration=duration))
        rights = {"is_stein_gate": int(interactive)}
        session.add(
            VideoRevision(
                aid=AID, title="t", raw_json={"source": "view", "data": {"rights": rights}}
            )
        )
        if folder_policy:
            session.add(FavoriteFolder(media_id=7, quality_policy=folder_policy))
            await session.flush()
            session.add(FavoriteItem(media_id=7, resource_type=2, resource_id=AID))


def make_service(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    accounts: Accounts | None = None,
    **runtime: Any,
) -> DownloadService:
    accounts = accounts or Accounts()
    return DownloadService(
        db,
        client,
        storage,
        clock,
        runtime=RuntimeSettings.model_validate(runtime),
        fetcher=RangeFetcher(client.cdn, chunk_size=CHUNK),
        tools=MediaTools(),
        logged_in=lambda: accounts.logged_in,
        on_logged_out=accounts.check_login,
    )


async def tracks(db: Database) -> list[MediaTrack]:
    async with db.read() as session:
        return list(await session.scalars(select(MediaTrack).order_by(MediaTrack.id)))


async def video_row(db: Database) -> Video:
    async with db.read() as session:
        video = await session.get(Video, AID)
        assert video is not None
        return video


def media_dir(storage: Storage, cid: int = CID, page_no: int = 1) -> Path:
    return storage.media_dir(BVID, page_no, cid)


# --- DASH download ---------------------------------------------------------------


async def test_full_dash_download(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    player.set(CID, standard_playurl(media))
    report = await make_service(db, client, storage, clock).download(AID)

    assert report.pages == {CID: 80} and report.new_tracks == 2
    video_file = media_dir(storage) / "video_80_7.m4s"
    audio_file = media_dir(storage) / "audio_30280_0.m4s"
    assert video_file.read_bytes() == media.video.read_bytes()
    assert audio_file.read_bytes() == media.audio.read_bytes()

    rows = await tracks(db)
    assert [(t.kind, t.bili_id, t.codecid, t.is_primary) for t in rows] == [
        (TrackKind.VIDEO, 80, 7, True),
        (TrackKind.AUDIO, 30280, 0, True),
    ]
    video = rows[0]
    base = derive_segment_base(media.video)
    assert (video.init_range, video.index_range) == (base.initialization, base.index_range)
    assert video.path == storage.relative(video_file) and video.size == video_file.stat().st_size
    assert (video.width, video.height, video.codecs) == (320, 240, "avc1.64000D")

    document = json.loads((media_dir(storage) / "tracks.json").read_text())
    assert {t["file"] for t in document["tracks"]} == {"video_80_7.m4s", "audio_30280_0.m4s"}
    described = next(t for t in document["tracks"] if t["kind"] == "video")
    assert described["description"]["segment_base"] == media.segment_base(media.video)
    assert not {"baseUrl", "base_url", "backup_url"} & described["description"].keys()
    assert described["is_primary"] and described["source"] == "dash"

    assert (await video_row(db)).archive_status is ArchiveStatus.COMPLETE
    requested = {path.rsplit("/", 1)[1] for _, path, _ in cdn.requests}
    assert requested == {"v80.m4s", "a30280.m4s"}
    assert cdn.hosts() == {"upos-sz-mirrorcos.bilivideo.com"}
    assert all(r is not None and r.startswith("bytes=") for _, _, r in cdn.requests)
    assert len(cdn.ranges("v80.m4s")) == -(-media.video.stat().st_size // CHUNK)
    assert not list(storage.download_dir(CID).glob("*.part*"))
    assert player.calls == [(CID, 80)]


async def test_already_downloaded_page_is_skipped(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    player.set(CID, standard_playurl(media))
    service = make_service(db, client, storage, clock)
    await service.download(AID)
    calls = len(player.calls)
    report = await service.download(AID)
    assert report.new_tracks == 0 and len(player.calls) == calls


async def test_codec_preference_and_folder_policy(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db, folder_policy="max:720p")
    player.set(CID, standard_playurl(media))
    service = make_service(db, client, storage, clock, codec_preference="hevc,avc")
    report = await service.download(AID)
    assert report.pages == {CID: 64}
    assert player.calls == [(CID, 64)]
    assert (media_dir(storage) / "video_64_7.m4s").exists()


async def test_hevc_preferred_at_same_quality(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    player.set(CID, standard_playurl(media))
    await make_service(db, client, storage, clock, codec_preference="hevc,avc,av1").download(AID)
    assert [(t.bili_id, t.codecid) for t in await tracks(db)][0] == (80, 12)


async def test_mcdn_hosts_are_avoided(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    data = playurl_data(
        [video_entry(media, 80, 7, "v80.m4s", mcdn_first=True)],
        [audio_entry(media, 30280, "a30280.m4s", mcdn_first=True)],
    )
    player.set(CID, data)
    await make_service(db, client, storage, clock).download(AID)
    assert cdn.hosts() == {"upos-sz-mirrorcos.bilivideo.com"}


# --- resume / revalidation (F-DL-2, F-DL-8) ------------------------------------------


async def test_resume_across_attempts(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    player.set(CID, standard_playurl(media))
    service = make_service(db, client, storage, clock)
    cdn.budget = 1
    with pytest.raises(TransportError):
        await service.download(AID)
    part = storage.download_dir(CID) / "video_80_7.m4s.part"
    assert part.stat().st_size == CHUNK
    assert await tracks(db) == []

    cdn.budget = None
    cdn.requests.clear()
    await service.download(AID)
    assert cdn.ranges("v80.m4s")[0] == f"bytes={CHUNK}-{2 * CHUNK - 1}"
    assert (media_dir(storage) / "video_80_7.m4s").read_bytes() == media.video.read_bytes()
    assert not part.exists()


async def test_interrupted_response_resumes_in_place(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    player.set(CID, standard_playurl(media))
    cdn.cut_after = 0
    await make_service(db, client, storage, clock).download(AID)
    assert cdn.ranges("v80.m4s")[:2] == [f"bytes=0-{CHUNK - 1}", f"bytes=1000-{CHUNK + 999}"]
    assert (media_dir(storage) / "video_80_7.m4s").read_bytes() == media.video.read_bytes()


async def test_changed_segment_base_restarts_from_scratch(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    player.set(CID, standard_playurl(media))
    service = make_service(db, client, storage, clock)
    cdn.budget = 1
    with pytest.raises(TransportError):
        await service.download(AID)

    replaced = playurl_data(
        [dash_track(80, 7, "v80.m4s", DEADLINE, segment_base=media.segment_base(media.video_alt))],
        [audio_entry(media, 30280, "a30280.m4s")],
    )
    player.set(CID, replaced)
    cdn.put("v80.m4s", media.video_alt.read_bytes())
    assert media.segment_base(media.video_alt) != media.segment_base(media.video)
    cdn.budget = None
    cdn.requests.clear()
    await service.download(AID)
    assert cdn.ranges("v80.m4s")[0] == f"bytes=0-{CHUNK - 1}"
    assert (media_dir(storage) / "video_80_7.m4s").read_bytes() == media.video_alt.read_bytes()


async def test_changed_total_size_restarts(
    client: BiliClient, bili_mock: respx.MockRouter, cdn: FakeCdn, tmp_path: Path
) -> None:
    first, second = bytes(range(256)) * 600, bytes(reversed(range(256))) * 700
    cdn.put("blob.bin", first)
    url = "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/00/00/blob.bin"

    async def locate(force: bool) -> RemoteFile:
        return RemoteFile([url])

    fetcher = RangeFetcher(client.cdn, chunk_size=CHUNK)
    part = tmp_path / "blob.part"
    cdn.budget = 1
    with pytest.raises(TransportError):
        await fetcher.fetch(part, locate)
    assert part.stat().st_size == CHUNK

    cdn.put("blob.bin", second)
    cdn.budget = None
    cdn.requests.clear()
    assert await fetcher.fetch(part, locate) == len(second)
    assert part.read_bytes() == second
    assert cdn.ranges("blob.bin")[:2] == [f"bytes={CHUNK}-{2 * CHUNK - 1}", f"bytes=0-{CHUNK - 1}"]


async def test_expiring_urls_are_refreshed(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    soon = int((START + timedelta(minutes=5)).timestamp())
    player.set(CID, standard_playurl(media, deadline=soon), standard_playurl(media))
    await make_service(db, client, storage, clock).download(AID)
    assert player.playurl_calls(CID) == 2
    assert (media_dir(storage) / "video_80_7.m4s").exists()


async def test_rejected_urls_force_a_new_playurl(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    stale = playurl_data(
        [video_entry(media, 80, 7, "gone.m4s")], [audio_entry(media, 30280, "a30280.m4s")]
    )
    player.set(CID, stale, standard_playurl(media))
    await make_service(db, client, storage, clock).download(AID)
    assert player.playurl_calls(CID) == 2
    assert (media_dir(storage) / "video_80_7.m4s").read_bytes() == media.video.read_bytes()


async def test_segment_base_mismatch_is_rejected(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    wrong = {"initialization": "0-99", "index_range": "100-200"}
    data = playurl_data(
        [dash_track(80, 7, "v80.m4s", DEADLINE, segment_base=wrong)],
        [audio_entry(media, 30280, "a30280.m4s")],
    )
    player.set(CID, data)
    with pytest.raises(ValidationError, match="segment_base"):
        await make_service(db, client, storage, clock).download(AID)
    assert not (media_dir(storage) / "video_80_7.m4s").exists()
    assert not list(storage.download_dir(CID).glob("video*"))
    assert await tracks(db) == []


async def test_duration_mismatch_is_rejected(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db, duration=60)
    player.set(CID, standard_playurl(media))
    with pytest.raises(ValidationError, match="duration"):
        await make_service(db, client, storage, clock).download(AID)
    assert not (media_dir(storage) / "video_80_7.m4s").exists()


# --- login (F-DL-3) -----------------------------------------------------------------


async def test_logged_out_account_does_not_download(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    player: PlayerServer,
) -> None:
    await seed(db)
    service = make_service(db, client, storage, clock, Accounts(logged_in=False))
    with pytest.raises(NotLoggedInError):
        await service.download(AID)
    assert player.calls == []


async def test_guest_only_playurl_pauses_instead_of_downgrading(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    guest = playurl_data(
        [video_entry(media, 32, 7, "v80.m4s")],
        [audio_entry(media, 30280, "a30280.m4s")],
        accept=[80, 64, 32, 16],
    )
    player.set(CID, guest)
    accounts = Accounts()
    with pytest.raises(NotLoggedInError):
        await make_service(db, client, storage, clock, accounts).download(AID)
    assert accounts.checks == 1 and cdn.requests == [] and await tracks(db) == []


async def test_download_job_defers_when_logged_out(
    db: Database,
    client: BiliClient,
    settings: Settings,
    clock: FakeClock,
    player: PlayerServer,
) -> None:
    await seed(db)
    services = AppServices(db, settings, client, Accounts(logged_in=False))  # type: ignore[arg-type]
    with pytest.raises(NotLoggedInError):
        await download(context(services, clock, JobType.DOWNLOAD))


# --- fallback, pages, interactive, subtitles ---------------------------------------


async def test_durl_fallback_is_repackaged_as_fmp4(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db)
    for n, path in enumerate(media.durl, start=1):
        cdn.put(f"durl{n}.flv", path.read_bytes())
    segments = [(f"durl{n}.flv", p.stat().st_size) for n, p in enumerate(media.durl, start=1)]
    player.set(CID, durl_data(64, segments, DEADLINE))
    report = await make_service(db, client, storage, clock).download(AID)
    assert report.pages == {CID: 64}

    video, audio = await tracks(db)
    assert (video.kind, video.bili_id, video.codecid) == (TrackKind.VIDEO, 64, 7)
    assert (audio.kind, audio.codecid) == (TrackKind.AUDIO, 0)
    assert video.codecs == "avc1.64000D" and audio.codecs == "mp4a.40.2"
    assert video.frame_rate == "25.000" and (video.width, video.height) == (320, 240)
    assert video.bandwidth and audio.bandwidth
    for row in (video, audio):
        path = storage.resolve(row.path)
        base = derive_segment_base(path)
        assert (row.init_range, row.index_range) == (base.initialization, base.index_range)
        assert sidx_references_moofs(path)
    document = json.loads((media_dir(storage) / "tracks.json").read_text())
    assert {t["source"] for t in document["tracks"]} == {"durl"}
    assert not list(storage.download_dir(CID).iterdir())


async def test_every_page_is_downloaded(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db, [CID, CID2])
    player.set(CID, standard_playurl(media))
    player.set(CID2, standard_playurl(media))
    report = await make_service(db, client, storage, clock).download(AID)
    assert report.pages == {CID: 80, CID2: 80}
    assert (media_dir(storage, CID, 1) / "video_80_7.m4s").exists()
    assert (media_dir(storage, CID2, 2) / "video_80_7.m4s").exists()
    assert len(await tracks(db)) == 4


async def test_interactive_video_downloads_first_node_only(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db, [CID, CID2], interactive=True)
    player.set(CID, standard_playurl(media))
    report = await make_service(db, client, storage, clock).download(AID)
    assert report.pages == {CID: 80} and report.incomplete_reason == INTERACTIVE
    assert player.playurl_calls(CID2) == 0
    video = await video_row(db)
    assert video.incomplete_reason == INTERACTIVE
    assert video.archive_status is ArchiveStatus.PARTIAL


async def test_cc_subtitles_saved_as_bcc_and_vtt(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
    bili_mock: respx.MockRouter,
) -> None:
    await seed(db)
    player.set(CID, standard_playurl(media))
    player.subtitles[CID] = [subtitle_ref("zh-CN", "zh.json")]
    raw = json.dumps(
        {"font_size": 0.4, "body": [{"from": 0.5, "to": 2.25, "content": "你好 <b>"}]},
        ensure_ascii=False,
    ).encode()
    bili_mock.get("https://aisubtitle.hdslb.com/bfs/subtitle/zh.json").respond(200, content=raw)
    await make_service(db, client, storage, clock).download(AID)
    assert storage.subtitle_path(BVID, CID, "zh-CN", "bcc.json").read_bytes() == raw
    vtt = storage.subtitle_path(BVID, CID, "zh-CN", "vtt").read_text()
    assert vtt == "WEBVTT\n\n1\n00:00:00.500 --> 00:00:02.250\n你好 &lt;b&gt;\n"


# --- jobs: quality upgrade (F-DL-11) and source change (F-DL-12) ----------------------


def context(services: Any, clock: FakeClock, job_type: str, **payload: Any) -> JobContext:
    job = JobView(
        id=1,
        type=job_type,
        target=str(AID),
        dedup_key=f"{job_type}:{AID}",
        priority=Priority.DOWNLOAD,
        sort_key=0,
        payload={"aid": AID, "bvid": BVID} | payload,
        status=JobStatus.RUNNING,
        attempts=1,
        next_run_at=clock.now(),
        lease_owner="t",
        lease_expires_at=None,
        error=None,
        created_at=clock.now(),
    )

    async def beat() -> bool:
        return True

    return JobContext(job=job, clock=clock, services=services, heartbeat=beat)


@pytest.fixture
def services(db: Database, client: BiliClient, settings: Settings) -> AppServices:
    return AppServices(db, settings, client, Accounts())  # type: ignore[arg-type]


async def test_quality_upgrade_keeps_old_version(
    db: Database,
    services: AppServices,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db, pubdate_age=timedelta(hours=1))
    low = playurl_data(
        [video_entry(media, 64, 7, "v64.m4s")],
        [audio_entry(media, 30280, "a30280.m4s")],
        accept=[80, 64, 32, 16],
    )
    player.set(CID, low)
    await download(context(services, clock, JobType.DOWNLOAD))
    async with db.read() as session:
        probe = await session.get(RefreshSchedule, (RefreshTarget.QUALITY, str(AID)))
    assert probe is not None and probe.next_run_at == START + timedelta(hours=5)

    clock.advance(timedelta(hours=5))
    player.set(CID, low)
    assert (await quality_probe(context(services, clock, JobType.QUALITY_PROBE))).follow_ups == []
    assert [t.bili_id for t in await tracks(db) if t.kind is TrackKind.VIDEO] == [64]

    player.set(CID, standard_playurl(media))
    result = await quality_probe(context(services, clock, JobType.QUALITY_PROBE))
    [request] = result.follow_ups
    assert request.type == JobType.DOWNLOAD and request.priority == Priority.DOWNLOAD
    assert request.payload["upgrade"] is True

    await download(context(services, clock, JobType.DOWNLOAD, **request.payload))
    rows = {(t.kind, t.bili_id): t for t in await tracks(db)}
    assert not rows[(TrackKind.VIDEO, 64)].is_primary
    assert rows[(TrackKind.VIDEO, 80)].is_primary and rows[(TrackKind.AUDIO, 30280)].is_primary
    assert len(rows) == 3
    for row in rows.values():
        assert storage.resolve(row.path).exists()
    document = json.loads((media_dir(storage) / "tracks.json").read_text())
    primary = {t["file"]: t["is_primary"] for t in document["tracks"]}
    assert primary == {
        "video_64_7.m4s": False,
        "video_80_7.m4s": True,
        "audio_30280_0.m4s": True,
    }


@pytest.mark.parametrize(
    ("policy", "accept"),
    [("max:1080p+", [80, 64, 32, 16]), ("max:1080p", [120, 112, 80, 64])],
)
async def test_no_probe_when_best_allowed_accept_quality_is_downloaded(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
    policy: str,
    accept: list[int],
) -> None:
    await seed(db, pubdate_age=timedelta(hours=1))
    data = playurl_data(
        [video_entry(media, 80, 7, "v80.m4s")], [audio_entry(media, 30280, "a30280.m4s")], accept
    )
    player.set(CID, data)
    service = make_service(db, client, storage, clock, quality_policy=policy)
    report = await service.download(AID)
    assert report.pages == {CID: 80} and report.accept_quality == {CID: accept}
    async with db.read() as session:
        assert await session.get(RefreshSchedule, (RefreshTarget.QUALITY, str(AID))) is None


async def test_probe_ignores_accept_quality_missing_from_dash(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
) -> None:
    await seed(db, pubdate_age=timedelta(hours=1))
    data = playurl_data(
        [video_entry(media, 80, 7, "v80.m4s")],
        [audio_entry(media, 30280, "a30280.m4s")],
        accept=[120, 112, 80, 64],
    )
    player.set(CID, data)
    service = make_service(db, client, storage, clock, quality_policy="best")
    await service.download(AID)
    async with db.read() as session:
        assert await session.get(RefreshSchedule, (RefreshTarget.QUALITY, str(AID))) is not None
    player.set(CID, data)
    assert await service.better_available(AID) is False


async def test_new_cid_is_downloaded_as_new_version(
    db: Database,
    services: AppServices,
    storage: Storage,
    clock: FakeClock,
    cdn: FakeCdn,
    player: PlayerServer,
    media: MediaSet,
    bili_mock: respx.MockRouter,
) -> None:
    await seed(db)
    player.set(CID, standard_playurl(media))
    player.set(CID2, standard_playurl(media))
    await download(context(services, clock, JobType.DOWNLOAD))

    videos = VideoServer().install(bili_mock)
    pages = [{"cid": CID2, "page": 1, "part": "re-upload", "duration": 4}]
    videos.ok(BVID, view_data(pages=pages, cid=CID2, duration=4))
    result = await meta_refresh(context(services, clock, JobType.META_REFRESH))
    [request] = result.follow_ups
    assert request.type == JobType.DOWNLOAD and request.target == str(AID)

    await download(context(services, clock, JobType.DOWNLOAD))
    async with db.read() as session:
        old = await session.get(Page, CID)
        new = await session.get(Page, CID2)
    assert old is not None and old.removed_at is not None
    assert new is not None and new.removed_at is None
    by_cid = {t.cid for t in await tracks(db)}
    assert by_cid == {CID, CID2}
    assert (media_dir(storage, CID, 1) / "video_80_7.m4s").exists()
    assert player.playurl_calls(CID) == 1

    assert (await meta_refresh(context(services, clock, JobType.META_REFRESH))).follow_ups == []
