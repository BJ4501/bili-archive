"""Ops metric samples for the M3 stat curves (F-WEB-6): capture, retention and series."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from .db import Database
from .db.enums import ACTIVE_JOB_STATUSES, Priority
from .db.models import OpsMetricSnapshot
from .metrics import disk_stats, library_stats

RETENTION = timedelta(days=180)
SCALARS = frozenset({"videos", "danmaku", "comments", "media_bytes", "disk_free_bytes"})
GROUPS = frozenset({"queue_by_priority", "endpoint_success"})
ACTIVE = frozenset(s.value for s in ACTIVE_JOB_STATUSES)


def ops_payload(
    library: Mapping[str, Any],
    disk: Mapping[str, Any],
    counts: Mapping[int, Mapping[str, int]],
    endpoints: Mapping[str, Mapping[str, Any]],
) -> dict[str, Any]:
    """Fixed keys; queue_by_priority counts queued + running jobs."""
    return {
        "videos": library["videos"],
        "danmaku": library["danmaku"],
        "comments": library["comments"],
        "media_bytes": library["media_bytes"],
        "disk_free_bytes": disk["free"],
        "queue_by_priority": {
            str(int(p)): sum(n for s, n in counts.get(p, {}).items() if s in ACTIVE)
            for p in Priority
        },
        "endpoint_success": {name: c["success_rate"] for name, c in endpoints.items()},
    }


async def record_ops_snapshot(
    db: Database,
    *,
    now: datetime,
    data_dir: Path,
    counts: Mapping[int, Mapping[str, int]],
    endpoints: Mapping[str, Mapping[str, Any]],
) -> dict[str, Any]:
    """Store one sample and drop samples older than RETENTION."""
    async with db.read() as session:
        library = await library_stats(session)
    disk = await asyncio.to_thread(disk_stats, data_dir)
    payload = ops_payload(library, disk, counts, endpoints)
    async with db.write() as session:
        await session.merge(OpsMetricSnapshot(captured_at=now, payload_json=payload))
        await session.execute(
            delete(OpsMetricSnapshot).where(OpsMetricSnapshot.captured_at < now - RETENTION)
        )
    return payload


def parse_metrics(value: str) -> list[str]:
    """Dotted paths such as `videos` or `queue_by_priority.4`; a bare group key such as
    `endpoint_success` selects its whole mapping. Raises ValueError."""
    paths = list(dict.fromkeys(p.strip() for p in value.split(",") if p.strip()))
    if not paths:
        raise ValueError("metrics is required")
    for path in paths:
        head, _, rest = path.partition(".")
        if not (head in SCALARS and not rest or head in GROUPS and (rest or path == head)):
            raise ValueError(f"unknown metric {path!r}")
    return paths


def metric_value(payload: Mapping[str, Any], path: str) -> Any:
    head, _, rest = path.partition(".")
    value = payload.get(head)
    return value.get(rest) if rest and isinstance(value, Mapping) else value


async def ops_series(
    session: AsyncSession,
    metrics: Sequence[str],
    start: datetime | None,
    end: datetime | None,
) -> list[dict[str, Any]]:
    """Samples oldest first; a metric missing from a sample is null (a gap, not zero)."""
    query = select(OpsMetricSnapshot)
    if start is not None:
        query = query.where(OpsMetricSnapshot.captured_at >= start)
    if end is not None:
        query = query.where(OpsMetricSnapshot.captured_at <= end)
    rows = await session.scalars(query.order_by(OpsMetricSnapshot.captured_at))
    return [
        {
            "captured_at": row.captured_at,
            "values": {m: metric_value(row.payload_json, m) for m in metrics},
        }
        for row in rows
    ]
