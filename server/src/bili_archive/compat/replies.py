"""`/compat/reply/*` (F-US-9): bilibili-shaped comment pages from archived rows. Replies come from
`comment.raw_json_zst`, page-level fields from the latest `comments/*.json.zst` snapshot, and the
cursor is a NAS offset."""

from __future__ import annotations

import copy
import json
from typing import Any

from sqlalchemy import ColumnElement, Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.storage import Storage, zstd_decompress
from ..bili.reply import TYPE_VIDEO, ReplyMode
from ..comments.query import CommentSort, comment_order, raw_reply
from ..comments.service import CommentFlag
from ..db.models import BiliUser, Comment, Video

MAIN_PAGE_SIZE = 20
PREVIEW_SIZE = 3
OFFSET_PREFIX = "nas"
SORTS = {ReplyMode.HOT: CommentSort.HOT, ReplyMode.TIME: CommentSort.TIME}
CURSOR_NAMES = {ReplyMode.HOT: "热门评论", ReplyMode.TIME: "最新评论"}
DEFAULT_CONTROL: dict[str, Any] = {
    "input_disable": False,
    "root_input_text": "",
    "child_input_text": "",
    "giveup_input_text": "",
    "screenshot_icon_state": 1,
    "upload_picture_icon_state": 1,
    "answer_guide_text": "",
    "answer_guide_icon_url": "",
    "answer_guide_ios_url": "",
    "answer_guide_android_url": "",
    "bg_text": "",
    "empty_page": None,
    "show_type": 1,
    "show_text": "",
    "web_selection": False,
    "disable_jump_emote": False,
    "enable_charged": False,
    "enable_cm_biz_helper": False,
    "preload_resources": None,
}
DEFAULT_PAGE: dict[str, Any] = {
    "cursor": {"session_id": "", "mode_text": "", "support_mode": [2, 3]},
    "top": {"admin": None, "upper": None, "vote": None},
    "effects": {"preloading": ""},
    "assist": 0,
    "blacklist": 0,
    "vote": 0,
    "config": {"showtopic": 1, "show_up_flag": True, "read_only": False},
    "upper": {},
    "control": DEFAULT_CONTROL,
    "note": 1,
    "callbacks": None,
}
Row = tuple[Comment, BiliUser | None]


def latest_snapshot_page(storage: Storage, bvid: str) -> dict[str, Any] | None:
    """`pages[0]` of the newest comments/*.json.zst (file names sort by fetch time)."""
    folder = storage.video_dir(bvid) / "comments"
    files = sorted(folder.glob("*.json.zst")) if folder.is_dir() else []
    for path in reversed(files):
        try:
            snapshot = json.loads(zstd_decompress(path.read_bytes()))
        except ValueError:
            continue
        pages = snapshot.get("pages") if isinstance(snapshot, dict) else None
        if pages and isinstance(pages[0], dict):
            return pages[0]
    return None


def encode_offset(mode: ReplyMode, offset: int) -> str:
    return f"{OFFSET_PREFIX}:{int(mode)}:{offset}"


def parse_pagination(pagination_str: str | None, mode: ReplyMode) -> int:
    """`pagination_str` = `{"offset": ""}` or an offset this module issued for the same mode."""
    if not pagination_str:
        return 0
    value = json.loads(pagination_str)
    offset = value.get("offset") if isinstance(value, dict) else None
    if not offset:
        return 0
    prefix, _, rest = str(offset).partition(":")
    offset_mode, _, number = rest.partition(":")
    if prefix != OFFSET_PREFIX or offset_mode != str(int(mode)) or not number.isdigit():
        raise ValueError(f"bad offset {offset!r}")
    return int(number)


def _fallback(comment: Comment, user: BiliUser | None) -> dict[str, Any]:
    flags = CommentFlag(comment.flags)
    ids = {
        "rpid": comment.rpid,
        "oid": comment.oid,
        "mid": comment.mid or 0,
        "root": comment.root,
        "parent": comment.parent,
        "dialog": comment.dialog,
    }
    return {
        **ids,
        **{f"{k}_str": str(v) for k, v in ids.items()},
        "type": comment.type,
        "count": comment.reply_count,
        "rcount": comment.reply_count,
        "state": 0,
        "attr": 0,
        "action": 0,
        "like": comment.like,
        "ctime": int(comment.ctime.timestamp()) if comment.ctime else 0,
        "content": {"message": comment.content, "members": [], "emote": {}, "jump_url": {}},
        "member": {
            "mid": str(comment.mid or 0),
            "uname": user.uname if user else "",
            "avatar": (user.face_url or "") if user else "",
        },
        "up_action": {
            "like": CommentFlag.UP_LIKE in flags,
            "reply": CommentFlag.UP_REPLY in flags,
        },
    }


