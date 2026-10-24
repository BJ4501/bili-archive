"""Logs, stats, stat series and Prometheus metrics (§5.1, §7, F-WEB-6)."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import PlainTextResponse

from .. import __version__
from ..logs import DEFAULT_LIMIT, LogQuery, parse_level, read_logs
from ..metrics import disk_stats, library_stats, metric_families, queue_stats, render_prometheus
from ..ops_series import ops_series, parse_metrics
from ..services import AppServices
from .deps import job_queue, require_admin
from .params import moment

router = APIRouter()
admin = [Depends(require_admin)]
PROMETHEUS_TYPE = "text/plain; version=0.0.4; charset=utf-8"


def _services(request: Request) -> AppServices:
    return request.app.state.services


Services = Annotated[AppServices, Depends(_services)]


def _since(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        moment = (
            datetime.fromtimestamp(float(value), UTC)
            if value.replace(".", "", 1).isdigit()
            else datetime.fromisoformat(value)
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"bad since {value!r}") from exc
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


@router.get("/api/logs", dependencies=admin)
async def logs(
    services: Services,
    level: str = "INFO",
    since: str | None = None,
    limit: Annotated[int, Query(ge=1, le=2000)] = DEFAULT_LIMIT,
) -> dict[str, Any]:
    try:
        query = LogQuery(parse_level(level), _since(since), limit)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
    items = await asyncio.to_thread(read_logs, services.settings.log_dir, query)
    return {"items": items}


def _worker_status(request: Request) -> dict[str, Any] | None:
    worker = getattr(request.app.state.scheduler, "worker", None)
    return worker.status() if worker is not None else None


async def _disk(services: AppServices) -> dict[str, Any]:
    return await asyncio.to_thread(disk_stats, services.settings.data_dir, services.disk_thresholds)


@router.get("/api/stats", dependencies=admin)
async def stats(request: Request, services: Services) -> dict[str, Any]:
    async with services.db.read() as session:
        library = await library_stats(session)
    counts = await job_queue(request).counts()
    disk = await _disk(services)
    client = services.client
    return {
        "storage": {"media_bytes": library.pop("media_bytes"), "disk": disk},
        "library": library,
        "queue": {"by_priority": queue_stats(counts), "worker": _worker_status(request)},
        "jobs": services.outcomes.snapshot(),
        "endpoints": client.stats.snapshot(),
        "circuit": client.breaker.status(),
        "rate_limit": {"rps": client.limiter.rate, "waiting": client.limiter.waiting},
        "alerts": services.alerter.snapshot() if services.alerter else [],
    }


@router.get("/api/stats/series", dependencies=admin)
async def stats_series(
    services: Services,
    metrics: str = "",
    start: Annotated[str | None, Query(alias="from")] = None,
    end: Annotated[str | None, Query(alias="to")] = None,
) -> dict[str, Any]:
    """M3 ops curves: sampled values of dotted `metrics` paths within [from, to]."""
    try:
        paths = parse_metrics(metrics)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
    since, until = moment(start), moment(end)
    async with services.db.read() as session:
        items = await ops_series(session, paths, since, until)
    return {"metrics": paths, "items": items}


@router.get("/metrics", response_class=PlainTextResponse)
async def metrics(request: Request, services: Services) -> PlainTextResponse:
    async with services.db.read() as session:
        library = await library_stats(session, counts=False)
    families = metric_families(
        version=__version__,
        outcomes=services.outcomes,
        queue=queue_stats(await job_queue(request).counts()),
        endpoints=services.client.stats.snapshot(),
        breaker=services.client.breaker,
        library=library,
        disk=await _disk(services),
    )
    return PlainTextResponse(render_prometheus(families), media_type=PROMETHEUS_TYPE)
