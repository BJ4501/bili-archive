"""Top-level comment snapshots (F-CM-1~3): hot replies via the WBI cursor up to a limit, upsert
by rpid, page-level responses archived append-only. Without login only the first page is kept
and the snapshot is marked partial."""

from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import IntFlag
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.storage import Storage, zstd_compress
from ..bili.client import BiliClient
from ..bili.errors import NotLoggedInError
from ..bili.reply import TYPE_VIDEO, ReplyMode, main_page, next_offset
from ..db import Database
from ..db.enums import Priority
from ..db.models import BiliUser, Comment, Video
from ..jobs.clock import Clock

log = logging.getLogger(__name__)

DEFAULT_LIMIT = 200
MAX_PAGES = 50
NESTED_KEY = "replies"


class CommentFlag(IntFlag):
    TOP = 1
    UP_LIKE = 2
    UP_REPLY = 4


@dataclass
class CommentReport:
    aid: int
    pages: int = 0
    seen: int = 0
    new: int = 0
    partial: bool = False
    total: int | None = None

    def summary(self) -> str:
        state = "partial" if self.partial else "complete"
        return f"{self.new}/{self.seen} new over {self.pages} pages ({state}, total {self.total})"


def reply_flags(reply: dict[str, Any], top: bool = False) -> CommentFlag:
    action = reply.get("up_action") or {}
    flags = CommentFlag(0)
    if top:
        flags |= CommentFlag.TOP
    if action.get("like"):
        flags |= CommentFlag.UP_LIKE
    if action.get("reply"):
        flags |= CommentFlag.UP_REPLY
    return flags


def collect_replies(
    pages: Iterable[dict[str, Any]], limit: int
) -> list[tuple[dict[str, Any], CommentFlag]]:
    """Pinned replies (`top_replies`) plus at most `limit` regular replies, in page order."""
    items: list[tuple[dict[str, Any], CommentFlag]] = []
    kept = 0
    for data in pages:
        items += [(r, reply_flags(r, top=True)) for r in data.get("top_replies") or []]
        for reply in (data.get("replies") or [])[: max(0, limit - kept)]:
            items.append((reply, reply_flags(reply)))
            kept += 1
    return items


def stored_json(reply: dict[str, Any]) -> bytes:
    """Nested sub-replies become their own rows (M1.5), so they are not kept twice."""
    body = {k: v for k, v in reply.items() if k != NESTED_KEY}
    return zstd_compress(json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode())


def comment_row(reply: dict[str, Any], flags: CommentFlag, now: datetime) -> dict[str, Any]:
    ctime = int(reply.get("ctime") or 0)
    return {
        "rpid": int(reply["rpid"]),
        "type": int(reply.get("type") or TYPE_VIDEO),
        "oid": int(reply["oid"]),
        "root": int(reply.get("root") or 0),
        "parent": int(reply.get("parent") or 0),
        "dialog": int(reply.get("dialog") or 0),
        "mid": int(reply["mid"]) if reply.get("mid") else None,
        "content": str((reply.get("content") or {}).get("message") or ""),
        "like": int(reply.get("like") or 0),
        "ctime": datetime.fromtimestamp(ctime, UTC) if ctime else None,
        "reply_count": int(reply.get("rcount") or reply.get("count") or 0),
        "flags": int(flags),
        "first_seen_at": now,
        "last_seen_at": now,
        "raw_json_zst": stored_json(reply),
    }


def _merge(items: Iterable[tuple[dict[str, Any], CommentFlag]]) -> dict[int, tuple[dict, int]]:
    merged: dict[int, tuple[dict, int]] = {}
    for reply, flags in items:
        if not reply.get("rpid") or not reply.get("oid"):
            continue
        rpid = int(reply["rpid"])
        previous = merged.get(rpid, (reply, 0))[1]
        merged[rpid] = (reply, previous | flags)
    return merged


