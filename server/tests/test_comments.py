import copy
import json
from datetime import timedelta
from typing import Any

import httpx
import pytest
import respx
from sqlalchemy import func, select

from bili_archive.archive.storage import Storage, zstd_decompress
from bili_archive.bili import BiliClient
from bili_archive.bili.errors import NotLoggedInError
from bili_archive.bili.reply import MAIN_URL, REPLY_URL, reply_page
from bili_archive.comments import service as comment_service
from bili_archive.comments.query import CommentSort, list_comments
from bili_archive.comments.service import CommentFlag, CommentService
from bili_archive.config import Settings
from bili_archive.danmaku.service import Budget
from bili_archive.db import Database
from bili_archive.db.models import BiliUser, Comment, Video

from .bili_fixtures import RAW_DIR, envelope
from .job_fakes import FakeClock

AID, BVID = 117465275176769, "BV1ASnE65EWM"
RECORDED = json.loads((RAW_DIR / "reply.json").read_text())
RECORDED_NESTED = json.loads((RAW_DIR / "reply_reply.json").read_text())
TEMPLATE = RECORDED["data"]["replies"][0]
PER_PAGE = 20


def reply(rpid: int, like: int, *, mid: int | None = None, **changes: Any) -> dict[str, Any]:
    item = copy.deepcopy(TEMPLATE)
    mid = mid or 1000 + rpid % 7
    item.update(rpid=rpid, rpid_str=str(rpid), like=like, mid=mid, mid_str=str(mid), ctime=rpid)
    item["member"] = item["member"] | {"mid": str(mid), "uname": f"u{mid}"}
    item["content"] = item["content"] | {"message": f"comment {rpid}"}
    item["replies"] = [copy.deepcopy(TEMPLATE)]
    item.update(changes)
    return item


class ReplyServer:
    """Hot-mode cursor pagination: offset tokens "p2", "p3", ...; is_end on the last page."""

    def __init__(self, total_pages: int = 12) -> None:
        self.total_pages = total_pages
        self.calls: list[dict[str, str]] = []
        self.top: list[dict[str, Any]] = []

    def page(self, number: int) -> dict[str, Any]:
        data = copy.deepcopy(RECORDED["data"])
        first = (number - 1) * PER_PAGE
        data["replies"] = [reply(10_000 + first + i, 5000 - first - i) for i in range(PER_PAGE)]
        data["top_replies"] = self.top if number == 1 else []
        end = number >= self.total_pages
        data["cursor"] |= {
            "is_begin": number == 1,
            "is_end": end,
            "all_count": self.total_pages * PER_PAGE,
            "pagination_reply": {} if end else {"next_offset": f"p{number + 1}"},
        }
        return data

    def handle(self, request: httpx.Request) -> httpx.Response:
        params = dict(request.url.params)
        self.calls.append(params)
        offset = json.loads(params["pagination_str"])["offset"]
        number = int(offset[1:]) if offset else 1
        return httpx.Response(200, json=envelope(self.page(number)))

    def respond(self, request: httpx.Request) -> httpx.Response:
        return self.handle(request)

    def install(self, mock: respx.MockRouter) -> "ReplyServer":
        mock.get(MAIN_URL, name="reply").mock(side_effect=lambda r: self.respond(r))
        return self


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def storage(settings: Settings) -> Storage:
    return Storage(settings.data_dir)


@pytest.fixture
def replies(bili_mock: respx.MockRouter) -> ReplyServer:
    return ReplyServer().install(bili_mock)


@pytest.fixture
async def video(db: Database) -> None:
    async with db.write() as session:
        session.add(Video(aid=AID, bvid=BVID, duration=32))


def service(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    *,
    logged_in: bool = True,
    limit: int = 200,
) -> CommentService:
    return CommentService(db, client, storage, clock, logged_in=lambda: logged_in, limit=limit)


async def comments(db: Database) -> dict[int, Comment]:
    async with db.read() as session:
        return {c.rpid: c for c in await session.scalars(select(Comment))}


def snapshots(storage: Storage) -> list[dict[str, Any]]:
    folder = storage.video_dir(BVID) / "comments"
    return [json.loads(zstd_decompress(p.read_bytes())) for p in sorted(folder.iterdir())]


