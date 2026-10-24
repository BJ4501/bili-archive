from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
import respx
from fastapi.testclient import TestClient
from sqlalchemy import update

from bili_archive.app import create_app
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.db.enums import DanmakuSource
from bili_archive.db.models import BiliUser, Comment, Danmaku, Page, Video, VideoRevision
from bili_archive.search import highlights

PASSWORD = "admin-pass-123"
AID, BVID, CID = 117465275176769, "BV1ASnE65EWM", 42861201238
OTHER_AID, OTHER_BVID, OTHER_CID = 170001, "BV17x411w7KC", 279786
T0 = datetime(2026, 10, 1, tzinfo=UTC)
XSS = '<img src=x onerror="alert(1)">高能'


def dm(dmid: int, cid: int, content: str, minutes: int) -> Danmaku:
    return Danmaku(
        dmid=dmid,
        cid=cid,
        progress_ms=dmid * 100,
        content=content,
        ctime=T0 + timedelta(minutes=minutes),
        source=DanmakuSource.SEG,
    )


def reply(rpid: int, content: str, minutes: int, oid: int = AID, root: int = 0) -> Comment:
    return Comment(
        rpid=rpid,
        oid=oid,
        root=root,
        mid=42,
        content=content,
        like=rpid,
        ctime=T0 + timedelta(minutes=minutes),
    )


@pytest.fixture
async def seeded(db: Database) -> Database:
    async with db.write() as session:
        session.add_all([Video(aid=AID, bvid=BVID), Video(aid=OTHER_AID, bvid=OTHER_BVID)])
        session.add(BiliUser(mid=42, uname="弹幕姬"))
        await session.flush()
        session.add_all(
            [
                VideoRevision(aid=AID, title="旧标题"),
                VideoRevision(aid=AID, title="挖掘机教学"),
                VideoRevision(aid=OTHER_AID, title="另一个视频"),
                Page(cid=CID, aid=AID, page_no=1),
                Page(cid=OTHER_CID, aid=OTHER_AID, page_no=2),
            ]
        )
        await session.flush()
        session.add_all(
            [
                dm(1, CID, "前方高能预警", 1),
                dm(2, CID, "高能高能", 3),
                dm(3, OTHER_CID, XSS, 2),
                dm(4, CID, "空降成功", 4),
                dm(9_007_199_254_740_993, CID, "ABC abc 前方高能", 5),
                *[dm(100 + n, OTHER_CID, f"刷屏前方高能{n}", 10 + n) for n in range(1005)],
                reply(11, "挖掘机技术哪家强", 1),
                reply(12, XSS, 2, root=11),
                reply(13, "山东蓝翔挖掘机", 3, oid=OTHER_AID),
                reply(9_007_199_254_740_995, "早", 4),
            ]
        )
    return db


@pytest.fixture
def api(seeded: Database, settings: Settings, bili_mock: respx.MockRouter) -> Iterator[TestClient]:
    app_settings = settings.model_copy(update={"admin_password": PASSWORD})
    with TestClient(create_app(app_settings)) as client:
        assert client.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200
        yield client


