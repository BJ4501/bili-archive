"""Persisted enums. String enums are stored by value with a CHECK constraint (`str_enum`);
`Priority` and `ResourceType` (bilibili favourite resource type) are plain integer columns."""

from enum import IntEnum, StrEnum


class AccountMode(StrEnum):
    MAIN = "main"
    ALT = "alt"


class AccountStatus(StrEnum):
    LOGGED_OUT = "logged_out"
    ACTIVE = "active"
    EXPIRED = "expired"


class RemoteStatus(StrEnum):
    NORMAL = "normal"
    REVIEWING = "reviewing"
    INVISIBLE = "invisible"
    DELETED = "deleted"
    REGION_LOCKED = "region_locked"
    CHARGE_ONLY = "charge_only"
    PAID = "paid"
    CONVERTED_PGC = "converted_pgc"


class ArchiveStatus(StrEnum):
    PENDING = "pending"
    PARTIAL = "partial"
    COMPLETE = "complete"
    UNSALVAGEABLE = "unsalvageable"


class TrackKind(StrEnum):
    VIDEO = "video"
    AUDIO = "audio"


class DanmakuSource(StrEnum):
    SEG = "seg"
    XML = "xml"
    HISTORY = "history"


class RefreshTarget(StrEnum):
    DANMAKU = "danmaku"
    COMMENT = "comment"
    META = "meta"
    QUALITY = "quality"


class JobStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


ACTIVE_JOB_STATUSES = (JobStatus.QUEUED, JobStatus.RUNNING)


class Priority(IntEnum):
    """Job priority (F-JOB-1); lower runs first. Stored in `Job.priority` and ordered by
    `JobQueue.claim`; the API rate limiter (F-JOB-4) serves waiters and applies quotas per
    priority; the worker runs `DOWNLOAD` in its own lane, and only that lane is paused by the
    login, disk and quiet-hours gates (F-JOB-3, F-DL-3, F-WEB-6).

    - `RESCUE`: metadata, cover, danmaku and comment snapshots, folder sync (F-JOB-2).
    - `DOWNLOAD`: video download.
    - `FIRST_FETCH`: first complete danmaku / comment fetch.
    - `REFRESH`: periodic refresh.
    - `BACKFILL`: history danmaku and full comments (F-DM-1, F-CM-2).
    """

    RESCUE = 0
    DOWNLOAD = 1
    FIRST_FETCH = 2
    REFRESH = 3
    BACKFILL = 4


class ResourceType(IntEnum):
    VIDEO = 2
