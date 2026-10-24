import zlib
from collections.abc import Callable
from datetime import timedelta
from typing import Any
from xml.etree import ElementTree

import httpx
import pytest
import respx
from sqlalchemy import func, select

from bili_archive.archive.storage import Storage, zstd_decompress
from bili_archive.bili import BiliClient
from bili_archive.bili.dm import SEG_URL, XML_URL, DmSegMobileReply, segment_count
from bili_archive.config import Settings
from bili_archive.danmaku.export import ass_color, ass_time, to_ass, to_xml
from bili_archive.danmaku.records import from_segment, from_xml
from bili_archive.danmaku.service import DanmakuService
from bili_archive.db import Database
from bili_archive.db.enums import DanmakuSource, JobStatus, Priority, RefreshTarget
from bili_archive.db.models import Danmaku, Page, RefreshSchedule, Video
from bili_archive.jobs.registry import JobContext
from bili_archive.jobs.types import JobType, JobView
from bili_archive.runtime.handlers import danmaku as danmaku_handler
from bili_archive.services import AppServices

from .bili_fixtures import RAW_DIR, envelope
from .job_fakes import FakeClock

AID, BVID, CID = 117465275176769, "BV1ASnE65EWM", 42861201238
RECORDED = (RAW_DIR / "dmseg.pb").read_bytes()
RECORDED_COUNT = 84


def elem(dmid: int, progress: int, content: str, mode: int = 1, **kw: Any) -> dict[str, Any]:
    return {"id": dmid, "idStr": str(dmid), "progress": progress, "mode": mode, "content": content}


def segment(*elems: dict[str, Any]) -> bytes:
    reply = DmSegMobileReply()
    for item in elems:
        reply.elems.add(fontsize=25, color=0xFFFFFF, midHash="abcd1234", ctime=1792425492, **item)
    return reply.SerializeToString()


ADVANCED = '[0,0,"1-1",4.5,"高级弹幕",0,0,0,0,500,0,true,"黑体",1]'
BAS = "def text t {content='BAS'} set t {x=10%} 1s"
SEG2 = segment(
    elem(9001, 400_000, "第二段"),
    elem(9002, 410_000, ADVANCED, mode=7),
    elem(9003, 420_000, BAS, mode=9),
)


class SegServer:
    def __init__(self) -> None:
        self.segments: dict[int, bytes] = {}
        self.calls: list[dict[str, str]] = []
        self.handler: Callable[[httpx.Request], httpx.Response] | None = None

    def _seg(self, request: httpx.Request) -> httpx.Response:
        params = dict(request.url.params)
        self.calls.append(params)
        if self.handler:
            return self.handler(request)
        body = self.segments.get(int(params["segment_index"]))
        if body is None:
            return httpx.Response(304)
        return httpx.Response(
            200, content=body, headers={"content-type": "application/octet-stream"}
        )

    def install(self, mock: respx.MockRouter) -> "SegServer":
        mock.get(SEG_URL, name="seg").mock(side_effect=self._seg)
        return self


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def storage(settings: Settings) -> Storage:
    return Storage(settings.data_dir)


@pytest.fixture
def seg(bili_mock: respx.MockRouter) -> SegServer:
    return SegServer().install(bili_mock)


async def seed(db: Database, duration: int = 800) -> None:
    async with db.write() as session:
        session.add(Video(aid=AID, bvid=BVID, duration=duration))
        await session.flush()
        session.add(Page(cid=CID, aid=AID, page_no=1, duration=duration))


def service(db: Database, client: BiliClient, storage: Storage, clock: FakeClock) -> DanmakuService:
    return DanmakuService(db, client, storage, clock)


async def rows(db: Database) -> dict[int, Danmaku]:
    async with db.read() as session:
        return {d.dmid: d for d in await session.scalars(select(Danmaku))}


# --- parsing ---------------------------------------------------------------------


def test_parse_recorded_segment() -> None:
    records = from_segment(RECORDED)
    assert len(records) == RECORDED_COUNT
    first = records[0]
    assert first.dmid == 2225785372322653696
    assert first.content == "我大徐州，怎么配音不像徐州口音"
    assert (first.mode, first.fontsize, first.color, first.mid_hash) == (
        1,
        25,
        0xFFFFFF,
        "129ef41b",
    )
    assert first.ctime is not None and int(first.ctime.timestamp()) == 1792425492
    assert {r.mode for r in records} <= {1, 4, 5}
    assert all(0 <= r.progress_ms < 360_000 for r in records)
    assert from_segment(b"") == []


