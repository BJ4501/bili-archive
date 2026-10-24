"""video.comment_full_fetched_at: full comment mode (TIME, P4) finished (F-CM-2)

Revision ID: 0008
Revises: 0007
Create Date: 2026-10-24 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import bili_archive.db.types

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Plain ALTER TABLE: a batch copy of `video` would break the video_fts triggers."""
    op.add_column(
        "video",
        sa.Column("comment_full_fetched_at", bili_archive.db.types.UTCDateTime(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("video", "comment_full_fetched_at")
