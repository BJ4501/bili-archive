"""Static on-demand MPD for the Web player (F-WEB-2) built from stored media_track rows."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from itertools import groupby
from xml.etree import ElementTree as ET

from ..db.enums import TrackKind
from ..db.models import MediaTrack

MPD_NS = "urn:mpeg:dash:schema:mpd:2011"
ON_DEMAND = "urn:mpeg:dash:profile:isoff-on-demand:2011"
MIN_BUFFER = "PT1.5S"

UrlFor = Callable[[MediaTrack], str]


def iso_duration(seconds: float) -> str:
    return f"PT{seconds:.3f}S"


def _representation(parent: ET.Element, track: MediaTrack, url: str) -> None:
    attrs = {"id": str(track.id), "bandwidth": str(track.bandwidth or 0)}
    if track.codecs:
        attrs["codecs"] = track.codecs
    if track.kind is TrackKind.VIDEO:
        attrs |= {
            k: str(v)
            for k, v in (
                ("width", track.width),
                ("height", track.height),
                ("frameRate", track.frame_rate),
            )
            if v
        }
    rep = ET.SubElement(parent, "Representation", attrs)
    ET.SubElement(rep, "BaseURL").text = url
    if track.index_range:
        base = ET.SubElement(rep, "SegmentBase", {"indexRange": track.index_range})
        if track.init_range:
            ET.SubElement(base, "Initialization", {"range": track.init_range})


def _adaptation(
    period: ET.Element, set_id: int, kind: TrackKind, tracks: list[MediaTrack], url: UrlFor
) -> None:
    attrs = {
        "id": str(set_id),
        "contentType": kind.value,
        "mimeType": f"{kind.value}/mp4",
        "segmentAlignment": "true",
        "startWithSAP": "1",
    }
    adaptation = ET.SubElement(period, "AdaptationSet", attrs)
    for track in sorted(tracks, key=lambda t: (t.bandwidth or 0, t.id)):
        _representation(adaptation, track, url(track))


def build_mpd(tracks: Iterable[MediaTrack], duration: float, url: UrlFor) -> str:
    """One AdaptationSet per video codec (no cross-codec switching) and one for audio."""
    tracks = list(tracks)
    root = ET.Element(
        "MPD",
        {
            "xmlns": MPD_NS,
            "profiles": ON_DEMAND,
            "type": "static",
            "mediaPresentationDuration": iso_duration(duration),
            "minBufferTime": MIN_BUFFER,
        },
    )
    period = ET.SubElement(root, "Period", {"id": "0", "start": "PT0S"})
    videos = sorted((t for t in tracks if t.kind is TrackKind.VIDEO), key=_codec_family)
    set_id = 0
    for _, group in groupby(videos, key=_codec_family):
        _adaptation(period, set_id, TrackKind.VIDEO, list(group), url)
        set_id += 1
    audios = [t for t in tracks if t.kind is TrackKind.AUDIO]
    if audios:
        _adaptation(period, set_id, TrackKind.AUDIO, audios, url)
    body = ET.tostring(root, encoding="unicode")
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + body


def _codec_family(track: MediaTrack) -> str:
    return (track.codecs or "").split(".")[0]
