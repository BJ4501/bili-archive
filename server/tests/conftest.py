from collections.abc import AsyncIterator, Iterator
from pathlib import Path

import pytest
import respx

from bili_archive.bili import BiliClient
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.migrate import migrate

from .bili_fixtures import install_defaults
from .compat_fixtures import compat_api, compat_db  # noqa: F401
from .media_fixtures import MediaSet, build_media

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
    "CORS_ORIGINS",
    "COMPAT_DM_SEG_LIMIT",
    "OPS_SNAPSHOT_INTERVAL",
    "CONFIG_DIR",
    "DATA_DIR",
    "WEB_DIST_DIR",
    "USERSCRIPT_PATH",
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


@pytest.fixture
def bili_mock() -> Iterator[respx.MockRouter]:
    with respx.mock(assert_all_called=False) as mock:
        install_defaults(mock)
        yield mock


@pytest.fixture
async def client() -> AsyncIterator[BiliClient]:
    bili = BiliClient(rate=1000)
    yield bili
    await bili.aclose()


@pytest.fixture(scope="session")
def media(tmp_path_factory: pytest.TempPathFactory) -> MediaSet:
    return build_media(tmp_path_factory.mktemp("media"))
