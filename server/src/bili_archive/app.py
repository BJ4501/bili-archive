from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI

from . import __version__
from .api import health
from .config import Settings, get_settings
from .crypto import CredentialCipher
from .db import Database
from .migrate import migrate
from .scheduler import NullScheduler, Scheduler

SchedulerFactory = Callable[[Database, Settings], Scheduler]


def _prepare_dirs(settings: Settings) -> None:
    for path in (settings.config_dir, settings.backup_dir, settings.log_dir):
        path.mkdir(parents=True, exist_ok=True)


def create_app(
    settings: Settings | None = None,
    scheduler_factory: SchedulerFactory = NullScheduler,
) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        _prepare_dirs(settings)
        await asyncio.to_thread(migrate, settings.db_path, settings.backup_dir)
        db = Database(settings.db_path)
        scheduler = scheduler_factory(db, settings)
        app.state.db = db
        app.state.scheduler = scheduler
        await scheduler.start()
        try:
            yield
        finally:
            await scheduler.stop()
            await db.dispose()

    app = FastAPI(title="Bili-Archive", version=__version__, lifespan=lifespan)
    app.state.settings = settings
    app.state.cipher = CredentialCipher(settings.app_secret_key)
    app.include_router(health.router)
    return app
