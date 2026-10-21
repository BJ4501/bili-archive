from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI

from . import __version__
from .accounts import AccountService
from .admin import AdminAuth
from .api import auth, bili, folders, health, media, pages, videos
from .bili import BiliClient
from .config import Settings, get_settings
from .crypto import CredentialCipher
from .db import Database
from .jobs.clock import SystemClock
from .jobs.queue import JobQueue
from .migrate import migrate
from .scheduler import NullScheduler, Scheduler
from .services import AppServices
from .settings_store import effective_runtime
from .tokens import UrlSigner

SchedulerFactory = Callable[[AppServices], Scheduler]


def _prepare_dirs(settings: Settings) -> None:
    for path in (settings.config_dir, settings.backup_dir, settings.log_dir):
        path.mkdir(parents=True, exist_ok=True)


def create_app(
    settings: Settings | None = None,
    scheduler_factory: SchedulerFactory = NullScheduler,
    bili_transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        _prepare_dirs(settings)
        await asyncio.to_thread(migrate, settings.db_path, settings.backup_dir)
        db = Database(settings.db_path)
        runtime = await effective_runtime(db, settings)
        client = BiliClient(rate=runtime.rate_limit_rps, tz=settings.tz, transport=bili_transport)
        accounts = AccountService(db, app.state.cipher, client)
        await accounts.start()
        await app.state.admin.initialize(db)
        services = AppServices(db, settings, client, accounts)
        scheduler = scheduler_factory(services)
        app.state.services = services
        app.state.db = db
        app.state.bili = client
        app.state.accounts = accounts
        app.state.scheduler = scheduler
        app.state.jobs = getattr(scheduler, "queue", None) or JobQueue(db, SystemClock())
        await scheduler.start()
        try:
            yield
        finally:
            await scheduler.stop()
            await client.aclose()
            await db.dispose()

    app = FastAPI(title="Bili-Archive", version=__version__, lifespan=lifespan)
    app.state.settings = settings
    app.state.cipher = CredentialCipher(settings.app_secret_key)
    app.state.admin = AdminAuth(settings)
    app.state.url_signer = UrlSigner(settings.app_secret_key)
    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(bili.router)
    app.include_router(folders.router)
    app.include_router(videos.router)
    app.include_router(pages.router)
    app.include_router(media.router)
    return app
