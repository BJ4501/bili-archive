from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from bili_archive.db.enums import TrackKind
from bili_archive.db.models import ApiToken, MediaTrack
from bili_archive.settings_store import update_overrides

from .compat_fixtures import BVID, CID, CID_OLD, CID_P2, bearer, login, recorded
from .contract import assert_same_keys

PLAYURL = f"/compat/playurl?bvid={BVID}&cid={CID}"
TRACK_KEYS = ("dash.video", "dash.audio", "support_formats")


def tracks(api: TestClient) -> dict[tuple[int, int], MediaTrack]:
    async def fetch() -> dict[tuple[int, int], MediaTrack]:
        async with api.app.state.db.read() as session:
            rows = await session.scalars(select(MediaTrack).where(MediaTrack.cid == CID))
            return {(t.bili_id, t.codecid or 0): t for t in rows}

    return api.portal.call(fetch)


def test_playurl_proxy(compat_api: TestClient) -> None:
    body = compat_api.get(PLAYURL, headers=bearer()).json()
    assert body["code"] == 0
    data = body["data"]
    local = tracks(compat_api)
    assert data["quality"] == 80 and data["format"] == "flv"
    assert data["accept_quality"] == [80, 32]
    assert data["accept_description"] == ["1080P", "480P"]
    assert data["accept_format"] == "flv,flv480"
    assert data["timelength"] == 4000 and data["video_codecid"] == 7
    assert "durl" not in data
    dash = data["dash"]
    assert [(v["id"], v["codecid"]) for v in dash["video"]] == [(80, 7), (80, 12), (32, 7)]
    assert dash["dolby"] is None and dash["flac"] is None
    first = dash["video"][0]
    track = local[(80, 7)]
    url = f"https://bili-archive.invalid/track/{track.id}"
    assert first["baseUrl"] == first["base_url"] == url
    assert first["backupUrl"] == first["backup_url"] == [url]
    assert first["SegmentBase"] == {
        "Initialization": track.init_range,
        "indexRange": track.index_range,
    }
    assert first["segment_base"] == {
        "initialization": track.init_range,
        "index_range": track.index_range,
    }
    assert first["mimeType"] == first["mime_type"] == "video/mp4"
    assert first["frameRate"] == first["frame_rate"] == "25.000"
    assert (first["width"], first["height"], first["bandwidth"]) == (320, 240, 800_000)
    [audio] = dash["audio"]
    assert (audio["id"], audio["mimeType"], audio["codecid"], audio["width"]) == (
        30280,
        "audio/mp4",
        0,
        0,
    )
    assert [f["quality"] for f in data["support_formats"]] == [80, 32]
    assert data["support_formats"][0]["codecs"] == ["avc1.64000D", "hvc1.1.6.L60.90"]


def test_playurl_contract(compat_api: TestClient) -> None:
    data = compat_api.get(PLAYURL, headers=bearer()).json()["data"]
    assert_same_keys(
        data, recorded("playurl")["data"], absent_ok=frozenset({"dash.dolby"}), exact=TRACK_KEYS
    )
    assert set(data["dash"]["video"][0]) == set(recorded("playurl")["data"]["dash"]["video"][0])
    assert set(data["dash"]["audio"][0]) == set(recorded("playurl")["data"]["dash"]["audio"][0])


@pytest.mark.parametrize(("qn", "quality", "ids"), [(64, 32, [32]), (6, 32, [32]), (127, 80, None)])
def test_playurl_quality_choice(
    compat_api: TestClient, qn: int, quality: int, ids: list[int] | None
) -> None:
    data = compat_api.get(f"{PLAYURL}&qn={qn}", headers=bearer()).json()["data"]
    assert data["quality"] == quality and data["accept_quality"] == [80, 32]
    if ids is not None:
        assert [v["id"] for v in data["dash"]["video"]] == ids


def test_playurl_removed_version_still_playable(compat_api: TestClient) -> None:
    data = compat_api.get(f"/compat/playurl?bvid={BVID}&cid={CID_OLD}", headers=bearer()).json()[
        "data"
    ]
    assert data["quality"] == 16 and data["dash"]["audio"] is None


@pytest.mark.parametrize(
    "query", [f"bvid={BVID}&cid={CID_P2}", f"bvid={BVID}&cid=1", f"bvid=BV1xx411c7mQ&cid={CID}"]
)
def test_playurl_not_found(compat_api: TestClient, query: str) -> None:
    resp = compat_api.get(f"/compat/playurl?{query}", headers=bearer())
    assert resp.status_code == 404 and resp.json()["code"] == -404


def test_playurl_bad_mode(compat_api: TestClient) -> None:
    resp = compat_api.get(f"{PLAYURL}&mode=cdn", headers=bearer())
    assert resp.status_code == 422 and resp.json()["code"] == -400


def test_playurl_direct_signed_urls(compat_api: TestClient) -> None:
    data = compat_api.get(f"{PLAYURL}&mode=direct", headers=bearer()).json()["data"]
    url = data["dash"]["video"][0]["baseUrl"]
    track = tracks(compat_api)[(80, 7)]
    assert url.startswith(f"http://testserver/media/track/{track.id}?exp=")
    assert "&tid=1&" in url
    assert data["dash"]["video"][0]["base_url"] == url
    media = compat_api.get(url.removeprefix("http://testserver"), headers={"Range": "bytes=0-9"})
    assert media.status_code == 206 and len(media.content) == 10

    async def revoke() -> None:
        async with compat_api.app.state.db.write() as session:
            row = await session.get(ApiToken, 1)
            assert row is not None
            row.revoked_at = datetime.now(UTC)

    compat_api.portal.call(revoke)
    assert compat_api.get(url.removeprefix("http://testserver")).status_code == 401


def test_playurl_direct_uses_public_base_url(compat_api: TestClient) -> None:
    async def configure() -> None:
        app = compat_api.app
        await update_overrides(
            app.state.db, app.state.settings, {"public_base_url": "https://nas.example.org/"}
        )

    compat_api.portal.call(configure)
    data = compat_api.get(f"{PLAYURL}&mode=direct", headers=bearer()).json()["data"]
    audio = data["dash"]["audio"][0]
    assert audio["baseUrl"].startswith("https://nas.example.org/media/track/")


def test_playurl_direct_needs_token(compat_api: TestClient) -> None:
    login(compat_api)
    assert compat_api.get(PLAYURL).json()["data"]["quality"] == 80
    resp = compat_api.get(f"{PLAYURL}&mode=direct")
    assert resp.status_code == 400 and resp.json()["code"] == -400


def test_playurl_dolby_and_flac(compat_api: TestClient) -> None:
    async def add_extra_audio() -> None:
        async with compat_api.app.state.db.write() as session:
            base = await session.scalar(
                select(MediaTrack).where(MediaTrack.cid == CID, MediaTrack.kind == TrackKind.AUDIO)
            )
            assert base is not None
            for qn in (30250, 30251):
                session.add(
                    MediaTrack(
                        cid=CID,
                        kind=TrackKind.AUDIO,
                        bili_id=qn,
                        codecid=0,
                        codecs="ec-3" if qn == 30250 else "fLaC",
                        path=f"{base.path}.{qn}",
                        is_primary=False,
                    )
                )

    compat_api.portal.call(add_extra_audio)
    dash = compat_api.get(PLAYURL, headers=bearer()).json()["data"]["dash"]
    assert [a["id"] for a in dash["audio"]] == [30280]
    assert dash["dolby"]["type"] == 1 and dash["dolby"]["audio"][0]["id"] == 30250
    assert dash["flac"]["display"] is True and dash["flac"]["audio"]["id"] == 30251
