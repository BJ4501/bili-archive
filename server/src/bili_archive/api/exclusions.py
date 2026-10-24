"""F-FAV-7 「不再同步」list (§5.1 `/api/sync-exclusions`) and the 409 of manual enqueues."""

from __future__ import annotations

from fastapi import HTTPException, status

from ..archive.exclusions import EXCLUDED_MESSAGE, is_excluded
from ..bili.bvid import bv2av
from ..db import Database


async def reject_excluded(db: Database, bvid: str) -> None:
    async with db.read() as session:
        if await is_excluded(session, bv2av(bvid)):
            raise HTTPException(status.HTTP_409_CONFLICT, EXCLUDED_MESSAGE)
