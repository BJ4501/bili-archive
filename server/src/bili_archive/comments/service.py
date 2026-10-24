"""Top-level comment snapshots (F-CM-1~3): hot replies via the WBI cursor up to a limit, upsert
by rpid, page-level responses archived append-only. Without login only the first page is kept
and the snapshot is marked partial. Full mode (F-CM-2, P4) walks TIME order to the end, then
expands the sub-replies of the most replied roots, in budgeted slices, each archived as its own
snapshot part."""

from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable, Iterable, Mapping
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from enum import IntFlag, StrEnum
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.storage import Storage, zstd_compress
from ..bili.client import BiliClient
from ..bili.errors import NotLoggedInError
from ..bili.reply import TYPE_VIDEO, ReplyMode, main_page, next_offset, reply_page
from ..danmaku.service import Budget
from ..db import Database
from ..db.enums import Priority
from ..db.models import BiliUser, Comment, Video
from ..jobs.clock import Clock

log = logging.getLogger(__name__)

DEFAULT_LIMIT = 200
MAX_PAGES = 50
FULL_MAX_PAGES = 2000
FULL_NESTED_ROOTS = 50
FULL_NESTED_PS = 10
FULL_SLICE = Budget()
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


class FullPhase(StrEnum):
    MAIN = "main"
    NESTED = "nested"


@dataclass(frozen=True)
class FullCursor:
    """Where a full-mode walk resumes: the TIME offset, then the frozen list of roots whose
    sub-replies are expanded and the index of the next one."""

    phase: FullPhase = FullPhase.MAIN
    offset: str = ""
    pages_done: int = 0
    part: int = 1
    nested_roots: tuple[int, ...] = ()
    nested_index: int = 0

    @property
    def fresh(self) -> bool:
        return self.phase is FullPhase.MAIN and not self.offset and not self.pages_done

    @classmethod
    def from_payload(cls, payload: Mapping[str, Any]) -> FullCursor:
        return cls(
            phase=FullPhase(payload.get("phase") or FullPhase.MAIN),
            offset=str(payload.get("offset") or ""),
            pages_done=int(payload.get("pages") or 0),
            part=int(payload.get("part") or 1),
            nested_roots=tuple(int(r) for r in payload.get("nested_roots") or ()),
            nested_index=int(payload.get("nested_index") or 0),
        )

    def payload(self) -> dict[str, object]:
        return {
            "phase": self.phase.value,
            "offset": self.offset,
            "pages": self.pages_done,
            "part": self.part,
            "nested_roots": list(self.nested_roots),
            "nested_index": self.nested_index,
        }


FULL_START = FullCursor()


@dataclass
class FullCommentReport:
    """One slice of a full-mode walk; `next` is None once the walk is over."""

    aid: int
    part: int
    pages: int = 0
    pages_done: int = 0
    nested_pages: int = 0
    seen: int = 0
    new: int = 0
    total: int | None = None
    next: FullCursor | None = None
    capped: bool = False
    nested_done: int = 0
    nested_total: int = 0

    @property
    def finished(self) -> bool:
        return self.next is None

    def summary(self) -> str:
        state = "done" if self.finished else "to be continued"
        capped = ", main capped" if self.capped else ""
        return (
            f"part {self.part}: {self.new}/{self.seen} new over {self.pages} pages "
            f"({self.pages_done} total{capped}), nested {self.nested_done}/{self.nested_total} "
            f"roots ({state})"
        )


