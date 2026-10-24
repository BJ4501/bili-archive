import json
from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
import respx
from fastapi.testclient import TestClient

from bili_archive.app import create_app
from bili_archive.archive.storage import Storage
from bili_archive.comments.service import CommentFlag, comment_row, upsert_users
from bili_archive.config import Settings
from bili_archive.danmaku.records import from_segment, from_xml
from bili_archive.danmaku.service import merge_danmaku
from bili_archive.db import Database
from bili_archive.db.enums import DanmakuSource
from bili_archive.db.models import Comment, Page, Video

from .bili_fixtures import RAW_DIR
from .test_danmaku import RECORDED, RECORDED_COUNT

PASSWORD = "admin-pass-123"
AID, BVID, CID = 117465275176769, "BV1ASnE65EWM", 42861201238
NOW = datetime(2026, 10, 21, tzinfo=UTC)
TEMPLATE = json.loads((RAW_DIR / "reply.json").read_text())["data"]["replies"][0]


def reply(rpid: int, like: int, ctime: int) -> dict:
    member = TEMPLATE["member"] | {"mid": "42", "uname": "someone"}
    return TEMPLATE | {"rpid": rpid, "like": like, "ctime": ctime, "mid": 42, "member": member}


@pytest.fixture
async def seeded(db: Database) -> Database:
    records = from_segment(RECORDED)
    async with db.write() as session:
        session.add(
            Video(aid=AID, bvid=BVID, duration=32, comment_total=1670, comment_partial=True)
        )
        await session.flush()
        session.add(Page(cid=CID, aid=AID, page_no=1, duration=32))
        await session.flush()
        await merge_danmaku(session, CID, records, DanmakuSource.SEG, NOW)
        session.add_all(
            Comment(**comment_row(reply(rpid, like, ctime), CommentFlag(flags), NOW))
            for rpid, like, ctime, flags in [
                (1, 5, 300, 0),
                (2, 50, 100, 0),
                (3, 1, 200, CommentFlag.TOP),
                *[(100 + n, 0, 10 + n, 0) for n in range(25)],
            ]
        )
        await upsert_users(session, [reply(1, 0, 0)["member"]])
    return db


@pytest.fixture
def api(seeded: Database, settings: Settings, bili_mock: respx.MockRouter) -> Iterator[TestClient]:
    app_settings = settings.model_copy(update={"admin_password": PASSWORD, "rate_limit_rps": 1000})
    with TestClient(create_app(app_settings)) as client:
        assert client.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200
        yield client


def test_danmaku_json_window(api: TestClient) -> None:
    full = api.get(f"/api/pages/{CID}/danmaku").json()
    assert full["count"] == RECORDED_COUNT and full["cid"] == str(CID)
    progress = [d["progress_ms"] for d in full["items"]]
    assert progress == sorted(progress)
    assert all(isinstance(d["dmid"], str) for d in full["items"])

    part = api.get(f"/api/pages/{CID}/danmaku", params={"from": 10, "to": 20.5}).json()
    assert part["count"] == sum(10_000 <= p < 20_500 for p in progress) > 0
    assert all(10_000 <= d["progress_ms"] < 20_500 for d in part["items"])
    assert api.get(f"/api/pages/{CID}/danmaku", params={"from": -1}).status_code == 422
    assert api.get("/api/pages/1/danmaku").status_code == 404


def test_danmaku_exports(api: TestClient) -> None:
    xml = api.get(f"/api/pages/{CID}/danmaku", params={"format": "xml", "to": 15})
    assert xml.status_code == 200 and xml.headers["content-type"].startswith("application/xml")
    parsed = from_xml(xml.content)
    assert parsed and all(r.progress_ms < 15_000 for r in parsed)
    ass = api.get(f"/api/pages/{CID}/danmaku", params={"format": "ass"})
    assert ass.status_code == 200 and ass.text.startswith("[Script Info]")
    assert ass.text.count("Dialogue:") > 0
    assert api.get(f"/api/pages/{CID}/danmaku", params={"format": "srt"}).status_code == 422


def test_comments_hot_and_time(api: TestClient) -> None:
    hot = api.get(f"/api/videos/{BVID}/comments").json()
    assert hot["aid"] == str(AID) and hot["partial"] is True and hot["total"] == 1670
    assert hot["stored"] == 28 and len(hot["items"]) == 20
    assert hot["full_fetched_at"] is None and hot["full_capped"] is False
    assert [i["rpid"] for i in hot["items"][:3]] == ["3", "2", "1"]
    assert hot["items"][0]["top"] is True and hot["items"][0]["uname"] == "someone"
    assert hot["items"][0]["mid"] == "42"
    rest = api.get(f"/api/videos/{BVID}/comments", params={"cursor": hot["next_cursor"]}).json()
    assert len(rest["items"]) == 8 and rest["next_cursor"] is None
    seen = {i["rpid"] for i in hot["items"]} | {i["rpid"] for i in rest["items"]}
    assert len(seen) == 28

    by_time = api.get(f"/api/videos/{BVID}/comments", params={"sort": "time"}).json()
    assert [i["rpid"] for i in by_time["items"][:3]] == ["1", "3", "2"]
    assert api.get(f"/api/videos/{BVID}/comments", params={"cursor": "x"}).status_code == 422
    assert api.get("/api/videos/BV1GJ411x7h7/comments").status_code == 404


def test_subtitles_list_and_file(api: TestClient, settings: Settings) -> None:
    assert api.get(f"/api/pages/{CID}/subtitles").json() == []
    storage = Storage(settings.data_dir)
    for lang, ext in (("zh-CN", "vtt"), ("en", "vtt"), ("zh-CN", "bcc.json")):
        path = storage.subtitle_path(BVID, CID, lang, ext)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\n<b>hi</b>\n")
    storage.subtitle_path(BVID, CID + 1, "ja", "vtt").write_text("WEBVTT\n")
    (storage.subtitle_dir(BVID) / f"{CID}.a.b.vtt").write_text("WEBVTT\n")

    listed = api.get(f"/api/pages/{CID}/subtitles").json()
    assert listed == [
        {"lang": "en", "url": f"/api/pages/{CID}/subtitles/en.vtt"},
        {"lang": "zh-CN", "url": f"/api/pages/{CID}/subtitles/zh-CN.vtt"},
    ]
    vtt = api.get(listed[1]["url"])
    assert vtt.status_code == 200 and vtt.headers["content-type"].startswith("text/vtt")
    assert vtt.text.startswith("WEBVTT")
    assert api.get(f"/api/pages/{CID}/subtitles/ja.vtt").status_code == 404
    assert api.get(f"/api/pages/{CID}/subtitles/a.b.vtt").status_code == 422
    assert api.get(f"/api/pages/{CID}/subtitles/..%2F..%2Fx.vtt").status_code in (404, 422)
    assert api.get("/api/pages/1/subtitles").status_code == 404
    assert api.get("/api/pages/1/subtitles/en.vtt").status_code == 404


def test_subtitles_require_session(seeded: Database, settings: Settings) -> None:
    with TestClient(create_app(settings.model_copy(update={"admin_password": PASSWORD}))) as client:
        assert client.get(f"/api/pages/{CID}/subtitles").status_code == 401
        assert client.get(f"/api/pages/{CID}/subtitles/en.vtt").status_code == 401
