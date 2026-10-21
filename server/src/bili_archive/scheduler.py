from __future__ import annotations

from typing import Protocol

from .jobs.system import JobSystem
from .services import AppServices


class Scheduler(Protocol):
    async def start(self) -> None: ...

    async def stop(self) -> None: ...


class NullScheduler:
    """No background work; used by tests and tooling."""

    def __init__(self, services: AppServices) -> None:
        self.services = services
        self.running = False

    async def start(self) -> None:
        self.running = True

    async def stop(self) -> None:
        self.running = False


def job_system(services: AppServices) -> Scheduler:
    return JobSystem(services)
