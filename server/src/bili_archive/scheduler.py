"""Composition-root `Scheduler` Protocol and its factories (`NullScheduler`, `job_system`)."""

from __future__ import annotations

from typing import Protocol

from .jobs.queue import JobQueue
from .runtime.system import JobSystem
from .runtime.worker import Worker
from .services import AppServices


class Scheduler(Protocol):
    """Background-work lifecycle started and stopped by the app lifespan.

    `create_app` takes a factory of `AppServices -> Scheduler`: `NullScheduler` (the
    default, for tests and tooling) or `job_system`, which returns the `JobSystem` that
    wires queue, worker and the job-orchestration `JobScheduler`. The two names differ:
    this Protocol is the composition-root lifecycle, while `JobScheduler` is one loop inside
    `JobSystem` that enqueues folder polls and due refreshes and runs periodic maintenance.

    `queue` and `worker` are None when there is no background work; `wake` nudges the
    worker after an API enqueue and is a no-op then.
    """

    @property
    def queue(self) -> JobQueue | None: ...

    @property
    def worker(self) -> Worker | None: ...

    def wake(self) -> None: ...

    async def start(self) -> None: ...

    async def stop(self) -> None: ...


class NullScheduler:
    """No background work; used by tests and tooling."""

    def __init__(self, services: AppServices) -> None:
        self.services = services
        self.running = False
        self.queue: JobQueue | None = None
        self.worker: Worker | None = None

    def wake(self) -> None:
        pass

    async def start(self) -> None:
        self.running = True

    async def stop(self) -> None:
        self.running = False


def job_system(services: AppServices) -> Scheduler:
    """Production scheduler factory: the full `JobSystem`."""
    return JobSystem(services)