async def upsert_comments(
    session: AsyncSession, items: Iterable[tuple[dict[str, Any], CommentFlag]], now: datetime
) -> tuple[int, int]:
    """F-CM-3: upsert by rpid; returns (seen, new). Nothing is marked deleted."""
    merged = _merge(items)
    if not merged:
        return 0, 0
    known = set(await session.scalars(select(Comment.rpid).where(Comment.rpid.in_(merged))))
    rows = [comment_row(reply, CommentFlag(flags), now) for reply, flags in merged.values()]
    statement = insert(Comment).values(rows)
    excluded = statement.excluded
    statement = statement.on_conflict_do_update(
        index_elements=[Comment.rpid],
        set_={
            "like": excluded.like,
            "reply_count": excluded.reply_count,
            "flags": excluded.flags,
            "last_seen_at": excluded.last_seen_at,
            "raw_json_zst": excluded.raw_json_zst,
        },
    )
    await session.execute(statement)
    await upsert_users(session, (reply.get("member") or {} for reply, _ in merged.values()))
    return len(merged), len(set(merged) - known)


async def upsert_users(session: AsyncSession, members: Iterable[dict[str, Any]]) -> None:
    """One bili_user row per mid instead of a copy per comment."""
    latest = {int(m["mid"]): m for m in members if str(m.get("mid") or "").isdigit()}
    if not latest:
        return
    existing = {
        u.mid: u for u in await session.scalars(select(BiliUser).where(BiliUser.mid.in_(latest)))
    }
    for mid, member in latest.items():
        user = existing.get(mid)
        if user is None:
            user = BiliUser(mid=mid)
            session.add(user)
        if member.get("uname"):
            user.uname = str(member["uname"])
        face = str(member.get("avatar") or "")
        if face and face != user.face_url:
            user.face_url = face
            user.face_path = None


class CommentService:
    def __init__(
        self,
        db: Database,
        client: BiliClient,
        storage: Storage,
        clock: Clock,
        *,
        logged_in: Callable[[], bool],
        on_logged_out: Callable[[], Awaitable[bool]] | None = None,
        limit: int = DEFAULT_LIMIT,
    ) -> None:
        self.db = db
        self.client = client
        self.storage = storage
        self.clock = clock
        self.logged_in = logged_in
        self.on_logged_out = on_logged_out
        self.limit = limit

    async def fetch(
        self, aid: int, *, snapshot: bool = False, priority: int = Priority.REFRESH
    ) -> CommentReport | None:
        """`snapshot` (P0 rescue) keeps only the first page; None = unknown video."""
        async with self.db.read() as session:
            video = await session.get(Video, aid)
        if video is None:
            return None
        fetched_at = self.clock.now()
        logged_in = self.logged_in()
        pages, partial = await self._pages(aid, logged_in and not snapshot, priority)
        partial = partial or not logged_in
        report = CommentReport(aid, len(pages), partial=partial, total=snapshot_total(pages))
        await self._archive(video.bvid, aid, fetched_at, pages, logged_in, partial)
        items = collect_replies(pages, self.limit)
        async with self.db.write() as session:
            report.seen, report.new = await upsert_comments(session, items, self.clock.now())
            row = await session.get(Video, aid)
            if row is not None:
                row.comment_fetched_at = fetched_at
                row.comment_partial = partial
                row.comment_total = report.total
        return report

    async def _pages(
        self, aid: int, paginate: bool, priority: int
    ) -> tuple[list[dict[str, Any]], bool]:
        pages: list[dict[str, Any]] = []
        offset = ""
        count = 0
        while len(pages) < MAX_PAGES:
            try:
                data = await main_page(self.client, aid, offset, ReplyMode.HOT, priority)
            except NotLoggedInError:
                if self.on_logged_out:
                    await self.on_logged_out()
                if not pages:
                    raise
                return pages, True
            pages.append(data)
            count += len(data.get("replies") or [])
            next_page = next_offset(data)
            if not paginate or next_page is None or count >= self.limit:
                break
            if not data.get("replies"):
                break
            offset = next_page
        return pages, False

    async def _archive(
        self,
        bvid: str,
        aid: int,
        fetched_at: datetime,
        pages: list[dict[str, Any]],
        logged_in: bool,
        partial: bool,
    ) -> None:
        snapshot = {
            "fetched_at": fetched_at.isoformat(),
            "type": TYPE_VIDEO,
            "oid": aid,
            "mode": int(ReplyMode.HOT),
            "limit": self.limit,
            "logged_in": logged_in,
            "partial": partial,
            "pages": pages,
        }
        body = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).encode()
        await self.storage.append_zst(self.storage.comments_path(bvid, fetched_at), body)


def snapshot_total(pages: list[dict[str, Any]]) -> int | None:
    if not pages:
        return None
    total = (pages[0].get("cursor") or {}).get("all_count")
    return int(total) if total is not None else None
