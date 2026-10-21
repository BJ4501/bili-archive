import sqlite3
from pathlib import Path

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.runtime.migration import MigrationContext

from bili_archive.db.engine import create_sync_engine
from bili_archive.db.models import Base
from bili_archive.migrate import alembic_config, current_revision, head_revision, migrate


def test_fresh_migration_creates_all_tables(tmp_path: Path) -> None:
    db_path = tmp_path / "app.db"
    assert migrate(db_path, tmp_path / "backups") is None
    assert current_revision(db_path) == head_revision(alembic_config(db_path))
    names = {
        r[0]
        for r in sqlite3.connect(db_path).execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )
    }
    assert set(Base.metadata.tables) <= names


def test_migrated_schema_matches_models(tmp_path: Path) -> None:
    db_path = tmp_path / "app.db"
    migrate(db_path, tmp_path / "backups")
    engine = create_sync_engine(db_path)
    with engine.connect() as conn:
        diff = compare_metadata(MigrationContext.configure(conn), Base.metadata)
    engine.dispose()
    assert diff == []


def test_noop_when_up_to_date(tmp_path: Path) -> None:
    db_path, backups = tmp_path / "app.db", tmp_path / "backups"
    migrate(db_path, backups)
    assert migrate(db_path, backups) is None
    assert not backups.exists() or not any(backups.iterdir())


def test_backup_before_upgrade(tmp_path: Path) -> None:
    db_path, backups = tmp_path / "app.db", tmp_path / "backups"
    cfg = alembic_config(db_path)
    migrate(db_path, backups)
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO bili_user (mid, uname, updated_at) VALUES (1, 'up', '2026-01-01')"
        )
    command.downgrade(cfg, "base")
    backup = migrate(db_path, backups)
    assert backup is not None and backup.exists()
    assert backup.parent == backups
    assert current_revision(db_path) == head_revision(cfg)


def test_backup_preserves_data(tmp_path: Path) -> None:
    from bili_archive.migrate import backup_database

    db_path = tmp_path / "app.db"
    migrate(db_path, tmp_path / "backups")
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO bili_user (mid, uname, updated_at) VALUES (7, 'up', '2026-01-01')"
        )
    copy = backup_database(db_path, tmp_path / "backups", "manual")
    assert sqlite3.connect(copy).execute("SELECT uname FROM bili_user WHERE mid=7").fetchone() == (
        "up",
    )
