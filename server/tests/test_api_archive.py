import os
import subprocess
from collections.abc import Awaitable, Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from bili_archive.app import create_app
from bili_archive.bili.bvid import av2bv
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.db.enums import (
    ArchiveStatus,
    DanmakuSource,
    JobStatus,
    Priority,
    RefreshTarget,
    RemoteStatus,
    TrackKind,
)
from bili_archive.db.models import (
    BiliUser,
    Comment,
    Danmaku,
    FavoriteFolder,
    FavoriteItem,
    Job,
    MediaTrack,
    Page,
    RefreshSchedule,
    StatSnapshot,
    SyncExclusion,
    Video,
    VideoRevision,
)
from bili_archive.jobs.ordering import FOLDER_SYNC, MANUAL

from .bili_fixtures import BILI_JCT, MID, SESSDATA, nav_logged_in
from .fav_fixtures import FolderServer, media
from .media_fixtures import ffmpeg

PASSWORD = "admin-pass-123"
T0 = datetime(2026, 10, 1, tzinfo=UTC)


def video_row(aid: int, **kw: object) -> Video:
    return Video(aid=aid, bvid=av2bv(aid), **kw)


@pytest.fixture
async def seeded(db: Database) -> Database:
    async with db.write() as session:
        session.add_all(
            [
                FavoriteFolder(media_id=1, title="默认收藏夹", monitored=True),
                FavoriteFolder(media_id=2, title="学习"),
                BiliUser(mid=10, uname="徐工集团"),
                BiliUser(mid=20, uname="other"),
            ]
        )
        session.add_all(
            [
                video_row(101, owner_mid=10, duration=30, pubdate=T0),
                video_row(
                    102,
                    owner_mid=20,
                    duration=600,
                    pubdate=T0 + timedelta(days=1),
                    remote_status=RemoteStatus.DELETED,
                    archive_status=ArchiveStatus.UNSALVAGEABLE,
                ),
                video_row(
                    103,
                    owner_mid=10,
                    duration=1200,
                    pubdate=T0 - timedelta(days=9),
                    archive_status=ArchiveStatus.COMPLETE,
                ),
            ]
        )
        await session.flush()
        session.add_all(
            [
                FavoriteItem(media_id=1, resource_type=2, resource_id=101, fav_time=T0),
                FavoriteItem(
                    media_id=1, resource_type=2, resource_id=102, fav_time=T0 + timedelta(hours=1)
                ),
                FavoriteItem(
                    media_id=2, resource_type=2, resource_id=103, fav_time=T0 - timedelta(days=1)
                ),
                FavoriteItem(
                    media_id=1,
                    resource_type=2,
                    resource_id=103,
                    fav_time=T0 + timedelta(days=5),
                    unfavorited_at=T0 + timedelta(days=6),
                ),
                VideoRevision(aid=101, title="推土机 old", captured_at=T0),
                VideoRevision(
                    aid=101,
                    title="推土机最给力",
                    tags_json=[{"tag_name": "工程机械"}],
                    cover_path="videos/x/cover.jpg",
                    captured_at=T0 + timedelta(days=1),
                ),
                VideoRevision(aid=102, title="已失效视频 bulldozer", captured_at=T0),
                VideoRevision(aid=103, title="教程", desc="详细讲解", captured_at=T0),
                StatSnapshot(aid=101, view=5, captured_at=T0),
                StatSnapshot(aid=101, view=500, like=3, captured_at=T0 + timedelta(days=1)),
                StatSnapshot(aid=103, view=50, captured_at=T0),
                Page(cid=1031, aid=103, page_no=1, part_title="p1", duration=1200),
                Page(cid=1011, aid=101, page_no=1, duration=30),
            ]
        )
        await session.flush()
        session.add(
            MediaTrack(
                cid=1031,
                kind=TrackKind.VIDEO,
                bili_id=80,
                codecid=7,
                codecs="avc1.640032",
                path="videos/a.m4s",
            )
        )
    return db


@pytest.fixture
def admin(
    seeded: Database, settings: Settings, bili_mock: respx.MockRouter
) -> Iterator[TestClient]:
    app_settings = settings.model_copy(update={"admin_password": PASSWORD, "rate_limit_rps": 1000})
    with TestClient(create_app(app_settings)) as client:
        assert client.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200
        yield client


