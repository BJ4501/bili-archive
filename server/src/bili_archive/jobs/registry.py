"""Job type registry: handler interface and per-type execution traits."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

from ..db.enums import Priority
from .clock import Clock
from .types import JobRequest, JobView

DEFAULT_LEASE = timedelta(minutes=5)


@dataclass
class JobContext:
    """What a handler receives: the job, the clock, the shared services and a lease
    heartbeat that returns False once the job is no longer owned."""

    job: JobView
    clock: Clock
    services: Any
    heartbeat: Callable[[], Awaitable[bool]]


@dataclass
class JobResult:
    """What a handler returns: follow-up jobs to enqueue after success."""

    follow_ups: list[JobRequest] = field(default_factory=list)


Handler = Callable[[JobContext], Awaitable[JobResult | None]]


@dataclass(frozen=True)
class JobSpec:
    """Execution traits of one job type: handler, priority, API use and lease length."""

    type: str
    handler: Handler
    priority: Priority
    uses_api: bool = True
    lease: timedelta = DEFAULT_LEASE


class UnknownJobTypeError(KeyError):
    """Raised by `JobRegistry.get` for a type that was never registered."""


class JobRegistry:
    """Maps job type names to their `JobSpec`."""

    def __init__(self, specs: Iterable[JobSpec] = ()) -> None:
        self._specs: dict[str, JobSpec] = {}
        for spec in specs:
            self.register(spec)

    def register(self, spec: JobSpec) -> None:
        self._specs[spec.type] = spec

    def get(self, job_type: str) -> JobSpec:
        try:
            return self._specs[job_type]
        except KeyError:
            raise UnknownJobTypeError(job_type) from None

    def __contains__(self, job_type: object) -> bool:
        return job_type in self._specs

    @property
    def types(self) -> list[str]:
        return list(self._specs)

    def api_types(self) -> list[str]:
        return [t for t, spec in self._specs.items() if spec.uses_api]

    def max_lease(self) -> timedelta:
        return max((s.lease for s in self._specs.values()), default=DEFAULT_LEASE)
