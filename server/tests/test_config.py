from datetime import time, timedelta

import pytest
from pydantic import ValidationError

from bili_archive.config import Settings, parse_duration, parse_size

from .conftest import TEST_SECRET


def test_defaults_match_prd(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_SECRET_KEY", TEST_SECRET)
    s = Settings()
    assert s.admin_password is None
    assert s.tz == "Asia/Shanghai"
    assert (s.puid, s.pgid) == (1000, 1000)
    assert s.poll_interval == timedelta(minutes=30)
    assert s.download_interval == timedelta(minutes=10)
    assert s.download_concurrency == 1
    assert s.bandwidth_limit == 0
    assert s.quiet_hours == []
    assert s.rate_limit_rps == 0.5
    assert s.public_base_url == ""
    assert s.webhook_url == ""
    assert s.port == 8686
    assert s.compat_dm_seg_limit == 3000
    assert s.ops_snapshot_interval == timedelta(minutes=30)
    assert s.history_danmaku_enabled is True
    assert (s.disk_min_free_ratio, s.disk_min_free_bytes) == (0.10, 50 * 1024**3)
    assert str(s.db_path) == "/config/app.db"


def test_env_parsing(monkeypatch: pytest.MonkeyPatch) -> None:
    env = {
        "APP_SECRET_KEY": TEST_SECRET,
        "ADMIN_PASSWORD": "pw",
        "TZ": "UTC",
        "PUID": "1001",
        "PGID": "1002",
        "POLL_INTERVAL": "1h30m",
        "DOWNLOAD_INTERVAL": "0",
        "DOWNLOAD_CONCURRENCY": "3",
        "BANDWIDTH_LIMIT": "10M",
        "QUIET_HOURS": "23:00-07:00, 12:00-13:30",
        "RATE_LIMIT_RPS": "1.5",
        "PUBLIC_BASE_URL": "https://nas.example/",
        "WEBHOOK_URL": "https://hook.example/x",
        "COMPAT_DM_SEG_LIMIT": "500",
        "OPS_SNAPSHOT_INTERVAL": "10m",
        "DISK_MIN_FREE_RATIO": "0.05",
        "DISK_MIN_FREE_BYTES": "1.5T",
    }
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    s = Settings()
    assert s.admin_password == "pw"
    assert (s.tz, s.puid, s.pgid) == ("UTC", 1001, 1002)
    assert s.poll_interval == timedelta(minutes=90)
    assert s.download_interval == timedelta(0)
    assert s.download_concurrency == 3
    assert s.bandwidth_limit == 10 * 1024**2
    assert [str(w) for w in s.quiet_hours] == ["23:00-07:00", "12:00-13:30"]
    assert s.quiet_hours[0].contains(time(2, 0))
    assert not s.quiet_hours[0].contains(time(8, 0))
    assert s.rate_limit_rps == 1.5
    assert s.public_base_url == "https://nas.example/"
    assert s.runtime().public_base_url == "https://nas.example"
    assert s.webhook_url == "https://hook.example/x"
    assert s.compat_dm_seg_limit == 500
    assert "compat_dm_seg_limit" not in s.runtime().model_dump()
    assert s.ops_snapshot_interval == timedelta(minutes=10)
    assert s.runtime().disk_min_free_ratio == 0.05
    assert s.runtime().disk_min_free_bytes == int(1.5 * 1024**4)


def test_empty_admin_password_is_none(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_SECRET_KEY", TEST_SECRET)
    monkeypatch.setenv("ADMIN_PASSWORD", "")
    assert Settings().admin_password is None


@pytest.mark.parametrize(
    "secret", [None, "", "   ", "changeme", "CHANGE-ME", "${APP_SECRET_KEY}", "short"]
)
def test_secret_key_rejected(monkeypatch: pytest.MonkeyPatch, secret: str | None) -> None:
    if secret is not None:
        monkeypatch.setenv("APP_SECRET_KEY", secret)
    with pytest.raises(ValidationError, match="app_secret_key"):
        Settings()


def test_secret_not_in_repr() -> None:
    assert TEST_SECRET not in repr(Settings(app_secret_key=TEST_SECRET))


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("poll_interval", "5m"),
        ("download_concurrency", "0"),
        ("rate_limit_rps", "0"),
        ("bandwidth_limit", "fast"),
        ("quiet_hours", "late"),
        ("download_interval", "soon"),
        ("ops_snapshot_interval", "30s"),
        ("disk_min_free_ratio", "1.5"),
        ("disk_min_free_ratio", "-0.1"),
        ("disk_min_free_bytes", "-1"),
        ("disk_min_free_bytes", "lots"),
    ],
)
def test_invalid_runtime_values(field: str, value: str) -> None:
    with pytest.raises(ValidationError):
        Settings(app_secret_key=TEST_SECRET, **{field: value})


def test_parsers() -> None:
    assert parse_duration("90") == timedelta(seconds=90)
    assert parse_duration("2h") == timedelta(hours=2)
    assert parse_duration("1d12h") == timedelta(days=1, hours=12)
    assert parse_size("0") == 0
    assert parse_size("512K") == 512 * 1024
    assert parse_size("1.5MB/s") == int(1.5 * 1024**2)
    assert parse_size("50GiB") == 50 * 1024**3
