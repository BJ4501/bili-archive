"""Favourite folders (F-FAV-1, F-FAV-6, F-CM-2)."""

from __future__ import annotations

import logging
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..accounts import ALT_MODE_NOTICE, AccountService
from ..archive.folders import FolderNotPublicError, add_folder, remote_folders, upsert_folder
from ..bili.errors import BiliApiError, BiliError
from ..db import Database
from ..db.enums import AccountMode, Priority
from ..db.models import FavoriteFolder, FavoriteItem
from ..jobs.ordering import FOLDER_SYNC
from ..jobs.queue import JobQueue
from ..jobs.types import JobRequest, JobType
from ..runtime.full_comments import pending_full_comments
from .deps import account_service, job_queue, require_admin, wake_worker
from .errors import bili_http_error

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/folders", dependencies=[Depends(require_admin)])
Accounts = Annotated[AccountService, Depends(account_service)]
Queue = Annotated[JobQueue, Depends(job_queue)]
QUALITY_PATTERN = r"^(best|max:[0-9a-zA-Z+]+)$"


class FolderAdd(BaseModel):
    media_id: int = Field(gt=0)
    monitored: bool = True


class FolderPatch(BaseModel):
    monitored: bool | None = None
    quality_policy: str | None = Field(default=None, pattern=QUALITY_PATTERN)
    full_comment_mode: bool | None = None


def _db(request: Request) -> Database:
    return request.app.state.db


Db = Annotated[Database, Depends(_db)]


async def _item_counts(session: AsyncSession) -> dict[int, int]:
    rows = await session.execute(
        select(FavoriteItem.media_id, func.count())
        .where(FavoriteItem.unfavorited_at.is_(None))
        .group_by(FavoriteItem.media_id)
    )
    return {media_id: count for media_id, count in rows}


def _folder(folder: FavoriteFolder, items: int, listed: bool | None = None) -> dict[str, Any]:
    return {
        "media_id": folder.media_id,
        "title": folder.title,
        "owner_mid": folder.owner_mid,
        "monitored": folder.monitored,
        "quality_policy": folder.quality_policy,
        "full_comment_mode": folder.full_comment_mode,
        "media_count": folder.media_count,
        "mtime": folder.mtime,
        "last_synced_at": folder.last_synced_at,
        "items": items,
        "listed": listed,
    }


async def _enqueue_sync(
    queue: JobQueue, request: Request, media_id: int, full: bool
) -> dict[str, Any]:
    payload: dict[str, Any] = {"media_id": media_id}
    if full:
        payload["full"] = True
    job, _ = await queue.enqueue(
        JobRequest(
            JobType.FOLDER_SYNC, str(media_id), Priority.RESCUE, payload, sort_key=FOLDER_SYNC
        )
    )
    wake_worker(request)
    return {"id": job.id, "status": job.status.value, "priority": job.priority}


async def _enqueue_full_comments(db: Database, queue: JobQueue, media_id: int) -> int:
    """F-CM-2: queue the P4 full walk of every pending video in the folder; returns how many
    jobs were created."""
    created = 0
    async with db.write() as session:
        for job_request in await pending_full_comments(session, media_id=media_id):
            _, new = await queue.enqueue_in(session, job_request)
            created += new
    return created


@router.get("")
async def list_folders(db: Db, accounts: Accounts, remote: bool = True) -> dict[str, Any]:
    account = await accounts.current()
    notices = [ALT_MODE_NOTICE] if account.mode is AccountMode.ALT else []
    listed: set[int] | None = None
    if remote:
        try:
            infos = await remote_folders(accounts.client, account)
        except BiliError as exc:
            log.warning("listing folders failed: %s", exc)
            notices.append(f"无法获取收藏夹列表：{exc}")
        else:
            listed = {i.media_id for i in infos}
            async with db.write() as session:
                for info in infos:
                    await upsert_folder(session, info)
    async with db.read() as session:
        folders = list(await session.scalars(select(FavoriteFolder).order_by(FavoriteFolder.title)))
        counts = await _item_counts(session)
    return {
        "mode": account.mode.value,
        "mid": account.mid,
        "target_mid": account.target_mid,
        "notices": notices,
        "folders": [
            _folder(f, counts.get(f.media_id, 0), None if listed is None else f.media_id in listed)
            for f in folders
        ],
    }


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_folder(
    body: FolderAdd, db: Db, accounts: Accounts, queue: Queue, request: Request
) -> dict[str, Any]:
    account = await accounts.current()
    try:
        folder = await add_folder(db, accounts.client, account, body.media_id, body.monitored)
    except FolderNotPublicError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, ALT_MODE_NOTICE) from exc
    except BiliApiError as exc:
        if exc.code in (-404, -403, 11010):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "folder not found or private") from exc
        raise bili_http_error(exc) from exc
    except BiliError as exc:
        raise bili_http_error(exc) from exc
    result = _folder(folder, 0)
    if folder.monitored:
        result["job"] = await _enqueue_sync(queue, request, folder.media_id, full=True)
    return result


@router.patch("/{media_id}")
async def patch_folder(
    media_id: int, body: FolderPatch, db: Db, queue: Queue, request: Request
) -> dict[str, Any]:
    changes = body.model_dump(exclude_unset=True)
    async with db.write() as session:
        folder = await session.get(FavoriteFolder, media_id)
        if folder is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown folder")
        started = changes.get("monitored") and not folder.monitored
        for key, value in changes.items():
            if key in ("monitored", "full_comment_mode") and value is None:
                continue
            setattr(folder, key, value)
        counts = await _item_counts(session)
    result = _folder(folder, counts.get(media_id, 0))
    if started:
        result["job"] = await _enqueue_sync(queue, request, media_id, full=True)
    if changes.get("full_comment_mode") or (started and folder.full_comment_mode):
        result["full_comment_jobs"] = await _enqueue_full_comments(db, queue, media_id)
        wake_worker(request)
    return result


@router.post("/{media_id}/sync", status_code=status.HTTP_202_ACCEPTED)
async def sync_folder(
    media_id: int, db: Db, queue: Queue, request: Request, full: bool = False
) -> dict[str, Any]:
    async with db.read() as session:
        if await session.get(FavoriteFolder, media_id) is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown folder")
    return await _enqueue_sync(queue, request, media_id, full)
