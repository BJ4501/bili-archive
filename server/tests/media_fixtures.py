"""Local test media (ffmpeg lavfi), a fake Range-capable CDN and fake playurl/player endpoints."""

from __future__ import annotations

import subprocess
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
import respx

from bili_archive.bili.playurl import PLAYER_V2_URL, PLAYURL_URL
from bili_archive.download.fmp4 import derive_segment_base

from .bili_fixtures import envelope

FRAG = "+frag_keyframe+empty_moov+default_base_moof+global_sidx"
DURATION = 4
UPOS = "https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/00/00"
UPOS_BACKUP = "https://upos-hz-mirrorakam.akamaized.net/upgcxcode/00/00"
MCDN = "https://xy1x2x3x4xy.mcdn.bilivideo.cn:4483/upgcxcode/00/00"
SUBTITLE_HOST = "https://aisubtitle.hdslb.com/bfs/subtitle"


def ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


def _lavfi(size: str, seconds: int, rate: int = 25) -> list[str]:
    return [
        "-f", "lavfi", "-i", f"testsrc2=s={size}:r={rate}:d={seconds}",
        "-f", "lavfi", "-i", f"sine=f=440:d={seconds}",
    ]  # fmt: skip


def _encode(out: Path, size: str, seconds: int, *extra: str) -> None:
    ffmpeg(
        *_lavfi(size, seconds), "-c:v", "libx264", "-g", "25", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "64k", "-shortest", *extra, str(out),
    )  # fmt: skip


def _dash(src: Path, out: Path, kind: str) -> None:
    select = ["-map", "0:v:0", "-an"] if kind == "video" else ["-map", "0:a:0", "-vn"]
    extra = ["-frag_duration", "2000000"] if kind == "audio" else []
    ffmpeg("-i", str(src), *select, "-c", "copy", "-f", "mp4", "-movflags", FRAG, *extra, str(out))


@dataclass(frozen=True)
class MediaSet:
    root: Path
    video: Path
    video_alt: Path
    audio: Path
    durl: list[Path]

    def segment_base(self, path: Path) -> dict[str, str]:
        base = derive_segment_base(path)
        return {"initialization": base.initialization, "index_range": base.index_range}


