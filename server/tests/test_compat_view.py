from fastapi.testclient import TestClient
from sqlalchemy import delete

from bili_archive.db.models import VideoRevision

from .compat_fixtures import AID, BVID, CID, CID_P2, UP_MID, bearer, recorded
from .contract import assert_same_keys

VIEW = f"/compat/view?bvid={BVID}"
EXACT = ("pages", "owner", "stat", "dimension", "rights")


def test_view_overrides_with_nas_data(compat_api: TestClient) -> None:
    body = compat_api.get(VIEW, headers=bearer()).json()
    assert body["code"] == 0
    data = body["data"]
    assert (data["aid"], data["bvid"], data["duration"]) == (AID, BVID, 4)
    assert (data["title"], data["desc"]) == ("NAS 最新标题", "NAS 最新简介")
    assert data["desc_v2"] == [{"raw_text": "NAS 最新简介", "type": 1, "biz_id": 0}]
    assert data["owner"] == {
        "mid": UP_MID,
        "name": "NAS 里的 UP",
        "face": "https://i0.hdslb.com/f.jpg",
    }
    assert {k: data["stat"][k] for k in ("aid", "view", "like", "coin", "favorite")} == {
        "aid": AID,
        "view": 500,
        "like": 40,
        "coin": 3,
        "favorite": 7,
    }
    assert data["stat"]["share"] == recorded("view")["data"]["stat"]["share"]
    assert [(p["cid"], p["page"], p["part"]) for p in data["pages"]] == [
        (CID, 1, "正片"),
        (CID_P2, 2, "第二P"),
    ]
    assert data["pages"][0]["dimension"] == {"width": 3840, "height": 2160, "rotate": 0}
    assert data["pages"][1]["dimension"] == {"width": 0, "height": 0, "rotate": 0}
    assert data["videos"] == 2 and data["cid"] == CID
    assert data["pic"].startswith("https://i0.hdslb.com/bfs/archive/")


def test_view_contract_with_recorded_base(compat_api: TestClient) -> None:
    data = compat_api.get(VIEW, headers=bearer()).json()["data"]
    assert_same_keys(data, recorded("view")["data"], exact=EXACT)


def test_view_skeleton_without_view_revision(compat_api: TestClient) -> None:
    async def drop_view_revisions() -> None:
        async with compat_api.app.state.db.write() as session:
            await session.execute(
                delete(VideoRevision).where(VideoRevision.title != "NAS 最新标题")
            )

    compat_api.portal.call(drop_view_revisions)
    data = compat_api.get(VIEW, headers=bearer()).json()["data"]
    assert_same_keys(
        data, recorded("view")["data"], absent_ok=frozenset({"honor_reply.honor"}), exact=EXACT
    )
    assert data["pic"] == "https://i0.hdslb.com/c.jpg"
    assert data["pages"][0]["dimension"] == {"width": 320, "height": 240, "rotate": 0}
    assert data["title"] == "NAS 最新标题"


def test_view_unknown_and_auth(compat_api: TestClient) -> None:
    assert compat_api.get("/compat/view?bvid=BV1xx411c7mQ", headers=bearer()).status_code == 404
    assert compat_api.get(VIEW).json()["code"] == -101
