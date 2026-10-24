import sqlite3
from pathlib import Path

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.runtime.migration import MigrationContext

from bili_archive.db.engine import create_sync_engine
from bili_archive.db.fts import include_name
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
        context = MigrationContext.configure(conn, opts={"include_name": include_name})
        diff = compare_metadata(context, Base.metadata)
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


def test_video_fts_backfills_latest_revision(tmp_path: Path) -> None:
    db_path = tmp_path / "app.db"
    cfg = alembic_config(db_path)
    command.upgrade(cfg, "0005")
    with sqlite3.connect(db_path) as conn:
        conn.executescript(
            """
            INSERT INTO bili_user (mid, uname, updated_at) VALUES (9, '机械老王', '2026-01-01');
            INSERT INTO video (aid, bvid, owner_mid, remote_status, remote_status_hits,
                archive_status, first_seen_at) VALUES (5, 'BV1xx', 9, 'normal', 0, 'pending',
                '2026-01-01');
            INSERT INTO video_revision (aid, title, "desc", tags_json, raw_json, captured_at)
                VALUES (5, '旧标题', '', '[]', '{}', '2026-01-01'),
                       (5, '挖掘机教学', '简介', '[{"tag_name": "工程车辆"}, "纯文本标签"]', '{}',
                        '2026-01-02');
            """
        )
    migrate(db_path, tmp_path / "backups")

    def match(q: str) -> list[int]:
        with sqlite3.connect(db_path) as conn:
            return [r[0] for r in conn.execute("SELECT rowid FROM video_fts(?)", (f'"{q}"',))]

    assert match("挖掘机") == [5]
    assert match("工程车") == [5]
    assert match("纯文本") == [5]
    assert match("老王") == []  # trigram needs >= 3 characters
    assert match("机械老") == [5]
    assert match("旧标题") == []
    command.downgrade(cfg, "0005")
    with sqlite3.connect(db_path) as conn:
        leftovers = conn.execute(
            "SELECT name FROM sqlite_master WHERE name LIKE 'video_fts%'"
        ).fetchall()
    assert leftovers == []


def test_danmaku_comment_fts_backfill_and_triggers(tmp_path: Path) -> None:
    db_path = tmp_path / "app.db"
    cfg = alembic_config(db_path)
    command.upgrade(cfg, "0008")
    with sqlite3.connect(db_path) as conn:
        conn.executescript(
            """
            INSERT INTO video (aid, bvid, remote_status, remote_status_hits, archive_status,
                first_seen_at) VALUES (5, 'BV1xx', 'normal', 0, 'pending', '2026-01-01');
            INSERT INTO page (cid, aid, page_no, part_title, first_seen_at)
                VALUES (50, 5, 1, '', '2026-01-01');
            INSERT INTO danmaku (dmid, cid, progress_ms, mode, fontsize, color, content, pool,
                weight, attr, source, first_seen_at, last_seen_at)
                VALUES (1, 50, 0, 1, 25, 0, '前方高能预警', 0, 0, 0, 'seg', '2026-01-01',
                        '2026-01-01');
            INSERT INTO comment (rpid, type, oid, root, parent, dialog, content, "like",
                reply_count, flags, first_seen_at, last_seen_at)
                VALUES (7, 1, 5, 0, 0, 0, '挖掘机技术哪家强', 0, 0, 0, '2026-01-01',
                        '2026-01-01');
            """
        )
    migrate(db_path, tmp_path / "backups")

    def match(fts: str, q: str) -> list[int]:
        with sqlite3.connect(db_path) as conn:
            return [r[0] for r in conn.execute(f"SELECT rowid FROM {fts}(?)", (f'"{q}"',))]

    assert match("danmaku_fts", "高能预") == [1]
    assert match("comment_fts", "技术哪") == [7]
    with sqlite3.connect(db_path) as conn:
        conn.executescript(
            """
            INSERT INTO danmaku (dmid, cid, progress_ms, mode, fontsize, color, content, pool,
                weight, attr, source, first_seen_at, last_seen_at)
                VALUES (2, 50, 0, 1, 25, 0, '空降成功', 0, 0, 0, 'history', '2026-01-01',
                        '2026-01-01');
            UPDATE comment SET content = '蓝翔技校欢迎你' WHERE rpid = 7;
            DELETE FROM danmaku WHERE dmid = 1;
            """
        )
    assert match("danmaku_fts", "空降成") == [2]
    assert match("danmaku_fts", "高能预") == []
    assert match("comment_fts", "技术哪") == []
    assert match("comment_fts", "技校欢") == [7]
    with sqlite3.connect(db_path) as conn:
        conn.execute("DELETE FROM page WHERE cid = 50")
        conn.execute("INSERT INTO comment_fts (comment_fts) VALUES ('integrity-check')")
        conn.execute("INSERT INTO danmaku_fts (danmaku_fts) VALUES ('integrity-check')")
    command.downgrade(cfg, "0008")
    with sqlite3.connect(db_path) as conn:
        leftovers = conn.execute(
            "SELECT name FROM sqlite_master WHERE name LIKE 'danmaku_fts%' "
            "OR name LIKE 'comment_fts%'"
        ).fetchall()
    assert leftovers == []


def test_last_seen_update_does_not_touch_fts(tmp_path: Path) -> None:
    db_path = tmp_path / "app.db"
    migrate(db_path, tmp_path / "backups")
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            'INSERT INTO comment (rpid, type, oid, root, parent, dialog, content, "like", '
            "reply_count, flags, first_seen_at, last_seen_at) "
            "VALUES (7, 1, 5, 0, 0, 0, '挖掘机技术哪家强', 0, 0, 0, '2026-01-01', '2026-01-01')"
        )

        def segments() -> int:
            return conn.execute("SELECT count(*) FROM comment_fts_data").fetchone()[0]

        before = segments()
        conn.execute("UPDATE comment SET last_seen_at = '2026-02-01', \"like\" = 9 WHERE rpid = 7")
        assert segments() == before
        conn.execute("UPDATE comment SET content = '蓝翔技校' WHERE rpid = 7")
        assert segments() > before
