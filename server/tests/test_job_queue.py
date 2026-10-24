import asyncio
from datetime import timedelta

import pytest

from bili_archive.db import Database
from bili_archive.db.enums import JobStatus, Priority
from bili_archive.jobs.queue import LEASE_EXPIRED, JobQueue
from bili_archive.jobs.types import JobConflictError, JobRequest

from .job_fakes import FakeClock

LEASE = timedelta(minutes=5)
OWNER = "w1"


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def queue(db: Database, clock: FakeClock) -> JobQueue:
    return JobQueue(db, clock)


def req(target: str = "BV1", priority: int = Priority.RESCUE, **kw: object) -> JobRequest:
    return JobRequest(type=kw.pop("type", "rescue"), target=target, priority=priority, **kw)


async def claim_one(queue: JobQueue, owner: str = OWNER):
    jobs = await queue.claim(owner, LEASE)
    assert len(jobs) == 1
    return jobs[0]


async def test_dedup_returns_active_job_and_upgrades_it(queue: JobQueue) -> None:
    first, created = await queue.enqueue(req(priority=Priority.REFRESH, payload={"a": 1}))
    assert created
    again, created = await queue.enqueue(req(priority=Priority.FIRST_FETCH, payload={"b": 2}))
    assert not created and again.id == first.id
    assert again.priority == Priority.FIRST_FETCH
    assert again.payload == {"a": 1, "b": 2}
    lower, _ = await queue.enqueue(req(priority=Priority.BACKFILL))
    assert lower.priority == Priority.FIRST_FETCH
    other, created = await queue.enqueue(req(type="download", priority=Priority.DOWNLOAD))
    assert created and other.id != first.id


async def test_dedup_while_running_and_after_finish(queue: JobQueue) -> None:
    job, _ = await queue.enqueue(req())
    await claim_one(queue)
    same, created = await queue.enqueue(req(payload={"x": 1}))
    assert not created and same.id == job.id and same.payload == {}
    assert await queue.complete(job.id, OWNER)
    fresh, created = await queue.enqueue(req())
    assert created and fresh.id != job.id


async def test_claim_orders_by_priority_then_sort_key(queue: JobQueue, clock: FakeClock) -> None:
    await queue.enqueue(req("p3", Priority.REFRESH))
    await queue.enqueue(req("p0-normal", Priority.RESCUE))
    clock.advance(timedelta(seconds=1))
    await queue.enqueue(req("p0-dead", Priority.RESCUE, sort_key=-1))
    await queue.enqueue(req("p2", Priority.FIRST_FETCH))
    jobs = await queue.claim(OWNER, LEASE, limit=10)
    assert [j.target for j in jobs] == ["p0-dead", "p0-normal", "p2", "p3"]
    assert all(j.status is JobStatus.RUNNING and j.attempts == 1 for j in jobs)


async def test_claim_skips_future_jobs_and_filters(queue: JobQueue, clock: FakeClock) -> None:
    await queue.enqueue(req("later", run_at=clock.now() + timedelta(minutes=1)))
    await queue.enqueue(req("dl", Priority.DOWNLOAD, type="download"))
    assert await queue.claim(OWNER, LEASE, exclude_priorities=[Priority.DOWNLOAD]) == []
    assert await queue.claim(OWNER, LEASE, exclude_types=["download"]) == []
    assert [j.target for j in await queue.claim(OWNER, LEASE, priorities=[1])] == ["dl"]
    clock.advance(timedelta(minutes=1))
    assert [j.target for j in await queue.claim(OWNER, LEASE)] == ["later"]


async def test_retry_backoff_then_failed_queue(queue: JobQueue, clock: FakeClock) -> None:
    job, _ = await queue.enqueue(req())
    expected = [1, 5, 30, 120, 720]
    for minutes in expected:
        await claim_one(queue)
        failed = await queue.fail(job.id, OWNER, "boom")
        assert failed is not None and failed.status is JobStatus.QUEUED
        assert failed.next_run_at == clock.now() + timedelta(minutes=minutes)
        clock.advance(timedelta(minutes=minutes) - timedelta(seconds=1))
        assert await queue.claim(OWNER, LEASE) == []
        clock.advance(timedelta(seconds=1))
    await claim_one(queue)
    final = await queue.fail(job.id, OWNER, "boom again")
    assert final is not None
    assert final.status is JobStatus.FAILED and final.attempts == 6 and final.error == "boom again"


async def test_permanent_failure_skips_retries(queue: JobQueue) -> None:
    job, _ = await queue.enqueue(req())
    await claim_one(queue)
    failed = await queue.fail(job.id, OWNER, "gone", retryable=False)
    assert failed is not None and failed.status is JobStatus.FAILED


