import json
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
import respx

from bili_archive.archive.rebuild import DANMAKU_FILE
from bili_archive.archive.storage import Storage
from bili_archive.bili import BiliClient
from bili_archive.bili.dm import (
    HISTORY_INDEX_URL,
    HISTORY_SEG_URL,
    fetch_history_index,
    fetch_history_seg,
)
from bili_archive.bili.errors import BiliApiError, NotLoggedInError
from bili_archive.danmaku.records import from_segment

from .bili_fixtures import RAW_DIR

CID = 42861201238
RECORDED = (RAW_DIR / "dmseg.pb").read_bytes()


def raw(name: str) -> bytes:
    return (RAW_DIR / name).read_bytes()


def json_response(name: str) -> httpx.Response:
    return httpx.Response(200, json=json.loads(raw(name)))


def proto_response(content: bytes) -> httpx.Response:
    return httpx.Response(
        200, content=content, headers={"content-type": "application/octet-stream"}
    )


def test_history_path_matches_rebuild(tmp_path: Path) -> None:
    fetched_at = datetime(2026, 10, 24, 1, 2, 3, 456789, tzinfo=UTC)
    path = Storage(tmp_path).danmaku_history_path("BV1ASnE65EWM", CID, fetched_at, "2026-09-03")
    assert path.parent == Storage(tmp_path).danmaku_dir("BV1ASnE65EWM", CID)
    assert path.name == "20261024T010203456789Z.history.2026-09-03.pb.zst"
    match = DANMAKU_FILE.fullmatch(path.name)
    assert match is not None and match["kind"].startswith("history")


# --- endpoints -------------------------------------------------------------------


async def test_history_index_dates(bili_mock: respx.MockRouter, client: BiliClient) -> None:
    route = bili_mock.get(HISTORY_INDEX_URL).mock(
        return_value=json_response("dm_history_index.json")
    )
    assert await fetch_history_index(client, CID, "2026-09") == [
        "2026-09-03",
        "2026-09-04",
        "2026-09-20",
    ]
    params = dict(route.calls.last.request.url.params)
    assert params == {"type": "1", "oid": str(CID), "month": "2026-09"}


async def test_history_index_empty_month(bili_mock: respx.MockRouter, client: BiliClient) -> None:
    bili_mock.get(HISTORY_INDEX_URL).mock(return_value=json_response("dm_history_index_empty.json"))
    assert await fetch_history_index(client, CID, "2026-08") == []


async def test_history_index_not_logged_in(bili_mock: respx.MockRouter, client: BiliClient) -> None:
    bili_mock.get(HISTORY_INDEX_URL).mock(
        return_value=json_response("dm_history_not_logged_in.json")
    )
    with pytest.raises(NotLoggedInError):
        await fetch_history_index(client, CID, "2026-09")


async def test_history_seg(bili_mock: respx.MockRouter, client: BiliClient) -> None:
    route = bili_mock.get(HISTORY_SEG_URL).mock(return_value=proto_response(RECORDED))
    content = await fetch_history_seg(client, CID, "2026-09-03")
    assert len(from_segment(content)) == 84
    params = dict(route.calls.last.request.url.params)
    assert params == {"type": "1", "oid": str(CID), "date": "2026-09-03"}


@pytest.mark.parametrize("content_type", ["application/json", "application/octet-stream"])
async def test_history_seg_not_logged_in_json_body(
    bili_mock: respx.MockRouter, client: BiliClient, content_type: str
) -> None:
    body = raw("dm_history_not_logged_in.json")
    bili_mock.get(HISTORY_SEG_URL).mock(
        return_value=httpx.Response(200, content=body, headers={"content-type": content_type})
    )
    with pytest.raises(NotLoggedInError):
        await fetch_history_seg(client, CID, "2026-09-03")


async def test_history_seg_other_error_code(
    bili_mock: respx.MockRouter, client: BiliClient
) -> None:
    body = b'{"code":-400,"message":"bad request"}'
    bili_mock.get(HISTORY_SEG_URL).mock(
        return_value=httpx.Response(200, content=body, headers={"content-type": "text/plain"})
    )
    with pytest.raises(BiliApiError) as info:
        await fetch_history_seg(client, CID, "2026-09-03")
    assert not isinstance(info.value, NotLoggedInError)
