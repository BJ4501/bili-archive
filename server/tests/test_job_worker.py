import asyncio
from collections.abc import AsyncIterator
from datetime import timedelta
from pathlib import Path

import pytest

from bili_archive.bili.circuit import CircuitBreaker
from bili_archive.bili.errors import CircuitOpenError
from bili_archive.db import Database
from bili_archive.db.enums import JobStatus, Priority
from bili_archive.jobs.gates import DiskGuard, DiskUsage, Gates, PauseReason, disk_low
from bili_archive.jobs.queue import JobQueue
from bili_archive.jobs.registry import JobContext, JobRegistry, JobResult, JobSpec
from bili_archive.jobs.types import DeferJob, JobRequest, PermanentJobError
from bili_archive.runtime.worker import Worker

from .job_fakes import FakeClock, Runtime

GiB = 1024**3


class Recorder:
    def __init__(self) -> None:
        self.calls: list[str] = []
        self.release = asyncio.Event()
        self.block = False
        self.error: BaseException | None = None

    async def __call__(self, ctx: JobContext) -> JobResult | None:
        self.calls.append(ctx.job.target)
        if self.block:
            await self.release.wait()
        if self.error is not None:
            raise self.error
        return None


class Env:
    def __init__(self, db: Database, tmp_path: Path) -> None:
        self.db = db
        self.clock = FakeClock()
        self.queue = JobQueue(db, self.clock)
        self.runtime = Runtime(download_interval="10m", download_concurrency=1)
        self.breaker = CircuitBreaker(clock=self.clock.timestamp, rng=lambda: 0.0)
        self.logged_in = True
        self.disk = DiskUsage(1000 * GiB, 500 * GiB)
        self.handler = Recorder()
        self.registry = JobRegistry(
            JobSpec(t, self.handler, Priority.REFRESH, uses_api=t != "local") for t in TYPES
        )
        self.gates = Gates(
            tz="Asia/Shanghai",
            breaker=self.breaker,
            logged_in=lambda: self.logged_in,
            disk=DiskGuard(tmp_path, lambda _: self.disk),
        )
        self.worker = self.make_worker()

    def make_worker(self, owner: str = "w1") -> Worker:
        return Worker(
            self.queue,
            self.registry,
            db=self.db,
            clock=self.clock,
            gates=self.gates,
            runtime=self.runtime,
            owner=owner,
        )

    async def add(self, target: str, priority: int, job_type: str | None = None) -> int:
        job_type = job_type or ("download" if priority == Priority.DOWNLOAD else "meta_refresh")
        job, _ = await self.queue.enqueue(JobRequest(job_type, target, priority))
        return job.id

    async def run(self) -> list[str]:
        started = await self.worker.tick()
        await self.worker.wait_idle()
        return [j.target for j in started]


TYPES = ["download", "meta_refresh", "rescue", "local"]


@pytest.fixture
async def env(db: Database, tmp_path: Path) -> AsyncIterator[Env]:
    environment = Env(db, tmp_path)
    await environment.worker.start()
    yield environment
    await environment.worker.shutdown()


async def status_of(env: Env, job_id: int) -> JobStatus:
    job = await env.queue.get(job_id)
    assert job is not None
    return job.status


async def test_runs_by_priority(env: Env) -> None:
    env.worker.general_slots = 1
    await env.add("p3", Priority.REFRESH)
    await env.add("p0", Priority.RESCUE, "rescue")
    assert await env.run() == ["p0"]
    assert await env.run() == ["p3"]


async def test_download_interval_spaces_p1_starts(env: Env) -> None:
    for name in ("dl1", "dl2"):
        await env.add(name, Priority.DOWNLOAD)
    assert await env.run() == ["dl1"]
    env.clock.advance(timedelta(minutes=9, seconds=59))
    assert await env.run() == []
    env.clock.advance(timedelta(seconds=1))
    assert await env.run() == ["dl2"]