def build_media(root: Path) -> MediaSet:
    root.mkdir(parents=True, exist_ok=True)
    src, alt = root / "src.mp4", root / "alt.mp4"
    _encode(src, "320x240", DURATION)
    _encode(alt, "352x288", DURATION, "-g", "10")
    video, video_alt, audio = root / "video.m4s", root / "video_alt.m4s", root / "audio.m4s"
    _dash(src, video, "video")
    _dash(alt, video_alt, "video")
    _dash(src, audio, "audio")
    durl = [root / "durl1.flv", root / "durl2.flv"]
    for path in durl:
        _encode(path, "320x240", DURATION // 2, "-f", "flv")
    return MediaSet(root, video, video_alt, audio, durl)


class _BrokenStream(httpx.AsyncByteStream):
    def __init__(self, body: bytes) -> None:
        self.body = body

    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield self.body
        raise httpx.ReadError("connection reset by fake CDN")


@dataclass
class FakeCdn:
    """Serves registered files by URL path with single-range support."""

    files: dict[str, bytes] = field(default_factory=dict)
    requests: list[tuple[str, str, str | None]] = field(default_factory=list)
    down: bool = False
    cut_after: int | None = None
    budget: int | None = None
    forbidden_hosts: set[str] = field(default_factory=set)

    def put(self, name: str, content: bytes) -> None:
        self.files[f"/upgcxcode/00/00/{name}"] = content

    def ranges(self, name: str) -> list[str | None]:
        return [r for _, path, r in self.requests if path.endswith("/" + name)]

    def hosts(self) -> set[str]:
        return {host for host, _, _ in self.requests}

    def handler(self, request: httpx.Request) -> httpx.Response:
        parts = urlsplit(str(request.url))
        header = request.headers.get("range")
        self.requests.append((parts.hostname or "", parts.path, header))
        assert request.headers.get("referer", "").startswith("https://www.bilibili.com")
        if parts.hostname in self.forbidden_hosts:
            return httpx.Response(403)
        if self.budget is not None:
            if self.budget <= 0:
                return httpx.Response(503)
            self.budget -= 1
        if self.down:
            return httpx.Response(503)
        body = self.files.get(parts.path)
        if body is None:
            return httpx.Response(404)
        if header is None:
            return httpx.Response(200, content=body)
        start_s, _, end_s = header.removeprefix("bytes=").partition("-")
        start = int(start_s)
        end = min(int(end_s) if end_s else len(body) - 1, len(body) - 1)
        if start >= len(body):
            return httpx.Response(416, headers={"content-range": f"bytes */{len(body)}"})
        chunk = body[start : end + 1]
        headers = {"content-range": f"bytes {start}-{end}/{len(body)}"}
        if self.cut_after is not None and len(chunk) > self.cut_after:
            self.cut_after = None
            return httpx.Response(206, headers=headers, stream=_BrokenStream(chunk[:1000]))
        return httpx.Response(206, headers=headers, content=chunk)

    def install(self, mock: respx.MockRouter) -> FakeCdn:
        mock.route(url__regex=r"https://[^/]*(bilivideo|akamaized)[^/]*/upgcxcode/.*").mock(
            side_effect=self.handler
        )
        return self


def cdn_urls(name: str, deadline: int, *, mcdn_first: bool = False) -> tuple[str, list[str]]:
    query = f"?deadline={deadline}&os=upos&upsig=x"
    upos, backup = f"{UPOS}/{name}{query}", f"{UPOS_BACKUP}/{name}{query}"
    if mcdn_first:
        return f"{MCDN}/{name}{query}", [upos]
    return upos, [backup]


def dash_track(
    qn: int,
    codecid: int,
    name: str,
    deadline: int,
    *,
    segment_base: dict[str, str],
    codecs: str = "avc1.64000D",
    width: int = 320,
    height: int = 240,
    bandwidth: int = 300_000,
    mcdn_first: bool = False,
) -> dict[str, Any]:
    base, backup = cdn_urls(name, deadline, mcdn_first=mcdn_first)
    return {
        "id": qn,
        "baseUrl": base,
        "base_url": base,
        "backupUrl": backup,
        "backup_url": backup,
        "bandwidth": bandwidth,
        "mimeType": "video/mp4",
        "mime_type": "video/mp4",
        "codecs": codecs,
        "width": width,
        "height": height,
        "frameRate": "25.000",
        "frame_rate": "25.000",
        "sar": "1:1",
        "startWithSap": 1,
        "start_with_sap": 1,
        "SegmentBase": {
            "Initialization": segment_base["initialization"],
            "indexRange": segment_base["index_range"],
        },
        "segment_base": segment_base,
        "codecid": codecid,
    }


def audio_track(
    qn: int,
    name: str,
    deadline: int,
    *,
    segment_base: dict[str, str],
    bandwidth: int = 64_000,
    mcdn_first: bool = False,
) -> dict[str, Any]:
    track = dash_track(
        0, 0, name, deadline, segment_base=segment_base, codecs="mp4a.40.2", mcdn_first=mcdn_first
    )
    for key in ("width", "height", "frameRate", "frame_rate", "sar"):
        track[key] = "" if key in ("frameRate", "frame_rate", "sar") else 0
    return track | {"id": qn, "bandwidth": bandwidth, "mimeType": "audio/mp4"}


def playurl_data(
    video: list[dict[str, Any]],
    audio: list[dict[str, Any]],
    accept: list[int] | None = None,
    **extra: Any,
) -> dict[str, Any]:
    quality = max((v["id"] for v in video), default=0)
    return {
        "from": "local",
        "result": "suee",
        "quality": quality,
        "format": "flv",
        "timelength": DURATION * 1000,
        "accept_quality": accept or [120, 112, 80, 64, 32, 16],
        "video_codecid": 7,
        "dash": {
            "duration": DURATION,
            "minBufferTime": 1.5,
            "video": video,
            "audio": audio,
            "dolby": {"type": 0, "audio": None},
            "flac": None,
        },
    } | extra


def durl_data(quality: int, segments: list[tuple[str, int]], deadline: int) -> dict[str, Any]:
    durl = []
    for order, (name, size) in enumerate(segments, start=1):
        url, backup = cdn_urls(name, deadline)
        entry = {"order": order, "length": DURATION * 500, "size": size}
        durl.append(entry | {"url": url, "backup_url": backup})
    return {
        "quality": quality,
        "format": "flv",
        "timelength": DURATION * 1000,
        "accept_quality": [80, 64, 32, 16],
        "durl": durl,
    }


@dataclass
class PlayerServer:
    """Fake playurl + player v2; `playurl[cid]` is a list consumed per call (last repeats)."""

    playurl: dict[int, list[dict[str, Any]]] = field(default_factory=dict)
    subtitles: dict[int, list[dict[str, Any]]] = field(default_factory=dict)
    calls: list[tuple[int, int]] = field(default_factory=list)

    def set(self, cid: int, *responses: dict[str, Any]) -> None:
        self.playurl[cid] = list(responses)

    def playurl_calls(self, cid: int) -> int:
        return sum(1 for c, _ in self.calls if c == cid)

    def _playurl(self, request: httpx.Request) -> httpx.Response:
        params = request.url.params
        assert "w_rid" in params and params["fourk"] == "1"
        assert int(params["fnval"]) & (16 | 64 | 128 | 2048) == 16 | 64 | 128 | 2048
        cid = int(params["cid"])
        self.calls.append((cid, int(params["qn"])))
        queue = self.playurl[cid]
        data = queue.pop(0) if len(queue) > 1 else queue[0]
        return httpx.Response(200, json=envelope(data))

    def _player(self, request: httpx.Request) -> httpx.Response:
        cid = int(request.url.params["cid"])
        subtitle = {"allow_submit": False, "subtitles": self.subtitles.get(cid, [])}
        return httpx.Response(200, json=envelope({"cid": cid, "subtitle": subtitle}))

    def install(self, mock: respx.MockRouter) -> PlayerServer:
        mock.get(PLAYURL_URL, name="playurl").mock(side_effect=self._playurl)
        mock.get(PLAYER_V2_URL, name="player_v2").mock(side_effect=self._player)
        return self


def subtitle_ref(lang: str, name: str) -> dict[str, Any]:
    return {"id": 1, "lan": lang, "lan_doc": lang, "subtitle_url": f"//{SUBTITLE_HOST[8:]}/{name}"}
