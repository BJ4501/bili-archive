import copy
import json
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from bili_archive.archive.storage import Storage
from bili_archive.config import Settings

from .compat_fixtures import AID, CID, ENQUEUER, UP_MID, bearer
from .contract import assert_same_keys
from .reply_fixtures import (
    GENERATED,
    HOT_ROOT,
    TOP_RPID,
    generated,
    recorded_page,
    store_generated,
    store_recorded,
    write_snapshot,
)


def main(api: TestClient, **params: Any) -> Any:
    return api.get("/compat/reply/main", params={"oid": AID, **params}, headers=bearer())


def pages(api: TestClient, mode: int) -> list[dict[str, Any]]:
    result, offset = [], ""
    while True:
        params = {"mode": mode, "pagination_str": json.dumps({"offset": offset})}
        data = main(api, **params).json()["data"]
        result.append(data)
        if data["cursor"]["is_end"]:
            return result
        offset = data["cursor"]["pagination_reply"]["next_offset"]


@pytest.fixture
def storage(settings: Settings) -> Storage:
    return Storage(settings.data_dir)


def test_main_contract_with_recorded_page(compat_api: TestClient, storage: Storage) -> None:
    page = recorded_page()
    store_recorded(compat_api)
    write_snapshot(storage, page, timedelta(hours=1))
    body = main(compat_api, mode=3, pagination_str='{"offset":""}').json()
    assert body["code"] == 0
    data = body["data"]
    assert_same_keys(data, page, exact=("cursor",))
    assert [r["rpid"] for r in data["replies"]] == [317635772289, 321335992080, 321382752608]
    nested = {r["rpid"]: r["replies"] for r in data["replies"]}
    assert [s["rpid"] for s in nested[HOT_ROOT]] == [
        s["rpid"] for s in page["replies"][1]["replies"]
    ]
    assert nested[321335992080] is None
    assert data["control"] == page["control"] and data["upper"] == {"mid": UP_MID}
    assert data["cursor"]["session_id"] == page["cursor"]["session_id"]
    assert data["cursor"]["is_begin"] and data["cursor"]["is_end"]
    assert data["cursor"]["pagination_reply"] == {}


def test_main_uses_latest_snapshot(compat_api: TestClient, storage: Storage) -> None:
    old, new = copy.deepcopy(recorded_page()), copy.deepcopy(recorded_page())
    old["control"]["bg_text"], new["control"]["bg_text"] = "旧", "新"
    write_snapshot(storage, new, timedelta(hours=1))
    write_snapshot(storage, old, timedelta(days=1))
    assert main(compat_api).json()["data"]["control"]["bg_text"] == "新"


def test_main_skeleton_without_snapshot(compat_api: TestClient) -> None:
    store_recorded(compat_api)
    data = main(compat_api).json()["data"]
    assert_same_keys(data, recorded_page(), exact=("cursor", "top", "config"))
    assert data["upper"] == {"mid": UP_MID} and data["cursor"]["all_count"] == 3


def test_main_hot_pages_by_like(compat_api: TestClient) -> None:
    store_generated(compat_api)
    result = pages(compat_api, 3)
    assert len(result) == 3
    assert [len(p["replies"]) for p in result] == [20, 20, 5]
    rpids = [r["rpid"] for p in result for r in p["replies"]]
    expected = sorted(range(GENERATED), key=lambda n: -generated(n)["like"])
    assert rpids == [1_000 + n for n in expected]
    assert [r["rpid"] for r in result[0]["top_replies"]] == [TOP_RPID]
    assert all(p["top_replies"] == [] for p in result[1:])
    cursors = [p["cursor"] for p in result]
    assert [c["is_begin"] for c in cursors] == [True, False, False]
    assert [c["is_end"] for c in cursors] == [False, False, True]
    assert "prev_offset" in cursors[1]["pagination_reply"]
    assert all(c["mode"] == 3 and c["all_count"] == GENERATED + 1 for c in cursors)


