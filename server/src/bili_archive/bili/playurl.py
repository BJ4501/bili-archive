"""Stream and player endpoints (F-DL-2, F-DL-7)."""

from __future__ import annotations

from typing import Any

from ..db.enums import Priority
from .client import API, BiliClient

PLAYURL_URL = f"{API}/x/player/wbi/playurl"
PLAYER_V2_URL = f"{API}/x/player/wbi/v2"

FNVAL_DASH = 16
FNVAL_HDR = 64
FNVAL_4K = 128
FNVAL_DOLBY_AUDIO = 256
FNVAL_DOLBY_VISION = 512
FNVAL_8K = 1024
FNVAL_AV1 = 2048
FNVAL = (
    FNVAL_DASH
    | FNVAL_HDR
    | FNVAL_4K
    | FNVAL_DOLBY_AUDIO
    | FNVAL_DOLBY_VISION
    | FNVAL_8K
    | FNVAL_AV1
)


async def playurl(
    client: BiliClient, bvid: str, cid: int, qn: int, priority: int = Priority.DOWNLOAD
) -> dict[str, Any]:
    params = {"bvid": bvid, "cid": cid, "qn": qn, "fnval": FNVAL, "fnver": 0, "fourk": 1}
    return dict(await client.get(PLAYURL_URL, params=params, priority=priority, signed=True) or {})


async def player_info(
    client: BiliClient, aid: int, cid: int, priority: int = Priority.DOWNLOAD
) -> dict[str, Any]:
    params = {"aid": aid, "cid": cid}
    data = await client.get(PLAYER_V2_URL, params=params, priority=priority, signed=True)
    return dict(data or {})
