"""Cover thumbnails for the library grid (F-WEB-1): ffmpeg-scaled, cached under /data/tmp."""

from __future__ import annotations

import asyncio
import os
import uuid
from pathlib import Path

from ..download.tools import MediaTools
from .storage import Storage

COVER_WIDTHS = (160, 320, 640)


def _fresh(cached: Path, src: Path) -> bool:
    return cached.is_file() and cached.stat().st_mtime >= src.stat().st_mtime


async def cover_thumbnail(
    storage: Storage, tools: MediaTools, bvid: str, src: Path, width: int
) -> Path:
    out = storage.cover_cache_path(bvid, width)
    if await asyncio.to_thread(_fresh, out, src):
        return out
    await asyncio.to_thread(out.parent.mkdir, parents=True, exist_ok=True)
    tmp = out.with_name(f".{uuid.uuid4().hex}.jpg")
    try:
        await tools.scale_jpeg(src, width, tmp)
        await asyncio.to_thread(os.replace, tmp, out)
    finally:
        await asyncio.to_thread(tmp.unlink, missing_ok=True)
    return out
