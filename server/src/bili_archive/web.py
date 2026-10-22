"""Static Web UI hosting (F-WEB, PRD §4): built assets, `/watch/{bvid}` and SPA history fallback."""

from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, Response, status
from fastapi.exception_handlers import http_exception_handler
from fastapi.responses import FileResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

RESERVED_PREFIXES = ("api", "media", "metrics", "compat", "userscript", "assets")
RESERVED_PATHS = frozenset({"docs", "redoc", "openapi.json"})
INDEX_HEADERS = {"Cache-Control": "no-cache"}
ASSET_HEADERS = {"Cache-Control": "public, max-age=31536000, immutable"}


def is_spa_path(path: str) -> bool:
    first = path.lstrip("/").split("/", 1)[0]
    return first not in RESERVED_PREFIXES and first not in RESERVED_PATHS


def contained_file(root: Path, relative: str) -> Path | None:
    root = root.resolve()
    candidate = (root / relative.lstrip("/")).resolve()
    if candidate != root and candidate.is_relative_to(root) and candidate.is_file():
        return candidate
    return None


class WebDist:
    def __init__(self, root: Path) -> None:
        self.root = root

    def index(self) -> FileResponse:
        path = self.root / "index.html"
        if not path.is_file():
            raise HTTPException(status.HTTP_404_NOT_FOUND, "web ui not built")
        return FileResponse(path, media_type="text/html", headers=INDEX_HEADERS)

    def asset(self, relative: str) -> FileResponse:
        path = contained_file(self.root / "assets", relative)
        if path is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "asset not found")
        return FileResponse(path, headers=ASSET_HEADERS)

    def fallback(self, path: str) -> FileResponse:
        """Top-level files from `public/` (favicon etc.), otherwise index.html."""
        found = contained_file(self.root, path) if "/" not in path.strip("/") else None
        return FileResponse(found) if found else self.index()


def install_web(app: FastAPI, root: Path) -> None:
    """Registered after the API routers. Unmatched GET/HEAD outside the reserved prefixes get
    index.html via the 404 handler, so unknown API paths keep their JSON 404 (and 405s stay)."""
    dist = WebDist(root)

    @app.api_route("/assets/{relative:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def assets(relative: str) -> FileResponse:
        return dist.asset(relative)

    @app.api_route("/watch/{bvid}", methods=["GET", "HEAD"], include_in_schema=False)
    async def watch(bvid: str) -> FileResponse:
        return dist.index()

    async def not_found(request: Request, exc: Exception) -> Response:
        assert isinstance(exc, StarletteHTTPException)
        path = request.url.path
        routed = request.scope.get("endpoint") is not None
        if request.method in ("GET", "HEAD") and not routed and is_spa_path(path):
            try:
                return dist.fallback(path)
            except HTTPException as missing:
                exc = missing
        return await http_exception_handler(request, exc)

    app.add_exception_handler(status.HTTP_404_NOT_FOUND, not_found)
