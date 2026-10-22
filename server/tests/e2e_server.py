"""Backend for the Web UI e2e tests: no scheduler, and every outbound request fails loudly.

python -m tests.e2e_server --port 18686 --config <dir> --data <dir> [--web-dist <dir>]
    [--cors-origin https://www.bilibili.com ...] [--userscript <path>]
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path

import httpx
import uvicorn
from fastapi import FastAPI

from bili_archive.app import create_app
from bili_archive.config import Settings
from bili_archive.scheduler import NullScheduler

from .seed_demo import DEMO_PASSWORD, DEMO_SECRET

DEFAULT_WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"


class OutboundRequestError(RuntimeError):
    pass


def _refuse(request: httpx.Request) -> httpx.Response:
    raise OutboundRequestError(f"e2e backend must not call out: {request.method} {request.url}")


def refusing_transport() -> httpx.MockTransport:
    return httpx.MockTransport(_refuse)


def build_app(
    config_dir: Path,
    data_dir: Path,
    web_dist: Path | None,
    cors_origins: list[str] | None = None,
    userscript: Path | None = None,
) -> FastAPI:
    settings = Settings(
        app_secret_key=os.environ.get("APP_SECRET_KEY") or DEMO_SECRET,
        admin_password=os.environ.get("ADMIN_PASSWORD") or DEMO_PASSWORD,
        config_dir=config_dir,
        data_dir=data_dir,
        web_dist_dir=web_dist,
        cors_origins=cors_origins or [],
        userscript_path=userscript,
        webhook_url="",
    )
    return create_app(
        settings,
        NullScheduler,
        bili_transport=refusing_transport(),
        webhook_transport=refusing_transport(),
    )


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m tests.e2e_server")
    parser.add_argument("--port", type=int, default=18686)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--web-dist", type=Path, default=DEFAULT_WEB_DIST)
    parser.add_argument("--cors-origin", action="append", default=[], dest="cors_origins")
    parser.add_argument("--userscript", type=Path, default=None)
    args = parser.parse_args(argv)
    app = build_app(args.config, args.data, args.web_dist, args.cors_origins, args.userscript)
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