def test_segment_count() -> None:
    assert [segment_count(d) for d in (None, 0, 32, 360, 361, 720, 1000)] == [1, 1, 1, 1, 2, 2, 3]


def test_parse_xml_list() -> None:
    body = (
        '<?xml version="1.0" encoding="UTF-8"?><i><chatid>1</chatid>'
        '<d p="12.34500,5,25,16711680,1792425492,0,abcd,777,8">顶部 &amp; 红</d>'
        '<d p="1,1,25,16777215,0,0,ef01,778">无权重</d>'
        '<d p="broken">x</d></i>'
    ).encode()
    records = from_xml(body)
    assert [(r.dmid, r.progress_ms, r.mode, r.color, r.weight) for r in records] == [
        (777, 12345, 5, 0xFF0000, 8),
        (778, 1000, 1, 0xFFFFFF, 0),
    ]
    assert records[0].content == "顶部 & 红" and records[1].ctime is None


# --- fetch / merge ---------------------------------------------------------------


async def test_fetch_segments_until_304(
    db: Database, client: BiliClient, storage: Storage, clock: FakeClock, seg: SegServer
) -> None:
    await seed(db, duration=1000)
    seg.segments = {1: RECORDED, 2: SEG2}
    report = await service(db, client, storage, clock).fetch(AID, priority=Priority.FIRST_FETCH)

    page = report.pages[0]
    assert page.source is DanmakuSource.SEG and page.segments == 2
    assert page.new == page.seen == RECORDED_COUNT + 3
    assert [c["segment_index"] for c in seg.calls] == ["1", "2", "3"]
    assert {(c["oid"], c["pid"], c["type"]) for c in seg.calls} == {(str(CID), str(AID), "1")}
    assert all("w_rid" in c for c in seg.calls)

    stored = await rows(db)
    assert len(stored) == RECORDED_COUNT + 3
    assert stored[9002].mode == 7 and stored[9002].content == ADVANCED
    assert stored[9003].mode == 9 and stored[9003].content == BAS
    assert stored[9001].source is DanmakuSource.SEG and stored[9001].cid == CID

    files = sorted(storage.danmaku_dir(BVID, CID).iterdir())
    assert [f.name.split(".", 1)[1] for f in files] == ["seg1.pb.zst", "seg2.pb.zst"]
    assert zstd_decompress(files[0].read_bytes()) == RECORDED


async def test_refresh_dedups_and_never_deletes(
    db: Database, client: BiliClient, storage: Storage, clock: FakeClock, seg: SegServer
) -> None:
    await seed(db, duration=700)
    seg.segments = {1: RECORDED, 2: SEG2}
    await service(db, client, storage, clock).fetch(AID)
    first = await rows(db)

    clock.advance(timedelta(days=1))
    seg.segments = {
        1: segment(elem(2225785372322653696, 0, "edited?"), elem(9100, 5, "新")),
        2: b"",
    }
    report = await service(db, client, storage, clock).fetch(AID)
    assert report.new == 1 and report.pages[0].seen == 2

    after = await rows(db)
    assert set(after) == set(first) | {9100}
    kept = after[2225785372322653696]
    assert kept.content == "我大徐州，怎么配音不像徐州口音"
    assert kept.last_seen_at == clock.now() and kept.first_seen_at == first[kept.dmid].first_seen_at
    assert after[9001].last_seen_at == first[9001].last_seen_at
    archives = list(storage.danmaku_dir(BVID, CID).iterdir())
    assert len(archives) == 4


async def test_xml_fallback(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    seg: SegServer,
    bili_mock: respx.MockRouter,
) -> None:
    await seed(db, duration=30)
    seg.handler = lambda _: httpx.Response(200, json=envelope(None, -400, "请求错误"))
    xml = '<i><d p="3.5,1,25,16777215,1792425492,0,abcd,555,5">回退</d></i>'.encode()
    compressor = zlib.compressobj(wbits=-15)
    body = compressor.compress(xml) + compressor.flush()
    route = bili_mock.get(XML_URL).mock(
        return_value=httpx.Response(
            200, content=body, headers={"content-type": "text/xml", "content-encoding": "deflate"}
        )
    )
    report = await service(db, client, storage, clock).fetch(AID)

    assert route.call_count == 1 and route.calls[0].request.url.params["oid"] == str(CID)
    assert report.pages[0].source is DanmakuSource.XML and report.new == 1
    stored = await rows(db)
    assert stored[555].source is DanmakuSource.XML and stored[555].progress_ms == 3500
    (archive,) = storage.danmaku_dir(BVID, CID).iterdir()
    assert archive.name.endswith(".xml.zst") and zstd_decompress(archive.read_bytes()) == xml


