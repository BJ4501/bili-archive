"""Danmaku / comment full-text search (M3): FTS5 trigram from 3 characters, LIKE below that,
newest first, plain-text highlights as character offsets (F-WEB-5)."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from sqlalchemy import ColumnElement, Select, func, literal_column, select, table
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import column

from .bili.reply import TYPE_VIDEO
from .db.fts import COMMENT_FTS, DANMAKU_FTS, MIN_TRIGRAM_CHARS, phrase
from .db.models import BiliUser, Comment, Danmaku, Page, Video, VideoRevision

MAX_PAGE_SIZE = 100
TOTAL_CAP = 1000


class SearchType(StrEnum):
    DANMAKU = "danmaku"
    COMMENT = "comment"


@dataclass(frozen=True)
class SearchQuery:
    q: str
    type: SearchType
    page: int = 1
    page_size: int = 20
    bvid: str | None = None


def _match(fts: str, key: Any, content: Any, q: str) -> ColumnElement[bool]:
    if len(q) >= MIN_TRIGRAM_CHARS:
        index = table(fts, column("rowid"))
        return key.in_(select(index.c.rowid).where(literal_column(fts).op("MATCH")(phrase(q))))
    return content.contains(q, autoescape=True)


def _title() -> Any:
    return (
        select(VideoRevision.title)
        .where(VideoRevision.aid == Video.aid)
        .order_by(VideoRevision.id.desc())
        .limit(1)
        .scalar_subquery()
    )


def _danmaku(sq: SearchQuery) -> Select[Any]:
    query = (
        select(Danmaku, Page.page_no, Video.aid, Video.bvid, _title())
        .join(Page, Page.cid == Danmaku.cid)
        .join(Video, Video.aid == Page.aid)
        .where(_match(DANMAKU_FTS, Danmaku.dmid, Danmaku.content, sq.q))
    )
    if sq.bvid:
        query = query.where(Video.bvid == sq.bvid)
    return query.order_by(Danmaku.ctime.desc(), Danmaku.dmid.desc())


def _comment(sq: SearchQuery) -> Select[Any]:
    query = (
        select(Comment, BiliUser.uname, Video.bvid, _title())
        .join(Video, Video.aid == Comment.oid)
        .outerjoin(BiliUser, BiliUser.mid == Comment.mid)
        .where(Comment.type == TYPE_VIDEO, _match(COMMENT_FTS, Comment.rpid, Comment.content, sq.q))
    )
    if sq.bvid:
        query = query.where(Video.bvid == sq.bvid)
    return query.order_by(Comment.ctime.desc(), Comment.rpid.desc())


def _fold(text: str) -> str:
    return "".join(c.lower() if len(c.lower()) == 1 else c for c in text)


def highlights(content: str, q: str) -> list[list[int]]:
    """Non-overlapping case-insensitive matches of q as [start, end) code point offsets."""
    haystack, needle = _fold(content), _fold(q)
    spans: list[list[int]] = []
    start = haystack.find(needle)
    while needle and start >= 0:
        spans.append([start, start + len(needle)])
        start = haystack.find(needle, start + len(needle))
    return spans


def _ts(dt: Any) -> int | None:
    return int(dt.timestamp()) if dt else None


def _danmaku_json(row: Any, q: str) -> dict[str, Any]:
    dm, page_no, aid, bvid, title = row
    return {
        "dmid": str(dm.dmid),
        "cid": str(dm.cid),
        "aid": str(aid),
        "bvid": bvid,
        "page_no": page_no,
        "progress_ms": dm.progress_ms,
        "content": dm.content,
        "highlights": highlights(dm.content, q),
        "ctime": _ts(dm.ctime),
        "title": title or "",
    }


def _comment_json(row: Any, q: str) -> dict[str, Any]:
    comment, uname, bvid, title = row
    return {
        "rpid": str(comment.rpid),
        "aid": str(comment.oid),
        "bvid": bvid,
        "root": str(comment.root),
        "content": comment.content,
        "highlights": highlights(comment.content, q),
        "ctime": _ts(comment.ctime),
        "mid": None if comment.mid is None else str(comment.mid),
        "uname": uname or "",
        "like": comment.like,
        "title": title or "",
    }


async def search(session: AsyncSession, sq: SearchQuery) -> dict[str, Any]:
    query, render = (
        (_danmaku(sq), _danmaku_json)
        if sq.type is SearchType.DANMAKU
        else (_comment(sq), _comment_json)
    )
    capped = (
        query.order_by(None)
        .with_only_columns(literal_column("1"), maintain_column_froms=True)
        .limit(TOTAL_CAP + 1)
    )
    total = await session.scalar(select(func.count()).select_from(capped.subquery())) or 0
    rows = await session.execute(query.offset((sq.page - 1) * sq.page_size).limit(sq.page_size))
    return {
        "q": sq.q,
        "type": sq.type.value,
        "page": sq.page,
        "page_size": sq.page_size,
        "total": min(total, TOTAL_CAP),
        "total_capped": total > TOTAL_CAP,
        "items": [render(row, sq.q) for row in rows],
    }
