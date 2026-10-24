from datetime import timedelta

import pytest
from pydantic import ValidationError

from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.settings_store import UnknownSettingError, effective_runtime, update_overrides


async def test_env_values_without_overrides(db: Database, settings: Settings) -> None:
    runtime = await effective_runtime(db, settings)
    assert runtime.poll_interval == timedelta(minutes=30)


async def test_db_overrides_env(db: Database, settings: Settings) -> None:
    await update_overrides(db, settings, {"poll_interval": "45m", "download_concurrency": 2})
    runtime = await effective_runtime(db, settings)
    assert runtime.poll_interval == timedelta(minutes=45)
    assert runtime.download_concurrency == 2
    assert runtime.download_interval == settings.download_interval


async def test_history_danmaku_can_be_disabled(db: Database, settings: Settings) -> None:
    assert (await effective_runtime(db, settings)).history_danmaku_enabled is True
    await update_overrides(db, settings, {"history_danmaku_enabled": False})
    assert (await effective_runtime(db, settings)).history_danmaku_enabled is False


async def test_override_removal_restores_env(db: Database, settings: Settings) -> None:
    await update_overrides(db, settings, {"rate_limit_rps": 2})
    await update_overrides(db, settings, {"rate_limit_rps": None})
    assert (await effective_runtime(db, settings)).rate_limit_rps == 0.5


async def test_override_roundtrip_of_complex_types(db: Database, settings: Settings) -> None:
    await update_overrides(db, settings, {"quiet_hours": "01:00-06:00", "bandwidth_limit": "2M"})
    runtime = await effective_runtime(db, settings)
    assert [str(w) for w in runtime.quiet_hours] == ["01:00-06:00"]
    assert runtime.bandwidth_limit == 2 * 1024**2


async def test_disk_thresholds_override(db: Database, settings: Settings) -> None:
    runtime = await update_overrides(
        db, settings, {"disk_min_free_ratio": 0.2, "disk_min_free_bytes": "10G"}
    )
    assert (runtime.disk_min_free_ratio, runtime.disk_min_free_bytes) == (0.2, 10 * 1024**3)
    with pytest.raises(ValidationError):
        await update_overrides(db, settings, {"disk_min_free_ratio": 2})


async def test_invalid_override_rejected_and_not_stored(db: Database, settings: Settings) -> None:
    with pytest.raises(ValidationError):
        await update_overrides(db, settings, {"poll_interval": "1m"})
    assert (await effective_runtime(db, settings)).poll_interval == timedelta(minutes=30)


async def test_unknown_or_protected_key_rejected(db: Database, settings: Settings) -> None:
    with pytest.raises(UnknownSettingError):
        await update_overrides(db, settings, {"app_secret_key": "x" * 32})
