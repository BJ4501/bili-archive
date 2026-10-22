"""`/compat/view` (F-US-7): the archived view data with NAS values on top."""

from __future__ import annotations

import copy
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive.metadata import SOURCE_VIEW, cover_url, https
from ..db.models import BiliUser, Page, StatSnapshot, VideoRevision
from .records import Archived

_RIGHTS = [
    "bp",
    "elec",
    "download",
    "movie",
    "pay",
    "hd5",
    "no_reprint",
    "autoplay",
    "ugc_pay",
    "is_cooperation",
    "ugc_pay_preview",
    "no_background",
    "clean_mode",
    "is_stein_gate",
    "is_360",
    "no_share",
    "arc_pay",
    "free_watch",
]
_STAT = [
    "aid",
    "view",
    "danmaku",
    "reply",
    "favorite",
    "coin",
    "share",
    "now_rank",
    "his_rank",
    "like",
    "dislike",
    "vt",
]
VIEW_SKELETON: dict[str, Any] = {
    "bvid": "",
    "aid": 0,
    "videos": 0,
    "tid": 0,
    "tid_v2": 0,
    "tname": "",
    "tname_v2": "",
    "copyright": 1,
    "pic": "",
    "title": "",
    "pubdate": 0,
    "ctime": 0,
    "desc": "",
    "desc_v2": None,
    "state": 0,
    "duration": 0,
    "rights": dict.fromkeys(_RIGHTS, 0),
    "owner": {"mid": 0, "name": "", "face": ""},
    "stat": {**dict.fromkeys(_STAT, 0), "evaluation": ""},
    "argue_info": {"argue_msg": "", "argue_type": 0, "argue_link": ""},
    "dynamic": "",
    "cid": 0,
    "dimension": {"width": 0, "height": 0, "rotate": 0},
    "premiere": None,
    "teenage_mode": 0,
    "is_chargeable_season": False,
    "is_story": False,
    "is_upower_exclusive": False,
    "is_upower_play": False,
    "is_upower_preview": False,
    "enable_vt": 0,
    "vt_display": "",
    "is_upower_exclusive_with_qa": False,
    "is_hua_sheng": False,
    "no_cache": False,
    "pages": [],
    "subtitle": None,
    "label": {"type": 0},
    "is_season_display": False,
    "user_garb": {"url_image_ani_cut": ""},
    "honor_reply": {"honor": []},
    "like_icon": "",
    "need_jump_bv": False,
    "disable_show_up_info": False,
    "is_story_play": 1,
    "is_view_self": False,
}
STAT_FIELDS = {
    "view": "view",
    "danmaku": "danmaku",
    "reply": "reply",
    "favorite": "fav",
    "coin": "coin",
    "like": "like",
}


@dataclass(frozen=True)
class ViewSources:
    base: VideoRevision | None
    owner: BiliUser | None
    stat: StatSnapshot | None


async def view_sources(session: AsyncSession, archived: Archived) -> ViewSources:
    aid = archived.video.aid
    base = await session.scalar(
        select(VideoRevision)
        .where(
            VideoRevision.aid == aid,
            VideoRevision.raw_json["source"].as_string() == SOURCE_VIEW,
        )
        .order_by(VideoRevision.captured_at.desc(), VideoRevision.id.desc())
        .limit(1)
    )
    mid = archived.video.owner_mid
    stat = await session.scalar(
        select(StatSnapshot)
        .where(StatSnapshot.aid == aid)
        .order_by(StatSnapshot.captured_at.desc())
        .limit(1)
    )
    return ViewSources(base, await session.get(BiliUser, mid) if mid else None, stat)


def deep_merge(defaults: dict[str, Any], value: dict[str, Any]) -> dict[str, Any]:
    merged = copy.deepcopy(defaults)
    for key, item in value.items():
        if isinstance(item, dict) and isinstance(merged.get(key), dict):
            merged[key] = deep_merge(merged[key], item)
        else:
            merged[key] = copy.deepcopy(item)
    return merged


def _ts(moment: datetime | None) -> int:
    return int(moment.timestamp()) if moment else 0


def _page(page: Page, archived: Archived, recorded: dict[int, dict[str, Any]]) -> dict[str, Any]:
    old = recorded.get(page.cid, {})
    track = next(iter(archived.video_tracks(page.cid)), None)
    dimension = old.get("dimension") or {
        "width": (track.width if track else None) or 0,
        "height": (track.height if track else None) or 0,
        "rotate": 0,
    }
    return {
        **old,
        "cid": page.cid,
        "page": page.page_no,
        "from": old.get("from") or "vupload",
        "part": page.part_title,
        "duration": page.duration or 0,
        "vid": old.get("vid") or "",
        "weblink": old.get("weblink") or "",
        "dimension": dimension,
        "first_frame": https(str(old.get("first_frame") or "")),
        "ctime": old.get("ctime") or _ts(page.first_seen_at),
    }


def _pages(archived: Archived, base: dict[str, Any]) -> list[dict[str, Any]]:
    recorded = {int(p["cid"]): p for p in base.get("pages") or [] if p.get("cid")}
    pages = archived.live_pages or archived.pages
    return [_page(page, archived, recorded) for page in pages]


def _owner(base: dict[str, Any], sources: ViewSources, mid: int | None) -> dict[str, Any]:
    owner = dict(base["owner"])
    if mid:
        owner["mid"] = mid
    if sources.owner is not None:
        owner["name"] = sources.owner.uname or owner["name"]
        owner["face"] = sources.owner.face_url or owner["face"]
    owner["face"] = https(str(owner["face"] or ""))
    return owner


def _stat(base: dict[str, Any], stat: StatSnapshot | None, aid: int) -> dict[str, Any]:
    merged = {**base["stat"], "aid": aid}
    if stat is not None:
        for key, column in STAT_FIELDS.items():
            if (value := getattr(stat, column)) is not None:
                merged[key] = value
    return merged


def view_data(archived: Archived, sources: ViewSources) -> dict[str, Any]:
    raw = (sources.base.raw_json or {}).get("data") if sources.base else None
    data = deep_merge(VIEW_SKELETON, raw if isinstance(raw, dict) else {})
    video, latest = archived.video, archived.latest
    pages = _pages(archived, data)
    if latest is not None:
        data["title"], data["desc"] = latest.title, latest.desc
        data["desc_v2"] = (
            [{"raw_text": latest.desc, "type": 1, "biz_id": 0}] if latest.desc else None
        )
    pic = data.get("pic") or (cover_url(latest) if latest else "")
    data.update(
        aid=video.aid,
        bvid=video.bvid,
        pic=https(str(pic)),
        duration=video.duration or sum(p["duration"] for p in pages),
        videos=len(pages),
        pages=pages,
        owner=_owner(data, sources, video.owner_mid),
        stat=_stat(data, sources.stat, video.aid),
    )
    if video.pubdate is not None:
        data["pubdate"] = _ts(video.pubdate)
        data["ctime"] = data["ctime"] or data["pubdate"]
    if pages:
        data["cid"], data["dimension"] = pages[0]["cid"], pages[0]["dimension"]
    return data
