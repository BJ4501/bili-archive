"""Placeholder handlers; real implementations land with the download/danmaku/comment modules."""

from __future__ import annotations

import logging
from datetime import timedelta

from ..db.enums import Priority
from .registry import JobContext, JobRegistry, JobResult, JobSpec
from .types import JobRequest, JobType

log = logging.getLogger(__name__)


def download_after_rescue(ctx: JobContext) -> JobRequest | None:
    """F-JOB-2/F-JOB-7: P1 download follows a finished P0 rescue, newest favourite first."""
    payload = ctx.job.payload
    if not payload.get("download", True):
        return None
    fav_ts = payload.get("fav_time")
    return JobRequest(
        type=JobType.DOWNLOAD,
        target=ctx.job.target,
        priority=Priority.DOWNLOAD,
        payload={k: v for k, v in payload.items() if k in ("aid", "bvid", "fav_time")},
        sort_key=-int(fav_ts) if isinstance(fav_ts, int | float) else 0,
    )


async def rescue(ctx: JobContext) -> JobResult:
    log.info("rescue %s (placeholder)", ctx.job.target)
    follow_up = download_after_rescue(ctx)
    return JobResult(follow_ups=[follow_up] if follow_up else [])


async def placeholder(ctx: JobContext) -> None:
    log.info("%s %s (placeholder)", ctx.job.type, ctx.job.target)


def default_registry() -> JobRegistry:
    return JobRegistry(
        [
            JobSpec(JobType.RESCUE, rescue, Priority.RESCUE),
            JobSpec(JobType.FOLDER_SYNC, placeholder, Priority.RESCUE),
            JobSpec(JobType.DOWNLOAD, placeholder, Priority.DOWNLOAD, lease=timedelta(minutes=10)),
            JobSpec(JobType.DANMAKU, placeholder, Priority.REFRESH),
            JobSpec(JobType.COMMENT, placeholder, Priority.REFRESH),
            JobSpec(JobType.META_REFRESH, placeholder, Priority.REFRESH),
            JobSpec(JobType.QUALITY_PROBE, placeholder, Priority.REFRESH),
        ]
    )
