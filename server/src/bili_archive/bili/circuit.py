from __future__ import annotations

import random
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass
from enum import StrEnum
from typing import Any

from .errors import CircuitOpenError

MANUAL_VERIFY_NOTICE = "B 站触发风控，请在浏览器中手动完成验证后等待自动恢复"


class CircuitState(StrEnum):
    CLOSED = "closed"
    OPEN = "open"
    HALF_OPEN = "half_open"


@dataclass
class CircuitSnapshot:
    state: CircuitState = CircuitState.CLOSED
    level: int = 0
    open_until: float = 0.0
    trips: int = 0
    reason: str = ""
    opened_at: float = 0.0
    recovered_at: float = 0.0


class CircuitBreaker:
    """Global pause on risk control (F-JOB-5): 30–60 min × 2^level, then a few probes."""

    def __init__(
        self,
        *,
        base_pause: tuple[float, float] = (1800.0, 3600.0),
        max_pause: float = 12 * 3600.0,
        probe_successes: int = 2,
        level_memory: float = 6 * 3600.0,
        clock: Callable[[], float] = time.time,
        rng: Callable[[], float] = random.random,
    ) -> None:
        self.base_pause = base_pause
        self.max_pause = max_pause
        self.probe_successes = probe_successes
        self.level_memory = level_memory
        self._clock = clock
        self._rng = rng
        self._s = CircuitSnapshot()
        self._probe_in_flight = False
        self._probe_ok = 0

    @property
    def state(self) -> CircuitState:
        return self._s.state

    def raise_if_paused(self) -> None:
        now = self._clock()
        if self._s.state is CircuitState.OPEN and now < self._s.open_until:
            raise CircuitOpenError(self._s.open_until, self._s.reason)
        if self._s.state is CircuitState.HALF_OPEN and self._probe_in_flight:
            raise CircuitOpenError(now, "probing")

    def paused_for(self) -> float:
        """Seconds left in the OPEN pause; 0 when closed or ready to probe."""
        if self._s.state is not CircuitState.OPEN:
            return 0.0
        return max(0.0, self._s.open_until - self._clock())

    def check(self) -> bool:
        """Raise CircuitOpenError if requests are paused; return True for a probe request."""
        now = self._clock()
        if self._s.state is CircuitState.OPEN:
            if now < self._s.open_until:
                raise CircuitOpenError(self._s.open_until, self._s.reason)
            self._s.state = CircuitState.HALF_OPEN
            self._probe_ok = 0
            self._probe_in_flight = False
        if self._s.state is CircuitState.HALF_OPEN:
            if self._probe_in_flight:
                raise CircuitOpenError(now, "probing")
            self._probe_in_flight = True
            return True
        return False

    def record_success(self, probe: bool) -> bool:
        """Return True when the breaker closed as a result."""
        if not probe or self._s.state is not CircuitState.HALF_OPEN:
            return False
        self._probe_in_flight = False
        self._probe_ok += 1
        if self._probe_ok < self.probe_successes:
            return False
        self._s.state = CircuitState.CLOSED
        self._s.recovered_at = self._clock()
        return True

    def release(self, probe: bool) -> None:
        if probe:
            self._probe_in_flight = False

    def trip(self, reason: str) -> bool:
        """Open the breaker; return False if it was already open (late in-flight responses)."""
        now = self._clock()
        if self._s.state is CircuitState.OPEN:
            return False
        recent = bool(self._s.recovered_at) and now - self._s.recovered_at < self.level_memory
        if self._s.state is CircuitState.HALF_OPEN or recent:
            self._s.level += 1
        else:
            self._s.level = 0
        lo, hi = self.base_pause
        pause = min(self.max_pause, (lo + self._rng() * (hi - lo)) * 2**self._s.level)
        self._s.state = CircuitState.OPEN
        self._s.open_until = now + pause
        self._s.opened_at = now
        self._s.reason = reason
        self._s.trips += 1
        self._probe_in_flight = False
        return True

    def reset(self) -> None:
        self._s.state = CircuitState.CLOSED
        self._s.recovered_at = self._clock()
        self._probe_in_flight = False

    def snapshot(self) -> dict[str, Any]:
        return asdict(self._s) | {"state": self._s.state.value}

    def restore(self, data: dict[str, Any]) -> None:
        fields = {k: v for k, v in data.items() if k in CircuitSnapshot.__dataclass_fields__}
        snap = CircuitSnapshot(**fields)
        snap.state = CircuitState(snap.state)
        if snap.state is CircuitState.HALF_OPEN:
            snap.state = CircuitState.OPEN
        self._s = snap

    def status(self) -> dict[str, Any]:
        now = self._clock()
        paused = self._s.state is not CircuitState.CLOSED
        return {
            "state": self._s.state.value,
            "reason": self._s.reason,
            "level": self._s.level,
            "trips": self._s.trips,
            "open_until": self._s.open_until if paused else None,
            "retry_in": max(0.0, self._s.open_until - now) if paused else 0.0,
            "notice": MANUAL_VERIFY_NOTICE if paused else "",
        }