def find(api: TestClient, **params: object) -> dict:
    response = api.get("/api/search", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def test_requires_admin(seeded: Database, settings: Settings) -> None:
    with TestClient(create_app(settings.model_copy(update={"admin_password": PASSWORD}))) as c:
        assert c.get("/api/search", params={"q": "高能", "type": "danmaku"}).status_code == 401


@pytest.mark.parametrize(
    "params",
    [
        {"q": "", "type": "danmaku"},
        {"q": "   ", "type": "comment"},
        {"type": "danmaku"},
        {"q": "高能"},
        {"q": "高能", "type": "all"},
        {"q": "高能", "type": "danmaku", "page": 0},
        {"q": "高能", "type": "danmaku", "page_size": 101},
        {"q": "高能", "type": "danmaku", "bvid": "nope"},
    ],
)
def test_bad_requests(api: TestClient, params: dict) -> None:
    assert api.get("/api/search", params=params).status_code == 422


def test_danmaku_trigram_fields_and_order(api: TestClient) -> None:
    body = find(api, q="前方高能", type="danmaku", bvid=BVID)
    assert body["total"] == 2 and body["total_capped"] is False
    first, second = body["items"]
    assert first == {
        "dmid": "9007199254740993",
        "cid": str(CID),
        "aid": str(AID),
        "bvid": BVID,
        "page_no": 1,
        "progress_ms": 9_007_199_254_740_993 * 100,
        "content": "ABC abc 前方高能",
        "highlights": [[8, 12]],
        "ctime": int((T0 + timedelta(minutes=5)).timestamp()),
        "title": "挖掘机教学",
    }
    assert second["dmid"] == "1" and second["highlights"] == [[0, 4]]


def test_short_query_uses_like(api: TestClient) -> None:
    body = find(api, q="高能", type="danmaku", bvid=BVID)
    assert [d["dmid"] for d in body["items"]] == ["9007199254740993", "2", "1"]
    assert body["items"][1]["highlights"] == [[0, 2], [2, 4]]
    assert find(api, q="%", type="danmaku")["total"] == 0
    assert find(api, q="早", type="comment")["items"][0]["rpid"] == "9007199254740995"


def test_case_insensitive_highlights(api: TestClient) -> None:
    body = find(api, q="abc", type="danmaku")
    assert body["items"][0]["highlights"] == [[0, 3], [4, 7]]
    assert highlights("İx ab", "AB") == [[3, 5]]
    assert highlights("😀高能😀高能", "高能") == [[1, 3], [4, 6]]


def test_pagination_and_total_cap(api: TestClient) -> None:
    first = find(api, q="刷屏前方", type="danmaku", page_size=100)
    assert first["total"] == 1000 and first["total_capped"] is True
    assert len(first["items"]) == 100
    assert first["items"][0]["content"] == "刷屏前方高能1004"
    last = find(api, q="刷屏前方", type="danmaku", page=11, page_size=100)
    assert [d["content"] for d in last["items"]][-1] == "刷屏前方高能0"
    assert len(last["items"]) == 5
    exact = find(api, q="前方高能", type="danmaku", bvid=OTHER_BVID)
    assert exact["total"] == 1000 and exact["total_capped"] is True


def test_comment_fields(api: TestClient) -> None:
    body = find(api, q="挖掘机", type="comment")
    assert [c["rpid"] for c in body["items"]] == ["13", "11"]
    assert body["items"][1] == {
        "rpid": "11",
        "aid": str(AID),
        "bvid": BVID,
        "root": "0",
        "content": "挖掘机技术哪家强",
        "highlights": [[0, 3]],
        "ctime": int((T0 + timedelta(minutes=1)).timestamp()),
        "mid": "42",
        "uname": "弹幕姬",
        "like": 11,
        "title": "挖掘机教学",
    }
    assert [c["rpid"] for c in find(api, q="挖掘机", type="comment", bvid=BVID)["items"]] == ["11"]


def test_xss_content_returned_verbatim(api: TestClient) -> None:
    for type_ in ("danmaku", "comment"):
        response = api.get("/api/search", params={"q": "onerror", "type": type_})
        assert response.headers["content-type"].startswith("application/json")
        item = response.json()["items"][0]
        assert item["content"] == XSS
        assert item["highlights"] == [[XSS.index("onerror"), XSS.index("onerror") + 7]]


async def test_index_follows_content_changes(api: TestClient, seeded: Database) -> None:
    async with seeded.write() as session:
        await session.execute(update(Comment).where(Comment.rpid == 11).values(content="蓝翔技校"))
        await session.execute(update(Danmaku).where(Danmaku.dmid == 4).values(last_seen_at=T0))
    assert [c["rpid"] for c in find(api, q="挖掘机", type="comment")["items"]] == ["13"]
    assert find(api, q="蓝翔技校", type="comment")["items"][0]["rpid"] == "11"
    assert find(api, q="空降成功", type="danmaku")["items"][0]["dmid"] == "4"
