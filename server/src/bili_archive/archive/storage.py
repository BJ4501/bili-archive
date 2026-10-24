"""/data layout (PRD §3.2); files are written atomically via a temp file on the same volume."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import zstandard

ZSTD_LEVEL = 10


def zstd_compress(content: bytes) -> bytes:
    return zstandard.ZstdCompressor(level=ZSTD_LEVEL).compress(content)


def zstd_decompress(content: bytes) -> bytes:
    return zstandard.ZstdDecompressor().decompressobj().decompress(content)


def stamp(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y%m%dT%H%M%S%fZ")


class Storage:
    def __init__(self, data_dir: Path) -> None:
        self.root = data_dir

    @property
    def tmp_dir(self) -> Path:
        return self.root / "tmp"

    def video_dir(self, bvid: str) -> Path:
        return self.root / "videos" / bvid[-2:] / bvid

    def revision_path(self, bvid: str, captured_at: datetime) -> Path:
        return self.video_dir(bvid) / "revisions" / f"{stamp(captured_at)}.json"

    def cover_path(self, bvid: str, captured_at: datetime) -> Path:
        return self.video_dir(bvid) / f"cover_{stamp(captured_at)}.jpg"

    def media_dir(self, bvid: str, page_no: int, cid: int) -> Path:
        return self.video_dir(bvid) / "media" / f"p{page_no:04d}_{cid}"

    def track_path(
        self, bvid: str, page_no: int, cid: int, kind: str, bili_id: int, codecid: int
    ) -> Path:
        return self.media_dir(bvid, page_no, cid) / f"{kind}_{bili_id}_{codecid}.m4s"

    def tracks_json_path(self, bvid: str, page_no: int, cid: int) -> Path:
        return self.media_dir(bvid, page_no, cid) / "tracks.json"

    def subtitle_dir(self, bvid: str) -> Path:
        return self.video_dir(bvid) / "subtitles"

    def subtitle_path(self, bvid: str, cid: int, lang: str, ext: str) -> Path:
        return self.subtitle_dir(bvid) / f"{cid}.{lang}.{ext}"

    def danmaku_dir(self, bvid: str, cid: int) -> Path:
        return self.video_dir(bvid) / "danmaku" / str(cid)

    def danmaku_seg_path(self, bvid: str, cid: int, fetched_at: datetime, index: int) -> Path:
        return self.danmaku_dir(bvid, cid) / f"{stamp(fetched_at)}.seg{index}.pb.zst"

    def danmaku_history_path(self, bvid: str, cid: int, fetched_at: datetime, day: str) -> Path:
        return self.danmaku_dir(bvid, cid) / f"{stamp(fetched_at)}.history.{day}.pb.zst"

    def danmaku_history_month_path(
        self, bvid: str, cid: int, fetched_at: datetime | str, month: str
    ) -> Path:
        prefix = fetched_at if isinstance(fetched_at, str) else stamp(fetched_at)
        return self.danmaku_dir(bvid, cid) / f"{prefix}.history.{month}.pb.zst"

    def danmaku_xml_path(self, bvid: str, cid: int, fetched_at: datetime) -> Path:
        return self.danmaku_dir(bvid, cid) / f"{stamp(fetched_at)}.xml.zst"

    def comments_path(self, bvid: str, fetched_at: datetime) -> Path:
        return self.video_dir(bvid) / "comments" / f"{stamp(fetched_at)}.json.zst"

    def download_dir(self, cid: int) -> Path:
        return self.tmp_dir / "download" / str(cid)

    @property
    def export_dir(self) -> Path:
        return self.tmp_dir / "export"

    @property
    def cover_cache_dir(self) -> Path:
        return self.tmp_dir / "covers"

    def cover_cache_path(self, bvid: str, width: int) -> Path:
        return self.cover_cache_dir / f"{bvid}_{width}.jpg"

    def avatar_path(self, mid: int) -> Path:
        return self.root / "avatars" / f"{mid}.jpg"

    def relative(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def resolve(self, relative: str) -> Path:
        return self.root / relative

    async def move_into_place(self, src: Path, dest: Path) -> None:
        """tmp and media share the /data volume, so this is an atomic rename."""
        await asyncio.to_thread(self._move, src, dest)

    @staticmethod
    def _move(src: Path, dest: Path) -> None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        os.replace(src, dest)

    async def write_bytes(self, path: Path, content: bytes) -> None:
        await asyncio.to_thread(self.write_atomic, path, content)

    async def write_json(self, path: Path, value: Any) -> None:
        await self.write_bytes(path, json.dumps(value, ensure_ascii=False, indent=1).encode())

    async def append_zst(self, path: Path, content: bytes) -> None:
        """Append-only archive: an existing file is never overwritten."""
        await asyncio.to_thread(self._write_new, path, zstd_compress(content))

    def _write_new(self, path: Path, content: bytes) -> None:
        if path.exists():
            raise FileExistsError(path)
        self.write_atomic(path, content)

    def write_atomic(self, path: Path, content: bytes) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.tmp_dir.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.tmp_dir, prefix=".write-")
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(content)
            os.replace(tmp, path)
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise
