"""F-FAV-7 「不再同步」list (§5.1 `/api/sync-exclusions`) and the 409 of manual enqueues."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from ..archive.exclusions import EXCLUDED_MESSAGE, is_excluded, list_exclusions, unexclude
from ..bili.bvid import bv2av
from ..db import Database
from ..jobs.queue import JobQueue
from .deps import database, job_queue, require_admin, wake_worker

router = APIRouter(prefix="/api/sync-exclusions", dependencies=[Depends(require_admin)])
Db = Annotated[Database, Depends(database)]
Queue = Annotated[JobQueue, Depends(job_queue)]
MAX_PAGE_SIZE = 100


async def reject_excluded(db: Database, bvid: str) -> None:
    async with db.read() as session:
        if await is_excluded(session, bv2av(bvid)):
            raise HTTPException(status.HTTP_409_CONFLICT, EXCLUDED_MESSAGE)


@router.get("")
async def exclusions(
    db: Db,
    q: str | None = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=30, ge=1, le=MAX_PAGE_SIZE),
) -> dict[str, Any]:
    async with db.read() as session:
        return await list_exclusions(session, q, page, page_size)


@router.delete("/{aid}")
async def remove(aid: int, db: Db, queue: Queue, request: Request) -> dict[str, Any]:
    """Leave the list; still favourited in a monitored folder → P0 rescue right away."""
    result = await unexclude(db, queue, aid)
    if result is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not in sync exclusion list")
    if result.rescue is not None:
        wake_worker(request)
    return {
        "aid": str(result.aid),
        "bvid": result.bvid,
        "rescue_job": None if result.rescue is None else result.rescue.id,
    }
