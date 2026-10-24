"""Job handlers."""

from __future__ import annotations

import logging
from datetime import date, timedelta
from typing import Any

from sqlalchemy import func, select

from ..archive.exclusions import is_excluded
from ..archive.folders import FolderNotFoundError, FolderSync
from ..archive.metadata import MetadataService, MetaResult
from ..archive.storage import Storage
from ..bili.bvid import av2bv
from ..bili.errors import NotLoggedInError
from ..comments.service import CommentService
from ..danmaku.service import Budget, DanmakuService
from ..db.enums import Priority, RefreshTarget, RemoteStatus
from ..db.models import MediaTrack, Page, Video
from ..download.fetcher import RangeFetcher
from ..download.service import DownloadService
from ..settings_store import effective_runtime
from .full_comments import full_comment_request, pending_full_comments
from .history import history_request, pending_history
from .queue import JobQueue
from .registry import Handler, JobContext, JobRegistry, JobResult, JobSpec
from .schedules import mark_refreshed
from .types import JobRequest, JobType, PermanentJobError

log = logging.getLogger(__name__)

SNAPSHOT_TYPES = (JobType.DANMAKU, JobType.COMMENT)
HISTORY_BUDGET = Budget()
FULL_COMMENT_BUDGET = Budget()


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


async def meta_refresh(ctx: JobContext) -> JobResult:
    """Periodic metadata/status re-check (F-FAV-5, F-DL-1); new cids of an already downloaded
    video are downloaded as a new version (F-DL-12)."""
    aid, bvid = _video_ref(ctx)
    result = await metadata_service(ctx).refresh(aid, bvid, priority=ctx.job.priority)
    if result.downloadable and await _has_new_pages(ctx, result.aid):
        payload = {"aid": result.aid, "bvid": result.bvid}
        request = JobRequest(JobType.DOWNLOAD, str(result.aid), Priority.DOWNLOAD, payload)
        return JobResult([request])
    return JobResult()


async def _has_new_pages(ctx: JobContext, aid: int) -> bool:
    """Some tracks exist (the video was downloaded) but an active page has none."""
    tracked = select(MediaTrack.cid).distinct().scalar_subquery()
    async with ctx.services.db.read() as session:
        downloaded = await session.scalar(
            select(func.count(MediaTrack.id)).join(Page).where(Page.aid == aid)
        )
        missing = await session.scalar(
            select(func.count(Page.cid)).where(
                Page.aid == aid, Page.removed_at.is_(None), Page.cid.not_in(tracked)
            )
        )
    return bool(downloaded) and bool(missing)


async def download_service(ctx: JobContext) -> DownloadService:
    services = ctx.services
    runtime = await effective_runtime(services.db, services.settings)
    services.bandwidth.rate = runtime.bandwidth_limit
    accounts = services.accounts
    return DownloadService(
        services.db,
        services.client,
        Storage(services.settings.data_dir),
        ctx.clock,
        runtime=runtime,
        fetcher=RangeFetcher(services.client.cdn, services.bandwidth),
        tools=services.media,
        logged_in=lambda: accounts.logged_in,
        on_logged_out=accounts.check_login,
        priority=ctx.job.priority,
    )


async def _downloadable(ctx: JobContext, aid: int, bvid: str) -> bool:
    async with ctx.services.db.read() as session:
        video = await session.get(Video, aid)
        pages = await session.scalar(
            select(func.count(Page.cid)).where(Page.aid == aid, Page.removed_at.is_(None))
        )
    if video is not None and pages:
        return video.remote_status is RemoteStatus.NORMAL
    result = await metadata_service(ctx).refresh(aid, bvid, priority=ctx.job.priority)
    return result.downloadable and bool(result.cids)


