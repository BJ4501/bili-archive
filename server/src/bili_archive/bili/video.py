"""Video metadata endpoints (F-DL-1)."""

from __future__ import annotations

from typing import Any

from ..db.enums import Priority
from .client import API, BiliClient, BiliResponse

VIEW_URL = f"{API}/x/web-interface/wbi/view"
TAGS_URL = f"{API}/x/tag/archive/tags"


async def view(client: BiliClient, bvid: str, priority: int = Priority.RESCUE) -> BiliResponse:
    """Unchecked: non-zero codes carry the remote status (F-FAV-5)."""
    return await client.call(
        "GET", VIEW_URL, params={"bvid": bvid}, priority=priority, signed=True, check=False
    )


async def tags(client: BiliClient, bvid: str, priority: int = Priority.RESCUE) -> list[Any]:
    data = await client.get(TAGS_URL, params={"bvid": bvid}, priority=priority)
    return list(data or [])
