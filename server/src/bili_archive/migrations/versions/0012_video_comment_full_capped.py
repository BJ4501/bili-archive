"""video.comment_full_capped: the full comment walk stopped at FULL_MAX_PAGES (F-CM-2)

Revision ID: 0012
Revises: 0011
Create Date: 2026-10-25 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Plain ALTER TABLE: a batch copy of `video` would break the video_fts triggers."""
    op.add_column("video", sa.Column("comment_full_capped", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("video", "comment_full_capped")
