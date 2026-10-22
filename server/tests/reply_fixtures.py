"""Comment rows and snapshots for the /compat/reply tests, built from the recorded reply page."""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from typing import Any

from fastapi.testclient import TestClient

from bili_archive.archive.storage import Storage, zstd_compress
from bili_archive.comments.service import CommentFlag, upsert_comments

from .compat_fixtures import AID, BVID, NOW, recorded

GENERATED = 45
TOP_RPID = 9_000_001
HOT_ROOT = 317635772289


def recorded_page() -> dict[str, Any]:
    return recorded("reply")["data"]


def generated(n: int) -> dict[str, Any]:
    return {
        "rpid": 1_000 + n,
        "oid": AID,
        "type": 1,
        "mid": 500 + n,
        "ctime": int(NOW.timestamp()) - 1_000 + n,
        "like": (n * 7) % GENERATED,
        "rcount": 0,
        "member": {"mid": str(500 + n), "uname": f"用户{n}", "avatar": ""},
        "content": {"message": f"评论 {n}"},
    }


def top_reply() -> dict[str, Any]:
    return {**generated(0), "rpid": TOP_RPID, "like": 1, "content": {"message": "置顶"}}


def store_replies(api: TestClient, items: list[tuple[dict[str, Any], CommentFlag]]) -> None:
    async def write() -> None:
        async with api.app.state.db.write() as session:
            await upsert_comments(session, items, NOW)

    api.portal.call(write)


def store_recorded(api: TestClient) -> None:
    page = recorded_page()
    subs = [s for r in page["replies"] for s in r.get("replies") or []]
    store_replies(api, [(r, CommentFlag(0)) for r in page["replies"] + subs])


def store_generated(api: TestClient) -> None:
    items = [(generated(n), CommentFlag(0)) for n in range(GENERATED)]
    store_replies(api, [*items, (top_reply(), CommentFlag.TOP)])


def write_snapshot(storage: Storage, page: dict[str, Any], age: timedelta) -> None:
    fetched_at: datetime = NOW - age
    snapshot = {"fetched_at": fetched_at.isoformat(), "mode": 3, "partial": False, "pages": [page]}
    path = storage.comments_path(BVID, fetched_at)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(zstd_compress(json.dumps(snapshot, ensure_ascii=False).encode()))
