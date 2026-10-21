"""video.incomplete_reason: archive known to be incomplete, e.g. interactive video (F-DL-6)

Revision ID: 0004
Revises: 0003
Create Date: 2026-10-21 04:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("video", schema=None) as batch_op:
        batch_op.add_column(sa.Column("incomplete_reason", sa.String(length=32), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("video", schema=None) as batch_op:
        batch_op.drop_column("incomplete_reason")