@pytest.fixture
def folders(bili_mock: respx.MockRouter) -> FolderServer:
    server = FolderServer(owner=MID).install(bili_mock)
    server.set(5001, [media(1, 1)])
    server.set(5002, [])
    server.attr[5002] = 1  # private
    return server


def login(admin: TestClient, bili_mock: respx.MockRouter) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    cookie = f"SESSDATA={SESSDATA}; bili_jct={BILI_JCT}; DedeUserID={MID}"
    assert admin.post("/api/bili/cookie", json={"cookie": cookie}).status_code == 200


def aids(body: dict) -> list[int]:
    return [int(item["aid"]) for item in body["items"]]


def jobs_in(admin: TestClient) -> list[Job]:
    async def fetch() -> list[Job]:
        async with admin.app.state.db.read() as session:
            return list(await session.scalars(select(Job).order_by(Job.id)))

    return admin.portal.call(fetch)


def test_requires_admin(seeded: Database, settings: Settings, bili_mock: respx.MockRouter) -> None:
    with TestClient(create_app(settings.model_copy(update={"admin_password": PASSWORD}))) as api:
        assert api.get("/api/folders").status_code == 401
        assert api.get("/api/videos").status_code == 401


def test_main_mode_lists_own_folders(
    admin: TestClient, bili_mock: respx.MockRouter, folders: FolderServer
) -> None:
    login(admin, bili_mock)
    body = admin.get("/api/folders").json()
    by_id = {f["media_id"]: f for f in body["folders"]}
    assert body["mode"] == "main" and body["mid"] == MID
    assert by_id[5001]["listed"] and by_id[5002]["listed"]  # private folders included
    assert not by_id[5001]["monitored"] and by_id[1]["listed"] is False
    assert by_id[1]["items"] == 2


def test_alt_mode_lists_public_folders_of_target(
    admin: TestClient, bili_mock: respx.MockRouter, folders: FolderServer
) -> None:
    admin.put("/api/bili/mode", json={"mode": "alt", "target_mid": MID})
    body = admin.get("/api/folders").json()
    listed = {f["media_id"] for f in body["folders"] if f["listed"]}
    assert listed == {5001}
    assert body["notices"]

    assert admin.post("/api/folders", json={"media_id": 5002}).status_code == 403
    created = admin.post("/api/folders", json={"media_id": 5001})
    assert created.status_code == 201 and created.json()["monitored"]
    assert admin.post("/api/folders", json={"media_id": 777}).status_code == 404
    [job] = jobs_in(admin)
    assert job.type == "folder_sync" and job.payload_json == {"media_id": 5001, "full": True}
    assert job.priority == Priority.RESCUE and job.sort_key == FOLDER_SYNC


def test_patch_and_sync_folder(admin: TestClient) -> None:
    patched = admin.patch("/api/folders/2", json={"monitored": True, "quality_policy": "max:4k"})
    assert patched.status_code == 200
    assert patched.json()["monitored"] and patched.json()["quality_policy"] == "max:4k"
    assert admin.patch("/api/folders/2", json={"quality_policy": "1080"}).status_code == 422
    assert admin.patch("/api/folders/99", json={"monitored": True}).status_code == 404
    synced = admin.post("/api/folders/1/sync")
    assert synced.status_code == 202
    assert admin.post("/api/folders/99/sync").status_code == 404
    assert [j.target for j in jobs_in(admin)] == ["2", "1"]


def add_exclusions(admin: TestClient, *aids: int) -> None:
    async def add(session: AsyncSession) -> None:
        session.add_all(SyncExclusion(aid=aid, bvid=av2bv(aid)) for aid in aids)

    run_db(admin, add)


def test_patch_full_comment_mode_skips_excluded(admin: TestClient) -> None:
    add_exclusions(admin, 101)
    turned_on = admin.patch("/api/folders/1", json={"full_comment_mode": True}).json()
    assert turned_on["full_comment_jobs"] == 0 and jobs_in(admin) == []


@pytest.mark.parametrize("action", ["rescue", "download", "danmaku/history", "comments/full"])
@pytest.mark.parametrize("aid", [103, 117465275176769])
def test_manual_enqueue_of_excluded_conflicts(admin: TestClient, action: str, aid: int) -> None:
    add_exclusions(admin, aid)
    response = admin.post(f"/api/videos/{av2bv(aid)}/{action}")
    assert response.status_code == 409 and "不再同步" in response.json()["detail"]
    assert jobs_in(admin) == []


