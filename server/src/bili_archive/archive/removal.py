"""Manual video removal (PRD §5.1 `DELETE /api/videos/{bvid}`)."""

from __future__ import annotations

import shutil
from dataclasses import dataclass

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..db.enums import ACTIVE_JOB_STATUSES, JobStatus
from ..db.models import (
    Comment,
    Danmaku,
    Job,
    MediaTrack,
    Page,
    RefreshSchedule,
    StatSnapshot,
    Video,
    VideoRevision,
)
from ..jobs.types import JobType
from .exclusions import exclude
from .storage import Storage

VIDEO_COMMENT_TYPE = 1


@dataclass(frozen=True)
class Removal:
    aid: int
    cancelled_jobs: int


async def delete_video(session: AsyncSession, video: Video) -> Removal:
    """F-FAV-7: record the aid in `sync_exclusion`, cancel its active jobs and drop the
    video's rows; favourite items are folder state."""
    aid = video.aid
    await exclude(session, video)
    cids = select(Page.cid).where(Page.aid == aid).scalar_subquery()
    cancelled = await session.execute(
        update(Job)
        .where(
            Job.target == str(aid),
            Job.type != JobType.FOLDER_SYNC,
            Job.status.in_(ACTIVE_JOB_STATUSES),
        )
        .values(status=JobStatus.CANCELLED, lease_owner=None, lease_expires_at=None)
    )
    for statement in (
        delete(Danmaku).where(Danmaku.cid.in_(cids)),
        delete(MediaTrack).where(MediaTrack.cid.in_(cids)),
        delete(Page).where(Page.aid == aid),
        delete(VideoRevision).where(VideoRevision.aid == aid),
        delete(StatSnapshot).where(StatSnapshot.aid == aid),
        delete(Comment).where(Comment.type == VIDEO_COMMENT_TYPE, Comment.oid == aid),
        delete(RefreshSchedule).where(RefreshSchedule.target_id == str(aid)),
        delete(Video).where(Video.aid == aid),
    ):
        await session.execute(statement)
    return Removal(aid, cancelled.rowcount)


def delete_video_files(storage: Storage, bvid: str) -> None:
    shutil.rmtree(storage.video_dir(bvid), ignore_errors=True)
    for cached in storage.cover_cache_dir.glob(f"{bvid}_*.jpg"):
        cached.unlink(missing_ok=True)
