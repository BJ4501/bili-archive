"""Danmaku / comment full-text search (M3, F-WEB-5: plain text + offsets, no HTML)."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, status

from ..bili.bvid import is_bvid
from ..db import Database
from ..search import MAX_PAGE_SIZE, SearchQuery, SearchType, search
from .deps import database, require_admin

router = APIRouter(dependencies=[Depends(require_admin)])
Db = Annotated[Database, Depends(database)]


@router.get("/api/search")
async def search_content(
    db: Db,
    q: str,
    type: SearchType,
    bvid: str | None = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=MAX_PAGE_SIZE),
) -> dict[str, Any]:
    if not q.strip():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "empty query")
    if bvid is not None and not is_bvid(bvid):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid bvid")
    sq = SearchQuery(q.strip(), type, page, page_size, bvid)
    async with db.read() as session:
        return await search(session, sq)