async def download(ctx: JobContext) -> None:
    """P1 video download (F-DL-2~8); `upgrade` comes from a quality probe (F-DL-11)."""
    aid, bvid = _video_ref(ctx)
    if not await _downloadable(ctx, aid, bvid):
        log.info("download %s skipped: not downloadable", bvid)
        return
    service = await download_service(ctx)
    report = await service.download(aid, upgrade=bool(ctx.job.payload.get("upgrade")))
    log.info("downloaded %s: %d new tracks, qn %s", bvid, report.new_tracks, report.min_qn)


async def quality_probe(ctx: JobContext) -> JobResult:
    """F-DL-11: if a better quality is offered now, download it at P1 as a new version."""
    aid, bvid = _video_ref(ctx)
    if not await _downloadable(ctx, aid, bvid):
        return JobResult()
    if not await (await download_service(ctx)).better_available(aid):
        return JobResult()
    payload = {"aid": aid, "bvid": bvid, "upgrade": True}
    return JobResult([JobRequest(JobType.DOWNLOAD, str(aid), Priority.DOWNLOAD, payload)])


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


async def _mark_refreshed(ctx: JobContext, target: RefreshTarget, aid: int) -> None:
    """Only full fetches count; a P0 snapshot leaves the P2 first fetch due."""
    if ctx.job.payload.get("snapshot"):
        return
    async with ctx.services.db.write() as session:
        await mark_refreshed(session, target, aid, ctx.clock.now())


async def danmaku(ctx: JobContext) -> JobResult:
    """F-DM-1~3: snapshot (P0), first full fetch (P2) and periodic refresh (P3); a full fetch
    queues the P4 history backfill while some page still lacks it."""
    aid, bvid = _video_ref(ctx)
    services = ctx.services
    service = DanmakuService(
        services.db, services.client, Storage(services.settings.data_dir), ctx.clock
    )
    cids = [int(c) for c in ctx.job.payload.get("cids") or []]
    report = await service.fetch(aid, cids=cids or None, priority=ctx.job.priority)
    log.info("danmaku %s: %s", bvid, report.summary() or "no pages")
    if ctx.job.payload.get("snapshot"):
        return JobResult()
    await _mark_refreshed(ctx, RefreshTarget.DANMAKU, aid)
    return JobResult(await _history_follow_ups(ctx, aid))


async def _history_follow_ups(ctx: JobContext, aid: int) -> list[JobRequest]:
    services = ctx.services
    if not (await effective_runtime(services.db, services.settings)).history_danmaku_enabled:
        return []
    async with services.db.read() as session:
        return await pending_history(session, aids=[aid])


def _history_until(ctx: JobContext) -> date:
    """The day the backfill job was first created (Asia/Shanghai); later danmaku belong to the
    regular seg.so refreshes."""
    if until := ctx.job.payload.get("until"):
        return date.fromisoformat(str(until))
    return ctx.job.created_at.astimezone(ctx.services.client.tz).date()


async def danmaku_history(ctx: JobContext) -> JobResult:
    """F-DM-1 P4 history backfill; a run is capped by `Budget` and continues as a new job
    under the same dedup key until every active page reaches `until`."""
    aid, bvid = _video_ref(ctx)
    services = ctx.services
    if not (await effective_runtime(services.db, services.settings)).history_danmaku_enabled:
        log.info("history danmaku %s skipped: disabled", bvid)
        return JobResult()
    if not services.accounts.logged_in:
        raise NotLoggedInError("danmaku_history", -101, "history danmaku needs a login")
    service = DanmakuService(
        services.db, services.client, Storage(services.settings.data_dir), ctx.clock
    )
    until = _history_until(ctx)
    report = await service.backfill_history(
        aid, until=until, priority=ctx.job.priority, budget=HISTORY_BUDGET
    )
    log.info("history danmaku %s: %s", bvid, report.summary())
    if report.finished:
        return JobResult()
    return JobResult([history_request(aid, bvid, sort_key=ctx.job.sort_key, until=until)])