async def test_expired_lease_is_reclaimed(queue: JobQueue, clock: FakeClock) -> None:
    job, _ = await queue.enqueue(req())
    await claim_one(queue, "crashed")
    clock.advance(LEASE - timedelta(seconds=1))
    assert await queue.reclaim_expired() == []
    clock.advance(timedelta(seconds=2))
    [reclaimed] = await queue.reclaim_expired()
    assert reclaimed.status is JobStatus.QUEUED and reclaimed.lease_owner is None
    assert reclaimed.error == LEASE_EXPIRED and reclaimed.attempts == 1
    assert not await queue.complete(job.id, "crashed")
    taken = await claim_one(queue, "w2")
    assert taken.id == job.id and taken.attempts == 2


async def test_heartbeat_keeps_lease(queue: JobQueue, clock: FakeClock) -> None:
    job, _ = await queue.enqueue(req())
    await claim_one(queue)
    clock.advance(LEASE - timedelta(seconds=1))
    assert await queue.heartbeat(job.id, OWNER, LEASE)
    clock.advance(timedelta(seconds=2))
    assert await queue.reclaim_expired() == []
    assert not await queue.heartbeat(job.id, "intruder", LEASE)


async def test_crash_loop_ends_in_failed(queue: JobQueue) -> None:
    job, _ = await queue.enqueue(req())
    for _ in range(6):
        await claim_one(queue)
        await queue.reclaim_expired(all_running=True)
    final = await queue.get(job.id)
    assert final is not None and final.status is JobStatus.FAILED


async def test_defer_refunds_attempt(queue: JobQueue, clock: FakeClock) -> None:
    job, _ = await queue.enqueue(req())
    await claim_one(queue)
    until = clock.now() + timedelta(minutes=40)
    assert await queue.defer(job.id, OWNER, until, "circuit open")
    deferred = await queue.get(job.id)
    assert deferred is not None
    assert deferred.status is JobStatus.QUEUED and deferred.attempts == 0
    assert deferred.next_run_at == until


async def test_cancel_and_manual_retry(queue: JobQueue) -> None:
    job, _ = await queue.enqueue(req())
    await claim_one(queue)
    assert await queue.cancel(job.id)
    assert not await queue.cancel(job.id)
    assert not await queue.complete(job.id, OWNER)
    assert (await queue.get(job.id)).status is JobStatus.CANCELLED  # type: ignore[union-attr]
    retried = await queue.retry(job.id)
    assert retried is not None and retried.status is JobStatus.QUEUED and retried.attempts == 0
    assert await queue.retry(job.id) is None


async def test_manual_retry_resets_failed_job(queue: JobQueue) -> None:
    job, _ = await queue.enqueue(req())
    await claim_one(queue)
    await queue.fail(job.id, OWNER, "x", retryable=False)
    retried = await queue.retry(job.id)
    assert retried is not None and retried.error is None and retried.attempts == 0
    assert (await claim_one(queue)).id == job.id


async def test_manual_retry_conflicts_with_active_duplicate(queue: JobQueue) -> None:
    job, _ = await queue.enqueue(req())
    await queue.cancel(job.id)
    newer, _ = await queue.enqueue(req())
    with pytest.raises(JobConflictError) as info:
        await queue.retry(job.id)
    assert info.value.active_id == newer.id


async def test_complete_enqueues_follow_ups(queue: JobQueue) -> None:
    job, _ = await queue.enqueue(req())
    await claim_one(queue)
    follow = req(type="download", priority=Priority.DOWNLOAD)
    assert await queue.complete(job.id, OWNER, [follow])
    [download] = await queue.list(statuses=[JobStatus.QUEUED])
    assert download.type == "download"


async def test_counts_and_list(queue: JobQueue) -> None:
    await queue.enqueue(req("a"))
    await queue.enqueue(req("b", Priority.REFRESH))
    await claim_one(queue)
    assert await queue.counts() == {0: {"running": 1}, 3: {"queued": 1}}
    assert [j.target for j in await queue.list(priority=Priority.REFRESH)] == ["b"]


async def test_concurrent_claims_never_share_a_job(db: Database, clock: FakeClock) -> None:
    for i in range(20):
        await JobQueue(db, clock).enqueue(req(f"BV{i}"))
    other = Database(db.path)
    try:
        queues = [JobQueue(db, clock), JobQueue(other, clock)] * 4
        batches = await asyncio.gather(
            *(q.claim(f"w{n}", LEASE, limit=3) for n, q in enumerate(queues))
        )
    finally:
        await other.dispose()
    claimed = [job.id for batch in batches for job in batch]
    assert len(claimed) == len(set(claimed)) == 20
