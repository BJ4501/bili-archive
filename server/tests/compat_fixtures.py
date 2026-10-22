"""Archive used by the /compat tests: the recorded view video with local tracks."""

from __future__ import annotations

import json
import shutil
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
import respx
from fastapi.testclient import TestClient

from bili_archive.app import create_app
from bili_archive.archive.storage import Storage
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.db.enums import ArchiveStatus, RemoteStatus, TrackKind
from bili_archive.db.models import (
    ApiToken,
    BiliUser,
    MediaTrack,
    Page,
    StatSnapshot,
    Video,
    VideoRevision,
)
from bili_archive.download.fmp4 import derive_segment_base
from bili_archive.download.subtitles import bcc_to_vtt
from bili_archive.tokens import SCOPE_ENQUEUE, SCOPE_READ, hash_token

from .media_fixtures import MediaSet

FIXTURES = Path(__file__).parent / "fixtures" / "bili"
PASSWORD = "admin-pass-123"
AID, BVID, CID = 117465275176769, "BV1ASnE65EWM", 42861201238
CID_OLD, CID_P2 = 42861201237, 42861201239
UP_MID = 97010777
READER, ENQUEUER, BOTH, REVOKED = "tk-read", "tk-enqueue", "tk-both", "tk-revoked"
NOW = datetime(2026, 10, 1, tzinfo=UTC)
BCC = {
    "body": [{"from": 0.5, "to": 1.5, "content": "你好"}, {"from": 2, "to": 3, "content": "再见"}]
}


def recorded(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES / f"{name}.json").read_text())


def _track(
    storage: Storage, cid: int, page_no: int, kind: TrackKind, qn: int, codecid: int, src: Path
) -> MediaTrack:
    path = storage.track_path(BVID, page_no, cid, kind.value, qn, codecid)
    path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, path)
    base = derive_segment_base(path)
    video = kind is TrackKind.VIDEO
    return MediaTrack(
        cid=cid,
        kind=kind,
        bili_id=qn,
        codecid=codecid,
        codecs=("hvc1.1.6.L60.90" if codecid == 12 else "avc1.64000D") if video else "mp4a.40.2",
        bandwidth=qn * 10_000,
        width=320 if video else None,
        height=240 if video else None,
        frame_rate="25.000" if video else None,
        init_range=base.initialization,
        index_range=base.index_range,
        path=storage.relative(path),
        size=path.stat().st_size,
    )


async def seed_compat(db: Database, data_dir: Path, media: MediaSet) -> None:
    storage = Storage(data_dir)
    view = recorded("view")["data"]
    async with db.write() as session:
        session.add(
            Video(
                aid=AID,
                bvid=BVID,
                owner_mid=UP_MID,
                pubdate=NOW - timedelta(days=30),
                duration=4,
                remote_status=RemoteStatus.DELETED,
                archive_status=ArchiveStatus.COMPLETE,
            )
        )
        session.add(BiliUser(mid=UP_MID, uname="NAS 里的 UP", face_url="http://i0.hdslb.com/f.jpg"))
        await session.flush()
        session.add_all(
            [
                VideoRevision(
                    aid=AID,
                    title=view["title"],
                    desc=view["desc"],
                    raw_json={"source": "view", "data": view},
                    captured_at=NOW - timedelta(days=2),
                ),
                VideoRevision(
                    aid=AID,
                    title="NAS 最新标题",
                    desc="NAS 最新简介",
                    raw_json={"source": "fav_list", "data": {"cover": "http://i0.hdslb.com/c.jpg"}},
                    captured_at=NOW - timedelta(days=1),
                ),
                Page(
                    cid=CID_OLD, aid=AID, page_no=1, part_title="旧版", duration=4, removed_at=NOW
                ),
                Page(cid=CID, aid=AID, page_no=1, part_title="正片", duration=4),
                Page(cid=CID_P2, aid=AID, page_no=2, part_title="第二P", duration=4),
                StatSnapshot(aid=AID, captured_at=NOW - timedelta(days=3), view=1, like=1),
                StatSnapshot(
                    aid=AID, captured_at=NOW, view=500, like=40, coin=3, fav=7, danmaku=9, reply=11
                ),
            ]
        )
        await session.flush()
        session.add_all(
            [
                _track(storage, CID, 1, TrackKind.VIDEO, 80, 7, media.video),
                _track(storage, CID, 1, TrackKind.VIDEO, 80, 12, media.video_alt),
                _track(storage, CID, 1, TrackKind.VIDEO, 32, 7, media.video_alt),
                _track(storage, CID, 1, TrackKind.AUDIO, 30280, 0, media.audio),
                _track(storage, CID_OLD, 1, TrackKind.VIDEO, 16, 7, media.video_alt),
            ]
        )
        session.add_all(
            [
                ApiToken(id=1, name="r", scopes=[SCOPE_READ], hash=hash_token(READER)),
                ApiToken(id=2, name="e", scopes=[SCOPE_ENQUEUE], hash=hash_token(ENQUEUER)),
                ApiToken(id=3, name="b", scopes=[SCOPE_READ, SCOPE_ENQUEUE], hash=hash_token(BOTH)),
                ApiToken(
                    id=4, name="x", scopes=[SCOPE_READ], hash=hash_token(REVOKED), revoked_at=NOW
                ),
            ]
        )
    bcc_path = storage.subtitle_path(BVID, CID, "zh-CN", "bcc.json")
    bcc_path.parent.mkdir(parents=True, exist_ok=True)
    bcc_path.write_text(json.dumps(BCC, ensure_ascii=False))
    storage.subtitle_path(BVID, CID, "zh-CN", "vtt").write_text(bcc_to_vtt(BCC))
    storage.subtitle_path(BVID, CID, "ai-en", "vtt").write_text(bcc_to_vtt(BCC))


@pytest.fixture
async def compat_db(db: Database, settings: Settings, media: MediaSet) -> Database:
    await seed_compat(db, settings.data_dir, media)
    return db


@pytest.fixture
def compat_api(
    compat_db: Database, settings: Settings, bili_mock: respx.MockRouter
) -> Iterator[TestClient]:
    app_settings = settings.model_copy(
        update={"admin_password": PASSWORD, "cors_origins": ["https://www.bilibili.com"]}
    )
    with TestClient(create_app(app_settings)) as client:
        yield client


def bearer(token: str = READER) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def login(api: TestClient) -> None:
    assert api.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200
