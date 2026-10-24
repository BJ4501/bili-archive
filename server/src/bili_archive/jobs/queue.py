"""DB-backed job queue (F-JOB-6): dedup, priority, leases, F-DL-8 retry backoff."""

from __future__ import annotations

from collections.abc import Collection, Sequence
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, Select, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import Database
from ..db.enums import ACTIVE_JOB_STATUSES, JobStatus
from ..db.models import Job
from .clock import Clock
from .policy import retry_delay
from .types import JobConflictError, JobRequest, JobView

LEASE_EXPIRED = "lease expired"
MAX_ERROR_LENGTH = 4000


def view(job: Job) -> JobView:
    """Immutable `JobView` of a `Job` row, detached from the session."""
    return JobView(
        id=job.id,
        type=job.type,
        target=job.target,
        dedup_key=job.dedup_key,
        priority=job.priority,
        sort_key=job.sort_key,
        payload=dict(job.payload_json or {}),
        status=job.status,
        attempts=job.attempts,
        next_run_at=job.next_run_at,
        lease_owner=job.lease_owner,
        lease_expires_at=job.lease_expires_at,
        error=job.error,
        created_at=job.created_at,
    )


async def _active(session: AsyncSession, dedup_key: str) -> Job | None:
    return await session.scalar(
        select(Job).where(Job.dedup_key == dedup_key, Job.status.in_(ACTIVE_JOB_STATUSES))
    )


def _owned(job_id: int, owner: str) -> list[ColumnElement[bool]]:
    return [Job.id == job_id, Job.status == JobStatus.RUNNING, Job.lease_owner == owner]


