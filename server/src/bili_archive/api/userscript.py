"""Userscript distribution (F-US-1, PRD §5.1): the built `.user.js`, no auth, with the
@updateURL/@downloadURL placeholder replaced by this server's public address."""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response, status

from ..settings_store import effective_runtime
from .deps import database

router = APIRouter()
BASE_URL_PLACEHOLDER = "__BA_BASE_URL__"
HEADER_END = "// ==/UserScript=="
MEDIA_TYPE = "application/javascript; charset=utf-8"


def render_userscript(source: str, base_url: str) -> str:
    """Replace the placeholder in the metadata block only."""
    header, sep, body = source.partition(HEADER_END)
    if not sep:
        return source
    return header.replace(BASE_URL_PLACEHOLDER, base_url) + sep + body


def read_userscript(path: Path | None) -> str | None:
    if path is None or not path.is_file():
        return None
    return path.read_text(encoding="utf-8")


@router.api_route("/userscript/bili-archive.user.js", methods=["GET", "HEAD"])
async def userscript(request: Request) -> Response:
    settings = request.app.state.settings
    source = await asyncio.to_thread(read_userscript, settings.userscript_path)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "userscript not built")
    runtime = await effective_runtime(database(request), settings)
    base_url = runtime.public_base_url or str(request.base_url).rstrip("/")
    body = render_userscript(source, base_url)
    return Response(body, media_type=MEDIA_TYPE, headers={"Cache-Control": "no-cache"})
