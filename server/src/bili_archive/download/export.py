"""On-demand merged MP4 (F-DL-4): `ffmpeg -c copy` into /data/tmp/export, cleaned up later."""

from __future__ import annotations

import asyncio
import os
import uuid
from collections.abc import Sequence
from datetime import timedelta
from pathlib import Path

from ..archive.storage import Storage
from ..db.enums import TrackKind
from ..db.models import MediaTrack
from .select import CODEC_IDS
from .tools import MediaTools

EXPORT_MAX_AGE = timedelta(hours=24)


def pick_video(
    tracks: Sequence[MediaTrack], qn: int | None, codecs: Sequence[str]
) -> MediaTrack | None:
    videos = [t for t in tracks if t.kind is TrackKind.VIDEO and (qn is None or t.bili_id == qn)]
    order = [CODEC_IDS[c] for c in codecs if c in CODEC_IDS]

    def rank(track: MediaTrack) -> tuple[bool, int, int]:
        codec = order.index(track.codecid) if track.codecid in order else len(order)
        return (not track.is_primary if qn is None else False, -track.bili_id, codec)

    return min(videos, key=rank, default=None)


def pick_audio(tracks: Sequence[MediaTrack]) -> MediaTrack | None:
    audios = [t for t in tracks if t.kind is TrackKind.AUDIO and (t.codecs or "mp4a")[:4] == "mp4a"]
    return max(audios, key=lambda t: (t.is_primary, t.bandwidth or 0), default=None)


async def export_mp4(
    storage: Storage, tools: MediaTools, video: MediaTrack, audio: MediaTrack | None
) -> Path:
    out = storage.export_dir / f"{video.cid}_{video.id}_{audio.id if audio else 0}.mp4"
    if await asyncio.to_thread(out.exists):
        return out
    await asyncio.to_thread(out.parent.mkdir, parents=True, exist_ok=True)
    tmp = out.with_name(f".{uuid.uuid4().hex}.mp4")
    try:
        await tools.mux(
            storage.resolve(video.path), storage.resolve(audio.path) if audio else None, tmp
        )
        await asyncio.to_thread(os.replace, tmp, out)
    finally:
        await asyncio.to_thread(tmp.unlink, missing_ok=True)
    return out


def cleanup_exports(storage: Storage, now: float, max_age: timedelta = EXPORT_MAX_AGE) -> int:
    if not storage.export_dir.is_dir():
        return 0
    removed = 0
    for path in storage.export_dir.iterdir():
        if path.is_file() and now - path.stat().st_mtime > max_age.total_seconds():
            path.unlink(missing_ok=True)
            removed += 1
    return removed
