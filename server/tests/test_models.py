import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError, StatementError

from bili_archive.db import Database
from bili_archive.db.enums import (
    AccountMode,
    ArchiveStatus,
    DanmakuSource,
    JobStatus,
    Priority,
    RemoteStatus,
    TrackKind,
)
from bili_archive.db.models import (
    Account,
    Danmaku,
    FavoriteFolder,
    FavoriteItem,
    Job,
    MediaTrack,
    Page,
    Video,
    VideoRevision,
)


def _job(key: str, status: JobStatus = JobStatus.QUEUED, priority: int = Priority.RESCUE) -> Job:
    return Job(type="rescue", target=key, dedup_key=key, priority=priority, status=status)


async def _seed_video(db: Database, aid: int = 1, cid: int = 10) -> None:
    async with db.write() as s:
        s.add(Video(aid=aid, bvid=f"BV{aid:010d}"))
        await s.flush()
        s.add(Page(aid=aid, cid=cid, page_no=1))


async def test_sqlite_pragmas(db: Database) -> None:
    async with db.read() as s:
        assert (await s.execute(text("PRAGMA journal_mode"))).scalar() == "wal"
        assert (await s.execute(text("PRAGMA foreign_keys"))).scalar() == 1
        assert (await s.execute(text("PRAGMA busy_timeout"))).scalar() >= 5000


async def test_write_session_uses_begin_immediate(db: Database) -> None:
    async with db.write() as s:
        await s.execute(text("SELECT 1"))
        other = Database(db.path)
        try:
            async with other.engine.connect() as conn:
                await conn.exec_driver_sql("PRAGMA busy_timeout=0")
                with pytest.raises(Exception, match="locked"):
                    await conn.exec_driver_sql("BEGIN IMMEDIATE")
        finally:
            await other.dispose()


async def test_concurrent_writers_serialize(db: Database) -> None:
    async def add(i: int) -> None:
        async with db.write() as s:
            s.add(Video(aid=i, bvid=f"BV{i:010d}"))

    await asyncio.gather(*(add(i) for i in range(1, 21)))
    async with db.read() as s:
        assert len((await s.scalars(select(Video))).all()) == 20


async def test_video_defaults_and_enums(db: Database) -> None:
    await _seed_video(db)
    async with db.read() as s:
        v = await s.get(Video, 1)
        assert v is not None
        assert v.remote_status is RemoteStatus.NORMAL
        assert v.archive_status is ArchiveStatus.PENDING
        assert v.first_seen_at.tzinfo is UTC


async def test_enum_check_constraint_enforced_in_db(db: Database) -> None:
    await _seed_video(db)
    with pytest.raises(IntegrityError):
        async with db.write() as s:
            await s.execute(text("UPDATE video SET remote_status='gone' WHERE aid=1"))


async def test_invalid_enum_rejected_by_orm(db: Database) -> None:
    with pytest.raises(StatementError):
        async with db.write() as s:
            s.add(Video(aid=2, bvid="BV2", archive_status="weird"))


async def test_bvid_unique(db: Database) -> None:
    await _seed_video(db)
    with pytest.raises(IntegrityError):
        async with db.write() as s:
            s.add(Video(aid=2, bvid="BV0000000001"))


async def test_job_dedup_only_for_active(db: Database) -> None:
    async with db.write() as s:
        s.add_all([_job("v:1", JobStatus.SUCCEEDED), _job("v:1", JobStatus.FAILED), _job("v:1")])
    with pytest.raises(IntegrityError):
        async with db.write() as s:
            s.add(_job("v:1", JobStatus.RUNNING))
    async with db.write() as s:
        job = (await s.scalars(select(Job).where(Job.status == JobStatus.QUEUED))).one()
        job.status = JobStatus.CANCELLED
    async with db.write() as s:
        s.add(_job("v:1", JobStatus.RUNNING))


async def test_job_priority_range(db: Database) -> None:
    with pytest.raises(IntegrityError):
        async with db.write() as s:
            s.add(_job("v:2", priority=5))


async def test_single_current_account(db: Database) -> None:
    async with db.write() as s:
        s.add(Account(mode=AccountMode.MAIN, ua="UA", is_current=True))
        s.add(Account(mode=AccountMode.ALT, ua="UA", is_current=False))
    with pytest.raises(IntegrityError):
        async with db.write() as s:
            s.add(Account(mode=AccountMode.ALT, ua="UA", is_current=True))


async def test_favorite_item_composite_pk_and_fk(db: Database) -> None:
    async with db.write() as s:
        s.add(FavoriteFolder(media_id=100, title="f"))
        await s.flush()
        s.add(FavoriteItem(media_id=100, resource_type=2, resource_id=1))
    with pytest.raises(IntegrityError):
        async with db.write() as s:
            s.add(FavoriteItem(media_id=100, resource_type=2, resource_id=1))
    with pytest.raises(IntegrityError):
        async with db.write() as s:
            s.add(FavoriteItem(media_id=999, resource_type=2, resource_id=1))


async def test_video_delete_cascades(db: Database) -> None:
    await _seed_video(db)
    now = datetime.now(UTC)
    async with db.write() as s:
        s.add(VideoRevision(aid=1, title="t", tags_json=["a"], raw_json={"k": 1}))
        s.add(MediaTrack(cid=10, kind=TrackKind.VIDEO, bili_id=80, path="p/v.m4s"))
        s.add(Danmaku(dmid=5, cid=10, content="hi", source=DanmakuSource.SEG, ctime=now))
    async with db.write() as s:
        await s.execute(text("DELETE FROM video WHERE aid=1"))
    async with db.read() as s:
        for table in ("page", "video_revision", "media_track", "danmaku"):
            assert (await s.execute(text(f"SELECT COUNT(*) FROM {table}"))).scalar() == 0


async def test_track_requires_existing_page(db: Database) -> None:
    with pytest.raises(IntegrityError):
        async with db.write() as s:
            s.add(MediaTrack(cid=404, kind=TrackKind.AUDIO, bili_id=30280, path="a.m4s"))


async def test_datetimes_roundtrip_as_utc(db: Database) -> None:
    local = datetime(2026, 1, 1, 8, 0, tzinfo=UTC) + timedelta()
    async with db.write() as s:
        s.add(Video(aid=3, bvid="BV3", pubdate=local.astimezone()))
    async with db.read() as s:
        v = await s.get(Video, 3)
        assert v is not None and v.pubdate == local and v.pubdate.tzinfo is UTC


async def test_naive_datetime_rejected(db: Database) -> None:
    with pytest.raises(StatementError):
        async with db.write() as s:
            s.add(Video(aid=4, bvid="BV4", pubdate=datetime(2026, 1, 1)))
