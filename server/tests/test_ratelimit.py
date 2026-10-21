import asyncio
import time

import pytest

from bili_archive.bili.ratelimit import RateLimiter, TokenBucket


def test_token_bucket_refill_and_wait() -> None:
    bucket = TokenBucket(rate=0.5, capacity=1, now=0.0)
    assert bucket.wait_time(0.0) == 0
    bucket.take(0.0)
    assert bucket.wait_time(0.0) == pytest.approx(2.0)
    assert bucket.wait_time(1.0) == pytest.approx(1.0)
    assert bucket.wait_time(2.0) == 0
    assert bucket.wait_time(100.0) == 0
    bucket.take(100.0)
    assert bucket.tokens == pytest.approx(0.0)


def test_token_bucket_rejects_non_positive_rate() -> None:
    with pytest.raises(ValueError):
        TokenBucket(rate=0, capacity=1, now=0.0)


async def test_limiter_spaces_requests() -> None:
    limiter = RateLimiter(20.0)
    start = time.monotonic()
    for _ in range(5):
        await limiter.acquire()
    assert time.monotonic() - start == pytest.approx(0.2, abs=0.08)


async def test_limiter_serves_higher_priority_first() -> None:
    limiter = RateLimiter(20.0)
    await limiter.acquire()
    order: list[int] = []

    async def worker(priority: int) -> None:
        await limiter.acquire(priority)
        order.append(priority)

    tasks = [asyncio.create_task(worker(p)) for p in (4, 3, 1, 0, 2)]
    await asyncio.gather(*tasks)
    assert order == [0, 1, 2, 3, 4]


async def test_quota_caps_priority_without_blocking_others() -> None:
    limiter = RateLimiter(40.0, quotas={4: 0.1})
    await limiter.acquire(4)
    done: list[int] = []

    async def worker(priority: int) -> None:
        await limiter.acquire(priority)
        done.append(priority)

    backfill = asyncio.create_task(worker(4))
    await asyncio.sleep(0)
    start = time.monotonic()
    await asyncio.gather(*(worker(1) for _ in range(3)))
    assert time.monotonic() - start < 0.2
    assert 4 not in done
    await backfill
    assert done[-1] == 4


async def test_cancelled_waiter_releases_turn() -> None:
    limiter = RateLimiter(5.0)
    await limiter.acquire()
    blocked = asyncio.create_task(limiter.acquire(0))
    await asyncio.sleep(0.01)
    blocked.cancel()
    with pytest.raises(asyncio.CancelledError):
        await blocked
    assert limiter.waiting == 0
    await asyncio.wait_for(limiter.acquire(3), timeout=1)


async def test_set_rate_applies() -> None:
    limiter = RateLimiter(1.0)
    await limiter.acquire()
    await limiter.set_rate(50.0)
    start = time.monotonic()
    await limiter.acquire()
    await limiter.acquire()
    assert limiter.rate == 50.0
    assert time.monotonic() - start < 1.0
