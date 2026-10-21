"""video.comment_*: latest comment snapshot summary; partial = fetched without login (F-CM-1)

Revision ID: 0005
Revises: 0004
Create Date: 2026-10-21 08:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import bili_archive.db.types

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("video", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("comment_fetched_at", bili_archive.db.types.UTCDateTime(), nullable=True)
        )
        batch_op.add_column(sa.Column("comment_partial", sa.Boolean(), nullable=True))
        batch_op.add_column(sa.Column("comment_total", sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("video", schema=None) as batch_op:
        batch_op.drop_column("comment_total")
        batch_op.drop_column("comment_partial")
        batch_op.drop_column("comment_fetched_at")
