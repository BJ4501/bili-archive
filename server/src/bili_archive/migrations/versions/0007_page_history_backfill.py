"""page.history_*: history danmaku backfill progress per cid (F-DM-1, P4)

Revision ID: 0007
Revises: 0006
Create Date: 2026-10-24 08:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import bili_archive.db.types

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("page", schema=None) as batch_op:
        batch_op.add_column(sa.Column("history_backfill_to", sa.Text(), nullable=True))
        batch_op.add_column(
            sa.Column("history_done_at", bili_archive.db.types.UTCDateTime(), nullable=True)
        )


def downgrade() -> None:
    with op.batch_alter_table("page", schema=None) as batch_op:
        batch_op.drop_column("history_done_at")
        batch_op.drop_column("history_backfill_to")
