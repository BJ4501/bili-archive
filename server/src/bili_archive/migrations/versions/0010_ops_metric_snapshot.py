"""ops_metric_snapshot: periodic library/queue/disk/endpoint samples (M3 stat curves)

Revision ID: 0010
Revises: 0009
Create Date: 2026-10-24 22:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import bili_archive.db.types

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ops_metric_snapshot",
        sa.Column("captured_at", bili_archive.db.types.UTCDateTime(), nullable=False),
        sa.Column("payload_json", sa.JSON(), nullable=False),
        sa.PrimaryKeyConstraint("captured_at", name=op.f("pk_ops_metric_snapshot")),
    )


def downgrade() -> None:
    op.drop_table("ops_metric_snapshot")
