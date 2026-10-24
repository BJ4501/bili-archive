"""Stored top-level comments for the detail page (F-WEB-4), hot or time order, offset cursor."""

from __future__ import annotations

import json
from enum import StrEnum
from typing import Any

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.storage import zstd_decompress
from ..bili.reply import TYPE_VIDEO
from ..db.models import BiliUser, Comment, Video
from .service import CommentFlag

PAGE_SIZE = 20


class CommentSort(StrEnum):
    HOT = "hot"
    TIME = "time"


def parse_cursor(cursor: str | None) -> int:
    if not cursor:
        return 0
    if not cursor.isdigit():
        raise ValueError(f"bad cursor {cursor!r}")
    return int(cursor)


def raw_reply(comment: Comment) -> dict[str, Any]:
    if not comment.raw_json_zst:
        return {}
    value = json.loads(zstd_decompress(comment.raw_json_zst))
    return value if isinstance(value, dict) else {}


def _media(raw: dict[str, Any]) -> tuple[dict[str, str], list[dict[str, Any]]]:
    content = raw.get("content") or {}
    emotes = {
        str(name): str(item.get("url") or "")
        for name, item in (content.get("emote") or {}).items()
        if isinstance(item, dict)
    }
    pictures = [
        {"src": p.get("img_src"), "width": p.get("img_width"), "height": p.get("img_height")}
        for p in content.get("pictures") or []
        if isinstance(p, dict)
    ]
    return emotes, pictures


def comment_json(comment: Comment, user: BiliUser | None) -> dict[str, Any]:
    flags = CommentFlag(comment.flags)
    emotes, pictures = _media(raw_reply(comment))
    return {
        "rpid": str(comment.rpid),
        "oid": str(comment.oid),
        "mid": None if comment.mid is None else str(comment.mid),
        "uname": user.uname if user else "",
        "face_url": user.face_url if user else None,
        "content": comment.content,
        "emotes": emotes,
        "pictures": pictures,
        "like": comment.like,
        "ctime": int(comment.ctime.timestamp()) if comment.ctime else None,
        "reply_count": comment.reply_count,
        "top": CommentFlag.TOP in flags,
        "up_like": CommentFlag.UP_LIKE in flags,
        "up_reply": CommentFlag.UP_REPLY in flags,
        "first_seen_at": comment.first_seen_at.isoformat(),
        "last_seen_at": comment.last_seen_at.isoformat(),
    }


def comment_order(sort: CommentSort) -> tuple[ColumnElement[Any], ...]:
    if sort is CommentSort.HOT:
        return Comment.like.desc(), Comment.rpid.desc()
    return Comment.ctime.desc(), Comment.rpid.desc()


async def list_comments(
    session: AsyncSession,
    video: Video,
    sort: CommentSort = CommentSort.HOT,
    offset: int = 0,
    limit: int = PAGE_SIZE,
) -> dict[str, Any]:
    """One page of stored top-level comments plus the video's comment fetch state.

    Hot order puts pinned comments first. Fetches `limit + 1` rows to decide whether
    `next_cursor` (the next offset, as a string) is set. `total` is the upstream count
    seen at fetch time; `stored` is how many top-level comments are archived.
    """
    scope = (Comment.type == TYPE_VIDEO, Comment.oid == video.aid, Comment.root == 0)
    order = comment_order(sort)
    if sort is CommentSort.HOT:
        pinned = Comment.flags.op("&")(int(CommentFlag.TOP))
        order = (pinned.desc(), *order)
    query = (
        select(Comment, BiliUser)
        .outerjoin(BiliUser, BiliUser.mid == Comment.mid)
        .where(*scope)
        .order_by(*order)
        .offset(offset)
        .limit(limit + 1)
    )
    rows = [(comment, user) for comment, user in await session.execute(query)]
    stored = await session.scalar(select(func.count(Comment.rpid)).where(*scope))
    more = len(rows) > limit
    return {
        "aid": str(video.aid),
        "bvid": video.bvid,
        "sort": sort.value,
        "total": video.comment_total,
        "stored": stored or 0,
        "partial": video.comment_partial,
        "fetched_at": video.comment_fetched_at.isoformat() if video.comment_fetched_at else None,
        "full_fetched_at": (
            video.comment_full_fetched_at.isoformat() if video.comment_full_fetched_at else None
        ),
        "full_capped": bool(video.comment_full_capped),
        "items": [comment_json(c, u) for c, u in rows[:limit]],
        "next_cursor": str(offset + limit) if more else None,
    }
