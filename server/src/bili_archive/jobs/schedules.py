"""refresh_schedule rows: creation helpers and the next-run computation driven by heat decay."""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db.enums import Priority, RefreshTarget, RemoteStatus
from ..db.models import RefreshSchedule
from .policy import DORMANT_RECHECK, base_time, next_quality_probe
from .policy import refresh_interval as heat_interval
from .types import JobRequest, JobType

PERIODIC_TARGETS = (RefreshTarget.DANMAKU, RefreshTarget.COMMENT, RefreshTarget.META)
JOB_FOR_TARGET = {
    RefreshTarget.DANMAKU: JobType.DANMAKU,
    RefreshTarget.COMMENT: JobType.COMMENT,
    RefreshTarget.META: JobType.META_REFRESH,
    RefreshTarget.QUALITY: JobType.QUALITY_PROBE,
}
DEFAULT_POLICY = "default"
REVIEWING_POLICY = "reviewing"


async def ensure_refresh_schedules(session: AsyncSession, aid: int, now: datetime) -> None:
    """Create danmaku/comment/meta schedules for a video (first run due immediately)."""
    for target in PERIODIC_TARGETS:
        if await session.get(RefreshSchedule, (target, str(aid))) is None:
            session.add(RefreshSchedule(target_type=target, target_id=str(aid), next_run_at=now))


async def mark_refreshed(
    session: AsyncSession, target: RefreshTarget, aid: int, now: datetime
) -> None:
    """A successful full fetch: later runs of this schedule are P3 refreshes."""
    row = await session.get(RefreshSchedule, (target, str(aid)))
    if row is not None:
        row.last_ok_at = now


async def schedule_quality_probe(
    session: AsyncSession, aid: int, pubdate: datetime | None, now: datetime
) -> bool:
    """F-DL-11: called when playurl lists an allowed quality above the downloaded one."""
    first = None if pubdate is None else next_quality_probe(pubdate, now)
    if first is None:
        return False
    row = await session.get(RefreshSchedule, (RefreshTarget.QUALITY, str(aid)))
    if row is None:
        session.add(
            RefreshSchedule(
                target_type=RefreshTarget.QUALITY, target_id=str(aid), next_run_at=first
            )
        )
    else:
        row.next_run_at = first
    return True


async def due_schedules(session: AsyncSession, now: datetime, limit: int) -> list[RefreshSchedule]:
    """Up to `limit` `RefreshSchedule` rows due at `now`, earliest first."""
    query = (
        select(RefreshSchedule)
        .where(RefreshSchedule.next_run_at <= now)
        .order_by(RefreshSchedule.next_run_at)
        .limit(limit)
    )
    return list(await session.scalars(query))


@dataclass(frozen=True)
class VideoHeat:
    """Video facts that drive refresh intervals."""

    pubdate: datetime | None
    fav_time: datetime | None
    remote_status: RemoteStatus


def _streak(policy: str) -> int:
    name, _, count = policy.partition(":")
    return int(count) if name == REVIEWING_POLICY and count.isdigit() else -1


@dataclass(frozen=True)
class ScheduleDecision:
    """Result of `decide`: the job to enqueue (if any) and when the row runs next."""

    request: JobRequest | None
    next_run_at: datetime | None
    policy: str = DEFAULT_POLICY


def decide(row: RefreshSchedule, heat: VideoHeat | None, now: datetime) -> ScheduleDecision:
    """What to do with a due schedule row; next_run_at None = delete the row."""
    if heat is None:
        return ScheduleDecision(None, None)
    target = RefreshTarget(row.target_type)
    request = JobRequest(
        type=JOB_FOR_TARGET[target],
        target=row.target_id,
        priority=Priority.FIRST_FETCH if row.last_ok_at is None else Priority.REFRESH,
        payload={"aid": int(row.target_id)},
    )
    if target is RefreshTarget.QUALITY:
        if heat.pubdate is None:
            return ScheduleDecision(None, None)
        request = replace(request, priority=Priority.REFRESH)
        return ScheduleDecision(request, next_quality_probe(heat.pubdate, now))
    reference = base_time(heat.pubdate, heat.fav_time) or now
    policy = DEFAULT_POLICY
    streak = 0
    if target is RefreshTarget.META and heat.remote_status is RemoteStatus.REVIEWING:
        streak = _streak(row.interval_policy) + 1
        policy = f"{REVIEWING_POLICY}:{streak}"
    interval = heat_interval(target, max(now - reference, timedelta(0)), heat.remote_status, streak)
    if interval is None:
        return ScheduleDecision(None, now + DORMANT_RECHECK, policy)
    return ScheduleDecision(request, now + interval, policy)
