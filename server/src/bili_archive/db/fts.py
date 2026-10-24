"""FTS5 trigram indexes kept in sync by triggers: video_fts over the latest revision (F-WEB-1,
0006), danmaku_fts / comment_fts over content (0009)."""

from __future__ import annotations

VIDEO_FTS = "video_fts"
DANMAKU_FTS = "danmaku_fts"
COMMENT_FTS = "comment_fts"
FTS_TABLES = (VIDEO_FTS, DANMAKU_FTS, COMMENT_FTS)
MIN_TRIGRAM_CHARS = 3


def is_fts_table(name: str | None) -> bool:
    """Whether `name` is one of `FTS_TABLES` or one of their FTS5 shadow tables."""
    return name is not None and any(name == t or name.startswith(f"{t}_") for t in FTS_TABLES)


def include_name(name: str | None, type_: str, _parents: object) -> bool:
    """Alembic filter: the FTS virtual tables and their shadow tables are not in the models."""
    return not (type_ == "table" and is_fts_table(name))


def phrase(query: str) -> str:
    """Quote `query` as a single FTS5 phrase so user input is never parsed as query syntax."""
    return '"' + query.replace('"', '""') + '"'
