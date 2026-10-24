from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import select

from bili_archive.db import Database
from bili_archive.db.enums import DanmakuSource
from bili_archive.db.models import Danmaku, OpsMetricSnapshot, Page, Video
from bili_archive.ops_series import (
    RETENTION,
    metric_value,
    ops_series,
    parse_metrics,
    record_ops_snapshot,
)

NOW = datetime(2026, 10, 24, 12, tzinfo=UTC)
COUNTS = {1: {"queued": 2, "running": 1, "failed": 5}, 4: {"succeeded": 9}}
ENDPOINTS = {"/x/web-interface/view": {"success_rate": 0.75}, "/x/v2/reply": {"success_rate": 1.0}}


async def record(db: Database, now: datetime, data_dir: Path) -> dict:
    return await record_ops_snapshot(
        db, now=now, data_dir=data_dir, counts=COUNTS, endpoints=ENDPOINTS
    )


async def test_record_writes_fixed_payload(db: Database, tmp_path: Path) -> None:
    async with db.write() as session:
        session.add(Video(aid=1, bvid="BV1xx411c7mD"))
        session.add(Page(cid=11, aid=1, page_no=1))
        await session.flush()
        session.add(
            Danmaku(dmid=5, cid=11, progress_ms=0, mode=1, content="hi", source=DanmakuSource.SEG)
        )
    payload = await record(db, NOW, tmp_path)
    assert set(payload) == {
        "videos",
        "danmaku",
        "comments",
        "media_bytes",
        "disk_free_bytes",
        "queue_by_priority",
        "endpoint_success",
    }
    assert (payload["videos"], payload["danmaku"], payload["comments"]) == (1, 1, 0)
    assert payload["queue_by_priority"] == {"0": 0, "1": 3, "2": 0, "3": 0, "4": 0}
    assert payload["endpoint_success"]["/x/web-interface/view"] == 0.75
    assert isinstance(payload["disk_free_bytes"], int)
    async with db.read() as session:
        [row] = await session.scalars(select(OpsMetricSnapshot))
    assert row.captured_at == NOW and row.payload_json == payload


async def test_record_prunes_samples_past_retention(db: Database, tmp_path: Path) -> None:
    old, kept = NOW - RETENTION - timedelta(minutes=1), NOW - RETENTION + timedelta(minutes=1)
    for moment in (old, kept):
        await record(db, moment, tmp_path)
    await record(db, NOW, tmp_path)
    async with db.read() as session:
        times = list(await session.scalars(select(OpsMetricSnapshot.captured_at)))
    assert sorted(times) == [kept, NOW]


async def test_series_picks_dotted_paths_in_range(db: Database, tmp_path: Path) -> None:
    for hours in (0, 1, 2):
        await record(db, NOW + timedelta(hours=hours), tmp_path)
    async with db.write() as session:
        session.add(OpsMetricSnapshot(captured_at=NOW + timedelta(hours=3), payload_json={}))
    metrics = ["videos", "queue_by_priority.1", "endpoint_success./x/v2/reply"]
    async with db.read() as session:
        items = await ops_series(session, metrics, NOW + timedelta(hours=1), None)
    assert [i["captured_at"] for i in items] == [NOW + timedelta(hours=h) for h in (1, 2, 3)]
    assert items[0]["values"] == {
        "videos": 0,
        "queue_by_priority.1": 3,
        "endpoint_success./x/v2/reply": 1.0,
    }
    assert items[-1]["values"] == dict.fromkeys(metrics)


def test_parse_metrics() -> None:
    assert parse_metrics(" videos, queue_by_priority.4,videos ") == [
        "videos",
        "queue_by_priority.4",
    ]
    assert parse_metrics("endpoint_success") == ["endpoint_success"]
    for bad in ("", "nope", "videos.1", "endpoint_success."):
        with pytest.raises(ValueError):
            parse_metrics(bad)


def test_metric_value_tolerates_missing_keys() -> None:
    assert metric_value({"queue_by_priority": {"4": 2}}, "queue_by_priority.4") == 2
    assert metric_value({"queue_by_priority": {}}, "queue_by_priority.4") is None
    assert metric_value({}, "disk_free_bytes") is None
    assert metric_value({"endpoint_success": {"a": 0.5}}, "endpoint_success") == {"a": 0.5}