async def test_download_interval_survives_restart(env: Env) -> None:
    await env.add("dl1", Priority.DOWNLOAD)
    await env.add("dl2", Priority.DOWNLOAD)
    assert await env.run() == ["dl1"]
    restarted = env.make_worker("w2")
    await restarted.start()
    assert restarted.last_download_start == env.clock.now()
    assert await restarted.tick() == []


async def test_zero_interval_uses_concurrency(env: Env) -> None:
    env.runtime.set(download_interval=timedelta(0), download_concurrency=2)
    env.handler.block = True
    for name in ("dl1", "dl2", "dl3"):
        await env.add(name, Priority.DOWNLOAD)
    started = await env.worker.tick()
    assert [j.target for j in started] == ["dl1", "dl2"]
    assert await env.worker.tick() == []
    env.handler.release.set()
    await env.worker.wait_idle()
    assert await env.run() == ["dl3"]


async def test_p1_serial_by_default(env: Env) -> None:
    env.runtime.set(download_interval=timedelta(0))
    env.handler.block = True
    await env.add("dl1", Priority.DOWNLOAD)
    await env.add("dl2", Priority.DOWNLOAD)
    assert [j.target for j in await env.worker.tick()] == ["dl1"]
    assert await env.worker.tick() == []
    env.handler.release.set()


async def test_quiet_hours_only_pause_p1(env: Env) -> None:
    env.runtime.set(quiet_hours="11:00-13:00")  # clock is 12:00 Asia/Shanghai
    await env.add("dl", Priority.DOWNLOAD)
    await env.add("meta", Priority.REFRESH)
    assert await env.run() == ["meta"]
    assert env.worker.pause.reasons() == [PauseReason.QUIET_HOURS]
    env.clock.advance(timedelta(hours=1))
    assert await env.run() == ["dl"]


async def test_circuit_open_pauses_api_jobs(env: Env) -> None:
    await env.add("dl", Priority.DOWNLOAD)
    await env.add("meta", Priority.REFRESH)
    await env.add("offline", Priority.REFRESH, "local")
    env.breaker.trip("code -352")
    assert await env.run() == ["offline"]
    assert PauseReason.CIRCUIT_OPEN in env.worker.pause.reasons()
    env.clock.advance(timedelta(minutes=30))
    assert sorted(await env.run()) == ["dl", "meta"]


async def test_logged_out_pauses_only_p1(env: Env) -> None:
    env.logged_in = False
    await env.add("dl", Priority.DOWNLOAD)
    await env.add("meta", Priority.REFRESH)
    assert await env.run() == ["meta"]
    assert env.worker.pause.reasons() == [PauseReason.LOGGED_OUT]
    env.logged_in = True
    assert await env.run() == ["dl"]


async def test_low_disk_pauses_p1(env: Env) -> None:
    env.disk = DiskUsage(1000 * GiB, 60 * GiB)
    await env.add("dl", Priority.DOWNLOAD)
    assert await env.run() == []
    assert env.worker.pause.reasons() == [PauseReason.DISK_LOW]
    env.disk = DiskUsage(1000 * GiB, 120 * GiB)
    assert await env.run() == ["dl"]


def test_disk_thresholds() -> None:
    assert disk_low(DiskUsage(1000 * GiB, 99 * GiB))
    assert disk_low(DiskUsage(200 * GiB, 49 * GiB))
    assert not disk_low(DiskUsage(1000 * GiB, 100 * GiB))


async def test_failure_backs_off(env: Env) -> None:
    env.handler.error = RuntimeError("cdn reset")
    job_id = await env.add("meta", Priority.REFRESH)
    await env.run()
    job = await env.queue.get(job_id)
    assert job is not None and job.status is JobStatus.QUEUED and job.attempts == 1
    assert job.next_run_at == env.clock.now() + timedelta(minutes=1)
    assert job.error == "RuntimeError: cdn reset"


