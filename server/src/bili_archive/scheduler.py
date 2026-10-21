from __future__ import annotations

from typing import Protocol

from .config import Settings
from .db import Database


class Scheduler(Protocol):
    async def start(self) -> None: ...

    async def stop(self) -> None: ...


class NullScheduler:
    """Placeholder until the job scheduler/worker lands (F-JOB)."""

    def __init__(self, db: Database, settings: Settings) -> None:
        self.db = db
        self.settings = settings
        self.running = False

    async def start(self) -> None:
        self.running = True

    async def stop(self) -> None:
        self.running = False
