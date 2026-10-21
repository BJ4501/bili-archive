"""initial schema

Revision ID: 0001
Revises:
Create Date: 2026-10-21 00:12:54.229457
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import bili_archive.db.types

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "account",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column(
            "mode",
            sa.Enum("main", "alt", name="account_mode", native_enum=False, create_constraint=True),
            nullable=False,
        ),
        sa.Column("mid", sa.BigInteger(), nullable=True),
        sa.Column("target_mid", sa.BigInteger(), nullable=True),
        sa.Column("cookie_enc", sa.LargeBinary(), nullable=True),
        sa.Column("refresh_token_enc", sa.LargeBinary(), nullable=True),
        sa.Column("ua", sa.String(length=512), nullable=False),
        sa.Column("fingerprint_enc", sa.LargeBinary(), nullable=True),
        sa.Column(
            "status",
            sa.Enum(
                "logged_out",
                "active",
                "expired",
                name="account_status",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=False,
        ),
        sa.Column("is_current", sa.Boolean(), nullable=False),
        sa.Column("updated_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_account")),
    )
    with op.batch_alter_table("account", schema=None) as batch_op:
        batch_op.create_index(
            "uq_account_is_current",
            ["is_current"],
            unique=True,
            sqlite_where=sa.text("is_current = 1"),
        )

    op.create_table(
        "api_token",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("scopes", sa.JSON(), nullable=False),
        sa.Column("hash", sa.String(length=128), nullable=False),
        sa.Column("created_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("revoked_at", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_api_token")),
        sa.UniqueConstraint("hash", name=op.f("uq_api_token_hash")),
    )
    op.create_table(
        "bili_user",
        sa.Column("mid", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("uname", sa.String(length=128), nullable=False),
        sa.Column("face_path", sa.String(length=512), nullable=True),
        sa.Column("updated_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("mid", name=op.f("pk_bili_user")),
    )
    op.create_table(
        "comment",
        sa.Column("rpid", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("type", sa.Integer(), nullable=False),
        sa.Column("oid", sa.BigInteger(), nullable=False),
        sa.Column("root", sa.BigInteger(), nullable=False),
        sa.Column("parent", sa.BigInteger(), nullable=False),
        sa.Column("dialog", sa.BigInteger(), nullable=False),
        sa.Column("mid", sa.BigInteger(), nullable=True),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("like", sa.Integer(), nullable=False),
        sa.Column("ctime", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.Column("reply_count", sa.Integer(), nullable=False),
        sa.Column("flags", sa.Integer(), nullable=False),
        sa.Column("first_seen_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("last_seen_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("raw_json_zst", sa.LargeBinary(), nullable=True),
        sa.PrimaryKeyConstraint("rpid", name=op.f("pk_comment")),
    )
    with op.batch_alter_table("comment", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_comment_type_oid_ctime"), ["type", "oid", "ctime"], unique=False
        )
        batch_op.create_index(
            batch_op.f("ix_comment_type_oid_like"), ["type", "oid", "like"], unique=False
        )
        batch_op.create_index(
            batch_op.f("ix_comment_type_oid_root"), ["type", "oid", "root"], unique=False
        )

    op.create_table(
        "favorite_folder",
        sa.Column("media_id", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("title", sa.String(length=256), nullable=False),
        sa.Column("owner_mid", sa.BigInteger(), nullable=True),
        sa.Column("monitored", sa.Boolean(), nullable=False),
        sa.Column("quality_policy", sa.String(length=32), nullable=True),
        sa.Column("full_comment_mode", sa.Boolean(), nullable=False),
        sa.Column("media_count", sa.Integer(), nullable=True),
        sa.Column("mtime", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.Column("last_synced_at", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.PrimaryKeyConstraint("media_id", name=op.f("pk_favorite_folder")),
    )
    op.create_table(
        "job",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("type", sa.String(length=64), nullable=False),
        sa.Column("target", sa.String(length=128), nullable=False),
        sa.Column("dedup_key", sa.String(length=256), nullable=False),
        sa.Column("priority", sa.Integer(), nullable=False),
        sa.Column("payload_json", sa.JSON(), nullable=False),
        sa.Column(
            "status",
            sa.Enum(
                "queued",
                "running",
                "succeeded",
                "failed",
                "cancelled",
                name="job_status",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=False,
        ),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("next_run_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("lease_owner", sa.String(length=128), nullable=True),
        sa.Column("lease_expires_at", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.CheckConstraint("attempts >= 0", name=op.f("ck_job_attempts_non_negative")),
        sa.CheckConstraint("priority BETWEEN 0 AND 4", name=op.f("ck_job_priority_range")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_job")),
    )
    with op.batch_alter_table("job", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_job_lease_expires_at"), ["lease_expires_at"], unique=False
        )
        batch_op.create_index(
            batch_op.f("ix_job_status_priority_next_run_at"),
            ["status", "priority", "next_run_at"],
            unique=False,
        )
        batch_op.create_index(
            "uq_job_active_dedup_key",
            ["dedup_key"],
            unique=True,
            sqlite_where=sa.text("status IN ('queued', 'running')"),
        )

    op.create_table(
        "refresh_schedule",
        sa.Column(
            "target_type",
            sa.Enum(
                "danmaku",
                "comment",
                "meta",
                "quality",
                name="refresh_target",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=False,
        ),
        sa.Column("target_id", sa.String(length=64), nullable=False),
        sa.Column("next_run_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("interval_policy", sa.String(length=64), nullable=False),
        sa.Column("last_ok_at", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.PrimaryKeyConstraint("target_type", "target_id", name=op.f("pk_refresh_schedule")),
    )
    with op.batch_alter_table("refresh_schedule", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_refresh_schedule_next_run_at"), ["next_run_at"], unique=False
        )

    op.create_table(
        "setting",
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("value_json", sa.JSON(), nullable=False),
        sa.Column("updated_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("key", name=op.f("pk_setting")),
    )
    op.create_table(
        "video",
        sa.Column("aid", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("bvid", sa.String(length=16), nullable=False),
        sa.Column("owner_mid", sa.BigInteger(), nullable=True),
        sa.Column("pubdate", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.Column("duration", sa.Integer(), nullable=True),
        sa.Column(
            "remote_status",
            sa.Enum(
                "normal",
                "reviewing",
                "invisible",
                "deleted",
                "region_locked",
                "charge_only",
                "paid",
                "converted_pgc",
                name="remote_status",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=False,
        ),
        sa.Column(
            "remote_status_candidate",
            sa.Enum(
                "normal",
                "reviewing",
                "invisible",
                "deleted",
                "region_locked",
                "charge_only",
                "paid",
                "converted_pgc",
                name="remote_status_candidate",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=True,
        ),
        sa.Column("remote_status_hits", sa.Integer(), nullable=False),
        sa.Column(
            "archive_status",
            sa.Enum(
                "pending",
                "partial",
                "complete",
                "unsalvageable",
                name="archive_status",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=False,
        ),
        sa.Column("first_seen_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("last_checked_at", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.PrimaryKeyConstraint("aid", name=op.f("pk_video")),
        sa.UniqueConstraint("bvid", name=op.f("uq_video_bvid")),
    )
    with op.batch_alter_table("video", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_video_archive_status"), ["archive_status"], unique=False
        )
        batch_op.create_index(batch_op.f("ix_video_owner_mid"), ["owner_mid"], unique=False)
        batch_op.create_index(batch_op.f("ix_video_remote_status"), ["remote_status"], unique=False)

    op.create_table(
        "favorite_item",
        sa.Column("media_id", sa.BigInteger(), nullable=False),
        sa.Column("resource_type", sa.Integer(), nullable=False),
        sa.Column("resource_id", sa.BigInteger(), nullable=False),
        sa.Column("fav_time", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.Column("unfavorited_at", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["media_id"],
            ["favorite_folder.media_id"],
            name=op.f("fk_favorite_item_media_id_favorite_folder"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "media_id", "resource_type", "resource_id", name=op.f("pk_favorite_item")
        ),
    )
    with op.batch_alter_table("favorite_item", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_favorite_item_resource_type_resource_id"),
            ["resource_type", "resource_id"],
            unique=False,
        )

    op.create_table(
        "page",
        sa.Column("cid", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("aid", sa.BigInteger(), nullable=False),
        sa.Column("page_no", sa.Integer(), nullable=False),
        sa.Column("part_title", sa.Text(), nullable=False),
        sa.Column("duration", sa.Integer(), nullable=True),
        sa.Column("first_seen_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("removed_at", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["aid"], ["video.aid"], name=op.f("fk_page_aid_video"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("cid", name=op.f("pk_page")),
    )
    with op.batch_alter_table("page", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_page_aid_page_no"), ["aid", "page_no"], unique=False)

    op.create_table(
        "stat_snapshot",
        sa.Column("aid", sa.BigInteger(), nullable=False),
        sa.Column("captured_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("view", sa.BigInteger(), nullable=True),
        sa.Column("like", sa.BigInteger(), nullable=True),
        sa.Column("coin", sa.BigInteger(), nullable=True),
        sa.Column("fav", sa.BigInteger(), nullable=True),
        sa.Column("danmaku", sa.BigInteger(), nullable=True),
        sa.Column("reply", sa.BigInteger(), nullable=True),
        sa.ForeignKeyConstraint(
            ["aid"], ["video.aid"], name=op.f("fk_stat_snapshot_aid_video"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("aid", "captured_at", name=op.f("pk_stat_snapshot")),
    )
    op.create_table(
        "video_revision",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("aid", sa.BigInteger(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("desc", sa.Text(), nullable=False),
        sa.Column("cover_path", sa.String(length=512), nullable=True),
        sa.Column("tags_json", sa.JSON(), nullable=False),
        sa.Column("raw_json", sa.JSON(), nullable=False),
        sa.Column("captured_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["aid"], ["video.aid"], name=op.f("fk_video_revision_aid_video"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_video_revision")),
    )
    with op.batch_alter_table("video_revision", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_video_revision_aid_captured_at"), ["aid", "captured_at"], unique=False
        )

    op.create_table(
        "danmaku",
        sa.Column("dmid", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("cid", sa.BigInteger(), nullable=False),
        sa.Column("progress_ms", sa.Integer(), nullable=False),
        sa.Column("mode", sa.Integer(), nullable=False),
        sa.Column("fontsize", sa.Integer(), nullable=False),
        sa.Column("color", sa.Integer(), nullable=False),
        sa.Column("ctime", bili_archive.db.types.UTCDateTime(), nullable=True),
        sa.Column("mid_hash", sa.String(length=32), nullable=True),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("pool", sa.Integer(), nullable=False),
        sa.Column("weight", sa.Integer(), nullable=False),
        sa.Column("attr", sa.Integer(), nullable=False),
        sa.Column(
            "source",
            sa.Enum(
                "seg",
                "xml",
                "history",
                name="danmaku_source",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=False,
        ),
        sa.Column("first_seen_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("last_seen_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["cid"], ["page.cid"], name=op.f("fk_danmaku_cid_page"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("dmid", name=op.f("pk_danmaku")),
    )
    with op.batch_alter_table("danmaku", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_danmaku_cid_progress_ms"), ["cid", "progress_ms"], unique=False
        )

    op.create_table(
        "media_track",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("cid", sa.BigInteger(), nullable=False),
        sa.Column(
            "kind",
            sa.Enum("video", "audio", name="track_kind", native_enum=False, create_constraint=True),
            nullable=False,
        ),
        sa.Column("bili_id", sa.Integer(), nullable=False),
        sa.Column("codecid", sa.Integer(), nullable=True),
        sa.Column("codecs", sa.String(length=64), nullable=True),
        sa.Column("bandwidth", sa.Integer(), nullable=True),
        sa.Column("width", sa.Integer(), nullable=True),
        sa.Column("height", sa.Integer(), nullable=True),
        sa.Column("frame_rate", sa.String(length=32), nullable=True),
        sa.Column("init_range", sa.String(length=32), nullable=True),
        sa.Column("index_range", sa.String(length=32), nullable=True),
        sa.Column("path", sa.String(length=1024), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=True),
        sa.Column("created_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("is_primary", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(
            ["cid"], ["page.cid"], name=op.f("fk_media_track_cid_page"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_media_track")),
        sa.UniqueConstraint("path", name=op.f("uq_media_track_path")),
    )
    with op.batch_alter_table("media_track", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_media_track_cid_kind"), ["cid", "kind"], unique=False)


def downgrade() -> None:
    with op.batch_alter_table("media_track", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_media_track_cid_kind"))

    op.drop_table("media_track")
    with op.batch_alter_table("danmaku", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_danmaku_cid_progress_ms"))

    op.drop_table("danmaku")
    with op.batch_alter_table("video_revision", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_video_revision_aid_captured_at"))

    op.drop_table("video_revision")
    op.drop_table("stat_snapshot")
    with op.batch_alter_table("page", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_page_aid_page_no"))

    op.drop_table("page")
    with op.batch_alter_table("favorite_item", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_favorite_item_resource_type_resource_id"))

    op.drop_table("favorite_item")
    with op.batch_alter_table("video", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_video_remote_status"))
        batch_op.drop_index(batch_op.f("ix_video_owner_mid"))
        batch_op.drop_index(batch_op.f("ix_video_archive_status"))

    op.drop_table("video")
    op.drop_table("setting")
    with op.batch_alter_table("refresh_schedule", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_refresh_schedule_next_run_at"))

    op.drop_table("refresh_schedule")
    with op.batch_alter_table("job", schema=None) as batch_op:
        batch_op.drop_index(
            "uq_job_active_dedup_key", sqlite_where=sa.text("status IN ('queued', 'running')")
        )
        batch_op.drop_index(batch_op.f("ix_job_status_priority_next_run_at"))
        batch_op.drop_index(batch_op.f("ix_job_lease_expires_at"))

    op.drop_table("job")
    op.drop_table("favorite_folder")
    with op.batch_alter_table("comment", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_comment_type_oid_root"))
        batch_op.drop_index(batch_op.f("ix_comment_type_oid_like"))
        batch_op.drop_index(batch_op.f("ix_comment_type_oid_ctime"))

    op.drop_table("comment")
    op.drop_table("bili_user")
    op.drop_table("api_token")
    with op.batch_alter_table("account", schema=None) as batch_op:
        batch_op.drop_index("uq_account_is_current", sqlite_where=sa.text("is_current = 1"))

    op.drop_table("account")