@dataclass
class _Slice:
    budget: Budget
    clock: Clock
    requests: int = 0
    deadline: datetime = field(init=False)

    def __post_init__(self) -> None:
        self.deadline = self.clock.now() + self.budget.duration

    def spend(self) -> None:
        self.requests += 1

    @property
    def spent(self) -> bool:
        return self.requests >= self.budget.requests or self.clock.now() >= self.deadline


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
    pages: Iterable[dict[str, Any]], limit: int | None
) -> list[tuple[dict[str, Any], CommentFlag]]:
    """Pinned replies (`top_replies`) plus at most `limit` (None: all) regular replies, in page
    order."""
    items: list[tuple[dict[str, Any], CommentFlag]] = []
    kept = 0
    for data in pages:
        items += [(r, reply_flags(r, top=True)) for r in data.get("top_replies") or []]
        replies = data.get("replies") or []
        for reply in replies if limit is None else replies[: max(0, limit - kept)]:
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

    async def fetch_full(
        self,
        aid: int,
        cursor: FullCursor = FULL_START,
        *,
        priority: int = Priority.BACKFILL,
        budget: Budget = FULL_SLICE,
    ) -> FullCommentReport | None:
        """F-CM-2 full mode: one budgeted slice from `cursor`: the TIME walk, then (once it is
        over or capped) page 1 of the sub-replies of the most replied roots. Needs a login;
        logged out at the start of a slice nothing of it is kept."""
        if not self.logged_in():
            raise NotLoggedInError("comment_full", -101, "full comment mode needs a login")
        async with self.db.read() as session:
            video = await session.get(Video, aid)
        if video is None:
            return None
        fetched_at = self.clock.now()
        meter = _Slice(budget, self.clock)
        report = FullCommentReport(aid, cursor.part, pages_done=cursor.pages_done)
        capped = not cursor.fresh and bool(video.comment_full_capped)
        pages: list[dict[str, Any]] = []
        nested: list[dict[str, Any]] = []
        start = cursor
        try:
            if cursor.phase is FullPhase.MAIN:
                pages, cursor = await self._main_slice(aid, cursor, priority, meter, report)
                capped = capped or report.capped
            if cursor.phase is FullPhase.NESTED:
                cursor = await self._nested_slice(aid, cursor, priority, meter, nested, pages)
        finally:
            if pages or nested:
                await self._archive_full(
                    video.bvid, aid, fetched_at, start, pages, nested, capped, report.part
                )
        report.nested_pages = len(nested)
        report.nested_done = cursor.nested_index
        report.nested_total = len(cursor.nested_roots)
        done = cursor.phase is FullPhase.NESTED and cursor.nested_index >= len(cursor.nested_roots)
        report.next = None if done else replace(cursor, part=cursor.part + 1)
        main_stored = start.phase is FullPhase.MAIN and cursor.phase is FullPhase.NESTED
        async with self.db.write() as session:
            items = collect_replies([n["page"] for n in nested], None)
            if not main_stored:
                items = collect_replies(pages, None) + items
            seen, new = await upsert_comments(session, items, self.clock.now())
            report.seen += seen
            report.new += new
            row = await session.get(Video, aid)
            if row is not None:
                row.comment_fetched_at = fetched_at
                row.comment_full_capped = capped
                row.comment_partial = False
                if report.total is not None:
                    row.comment_total = report.total
                if report.finished:
                    row.comment_full_fetched_at = fetched_at
        return report

    async def _main_slice(
        self,
        aid: int,
        cursor: FullCursor,
        priority: int,
        meter: _Slice,
        report: FullCommentReport,
    ) -> tuple[list[dict[str, Any]], FullCursor]:
        """TIME pages from the cursor; at the end the walk moves on to its nested phase with
        the roots frozen from what is stored by then."""
        try:
            pages, following, capped = await self._time_pages(
                aid, cursor.offset, cursor.pages_done, priority, meter
            )
        except NotLoggedInError:
            if self.on_logged_out:
                await self.on_logged_out()
            raise
        report.pages = len(pages)
        report.pages_done = cursor.pages_done + len(pages)
        report.total = snapshot_total(pages)
        report.capped = capped
        if capped:
            log.warning("full comments av%d capped at %d pages", aid, FULL_MAX_PAGES)
        if following is not None:
            return pages, replace(cursor, offset=following, pages_done=report.pages_done)
        async with self.db.write() as session:
            items = collect_replies(pages, None)
            report.seen, report.new = await upsert_comments(session, items, self.clock.now())
            roots = await nested_roots(session, aid)
        return pages, FullCursor(
            FullPhase.NESTED, "", report.pages_done, cursor.part, tuple(roots), 0
        )

    async def _nested_slice(
        self,
        aid: int,
        cursor: FullCursor,
        priority: int,
        meter: _Slice,
        nested: list[dict[str, Any]],
        pages: list[dict[str, Any]],
    ) -> FullCursor:
        """Page 1 of each remaining root, appended to `nested` as fetched. Logged out midway
        the slice stops there unless it has nothing to keep."""
        index = cursor.nested_index
        while index < len(cursor.nested_roots) and not meter.spent:
            root = cursor.nested_roots[index]
            meter.spend()
            try:
                data = await reply_page(
                    self.client, aid, root, pn=1, ps=FULL_NESTED_PS, priority=priority
                )
            except NotLoggedInError:
                if self.on_logged_out:
                    await self.on_logged_out()
                if not pages and not nested:
                    raise
                break
            nested.append({"root": root, "page": data})
            index += 1
        return replace(cursor, nested_index=index)

    async def _time_pages(
        self, aid: int, offset: str, pages_done: int, priority: int, meter: _Slice
    ) -> tuple[list[dict[str, Any]], str | None, bool]:
        """(pages, offset to continue from or None, capped by FULL_MAX_PAGES)."""
        pages: list[dict[str, Any]] = []
        while True:
            meter.spend()
            data = await main_page(self.client, aid, offset, ReplyMode.TIME, priority)
            pages.append(data)
            following = next_offset(data)
            if following is None or following == offset or not data.get("replies"):
                return pages, None, False
            if pages_done + len(pages) >= FULL_MAX_PAGES:
                return pages, None, True
            if meter.spent:
                return pages, following, False
            offset = following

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

    async def _archive_full(
        self,
        bvid: str,
        aid: int,
        fetched_at: datetime,
        cursor: FullCursor,
        pages: list[dict[str, Any]],
        nested: list[dict[str, Any]],
        capped: bool,
        part: int,
    ) -> None:
        """Sub-reply pages go under `nested`, apart from the TIME `pages`."""
        snapshot = {
            "fetched_at": fetched_at.isoformat(),
            "type": TYPE_VIDEO,
            "oid": aid,
            "mode": int(ReplyMode.TIME),
            "limit": None,
            "logged_in": True,
            "partial": False,
            "capped": capped,
            "part": part,
            "phase": cursor.phase.value,
            "offset": cursor.offset,
            "pages": pages,
            "nested": nested,
        }
        body = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).encode()
        await self.storage.append_zst(self.storage.comments_path(bvid, fetched_at), body)


async def nested_roots(session: AsyncSession, aid: int) -> list[int]:
    """Stored roots of the video with replies, most replied first (F-CM-2)."""
    query = (
        select(Comment.rpid)
        .where(
            Comment.type == TYPE_VIDEO,
            Comment.oid == aid,
            Comment.root == 0,
            Comment.reply_count > 0,
        )
        .order_by(Comment.reply_count.desc(), Comment.rpid.desc())
        .limit(FULL_NESTED_ROOTS)
    )
    return list(await session.scalars(query))


def snapshot_total(pages: list[dict[str, Any]]) -> int | None:
    if not pages:
        return None
    total = (pages[0].get("cursor") or {}).get("all_count")
    return int(total) if total is not None else None