def comment_service(ctx: JobContext) -> CommentService:
    services = ctx.services
    accounts = services.accounts
    return CommentService(
        services.db,
        services.client,
        Storage(services.settings.data_dir),
        ctx.clock,
        logged_in=lambda: accounts.logged_in,
        on_logged_out=accounts.check_login,
    )


async def comment(ctx: JobContext) -> JobResult:
    """F-CM-1~3: top-level hot comment snapshot; partial without login. A full fetch queues
    the P4 full comment walk for videos in full-comment-mode folders (F-CM-2)."""
    aid, bvid = _video_ref(ctx)
    snapshot = bool(ctx.job.payload.get("snapshot"))
    report = await comment_service(ctx).fetch(aid, snapshot=snapshot, priority=ctx.job.priority)
    if report is None:
        log.info("comments %s skipped: unknown video", bvid)
        return JobResult()
    log.info("comments %s: %s", bvid, report.summary())
    if snapshot:
        return JobResult()
    await _mark_refreshed(ctx, RefreshTarget.COMMENT, aid)
    async with ctx.services.db.read() as session:
        return JobResult(await pending_full_comments(session, aids=[aid]))


async def comment_full(ctx: JobContext) -> JobResult:
    """F-CM-2 P4 full mode: one `Budget` slice of the TIME walk per run; continues as a new
    job under the same dedup key with the cursor in the payload."""
    aid, bvid = _video_ref(ctx)
    if not ctx.services.accounts.logged_in:
        raise NotLoggedInError("comment_full", -101, "full comment mode needs a login")
    payload = ctx.job.payload
    part = int(payload.get("part") or 1)
    report = await comment_service(ctx).fetch_full(
        aid,
        offset=str(payload.get("offset") or ""),
        pages_done=int(payload.get("pages") or 0),
        part=part,
        priority=ctx.job.priority,
        budget=FULL_COMMENT_BUDGET,
    )
    if report is None:
        log.info("full comments %s skipped: unknown video", bvid)
        return JobResult()
    log.info("full comments %s: %s", bvid, report.summary())
    if report.next_offset is None:
        return JobResult()
    follow_up = full_comment_request(
        aid,
        bvid,
        sort_key=ctx.job.sort_key,
        offset=report.next_offset,
        pages=report.pages_done,
        part=part + 1,
    )
    return JobResult([follow_up])


def unless_excluded(handler: Handler) -> Handler:
    """F-FAV-7: a per-video job whose aid is in `sync_exclusion` finishes as a no-op."""

    async def run(ctx: JobContext) -> JobResult | None:
        aid, bvid = _video_ref(ctx)
        async with ctx.services.db.read() as session:
            excluded = await is_excluded(session, aid)
        if excluded:
            log.info("%s %s skipped: in sync exclusion list", ctx.job.type, bvid)
            return JobResult()
        return await handler(ctx)

    return run


def default_registry() -> JobRegistry:
    video = unless_excluded
    return JobRegistry(
        [
            JobSpec(JobType.RESCUE, video(rescue), Priority.RESCUE),
            JobSpec(JobType.FOLDER_SYNC, folder_sync, Priority.RESCUE),
            JobSpec(
                JobType.DOWNLOAD, video(download), Priority.DOWNLOAD, lease=timedelta(minutes=10)
            ),
            JobSpec(JobType.DANMAKU, video(danmaku), Priority.REFRESH),
            JobSpec(JobType.COMMENT, video(comment), Priority.REFRESH),
            JobSpec(JobType.META_REFRESH, video(meta_refresh), Priority.REFRESH),
            JobSpec(JobType.QUALITY_PROBE, video(quality_probe), Priority.REFRESH),
            JobSpec(JobType.DANMAKU_HISTORY, video(danmaku_history), Priority.BACKFILL),
            JobSpec(JobType.COMMENT_FULL, video(comment_full), Priority.BACKFILL),
        ]
    )
