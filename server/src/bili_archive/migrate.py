from __future__ import annotations

import logging
import os
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory

from .db.engine import create_sync_engine, sqlite_url

log = logging.getLogger(__name__)
MIGRATIONS_DIR = Path(__file__).parent / "migrations"


def alembic_config(db_path: Path) -> Config:
    cfg = Config()
    cfg.set_main_option("script_location", str(MIGRATIONS_DIR))
    cfg.set_main_option("sqlalchemy.url", sqlite_url(db_path, driver="pysqlite"))
    cfg.attributes["db_path"] = db_path
    return cfg


def head_revision(cfg: Config) -> str | None:
    return ScriptDirectory.from_config(cfg).get_current_head()


def current_revision(db_path: Path) -> str | None:
    if not db_path.exists():
        return None
    engine = create_sync_engine(db_path)
    try:
        with engine.connect() as conn:
            return MigrationContext.configure(conn).get_current_revision()
    finally:
        engine.dispose()


def backup_database(db_path: Path, backup_dir: Path, label: str) -> Path:
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    target = backup_dir / f"app-{label}-{stamp}.db"
    partial = target.with_name(target.name + ".partial")
    src = sqlite3.connect(db_path)
    dst = sqlite3.connect(partial)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    os.replace(partial, target)
    return target


def migrate(db_path: Path, backup_dir: Path) -> Path | None:
    """Upgrade to head; back up an existing DB first when an upgrade is pending."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    cfg = alembic_config(db_path)
    current = current_revision(db_path)
    if current == head_revision(cfg):
        return None
    backup = None
    if db_path.exists() and db_path.stat().st_size > 0:
        backup = backup_database(db_path, backup_dir, f"premigrate-{current or 'none'}")
        log.info("database backed up to %s before migration", backup)
    command.upgrade(cfg, "head")
    log.info("database migrated from %s to head", current)
    return backup