def test_patch_full_comment_mode_queues_full_walks(admin: TestClient) -> None:
    def full_jobs() -> list[Job]:
        return [j for j in jobs_in(admin) if j.type == "comment_full"]

    turned_on = admin.patch("/api/folders/1", json={"full_comment_mode": True}).json()
    assert turned_on["full_comment_mode"] and turned_on["full_comment_jobs"] == 1
    (job,) = full_jobs()
    assert (job.dedup_key, job.priority) == ("comment_full:101", Priority.BACKFILL)
    assert job.sort_key == -int(T0.timestamp())

    assert (
        admin.patch("/api/folders/1", json={"full_comment_mode": True}).json()["full_comment_jobs"]
        == 0
    )
    turned_off = admin.patch("/api/folders/1", json={"full_comment_mode": False}).json()
    assert "full_comment_jobs" not in turned_off
    assert [j.status for j in full_jobs()] == [JobStatus.QUEUED]

    unmonitored = admin.patch("/api/folders/2", json={"full_comment_mode": True}).json()
    assert unmonitored["full_comment_jobs"] == 0
    monitored = admin.patch("/api/folders/2", json={"monitored": True}).json()
    assert monitored["full_comment_jobs"] == 1
    assert [j.target for j in full_jobs()] == ["101", "103"]


def test_video_list_default_sort_and_fields(admin: TestClient) -> None:
    body = admin.get("/api/videos").json()
    assert body["total"] == 3
    assert aids(body) == [102, 101, 103]  # latest active fav_time desc
    first = body["items"][1]
    assert first["title"] == "推土机最给力" and first["owner"] == {"mid": 10, "name": "徐工集团"}
    assert first["cover"] == f"/media/covers/{av2bv(101)}" and first["view"] == 500
    assert first["pages"] == 1 and isinstance(first["aid"], str)


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("folder=1", [102, 101]),
        ("folder=2", [103]),
        ("up=10", [101, 103]),
        ("remote_status=deleted", [102]),
        ("archive_status=complete,unsalvageable", [102, 103]),
        ("qn=80", [103]),
        ("codec=avc", [103]),
        ("codec=hevc", []),
        ("dur_min=100&dur_max=900", [102]),
        ("q=推土机", [101]),
        ("q=工程", [101]),
        ("q=讲解", [103]),
        ("q=徐工", [101, 103]),
        ("q=old", []),
        ("q=最给力", [101]),
        ("q=工程机械", [101]),
        ("q=详细讲解", [103]),
        ("q=徐工集团", [101, 103]),
        ("q=tag_name", []),
        ("q=BULL", [102]),
        ('q=a"b', []),
        ("fav_from=2026-10-01T00:30:00", [102]),
        (f"fav_to={int(T0.timestamp())}", [101, 103]),
        ("sort=pubdate&order=asc", [103, 101, 102]),
        ("sort=view", [101, 103, 102]),
        ("sort=duration&order=desc", [103, 102, 101]),
        ("page=2&page_size=2", [103]),
    ],
)
def test_video_list_filters(admin: TestClient, query: str, expected: list[int]) -> None:
    response = admin.get(f"/api/videos?{query}")
    assert response.status_code == 200, response.text
    assert aids(response.json()) == expected


def test_video_list_rejects_bad_params(admin: TestClient) -> None:
    assert admin.get("/api/videos?remote_status=gone").status_code == 422
    assert admin.get("/api/videos?sort=title").status_code == 422
    assert admin.get("/api/videos?fav_from=yesterday").status_code == 422


def test_video_detail(admin: TestClient) -> None:
    body = admin.get(f"/api/videos/{av2bv(103)}").json()
    assert body["aid"] == "103" and body["title"] == "教程"
    assert body["stat"]["view"] == 50
    assert {f["media_id"] for f in body["folders"]} == {1, 2}
    [page] = body["pages"]
    assert page["cid"] == "1031" and page["media_tracks"][0]["codecid"] == 7
    assert len(admin.get(f"/api/videos/{av2bv(101)}").json()["revisions"]) == 2
    assert admin.get(f"/api/videos/{av2bv(999)}").status_code == 404
    assert admin.get("/api/videos/BVnope").status_code == 422


