import json
import logging
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
import respx
from fastapi.testclient import TestClient

from bili_archive.app import create_app
from bili_archive.bili.stats import Outcome
from bili_archive.config import Settings
from bili_archive.db.enums import JobStatus, Priority
from bili_archive.db.models import OpsMetricSnapshot
from bili_archive.jobs.outcomes import JobOutcome
from bili_archive.jobs.types import JobRequest, JobType
from bili_archive.logs import LOG_FILE
from bili_archive.runtime.system import JobSystem, build_watchdog

PASSWORD = "admin-pass-123"


@pytest.fixture
def api(settings: Settings, bili_mock: respx.MockRouter) -> Iterator[TestClient]:
    with TestClient(create_app(settings.model_copy(update={"admin_password": PASSWORD}))) as c:
        yield c


@pytest.fixture
def admin(api: TestClient) -> TestClient:
    assert api.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200
    return api


def call(api: TestClient, fn: Callable[..., Any], *args: Any) -> Any:
    assert api.portal is not None
    return api.portal.call(fn, *args)


def enqueue(api: TestClient, job_type: str, target: str, priority: int) -> int:
    request = JobRequest(job_type, target, priority, {"aid": int(target)})
    job, _ = call(api, api.app.state.jobs.enqueue, request)
    return job.id


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("get", "/api/jobs"),
        ("post", "/api/jobs/1/retry"),
        ("post", "/api/jobs/1/cancel"),
        ("get", "/api/settings"),
        ("put", "/api/settings"),
        ("get", "/api/logs"),
        ("get", "/api/stats"),
        ("get", "/api/stats/series?metrics=videos"),
    ],
)
def test_ops_endpoints_require_admin(api: TestClient, method: str, path: str) -> None:
    assert api.request(method, path, json={}).status_code == 401


def test_jobs_list_filter_retry_cancel(admin: TestClient) -> None:
    rescue = enqueue(admin, JobType.RESCUE, "1", Priority.RESCUE)
    download = enqueue(admin, JobType.DOWNLOAD, "2", Priority.DOWNLOAD)
    enqueue(admin, JobType.DANMAKU, "3", Priority.REFRESH)

    body = admin.get("/api/jobs").json()
    assert body["total"] == 3 and [j["id"] for j in body["items"]][0] == rescue
    assert body["counts"]["1"] == {"queued": 1}
    assert admin.get("/api/jobs?priority=1").json()["items"][0]["id"] == download
    assert admin.get("/api/jobs?type=danmaku").json()["total"] == 1
    page = admin.get("/api/jobs?page=2&page_size=2").json()
    assert page["total"] == 3 and len(page["items"]) == 1
    assert admin.get("/api/jobs?status=bogus").status_code == 422
    assert admin.get("/api/jobs?priority=9").status_code == 422

    assert admin.post(f"/api/jobs/{download}/retry").status_code == 409
    cancelled = admin.post(f"/api/jobs/{download}/cancel")
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled"
    assert admin.post(f"/api/jobs/{download}/cancel").status_code == 409
    assert admin.get("/api/jobs?status=queued,running").json()["total"] == 2

    retried = admin.post(f"/api/jobs/{download}/retry").json()
    assert retried["status"] == "queued" and retried["attempts"] == 0
    assert admin.post("/api/jobs/999/retry").status_code == 404
    assert admin.post("/api/jobs/999/cancel").status_code == 404


def test_retry_conflicts_with_active_duplicate(admin: TestClient) -> None:
    first = enqueue(admin, JobType.DOWNLOAD, "2", Priority.DOWNLOAD)
    admin.post(f"/api/jobs/{first}/cancel")
    enqueue(admin, JobType.DOWNLOAD, "2", Priority.DOWNLOAD)
    assert admin.post(f"/api/jobs/{first}/retry").status_code == 409


def test_settings_get_put_and_reset(admin: TestClient) -> None:
    body = admin.get("/api/settings").json()
    assert body["effective"]["download_interval"] == "600s" and body["overrides"] == {}
    assert body["env"]["rate_limit_rps"] == 0.5

    changed = admin.put(
        "/api/settings",
        json={"download_interval": "0", "rate_limit_rps": 2, "quiet_hours": "01:00-07:00"},
    ).json()
    assert changed["effective"]["download_interval"] == "0s"
    assert changed["effective"]["quiet_hours"] == "01:00-07:00"
    assert changed["overrides"]["rate_limit_rps"] == 2.0
    assert changed["env"]["download_interval"] == "600s"
    assert admin.app.state.bili.limiter.rate == 2.0

    reset = admin.put("/api/settings", json={"rate_limit_rps": None}).json()
    assert "rate_limit_rps" not in reset["overrides"]
    assert reset["effective"]["download_interval"] == "0s"
    assert admin.app.state.bili.limiter.rate == 0.5


