"""Scheduler: favourite-folder polling (F-FAV-2), refresh_schedule driven jobs (F-DM-4, F-CM-4,
F-FAV-5, F-DL-11) and periodic maintenance (credential, fingerprint, WBI)."""

from __future__ import annotations

import logging
import random
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import Database
from ..db.enums import Priority, ResourceType
from ..db.models import FavoriteFolder, FavoriteItem, RefreshSchedule, Video
from ..jobs.clock import Clock
from ..jobs.ordering import FOLDER_SYNC
from ..jobs.policy import DAY, jittered
from ..jobs.queue import JobQueue
from ..jobs.schedules import VideoHeat, decide, due_schedules
from ..jobs.types import JobRequest, JobType, JobView
from ..settings_store import get_value, put_value
from .worker import RuntimeProvider

log = logging.getLogger(__name__)

FULL_SYNC_KEY = "scheduler.folder_full_sync"
FULL_SYNC_EVERY = DAY
REFRESH_BATCH = 200
MAX_IDLE = 60.0


@dataclass
class Periodic:
    name: str
    interval: timedelta
    action: Callable[[], Awaitable[Any]]
    uses_api: bool = True
    jitter: float = 0.1
    next_at: datetime | None = field(default=None, compare=False)


async def video_heat(session: AsyncSession, aids: Sequence[int]) -> dict[int, VideoHeat]:
    fav = (
        select(FavoriteItem.resource_id, func.max(FavoriteItem.fav_time).label("fav_time"))
        .where(FavoriteItem.resource_type == ResourceType.VIDEO, FavoriteItem.resource_id.in_(aids))
        .group_by(FavoriteItem.resource_id)
        .subquery()
    )
    query = select(Video.aid, Video.pubdate, Video.remote_status, fav.c.fav_time).outerjoin(
        fav, fav.c.resource_id == Video.aid
    )
    rows = await session.execute(query.where(Video.aid.in_(aids)))
    return {aid: VideoHeat(pub, fav_time, status) for aid, pub, status, fav_time in rows}


class JobScheduler:
    """Job-orchestration loop owned by `JobSystem`: each `tick` enqueues due folder polls
    and refresh-schedule jobs, then runs the `Periodic` maintenance tasks. Distinct from
    the composition-root `Scheduler` Protocol, which is the whole background lifecycle."""

    def __init__(
        self,
        db: Database,
        queue: JobQueue,
        *,
        clock: Clock,
        runtime: RuntimeProvider,
        periodic: Sequence[Periodic] = (),
        api_paused: Callable[[], bool] = lambda: False,
        on_enqueue: Callable[[], None] = lambda: None,
        rng: Callable[[], float] = random.random,
        batch: int = REFRESH_BATCH,
    ) -> None:
        self.db = db
        self.queue = queue
        self.clock = clock
        self.runtime = runtime
        self.periodic = list(periodic)
        self.api_paused = api_paused
        self.on_enqueue = on_enqueue
        self.rng = rng
        self.batch = batch
        self.folder_due: dict[int, datetime] = {}
        self._stopping = False

    async def tick(self) -> list[JobView]:
        now = self.clock.now()
        created = await self.poll_folders(now)
        created += await self.enqueue_due_refreshes(now)
        await self.run_periodic(now)
        if created:
            self.on_enqueue()
        return created

    async def poll_folders(self, now: datetime) -> list[JobView]:
        """Enqueue a `JobType.FOLDER_SYNC` at `Priority.RESCUE` for each monitored folder
        that is due (F-FAV-2); returns only newly created jobs.

        Due times live in memory (`folder_due`), seeded from `last_synced_at` and advanced
        by the jittered poll interval. A sync is marked `full` once per `FULL_SYNC_EVERY`;
        the last full time is persisted under `FULL_SYNC_KEY` only when the enqueued job
        actually carries the flag. Runs in one `Database.write` transaction.
        """
        interval = (await self.runtime()).poll_interval
        async with self.db.write() as session:
            folders = list(
                await session.scalars(select(FavoriteFolder).where(FavoriteFolder.monitored))
            )
            full_sync = dict(await get_value(session, FULL_SYNC_KEY) or {})
            monitored = {f.media_id for f in folders}
            for media_id in set(self.folder_due) - monitored:
                del self.folder_due[media_id]
            created = []
            for folder in folders:
                due = self.folder_due.get(folder.media_id) or self._initial_due(
                    folder, interval, now
                )
                if due > now:
                    self.folder_due[folder.media_id] = due
                    continue
                self.folder_due[folder.media_id] = now + jittered(interval, self.rng)
                key = str(folder.media_id)
                payload: dict[str, Any] = {"media_id": folder.media_id}
                last_full = full_sync.get(key)
                if last_full is None or now - datetime.fromisoformat(last_full) >= FULL_SYNC_EVERY:
                    payload["full"] = True
                job, new = await self.queue.enqueue_in(
                    session,
                    JobRequest(
                        JobType.FOLDER_SYNC, key, Priority.RESCUE, payload, sort_key=FOLDER_SYNC
                    ),
                )
                if payload.get("full") and job.payload.get("full"):
                    full_sync[key] = now.isoformat()
                if new:
                    created.append(job)
            await put_value(session, FULL_SYNC_KEY, full_sync)
        return created

    def _initial_due(self, folder: FavoriteFolder, interval: timedelta, now: datetime) -> datetime:
        if folder.last_synced_at is None:
            return now
        return folder.last_synced_at + jittered(interval, self.rng)

    async def enqueue_due_refreshes(self, now: datetime) -> list[JobView]:
        created = []
        async with self.db.write() as session:
            rows = await due_schedules(session, now, self.batch)
            aids = {row.target_id: int(row.target_id) for row in rows if row.target_id.isdigit()}
            heat = await video_heat(session, list(aids.values()))
            for row in rows:
                aid = aids.get(row.target_id)
                decision = decide(row, None if aid is None else heat.get(aid), now)
                if decision.request is not None:
                    job, new = await self.queue.enqueue_in(session, decision.request)
                    if new:
                        created.append(job)
                if decision.next_run_at is None:
                    await session.execute(
                        delete(RefreshSchedule).where(
                            RefreshSchedule.target_type == row.target_type,
                            RefreshSchedule.target_id == row.target_id,
                        )
                    )
                else:
                    row.next_run_at = decision.next_run_at
                    row.interval_policy = decision.policy
        return created

    async def run_periodic(self, now: datetime) -> None:
        for task in self.periodic:
            if task.next_at is not None and now < task.next_at:
                continue
            if task.uses_api and self.api_paused():
                continue
            task.next_at = now + jittered(task.interval, self.rng, task.jitter)
            try:
                await task.action()
            except Exception as exc:
                log.warning("periodic %s failed: %r", task.name, exc)

    async def run_forever(self) -> None:
        while not self._stopping:
            try:
                await self.tick()
            except Exception:
                log.exception("scheduler tick failed")
            await self.clock.sleep(MAX_IDLE)

    def stop(self) -> None:
        self._stopping = True