class JobQueue:
    """Enqueue, claim, heartbeat and settle jobs stored as `Job` rows; all times come from
    the injected `Clock`."""

    def __init__(self, db: Database, clock: Clock) -> None:
        self.db = db
        self.clock = clock

    async def enqueue(self, request: JobRequest) -> tuple[JobView, bool]:
        """Returns (job, created). An existing active job with the same dedup key is reused;
        if still queued it is upgraded to the higher priority / earlier run time and the
        payloads are merged."""
        async with self.db.write() as session:
            return await self.enqueue_in(session, request)

    async def enqueue_in(self, session: AsyncSession, request: JobRequest) -> tuple[JobView, bool]:
        """`enqueue` inside the caller's `Database.write` session. The active-job lookup is
        the dedup fast path; the partial unique index on `Job` is what finally enforces one
        active job per dedup key."""
        now = self.clock.now()
        run_at = request.run_at or now
        existing = await _active(session, request.key)
        if existing is not None:
            if existing.status is JobStatus.QUEUED:
                existing.priority = min(existing.priority, request.priority)
                existing.sort_key = min(existing.sort_key, request.sort_key)
                existing.next_run_at = min(existing.next_run_at, run_at)
                existing.payload_json = {**(existing.payload_json or {}), **request.payload}
                await session.flush()
            return view(existing), False
        job = Job(
            type=request.type,
            target=request.target,
            dedup_key=request.key,
            priority=request.priority,
            sort_key=request.sort_key,
            payload_json=dict(request.payload),
            status=JobStatus.QUEUED,
            attempts=0,
            next_run_at=run_at,
            created_at=now,
        )
        session.add(job)
        await session.flush()
        return view(job), True

    async def claim(
        self,
        owner: str,
        lease: timedelta,
        *,
        limit: int = 1,
        priorities: Collection[int] | None = None,
        exclude_priorities: Collection[int] = (),
        exclude_types: Collection[str] = (),
    ) -> list[JobView]:
        """Lease up to `limit` due queued jobs to `owner`, ordered by priority, sort key, run
        time and id; each claimed job becomes running and spends one attempt.

        Exclusivity invariant: the SELECT of candidates and the UPDATE to running happen in
        the same `Database.write` transaction. Its `BEGIN IMMEDIATE` serialises all writers,
        so two concurrent claims can never lease the same job. There is no separate lock or
        compare-and-set on the row; do not split the select into a `Database.read` session.
        """
        if limit <= 0:
            return []
        now = self.clock.now()
        query = select(Job).where(Job.status == JobStatus.QUEUED, Job.next_run_at <= now)
        if priorities is not None:
            query = query.where(Job.priority.in_(list(priorities)))
        if exclude_priorities:
            query = query.where(Job.priority.not_in(list(exclude_priorities)))
        if exclude_types:
            query = query.where(Job.type.not_in(list(exclude_types)))
        query = query.order_by(Job.priority, Job.sort_key, Job.next_run_at, Job.id).limit(limit)
        async with self.db.write() as session:
            jobs = list(await session.scalars(query))
            for job in jobs:
                job.status = JobStatus.RUNNING
                job.attempts += 1
                job.lease_owner = owner
                job.lease_expires_at = now + lease
            await session.flush()
            return [view(job) for job in jobs]

    async def heartbeat(self, job_id: int, owner: str, lease: timedelta) -> bool:
        """Extend the lease; False if the job is no longer ours (cancelled or reclaimed)."""
        async with self.db.write() as session:
            result = await session.execute(
                update(Job)
                .where(*_owned(job_id, owner))
                .values(lease_expires_at=self.clock.now() + lease)
            )
            return result.rowcount == 1

    async def complete(
        self, job_id: int, owner: str, follow_ups: Sequence[JobRequest] = ()
    ) -> bool:
        """Mark succeeded and enqueue follow-up jobs in the same transaction."""
        async with self.db.write() as session:
            result = await session.execute(
                update(Job)
                .where(*_owned(job_id, owner))
                .values(
                    status=JobStatus.SUCCEEDED, lease_owner=None, lease_expires_at=None, error=None
                )
            )
            if result.rowcount != 1:
                return False
            for request in follow_ups:
                await self.enqueue_in(session, request)
            return True

    async def fail(
        self, job_id: int, owner: str, error: str, *, retryable: bool = True
    ) -> JobView | None:
        async with self.db.write() as session:
            job = await session.scalar(select(Job).where(*_owned(job_id, owner)))
            if job is None:
                return None
            self._apply_failure(job, error, retryable)
            await session.flush()
            return view(job)

    async def defer(self, job_id: int, owner: str, until: datetime, reason: str = "") -> bool:
        """Requeue without spending a retry (paused by circuit/login/disk/shutdown)."""
        async with self.db.write() as session:
            job = await session.scalar(select(Job).where(*_owned(job_id, owner)))
            if job is None:
                return False
            job.status = JobStatus.QUEUED
            job.attempts = max(0, job.attempts - 1)
            job.next_run_at = until
            job.lease_owner = job.lease_expires_at = None
            job.error = reason or job.error
            return True

    def _apply_failure(self, job: Job, error: str, retryable: bool) -> None:
        delay = retry_delay(job.attempts) if retryable else None
        job.error = error[:MAX_ERROR_LENGTH]
        job.lease_owner = job.lease_expires_at = None
        if delay is None:
            job.status = JobStatus.FAILED
        else:
            job.status = JobStatus.QUEUED
            job.next_run_at = self.clock.now() + delay

    async def reclaim_expired(self, *, all_running: bool = False) -> list[JobView]:
        """Recover jobs whose lease expired (crashed worker); `all_running` at process start.
        The interrupted run counts as an attempt and is retried right away while
        attempts remain."""
        now = self.clock.now()
        query = select(Job).where(Job.status == JobStatus.RUNNING)
        if not all_running:
            query = query.where(Job.lease_expires_at < now)
        async with self.db.write() as session:
            jobs = list(await session.scalars(query))
            for job in jobs:
                self._apply_failure(job, LEASE_EXPIRED, retryable=True)
                if job.status is JobStatus.QUEUED:
                    job.next_run_at = now
            await session.flush()
            return [view(job) for job in jobs]

    async def cancel(self, job_id: int) -> bool:
        async with self.db.write() as session:
            result = await session.execute(
                update(Job)
                .where(Job.id == job_id, Job.status.in_(ACTIVE_JOB_STATUSES))
                .values(status=JobStatus.CANCELLED, lease_owner=None, lease_expires_at=None)
            )
            return result.rowcount == 1

    async def retry(self, job_id: int) -> JobView | None:
        """Manual retry of a failed/cancelled job (F-DL-8, F-WEB-6): fresh retry budget."""
        async with self.db.write() as session:
            job = await session.get(Job, job_id)
            if job is None or job.status in ACTIVE_JOB_STATUSES:
                return None
            if job.status is JobStatus.SUCCEEDED:
                return None
            active = await _active(session, job.dedup_key)
            if active is not None:
                raise JobConflictError(job.dedup_key, active.id)
            job.status = JobStatus.QUEUED
            job.attempts = 0
            job.error = None
            job.next_run_at = self.clock.now()
            await session.flush()
            return view(job)

    async def get(self, job_id: int) -> JobView | None:
        async with self.db.read() as session:
            job = await session.get(Job, job_id)
            return None if job is None else view(job)

    @staticmethod
    def _filtered(
        query: Select[Any],
        statuses: Sequence[JobStatus] | None,
        priority: int | None,
        job_type: str | None,
    ) -> Select[Any]:
        if statuses:
            query = query.where(Job.status.in_(list(statuses)))
        if priority is not None:
            query = query.where(Job.priority == priority)
        if job_type:
            query = query.where(Job.type == job_type)
        return query

    async def list(
        self,
        *,
        statuses: Sequence[JobStatus] | None = None,
        priority: int | None = None,
        job_type: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[JobView]:
        query = self._filtered(select(Job), statuses, priority, job_type)
        query = query.order_by(Job.priority, Job.sort_key, Job.next_run_at, Job.id)
        async with self.db.read() as session:
            jobs = await session.scalars(query.limit(limit).offset(offset))
            return [view(job) for job in jobs]

    async def count(
        self,
        *,
        statuses: Sequence[JobStatus] | None = None,
        priority: int | None = None,
        job_type: str | None = None,
    ) -> int:
        query = self._filtered(select(func.count(Job.id)), statuses, priority, job_type)
        async with self.db.read() as session:
            return int(await session.scalar(query) or 0)

    async def counts(self) -> dict[int, dict[str, int]]:
        query = select(Job.priority, Job.status, func.count()).group_by(Job.priority, Job.status)
        result: dict[int, dict[str, int]] = {}
        async with self.db.read() as session:
            for priority, status, count in await session.execute(query):
                result.setdefault(priority, {})[JobStatus(status).value] = count
        return result

    async def next_due_at(self, exclude_priorities: Collection[int] = ()) -> datetime | None:
        query = select(func.min(Job.next_run_at)).where(Job.status == JobStatus.QUEUED)
        if exclude_priorities:
            query = query.where(Job.priority.not_in(list(exclude_priorities)))
        async with self.db.read() as session:
            return await session.scalar(query)
