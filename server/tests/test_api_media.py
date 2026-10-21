import json
import shutil
import subprocess
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import select

from bili_archive.app import create_app
from bili_archive.archive.storage import Storage
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.db.enums import Priority, TrackKind
from bili_archive.db.models import ApiToken, Job, MediaTrack, Page, Video
from bili_archive.download.mpd import MPD_NS
from bili_archive.tokens import SCOPE_READ, hash_token

from .media_fixtures import MediaSet

PASSWORD = "admin-pass-123"
AID, BVID, CID = 117465275176769, "BV1ASnE65EWM", 42861201238
TOKEN, READLESS, REVOKED = "script-token-1", "script-token-2", "script-token-3"


@pytest.fixture
async def seeded(db: Database, settings: Settings, media: MediaSet) -> Database:
    storage = Storage(settings.data_dir)
    files = {}
    for kind, source, qn, codecid in (
        (TrackKind.VIDEO, media.video, 80, 7),
        (TrackKind.AUDIO, media.audio, 30280, 0),
    ):
        path = storage.track_path(BVID, 1, CID, kind.value, qn, codecid)
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, path)
        files[kind] = (path, qn, codecid)
    async with db.write() as session:
        session.add(Video(aid=AID, bvid=BVID, duration=4))
        await session.flush()
        session.add(Page(cid=CID, aid=AID, page_no=1, duration=4))
        await session.flush()
        for kind, (path, qn, codecid) in files.items():
            session.add(
                MediaTrack(
                    cid=CID,
                    kind=kind,
                    bili_id=qn,
                    codecid=codecid,
                    codecs="avc1.64000D" if kind is TrackKind.VIDEO else "mp4a.40.2",
                    bandwidth=300_000,
                    width=320 if kind is TrackKind.VIDEO else None,
                    height=240 if kind is TrackKind.VIDEO else None,
                    init_range="0-797",
                    index_range="798-885",
                    path=storage.relative(path),
                    size=path.stat().st_size,
                )
            )
        session.add_all(
            [
                ApiToken(id=1, name="a", scopes=[SCOPE_READ], hash=hash_token(TOKEN)),
                ApiToken(id=2, name="b", scopes=["us:enqueue"], hash=hash_token(READLESS)),
                ApiToken(
                    id=3,
                    name="c",
                    scopes=[SCOPE_READ],
                    hash=hash_token(REVOKED),
                    revoked_at=datetime.now(UTC),
                ),
            ]
        )
    return db


@pytest.fixture
def api(seeded: Database, settings: Settings, bili_mock: respx.MockRouter) -> Iterator[TestClient]:
    app_settings = settings.model_copy(update={"admin_password": PASSWORD, "rate_limit_rps": 1000})
    with TestClient(create_app(app_settings)) as client:
        yield client


def login(api: TestClient) -> None:
    assert api.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200


def track_ids(api: TestClient) -> dict[TrackKind, int]:
    async def fetch() -> dict[TrackKind, int]:
        async with api.app.state.db.read() as session:
            rows = await session.scalars(select(MediaTrack))
            return {row.kind: row.id for row in rows}

    return api.portal.call(fetch)


def signed(api: TestClient, track_id: int, token_id: int, ttl: timedelta | None = None) -> str:
    path = f"/media/track/{track_id}"
    now = datetime.now(UTC)
    query = api.app.state.url_signer.signed_query(path, token_id, now, ttl or timedelta(hours=6))
    return f"{path}?{query}"


def test_track_range_with_session(api: TestClient, media: MediaSet) -> None:
    video_id = track_ids(api)[TrackKind.VIDEO]
    assert api.get(f"/media/track/{video_id}").status_code == 401
    login(api)
    body = media.video.read_bytes()

    full = api.get(f"/media/track/{video_id}")
    assert full.status_code == 200 and full.content == body
    assert full.headers["accept-ranges"] == "bytes"
    assert full.headers["content-type"] == "video/mp4"

    part = api.get(f"/media/track/{video_id}", headers={"Range": "bytes=0-797"})
    assert part.status_code == 206 and part.content == body[:798]
    assert part.headers["content-range"] == f"bytes 0-797/{len(body)}"
    tail = api.get(f"/media/track/{video_id}", headers={"Range": "bytes=798-"})
    assert tail.status_code == 206 and tail.content == body[798:]

    beyond = api.get(f"/media/track/{video_id}", headers={"Range": f"bytes={len(body)}-"})
    assert beyond.status_code == 416
    assert api.get("/media/track/999").status_code == 404
    audio = api.head(f"/media/track/{track_ids(api)[TrackKind.AUDIO]}")
    assert audio.status_code == 200 and audio.headers["content-type"] == "audio/mp4"


