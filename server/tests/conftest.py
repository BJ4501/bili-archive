from collections.abc import AsyncIterator, Iterator
from pathlib import Path

import pytest

from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.migrate import migrate

TEST_SECRET = "test-secret-key-0123456789abcdef"
ENV_KEYS = (
    "APP_SECRET_KEY",
    "ADMIN_PASSWORD",
    "TZ",
    "PUID",
    "PGID",
    "POLL_INTERVAL",
    "DOWNLOAD_INTERVAL",
    "DOWNLOAD_CONCURRENCY",
    "BANDWIDTH_LIMIT",
    "QUIET_HOURS",
    "RATE_LIMIT_RPS",
    "PUBLIC_BASE_URL",
    "WEBHOOK_URL",
    "CONFIG_DIR",
    "DATA_DIR",
)


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    for key in ENV_KEYS:
        monkeypatch.delenv(key, raising=False)
    yield


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        app_secret_key=TEST_SECRET,
        config_dir=tmp_path / "config",
        data_dir=tmp_path / "data",
    )


@pytest.fixture
async def db(settings: Settings) -> AsyncIterator[Database]:
    migrate(settings.db_path, settings.backup_dir)
    database = Database(settings.db_path)
    yield database
    await database.dispose()
