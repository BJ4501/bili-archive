"""Worker loop: claims jobs by priority in two lanes — P1 downloads (DOWNLOAD_CONCURRENCY,
DOWNLOAD_INTERVAL, quiet hours, login, disk; F-JOB-3) and everything else — and pauses API
jobs while the circuit breaker is open (F-JOB-5)."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import socket
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from ..bili.errors import CircuitOpenError, NotLoggedInError, RiskControlError
from ..config import RuntimeSettings
from ..db import Database
from ..db.enums import Priority
from ..jobs.clock import Clock
from ..jobs.gates import Gates, PauseState
from ..jobs.outcomes import JobOutcome, JobOutcomes
from ..jobs.queue import JobQueue
from ..jobs.registry import JobContext, JobRegistry, JobResult, JobSpec, UnknownJobTypeError
from ..jobs.types import DeferJob, JobView, PermanentJobError
from ..settings_store import get_value, put_value

log = logging.getLogger(__name__)

RuntimeProvider = Callable[[], Awaitable[RuntimeSettings]]

LAST_DOWNLOAD_KEY = "jobs.last_download_started_at"
LOGIN_RETRY = timedelta(minutes=30)
RISK_RETRY = timedelta(minutes=30)
RECLAIM_EVERY = timedelta(minutes=1)
MAX_IDLE = 30.0


def default_owner() -> str:
    return f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"


@dataclass
class Running:
    job: JobView
    task: asyncio.Task[None]

    @property
    def is_download(self) -> bool:
        return self.job.priority == Priority.DOWNLOAD


class Worker:
    def __init__(
        self,
        queue: JobQueue,
        registry: JobRegistry,
        *,
        db: Database,
        clock: Clock,
        gates: Gates,
        runtime: RuntimeProvider,
        services: Any = None,
        owner: str | None = None,
        general_slots: int = 2,
        outcomes: JobOutcomes | None = None,
    ) -> None:
        self.queue = queue
        self.registry = registry
        self.db = db
        self.clock = clock
        self.gates = gates
        self.runtime = runtime
        self.services = services
        self.owner = owner or default_owner()
        self.general_slots = general_slots
        self.outcomes = outcomes or JobOutcomes()
        self.pause = PauseState()
        self.last_download_start: datetime | None = None
        self._running: dict[int, Running] = {}
        self._wake = asyncio.Event()
        self._stopping = False
        self._next_reclaim: datetime | None = None

    async def start(self) -> None:
        async with self.db.read() as session:
            raw = await get_value(session, LAST_DOWNLOAD_KEY)
        self.last_download_start = datetime.fromisoformat(raw) if raw else None
        recovered = await self.queue.reclaim_expired(all_running=True)
        if recovered:
            log.info("recovered %d interrupted jobs", len(recovered))

    def wake(self) -> None:
        self._wake.set()

    @property
    def running(self) -> list[JobView]:
        return [r.job for r in self._running.values()]

    def _free(self, download: bool, capacity: int) -> int:
        busy = sum(1 for r in self._running.values() if r.is_download == download)
        return max(0, capacity - busy)

    def next_download_at(self, interval: timedelta) -> datetime | None:
        if self.last_download_start is None or not interval:
            return None
        return self.last_download_start + interval

    async def tick(self) -> list[JobView]:
        """Claim and start whatever may run now; returns the started jobs."""
        now = self.clock.now()
        if self._next_reclaim is None or now >= self._next_reclaim:
            self._next_reclaim = now + RECLAIM_EVERY
            for job in await self.queue.reclaim_expired():
                log.warning("job %s lease expired; status now %s", job.id, job.status)
        runtime = await self.runtime()
        self.pause = self.gates.evaluate(now, runtime.quiet_hours)
        exclude_types = self.registry.api_types() if self.pause.api_paused else []
        lease = self.registry.max_lease()
        started = await self.queue.claim(
            self.owner,
            lease,
            limit=self._free(False, self.general_slots),
            exclude_priorities=[Priority.DOWNLOAD],
            exclude_types=exclude_types,
        )
        started += await self._claim_downloads(now, runtime, lease, exclude_types)
        for job in started:
            self._launch(job)
        return started

    async def _claim_downloads(
        self, now: datetime, runtime: RuntimeSettings, lease: timedelta, exclude: list[str]
    ) -> list[JobView]:
        if self.pause.download_reasons:
            return []
        free = self._free(True, runtime.download_concurrency)
        due = self.next_download_at(runtime.download_interval)
        if free == 0 or (due is not None and now < due):
            return []
        limit = free if not runtime.download_interval else 1
        jobs = await self.queue.claim(
            self.owner, lease, limit=limit, priorities=[Priority.DOWNLOAD], exclude_types=exclude
        )
        if jobs:
            self.last_download_start = now
            async with self.db.write() as session:
                await put_value(session, LAST_DOWNLOAD_KEY, now.isoformat())
        return jobs

    def _launch(self, job: JobView) -> None:
        task = asyncio.create_task(self._run(job), name=f"job-{job.id}-{job.type}")
        self._running[job.id] = Running(job, task)
        task.add_done_callback(lambda _: self._finished(job))

    async def _run(self, job: JobView) -> None:
        try:
            spec = self.registry.get(job.type)
        except UnknownJobTypeError:
            await self.queue.fail(
                job.id, self.owner, f"unknown job type {job.type}", retryable=False
            )
            return
        beat = asyncio.create_task(self._heartbeat(job, spec))
        try:
            await self._execute(job, spec)
        finally:
            beat.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await beat

    def _finished(self, job: JobView) -> None:
        self._running.pop(job.id, None)
        self._wake.set()

    async def _heartbeat(self, job: JobView, spec: JobSpec) -> None:
        while True:
            await self.clock.sleep(spec.lease.total_seconds() / 3)
            if not await self.queue.heartbeat(job.id, self.owner, spec.lease):
                log.info("job %s no longer leased to us; stopping it", job.id)
                if running := self._running.get(job.id):
                    running.task.cancel()
                return

    async def _execute(self, job: JobView, spec: JobSpec) -> None:
        ctx = JobContext(
            job=job,
            clock=self.clock,
            services=self.services,
            heartbeat=lambda: self.queue.heartbeat(job.id, self.owner, spec.lease),
        )
        try:
            result = await spec.handler(ctx) or JobResult()
        except asyncio.CancelledError:
            await asyncio.shield(self._defer(job, self.clock.now(), "interrupted"))
            raise
        except DeferJob as exc:
            await self._defer(job, exc.until, exc.reason)
        except CircuitOpenError as exc:
            await self._defer(job, datetime.fromtimestamp(exc.retry_at, UTC), str(exc))
        except RiskControlError as exc:
            await self._defer(job, self._risk_resume(), str(exc))
        except NotLoggedInError as exc:
            await self._defer(job, self.clock.now() + LOGIN_RETRY, str(exc))
        except PermanentJobError as exc:
            log.warning("job %s %s failed permanently: %s", job.id, job.type, exc)
            await self._fail(job, str(exc), retryable=False)
        except Exception as exc:
            log.warning("job %s %s failed: %r", job.id, job.type, exc)
            await self._fail(job, f"{type(exc).__name__}: {exc}", retryable=True)
        else:
            await self.queue.complete(job.id, self.owner, result.follow_ups)
            self.outcomes.record(job.type, JobOutcome.SUCCEEDED)

    async def _fail(self, job: JobView, error: str, *, retryable: bool) -> None:
        await self.queue.fail(job.id, self.owner, error, retryable=retryable)
        self.outcomes.record(job.type, JobOutcome.FAILED, error)

    def _risk_resume(self) -> datetime:
        paused = self.gates.breaker.paused_for() if self.gates.breaker else 0.0
        if paused:
            return self.clock.now() + timedelta(seconds=paused)
        return self.clock.now() + RISK_RETRY

    async def _defer(self, job: JobView, until: datetime, reason: str) -> None:
        log.info("job %s deferred until %s: %s", job.id, until.isoformat(), reason)
        await self.queue.defer(job.id, self.owner, until, reason)
        self.outcomes.record(job.type, JobOutcome.DEFERRED)

    async def cancel(self, job_id: int) -> bool:
        cancelled = await self.queue.cancel(job_id)
        if running := self._running.get(job_id):
            running.task.cancel()
        return cancelled

    async def wait_idle(self) -> None:
        while self._running:
            await asyncio.gather(
                *(r.task for r in list(self._running.values())), return_exceptions=True
            )

    async def run_forever(self) -> None:
        while not self._stopping:
            try:
                await self.tick()
            except Exception:
                log.exception("worker tick failed")
            await self._idle(MAX_IDLE)

    async def _idle(self, seconds: float) -> None:
        waiters = {
            asyncio.create_task(self._wake.wait()),
            asyncio.create_task(self.clock.sleep(seconds)),
        }
        try:
            await asyncio.wait(waiters, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for waiter in waiters:
                waiter.cancel()
            self._wake.clear()

    async def shutdown(self) -> None:
        self._stopping = True
        self._wake.set()
        for running in list(self._running.values()):
            running.task.cancel()
        await self.wait_idle()

    def status(self) -> dict[str, Any]:
        return {
            "owner": self.owner,
            "running": [{"id": j.id, "type": j.type, "priority": j.priority} for j in self.running],
            "paused": self.pause.reasons(),
            "circuit_retry_in": self.pause.api_paused_for,
            "last_download_start": self.last_download_start,
        }
