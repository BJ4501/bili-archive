"""Composition-root `Scheduler` Protocol and its factories (`NullScheduler`, `job_system`)."""

from __future__ import annotations

from typing import Protocol

from .runtime.system import JobSystem
from .services import AppServices


class Scheduler(Protocol):
    """Background-work lifecycle started and stopped by the app lifespan.

    `create_app` takes a factory of `AppServices -> Scheduler`: `NullScheduler` (the
    default, for tests and tooling) or `job_system`, which returns the `JobSystem` that
    wires queue, worker and the job-orchestration `JobScheduler`. The two names differ:
    this Protocol is the composition-root lifecycle, while `JobScheduler` is one loop inside
    `JobSystem` that enqueues folder polls and due refreshes and runs periodic maintenance.
    """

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
    """Production scheduler factory: the full `JobSystem`."""
    return JobSystem(services)
