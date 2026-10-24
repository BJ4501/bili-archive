"""Conditions that pause work: circuit breaker (F-JOB-5), login (F-DL-3), disk (F-WEB-6),
quiet hours (F-JOB-3)."""

from __future__ import annotations

import shutil
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from pathlib import Path
from typing import NamedTuple
from zoneinfo import ZoneInfo

from ..bili.circuit import CircuitBreaker
from ..config import DISK_MIN_FREE_BYTES, DISK_MIN_FREE_RATIO, QuietWindow, RuntimeSettings


class PauseReason(StrEnum):
    CIRCUIT_OPEN = "circuit_open"
    LOGGED_OUT = "logged_out"
    DISK_LOW = "disk_low"
    QUIET_HOURS = "quiet_hours"


class DiskUsage(NamedTuple):
    total: int
    free: int


def _existing(path: Path) -> Path:
    for candidate in (path, *path.parents):
        if candidate.exists():
            return candidate
    return path


def system_disk_usage(path: Path) -> DiskUsage:
    usage = shutil.disk_usage(_existing(path))
    return DiskUsage(usage.total, usage.free)


def disk_low(
    usage: DiskUsage,
    min_ratio: float = DISK_MIN_FREE_RATIO,
    min_bytes: int = DISK_MIN_FREE_BYTES,
) -> bool:
    return usage.free < min_bytes or (usage.total > 0 and usage.free / usage.total < min_ratio)


@dataclass
class DiskThresholds:
    """Shared by every disk check and updated in place when the settings change (§6)."""

    min_ratio: float = DISK_MIN_FREE_RATIO
    min_bytes: int = DISK_MIN_FREE_BYTES

    def apply(self, runtime: RuntimeSettings) -> None:
        self.min_ratio = runtime.disk_min_free_ratio
        self.min_bytes = runtime.disk_min_free_bytes

    def low(self, usage: DiskUsage) -> bool:
        return disk_low(usage, self.min_ratio, self.min_bytes)


class DiskGuard:
    def __init__(
        self,
        path: Path,
        usage: Callable[[Path], DiskUsage] = system_disk_usage,
        *,
        thresholds: DiskThresholds | None = None,
    ) -> None:
        self.path = path
        self._usage = usage
        self.thresholds = thresholds or DiskThresholds()

    def low(self) -> bool:
        try:
            usage = self._usage(self.path)
        except OSError:
            return False
        return self.thresholds.low(usage)


def in_quiet_hours(moment: datetime, windows: list[QuietWindow], tz: ZoneInfo) -> bool:
    local = moment.astimezone(tz).time()
    return any(w.contains(local) for w in windows)


@dataclass(frozen=True)
class PauseState:
    api_paused_for: float = 0.0
    download_reasons: list[PauseReason] = field(default_factory=list)

    @property
    def api_paused(self) -> bool:
        return self.api_paused_for > 0

    @property
    def downloads_paused(self) -> bool:
        return self.api_paused or bool(self.download_reasons)

    def reasons(self) -> list[str]:
        api = [PauseReason.CIRCUIT_OPEN] if self.api_paused else []
        return [r.value for r in api + self.download_reasons]


class Gates:
    def __init__(
        self,
        *,
        tz: str = "Asia/Shanghai",
        breaker: CircuitBreaker | None = None,
        logged_in: Callable[[], bool] = lambda: True,
        disk: DiskGuard | None = None,
    ) -> None:
        self.tz = ZoneInfo(tz)
        self.breaker = breaker
        self.logged_in = logged_in
        self.disk = disk

    def evaluate(self, now: datetime, quiet_hours: list[QuietWindow]) -> PauseState:
        reasons = []
        if not self.logged_in():
            reasons.append(PauseReason.LOGGED_OUT)
        if self.disk is not None and self.disk.low():
            reasons.append(PauseReason.DISK_LOW)
        if in_quiet_hours(now, quiet_hours, self.tz):
            reasons.append(PauseReason.QUIET_HOURS)
        paused_for = self.breaker.paused_for() if self.breaker else 0.0
        return PauseState(api_paused_for=paused_for, download_reasons=reasons)
