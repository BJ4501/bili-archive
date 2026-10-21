"""Job queue admin (§5.1, F-WEB-6): list by status/priority, manual retry and cancel."""

from __future__ import annotations

from dataclasses import asdict
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from ..db.enums import JobStatus, Priority
from ..jobs.queue import JobQueue
from ..jobs.types import JobConflictError, JobView
from .deps import job_queue, require_admin, wake_worker

router = APIRouter(prefix="/api/jobs", dependencies=[Depends(require_admin)])
Queue = Annotated[JobQueue, Depends(job_queue)]
MAX_PAGE_SIZE = 200


def job_dict(job: JobView) -> dict[str, Any]:
    return asdict(job) | {"status": job.status.value}


def _statuses(value: str | None) -> list[JobStatus] | None:
    if not value:
        return None
    try:
        return [JobStatus(v.strip()) for v in value.split(",") if v.strip()]
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc


@router.get("")
async def jobs(
    queue: Queue,
    status_filter: Annotated[str | None, Query(alias="status")] = None,
    priority: Annotated[int | None, Query(ge=Priority.RESCUE, le=Priority.BACKFILL)] = None,
    type: str | None = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = 50,
) -> dict[str, Any]:
    statuses = _statuses(status_filter)
    filters: dict[str, Any] = {"statuses": statuses, "priority": priority, "job_type": type}
    items = await queue.list(**filters, limit=page_size, offset=(page - 1) * page_size)
    counts = await queue.counts()
    return {
        "items": [job_dict(job) for job in items],
        "total": await queue.count(**filters),
        "page": page,
        "page_size": page_size,
        "counts": {str(p): counts.get(p, {}) for p in Priority},
    }


async def _existing(queue: JobQueue, job_id: int) -> JobView:
    job = await queue.get(job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown job")
    return job


@router.post("/{job_id}/retry")
async def retry(job_id: int, queue: Queue, request: Request) -> dict[str, Any]:
    job = await _existing(queue, job_id)
    try:
        retried = await queue.retry(job_id)
    except JobConflictError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    if retried is None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"job is {job.status.value}")
    wake_worker(request)
    return job_dict(retried)


@router.post("/{job_id}/cancel")
async def cancel(job_id: int, queue: Queue, request: Request) -> dict[str, Any]:
    job = await _existing(queue, job_id)
    scheduler_cancel = getattr(request.app.state.scheduler, "cancel", None)
    cancelled = await (scheduler_cancel or queue.cancel)(job_id)
    if not cancelled:
        raise HTTPException(status.HTTP_409_CONFLICT, f"job is {job.status.value}")
    return job_dict(await _existing(queue, job_id))
