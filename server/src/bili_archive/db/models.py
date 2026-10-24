"""SQLAlchemy ORM models for the archive index (PRD §3.1).

`Base.metadata` uses `NAMING_CONVENTION` so constraint names stay stable for Alembic. The
FTS5 virtual tables are not modelled here; see `include_name`. The job queue's dedup
invariant lives on `Job`.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    MetaData,
    String,
    Text,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

from .enums import (
    ACTIVE_JOB_STATUSES,
    AccountMode,
    AccountStatus,
    ArchiveStatus,
    DanmakuSource,
    JobStatus,
    RefreshTarget,
    RemoteStatus,
    TrackKind,
)
from .types import UTCDateTime, str_enum, utcnow

NAMING_CONVENTION = {
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    """Declarative base; maps `datetime` to `UTCDateTime` and dict/list to JSON."""

    metadata = MetaData(naming_convention=NAMING_CONVENTION)
    type_annotation_map = {datetime: UTCDateTime, dict[str, Any]: JSON, list[Any]: JSON}


def _active_statuses_sql() -> str:
    return "status IN (" + ", ".join(f"'{s.value}'" for s in ACTIVE_JOB_STATUSES) + ")"


class Account(Base):
    """A bilibili login with encrypted cookie, refresh token and fingerprint; at most one
    row has `is_current` set."""

    __tablename__ = "account"
    __table_args__ = (
        Index(
            "uq_account_is_current", "is_current", unique=True, sqlite_where=text("is_current = 1")
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    mode: Mapped[AccountMode] = mapped_column(str_enum(AccountMode, "account_mode"))
    mid: Mapped[int | None] = mapped_column(BigInteger)
    target_mid: Mapped[int | None] = mapped_column(BigInteger)
    cookie_enc: Mapped[bytes | None] = mapped_column(LargeBinary)
    refresh_token_enc: Mapped[bytes | None] = mapped_column(LargeBinary)
    ua: Mapped[str] = mapped_column(String(512))
    fingerprint_enc: Mapped[bytes | None] = mapped_column(LargeBinary)
    status: Mapped[AccountStatus] = mapped_column(
        str_enum(AccountStatus, "account_status"), default=AccountStatus.LOGGED_OUT
    )
    is_current: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)


class FavoriteFolder(Base):
    """A bilibili favourite folder; `monitored` folders are synced and archived."""

    __tablename__ = "favorite_folder"

    media_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    title: Mapped[str] = mapped_column(String(256), default="")
    owner_mid: Mapped[int | None] = mapped_column(BigInteger)
    monitored: Mapped[bool] = mapped_column(Boolean, default=False)
    quality_policy: Mapped[str | None] = mapped_column(String(32))
    full_comment_mode: Mapped[bool] = mapped_column(Boolean, default=False)
    media_count: Mapped[int | None] = mapped_column(Integer)
    mtime: Mapped[datetime | None]
    last_synced_at: Mapped[datetime | None]

    items: Mapped[list[FavoriteItem]] = relationship(
        back_populates="folder", cascade="all, delete-orphan", passive_deletes=True
    )


class FavoriteItem(Base):
    """Membership of a resource in a `FavoriteFolder`; `unfavorited_at` marks removal
    instead of deleting the row."""

    __tablename__ = "favorite_item"
    __table_args__ = (Index(None, "resource_type", "resource_id"),)

    media_id: Mapped[int] = mapped_column(
        ForeignKey("favorite_folder.media_id", ondelete="CASCADE"), primary_key=True
    )
    resource_type: Mapped[int] = mapped_column(Integer, primary_key=True)
    resource_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    fav_time: Mapped[datetime | None]
    unfavorited_at: Mapped[datetime | None]

    folder: Mapped[FavoriteFolder] = relationship(back_populates="items")


class Video(Base):
    """An archived video keyed by `aid`, with remote and archive status and comment fetch
    progress. `remote_status_candidate` / `remote_status_hits` debounce status changes."""

    __tablename__ = "video"

    aid: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    bvid: Mapped[str] = mapped_column(String(16), unique=True)
    owner_mid: Mapped[int | None] = mapped_column(BigInteger, index=True)
    pubdate: Mapped[datetime | None]
    duration: Mapped[int | None] = mapped_column(Integer)
    remote_status: Mapped[RemoteStatus] = mapped_column(
        str_enum(RemoteStatus, "remote_status"), default=RemoteStatus.NORMAL, index=True
    )
    remote_status_candidate: Mapped[RemoteStatus | None] = mapped_column(
        str_enum(RemoteStatus, "remote_status_candidate")
    )
    remote_status_hits: Mapped[int] = mapped_column(Integer, default=0)
    archive_status: Mapped[ArchiveStatus] = mapped_column(
        str_enum(ArchiveStatus, "archive_status"), default=ArchiveStatus.PENDING, index=True
    )
    incomplete_reason: Mapped[str | None] = mapped_column(String(32))
    comment_fetched_at: Mapped[datetime | None]
    comment_partial: Mapped[bool | None] = mapped_column(Boolean)
    comment_total: Mapped[int | None] = mapped_column(Integer)
    comment_full_fetched_at: Mapped[datetime | None]
    comment_full_capped: Mapped[bool | None] = mapped_column(Boolean)
    first_seen_at: Mapped[datetime] = mapped_column(default=utcnow)
    last_checked_at: Mapped[datetime | None]

    revisions: Mapped[list[VideoRevision]] = relationship(
        back_populates="video", cascade="all, delete-orphan", passive_deletes=True
    )
    pages: Mapped[list[Page]] = relationship(
        back_populates="video", cascade="all, delete-orphan", passive_deletes=True
    )


class VideoRevision(Base):
    """Snapshot of a video's title, description, tags, cover and raw metadata; the latest
    revision is the current one."""

    __tablename__ = "video_revision"
    __table_args__ = (Index(None, "aid", "captured_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    aid: Mapped[int] = mapped_column(ForeignKey("video.aid", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column(Text, default="")
    desc: Mapped[str] = mapped_column(Text, default="")
    cover_path: Mapped[str | None] = mapped_column(String(512))
    tags_json: Mapped[list[Any]] = mapped_column(default=list)
    raw_json: Mapped[dict[str, Any]] = mapped_column(default=dict)
    captured_at: Mapped[datetime] = mapped_column(default=utcnow)

    video: Mapped[Video] = relationship(back_populates="revisions")


class Page(Base):
    """One part (`cid`) of a `Video`, with its history danmaku backfill progress."""

    __tablename__ = "page"
    __table_args__ = (Index(None, "aid", "page_no"),)

    cid: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    aid: Mapped[int] = mapped_column(ForeignKey("video.aid", ondelete="CASCADE"))
    page_no: Mapped[int] = mapped_column(Integer)
    part_title: Mapped[str] = mapped_column(Text, default="")
    duration: Mapped[int | None] = mapped_column(Integer)
    first_seen_at: Mapped[datetime] = mapped_column(default=utcnow)
    removed_at: Mapped[datetime | None]
    history_backfill_to: Mapped[str | None] = mapped_column(Text)
    history_done_at: Mapped[datetime | None]

    video: Mapped[Video] = relationship(back_populates="pages")
    tracks: Mapped[list[MediaTrack]] = relationship(
        back_populates="page", cascade="all, delete-orphan", passive_deletes=True
    )


class MediaTrack(Base):
    """A downloaded video or audio stream file of a `Page`."""

    __tablename__ = "media_track"
    __table_args__ = (Index(None, "cid", "kind"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    cid: Mapped[int] = mapped_column(ForeignKey("page.cid", ondelete="CASCADE"))
    kind: Mapped[TrackKind] = mapped_column(str_enum(TrackKind, "track_kind"))
    bili_id: Mapped[int] = mapped_column(Integer)
    codecid: Mapped[int | None] = mapped_column(Integer)
    codecs: Mapped[str | None] = mapped_column(String(64))
    bandwidth: Mapped[int | None] = mapped_column(Integer)
    width: Mapped[int | None] = mapped_column(Integer)
    height: Mapped[int | None] = mapped_column(Integer)
    frame_rate: Mapped[str | None] = mapped_column(String(32))
    init_range: Mapped[str | None] = mapped_column(String(32))
    index_range: Mapped[str | None] = mapped_column(String(32))
    path: Mapped[str] = mapped_column(String(1024), unique=True)
    size: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    is_primary: Mapped[bool] = mapped_column(Boolean, default=True)

    page: Mapped[Page] = relationship(back_populates="tracks")


class Danmaku(Base):
    """A danmaku of a `Page`, keyed by bilibili `dmid`; the sender is kept only as `mid_hash`."""

    __tablename__ = "danmaku"
    __table_args__ = (Index(None, "cid", "progress_ms"),)

    dmid: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    cid: Mapped[int] = mapped_column(ForeignKey("page.cid", ondelete="CASCADE"))
    progress_ms: Mapped[int] = mapped_column(Integer, default=0)
    mode: Mapped[int] = mapped_column(Integer, default=1)
    fontsize: Mapped[int] = mapped_column(Integer, default=25)
    color: Mapped[int] = mapped_column(Integer, default=0xFFFFFF)
    ctime: Mapped[datetime | None]
    mid_hash: Mapped[str | None] = mapped_column(String(32))
    content: Mapped[str] = mapped_column(Text, default="")
    pool: Mapped[int] = mapped_column(Integer, default=0)
    weight: Mapped[int] = mapped_column(Integer, default=0)
    attr: Mapped[int] = mapped_column(Integer, default=0)
    source: Mapped[DanmakuSource] = mapped_column(str_enum(DanmakuSource, "danmaku_source"))
    first_seen_at: Mapped[datetime] = mapped_column(default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(default=utcnow)


class Comment(Base):
    """A comment keyed by bilibili `rpid` on subject (`type`, `oid`), with its raw payload
    stored zstd-compressed."""

    __tablename__ = "comment"
    __table_args__ = (
        Index(None, "type", "oid", "root"),
        Index(None, "type", "oid", "like"),
        Index(None, "type", "oid", "ctime"),
    )

    rpid: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    type: Mapped[int] = mapped_column(Integer, default=1)
    oid: Mapped[int] = mapped_column(BigInteger)
    root: Mapped[int] = mapped_column(BigInteger, default=0)
    parent: Mapped[int] = mapped_column(BigInteger, default=0)
    dialog: Mapped[int] = mapped_column(BigInteger, default=0)
    mid: Mapped[int | None] = mapped_column(BigInteger)
    content: Mapped[str] = mapped_column(Text, default="")
    like: Mapped[int] = mapped_column(Integer, default=0)
    ctime: Mapped[datetime | None]
    reply_count: Mapped[int] = mapped_column(Integer, default=0)
    flags: Mapped[int] = mapped_column(Integer, default=0)
    first_seen_at: Mapped[datetime] = mapped_column(default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(default=utcnow)
    raw_json_zst: Mapped[bytes | None] = mapped_column(LargeBinary)


class BiliUser(Base):
    """Cached name and avatar of a bilibili user."""

    __tablename__ = "bili_user"

    mid: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    uname: Mapped[str] = mapped_column(String(128), default="")
    face_url: Mapped[str | None] = mapped_column(String(512))
    face_path: Mapped[str | None] = mapped_column(String(512))
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)


class RefreshSchedule(Base):
    """Next periodic refresh of one target; consumed by `due_schedules` and `decide`."""

    __tablename__ = "refresh_schedule"

    target_type: Mapped[RefreshTarget] = mapped_column(
        str_enum(RefreshTarget, "refresh_target"), primary_key=True
    )
    target_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    next_run_at: Mapped[datetime] = mapped_column(index=True)
    interval_policy: Mapped[str] = mapped_column(String(64), default="default")
    last_ok_at: Mapped[datetime | None]


class Job(Base):
    """Row of the DB-backed job queue (F-JOB-6) managed by `JobQueue`.

    Dedup invariant: the partial unique index `uq_job_active_dedup_key` allows at most one
    row per `dedup_key` whose status is in `ACTIVE_JOB_STATUSES`. It is the final guarantee
    that a target has a single active job; the lookups in `JobQueue.enqueue_in` and
    `JobQueue.retry` are only the fast path that merges into or reports the existing job.
    Any writer that bypasses them gets an integrity error instead of a duplicate.
    Finished rows (succeeded, failed, cancelled) are outside the index and may repeat.
    """

    __tablename__ = "job"
    __table_args__ = (
        CheckConstraint("priority BETWEEN 0 AND 4", name="priority_range"),
        CheckConstraint("attempts >= 0", name="attempts_non_negative"),
        Index(
            "uq_job_active_dedup_key",
            "dedup_key",
            unique=True,
            sqlite_where=text(_active_statuses_sql()),
        ),
        Index(None, "status", "priority", "next_run_at"),
        Index(None, "lease_expires_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    type: Mapped[str] = mapped_column(String(64))
    target: Mapped[str] = mapped_column(String(128))
    dedup_key: Mapped[str] = mapped_column(String(256))
    priority: Mapped[int] = mapped_column(Integer)
    sort_key: Mapped[int] = mapped_column(BigInteger, default=0, server_default="0")
    payload_json: Mapped[dict[str, Any]] = mapped_column(default=dict)
    status: Mapped[JobStatus] = mapped_column(
        str_enum(JobStatus, "job_status"), default=JobStatus.QUEUED
    )
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    next_run_at: Mapped[datetime] = mapped_column(default=utcnow)
    lease_owner: Mapped[str | None] = mapped_column(String(128))
    lease_expires_at: Mapped[datetime | None]
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class StatSnapshot(Base):
    """Video statistics (views, likes, coins, ...) captured at one point in time."""

    __tablename__ = "stat_snapshot"

    aid: Mapped[int] = mapped_column(ForeignKey("video.aid", ondelete="CASCADE"), primary_key=True)
    captured_at: Mapped[datetime] = mapped_column(primary_key=True, default=utcnow)
    view: Mapped[int | None] = mapped_column(BigInteger)
    like: Mapped[int | None] = mapped_column(BigInteger)
    coin: Mapped[int | None] = mapped_column(BigInteger)
    fav: Mapped[int | None] = mapped_column(BigInteger)
    danmaku: Mapped[int | None] = mapped_column(BigInteger)
    reply: Mapped[int | None] = mapped_column(BigInteger)


class OpsMetricSnapshot(Base):
    """M3 ops curves: one sampled payload per capture (F-WEB-6)."""

    __tablename__ = "ops_metric_snapshot"

    captured_at: Mapped[datetime] = mapped_column(primary_key=True)
    payload_json: Mapped[dict[str, Any]] = mapped_column()


class SyncExclusion(Base):
    """F-FAV-7: manually deleted videos skipped by every sync; title is a snapshot."""

    __tablename__ = "sync_exclusion"

    aid: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    bvid: Mapped[str] = mapped_column(String(16))
    title: Mapped[str | None] = mapped_column(Text)
    reason: Mapped[str] = mapped_column(String(16), default="manual", server_default="manual")
    created_at: Mapped[datetime] = mapped_column(default=utcnow)


class ApiToken(Base):
    """API token for external clients; only the hash is stored, `revoked_at` disables it."""

    __tablename__ = "api_token"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(128))
    scopes: Mapped[list[Any]] = mapped_column(default=list)
    hash: Mapped[str] = mapped_column(String(128), unique=True)
    created_at: Mapped[datetime] = mapped_column(default=utcnow)
    revoked_at: Mapped[datetime | None]


class Setting(Base):
    """One runtime setting stored as JSON by key."""

    __tablename__ = "setting"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value_json: Mapped[Any] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(default=utcnow, onupdate=utcnow)
