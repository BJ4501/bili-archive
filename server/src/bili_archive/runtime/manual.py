"""Manual download requests (F-FAV-6, F-US-12) shared by the admin API and /compat/enqueue."""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select

from ..bili.bvid import bv2av
from ..db import Database
from ..db.enums import Priority
from ..db.models import Video
from ..jobs.ordering import MANUAL
from ..jobs.queue import JobQueue
from ..jobs.types import JobRequest, JobType, JobView


@dataclass(frozen=True)
class ManualDownload:
    job: JobView
    created: bool
    aid: int


async def request_download(db: Database, queue: JobQueue, bvid: str) -> ManualDownload:
    """A known video gets a P1 download; an unknown one is rescued first (P0 -> P1).
    The dedup key keeps repeated requests idempotent."""
    async with db.read() as session:
        known = await session.scalar(select(Video.aid).where(Video.bvid == bvid))
    aid = known or bv2av(bvid)
    job_type, priority = (
        (JobType.DOWNLOAD, Priority.DOWNLOAD) if known else (JobType.RESCUE, Priority.RESCUE)
    )
    job, created = await queue.enqueue(
        JobRequest(job_type, str(aid), priority, {"aid": aid, "bvid": bvid}, sort_key=MANUAL)
    )
    return ManualDownload(job, created, aid)
