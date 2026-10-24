import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from bili_archive.bili.bvid import bv2av
from bili_archive.db.enums import Priority
from bili_archive.db.models import Job, SyncExclusion

from .compat_fixtures import AID, BOTH, BVID, ENQUEUER, READER, bearer, login

UNKNOWN = "BV1xx411c7mQ"


def jobs(api: TestClient) -> list[Job]:
    async def fetch() -> list[Job]:
        async with api.app.state.db.read() as session:
            return list(await session.scalars(select(Job).order_by(Job.id)))

    return api.portal.call(fetch)


def test_enqueue_known_and_unknown_idempotent(compat_api: TestClient) -> None:
    first = compat_api.post(f"/compat/enqueue?bvid={BVID}", headers=bearer(ENQUEUER))
    assert first.status_code == 202
    data = first.json()["data"]
    assert (data["type"], data["created"], data["aid"]) == ("download", True, AID)
    again = compat_api.post(f"/compat/enqueue?bvid={BVID}", headers=bearer(BOTH)).json()["data"]
    assert again["id"] == data["id"] and again["created"] is False
    rescue = compat_api.post(f"/compat/enqueue?bvid={UNKNOWN}", headers=bearer(ENQUEUER))
    assert rescue.json()["data"]["type"] == "rescue"
    download, rescued = jobs(compat_api)
    assert download.priority == Priority.DOWNLOAD
    assert (rescued.priority, rescued.payload_json) == (
        Priority.RESCUE,
        {"aid": bv2av(UNKNOWN), "bvid": UNKNOWN},
    )


def test_enqueue_of_excluded_conflicts(compat_api: TestClient) -> None:
    async def add() -> None:
        async with compat_api.app.state.db.write() as session:
            session.add(SyncExclusion(aid=bv2av(UNKNOWN), bvid=UNKNOWN))

    compat_api.portal.call(add)
    resp = compat_api.post(f"/compat/enqueue?bvid={UNKNOWN}", headers=bearer(ENQUEUER))
    assert resp.status_code == 409 and "不再同步" in resp.text
    assert jobs(compat_api) == []


@pytest.mark.parametrize(
    ("headers", "status", "code"),
    [({}, 401, -101), (bearer(READER), 403, -403), (bearer("nope"), 401, -101)],
)
def test_enqueue_auth(
    compat_api: TestClient, headers: dict[str, str], status: int, code: int
) -> None:
    resp = compat_api.post(f"/compat/enqueue?bvid={BVID}", headers=headers)
    assert resp.status_code == status and resp.json()["code"] == code
    assert jobs(compat_api) == []


def test_enqueue_admin_and_bad_bvid(compat_api: TestClient) -> None:
    login(compat_api)
    assert compat_api.post(f"/compat/enqueue?bvid={BVID}").status_code == 202
    resp = compat_api.post("/compat/enqueue?bvid=av170001")
    assert resp.status_code == 400 and resp.json()["code"] == -400