def test_video_stats_series(admin: TestClient) -> None:
    url = f"/api/videos/{av2bv(101)}/stats/series"
    body = admin.get(url).json()
    assert body["aid"] == "101" and body["bvid"] == av2bv(101)
    assert [(i["view"], i["like"]) for i in body["items"]] == [(5, None), (500, 3)]
    assert body["items"][0]["captured_at"] == "2026-10-01T00:00:00Z"
    later = admin.get(url, params={"from": "2026-10-01T12:00:00"}).json()["items"]
    assert [i["view"] for i in later] == [500]
    unix = str(int(T0.timestamp()))
    assert [i["view"] for i in admin.get(url, params={"to": unix}).json()["items"]] == [5]
    assert admin.get(url, params={"from": "yesterday"}).status_code == 422
    assert admin.get(f"/api/videos/{av2bv(999)}/stats/series").status_code == 404
    assert admin.get(f"/api/videos/{av2bv(102)}/stats/series").json()["items"] == []


def test_manual_rescue(admin: TestClient) -> None:
    known = admin.post(f"/api/videos/{av2bv(101)}/rescue")
    assert known.status_code == 202 and known.json()["created"]
    again = admin.post(f"/api/videos/{av2bv(101)}/rescue").json()
    assert not again["created"] and again["id"] == known.json()["id"]
    unknown = admin.post("/api/videos/BV1ASnE65EWM/rescue").json()
    assert unknown["aid"] == "117465275176769"
    jobs = jobs_in(admin)
    assert [j.target for j in jobs] == ["101", "117465275176769"]
    assert all(j.priority == Priority.RESCUE and j.sort_key == MANUAL for j in jobs)
    assert admin.post("/api/videos/av170001/rescue").status_code == 422


def test_manual_history_danmaku(admin: TestClient) -> None:
    url = f"/api/videos/{av2bv(101)}/danmaku/history"
    first = admin.post(url)
    assert first.status_code == 202 and first.json()["created"]
    again = admin.post(url).json()
    assert not again["created"] and again["id"] == first.json()["id"]
    (job,) = jobs_in(admin)
    assert (job.type, job.dedup_key) == ("danmaku_history", "danmaku_history:101")
    assert job.priority == Priority.BACKFILL and job.sort_key == MANUAL
    assert "until" not in job.payload_json

    assert admin.post(f"/api/videos/{av2bv(102)}/danmaku/history").status_code == 409
    assert admin.post(f"/api/videos/{av2bv(999)}/danmaku/history").status_code == 404
    assert admin.put("/api/settings", json={"history_danmaku_enabled": False}).status_code == 200
    assert admin.post(f"/api/videos/{av2bv(103)}/danmaku/history").status_code == 409


def test_manual_full_comments(admin: TestClient) -> None:
    url = f"/api/videos/{av2bv(103)}/comments/full"
    first = admin.post(url)
    assert first.status_code == 202 and first.json()["created"] and first.json()["aid"] == "103"
    again = admin.post(url).json()
    assert not again["created"] and again["id"] == first.json()["id"]
    (job,) = jobs_in(admin)
    assert (job.type, job.dedup_key) == ("comment_full", "comment_full:103")
    assert job.priority == Priority.BACKFILL and job.sort_key == MANUAL
    assert job.payload_json == {"aid": 103, "bvid": av2bv(103)}

    assert admin.post(f"/api/videos/{av2bv(102)}/comments/full").status_code == 409
    assert admin.post(f"/api/videos/{av2bv(999)}/comments/full").status_code == 404


def run_db(admin: TestClient, action: Callable[[AsyncSession], Awaitable[object]]) -> None:
    async def go() -> None:
        async with admin.app.state.db.write() as session:
            await action(session)

    admin.portal.call(go)


def search(admin: TestClient, q: str) -> list[int]:
    return aids(admin.get("/api/videos", params={"q": q}).json())


def test_search_index_follows_writes(admin: TestClient) -> None:
    async def revise(session: AsyncSession) -> None:
        session.add(
            VideoRevision(aid=103, title="Excavator 手册", captured_at=T0 + timedelta(days=2))
        )
        (await session.get(BiliUser, 20)).uname = "新的UP主"
        session.add(BiliUser(mid=30, uname="第三位作者"))
        (await session.get(Video, 101)).owner_mid = 30

    run_db(admin, revise)
    assert search(admin, "excavator") == [103]
    assert search(admin, "教程") == []
    assert search(admin, "新的UP") == [102]
    assert search(admin, "other") == []
    assert search(admin, "第三位") == [101]
    assert search(admin, "徐工集团") == [103]

    async def drop(session: AsyncSession) -> None:
        await session.execute(delete(VideoRevision).where(VideoRevision.title.like("Excavator%")))
        await session.delete(await session.get(BiliUser, 30))

    run_db(admin, drop)
    assert search(admin, "excavator") == []
    assert search(admin, "详细讲解") == [103]
    assert search(admin, "第三位") == []
    assert search(admin, "推土机") == [101]


