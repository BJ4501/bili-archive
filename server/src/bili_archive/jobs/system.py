"""Wires queue, registry, worker and scheduler into the app lifecycle (single event loop)."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from datetime import timedelta

from ..archive.storage import Storage
from ..config import RuntimeSettings
from ..download.export import cleanup_exports
from ..services import AppServices
from ..settings_store import effective_runtime
from .clock import Clock, SystemClock
from .gates import DiskGuard, Gates
from .handlers import default_registry
from .queue import JobQueue
from .registry import JobRegistry
from .scheduler import JobScheduler, Periodic
from .worker import Worker

log = logging.getLogger(__name__)


def maintenance_tasks(services: AppServices) -> list[Periodic]:
    """F-AUTH-3/4/6/7: login check, cookie refresh, fingerprint/ticket and WBI key upkeep."""
    accounts, client = services.accounts, services.client

    async def check_login() -> None:
        if accounts.logged_in:
            await accounts.check_login()

    async def refresh_cookie() -> None:
        if accounts.logged_in:
            await accounts.refresh_if_needed()

    async def wbi_keys() -> None:
        await client.refresh_wbi_keys()

    async def exports() -> None:
        storage = Storage(services.settings.data_dir)
        await asyncio.to_thread(cleanup_exports, storage, time.time())

    return [
        Periodic("fingerprint", timedelta(hours=1), client.ensure_ready),
        Periodic("wbi_keys", timedelta(hours=1), wbi_keys),
        Periodic("login_check", timedelta(hours=6), check_login),
        Periodic("cookie_refresh", timedelta(hours=12), refresh_cookie),
        Periodic("export_cleanup", timedelta(hours=1), exports, uses_api=False),
    ]


class JobSystem:
    def __init__(
        self,
        services: AppServices,
        *,
        registry: JobRegistry | None = None,
        clock: Clock | None = None,
    ) -> None:
        self.services = services
        self.clock = clock or SystemClock()
        self.registry = registry or default_registry()
        self.queue = JobQueue(services.db, self.clock)
        breaker = services.client.breaker
        gates = Gates(
            tz=services.settings.tz,
            breaker=breaker,
            logged_in=lambda: services.accounts.logged_in,
            disk=DiskGuard(services.settings.data_dir),
        )
        self.worker = Worker(
            self.queue,
            self.registry,
            db=services.db,
            clock=self.clock,
            gates=gates,
            runtime=self.runtime,
            services=services,
        )
        self.scheduler = JobScheduler(
            services.db,
            self.queue,
            clock=self.clock,
            runtime=self.runtime,
            periodic=maintenance_tasks(services),
            api_paused=lambda: breaker.paused_for() > 0,
            on_enqueue=self.worker.wake,
        )
        self._tasks: list[asyncio.Task[None]] = []

    def wake(self) -> None:
        self.worker.wake()

    async def runtime(self) -> RuntimeSettings:
        return await effective_runtime(self.services.db, self.services.settings)

    async def start(self) -> None:
        await self.worker.start()
        self._tasks = [
            asyncio.create_task(self.worker.run_forever(), name="job-worker"),
            asyncio.create_task(self.scheduler.run_forever(), name="job-scheduler"),
        ]

    async def stop(self) -> None:
        self.scheduler.stop()
        await self.worker.shutdown()
        for task in self._tasks:
            task.cancel()
        for task in self._tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._tasks = []
