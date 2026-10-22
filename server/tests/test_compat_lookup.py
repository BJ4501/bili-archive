import pytest
from fastapi.testclient import TestClient

from .compat_fixtures import (
    AID,
    BVID,
    CID,
    CID_OLD,
    CID_P2,
    ENQUEUER,
    REVOKED,
    bearer,
    login,
)

LOOKUP = f"/compat/lookup?bvid={BVID}"


def test_lookup_fields(compat_api: TestClient) -> None:
    resp = compat_api.get(LOOKUP, headers=bearer())
    assert resp.status_code == 200
    body = resp.json()
    assert (body["code"], body["message"], body["ttl"]) == (0, "0", 1)
    data = body["data"]
    assert (data["aid"], data["bvid"], data["duration"]) == (AID, BVID, 4)
    assert (data["remote_status"], data["archive_status"]) == ("deleted", "complete")
    assert (data["title"], data["desc"]) == ("NAS 最新标题", "NAS 最新简介")
    pages = {p["cid"]: p for p in data["pages"]}
    assert [p["cid"] for p in data["pages"]] == [CID_OLD, CID, CID_P2]
    assert pages[CID] == {
        "cid": CID,
        "page_no": 1,
        "part_title": "正片",
        "removed": False,
        "has_media": True,
        "qualities": [80, 32],
        "subtitles": [
            {"lan": "ai-en", "lan_doc": "英语（自动生成）"},
            {"lan": "zh-CN", "lan_doc": "中文（中国）"},
        ],
    }
    assert pages[CID_OLD]["removed"] and pages[CID_OLD]["qualities"] == [16]
    assert pages[CID_P2]["has_media"] is False and pages[CID_P2]["qualities"] == []


def test_lookup_unknown_is_404_envelope(compat_api: TestClient) -> None:
    resp = compat_api.get("/compat/lookup?bvid=BV1xx411c7mQ", headers=bearer())
    assert resp.status_code == 404
    assert resp.json() == {"code": -404, "message": "not archived", "ttl": 1, "data": None}


@pytest.mark.parametrize(
    ("query", "status", "code"),
    [("bvid=nope", 400, -400), ("", 422, -400)],
)
def test_lookup_bad_input(compat_api: TestClient, query: str, status: int, code: int) -> None:
    resp = compat_api.get(f"/compat/lookup?{query}", headers=bearer())
    assert resp.status_code == status and resp.json()["code"] == code


@pytest.mark.parametrize(
    ("headers", "status", "code"),
    [
        ({}, 401, -101),
        (bearer("tk-unknown"), 401, -101),
        (bearer(REVOKED), 401, -101),
        (bearer(ENQUEUER), 403, -403),
    ],
)
def test_lookup_auth(
    compat_api: TestClient, headers: dict[str, str], status: int, code: int
) -> None:
    resp = compat_api.get(LOOKUP, headers=headers)
    assert resp.status_code == status
    assert resp.json()["code"] == code and resp.json()["data"] is None


def test_lookup_admin_session(compat_api: TestClient) -> None:
    login(compat_api)
    assert compat_api.get(LOOKUP).json()["data"]["bvid"] == BVID
