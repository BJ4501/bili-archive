from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update
from sqlalchemy.dialects.sqlite import insert

from bili_archive.bili.dm import parse_segment
from bili_archive.danmaku.records import DanmakuRecord, from_segment
from bili_archive.db.enums import DanmakuSource
from bili_archive.db.models import Danmaku, Page

from .compat_fixtures import AID, CID, CID_P2, ENQUEUER, FIXTURES, bearer

RECORDED = (FIXTURES / "dmseg.pb").read_bytes()
UNFILLED = ("action", "animation", "colorful")


def store(api: TestClient, cid: int, records: list[DanmakuRecord]) -> None:
    now = datetime.now(UTC)
    rows = [r.row(cid, DanmakuSource.SEG, now) for r in records]

    async def write() -> None:
        async with api.app.state.db.write() as session:
            await session.execute(insert(Danmaku).values(rows))

    api.portal.call(write)


def fields(message: Any) -> dict[str, Any]:
    return {f.name: value for f, value in message.ListFields()}


def record(dmid: int, seconds: float, weight: int = 0) -> DanmakuRecord:
    return DanmakuRecord(
        dmid, int(seconds * 1000), 1, 25, 0xFFFFFF, None, "abc", f"弹幕{dmid}", 0, weight, 0
    )


def segment(api: TestClient, **params: Any) -> Any:
    return api.get("/compat/dm/seg.so", params=params, headers=bearer())


def test_segment_matches_recorded_elems(compat_api: TestClient) -> None:
    store(compat_api, CID, from_segment(RECORDED))
    resp = segment(compat_api, type=1, oid=CID, pid=AID, segment_index=1)
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/octet-stream"
    ours, recorded = parse_segment(resp.content), parse_segment(RECORDED)
    assert len(ours.elems) == len(recorded.elems) == 84
    by_id = {e.id: fields(e) for e in ours.elems}
    for elem in recorded.elems:
        expected = {k: v for k, v in fields(elem).items() if k not in UNFILLED}
        assert by_id[elem.id] == expected
    assert [e.progress for e in ours.elems] == sorted(e.progress for e in ours.elems)
    assert {f.name for f, _ in ours.ListFields()} <= {f.name for f, _ in recorded.ListFields()}


def test_segments_split_by_six_minutes(compat_api: TestClient) -> None:
    async def lengthen() -> None:
        async with compat_api.app.state.db.write() as session:
            await session.execute(update(Page).where(Page.cid == CID_P2).values(duration=760))

    compat_api.portal.call(lengthen)
    store(compat_api, CID_P2, [record(1, 10), record(2, 359.999), record(3, 360), record(4, 730)])
    ids = [
        [
            e.id
            for e in parse_segment(segment(compat_api, oid=CID_P2, segment_index=i).content).elems
        ]
        for i in (1, 2, 3)
    ]
    assert ids == [[1, 2], [3], [4]]
    past = segment(compat_api, oid=CID_P2, segment_index=4)
    assert past.status_code == 304 and past.content == b""


def test_segment_past_end_is_304(compat_api: TestClient) -> None:
    store(compat_api, CID, [record(1, 1)])
    assert segment(compat_api, oid=CID, segment_index=1).status_code == 200
    past = segment(compat_api, oid=CID, segment_index=2)
    assert past.status_code == 304 and past.content == b""


def test_segment_limit_keeps_heaviest(compat_api: TestClient) -> None:
    settings = compat_api.app.state.settings
    compat_api.app.state.settings = settings.model_copy(update={"compat_dm_seg_limit": 2})
    store(compat_api, CID, [record(1, 3, 0), record(2, 1, 5), record(3, 2, 0), record(4, 0, 0)])
    elems = parse_segment(segment(compat_api, oid=CID, segment_index=1).content).elems
    assert [e.id for e in elems] == [4, 2]


def test_segment_oid_as_aid_uses_first_live_page(compat_api: TestClient) -> None:
    store(compat_api, CID, [record(7, 1)])
    store(compat_api, CID_P2, [record(8, 1)])
    elems = parse_segment(segment(compat_api, oid=AID, segment_index=1).content).elems
    assert [e.id for e in elems] == [7]


def test_empty_segment(compat_api: TestClient) -> None:
    resp = segment(compat_api, oid=CID, segment_index=1)
    assert resp.status_code == 200 and resp.content == b""


@pytest.mark.parametrize(
    ("params", "status", "code"),
    [
        ({"oid": 1, "segment_index": 1}, 404, -404),
        ({"oid": CID, "pid": AID + 1, "segment_index": 1}, 404, -404),
        ({"oid": CID, "segment_index": 0}, 400, -400),
        ({"oid": "x", "segment_index": 1}, 422, -400),
    ],
)
def test_segment_errors(
    compat_api: TestClient, params: dict[str, Any], status: int, code: int
) -> None:
    resp = segment(compat_api, **params)
    assert resp.status_code == status and resp.json()["code"] == code


def test_segment_requires_read(compat_api: TestClient) -> None:
    params = {"oid": CID, "segment_index": 1}
    assert compat_api.get("/compat/dm/seg.so", params=params).status_code == 401
    resp = compat_api.get("/compat/dm/seg.so", params=params, headers=bearer(ENQUEUER))
    assert resp.status_code == 403
