"""Daily online SQLite backup to /config/backups, newest 7 kept (§7)."""

from __future__ import annotations

import logging
import time
from pathlib import Path

from .migrate import backup_database

log = logging.getLogger(__name__)

DAILY_LABEL = "daily"
KEEP = 7
MIN_AGE = 23 * 3600.0


def daily_backups(backup_dir: Path) -> list[Path]:
    """Oldest first (file names embed a sortable UTC stamp)."""
    return sorted(backup_dir.glob(f"app-{DAILY_LABEL}-*.db"))


def prune(backup_dir: Path, keep: int = KEEP) -> list[Path]:
    stale = daily_backups(backup_dir)[:-keep] if keep > 0 else daily_backups(backup_dir)
    for path in stale:
        path.unlink(missing_ok=True)
    return stale


def daily_backup(
    db_path: Path,
    backup_dir: Path,
    *,
    keep: int = KEEP,
    min_age: float = MIN_AGE,
    now: float | None = None,
) -> Path | None:
    """Back up unless the newest daily backup is younger than `min_age` seconds."""
    existing = daily_backups(backup_dir)
    now = time.time() if now is None else now
    if existing and now - existing[-1].stat().st_mtime < min_age:
        return None
    path = backup_database(db_path, backup_dir, DAILY_LABEL)
    removed = prune(backup_dir, keep)
    log.info("database backed up to %s (%d old backups removed)", path.name, len(removed))
    return path