def jpeg(path: Path, size: str = "320x200") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    ffmpeg("-f", "lavfi", "-i", f"testsrc2=s={size}:d=1", "-frames:v", "1", str(path))


def width_of(content: bytes, tmp_path: Path) -> int:
    probe = tmp_path / "probe.jpg"
    probe.write_bytes(content)
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "stream=width", "-of", "csv=p=0", str(probe)],
        check=True,
        capture_output=True,
        text=True,
    )
    return int(out.stdout.strip())


def test_cover(admin: TestClient, settings: Settings, tmp_path: Path) -> None:
    bvid = av2bv(101)
    assert admin.get("/media/covers/BV1xx411c7mD").status_code == 404
    assert admin.get(f"/media/covers/{av2bv(102)}").status_code == 404
    assert admin.get(f"/media/covers/{bvid}").status_code == 404  # file missing
    src = settings.data_dir / "videos/x/cover.jpg"
    jpeg(src)
    original = admin.get(f"/media/covers/{bvid}")
    assert original.status_code == 200 and original.content == src.read_bytes()
    assert original.headers["content-type"] == "image/jpeg"
    assert "max-age" in original.headers["cache-control"]
    assert admin.get(f"/media/covers/{bvid}?w=100").status_code == 422

    thumb = admin.get(f"/media/covers/{bvid}?w=160")
    assert thumb.status_code == 200 and "max-age" in thumb.headers["cache-control"]
    assert width_of(thumb.content, tmp_path) == 160
    cached = settings.data_dir / f"tmp/covers/{bvid}_160.jpg"
    assert cached.read_bytes() == thumb.content
    cached.write_bytes(b"cached")
    assert admin.get(f"/media/covers/{bvid}?w=160").content == b"cached"
    os.utime(src, (cached.stat().st_mtime + 10,) * 2)
    assert width_of(admin.get(f"/media/covers/{bvid}?w=160").content, tmp_path) == 160
    assert width_of(admin.get(f"/media/covers/{bvid}?w=640").content, tmp_path) == 640

    admin.cookies.clear()
    assert admin.get(f"/media/covers/{bvid}").status_code == 401


def count_rows(admin: TestClient, model: type, *where: object) -> int:
    async def go() -> int:
        async with admin.app.state.db.read() as session:
            return await session.scalar(select(func.count()).select_from(model).where(*where))

    return admin.portal.call(go)


async def add_extras(session: AsyncSession) -> None:
    session.add_all(
        [
            Danmaku(dmid=1, cid=1031, source=DanmakuSource.SEG, content="dm"),
            Danmaku(dmid=2, cid=1011, source=DanmakuSource.SEG, content="dm"),
            Comment(rpid=1, oid=103, content="c"),
            Comment(rpid=2, oid=101, content="c"),
            Comment(rpid=3, type=12, oid=103, content="article"),
            RefreshSchedule(target_type=RefreshTarget.DANMAKU, target_id="103", next_run_at=T0),
            RefreshSchedule(target_type=RefreshTarget.META, target_id="101", next_run_at=T0),
            Job(type="folder_sync", target="103", dedup_key="folder_sync:103", priority=0),
            Job(
                type="download",
                target="103",
                dedup_key="download:103",
                priority=1,
                status=JobStatus.RUNNING,
            ),
            Job(
                type="rescue",
                target="103",
                dedup_key="rescue:103",
                priority=0,
                status=JobStatus.FAILED,
            ),
        ]
    )


def exclusions(admin: TestClient) -> list[SyncExclusion]:
    async def fetch() -> list[SyncExclusion]:
        async with admin.app.state.db.read() as session:
            return list(await session.scalars(select(SyncExclusion).order_by(SyncExclusion.aid)))

    return admin.portal.call(fetch)


