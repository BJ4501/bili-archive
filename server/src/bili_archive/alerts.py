"""Webhook alerts (§7, F-AUTH-3): credential invalid, circuit open / manual verification,
low disk, consecutive job failures and per-endpoint success-rate drops."""

from __future__ import annotations

import logging
import time
from collections import deque
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import asdict, dataclass, field, replace
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any

import httpx

from .bili.circuit import MANUAL_VERIFY_NOTICE, CircuitBreaker, CircuitState
from .db.enums import AccountStatus
from .jobs.gates import DiskGuard

log = logging.getLogger(__name__)

COOLDOWN = 6 * 3600.0
RECENT = 50
FAILURE_STREAK = 5


class AlertKind(StrEnum):
    CREDENTIAL = "credential_invalid"
    CIRCUIT = "circuit_open"
    DISK = "disk_low"
    JOB_FAILURES = "consecutive_failures"
    ENDPOINT_DROP = "endpoint_success_drop"


@dataclass(frozen=True)
class Alert:
    kind: AlertKind
    key: str
    message: str
    details: dict[str, Any]
    at: float
    delivered: bool = False

    def payload(self) -> dict[str, Any]:
        return {
            "app": "bili-archive",
            "event": self.kind.value,
            "key": self.key,
            "message": self.message,
            "text": f"[bili-archive] {self.message}",
            "details": self.details,
            "at": datetime.fromtimestamp(self.at, UTC).isoformat(),
        }


WebhookUrl = Callable[[], Awaitable[str]]


class Alerter:
    """Edge-triggered: a condition alerts once, then again only after `clear` or the cooldown."""

    def __init__(
        self,
        webhook_url: WebhookUrl,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        cooldown: float = COOLDOWN,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._webhook_url = webhook_url
        self._http = httpx.AsyncClient(transport=transport, timeout=10.0)
        self.cooldown = cooldown
        self._clock = clock
        self._fired: dict[tuple[AlertKind, str], float] = {}
        self.recent: deque[Alert] = deque(maxlen=RECENT)

    async def aclose(self) -> None:
        await self._http.aclose()

    def active(self, kind: AlertKind, key: str = "") -> bool:
        return (kind, key) in self._fired

    async def fire(
        self, kind: AlertKind, message: str, details: Mapping[str, Any] | None = None, key: str = ""
    ) -> Alert | None:
        now = self._clock()
        last = self._fired.get((kind, key))
        if last is not None and now - last < self.cooldown:
            return None
        self._fired[(kind, key)] = now
        log.warning("alert %s%s: %s", kind.value, f" [{key}]" if key else "", message)
        alert = Alert(kind, key, message, dict(details or {}), now)
        alert = replace(alert, delivered=await self._deliver(alert))
        self.recent.appendleft(alert)
        return alert

    def clear(self, kind: AlertKind, key: str = "") -> None:
        self._fired.pop((kind, key), None)

    async def _deliver(self, alert: Alert) -> bool:
        url = await self._webhook_url()
        if not url:
            return False
        try:
            response = await self._http.post(url, json=alert.payload())
        except httpx.HTTPError as exc:
            log.warning("webhook delivery failed: %s", type(exc).__name__)
            return False
        if response.status_code >= 400:
            log.warning("webhook returned HTTP %s", response.status_code)
            return False
        return True

    def snapshot(self) -> list[dict[str, Any]]:
        return [
            asdict(a) | {"kind": a.kind.value, "at": datetime.fromtimestamp(a.at, UTC).isoformat()}
            for a in self.recent
        ]


@dataclass
class DropDetector:
    """Compares each endpoint's success rate over the latest window (≥ `min_samples` requests)
    with its rate before that window."""

    min_samples: int = 10
    floor: float = 0.7
    drop: float = 0.3
    _base: dict[str, tuple[int, int]] = field(default_factory=dict)

    def update(self, snapshot: Mapping[str, Mapping[str, Any]]) -> list[dict[str, Any]]:
        drops = []
        for endpoint, counter in snapshot.items():
            total, answered = int(counter["total"]), int(counter["ok"]) + int(counter["api_error"])
            base_total, base_answered = self._base.get(endpoint, (0, 0))
            window = total - base_total
            if window < self.min_samples:
                continue
            rate = (answered - base_answered) / window
            before = base_answered / base_total if base_total else 1.0
            if rate < self.floor and before - rate >= self.drop:
                drops.append({"endpoint": endpoint, "rate": rate, "before": before, "n": window})
            self._base[endpoint] = (total, answered)
        return drops


class Watchdog:
    """Periodic condition check feeding the Alerter."""

    def __init__(
        self,
        alerter: Alerter,
        *,
        account_status: Callable[[], Awaitable[dict[str, Any]]],
        breaker: CircuitBreaker,
        endpoint_stats: Callable[[], Mapping[str, Mapping[str, Any]]],
        failure_streak: Callable[[], tuple[int, str | None]],
        disk: DiskGuard | None = None,
        streak_threshold: int = FAILURE_STREAK,
        detector: DropDetector | None = None,
    ) -> None:
        self.alerter = alerter
        self.account_status = account_status
        self.breaker = breaker
        self.endpoint_stats = endpoint_stats
        self.failure_streak = failure_streak
        self.disk = disk
        self.streak_threshold = streak_threshold
        self.detector = detector or DropDetector()

    async def check(self) -> None:
        await self._credential()
        await self._circuit()
        await self._disk()
        await self._failures()
        for drop in self.detector.update(self.endpoint_stats()):
            rate, before = f"{drop['rate']:.0%}", f"{drop['before']:.0%}"
            message = f"接口 {drop['endpoint']} 成功率骤降：{rate}（此前 {before}）"
            await self.alerter.fire(AlertKind.ENDPOINT_DROP, message, drop, key=drop["endpoint"])

    async def _condition(
        self, kind: AlertKind, bad: bool, message: str, details: Mapping[str, Any]
    ) -> None:
        if bad:
            await self.alerter.fire(kind, message, details)
        else:
            self.alerter.clear(kind)

    async def _credential(self) -> None:
        status = await self.account_status()
        expired = status.get("status") == AccountStatus.EXPIRED.value
        refresh_error = str(status.get("refresh_error") or "")
        message = "B 站登录已失效，请重新扫码登录" if expired else refresh_error
        details = {"mode": status.get("mode"), "mid": status.get("mid")}
        bad = expired or bool(refresh_error)
        await self._condition(AlertKind.CREDENTIAL, bad, message, details)

    async def _circuit(self) -> None:
        status = self.breaker.status()
        is_open = self.breaker.state is not CircuitState.CLOSED
        details = {k: status[k] for k in ("reason", "level", "trips", "retry_in")}
        await self._condition(AlertKind.CIRCUIT, is_open, MANUAL_VERIFY_NOTICE, details)

    async def _disk(self) -> None:
        if self.disk is None:
            return
        low = self.disk.low()
        limits = self.disk.thresholds
        message = (
            f"磁盘剩余空间不足（<{limits.min_ratio:.0%} 或 <{limits.min_bytes / 1024**3:g} GB），"
            "已暂停视频下载"
        )
        await self._condition(AlertKind.DISK, low, message, {"path": str(self.disk.path)})

    async def _failures(self) -> None:
        streak, error = self.failure_streak()
        if streak >= self.streak_threshold:
            message = f"任务已连续失败 {streak} 次：{error or ''}".rstrip("：")
            await self.alerter.fire(AlertKind.JOB_FAILURES, message, {"streak": streak})
        elif streak == 0:
            self.alerter.clear(AlertKind.JOB_FAILURES)