@pytest.mark.parametrize(
    "change",
    [{"poll_interval": "5m"}, {"rate_limit_rps": 0}, {"app_secret_key": "x"}, {"nope": 1}],
)
def test_settings_validation(admin: TestClient, change: dict) -> None:
    resp = admin.put("/api/settings", json=change)
    assert resp.status_code == 422
    assert admin.get("/api/settings").json()["overrides"] == {}


def test_logs_are_json_redacted_and_filtered(admin: TestClient, settings: Settings) -> None:
    log = logging.getLogger("bili_archive.test")
    log.info("plain info")
    log.warning("cookie SESSDATA=secret-value; bili_jct=abc", extra={"job_id": 7})
    try:
        raise RuntimeError("refresh_token=leaky")
    except RuntimeError:
        log.exception("boom")

    lines = (settings.log_dir / LOG_FILE).read_text().splitlines()
    entries = [json.loads(line) for line in lines]
    assert all({"ts", "level", "logger", "message"} <= e.keys() for e in entries)
    assert "secret-value" not in "".join(lines) and "leaky" not in "".join(lines)

    items = admin.get("/api/logs?level=warning").json()["items"]
    assert [i["message"] for i in items][:2] == ["boom", "cookie SESSDATA=***; bili_jct=***"]
    assert items[1]["extra"] == {"job_id": 7} and "RuntimeError" in items[0]["exc"]
    assert all(i["level"] in ("WARNING", "ERROR") for i in items)
    assert len(admin.get("/api/logs?level=debug&limit=2").json()["items"]) == 2
    future = (datetime.now(UTC) + timedelta(minutes=1)).isoformat()
    assert admin.get("/api/logs", params={"since": future}).json()["items"] == []
    assert admin.get("/api/logs?level=loud").status_code == 422
    assert admin.get("/api/logs?since=yesterday").status_code == 422


def test_logs_read_rotated_files_newest_first(admin: TestClient, settings: Settings) -> None:
    old = {"ts": "2026-10-19T10:00:00+00:00", "level": "ERROR", "logger": "x", "message": "old"}
    (settings.log_dir / f"{LOG_FILE}.2026-10-19").write_text(json.dumps(old) + "\nnot json\n")
    logging.getLogger("bili_archive.test").error("new")
    items = admin.get("/api/logs?level=error").json()["items"]
    assert [i["message"] for i in items] == ["new", "old"]
    recent = admin.get("/api/logs", params={"level": "error", "since": "2026-10-20"}).json()
    assert [i["message"] for i in recent["items"]] == ["new"]


def test_stats(admin: TestClient) -> None:
    enqueue(admin, JobType.RESCUE, "1", Priority.RESCUE)
    services = admin.app.state.services
    services.outcomes.record("rescue", JobOutcome.FAILED, "boom")
    services.client.stats.record("api.bilibili.com/x/web-interface/view", Outcome.OK, 0)
    body = admin.get("/api/stats").json()
    assert body["queue"]["by_priority"]["0"]["queued"] == 1
    assert body["queue"]["by_priority"]["4"] == {s.value: 0 for s in JobStatus}
    assert body["library"]["videos"] == 0 and body["library"]["archive_status"]["complete"] == 0
    assert body["storage"]["media_bytes"] == 0 and body["storage"]["disk"]["total"] > 0
    assert body["storage"]["disk"]["min_free_ratio"] == 0.10
    assert body["storage"]["disk"]["min_free_bytes"] == 50 * 1024**3
    assert body["jobs"]["by_type"] == {"rescue": {"failed": 1}}
    assert body["jobs"]["failure_streak"] == 1
    view = body["endpoints"]["api.bilibili.com/x/web-interface/view"]
    assert view["success_rate"] == 1.0
    assert body["circuit"]["state"] == "closed"
    assert body["alerts"] == []


def test_metrics_prometheus_text(api: TestClient) -> None:
    services = api.app.state.services
    services.outcomes.record("download", JobOutcome.SUCCEEDED)
    services.client.stats.record('api.bilibili.com/x/"odd"', Outcome.RISK, -412)
    resp = api.get("/metrics")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/plain; version=0.0.4")
    text = resp.text
    assert "# TYPE bili_archive_jobs_total counter" in text
    assert 'bili_archive_jobs_total{type="download",outcome="succeeded"} 1' in text
    assert 'bili_archive_queue_jobs{priority="1",status="queued"} 0' in text
    assert 'endpoint="api.bilibili.com/x/\\"odd\\"",outcome="risk"} 1' in text
    assert "bili_archive_circuit_open 0" in text
    assert "bili_archive_media_bytes 0" in text
    assert 'bili_archive_videos{archive_status="pending"} 0' in text
    for line in text.splitlines():
        assert line.startswith("#") or line.startswith("bili_archive_")


