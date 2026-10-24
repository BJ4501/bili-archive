import json
from datetime import UTC, datetime, timedelta

import respx
from sqlalchemy import delete, select

from bili_archive.archive.rebuild import rebuild_index
from bili_archive.archive.storage import Storage
from bili_archive.bili import BiliClient
from bili_archive.bili.bvid import av2bv
from bili_archive.comments.service import CommentService
from bili_archive.config import Settings
from bili_archive.danmaku.service import Budget
from bili_archive.db import Database
from bili_archive.db.enums import ArchiveStatus, DanmakuSource, RemoteStatus
from bili_archive.db.models import (
    BiliUser,
    Comment,
    Danmaku,
    MediaTrack,
    Page,
    Video,
    VideoRevision,
)

from .fav_fixtures import media as fav_media
from .fav_fixtures import view_data
from .job_fakes import FakeClock
from .test_comments import ReplyServer, reply

AID, CID_OLD, CID_NEW = 117465275176769, 1001, 1002
BVID = av2bv(AID)
T1 = datetime(2026, 10, 1, tzinfo=UTC)
T2 = T1 + timedelta(days=3)
XML = (
    '<?xml version="1.0" encoding="UTF-8"?><i>'
    '<d p="1.5,1,25,16777215,1792425492,0,abcd,8001,5">xml 弹幕</d></i>'
).encode()


def page(cid: int) -> dict:
    return {"cid": cid, "page": 1, "part": f"cid {cid}", "duration": 4}


async def write_video(storage: Storage) -> None:
    for moment, cid, title in ((T1, CID_OLD, "old"), (T2, CID_NEW, "new")):
        data = view_data(aid=AID, bvid=BVID, title=title, pages=[page(cid)], duration=4)
        document = {"captured_at": moment.isoformat(), "source": "view", "data": data, "tags": []}
        await storage.write_json(storage.revision_path(BVID, moment), document)
        await storage.write_bytes(storage.cover_path(BVID, moment), b"jpeg")
        folder = storage.media_dir(BVID, 1, cid)
        await storage.write_bytes(folder / "video_80_7.m4s", b"v" * 10)
        description = {
            "id": 80,
            "codecid": 7,
            "codecs": "avc1.64001F",
            "bandwidth": 900,
            "width": 1920,
            "height": 1080,
            "frameRate": "25",
            "segment_base": {"initialization": "0-10", "index_range": "11-20"},
        }
        entry = {
            "file": "video_80_7.m4s",
            "kind": "video",
            "size": 10,
            "source": "dash",
            "captured_at": moment.isoformat(),
            "description": description,
            "is_primary": True,
        }
        tracks = {"aid": AID, "bvid": BVID, "cid": cid, "page_no": 1, "tracks": [entry]}
        await storage.write_json(storage.tracks_json_path(BVID, 1, cid), tracks)
    await storage.append_zst(storage.danmaku_xml_path(BVID, CID_NEW, T2), XML)
    (storage.danmaku_dir(BVID, CID_NEW) / "notes.txt").write_text("ignored")
    snapshot = {
        "fetched_at": T2.isoformat(),
        "limit": 1,
        "partial": True,
        "pages": [{"replies": [reply(11, 5), reply(12, 3)], "top_replies": [reply(10, 1)]}],
    }
    body = json.dumps(snapshot).encode()
    await storage.append_zst(storage.comments_path(BVID, T2), body)
    await storage.write_bytes(storage.avatar_path(42), b"jpeg")


