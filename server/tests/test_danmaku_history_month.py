from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import select

from bili_archive.archive.storage import Storage, stamp, zstd_decompress
from bili_archive.bili.dm import DmSegMobileReply
from bili_archive.config import Settings
from bili_archive.danmaku.history_archive import merge_segments, top_level_fields, write_month
from bili_archive.db import Database
from bili_archive.db.enums import DanmakuSource
from bili_archive.db.models import Danmaku
from bili_archive.usecases.rebuild import rebuild_index

from .test_danmaku import elem, segment
from .test_rebuild import BVID, CID_NEW, T2, write_video

CID = CID_NEW
T0 = datetime(2026, 9, 3, 1, tzinfo=UTC)
JSON_ERROR = b'{"code":-101,"message":"account not login"}'


def files(storage: Storage) -> list[str]:
    return sorted(p.name for p in storage.danmaku_dir(BVID, CID).glob("*.history.*"))


def ids(path: Path) -> list[int]:
    return [e.id for e in DmSegMobileReply.FromString(zstd_decompress(path.read_bytes())).elems]


async def legacy_day(storage: Storage, moment: datetime, day: str, content: bytes) -> Path:
    path = storage.danmaku_history_path(BVID, CID, moment, day)
    await storage.append_zst(path, content)
    return path


def rich(*elems: dict) -> bytes:
    reply = DmSegMobileReply.FromString(segment(*elems))
    reply.state = 1
    reply.ai_flag.dm_flags.add(dmid=1, flag=7)
    return reply.SerializeToString() + b"\xf8\x06\x2a"  # unknown field 111 = 42


def test_merge_keeps_state_ai_flag_and_unknown_fields() -> None:
    merged = merge_segments([rich(elem(1, 1000, "a")), rich(elem(2, 2000, "b"))])
    assert merged is not None
    reply = DmSegMobileReply.FromString(merged)
    assert [e.id for e in reply.elems] == [1, 2] and reply.state == 1
    assert [(f.dmid, f.flag) for f in reply.ai_flag.dm_flags] == [(1, 7)]
    assert [raw for n, raw in top_level_fields(merged) if n == 111] == [b"\xf8\x06\x2a"]


def test_merge_later_copy_wins_in_place() -> None:
    old = segment(elem(1, 1000, "a"), elem(2, 2000, "b"))
    new = segment(elem(2, 2000, "b2"), elem(3, 3000, "c"))
    merged = merge_segments([old, new])
    assert merged is not None
    reply = DmSegMobileReply.FromString(merged)
    assert [(e.id, e.content) for e in reply.elems] == [(1, "a"), (2, "b2"), (3, "c")]


def test_merge_skips_empty_json_and_garbage() -> None:
    assert merge_segments([b"", JSON_ERROR, b"\xff\xff"]) is None
    merged = merge_segments([b"", JSON_ERROR, b"\x0f", segment(elem(5, 1, "e"))])
    assert merged is not None
    assert [e.id for e in DmSegMobileReply.FromString(merged).elems] == [5]


async def test_month_file_folds_legacy_days(settings: Settings) -> None:
    storage = Storage(settings.data_dir)
    await legacy_day(storage, T0, "2026-09-03", segment(elem(1, 1000, "a"), elem(2, 2000, "b")))
    await legacy_day(
        storage, T0 + timedelta(days=1), "2026-09-04", segment(elem(2, 2000, "b"), elem(3, 1, "c"))
    )
    await legacy_day(storage, T0, "2026-10-01", segment(elem(9, 1, "october")))
    now = T0 + timedelta(days=30)

    path = write_month(storage, BVID, CID, now, "2026-09-20", segment(elem(4, 4000, "d")))

    assert path is not None and path.name == f"{stamp(T0)}.history.2026-09.pb.zst"
    assert files(storage) == [path.name, f"{stamp(T0)}.history.2026-10-01.pb.zst"]
    assert ids(path) == [1, 2, 3, 4]


async def test_month_file_replaced_in_place(settings: Settings) -> None:
    storage = Storage(settings.data_dir)
    first = write_month(storage, BVID, CID, T0, "2026-09-03", segment(elem(1, 1, "a")))
    later = T0 + timedelta(days=5)
    second = write_month(storage, BVID, CID, later, "2026-09-08", segment(elem(2, 1, "b")))
    assert first == second and second is not None
    assert files(storage) == [f"{stamp(T0)}.history.2026-09.pb.zst"] and ids(second) == [1, 2]

    assert write_month(storage, BVID, CID, later, "2026-09-09", JSON_ERROR) == second
    assert write_month(storage, BVID, CID, later, "2026-09-10", b"") == second
    assert ids(second) == [1, 2]


async def test_new_month_uses_fetch_stamp_and_skips_empty(settings: Settings) -> None:
    storage = Storage(settings.data_dir)
    assert write_month(storage, BVID, CID, T0, "2026-09-03", b"") is None
    assert files(storage) == []
    path = write_month(storage, BVID, CID, T0, "2026-09-03", segment(elem(1, 1, "a")))
    assert path is not None and path.name == f"{stamp(T0)}.history.2026-09.pb.zst"


async def test_unreadable_legacy_file_is_kept(settings: Settings) -> None:
    storage = Storage(settings.data_dir)
    broken = await legacy_day(storage, T0, "2026-09-03", b"\xff\xff")
    path = write_month(storage, BVID, CID, T0, "2026-09-04", segment(elem(1, 1, "a")))
    assert path is not None and broken.exists() and ids(path) == [1]


async def dm_rows(db: Database) -> dict[int, Danmaku]:
    async with db.read() as session:
        return {d.dmid: d for d in await session.scalars(select(Danmaku))}


async def test_rebuild_reads_month_files(db: Database, settings: Settings) -> None:
    storage = Storage(settings.data_dir)
    await write_video(storage)
    month_at = T2 - timedelta(days=1)
    write_month(storage, BVID, CID, month_at, "2026-09-03", segment(elem(1, 1, "a")))
    write_month(storage, BVID, CID, T2, "2026-09-04", segment(elem(2, 1, "b"), elem(8001, 1, "x")))

    report = await rebuild_index(db, settings.data_dir)

    assert report.danmaku_files == 2 and report.danmaku_new == 3
    rows = await dm_rows(db)
    assert rows[1].source is rows[2].source is rows[8001].source is DanmakuSource.HISTORY
    assert rows[2].first_seen_at == month_at


async def test_rebuild_reads_legacy_day_files(db: Database, settings: Settings) -> None:
    storage = Storage(settings.data_dir)
    await write_video(storage)
    await legacy_day(storage, T0, "2026-09-03", segment(elem(1, 1, "a"), elem(2, 1, "b")))
    await legacy_day(storage, T0 + timedelta(days=1), "2026-09-04", segment(elem(2, 1, "b")))

    report = await rebuild_index(db, settings.data_dir)

    assert report.danmaku_files == 3 and report.danmaku_new == 3
    rows = await dm_rows(db)
    assert rows[1].first_seen_at == rows[2].first_seen_at == T0
    assert rows[2].source is DanmakuSource.HISTORY and rows[8001].source is DanmakuSource.XML
