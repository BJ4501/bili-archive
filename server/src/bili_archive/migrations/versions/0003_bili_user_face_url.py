"""bili_user.face_url to detect avatar changes (F-DL-7)

Revision ID: 0003
Revises: 0002
Create Date: 2026-10-21 03:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("bili_user", schema=None) as batch_op:
        batch_op.add_column(sa.Column("face_url", sa.String(length=512), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("bili_user", schema=None) as batch_op:
        batch_op.drop_column("face_url")
