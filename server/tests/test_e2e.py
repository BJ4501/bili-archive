"""End-to-end: real app + job system against a mocked bilibili (no network): favourite folder
sync -> P0 rescue -> P1 download -> danmaku/comment snapshots, then rebuild-index from /data."""

import asyncio
import time
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from bili_archive.__main__ import main
from bili_archive.app import create_app
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.db.models import (
    BiliUser,
    Comment,
    Danmaku,
    MediaTrack,
    Page,
    RefreshSchedule,
    StatSnapshot,
    Video,
    VideoRevision,
)
from bili_archive.scheduler import job_system
from bili_archive.usecases.rebuild import rebuild_index

from .bili_fixtures import BILI_JCT, MID, SESSDATA, install_refresh, nav_logged_in
from .conftest import TEST_SECRET
from .fav_fixtures import BASE_FAV, FolderServer, VideoServer, view_data
from .fav_fixtures import media as fav_media
from .media_fixtures import FakeCdn, MediaSet, PlayerServer, audio_track, dash_track, playurl_data
from .test_comments import ReplyServer
from .test_danmaku import SegServer, elem, segment

PASSWORD = "admin-pass-123"
AID, BVID, CID = 117465275176769, "BV1ASnE65EWM", 42861201238
MEDIA_ID = 3_100_000_001
TIMEOUT = 60.0
INDEXED = (Video, VideoRevision, Page, MediaTrack, Danmaku, Comment, StatSnapshot)


@pytest.fixture
def e2e_settings(settings: Settings) -> Settings:
    return Settings(
        app_secret_key=TEST_SECRET,
        admin_password=PASSWORD,
        config_dir=settings.config_dir,
        data_dir=settings.data_dir,
        download_interval="0",
        rate_limit_rps=1000,
    )