@pytest.mark.usefixtures("video")
async def test_logged_in_paginates_to_limit(
    db: Database, client: BiliClient, storage: Storage, clock: FakeClock, replies: ReplyServer
) -> None:
    replies.top = [reply(1, 3, up_action={"like": True, "reply": True})]
    report = await service(db, client, storage, clock).fetch(AID)

    assert report is not None and not report.partial
    assert report.pages == 10 and report.seen == 201 and report.new == 201
    offsets = [json.loads(c["pagination_str"])["offset"] for c in replies.calls]
    assert offsets == ["", *[f"p{n}" for n in range(2, 11)]]
    assert {(c["oid"], c["type"], c["mode"]) for c in replies.calls} == {(str(AID), "1", "3")}
    assert all("w_rid" in c for c in replies.calls)

    stored = await comments(db)
    assert (
        CommentFlag(stored[1].flags) == CommentFlag.TOP | CommentFlag.UP_LIKE | CommentFlag.UP_REPLY
    )
    first = stored[10_000]
    assert (first.oid, first.root, first.like, first.content) == (AID, 0, 5000, "comment 10000")
    raw = json.loads(zstd_decompress(first.raw_json_zst or b""))
    assert "replies" not in raw and raw["rpid"] == 10_000 and raw["member"]["uname"]

    async with db.read() as session:
        users = list(await session.scalars(select(BiliUser)))
        row = await session.get(Video, AID)
    assert len(users) == 7 and all(u.uname.startswith("u") for u in users)
    assert users[0].face_url and users[0].face_url.startswith("https://")
    assert row is not None and row.comment_partial is False and row.comment_total == 240

    (snapshot,) = snapshots(storage)
    assert snapshot["partial"] is False and len(snapshot["pages"]) == 10
    page = snapshot["pages"][0]
    assert {"cursor", "top_replies", "upper", "config"} <= set(page)
    assert page["top_replies"][0]["rpid"] == 1


@pytest.mark.usefixtures("video")
async def test_logged_out_keeps_first_page_as_partial(
    db: Database, client: BiliClient, storage: Storage, clock: FakeClock, replies: ReplyServer
) -> None:
    report = await service(db, client, storage, clock, logged_in=False).fetch(AID)
    assert report is not None and report.partial and report.pages == 1 and report.seen == PER_PAGE
    assert len(replies.calls) == 1
    async with db.read() as session:
        row = await session.get(Video, AID)
    assert row is not None and row.comment_partial is True
    assert snapshots(storage)[0]["partial"] is True


@pytest.mark.usefixtures("video")
async def test_snapshot_stops_after_first_page_and_is_end(
    db: Database, client: BiliClient, storage: Storage, clock: FakeClock, replies: ReplyServer
) -> None:
    report = await service(db, client, storage, clock).fetch(AID, snapshot=True)
    assert report is not None and report.pages == 1 and not report.partial

    replies.calls.clear()
    replies.total_pages = 3
    clock.advance(timedelta(minutes=1))
    report = await service(db, client, storage, clock).fetch(AID)
    assert report is not None and report.pages == 3 and len(replies.calls) == 3


@pytest.mark.usefixtures("video")
async def test_refresh_upserts_and_keeps_vanished(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    bili_mock: respx.MockRouter,
) -> None:
    pages = [
        [reply(1, 10), reply(2, 20)],
        [reply(2, 25, rcount=9), reply(3, 1)],
    ]

    def respond(_: httpx.Request) -> httpx.Response:
        data = copy.deepcopy(RECORDED["data"]) | {"replies": pages.pop(0)}
        return httpx.Response(200, json=envelope(data))

    bili_mock.get(MAIN_URL).mock(side_effect=respond)
    await service(db, client, storage, clock).fetch(AID)
    before = await comments(db)
    clock.advance(timedelta(days=7))
    report = await service(db, client, storage, clock).fetch(AID)
    assert report is not None and (report.seen, report.new) == (2, 1)

    after = await comments(db)
    assert set(after) == {1, 2, 3}
    assert after[2].like == 25 and after[2].reply_count == 9
    assert after[2].first_seen_at == before[2].first_seen_at
    assert after[2].last_seen_at == clock.now()
    assert after[1].last_seen_at == before[1].last_seen_at
    assert len(snapshots(storage)) == 2


async def test_unknown_video_is_skipped(
    db: Database, client: BiliClient, storage: Storage, clock: FakeClock, replies: ReplyServer
) -> None:
    assert await service(db, client, storage, clock).fetch(AID) is None
    assert replies.calls == []


@pytest.mark.usefixtures("video")
async def test_recorded_reply_page(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    bili_mock: respx.MockRouter,
) -> None:
    bili_mock.get(MAIN_URL).mock(return_value=httpx.Response(200, json=RECORDED))
    report = await service(db, client, storage, clock, logged_in=False).fetch(AID)
    assert report is not None and report.seen == 3 and report.total == 1670
    async with db.read() as session:
        result = await list_comments(session, await session.get_one(Video, AID), CommentSort.TIME)
        count = await session.scalar(select(func.count(BiliUser.mid)))
    assert count == 3
    items = result["items"]
    assert [i["ctime"] for i in items] == sorted((i["ctime"] for i in items), reverse=True)
    first = next(i for i in items if i["rpid"] == "321335992080")
    assert first["mid"] == "269987910" and first["uname"] == "爱闯祸的大橘"
    assert first["pictures"] and first["pictures"][0]["src"].endswith(".gif")


