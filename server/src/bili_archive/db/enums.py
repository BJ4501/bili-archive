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
    RESCUE = 0
    DOWNLOAD = 1
    FIRST_FETCH = 2
    REFRESH = 3
    BACKFILL = 4


class ResourceType(IntEnum):
    VIDEO = 2
