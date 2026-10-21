"""Comment endpoint (F-CM-1/F-CM-2): WBI cursor pagination via `pagination_str`."""

from __future__ import annotations

import json
from enum import IntEnum
from typing import Any

from ..db.enums import Priority
from .client import API, BiliClient

MAIN_URL = f"{API}/x/v2/reply/wbi/main"
TYPE_VIDEO = 1
WEB_LOCATION = 1315875


class ReplyMode(IntEnum):
    TIME = 2
    HOT = 3


def pagination_str(offset: str) -> str:
    return json.dumps({"offset": offset}, separators=(",", ":"))


def next_offset(data: dict[str, Any]) -> str | None:
    """Offset of the following page, None once the cursor reports the end."""
    cursor = data.get("cursor") or {}
    if cursor.get("is_end"):
        return None
    offset = (cursor.get("pagination_reply") or {}).get("next_offset")
    return str(offset) if offset else None


async def main_page(
    client: BiliClient,
    aid: int,
    offset: str = "",
    mode: ReplyMode = ReplyMode.HOT,
    priority: int = Priority.REFRESH,
) -> dict[str, Any]:
    params = {
        "oid": aid,
        "type": TYPE_VIDEO,
        "mode": int(mode),
        "pagination_str": pagination_str(offset),
        "plat": 1,
        "web_location": WEB_LOCATION,
    }
    data = await client.get(MAIN_URL, params=params, priority=priority, signed=True)
    return data if isinstance(data, dict) else {}
