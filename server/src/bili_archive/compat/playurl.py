"""`/compat/playurl` (F-US-5, F-US-6): playurl `data` built from local DASH tracks."""

from __future__ import annotations

from collections.abc import Callable
from enum import StrEnum
from typing import Any

from ..db.enums import TrackKind
from ..db.models import MediaTrack, Page
from ..download.select import CODEC_IDS, QN_LABELS
from .records import Archived, qualities

PROXY_TRACK_URL = "https://bili-archive.invalid/track/{id}"
DOLBY_AUDIO, FLAC_AUDIO = 30250, 30251
MIN_BUFFER_TIME = 1.5
QN_FORMATS = {
    127: "hdflv2",
    126: "hdflv2",
    125: "hdflv2",
    120: "hdflv2",
    116: "flv_p60",
    112: "hdflv2",
    80: "flv",
    74: "flv720_p60",
    64: "flv720",
    32: "flv480",
    16: "mp4",
    6: "mp4",
}
QN_NAMES = {qn: label.upper() for label, qn in QN_LABELS.items()}
TrackUrl = Callable[[MediaTrack], str]


class MediaMode(StrEnum):
    PROXY = "proxy"
    DIRECT = "direct"


def proxy_url(track: MediaTrack) -> str:
    return PROXY_TRACK_URL.format(id=track.id)


def pick_quality(available: list[int], requested: int | None) -> int:
    """Highest local quality not above `requested`, else the lowest one."""
    ordered = sorted(available, reverse=True)
    if requested is None:
        return ordered[0]
    return next((q for q in ordered if q <= requested), ordered[-1])


def qn_name(qn: int) -> str:
    return QN_NAMES.get(qn, str(qn))


def qn_format(qn: int) -> str:
    return QN_FORMATS.get(qn, "flv")


def dash_track(track: MediaTrack, url: str) -> dict[str, Any]:
    video = track.kind is TrackKind.VIDEO
    frame_rate = (track.frame_rate or "") if video else ""
    init, index = track.init_range or "", track.index_range or ""
    mime = "video/mp4" if video else "audio/mp4"
    sap = 1 if video else 0
    return {
        "id": track.bili_id,
        "baseUrl": url,
        "base_url": url,
        "backupUrl": [url],
        "backup_url": [url],
        "bandwidth": track.bandwidth or 0,
        "mimeType": mime,
        "mime_type": mime,
        "codecs": track.codecs or "",
        "width": (track.width or 0) if video else 0,
        "height": (track.height or 0) if video else 0,
        "frameRate": frame_rate,
        "frame_rate": frame_rate,
        "sar": "1:1" if video else "",
        "startWithSap": sap,
        "start_with_sap": sap,
        "SegmentBase": {"Initialization": init, "indexRange": index},
        "segment_base": {"initialization": init, "index_range": index},
        "codecid": (track.codecid or 0) if video else 0,
    }


def _codec_rank(track: MediaTrack, preference: list[str]) -> int:
    order = [CODEC_IDS[c] for c in preference if c in CODEC_IDS]
    return order.index(track.codecid) if track.codecid in order else len(order)


def support_formats(tracks: list[MediaTrack]) -> list[dict[str, Any]]:
    return [
        {
            "quality": qn,
            "format": qn_format(qn),
            "new_description": qn_name(qn),
            "display_desc": qn_name(qn),
            "superscript": "",
            "codecs": sorted({t.codecs or "" for t in tracks if t.bili_id == qn}),
            "can_watch_qn_reason": 0,
            "limit_watch_reason": 0,
            "report": {},
        }
        for qn in qualities(tracks)
    ]


def _audio(tracks: list[MediaTrack], url_for: TrackUrl) -> dict[str, Any]:
    regular = [t for t in tracks if t.bili_id not in (DOLBY_AUDIO, FLAC_AUDIO)]
    regular.sort(key=lambda t: (t.is_primary, t.bandwidth or 0), reverse=True)
    dolby = [dash_track(t, url_for(t)) for t in tracks if t.bili_id == DOLBY_AUDIO]
    flac = next((dash_track(t, url_for(t)) for t in tracks if t.bili_id == FLAC_AUDIO), None)
    return {
        "audio": [dash_track(t, url_for(t)) for t in regular] or None,
        "dolby": {"type": 1, "audio": dolby} if dolby else None,
        "flac": {"display": True, "audio": flac} if flac else None,
    }


def playurl_data(
    archived: Archived,
    page: Page,
    requested_qn: int | None,
    url_for: TrackUrl,
    codec_preference: list[str],
) -> dict[str, Any] | None:
    """Bilibili-shaped playurl `data` for one page from local tracks, or None when the page
    has no stored video track.

    The served quality is `pick_quality` of the local qualities against `requested_qn`;
    `dash.video` holds every track at or below it, best quality first and, within a
    quality, ordered by `codec_preference`. Track URLs come from `url_for`. Unused upstream
    fields are filled with neutral constants so the player accepts the shape.
    """
    videos = archived.video_tracks(page.cid)
    if not videos:
        return None
    local = qualities(videos)
    quality = pick_quality(local, requested_qn)
    chosen = [t for t in videos if t.bili_id <= quality]
    chosen.sort(key=lambda t: (-t.bili_id, _codec_rank(t, codec_preference)))
    seconds = page.duration or archived.video.duration or 0
    return {
        "from": "local",
        "result": "suee",
        "message": "",
        "quality": quality,
        "format": qn_format(quality),
        "timelength": seconds * 1000,
        "accept_format": ",".join(qn_format(q) for q in local),
        "accept_description": [qn_name(q) for q in local],
        "accept_quality": local,
        "video_codecid": chosen[0].codecid or 0,
        "seek_param": "start",
        "seek_type": "offset",
        "dash": {
            "duration": seconds,
            "minBufferTime": MIN_BUFFER_TIME,
            "min_buffer_time": MIN_BUFFER_TIME,
            "video": [dash_track(t, url_for(t)) for t in chosen],
            **_audio(archived.audio_tracks(page.cid), url_for),
        },
        "support_formats": support_formats(videos),
        "high_format": None,
        "last_play_time": 0,
        "last_play_cid": 0,
        "view_info": None,
        "play_conf": {"is_new_description": False},
        "cur_language": "",
        "cur_production_type": 0,
        "auto_qn_resp": {
            "dyeid": "",
            "qn_feature": {"quality_tag": "", "tid_name": "", "sub_tid_name": ""},
        },
    }
