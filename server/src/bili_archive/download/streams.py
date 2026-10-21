"""playurl parsing (F-DL-2): DASH tracks, durl segments, CDN host ranking and URL deadlines."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit

from ..db.enums import TrackKind

URL_TTL_MARGIN = timedelta(minutes=10)
URL_FIELDS = frozenset({"baseUrl", "base_url", "backupUrl", "backup_url", "url"})
MCDN_HOST = re.compile(
    r"(mcdn|pcdn|szbdyd\.com|^xy\d+x\d+x\d+x\d+xy|^\d+\.\d+\.\d+\.\d+$)", re.IGNORECASE
)


def is_p2p_host(host: str) -> bool:
    return bool(MCDN_HOST.search(host))


def host_rank(url: str) -> int:
    """Lower is better: upos mirrors, other CDN hosts, then MCDN/PCDN as a last resort."""
    host = urlsplit(url).hostname or ""
    if is_p2p_host(host):
        return 2
    return 0 if host.startswith("upos-") else 1


def rank_urls(urls: list[str]) -> list[str]:
    unique = list(dict.fromkeys(u for u in urls if u))
    ranked = sorted(unique, key=host_rank)
    preferred = [u for u in ranked if host_rank(u) < 2]
    return preferred or ranked


def url_deadline(url: str) -> datetime | None:
    values = parse_qs(urlsplit(url).query).get("deadline")
    if not values or not values[0].isdigit():
        return None
    return datetime.fromtimestamp(int(values[0]), UTC)


def expiring(deadline: datetime | None, now: datetime, margin: timedelta = URL_TTL_MARGIN) -> bool:
    return deadline is not None and deadline - now < margin


def describe(raw: dict[str, Any]) -> dict[str, Any]:
    """The playurl track description without its expiring, account-bound URLs."""
    return {k: v for k, v in raw.items() if k not in URL_FIELDS}


def _segment_base(raw: dict[str, Any]) -> tuple[str | None, str | None]:
    base = raw.get("segment_base") or {}
    legacy = raw.get("SegmentBase") or {}
    init = base.get("initialization") or legacy.get("Initialization")
    index = base.get("index_range") or legacy.get("indexRange")
    return init, index


@dataclass(frozen=True)
class RemoteFile:
    urls: list[str]
    size: int | None = None
    segment_base: tuple[str | None, str | None] | None = None

    @property
    def deadline(self) -> datetime | None:
        known = [d for d in map(url_deadline, self.urls) if d is not None]
        return min(known) if known else None


@dataclass(frozen=True)
class DashTrack:
    kind: TrackKind
    id: int
    codecid: int
    codecs: str
    bandwidth: int
    width: int | None
    height: int | None
    frame_rate: str | None
    init_range: str | None
    index_range: str | None
    urls: list[str]
    raw: dict[str, Any] = field(repr=False, compare=False)
    role: str = "main"

    @classmethod
    def parse(cls, kind: TrackKind, raw: dict[str, Any], role: str = "main") -> DashTrack:
        init, index = _segment_base(raw)
        urls = [raw.get("baseUrl") or raw.get("base_url") or ""]
        urls += list(raw.get("backupUrl") or raw.get("backup_url") or [])
        return cls(
            kind=kind,
            id=int(raw["id"]),
            codecid=int(raw.get("codecid") or 0),
            codecs=str(raw.get("codecs") or ""),
            bandwidth=int(raw.get("bandwidth") or 0),
            width=raw.get("width") or None,
            height=raw.get("height") or None,
            frame_rate=raw.get("frameRate") or raw.get("frame_rate") or None,
            init_range=init,
            index_range=index,
            urls=rank_urls(urls),
            raw=raw,
            role=role,
        )

    @property
    def key(self) -> tuple[str, int, int]:
        return (self.kind.value, self.id, self.codecid)

    @property
    def remote(self) -> RemoteFile:
        return RemoteFile(self.urls, segment_base=(self.init_range, self.index_range))

    def description(self) -> dict[str, Any]:
        return describe(self.raw)


@dataclass(frozen=True)
class DurlSegment:
    order: int
    size: int
    length_ms: int
    urls: list[str]

    @property
    def remote(self) -> RemoteFile:
        return RemoteFile(self.urls, size=self.size or None)


@dataclass(frozen=True)
class Playurl:
    quality: int
    accept_quality: list[int]
    video: list[DashTrack]
    audio: list[DashTrack]
    extra_audio: list[DashTrack]
    durl: list[DurlSegment]
    raw: dict[str, Any] = field(repr=False)

    @property
    def is_dash(self) -> bool:
        return bool(self.video)

    @property
    def deadline(self) -> datetime | None:
        files = [t.remote for t in (*self.video, *self.audio, *self.extra_audio)]
        files += [s.remote for s in self.durl]
        known = [f.deadline for f in files if f.deadline is not None]
        return min(known) if known else None

    def find(self, key: tuple[str, int, int]) -> DashTrack | None:
        return next(
            (t for t in (*self.video, *self.audio, *self.extra_audio) if t.key == key), None
        )

    def segment(self, order: int) -> DurlSegment | None:
        return next((s for s in self.durl if s.order == order), None)

    def summary(self) -> dict[str, Any]:
        keep = ("quality", "format", "timelength", "accept_quality", "video_codecid")
        return {k: self.raw.get(k) for k in keep if k in self.raw}


def _extra_audio(dash: dict[str, Any]) -> list[DashTrack]:
    tracks = []
    dolby = dash.get("dolby") or {}
    for raw in dolby.get("audio") or []:
        tracks.append(DashTrack.parse(TrackKind.AUDIO, raw, role="dolby"))
    flac = dash.get("flac") or {}
    if flac.get("audio"):
        tracks.append(DashTrack.parse(TrackKind.AUDIO, flac["audio"], role="flac"))
    return tracks


def parse_playurl(data: dict[str, Any]) -> Playurl:
    dash = data.get("dash") or {}
    durl = [
        DurlSegment(
            order=int(item.get("order") or i + 1),
            size=int(item.get("size") or 0),
            length_ms=int(item.get("length") or 0),
            urls=rank_urls([item.get("url") or "", *(item.get("backup_url") or [])]),
        )
        for i, item in enumerate(data.get("durl") or [])
    ]
    return Playurl(
        quality=int(data.get("quality") or 0),
        accept_quality=[int(q) for q in data.get("accept_quality") or []],
        video=[DashTrack.parse(TrackKind.VIDEO, v) for v in dash.get("video") or []],
        audio=[DashTrack.parse(TrackKind.AUDIO, a) for a in dash.get("audio") or []],
        extra_audio=_extra_audio(dash),
        durl=sorted(durl, key=lambda s: s.order),
        raw=data,
    )
