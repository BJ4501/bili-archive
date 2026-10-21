from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from bili_archive.app import create_app
from bili_archive.bili.bvid import av2bv
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.db.enums import ArchiveStatus, Priority, RemoteStatus, TrackKind
from bili_archive.db.models import (
    BiliUser,
    FavoriteFolder,
    FavoriteItem,
    Job,
    MediaTrack,
    Page,
    StatSnapshot,
    Video,
    VideoRevision,
)
from bili_archive.jobs.ordering import FOLDER_SYNC, MANUAL

from .bili_fixtures import BILI_JCT, MID, SESSDATA, nav_logged_in
from .fav_fixtures import FolderServer, media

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
                VideoRevision(aid=102, title="已失效视频", captured_at=T0),
                VideoRevision(aid=103, title="教程", desc="详细讲解", captured_at=T0),
                StatSnapshot(aid=101, view=5, captured_at=T0),
                StatSnapshot(aid=101, view=500, captured_at=T0 + timedelta(days=1)),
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
        from sqlalchemy import select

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
