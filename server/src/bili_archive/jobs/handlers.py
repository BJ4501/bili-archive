"""Job handlers. Download/danmaku/comment/quality are placeholders until their modules land."""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

from ..archive.folders import FolderNotFoundError, FolderSync
from ..archive.metadata import MetadataService, MetaResult
from ..archive.storage import Storage
from ..bili.bvid import av2bv
from ..db.enums import Priority
from .queue import JobQueue
from .registry import JobContext, JobRegistry, JobResult, JobSpec
from .types import JobRequest, JobType, PermanentJobError

log = logging.getLogger(__name__)

SNAPSHOT_TYPES = (JobType.DANMAKU, JobType.COMMENT)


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


def snapshot_requests(ctx: JobContext, result: MetaResult) -> list[JobRequest]:
    """F-JOB-1: danmaku and comment snapshots are part of P0 rescue; the full first fetch runs
    later at P2 from refresh_schedule, hence the separate dedup key."""
    payload = {"aid": result.aid, "bvid": result.bvid, "cids": result.cids, "snapshot": True}
    return [
        JobRequest(
            type=job_type,
            target=str(result.aid),
            priority=Priority.RESCUE,
            payload=payload,
            dedup_key=f"{job_type}:{result.aid}:snapshot",
            sort_key=ctx.job.sort_key,
        )
        for job_type in SNAPSHOT_TYPES
    ]


def metadata_service(ctx: JobContext) -> MetadataService:
    services = ctx.services
    storage = Storage(services.settings.data_dir)
    return MetadataService(services.db, services.client, storage, ctx.clock)


def _video_ref(ctx: JobContext) -> tuple[int, str]:
    payload: dict[str, Any] = ctx.job.payload
    aid = int(payload.get("aid") or ctx.job.target)
    return aid, str(payload.get("bvid") or av2bv(aid))


async def rescue(ctx: JobContext) -> JobResult:
    """P0 rescue: metadata, cover, avatar; then danmaku/comment snapshots and the P1 download."""
    aid, bvid = _video_ref(ctx)
    result = await metadata_service(ctx).refresh(
        aid, bvid, priority=Priority.RESCUE, fallback=ctx.job.payload.get("media")
    )
    if not result.downloadable:
        log.info("rescue %s: remote status %s", bvid, result.observation.status)
        return JobResult()
    follow_ups = snapshot_requests(ctx, result)
    if download := download_after_rescue(ctx):
        follow_ups.append(download)
    return JobResult(follow_ups=follow_ups)


async def meta_refresh(ctx: JobContext) -> None:
    """Periodic metadata/status re-check (F-FAV-5, F-DL-1, F-DL-12)."""
    aid, bvid = _video_ref(ctx)
    await metadata_service(ctx).refresh(aid, bvid, priority=ctx.job.priority)


async def folder_sync(ctx: JobContext) -> None:
    services = ctx.services
    media_id = int(ctx.job.payload.get("media_id") or ctx.job.target)
    sync = FolderSync(
        services.db,
        services.client,
        JobQueue(services.db, ctx.clock),
        ctx.clock,
        heartbeat=ctx.heartbeat,
    )
    try:
        report = await sync.run(media_id, full=bool(ctx.job.payload.get("full")))
    except FolderNotFoundError as exc:
        raise PermanentJobError(f"folder {media_id} not found") from exc
    log.info("folder %s synced: %s", media_id, report.summary())


async def placeholder(ctx: JobContext) -> None:
    log.info("%s %s (placeholder)", ctx.job.type, ctx.job.target)


def default_registry() -> JobRegistry:
    return JobRegistry(
        [
            JobSpec(JobType.RESCUE, rescue, Priority.RESCUE),
            JobSpec(JobType.FOLDER_SYNC, folder_sync, Priority.RESCUE),
            JobSpec(JobType.DOWNLOAD, placeholder, Priority.DOWNLOAD, lease=timedelta(minutes=10)),
            JobSpec(JobType.DANMAKU, placeholder, Priority.REFRESH),
            JobSpec(JobType.COMMENT, placeholder, Priority.REFRESH),
            JobSpec(JobType.META_REFRESH, meta_refresh, Priority.REFRESH),
            JobSpec(JobType.QUALITY_PROBE, placeholder, Priority.REFRESH),
        ]
    )