@pytest.fixture
def bilibili(bili_mock: respx.MockRouter, media: MediaSet) -> respx.MockRouter:
    bili_mock.routes["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    install_refresh(bili_mock, refresh=False)
    folders = FolderServer()
    folders.set(MEDIA_ID, [fav_media(AID, BASE_FAV + 100) | {"duration": 4}])
    folders.install(bili_mock)
    pages = [{"cid": CID, "page": 1, "part": "P1", "duration": 4}]
    VideoServer().install(bili_mock).ok(BVID, view_data(duration=4, pages=pages, cid=CID))
    deadline = int(time.time()) + 7200
    player = PlayerServer().install(bili_mock)
    video = dash_track(80, 7, "v80.m4s", deadline, segment_base=media.segment_base(media.video))
    audio = audio_track(30280, "a30280.m4s", deadline, segment_base=media.segment_base(media.audio))
    player.set(CID, playurl_data([video], [audio]))
    cdn = FakeCdn().install(bili_mock)
    cdn.put("v80.m4s", media.video.read_bytes())
    cdn.put("a30280.m4s", media.audio.read_bytes())
    seg = SegServer().install(bili_mock)
    seg.segments[1] = segment(elem(7001, 1000, "前排"), elem(7002, 2500, "awsl"))
    ReplyServer(total_pages=3).install(bili_mock)
    return bili_mock


def wait_for(check: Callable[[], Any], timeout: float = TIMEOUT) -> Any:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if result := check():
            return result
        time.sleep(0.2)
    raise AssertionError("timed out waiting for the pipeline")


async def counts(db: Database) -> dict[str, int]:
    async with db.read() as session:
        return {
            model.__tablename__: int(await session.scalar(select(func.count()).select_from(model)))
            for model in INDEXED
        }


def test_full_pipeline_then_rebuild_index(
    e2e_settings: Settings, bilibili: respx.MockRouter, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app(e2e_settings, scheduler_factory=job_system)
    with TestClient(app) as api:
        assert api.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200
        cookie = f"SESSDATA={SESSDATA}; bili_jct={BILI_JCT}; DedeUserID={MID}"
        imported = api.post("/api/bili/cookie", json={"cookie": cookie})
        assert imported.status_code == 200, imported.text
        assert api.get("/api/bili/status").json()["logged_in"]
        added = api.post("/api/folders", json={"media_id": MEDIA_ID})
        assert added.status_code == 201, added.text
        assert api.post(f"/api/folders/{MEDIA_ID}/sync").status_code == 202

        def finished() -> dict[str, Any] | None:
            detail = api.get(f"/api/videos/{BVID}")
            if detail.status_code != 200 or detail.json()["archive_status"] != "complete":
                return None
            jobs = api.get("/api/jobs", params={"status": "queued,running", "priority": 0})
            snapshots = api.get("/api/jobs", params={"type": "comment"}).json()["items"]
            done = snapshots and all(j["status"] == "succeeded" for j in snapshots)
            return detail.json() if jobs.json()["total"] == 0 and done else None

        detail = wait_for(finished)
        assert detail["aid"] == str(AID) and detail["remote_status"] == "normal"
        tracks = [t for p in detail["pages"] for t in p["media_tracks"]]
        assert {t["kind"] for t in tracks} == {"video", "audio"}

        danmaku = api.get(f"/api/pages/{CID}/danmaku").json()
        assert sorted(d["content"] for d in danmaku["items"]) == ["awsl", "前排"]
        comments = api.get(f"/api/videos/{BVID}/comments").json()
        assert len(comments["items"]) == 20

        track_id = tracks[0]["id"]
        token = api.post("/api/tokens", json={"name": "e2e", "scopes": ["us:read"]}).json()
        headers = {"Authorization": f"Bearer {token['token']}", "Range": "bytes=0-99"}
        api.cookies.clear()
        ranged = api.get(f"/media/track/{track_id}", headers=headers)
        assert ranged.status_code == 206 and len(ranged.content) == 100
        api.post("/api/auth/login", json={"password": PASSWORD})

        types = {j["type"]: j["status"] for j in api.get("/api/jobs").json()["items"]}
        for job_type in ("folder_sync", "rescue", "download", "danmaku", "comment"):
            assert types[job_type] == "succeeded", types
        stats = api.get("/api/stats").json()
        assert stats["library"]["archive_status"]["complete"] == 1
        assert stats["storage"]["media_bytes"] == sum(t["size"] for t in tracks)
        assert stats["jobs"]["failure_streak"] == 0
        assert "api.bilibili.com/x/v3/fav/resource/list" in stats["endpoints"]
        assert 'bili_archive_videos{archive_status="complete"} 1' in api.get("/metrics").text
        assert any(e["message"].startswith("downloaded") for e in _logs(api))
        original = api.portal.call(counts, app.state.db)

    assert sorted(e2e_settings.backup_dir.glob("app-daily-*.db"))
    fresh = e2e_settings.model_copy(update={"config_dir": e2e_settings.config_dir / "fresh"})
    monkeypatch.setenv("APP_SECRET_KEY", TEST_SECRET)
    monkeypatch.setenv("CONFIG_DIR", str(fresh.config_dir))
    monkeypatch.setenv("DATA_DIR", str(fresh.data_dir))
    with pytest.raises(SystemExit) as exit_info:
        main(["rebuild-index"])
    assert exit_info.value.code == 0
    rebuilt_counts, rebuilt = _inspect(fresh)
    assert rebuilt_counts == original
    assert rebuilt["video"].archive_status.value == "complete"
    assert rebuilt["video"].owner_mid is not None and rebuilt["users"]
    assert rebuilt["schedules"] and all(
        s.next_run_at > rebuilt["video"].first_seen_at + timedelta(hours=1)
        for s in rebuilt["schedules"]
    )
    again = rebuilt["again"]
    assert again.videos == 1 and again.errors == []
    assert (again.revisions, again.pages, again.tracks, again.danmaku_new, again.comments_new) == (
        0,
        0,
        0,
        0,
        0,
    )


def _logs(api: TestClient) -> list[dict[str, Any]]:
    return api.get("/api/logs", params={"level": "info", "limit": 2000}).json()["items"]


def _inspect(settings: Settings) -> tuple[dict[str, int], dict[str, Any]]:
    async def run() -> tuple[dict[str, int], dict[str, Any]]:
        db = Database(settings.db_path)
        try:
            async with db.read() as session:
                found = {
                    "video": await session.get(Video, AID),
                    "users": list(await session.scalars(select(BiliUser))),
                    "schedules": list(await session.scalars(select(RefreshSchedule))),
                }
            totals = await counts(db)
            found["again"] = await rebuild_index(db, settings.data_dir)
            assert await counts(db) == totals
            return totals, found
        finally:
            await db.dispose()

    return asyncio.run(run())
