from __future__ import annotations

import asyncio
import bisect
import contextlib
import itertools
import math
import time
from collections.abc import Callable, Mapping


class TokenBucket:
    def __init__(self, rate: float, capacity: float, now: float) -> None:
        if rate <= 0:
            raise ValueError("rate must be positive")
        self.rate = rate
        self.capacity = capacity
        self.tokens = capacity
        self.updated = now

    def _refill(self, now: float) -> None:
        if now > self.updated:
            self.tokens = min(self.capacity, self.tokens + (now - self.updated) * self.rate)
            self.updated = now

    def wait_time(self, now: float) -> float:
        self._refill(now)
        return 0.0 if self.tokens >= 1 else (1 - self.tokens) / self.rate

    def take(self, now: float) -> None:
        self._refill(now)
        self.tokens -= 1

    def set_rate(self, rate: float, now: float) -> None:
        if rate <= 0:
            raise ValueError("rate must be positive")
        self._refill(now)
        self.rate = rate


class RateLimiter:
    """Global API token bucket shared by all bilibili API calls (F-JOB-4).

    Waiters are served by priority (lower value first). `quotas` caps a priority at a
    share of the global rate, so a quota-limited priority never blocks the others.
    """

    def __init__(
        self,
        rate: float,
        *,
        burst: float = 1.0,
        quotas: Mapping[int, float] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._clock = clock
        now = clock()
        self._burst = burst
        self._global = TokenBucket(rate, burst, now)
        self._quotas = dict(quotas or {})
        self._buckets = {
            p: TokenBucket(rate * share, burst, now) for p, share in self._quotas.items()
        }
        self._waiters: list[tuple[int, int]] = []
        self._seq = itertools.count()
        self._cond = asyncio.Condition()

    @property
    def rate(self) -> float:
        return self._global.rate

    @property
    def quotas(self) -> dict[int, float]:
        return dict(self._quotas)

    @property
    def waiting(self) -> int:
        return len(self._waiters)

    async def set_rate(self, rate: float) -> None:
        now = self._clock()
        self._global.set_rate(rate, now)
        for priority, bucket in self._buckets.items():
            bucket.set_rate(rate * self._quotas[priority], now)
        async with self._cond:
            self._cond.notify_all()

    async def acquire(self, priority: int = 3) -> None:
        entry = (priority, next(self._seq))
        async with self._cond:
            bisect.insort(self._waiters, entry)
            try:
                while True:
                    delay = self._try_grant(entry)
                    if delay == 0:
                        return
                    timeout = None if math.isinf(delay) else delay
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(self._cond.wait(), timeout)
            finally:
                if entry in self._waiters:
                    self._waiters.remove(entry)
                self._cond.notify_all()

    def _quota_wait(self, priority: int, now: float) -> float:
        bucket = self._buckets.get(priority)
        return 0.0 if bucket is None else bucket.wait_time(now)

    def _try_grant(self, entry: tuple[int, int]) -> float:
        now = self._clock()
        for waiter in self._waiters:
            quota_wait = self._quota_wait(waiter[0], now)
            if quota_wait > 0:
                if waiter == entry:
                    return quota_wait
                continue
            if waiter != entry:
                return math.inf
            global_wait = self._global.wait_time(now)
            if global_wait > 0:
                return global_wait
            self._global.take(now)
            if (bucket := self._buckets.get(entry[0])) is not None:
                bucket.take(now)
            self._waiters.remove(entry)
            return 0.0
        return math.inf
