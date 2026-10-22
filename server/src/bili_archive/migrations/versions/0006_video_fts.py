"""video_fts: FTS5 trigram index of the latest revision's title/desc/tags and UP name (F-WEB-1)

Revision ID: 0006
Revises: 0005
Create Date: 2026-10-21 12:00:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TAGS = (
    "(SELECT group_concat(CASE WHEN type = 'object' THEN json_extract(value, '$.tag_name') "
    "ELSE value END, ' ') FROM json_each(r.tags_json))"
)


def _insert(where: str) -> str:
    return (
        "INSERT INTO video_fts (rowid, title, description, tags, uname) "
        f"SELECT v.aid, r.title, r.\"desc\", coalesce({TAGS}, ''), coalesce(u.uname, '') "
        "FROM video v JOIN video_revision r ON r.aid = v.aid "
        "LEFT JOIN bili_user u ON u.mid = v.owner_mid "
        "WHERE r.id = (SELECT max(id) FROM video_revision WHERE aid = v.aid)"
        + (f" AND {where}" if where else "")
    )


def _refresh(where: str) -> str:
    return (
        f"DELETE FROM video_fts WHERE rowid IN (SELECT v.aid FROM video v WHERE {where}); "
        f"{_insert(where)};"
    )


TRIGGERS = {
    "video_fts_revision_insert": ("AFTER INSERT ON video_revision", _refresh("v.aid = NEW.aid")),
    "video_fts_revision_update": (
        "AFTER UPDATE ON video_revision",
        _refresh("v.aid IN (OLD.aid, NEW.aid)"),
    ),
    "video_fts_revision_delete": ("AFTER DELETE ON video_revision", _refresh("v.aid = OLD.aid")),
    "video_fts_video_owner": ("AFTER UPDATE OF owner_mid ON video", _refresh("v.aid = NEW.aid")),
    "video_fts_video_delete": (
        "AFTER DELETE ON video",
        "DELETE FROM video_fts WHERE rowid = OLD.aid;",
    ),
    "video_fts_user_insert": ("AFTER INSERT ON bili_user", _refresh("v.owner_mid = NEW.mid")),
    "video_fts_user_update": (
        "AFTER UPDATE OF uname ON bili_user",
        _refresh("v.owner_mid = NEW.mid"),
    ),
    "video_fts_user_delete": ("AFTER DELETE ON bili_user", _refresh("v.owner_mid = OLD.mid")),
}


def upgrade() -> None:
    op.execute(
        "CREATE VIRTUAL TABLE video_fts USING fts5"
        "(title, description, tags, uname, tokenize='trigram')"
    )
    for name, (event, body) in TRIGGERS.items():
        op.execute(f"CREATE TRIGGER {name} {event} BEGIN {body} END")
    op.execute(_insert(""))


def downgrade() -> None:
    for name in TRIGGERS:
        op.execute(f"DROP TRIGGER IF EXISTS {name}")
    op.execute("DROP TABLE IF EXISTS video_fts")