def test_cors_preflight_and_exposed_headers(api: TestClient) -> None:
    origin = "https://www.bilibili.com"
    preflight = api.options(
        "/media/track/1",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "range,authorization",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == origin
    allowed = preflight.headers["access-control-allow-headers"].lower()
    assert "range" in allowed and "authorization" in allowed
    resp = api.get("/api/health", headers={"Origin": origin})
    exposed = resp.headers["access-control-expose-headers"].lower()
    assert {"content-range", "accept-ranges", "content-length"} <= set(exposed.split(", "))
    other = api.get("/api/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in other.headers
    denied = api.options(
        "/media/track/1",
        headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"},
    )
    assert denied.status_code == 400


def test_cors_origins_from_env(monkeypatch: pytest.MonkeyPatch, settings: Settings) -> None:
    monkeypatch.setenv("APP_SECRET_KEY", "x" * 32)
    monkeypatch.setenv("CORS_ORIGINS", "https://a.example/, https://b.example")
    assert Settings().cors_origins == ["https://a.example", "https://b.example"]
    monkeypatch.setenv("CORS_ORIGINS", "")
    assert Settings().cors_origins == []


T0 = datetime(2026, 10, 1, tzinfo=UTC)


async def add_samples(services: Any) -> None:
    async with services.db.write() as session:
        session.add_all(
            [
                OpsMetricSnapshot(
                    captured_at=T0,
                    payload_json={"videos": 1, "queue_by_priority": {"4": 7}, "disk_free_bytes": 9},
                ),
                OpsMetricSnapshot(
                    captured_at=T0 + timedelta(hours=1),
                    payload_json={
                        "videos": 2,
                        "queue_by_priority": {"4": 5},
                        "endpoint_success": {"api.bilibili.com/x/web-interface/view": 0.5},
                    },
                ),
            ]
        )


def test_stats_series(admin: TestClient) -> None:
    call(admin, add_samples, admin.app.state.services)
    body = admin.get(
        "/api/stats/series", params={"metrics": "videos,queue_by_priority.4,disk_free_bytes"}
    ).json()
    assert body["metrics"] == ["videos", "queue_by_priority.4", "disk_free_bytes"]
    assert [i["captured_at"] for i in body["items"]] == [
        "2026-10-01T00:00:00Z",
        "2026-10-01T01:00:00Z",
    ]
    assert [i["values"] for i in body["items"]] == [
        {"videos": 1, "queue_by_priority.4": 7, "disk_free_bytes": 9},
        {"videos": 2, "queue_by_priority.4": 5, "disk_free_bytes": None},
    ]
    later = admin.get("/api/stats/series?metrics=videos&from=2026-10-01T00:30:00").json()
    assert [i["values"]["videos"] for i in later["items"]] == [2]
    until = int(T0.timestamp())
    early = admin.get(f"/api/stats/series?metrics=videos&to={until}").json()
    assert [i["values"]["videos"] for i in early["items"]] == [1]
    groups = admin.get("/api/stats/series?metrics=endpoint_success").json()["items"]
    assert [i["values"]["endpoint_success"] for i in groups] == [
        None,
        {"api.bilibili.com/x/web-interface/view": 0.5},
    ]


@pytest.mark.parametrize(
    "query", ["", "metrics=", "metrics=bogus", "metrics=videos.1", "metrics=videos&from=soon"]
)
def test_stats_series_rejects_bad_params(admin: TestClient, query: str) -> None:
    assert admin.get(f"/api/stats/series?{query}").status_code == 422


def test_disk_thresholds_apply_without_restart(admin: TestClient, settings: Settings) -> None:
    services = admin.app.state.services
    assert services.alerter is not None
    gates = JobSystem(services).gates.disk
    watchdog = build_watchdog(services, services.alerter).disk
    assert gates is not None and watchdog is not None

    def lows() -> tuple[bool, bool, bool]:
        return admin.get("/api/stats").json()["storage"]["disk"]["low"], gates.low(), watchdog.low()

    never = {"disk_min_free_ratio": 0, "disk_min_free_bytes": 0}
    assert admin.put("/api/settings", json=never).status_code == 200
    assert lows() == (False, False, False)
    always = {"disk_min_free_ratio": 1, "disk_min_free_bytes": "1T"}
    assert admin.put("/api/settings", json=always).status_code == 200
    assert lows() == (True, True, True)
    disk = admin.get("/api/stats").json()["storage"]["disk"]
    assert (disk["min_free_ratio"], disk["min_free_bytes"]) == (1, 1024**4)

    with TestClient(create_app(settings.model_copy(update={"admin_password": PASSWORD}))) as again:
        assert again.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200
        assert again.get("/api/stats").json()["storage"]["disk"]["low"] is True