async def test_reply_page_is_unsigned_root_page(
    client: BiliClient, bili_mock: respx.MockRouter
) -> None:
    route = bili_mock.get(REPLY_URL).mock(return_value=httpx.Response(200, json=RECORDED_NESTED))
    data = await reply_page(client, AID, 321335992080, ps=10)
    params = dict(route.calls.last.request.url.params)
    assert params == {"oid": str(AID), "type": "1", "root": "321335992080", "pn": "1", "ps": "10"}
    assert [r["root"] for r in data["replies"]] == [321335992080, 321335992080]

    route.mock(return_value=httpx.Response(200, json={"code": -101, "message": "账号未登录"}))
    with pytest.raises(NotLoggedInError):
        await reply_page(client, AID, 321335992080)


# --- full mode (F-CM-2) ----------------------------------------------------------


def offsets(calls: list[dict[str, str]]) -> list[str]:
    return [json.loads(c["pagination_str"])["offset"] for c in calls]


@pytest.mark.usefixtures("video")
async def test_full_walks_time_cursor_to_end(
    db: Database, client: BiliClient, storage: Storage, clock: FakeClock, replies: ReplyServer
) -> None:
    replies.top = [reply(1, 3)]
    report = await service(db, client, storage, clock).fetch_full(AID)

    assert report is not None and report.finished and not report.capped
    assert (report.pages, report.pages_done, report.seen, report.new) == (12, 12, 241, 241)
    assert offsets(replies.calls) == ["", *[f"p{n}" for n in range(2, 13)]]
    assert {(c["mode"], c["oid"]) for c in replies.calls} == {("2", str(AID))}
    (snapshot,) = snapshots(storage)
    assert (snapshot["mode"], snapshot["limit"], snapshot["part"]) == (2, None, 1)
    assert snapshot["partial"] is False and len(snapshot["pages"]) == 12
    async with db.read() as session:
        row = await session.get_one(Video, AID)
    assert row.comment_full_fetched_at == clock.now() == row.comment_fetched_at
    assert row.comment_partial is False and row.comment_total == 240


@pytest.mark.usefixtures("video")
async def test_full_slices_resume_from_offset(
    db: Database, client: BiliClient, storage: Storage, clock: FakeClock, replies: ReplyServer
) -> None:
    budget = Budget(requests=5)
    svc = service(db, client, storage, clock)
    first = await svc.fetch_full(AID, budget=budget)
    assert first is not None and not first.finished and first.next_offset == "p6"
    assert first.pages_done == 5 and first.new == 100
    async with db.read() as session:
        assert (await session.get_one(Video, AID)).comment_full_fetched_at is None

    replies.calls.clear()
    clock.advance(timedelta(seconds=1))
    second = await svc.fetch_full(AID, offset="p6", pages_done=5, part=2, budget=budget)
    assert second is not None and second.next_offset == "p11" and second.pages_done == 10
    assert offsets(replies.calls) == ["p6", "p7", "p8", "p9", "p10"]
    clock.advance(timedelta(seconds=1))
    third = await svc.fetch_full(AID, offset="p11", pages_done=10, part=3, budget=budget)
    assert third is not None and third.finished and third.pages == 2

    assert [(s["part"], s["offset"], len(s["pages"])) for s in snapshots(storage)] == [
        (1, "", 5), (2, "p6", 5), (3, "p11", 2)
    ]  # fmt: skip
    assert len(await comments(db)) == 240


@pytest.mark.usefixtures("video")
async def test_full_time_budget(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    replies: ReplyServer,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def slow(request: httpx.Request) -> httpx.Response:
        clock.advance(timedelta(minutes=2))
        return replies.handle(request)

    monkeypatch.setattr(replies, "respond", slow)
    report = await service(db, client, storage, clock).fetch_full(AID)
    assert report is not None and report.pages == 3 and report.next_offset == "p4"


@pytest.mark.usefixtures("video")
async def test_full_capped_at_total_pages(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    replies: ReplyServer,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(comment_service, "FULL_MAX_PAGES", 7)
    report = await service(db, client, storage, clock).fetch_full(
        AID, offset="p5", pages_done=4, part=2
    )
    assert report is not None and report.capped and report.finished and report.pages == 3
    assert snapshots(storage)[0]["partial"] is True
    async with db.read() as session:
        row = await session.get_one(Video, AID)
    assert row.comment_full_fetched_at is not None and row.comment_partial is True


@pytest.mark.usefixtures("video")
async def test_full_needs_login(
    db: Database,
    client: BiliClient,
    storage: Storage,
    clock: FakeClock,
    bili_mock: respx.MockRouter,
) -> None:
    route = bili_mock.get(MAIN_URL).mock(
        return_value=httpx.Response(200, json={"code": -101, "message": "账号未登录"})
    )
    with pytest.raises(NotLoggedInError):
        await service(db, client, storage, clock, logged_in=False).fetch_full(AID)
    assert not route.called

    with pytest.raises(NotLoggedInError):
        await service(db, client, storage, clock).fetch_full(AID)
    assert route.called
    assert not (storage.video_dir(BVID) / "comments").exists()
    async with db.read() as session:
        row = await session.get_one(Video, AID)
    assert row.comment_fetched_at is None and row.comment_full_fetched_at is None
    assert await comments(db) == {}
