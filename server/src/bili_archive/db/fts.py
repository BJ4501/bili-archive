"""FTS5 trigram index over the latest revision (F-WEB-1); kept in sync by triggers (0006)."""

from __future__ import annotations

VIDEO_FTS = "video_fts"
MIN_TRIGRAM_CHARS = 3


def is_fts_table(name: str | None) -> bool:
    return bool(name) and (name == VIDEO_FTS or name.startswith(f"{VIDEO_FTS}_"))


def include_name(name: str | None, type_: str, _parents: object) -> bool:
    """Alembic filter: the FTS virtual table and its shadow tables are not in the models."""
    return not (type_ == "table" and is_fts_table(name))


def phrase(query: str) -> str:
    return '"' + query.replace('"', '""') + '"'
