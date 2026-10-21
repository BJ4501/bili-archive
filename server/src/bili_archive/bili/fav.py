"""Favourite folder endpoints (F-FAV-1/2)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from ..db.enums import Priority, ResourceType
from .client import API, BiliClient

CREATED_LIST_URL = f"{API}/x/v3/fav/folder/created/list-all"
FOLDER_INFO_URL = f"{API}/x/v3/fav/folder/info"
RESOURCE_LIST_URL = f"{API}/x/v3/fav/resource/list"
RESOURCE_IDS_URL = f"{API}/x/v3/fav/resource/ids"
PAGE_SIZE = 20
PRIVATE_ATTR_BIT = 1
INVALID_MEDIA_ATTRS = frozenset({1, 9})


def _ts(value: Any) -> datetime | None:
    return datetime.fromtimestamp(int(value), UTC) if value else None


@dataclass(frozen=True)
class FolderInfo:
    media_id: int
    title: str
    owner_mid: int | None
    attr: int
    media_count: int
    mtime: datetime | None

    @property
    def public(self) -> bool:
        return not self.attr & PRIVATE_ATTR_BIT

    @classmethod
    def parse(cls, data: dict[str, Any]) -> FolderInfo:
        return cls(
            media_id=int(data["id"]),
            title=str(data.get("title") or ""),
            owner_mid=int(data["mid"]) if data.get("mid") else None,
            attr=int(data.get("attr") or 0),
            media_count=int(data.get("media_count") or 0),
            mtime=_ts(data.get("mtime")),
        )


@dataclass(frozen=True)
class FavMedia:
    resource_id: int
    resource_type: int
    bvid: str | None
    fav_time: datetime | None
    attr: int = 0
    raw: dict[str, Any] = field(default_factory=dict, compare=False)

    @property
    def key(self) -> tuple[int, int]:
        return self.resource_type, self.resource_id

    @property
    def is_video(self) -> bool:
        return self.resource_type == ResourceType.VIDEO

    @property
    def invalid(self) -> bool:
        """Listed as 已失效 in the folder (attr 1: removed, 9: deleted by uploader)."""
        return self.attr in INVALID_MEDIA_ATTRS

    @classmethod
    def parse(cls, data: dict[str, Any]) -> FavMedia:
        return cls(
            resource_id=int(data["id"]),
            resource_type=int(data.get("type") or 0),
            bvid=data.get("bvid") or data.get("bv_id") or None,
            fav_time=_ts(data.get("fav_time")),
            attr=int(data.get("attr") or 0),
            raw=data,
        )


@dataclass(frozen=True)
class FavPage:
    info: FolderInfo | None
    medias: list[FavMedia]
    has_more: bool


async def created_folders(
    client: BiliClient, up_mid: int, priority: int = Priority.RESCUE
) -> list[FolderInfo]:
    data = await client.get(CREATED_LIST_URL, params={"up_mid": up_mid}, priority=priority)
    return [FolderInfo.parse(item) for item in (data or {}).get("list") or []]


async def folder_info(
    client: BiliClient, media_id: int, priority: int = Priority.RESCUE
) -> FolderInfo:
    data = await client.get(FOLDER_INFO_URL, params={"media_id": media_id}, priority=priority)
    return FolderInfo.parse(data)


async def folder_page(
    client: BiliClient, media_id: int, pn: int, priority: int = Priority.RESCUE
) -> FavPage:
    """One page of a folder, newest favourite first."""
    params = {
        "media_id": media_id,
        "pn": pn,
        "ps": PAGE_SIZE,
        "order": "mtime",
        "type": 0,
        "tid": 0,
        "platform": "web",
    }
    data = await client.get(RESOURCE_LIST_URL, params=params, priority=priority) or {}
    info = data.get("info")
    return FavPage(
        info=FolderInfo.parse(info) if info else None,
        medias=[FavMedia.parse(m) for m in data.get("medias") or []],
        has_more=bool(data.get("has_more")),
    )


async def folder_ids(
    client: BiliClient, media_id: int, priority: int = Priority.RESCUE
) -> list[FavMedia]:
    """All resource ids of a folder (F-FAV-2 daily reconciliation); no fav_time."""
    params = {"media_id": media_id, "platform": "web"}
    data = await client.get(RESOURCE_IDS_URL, params=params, priority=priority)
    return [FavMedia.parse(item) for item in data or []]