def test_track_bearer_token(api: TestClient, media: MediaSet) -> None:
    video_id = track_ids(api)[TrackKind.VIDEO]
    ranged = {"Range": "bytes=0-99"}

    def get(token: str) -> int:
        headers = ranged | {"Authorization": f"Bearer {token}"}
        return api.get(f"/media/track/{video_id}", headers=headers).status_code

    assert get(TOKEN) == 206
    assert get(READLESS) == 401
    assert get(REVOKED) == 401
    assert get("unknown") == 401


def test_track_signed_url(api: TestClient, media: MediaSet) -> None:
    ids = track_ids(api)
    video_id, audio_id = ids[TrackKind.VIDEO], ids[TrackKind.AUDIO]
    url = signed(api, video_id, 1)
    response = api.get(url, headers={"Range": "bytes=0-99"})
    assert response.status_code == 206 and response.content == media.video.read_bytes()[:100]

    assert api.get(signed(api, video_id, 1, timedelta(seconds=-5))).status_code == 401
    assert api.get(url.replace("sig=", "sig=x")).status_code == 401
    other = url.replace(f"/media/track/{video_id}", f"/media/track/{audio_id}")
    assert api.get(other).status_code == 401
    assert api.get(signed(api, video_id, 3)).status_code == 401
    assert api.get(signed(api, video_id, 99)).status_code == 401


def test_manifest(api: TestClient) -> None:
    assert api.get(f"/api/pages/{CID}/manifest.mpd").status_code == 401
    login(api)
    response = api.get(f"/api/pages/{CID}/manifest.mpd")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/dash+xml")
    root = ET.fromstring(response.text)
    ns = {"d": MPD_NS}
    assert root.get("mediaPresentationDuration") == "PT4.000S"
    urls = [e.text for e in root.iterfind(".//d:BaseURL", ns)]
    ids = track_ids(api)
    assert urls == [f"/media/track/{ids[TrackKind.VIDEO]}", f"/media/track/{ids[TrackKind.AUDIO]}"]
    assert api.get(f"/api/pages/{CID}/manifest.mpd?qn=80").status_code == 200
    assert api.get(f"/api/pages/{CID}/manifest.mpd?qn=120").status_code == 404
    assert api.get("/api/pages/1/manifest.mpd").status_code == 404


def test_export_merges_on_demand(api: TestClient, settings: Settings, tmp_path: Path) -> None:
    assert api.get(f"/media/export/{CID}.mp4").status_code == 401
    login(api)
    response = api.get(f"/media/export/{CID}.mp4")
    assert response.status_code == 200 and response.headers["content-type"] == "video/mp4"
    assert f"{BVID}_p1_80.mp4" in response.headers["content-disposition"]
    out = tmp_path / "export.mp4"
    out.write_bytes(response.content)
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(out)],
        capture_output=True,
        check=True,
        text=True,
    )
    kinds = sorted(s["codec_type"] for s in json.loads(probe.stdout)["streams"])
    assert kinds == ["audio", "video"]
    assert len(list(Storage(settings.data_dir).export_dir.glob("*.mp4"))) == 1
    assert api.get(f"/media/export/{CID}.mp4?qn=120").status_code == 404
    assert api.get("/media/export/1.mp4").status_code == 404


def test_download_endpoint(api: TestClient) -> None:
    login(api)
    known = api.post(f"/api/videos/{BVID}/download")
    assert known.status_code == 202 and known.json()["type"] == "download"
    unknown = api.post("/api/videos/BV1xx411c7mQ/download")
    assert unknown.status_code == 202 and unknown.json()["type"] == "rescue"
    assert api.post("/api/videos/nope/download").status_code == 422

    async def jobs() -> list[Job]:
        async with api.app.state.db.read() as session:
            return list(await session.scalars(select(Job).order_by(Job.id)))

    download, rescue = api.portal.call(jobs)
    assert (download.priority, download.payload_json) == (
        Priority.DOWNLOAD,
        {"aid": AID, "bvid": BVID},
    )
    assert rescue.priority == Priority.RESCUE
