from pathlib import Path

from fastapi.testclient import TestClient

from bili_archive.app import create_app
from bili_archive.config import Settings
from bili_archive.services import AppServices


class RecordingScheduler:
    events: list[str] = []

    def __init__(self, services: AppServices) -> None:
        self.queue = None
        self.worker = None

    def wake(self) -> None:
        pass

    async def start(self) -> None:
        self.events.append("start")

    async def stop(self) -> None:
        self.events.append("stop")


def test_health_and_lifespan(settings: Settings) -> None:
    RecordingScheduler.events = []
    app = create_app(settings, scheduler_factory=RecordingScheduler)
    with TestClient(app) as client:
        assert settings.db_path.exists()
        resp = client.get("/api/health")
        assert resp.status_code == 200
        assert resp.json()["status"] == "ok"
        assert resp.json()["db"] == "ok"
        assert RecordingScheduler.events == ["start"]
    assert RecordingScheduler.events == ["start", "stop"]


def test_startup_creates_config_dirs(settings: Settings) -> None:
    with TestClient(create_app(settings)):
        for path in (settings.backup_dir, settings.log_dir):
            assert Path(path).is_dir()
