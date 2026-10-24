import os
import sqlite3

from bili_archive.backup import daily_backup, daily_backups
from bili_archive.bili import BiliClient
from bili_archive.config import Settings
from bili_archive.db import Database
from bili_archive.db.models import Video
from bili_archive.runtime.system import maintenance_tasks
from bili_archive.services import AppServices


async def test_online_backup_is_consistent(db: Database, settings: Settings) -> None:
    async with db.write() as session:
        session.add(Video(aid=1, bvid="BV1xx411c7mD"))
    path = daily_backup(settings.db_path, settings.backup_dir)
    assert path is not None and path.name.startswith("app-daily-") and path.suffix == ".db"
    assert not list(settings.backup_dir.glob("*.partial"))
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT bvid FROM video").fetchall() == [("BV1xx411c7mD",)]


def test_skips_when_recent_and_keeps_seven(db: Database, settings: Settings) -> None:
    first = daily_backup(settings.db_path, settings.backup_dir)
    assert first is not None
    assert daily_backup(settings.db_path, settings.backup_dir) is None
    for _ in range(9):
        assert daily_backup(settings.db_path, settings.backup_dir, min_age=0) is not None
    kept = daily_backups(settings.backup_dir)
    assert len(kept) == 7 and first not in kept
    stale = kept[-1]
    os.utime(stale, (stale.stat().st_atime, stale.stat().st_mtime - 24 * 3600))
    assert daily_backup(settings.db_path, settings.backup_dir) is not None


def test_premigrate_backups_are_not_pruned(db: Database, settings: Settings) -> None:
    keep = settings.backup_dir / "app-premigrate-none-20260101T000000000000Z.db"
    keep.parent.mkdir(parents=True, exist_ok=True)
    keep.write_bytes(b"")
    for _ in range(8):
        daily_backup(settings.db_path, settings.backup_dir, min_age=0, keep=2)
    assert keep.exists() and len(daily_backups(settings.backup_dir)) == 2


async def test_backup_runs_as_maintenance_task(
    db: Database, settings: Settings, client: BiliClient
) -> None:
    services = AppServices(db, settings, client, accounts=None)  # type: ignore[arg-type]
    tasks = {t.name: t for t in maintenance_tasks(services)}
    assert "watchdog" not in tasks
    task = tasks["db_backup"]
    assert not task.uses_api
    await task.action()
    assert len(daily_backups(settings.backup_dir)) == 1
