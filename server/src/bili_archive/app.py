from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import __version__
from .accounts import AccountService
from .admin import AdminAuth
from .alerts import Alerter
from .api import (
    auth,
    bili,
    compat,
    exclusions,
    folders,
    health,
    jobs,
    media,
    ops,
    pages,
    search,
    tokens,
    userscript,
    videos,
)
from .api import settings as settings_api
from .bili import BiliClient
from .config import Settings, get_settings
from .crypto import CredentialCipher
from .db import Database
from .jobs.clock import SystemClock
from .jobs.queue import JobQueue
from .logs import install_file_logging, remove_handler
from .migrate import migrate
from .scheduler import NullScheduler, Scheduler
from .services import AppServices
from .settings_store import effective_runtime
from .tokens import UrlSigner
from .web import install_web

SchedulerFactory = Callable[[AppServices], Scheduler]
CORS_HEADERS = ["Range", "Authorization", "Content-Type"]
CORS_EXPOSED = ["Content-Range", "Accept-Ranges", "Content-Length"]


def _prepare_dirs(settings: Settings) -> None:
    for path in (settings.config_dir, settings.backup_dir, settings.log_dir):
        path.mkdir(parents=True, exist_ok=True)


def create_app(
    settings: Settings | None = None,
    scheduler_factory: SchedulerFactory = NullScheduler,
    bili_transport: httpx.AsyncBaseTransport | None = None,
    webhook_transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    """Build the FastAPI app (composition root).

    Stateless pieces (settings, credential cipher, admin auth, URL signer, CORS, routers
    and the optional web bundle) are attached immediately. Everything that touches the
    database or the network is created in `lifespan`. `scheduler_factory` selects the
    background work (`NullScheduler` by default); the transports let tests mock bilibili
    and webhook HTTP.
    """
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        """Startup: dirs, file logging, migrations (backing up first), `Database`, effective
        runtime settings, `BiliClient`, accounts, admin bootstrap, `Alerter`, then
        `AppServices` and the scheduler, published on `app.state`. `app.state.jobs` is the
        scheduler's queue when it has one, else a standalone `JobQueue` on the same
        database. Shutdown stops the scheduler first, then closes resources it used."""
        _prepare_dirs(settings)
        log_handler = install_file_logging(settings.log_dir)
        await asyncio.to_thread(migrate, settings.db_path, settings.backup_dir)
        db = Database(settings.db_path)
        runtime = await effective_runtime(db, settings)
        client = BiliClient(rate=runtime.rate_limit_rps, tz=settings.tz, transport=bili_transport)
        accounts = AccountService(db, app.state.cipher, client)
        await accounts.start()
        await app.state.admin.initialize(db)

        async def webhook_url() -> str:
            return (await effective_runtime(db, settings)).webhook_url

        alerter = Alerter(webhook_url, transport=webhook_transport)
        services = AppServices(db, settings, client, accounts, alerter=alerter)
        services.disk_thresholds.apply(runtime)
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
            await alerter.aclose()
            await client.aclose()
            await db.dispose()
            remove_handler(log_handler)

    app = FastAPI(title="Bili-Archive", version=__version__, lifespan=lifespan)
    app.state.settings = settings
    app.state.cipher = CredentialCipher(settings.app_secret_key)
    app.state.admin = AdminAuth(settings)
    app.state.url_signer = UrlSigner(settings.app_secret_key)
    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins,
            allow_methods=["GET", "HEAD", "POST", "OPTIONS"],
            allow_headers=CORS_HEADERS,
            expose_headers=CORS_EXPOSED,
            max_age=600,
        )
    for module in (
        health,
        auth,
        tokens,
        bili,
        folders,
        videos,
        exclusions,
        pages,
        media,
        jobs,
        settings_api,
        ops,
        search,
        compat,
        userscript,
    ):
        app.include_router(module.router)
    if settings.web_dist_dir is not None:
        install_web(app, settings.web_dist_dir)
    return app