async def test_rebuild_from_handmade_archive(db: Database, settings: Settings) -> None:
    storage = Storage(settings.data_dir)
    await write_video(storage)
    lost = av2bv(170001)
    item = fav_media(170001, 1_790_000_000, attr=9)
    fav_doc = {"captured_at": T1.isoformat(), "source": "fav_list", "data": item, "tags": []}
    await storage.write_json(storage.revision_path(lost, T1), fav_doc)
    broken = av2bv(170002)
    storage.revision_path(broken, T1).parent.mkdir(parents=True)
    storage.revision_path(broken, T1).write_text("{not json")
    (storage.root / "videos" / "zz" / "not-a-bvid").mkdir(parents=True)

    report = await rebuild_index(db, settings.data_dir)
    assert report.videos == 2 and len(report.errors) == 1 and broken in report.errors[0]
    assert (report.revisions, report.pages, report.tracks) == (3, 2, 2)
    assert (report.danmaku_files, report.danmaku_new, report.comments_new) == (1, 1, 2)

    async with db.read() as session:
        video = await session.get(Video, AID)
        pages = {p.cid: p for p in await session.scalars(select(Page).where(Page.aid == AID))}
        revisions = list(
            await session.scalars(select(VideoRevision).order_by(VideoRevision.captured_at))
        )
        tracks = list(await session.scalars(select(MediaTrack).order_by(MediaTrack.cid)))
        danmaku = await session.get(Danmaku, 8001)
        comments = {c.rpid: c for c in await session.scalars(select(Comment))}
        lost_video = await session.get(Video, 170001)
        avatar = await session.get(BiliUser, 42)

    assert video.archive_status is ArchiveStatus.COMPLETE
    assert video.remote_status is RemoteStatus.NORMAL and video.duration == 4
    assert video.first_seen_at == T1 and video.comment_partial and video.comment_fetched_at == T2
    assert pages[CID_OLD].removed_at == T2 and pages[CID_NEW].removed_at is None
    assert pages[CID_OLD].first_seen_at == T1 and pages[CID_NEW].part_title == "cid 1002"
    assert [r.title for r in revisions if r.aid == AID] == ["old", "new"]
    assert all(r.cover_path and r.cover_path.endswith(".jpg") for r in revisions if r.aid == AID)
    assert [(t.cid, t.bili_id, t.codecid, t.width, t.frame_rate) for t in tracks] == [
        (CID_OLD, 80, 7, 1920, "25"),
        (CID_NEW, 80, 7, 1920, "25"),
    ]
    assert (tracks[0].init_range, tracks[0].index_range, tracks[0].size) == ("0-10", "11-20", 10)
    assert danmaku.source is DanmakuSource.XML and danmaku.content == "xml 弹幕"
    assert danmaku.first_seen_at == T2 and danmaku.progress_ms == 1500
    assert set(comments) == {10, 11}
    assert lost_video.archive_status is ArchiveStatus.PARTIAL and lost_video.duration
    assert avatar.face_path == "avatars/42.jpg"

    again = await rebuild_index(db, settings.data_dir, [BVID])
    assert again.videos == 1 and (again.revisions, again.tracks, again.danmaku_new) == (0, 0, 0)


async def test_rebuild_full_mode_snapshot_keeps_every_reply(
    db: Database, settings: Settings
) -> None:
    storage = Storage(settings.data_dir)
    await write_video(storage)
    pages = [{"replies": [reply(300 + n * 10 + i, 1) for i in range(10)]} for n in range(25)]
    snapshot = {
        "fetched_at": T2.isoformat(),
        "mode": 2,
        "limit": None,
        "part": 1,
        "partial": False,
        "capped": True,
        "pages": pages,
    }
    await storage.append_zst(
        storage.comments_path(BVID, T2 + timedelta(hours=1)), json.dumps(snapshot).encode()
    )
    report = await rebuild_index(db, settings.data_dir, [BVID])
    assert report.comments_new == 2 + 250
    async with db.read() as session:
        video = await session.get_one(Video, AID)
    assert video.comment_full_capped is True and video.comment_partial is False


async def test_rebuild_restores_nested_sub_replies(
    db: Database, settings: Settings, client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    storage = Storage(settings.data_dir)
    async with db.write() as session:
        session.add(Video(aid=AID, bvid=BVID, duration=4))
    replies = ReplyServer(total_pages=2).install(bili_mock)
    replies.rcounts = {10_000 + n: 3 + n for n in range(5)}
    svc = CommentService(db, client, storage, FakeClock(), logged_in=lambda: True)
    first = await svc.fetch_full(AID, budget=Budget(requests=4))
    assert first is not None and first.next is not None
    svc.clock.advance(timedelta(seconds=1))
    assert await svc.fetch_full(AID, first.next) is not None

    async with db.read() as session:
        before = {(c.rpid, c.root) for c in await session.scalars(select(Comment))}
        total = (await session.get_one(Video, AID)).comment_total
    async with db.write() as session:
        await session.execute(delete(Comment))
    await rebuild_index(db, settings.data_dir, [BVID])
    async with db.read() as session:
        after = {(c.rpid, c.root) for c in await session.scalars(select(Comment))}
        video = await session.get_one(Video, AID)
    assert len([r for r in before if r[1]]) == 3 + 4 + 5 + 6 + 7
    assert after == before and video.comment_total == total == 40


async def test_rebuild_keeps_db_only_state(db: Database, settings: Settings) -> None:
    storage = Storage(settings.data_dir)
    await write_video(storage)
    async with db.write() as session:
        session.add(
            Video(
                aid=AID,
                bvid=BVID,
                remote_status=RemoteStatus.DELETED,
                archive_status=ArchiveStatus.PARTIAL,
                incomplete_reason="interactive",
            )
        )
    await rebuild_index(db, settings.data_dir)
    async with db.read() as session:
        video = await session.get(Video, AID)
    assert video.remote_status is RemoteStatus.DELETED
    assert video.archive_status is ArchiveStatus.PARTIAL
