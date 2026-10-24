"""Wires queue, registry, worker and scheduler into the app lifecycle (single event loop)."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from datetime import timedelta
from typing import Any

from ..alerts import Alerter, Watchdog
from ..archive.storage import Storage
from ..backup import daily_backup
from ..config import RuntimeSettings
from ..download.export import cleanup_exports
from ..jobs.clock import Clock, SystemClock
from ..jobs.gates import DiskGuard, Gates
from ..jobs.queue import JobQueue
from ..jobs.registry import JobRegistry
from ..ops_series import record_ops_snapshot
from ..services import AppServices
from ..settings_store import effective_runtime
from .full_comments import sweep_full_comments
from .handlers import default_registry
from .history import sweep_history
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

    async def backup() -> None:
        settings = services.settings
        await asyncio.to_thread(daily_backup, settings.db_path, settings.backup_dir)

    tasks = [
        Periodic("fingerprint", timedelta(hours=1), client.ensure_ready),
        Periodic("wbi_keys", timedelta(hours=1), wbi_keys),
        Periodic("login_check", timedelta(hours=6), check_login),
        Periodic("cookie_refresh", timedelta(hours=12), refresh_cookie),
        Periodic("export_cleanup", timedelta(hours=1), exports, uses_api=False),
        Periodic("db_backup", timedelta(hours=1), backup, uses_api=False, jitter=0.0),
    ]
    if services.alerter is not None:
        watchdog = build_watchdog(services, services.alerter)
        tasks.append(Periodic("watchdog", timedelta(minutes=1), watchdog.check, uses_api=False))
    return tasks


def ops_snapshot_task(services: AppServices, queue: JobQueue, clock: Clock) -> Periodic:
    """M3 ops curves: sample library/queue/disk/endpoint metrics outside the job queue."""

    async def capture() -> None:
        await record_ops_snapshot(
            services.db,
            now=clock.now(),
            data_dir=services.settings.data_dir,
            counts=await queue.counts(),
            endpoints=services.client.stats.snapshot(),
        )

    interval = services.settings.ops_snapshot_interval
    return Periodic("ops_snapshot", interval, capture, uses_api=False, jitter=0.0)


def build_watchdog(services: AppServices, alerter: Alerter) -> Watchdog:
    accounts = services.accounts

    async def account_state() -> dict[str, Any]:
        account = await accounts.current()
        return {
            "status": account.status.value,
            "mode": account.mode.value,
            "mid": account.mid,
            "refresh_error": accounts.runtime.refresh_error,
        }

    return Watchdog(
        alerter,
        account_status=account_state,
        breaker=services.client.breaker,
        endpoint_stats=services.client.stats.snapshot,
        failure_streak=services.outcomes.failure_streak,
        disk=DiskGuard(services.settings.data_dir, thresholds=services.disk_thresholds),
    )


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
        self.gates = Gates(
            tz=services.settings.tz,
            breaker=breaker,
            logged_in=lambda: services.accounts.logged_in,
            disk=DiskGuard(services.settings.data_dir, thresholds=services.disk_thresholds),
        )
        self.worker = Worker(
            self.queue,
            self.registry,
            db=services.db,
            clock=self.clock,
            gates=self.gates,
            runtime=self.runtime,
            services=services,
            outcomes=services.outcomes,
        )
        self.scheduler = JobScheduler(
            services.db,
            self.queue,
            clock=self.clock,
            runtime=self.runtime,
            periodic=[
                *maintenance_tasks(services),
                ops_snapshot_task(services, self.queue, self.clock),
            ],
            api_paused=lambda: breaker.paused_for() > 0,
            on_enqueue=self.worker.wake,
        )
        self._tasks: list[asyncio.Task[None]] = []

    def wake(self) -> None:
        self.worker.wake()

    async def cancel(self, job_id: int) -> bool:
        return await self.worker.cancel(job_id)

    async def runtime(self) -> RuntimeSettings:
        return await effective_runtime(self.services.db, self.services.settings)

    async def start(self) -> None:
        await self.worker.start()
        await self.sweep_history()
        await self.sweep_full_comments()
        self._tasks = [
            asyncio.create_task(self.worker.run_forever(), name="job-worker"),
            asyncio.create_task(self.scheduler.run_forever(), name="job-scheduler"),
        ]

    async def sweep_history(self) -> None:
        """F-DM-1: once per start, so backfills missed while disabled or before M3 get queued."""
        if not (await self.runtime()).history_danmaku_enabled:
            return
        if swept := await sweep_history(self.services.db, self.queue):
            log.info("queued %d history danmaku backfills", len(swept))

    async def sweep_full_comments(self) -> None:
        """F-CM-2: once per start, for walks missed before M3 or by folder sync changes."""
        if swept := await sweep_full_comments(self.services.db, self.queue):
            log.info("queued %d full comment walks", len(swept))

    async def stop(self) -> None:
        self.scheduler.stop()
        await self.worker.shutdown()
        for task in self._tasks:
            task.cancel()
        for task in self._tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._tasks = []