def test_sync_exclusions_list_and_remove(admin: TestClient) -> None:
    assert admin.delete(f"/api/videos/{av2bv(101)}").status_code == 200
    assert admin.delete(f"/api/videos/{av2bv(103)}").status_code == 200
    body = admin.get("/api/sync-exclusions").json()
    assert body["total"] == 2 and {i["aid"] for i in body["items"]} == {"101", "103"}
    [item] = admin.get("/api/sync-exclusions", params={"q": "推土机"}).json()["items"]
    assert (item["bvid"], item["title"], item["reason"]) == (av2bv(101), "推土机最给力", "manual")
    assert admin.get("/api/sync-exclusions", params={"q": av2bv(103)}).json()["total"] == 1
    assert jobs_in(admin) == []

    removed = admin.delete("/api/sync-exclusions/101")
    assert removed.status_code == 200, removed.text
    [job] = jobs_in(admin)
    assert removed.json() == {"aid": "101", "bvid": av2bv(101), "rescue_job": job.id}
    assert (job.type, job.target, job.priority) == ("rescue", "101", Priority.RESCUE)
    assert job.payload_json == {"aid": 101, "bvid": av2bv(101), "fav_time": int(T0.timestamp())}

    unmonitored = admin.delete("/api/sync-exclusions/103").json()
    assert unmonitored["rescue_job"] is None and len(jobs_in(admin)) == 1
    assert admin.get("/api/sync-exclusions").json()["total"] == 0
    assert admin.delete("/api/sync-exclusions/103").status_code == 404
    assert admin.post(f"/api/videos/{av2bv(103)}/rescue").status_code == 202


def test_delete_video(admin: TestClient, settings: Settings) -> None:
    run_db(admin, add_extras)
    bvid = av2bv(103)
    video_dir = settings.data_dir / "videos" / bvid[-2:] / bvid
    (video_dir / "media").mkdir(parents=True)
    (video_dir / "media/a.m4s").write_bytes(b"x")
    assert admin.post(f"/api/videos/{bvid}/rescue").status_code == 202

    response = admin.delete(f"/api/videos/{bvid}")
    assert response.status_code == 200, response.text
    assert response.json() == {
        "aid": "103",
        "bvid": bvid,
        "cancelled_jobs": 2,
        "files_deleted": False,
    }
    assert admin.get(f"/api/videos/{bvid}").status_code == 404
    assert aids(admin.get("/api/videos").json()) == [102, 101]
    assert search(admin, "详细讲解") == []
    assert video_dir.is_dir()
    for model, *where in [
        (VideoRevision, VideoRevision.aid == 103),
        (Page, Page.aid == 103),
        (MediaTrack, MediaTrack.cid == 1031),
        (Danmaku, Danmaku.cid == 1031),
        (Comment, Comment.oid == 103, Comment.type == 1),
        (StatSnapshot, StatSnapshot.aid == 103),
        (RefreshSchedule, RefreshSchedule.target_id == "103"),
    ]:
        assert count_rows(admin, model, *where) == 0, model
    assert count_rows(admin, Comment) == 2
    assert count_rows(admin, Danmaku) == 1
    assert count_rows(admin, RefreshSchedule) == 1
    statuses = {(j.type, j.status) for j in jobs_in(admin) if j.target == "103"}
    assert statuses == {
        ("folder_sync", JobStatus.QUEUED),
        ("download", JobStatus.CANCELLED),
        ("rescue", JobStatus.FAILED),
        ("rescue", JobStatus.CANCELLED),
    }
    [excluded] = exclusions(admin)
    assert (excluded.aid, excluded.bvid, excluded.title, excluded.reason) == (
        103,
        bvid,
        "教程",
        "manual",
    )
    assert admin.delete(f"/api/videos/{bvid}").status_code == 404

    other = av2bv(101)
    other_dir = settings.data_dir / "videos" / other[-2:] / other
    other_dir.mkdir(parents=True)
    cached = settings.data_dir / f"tmp/covers/{other}_160.jpg"
    cached.parent.mkdir(parents=True)
    cached.write_bytes(b"x")
    response = admin.delete(f"/api/videos/{other}?files=true")
    assert response.json()["files_deleted"] is True
    assert not other_dir.exists() and not cached.exists() and video_dir.is_dir()
    assert aids(admin.get("/api/videos").json()) == [102]
    assert [e.aid for e in exclusions(admin)] == [101, 103]
    assert admin.delete("/api/videos/av1").status_code == 422
