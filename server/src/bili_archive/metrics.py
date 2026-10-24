"""Operational stats for /api/stats and Prometheus text for /metrics (§7)."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .bili.circuit import CircuitBreaker, CircuitState
from .db.enums import ArchiveStatus, JobStatus, Priority, RemoteStatus
from .db.models import Comment, Danmaku, MediaTrack, Page, Video
from .jobs.gates import DiskThresholds, system_disk_usage
from .jobs.outcomes import JobOutcomes

PREFIX = "bili_archive"


async def _grouped(session: AsyncSession, column: Any) -> dict[str, int]:
    rows = await session.execute(select(column, func.count()).group_by(column))
    return {str(getattr(key, "value", key)): count for key, count in rows}


async def library_stats(session: AsyncSession, *, counts: bool = True) -> dict[str, Any]:
    size, tracks = (
        await session.execute(select(func.coalesce(func.sum(MediaTrack.size), 0), func.count()))
    ).one()
    result: dict[str, Any] = {
        "media_bytes": int(size),
        "tracks": int(tracks),
        "archive_status": {s.value: 0 for s in ArchiveStatus}
        | await _grouped(session, Video.archive_status),
        "remote_status": {s.value: 0 for s in RemoteStatus}
        | await _grouped(session, Video.remote_status),
    }
    if counts:
        for name, column in (
            ("videos", Video.aid),
            ("pages", Page.cid),
            ("danmaku", Danmaku.dmid),
            ("comments", Comment.rpid),
        ):
            result[name] = int(await session.scalar(select(func.count(column))) or 0)
    return result


def disk_stats(path: Path, thresholds: DiskThresholds | None = None) -> dict[str, Any]:
    thresholds = thresholds or DiskThresholds()
    limits = {"min_free_ratio": thresholds.min_ratio, "min_free_bytes": thresholds.min_bytes}
    try:
        usage = system_disk_usage(path)
    except OSError:
        return {"total": None, "free": None, "low": False, **limits}
    return {"total": usage.total, "free": usage.free, "low": thresholds.low(usage), **limits}


def queue_stats(counts: Mapping[int, Mapping[str, int]]) -> dict[str, dict[str, int]]:
    statuses = {s.value: 0 for s in JobStatus}
    return {str(int(p)): statuses | dict(counts.get(p, {})) for p in Priority}


@dataclass
class Family:
    name: str
    kind: str
    help: str
    samples: list[tuple[dict[str, str], float]] = field(default_factory=list)

    def add(self, value: float, **labels: Any) -> Family:
        self.samples.append(({k: str(v) for k, v in labels.items()}, value))
        return self


def _escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("\n", "\\n").replace('"', '\\"')


def _number(value: float) -> str:
    return str(int(value)) if float(value).is_integer() else repr(float(value))


def render_prometheus(families: Iterable[Family]) -> str:
    lines = []
    for family in families:
        name = f"{PREFIX}_{family.name}"
        lines += [f"# HELP {name} {family.help}", f"# TYPE {name} {family.kind}"]
        for labels, value in family.samples:
            text = ",".join(f'{k}="{_escape(v)}"' for k, v in labels.items())
            series = f"{name}{{{text}}}" if text else name
            lines.append(f"{series} {_number(value)}")
    return "\n".join(lines) + "\n"


def metric_families(
    *,
    version: str,
    outcomes: JobOutcomes,
    queue: Mapping[str, Mapping[str, int]],
    endpoints: Mapping[str, Mapping[str, Any]],
    breaker: CircuitBreaker,
    library: Mapping[str, Any],
    disk: Mapping[str, Any],
) -> list[Family]:
    """Prometheus families for /metrics (§7) from already collected snapshots: job outcome
    counters and failure streak, queue sizes by priority and status, per-endpoint API
    outcomes and success ratio, circuit breaker state and trips, library size by archive
    status, and disk space when the data volume size is known. Does no I/O itself."""
    jobs = Family("jobs_total", "counter", "Finished job runs by type and outcome")
    for (job_type, outcome), count in sorted(outcomes.counts.items()):
        jobs.add(count, type=job_type, outcome=outcome.value)
    queued = Family("queue_jobs", "gauge", "Jobs by priority and status")
    for priority, statuses in queue.items():
        for job_status, count in statuses.items():
            queued.add(count, priority=priority, status=job_status)
    requests = Family("api_requests_total", "counter", "Bilibili API requests by outcome")
    ratio = Family("api_success_ratio", "gauge", "Bilibili API success ratio per endpoint")
    for endpoint, counter in endpoints.items():
        for outcome in ("ok", "api_error", "http_error", "risk"):
            requests.add(counter[outcome], endpoint=endpoint, outcome=outcome)
        if counter["success_rate"] is not None:
            ratio.add(counter["success_rate"], endpoint=endpoint)
    snapshot = breaker.snapshot()
    videos = Family("videos", "gauge", "Videos by archive status")
    for archive_status, count in library["archive_status"].items():
        videos.add(count, archive_status=archive_status)
    families = [
        Family("info", "gauge", "Build information").add(1, version=version),
        jobs,
        Family("job_failure_streak", "gauge", "Consecutive failed job runs").add(outcomes.streak),
        queued,
        requests,
        ratio,
        Family("circuit_open", "gauge", "1 while the circuit breaker pauses API calls").add(
            int(breaker.state is not CircuitState.CLOSED)
        ),
        Family("circuit_trips_total", "counter", "Circuit breaker trips").add(snapshot["trips"]),
        Family("media_bytes", "gauge", "Bytes of stored media tracks").add(library["media_bytes"]),
        videos,
    ]
    if disk["total"] is not None:
        families += [
            Family("disk_total_bytes", "gauge", "Data volume size").add(disk["total"]),
            Family("disk_free_bytes", "gauge", "Data volume free space").add(disk["free"]),
        ]
    return families
