"""danmaku_fts / comment_fts: external-content FTS5 trigram indexes of content (M3 search)

Revision ID: 0009
Revises: 0008
Create Date: 2026-10-24 18:00:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SOURCES = {"danmaku_fts": ("danmaku", "dmid"), "comment_fts": ("comment", "rpid")}


def _triggers(fts: str, table: str, key: str) -> dict[str, str]:
    insert = f"INSERT INTO {fts} (rowid, content) VALUES (NEW.{key}, NEW.content);"
    delete = f"INSERT INTO {fts} ({fts}, rowid, content) VALUES ('delete', OLD.{key}, OLD.content);"
    return {
        f"{fts}_insert": f"AFTER INSERT ON {table} BEGIN {insert} END",
        f"{fts}_update": f"AFTER UPDATE OF content ON {table} BEGIN {delete} {insert} END",
        f"{fts}_delete": f"AFTER DELETE ON {table} BEGIN {delete} END",
    }


def upgrade() -> None:
    for fts, (table, key) in SOURCES.items():
        op.execute(
            f"CREATE VIRTUAL TABLE {fts} USING fts5"
            f"(content, content='{table}', content_rowid='{key}', tokenize='trigram')"
        )
        for name, body in _triggers(fts, table, key).items():
            op.execute(f"CREATE TRIGGER {name} {body}")
        op.execute(f"INSERT INTO {fts} ({fts}) VALUES ('rebuild')")


def downgrade() -> None:
    for fts, (table, key) in SOURCES.items():
        for name in _triggers(fts, table, key):
            op.execute(f"DROP TRIGGER IF EXISTS {name}")
        op.execute(f"DROP TABLE IF EXISTS {fts}")
