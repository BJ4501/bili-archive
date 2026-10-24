import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from bili_archive.alerts import Alerter, AlertKind, DropDetector, Watchdog
from bili_archive.bili.circuit import MANUAL_VERIFY_NOTICE, CircuitBreaker
from bili_archive.bili.stats import EndpointStats, Outcome
from bili_archive.jobs.gates import DiskGuard, DiskUsage
from bili_archive.jobs.outcomes import JobOutcome, JobOutcomes

GiB = 1024**3
HOOK = "https://hooks.example/notify"


class Hook:
    def __init__(self, status: int = 204) -> None:
        self.status = status
        self.bodies: list[dict[str, Any]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert str(request.url) == HOOK
        self.bodies.append(json.loads(request.content))
        return httpx.Response(self.status)

    @property
    def events(self) -> list[str]:
        return [b["event"] for b in self.bodies]


class Clock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def hook() -> Hook:
    return Hook()


@pytest.fixture
def clock() -> Clock:
    return Clock()


def alerter(hook: Hook, clock: Clock, url: str = HOOK) -> Alerter:
    async def webhook_url() -> str:
        return url

    return Alerter(webhook_url, transport=httpx.MockTransport(hook), clock=clock, cooldown=3600)


async def test_fire_posts_json_with_cooldown_and_clear(hook: Hook, clock: Clock) -> None:
    alerts = alerter(hook, clock)
    sent = await alerts.fire(AlertKind.DISK, "disk low", {"path": "/data"})
    assert sent is not None and sent.delivered
    body = hook.bodies[0]
    assert body["app"] == "bili-archive" and body["event"] == "disk_low"
    assert body["message"] == "disk low" and body["details"] == {"path": "/data"}
    assert body["text"].endswith("disk low") and body["at"].endswith("+00:00")

    assert await alerts.fire(AlertKind.DISK, "disk low") is None
    clock.now += 3601
    assert await alerts.fire(AlertKind.DISK, "disk low") is not None
    alerts.clear(AlertKind.DISK)
    assert await alerts.fire(AlertKind.DISK, "disk low") is not None
    assert await alerts.fire(AlertKind.ENDPOINT_DROP, "x", key="a") is not None
    assert await alerts.fire(AlertKind.ENDPOINT_DROP, "x", key="b") is not None
    assert len(hook.bodies) == 5
    assert [a["kind"] for a in alerts.snapshot()][0] == "endpoint_success_drop"
    await alerts.aclose()


async def test_delivery_failures_are_recorded_not_raised(clock: Clock) -> None:
    failing = alerter(Hook(status=500), clock)
    alert = await failing.fire(AlertKind.CIRCUIT, "paused")
    assert alert is not None and not alert.delivered

    def broken(_: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    async def url() -> str:
        return HOOK

    unreachable = Alerter(url, transport=httpx.MockTransport(broken), clock=clock)
    alert = await unreachable.fire(AlertKind.CIRCUIT, "paused")
    assert alert is not None and not alert.delivered
    silent = alerter(Hook(), clock, url="")
    alert = await silent.fire(AlertKind.CIRCUIT, "paused")
    assert alert is not None and not alert.delivered and silent.recent


def test_drop_detector() -> None:
    stats = EndpointStats()
    detector = DropDetector(min_samples=10)
    endpoint = "api.bilibili.com/x/v2/reply/wbi/main"
    for _ in range(20):
        stats.record(endpoint, Outcome.OK)
    assert detector.update(stats.snapshot()) == []
    for _ in range(5):
        stats.record(endpoint, Outcome.HTTP_ERROR)
    assert detector.update(stats.snapshot()) == []
    for _ in range(5):
        stats.record(endpoint, Outcome.RISK)
    drops = detector.update(stats.snapshot())
    assert len(drops) == 1 and drops[0]["endpoint"] == endpoint
    assert drops[0]["rate"] == 0.0 and drops[0]["before"] == 1.0 and drops[0]["n"] == 10
    for _ in range(10):
        stats.record(endpoint, Outcome.API_ERROR)
    assert detector.update(stats.snapshot()) == []


class Env:
    def __init__(self, hook: Hook, clock: Clock, tmp_path: Path) -> None:
        self.account = {"status": "active", "mode": "main", "mid": 1, "refresh_error": ""}
        self.breaker = CircuitBreaker(clock=clock, rng=lambda: 0.0)
        self.stats = EndpointStats()
        self.outcomes = JobOutcomes()
        self.disk = DiskUsage(1000 * GiB, 500 * GiB)
        self.alerter = alerter(hook, clock)

        async def account() -> dict[str, Any]:
            return self.account

        self.watchdog = Watchdog(
            self.alerter,
            account_status=account,
            breaker=self.breaker,
            endpoint_stats=self.stats.snapshot,
            failure_streak=self.outcomes.failure_streak,
            disk=DiskGuard(tmp_path, lambda _: self.disk),
            streak_threshold=3,
        )


async def test_watchdog_conditions(hook: Hook, clock: Clock, tmp_path: Path) -> None:
    env = Env(hook, clock, tmp_path)
    await env.watchdog.check()
    assert hook.bodies == []

    env.account["status"] = "expired"
    env.breaker.trip("code -352")
    env.disk = DiskUsage(1000 * GiB, 40 * GiB)
    for _ in range(3):
        env.outcomes.record("download", JobOutcome.FAILED, "HTTP 503")
    for _ in range(10):
        env.stats.record("api.bilibili.com/x/web-interface/view", Outcome.HTTP_ERROR)
    await env.watchdog.check()
    assert sorted(hook.events) == sorted(
        [
            "credential_invalid",
            "circuit_open",
            "disk_low",
            "consecutive_failures",
            "endpoint_success_drop",
        ]
    )
    by_event = {b["event"]: b for b in hook.bodies}
    assert by_event["credential_invalid"]["message"] == "B 站登录已失效，请重新扫码登录"
    assert by_event["circuit_open"]["message"] == MANUAL_VERIFY_NOTICE
    assert by_event["circuit_open"]["details"]["reason"] == "code -352"
    assert "连续失败 3 次：HTTP 503" in by_event["consecutive_failures"]["message"]
    assert "<10% 或 <50 GB" in by_event["disk_low"]["message"]

    await env.watchdog.check()
    assert len(hook.bodies) == 5

    env.account["status"] = "active"
    env.breaker.reset()
    env.disk = DiskUsage(1000 * GiB, 500 * GiB)
    env.outcomes.record("download", JobOutcome.SUCCEEDED)
    await env.watchdog.check()
    assert not any(env.alerter.active(k) for k in AlertKind)

    env.account["refresh_error"] = "Cookie 自动刷新失败，请重新扫码登录"
    await env.watchdog.check()
    assert hook.bodies[-1]["event"] == "credential_invalid"
    assert hook.bodies[-1]["message"].startswith("Cookie 自动刷新失败")
