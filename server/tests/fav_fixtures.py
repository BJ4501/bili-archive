from __future__ import annotations

import copy
import json
from dataclasses import dataclass, field
from typing import Any

import httpx
import respx

from bili_archive.bili.bvid import av2bv
from bili_archive.bili.fav import (
    CREATED_LIST_URL,
    FOLDER_INFO_URL,
    PAGE_SIZE,
    RESOURCE_IDS_URL,
    RESOURCE_LIST_URL,
)
from bili_archive.bili.video import TAGS_URL, VIEW_URL

from .bili_fixtures import RAW_DIR, envelope

BASE_FAV = 1_790_000_000
IMAGE = b"\xff\xd8\xff\xe0fake-jpeg"
INVALID_COVER = "http://i0.hdslb.com/bfs/archive/be27fd62c99036dce67efface486fb0a88ffed06.jpg"


def media(aid: int, fav_time: int, *, attr: int = 0, rtype: int = 2, **extra: Any) -> dict:
    item = {
        "id": aid,
        "type": rtype,
        "title": "已失效视频" if attr else f"video {aid}",
        "cover": INVALID_COVER if attr else f"http://i0.hdslb.com/bfs/archive/{aid}.jpg",
        "intro": f"intro {aid}",
        "page": 1,
        "duration": 60 + aid % 100,
        "upper": {"mid": 9000 + aid % 3, "name": f"up{aid % 3}", "face": ""},
        "attr": attr,
        "cnt_info": {"collect": 1, "play": 10, "danmaku": 0},
        "ctime": fav_time - 86400,
        "pubtime": fav_time - 86400,
        "fav_time": fav_time,
        "bv_id": av2bv(aid) if rtype == 2 else "",
        "bvid": av2bv(aid) if rtype == 2 else "",
    }
    return item | extra


@dataclass
class FolderServer:
    """Fake fav endpoints for one or more folders; medias are kept newest first."""

    folders: dict[int, list[dict]] = field(default_factory=dict)
    mtime: dict[int, int] = field(default_factory=dict)
    attr: dict[int, int] = field(default_factory=dict)
    owner: int = 123456789
    page_calls: list[tuple[int, int]] = field(default_factory=list)
    ids_calls: int = 0
    info_calls: int = 0

    def set(self, media_id: int, items: list[dict], mtime: int | None = None) -> None:
        self.folders[media_id] = sorted(items, key=lambda m: -m["fav_time"])
        self.mtime[media_id] = mtime or (max((m["fav_time"] for m in items), default=BASE_FAV) + 1)

    def info(self, media_id: int) -> dict:
        return {
            "id": media_id,
            "fid": media_id // 100,
            "mid": self.owner,
            "attr": self.attr.get(media_id, 0),
            "title": f"folder {media_id}",
            "media_count": len(self.folders[media_id]),
            "mtime": self.mtime[media_id],
            "ctime": BASE_FAV,
        }

    def _info(self, request: httpx.Request) -> httpx.Response:
        self.info_calls += 1
        media_id = int(request.url.params["media_id"])
        if media_id not in self.folders:
            return httpx.Response(200, json=envelope(None, -404, "啥都木有"))
        return httpx.Response(200, json=envelope(self.info(media_id)))

    def _page(self, request: httpx.Request) -> httpx.Response:
        media_id = int(request.url.params["media_id"])
        pn = int(request.url.params["pn"])
        assert int(request.url.params["ps"]) == PAGE_SIZE
        self.page_calls.append((media_id, pn))
        items = self.folders[media_id]
        chunk = items[(pn - 1) * PAGE_SIZE : pn * PAGE_SIZE]
        data = {
            "info": self.info(media_id),
            "medias": chunk or None,
            "has_more": pn * PAGE_SIZE < len(items),
        }
        return httpx.Response(200, json=envelope(data))

    def _ids(self, request: httpx.Request) -> httpx.Response:
        self.ids_calls += 1
        items = self.folders[int(request.url.params["media_id"])]
        data = [
            {"id": m["id"], "type": m["type"], "bv_id": m["bvid"], "bvid": m["bvid"]} for m in items
        ]
        return httpx.Response(200, json=envelope(data))

    def _created(self, request: httpx.Request) -> httpx.Response:
        assert int(request.url.params["up_mid"]) == self.owner
        data = {
            "count": len(self.folders),
            "list": [
                {k: v for k, v in self.info(mid).items() if k != "mtime"} for mid in self.folders
            ],
        }
        return httpx.Response(200, json=envelope(data))

    def install(self, mock: respx.MockRouter) -> FolderServer:
        mock.get(FOLDER_INFO_URL, name="fav_info").mock(side_effect=self._info)
        mock.get(RESOURCE_LIST_URL, name="fav_list").mock(side_effect=self._page)
        mock.get(RESOURCE_IDS_URL, name="fav_ids").mock(side_effect=self._ids)
        mock.get(CREATED_LIST_URL, name="fav_created").mock(side_effect=self._created)
        return self


def view_data(**changes: Any) -> dict[str, Any]:
    data = json.loads((RAW_DIR / "view.json").read_text())["data"]
    data = copy.deepcopy(data) | changes
    return data


@dataclass
class VideoServer:
    """Fake view/tags endpoints; `responses[bvid]` is a list consumed per call (last repeats)."""

    responses: dict[str, list[dict]] = field(default_factory=dict)
    calls: list[str] = field(default_factory=list)

    def ok(self, bvid: str, data: dict) -> None:
        self.responses.setdefault(bvid, []).append(envelope(data))

    def error(self, bvid: str, code: int, message: str = "") -> None:
        self.responses.setdefault(bvid, []).append(envelope(None, code, message))

    def _view(self, request: httpx.Request) -> httpx.Response:
        bvid = request.url.params["bvid"]
        assert "w_rid" in request.url.params
        self.calls.append(bvid)
        queue = self.responses[bvid]
        body = queue.pop(0) if len(queue) > 1 else queue[0]
        return httpx.Response(200, json=body)

    def install(self, mock: respx.MockRouter) -> VideoServer:
        mock.get(VIEW_URL, name="view").mock(side_effect=self._view)
        mock.get(TAGS_URL, name="tags").mock(
            return_value=httpx.Response(200, json=envelope([{"tag_id": 1, "tag_name": "工程机械"}]))
        )
        mock.get(url__regex=r"https://i\d\.hdslb\.com/.+", name="images").mock(
            return_value=httpx.Response(200, content=IMAGE, headers={"content-type": "image/jpeg"})
        )
        return self
