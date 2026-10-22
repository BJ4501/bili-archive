"""`/compat/lookup` (F-US-3): what the script may take over for one bvid."""

from __future__ import annotations

from typing import Any

from ..archive.storage import Storage
from .records import Archived, qualities
from .subtitles import lan_doc, subtitle_langs


def lookup_data(archived: Archived, storage: Storage) -> dict[str, Any]:
    video, latest = archived.video, archived.latest
    return {
        "aid": video.aid,
        "bvid": video.bvid,
        "duration": video.duration or 0,
        "remote_status": video.remote_status.value,
        "archive_status": video.archive_status.value,
        "title": latest.title if latest else "",
        "desc": latest.desc if latest else "",
        "pages": [
            {
                "cid": page.cid,
                "page_no": page.page_no,
                "part_title": page.part_title,
                "removed": page.removed_at is not None,
                "has_media": bool(archived.video_tracks(page.cid)),
                "qualities": qualities(archived.video_tracks(page.cid)),
                "subtitles": [
                    {"lan": lang, "lan_doc": lan_doc(lang)}
                    for lang in subtitle_langs(storage, video.bvid, page.cid)
                ],
            }
            for page in archived.pages
        ],
    }