async def test_permanent_error_fails(env: Env) -> None:
    env.handler.error = PermanentJobError("unsalvageable")
    job_id = await env.add("meta", Priority.REFRESH)
    await env.run()
    assert await status_of(env, job_id) is JobStatus.FAILED


@pytest.mark.parametrize("kind", ["defer", "circuit"])
async def test_defer_does_not_spend_retry(env: Env, kind: str) -> None:
    until = env.clock.now() + timedelta(minutes=45)
    env.handler.error = (
        DeferJob(until, "later") if kind == "defer" else CircuitOpenError(until.timestamp(), "x")
    )
    job_id = await env.add("meta", Priority.REFRESH)
    await env.run()
    job = await env.queue.get(job_id)
    assert job is not None and job.attempts == 0 and job.next_run_at == until


async def test_cancel_running_job(env: Env) -> None:
    env.handler.block = True
    job_id = await env.add("meta", Priority.REFRESH)
    await env.worker.tick()
    await asyncio.sleep(0)
    assert await env.worker.cancel(job_id)
    await env.worker.wait_idle()
    assert await status_of(env, job_id) is JobStatus.CANCELLED


async def test_heartbeat_stops_job_cancelled_elsewhere(env: Env) -> None:
    env.handler.block = True
    job_id = await env.add("meta", Priority.REFRESH)
    await env.worker.tick()
    await asyncio.sleep(0)
    await env.queue.cancel(job_id)
    env.clock.advance(timedelta(minutes=2))
    await asyncio.wait_for(env.worker.wait_idle(), 2)
    assert await status_of(env, job_id) is JobStatus.CANCELLED


async def test_heartbeat_extends_lease(env: Env) -> None:
    env.handler.block = True
    job_id = await env.add("meta", Priority.REFRESH)
    await env.worker.tick()
    await asyncio.sleep(0)
    for _ in range(4):
        env.clock.advance(timedelta(minutes=2))
        for _ in range(5):
            await asyncio.sleep(0)
    assert await env.queue.reclaim_expired() == []
    env.handler.release.set()
    await env.worker.wait_idle()
    assert await status_of(env, job_id) is JobStatus.SUCCEEDED


async def test_shutdown_requeues_running_jobs(env: Env) -> None:
    env.handler.block = True
    job_id = await env.add("meta", Priority.REFRESH)
    await env.worker.tick()
    await asyncio.sleep(0)
    await env.worker.shutdown()
    job = await env.queue.get(job_id)
    assert job is not None and job.status is JobStatus.QUEUED and job.attempts == 0


async def test_unknown_type_fails(env: Env) -> None:
    job_id = await env.add("x", Priority.REFRESH, "mystery")
    await env.run()
    assert await status_of(env, job_id) is JobStatus.FAILED


async def test_start_recovers_interrupted_jobs(env: Env) -> None:
    job_id = await env.add("meta", Priority.REFRESH)
    await env.queue.claim("dead-process", timedelta(hours=1))
    fresh = env.make_worker("w2")
    await fresh.start()
    assert await status_of(env, job_id) is JobStatus.QUEUED


async def test_outcomes_track_failure_streak(env: Env) -> None:
    outcomes = env.worker.outcomes
    env.handler.error = RuntimeError("cdn reset")
    for target in ("a", "b"):
        await env.add(target, Priority.REFRESH)
    await env.run()
    assert outcomes.failure_streak() == (2, "RuntimeError: cdn reset")
    env.handler.error = DeferJob(env.clock.now() + timedelta(hours=1), "later")
    await env.add("c", Priority.REFRESH)
    await env.run()
    assert outcomes.streak == 2
    env.handler.error = None
    await env.add("d", Priority.REFRESH)
    await env.run()
    assert outcomes.streak == 0
    assert outcomes.snapshot()["by_type"] == {
        "meta_refresh": {"deferred": 1, "failed": 2, "succeeded": 1}
    }
