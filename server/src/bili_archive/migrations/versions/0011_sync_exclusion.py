"""sync_exclusion: manually deleted videos skipped by sync (F-FAV-7)

Revision ID: 0011
Revises: 0010
Create Date: 2026-10-24 23:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import bili_archive.db.types

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "sync_exclusion",
        sa.Column("aid", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("bvid", sa.String(length=16), nullable=False),
        sa.Column("title", sa.Text(), nullable=True),
        sa.Column("reason", sa.String(length=16), server_default="manual", nullable=False),
        sa.Column("created_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("aid", name=op.f("pk_sync_exclusion")),
    )


def downgrade() -> None:
    op.drop_table("sync_exclusion")
