import argparse
import asyncio
import json
import logging
import sys

import uvicorn
from pydantic import ValidationError

from .app import create_app
from .config import Settings, get_settings
from .db import Database
from .logredact import install_redaction
from .migrate import migrate
from .scheduler import job_system
from .usecases.rebuild import rebuild_index


def _settings() -> Settings:
    try:
        return get_settings()
    except ValidationError as exc:
        errors = "; ".join(
            f"{'.'.join(map(str, e['loc'])) or 'settings'}: {e['msg']}"
            for e in exc.errors(include_input=False, include_url=False)
        )
        logging.critical("invalid configuration, refusing to start: %s", errors)
        sys.exit(2)


def serve(settings: Settings) -> None:
    app = create_app(settings, scheduler_factory=job_system)
    uvicorn.run(app, host=settings.host, port=settings.port, log_config=None)


async def rebuild(settings: Settings, only: list[str]) -> int:
    """Run with the server stopped: restores the index from /data (§3.2)."""
    await asyncio.to_thread(migrate, settings.db_path, settings.backup_dir)
    db = Database(settings.db_path)
    try:
        report = await rebuild_index(db, settings.data_dir, only)
    finally:
        await db.dispose()
    print(json.dumps(report.as_dict(), ensure_ascii=False, indent=1))
    return 1 if report.errors else 0


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="bili_archive")
    commands = root.add_subparsers(dest="command")
    commands.add_parser("serve", help="run API, scheduler and worker (default)")
    rebuild_cmd = commands.add_parser("rebuild-index", help="rebuild the index from /data")
    rebuild_cmd.add_argument("bvids", nargs="*", help="limit to these BV ids")
    return root


def main(argv: list[str] | None = None) -> None:
    args = parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    install_redaction()
    settings = _settings()
    if args.command == "rebuild-index":
        sys.exit(asyncio.run(rebuild(settings, args.bvids)))
    serve(settings)


if __name__ == "__main__":
    main()
