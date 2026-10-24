"""Value types shared by the job queue, registry and handlers."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Any

from ..db.enums import JobStatus, Priority


class JobType(StrEnum):
    """Built-in job type names used in `JobRequest.type` and `JobSpec.type`."""

    RESCUE = "rescue"
    DOWNLOAD = "download"
    DANMAKU = "danmaku"
    COMMENT = "comment"
    META_REFRESH = "meta_refresh"
    QUALITY_PROBE = "quality_probe"
    FOLDER_SYNC = "folder_sync"
    DANMAKU_HISTORY = "danmaku_history"
    COMMENT_FULL = "comment_full"


def dedup_key_for(job_type: str, target: str) -> str:
    """Default dedup key of a job: one active job per type and target."""
    return f"{job_type}:{target}"


@dataclass(frozen=True)
class JobRequest:
    """A job to enqueue; `priority` must be a `Priority` value and `key` is the dedup key."""

    type: str
    target: str
    priority: int
    payload: dict[str, Any] = field(default_factory=dict)
    dedup_key: str | None = None
    run_at: datetime | None = None
    sort_key: int = 0

    def __post_init__(self) -> None:
        Priority(self.priority)

    @property
    def key(self) -> str:
        return self.dedup_key or dedup_key_for(self.type, self.target)


@dataclass(frozen=True)
class JobView:
    """Read-only snapshot of a `Job` row."""

    id: int
    type: str
    target: str
    dedup_key: str
    priority: int
    sort_key: int
    payload: dict[str, Any]
    status: JobStatus
    attempts: int
    next_run_at: datetime
    lease_owner: str | None
    lease_expires_at: datetime | None
    error: str | None
    created_at: datetime


class JobError(Exception):
    """Base class of job queue and handler errors."""


class JobConflictError(JobError):
    """An active job already holds `dedup_key`."""

    def __init__(self, dedup_key: str, active_id: int) -> None:
        super().__init__(f"active job {active_id} already exists for {dedup_key}")
        self.dedup_key = dedup_key
        self.active_id = active_id


class DeferJob(JobError):  # noqa: N818
    """Raised by a handler: requeue at `until` without spending a retry."""

    def __init__(self, until: datetime, reason: str) -> None:
        super().__init__(reason)
        self.until = until
        self.reason = reason


class PermanentJobError(JobError):
    """Raised by a handler: fail immediately, no retries."""
