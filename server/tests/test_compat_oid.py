from bili_archive.compat.records import page_for_oid, video_for_oid
from bili_archive.db import Database

from .compat_fixtures import AID, CID, CID_OLD


async def test_video_for_oid_by_aid_or_cid(compat_db: Database) -> None:
    async with compat_db.read() as session:
        by_aid = await video_for_oid(session, AID)
        by_cid = await video_for_oid(session, CID_OLD)
        unknown = await video_for_oid(session, 1)
    assert by_aid is not None and by_cid is not None and unknown is None
    assert by_aid.aid == by_cid.aid == AID


async def test_page_for_oid_by_cid_or_aid(compat_db: Database) -> None:
    async with compat_db.read() as session:
        by_cid = await page_for_oid(session, CID_OLD, pid=AID)
        by_aid = await page_for_oid(session, AID)
        wrong_pid = await page_for_oid(session, CID, pid=AID + 1)
        unknown = await page_for_oid(session, 1)
    assert by_cid is not None and by_cid.cid == CID_OLD
    assert by_aid is not None and by_aid.cid == CID
    assert wrong_pid is None and unknown is None