def test_main_time_mode_by_ctime(compat_api: TestClient) -> None:
    store_generated(compat_api)
    result = pages(compat_api, 2)
    rpids = [r["rpid"] for p in result for r in p["replies"]]
    assert rpids == [1_000 + n for n in reversed(range(GENERATED))]
    assert result[0]["cursor"]["mode"] == 2 and result[0]["cursor"]["name"] == "最新评论"


def test_main_offset_bound_to_mode(compat_api: TestClient) -> None:
    store_generated(compat_api)
    hot = main(compat_api, mode=3).json()["data"]["cursor"]["pagination_reply"]["next_offset"]
    resp = main(compat_api, mode=2, pagination_str=json.dumps({"offset": hot}))
    assert resp.status_code == 400 and resp.json()["code"] == -400


def test_main_oid_as_cid(compat_api: TestClient) -> None:
    store_recorded(compat_api)
    assert len(main(compat_api, oid=CID).json()["data"]["replies"]) == 3


@pytest.mark.parametrize(
    ("params", "status"),
    [
        ({"oid": 1}, 404),
        ({"pagination_str": "{"}, 400),
        ({"pagination_str": '{"offset":"x"}'}, 400),
        ({"mode": 1}, 422),
    ],
)
def test_main_errors(compat_api: TestClient, params: dict[str, Any], status: int) -> None:
    resp = main(compat_api, **params)
    assert resp.status_code == status and resp.json()["code"] in (-404, -400)


def test_main_requires_read(compat_api: TestClient) -> None:
    assert compat_api.get("/compat/reply/main", params={"oid": AID}).status_code == 401
    resp = compat_api.get("/compat/reply/main", params={"oid": AID}, headers=bearer(ENQUEUER))
    assert resp.status_code == 403


def sub_replies(api: TestClient, **params: Any) -> Any:
    query = {"oid": AID, "root": HOT_ROOT, **params}
    return api.get("/compat/reply/reply", params=query, headers=bearer())


def test_reply_reply_pages_by_time(compat_api: TestClient, storage: Storage) -> None:
    page = recorded_page()
    store_recorded(compat_api)
    write_snapshot(storage, page, timedelta(hours=1))
    data = sub_replies(compat_api).json()["data"]
    subs = sorted(page["replies"][1]["replies"], key=lambda s: (s["ctime"], s["rpid"]))
    assert data["page"] == {"num": 1, "size": 10, "count": 2}
    assert [r["rpid"] for r in data["replies"]] == [s["rpid"] for s in subs]
    assert data["root"]["rpid"] == HOT_ROOT and data["root"]["replies"] is None
    assert data["config"] == page["config"] and data["upper"] == {"mid": UP_MID}
    second = sub_replies(compat_api, pn=2, ps=1).json()["data"]
    assert second["page"] == {"num": 2, "size": 1, "count": 2}
    assert [r["rpid"] for r in second["replies"]] == [subs[1]["rpid"]]
    assert sub_replies(compat_api, pn=3, ps=1).json()["data"]["replies"] == []


def test_reply_reply_oid_as_cid(compat_api: TestClient) -> None:
    store_recorded(compat_api)
    assert sub_replies(compat_api, oid=CID).json()["data"]["page"]["count"] == 2


@pytest.mark.parametrize(
    ("params", "status"),
    [
        ({"oid": 1}, 404),
        ({"root": 1}, 404),
        ({"root": 321310138512}, 404),
        ({"pn": 0}, 422),
        ({"ps": 50}, 422),
    ],
)
def test_reply_reply_errors(compat_api: TestClient, params: dict[str, Any], status: int) -> None:
    store_recorded(compat_api)
    resp = sub_replies(compat_api, **params)
    assert resp.status_code == status and resp.json()["code"] in (-404, -400)


def test_reply_reply_requires_read(compat_api: TestClient) -> None:
    params = {"oid": AID, "root": HOT_ROOT}
    assert compat_api.get("/compat/reply/reply", params=params).status_code == 401
    resp = compat_api.get("/compat/reply/reply", params=params, headers=bearer(ENQUEUER))
    assert resp.status_code == 403