async def test_fallback_failure_raises_original(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    seg: SegServer,
    bili_mock: respx.MockRouter,
) -> None:
    await seed(db, duration=30)
    seg.handler = lambda _: httpx.Response(200, json=envelope(None, -400, "bad"))
    bili_mock.get(XML_URL).mock(return_value=httpx.Response(500))
    with pytest.raises(Exception, match="code -400"):
        await service(db, client, storage, clock).fetch(AID)
    assert await rows(db) == {}


async def test_handler_marks_schedule_only_for_full_fetch(
    db: Database,
    client: BiliClient,
    settings: Settings,
    clock: FakeClock,
    seg: SegServer,
) -> None:
    await seed(db, duration=30)
    seg.segments = {1: RECORDED}
    async with db.write() as session:
        session.add(
            RefreshSchedule(
                target_type=RefreshTarget.DANMAKU, target_id=str(AID), next_run_at=clock.now()
            )
        )
    services = AppServices(db, settings, client, None)  # type: ignore[arg-type]

    await danmaku_handler(context(services, clock, snapshot=True, cids=[CID]))
    async with db.read() as session:
        row = await session.get(RefreshSchedule, (RefreshTarget.DANMAKU, str(AID)))
        assert row is not None and row.last_ok_at is None
        assert await session.scalar(select(func.count(Danmaku.dmid))) == RECORDED_COUNT

    clock.advance(timedelta(hours=1))
    await danmaku_handler(context(services, clock))
    async with db.read() as session:
        row = await session.get(RefreshSchedule, (RefreshTarget.DANMAKU, str(AID)))
        assert row is not None and row.last_ok_at == clock.now()


def context(services: AppServices, clock: FakeClock, **payload: Any) -> JobContext:
    job = JobView(
        id=1,
        type=JobType.DANMAKU,
        target=str(AID),
        dedup_key=f"danmaku:{AID}",
        priority=Priority.REFRESH,
        sort_key=0,
        payload={"aid": AID, "bvid": BVID} | payload,
        status=JobStatus.RUNNING,
        attempts=1,
        next_run_at=clock.now(),
        lease_owner="t",
        lease_expires_at=None,
        error=None,
        created_at=clock.now(),
    )

    async def beat() -> bool:
        return True

    return JobContext(job=job, clock=clock, services=services, heartbeat=beat)


# --- export ----------------------------------------------------------------------


def dm(dmid: int, ms: int, mode: int = 1, content: str = "x", **kw: Any) -> Danmaku:
    values = {"fontsize": 25, "color": 0xFFFFFF, "pool": 0, "weight": 1, "mid_hash": "ab"} | kw
    return Danmaku(dmid=dmid, cid=CID, progress_ms=ms, mode=mode, content=content, **values)


def test_xml_export_round_trips() -> None:
    items = [dm(1, 1500, 5, "<b>&\x01", color=0xFF0000), dm(2, 2000, 7, ADVANCED)]
    body = to_xml(CID, items)
    root = ElementTree.fromstring(body)
    assert root.findtext("chatid") == str(CID)
    parsed = from_xml(body.encode())
    assert [(r.dmid, r.progress_ms, r.mode, r.color, r.content) for r in parsed] == [
        (1, 1500, 5, 0xFF0000, "<b>&"),
        (2, 2000, 7, 0xFFFFFF, ADVANCED),
    ]


def test_ass_export() -> None:
    items = [
        dm(1, 1000, 1, "滚动"),
        dm(2, 1000, 1, "同时滚动"),
        dm(3, 2000, 5, "顶部", color=0x00FF00),
        dm(4, 2500, 4, "底部{x}", fontsize=36),
        dm(5, 3000, 7, ADVANCED),
        dm(6, 3000, 9, BAS),
    ]
    body = to_ass(items)
    assert body.startswith("[Script Info]")
    events = [line for line in body.splitlines() if line.startswith("Dialogue:")]
    assert len(events) == 4
    assert "\\move(1920,0," in events[0] and "\\move(1920,49," in events[1]
    assert "\\an8\\pos(960,0)" in events[2] and "\\c&H00FF00" in events[2]
    assert "\\fs65" in events[3] and "底部\\{x\\}" in events[3]
    assert events[0].split(",")[1:3] == ["0:00:01.00", "0:00:09.00"]
    assert ass_time(3725.456) == "1:02:05.46" and ass_color(0x123456) == "&H563412"
