"""ffmpeg/ffprobe executor (F-DL-4, F-DL-10): probing, durl concat, fMP4 split, MP4 export.
Only the external binaries are used; no GPL code is linked."""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..db.enums import TrackKind
from .fmp4 import BoxError, SegmentBase, codec_string, derive_segment_base

FRAGMENT_FLAGS = "+frag_keyframe+empty_moov+default_base_moof+global_sidx"
AUDIO_FRAGMENT_US = "2000000"
CODEC_IDS = {"h264": 7, "hevc": 12, "av1": 13}
STDERR_TAIL = 2000


class MediaToolError(RuntimeError):
    pass


@dataclass(frozen=True)
class TrackInfo:
    kind: TrackKind
    codec_name: str
    codecid: int
    codecs: str
    bandwidth: int
    duration: float
    width: int | None = None
    height: int | None = None
    frame_rate: str | None = None
    init_range: str | None = None
    index_range: str | None = None


def _read_init(path: Path) -> tuple[SegmentBase, bytes, int]:
    segment_base = derive_segment_base(path)
    _, init_end = segment_base.initialization.split("-")
    with path.open("rb") as handle:
        init = handle.read(int(init_end) + 1)
    return segment_base, init, path.stat().st_size


def format_frame_rate(rate: str | None) -> str | None:
    if not rate or rate in ("0/0", "0"):
        return None
    num, _, den = rate.partition("/")
    value = float(num) / float(den or 1)
    return f"{value:.3f}"


class MediaTools:
    def __init__(self, ffmpeg: str = "ffmpeg", ffprobe: str = "ffprobe") -> None:
        self.ffmpeg = ffmpeg
        self.ffprobe = ffprobe

    async def _run(self, *args: str) -> bytes:
        proc = await asyncio.create_subprocess_exec(
            *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
        out, err = await proc.communicate()
        if proc.returncode != 0:
            tail = err.decode(errors="replace")[-STDERR_TAIL:]
            raise MediaToolError(f"{Path(args[0]).name} exited {proc.returncode}: {tail}")
        return out

    async def probe(self, path: Path) -> dict[str, Any]:
        out = await self._run(
            self.ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)
        )
        return json.loads(out)

    async def duration(self, path: Path) -> float:
        info = await self.probe(path)
        value = (info.get("format") or {}).get("duration")
        if value is None:
            streams = info.get("streams") or []
            value = max((float(s.get("duration") or 0) for s in streams), default=0)
        return float(value or 0)

    async def concat(self, parts: list[Path], out: Path) -> None:
        listing = out.with_suffix(".concat.txt")
        lines = ["file '" + str(p.resolve()).replace("'", "'\\''") + "'" for p in parts]
        listing.write_text("\n".join(lines) + "\n")
        try:
            await self._run(
                self.ffmpeg, "-v", "error", "-y", "-f", "concat", "-safe", "0",
                "-i", str(listing), "-c", "copy", "-f", "mp4", str(out),
            )  # fmt: skip
        finally:
            listing.unlink(missing_ok=True)

    async def split(self, src: Path, video_out: Path, audio_out: Path | None) -> None:
        """Progressive file -> DASH-style fMP4 tracks (ftyp+moov | sidx | moof/mdat...)."""
        jobs = [(video_out, ["-map", "0:v:0", "-an"], [])]
        if audio_out is not None:
            audio_frag = ["-frag_duration", AUDIO_FRAGMENT_US]
            jobs.append((audio_out, ["-map", "0:a:0", "-vn"], audio_frag))
        for out, select, extra in jobs:
            await self._run(
                self.ffmpeg, "-v", "error", "-y", "-i", str(src), *select, "-c", "copy",
                "-f", "mp4", "-movflags", FRAGMENT_FLAGS, *extra, str(out),
            )  # fmt: skip

    async def has_audio(self, path: Path) -> bool:
        info = await self.probe(path)
        return any(s.get("codec_type") == "audio" for s in info.get("streams") or [])

    async def describe(self, path: Path, kind: TrackKind) -> TrackInfo:
        """codecs/bandwidth/frame_rate from ffprobe + init segment; segment_base from boxes."""
        info = await self.probe(path)
        stream = (info.get("streams") or [{}])[0]
        duration = float((info.get("format") or {}).get("duration") or 0)
        segment_base, init, size = await asyncio.to_thread(_read_init, path)
        codec_name = str(stream.get("codec_name") or "")
        try:
            codecs = codec_string(init, codec_name, stream.get("profile"))
        except BoxError:
            codecs = codec_name
        return TrackInfo(
            kind=kind,
            codec_name=codec_name,
            codecid=CODEC_IDS.get(codec_name, 0) if kind is TrackKind.VIDEO else 0,
            codecs=codecs,
            bandwidth=int(size * 8 / duration) if duration else 0,
            duration=duration,
            width=stream.get("width"),
            height=stream.get("height"),
            frame_rate=format_frame_rate(stream.get("avg_frame_rate"))
            if kind is TrackKind.VIDEO
            else None,
            init_range=segment_base.initialization,
            index_range=segment_base.index_range,
        )

    async def mux(self, video: Path, audio: Path | None, out: Path) -> None:
        inputs = ["-i", str(video)] + (["-i", str(audio)] if audio else [])
        maps = ["-map", "0:v:0"] + (["-map", "1:a:0"] if audio else [])
        await self._run(
            self.ffmpeg, "-v", "error", "-y", *inputs, *maps, "-c", "copy",
            "-movflags", "+faststart", "-f", "mp4", str(out),
        )  # fmt: skip

    async def scale_jpeg(self, src: Path, width: int, out: Path) -> None:
        await self._run(
            self.ffmpeg, "-v", "error", "-y", "-i", str(src), "-vf", f"scale={width}:-2",
            "-frames:v", "1", "-f", "image2", "-c:v", "mjpeg", "-q:v", "3", str(out),
        )  # fmt: skip