def reply_json(row: Row, replies: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    comment, user = row
    body = raw_reply(comment) or _fallback(comment, user)
    body["replies"] = replies
    return body


def _rows(*where: ColumnElement[bool]) -> Select[Row]:
    return select(Comment, BiliUser).outerjoin(BiliUser, BiliUser.mid == Comment.mid).where(*where)


def _scope(aid: int) -> tuple[ColumnElement[bool], ...]:
    return Comment.type == TYPE_VIDEO, Comment.oid == aid


def _pinned() -> ColumnElement[bool]:
    return Comment.flags.op("&")(int(CommentFlag.TOP)) != 0


async def _fetch(session: AsyncSession, query: Select[Row]) -> list[Row]:
    return [(comment, user) for comment, user in await session.execute(query)]


async def _previews(
    session: AsyncSession, aid: int, roots: list[int]
) -> dict[int, list[dict[str, Any]]]:
    """Up to PREVIEW_SIZE stored sub-replies per root, hottest first."""
    if not roots:
        return {}
    rank = func.row_number().over(
        partition_by=Comment.root, order_by=comment_order(CommentSort.HOT)
    )
    ranked = (
        select(Comment.rpid, rank.label("rank"))
        .where(*_scope(aid), Comment.root.in_(roots))
        .subquery()
    )
    query = (
        _rows(ranked.c.rank <= PREVIEW_SIZE)
        .join(ranked, ranked.c.rpid == Comment.rpid)
        .order_by(Comment.root, ranked.c.rank)
    )
    previews: dict[int, list[dict[str, Any]]] = {}
    for row in await _fetch(session, query):
        previews.setdefault(row[0].root, []).append(reply_json(row))
    return previews


async def _with_previews(session: AsyncSession, aid: int, rows: list[Row]) -> list[dict[str, Any]]:
    previews = await _previews(session, aid, [c.rpid for c, _ in rows])
    return [reply_json(row, previews.get(row[0].rpid)) for row in rows]


def _page_fields(snapshot: dict[str, Any] | None, video: Video) -> dict[str, Any]:
    page = copy.deepcopy(DEFAULT_PAGE)
    for key, value in (snapshot or {}).items():
        if key not in ("replies", "top_replies"):
            page[key] = copy.deepcopy(value)
    if video.owner_mid:
        page["upper"] = {**(page.get("upper") or {}), "mid": video.owner_mid}
    return page


def _cursor(
    base: dict[str, Any], mode: ReplyMode, offset: int, more: bool, all_count: int
) -> dict[str, Any]:
    pagination: dict[str, str] = {}
    if more:
        pagination["next_offset"] = encode_offset(mode, offset + MAIN_PAGE_SIZE)
    if offset:
        pagination["prev_offset"] = encode_offset(mode, max(0, offset - MAIN_PAGE_SIZE))
    number = offset // MAIN_PAGE_SIZE + 1
    return {
        **base,
        "is_begin": offset == 0,
        "prev": number - 1,
        "next": number + 1 if more else number,
        "is_end": not more,
        "pagination_reply": pagination,
        "mode": int(mode),
        "all_count": all_count,
        "name": CURSOR_NAMES[mode],
    }


async def main_data(
    session: AsyncSession,
    video: Video,
    mode: ReplyMode,
    offset: int,
    snapshot: dict[str, Any] | None,
) -> dict[str, Any]:
    """`data` of /x/v2/reply/wbi/main; pinned (TOP) rows only in the first page's top_replies."""
    top_level = (*_scope(video.aid), Comment.root == 0)
    query = (
        _rows(*top_level, ~_pinned())
        .order_by(*comment_order(SORTS[mode]))
        .offset(offset)
        .limit(MAIN_PAGE_SIZE + 1)
    )
    rows = await _fetch(session, query)
    more = len(rows) > MAIN_PAGE_SIZE
    pinned = []
    if offset == 0:
        top_query = _rows(*top_level, _pinned()).order_by(*comment_order(CommentSort.HOT))
        pinned = await _fetch(session, top_query)
    stored = await session.scalar(select(func.count(Comment.rpid)).where(*top_level))
    all_count = video.comment_total if video.comment_total is not None else stored or 0
    data = _page_fields(snapshot, video)
    data["cursor"] = _cursor(data["cursor"], mode, offset, more, all_count)
    data["replies"] = await _with_previews(session, video.aid, rows[:MAIN_PAGE_SIZE])
    data["top_replies"] = await _with_previews(session, video.aid, pinned)
    return data


async def reply_data(
    session: AsyncSession,
    video: Video,
    root: int,
    pn: int,
    ps: int,
    snapshot: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """`data` of /x/v2/reply/reply: stored sub-replies of `root` by time; None if not stored."""
    root_rows = await _fetch(session, _rows(*_scope(video.aid), Comment.rpid == root))
    if not root_rows or root_rows[0][0].root != 0:
        return None
    where = (*_scope(video.aid), Comment.root == root)
    query = _rows(*where).order_by(Comment.ctime, Comment.rpid).offset((pn - 1) * ps).limit(ps)
    count = await session.scalar(select(func.count(Comment.rpid)).where(*where))
    page = _page_fields(snapshot, video)
    return {
        "config": page["config"],
        "control": page["control"],
        "page": {"num": pn, "size": ps, "count": count or 0},
        "replies": [reply_json(row) for row in await _fetch(session, query)],
        "root": reply_json(root_rows[0]),
        "show_bvid": False,
        "show_text": "",
        "show_type": 1,
        "upper": page["upper"],
    }
