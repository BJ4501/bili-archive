"""/data layout (PRD §3.2); files are written atomically via a temp file on the same volume."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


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

    def avatar_path(self, mid: int) -> Path:
        return self.root / "avatars" / f"{mid}.jpg"

    def relative(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def resolve(self, relative: str) -> Path:
        return self.root / relative

    async def write_bytes(self, path: Path, content: bytes) -> None:
        await asyncio.to_thread(self._write_atomic, path, content)

    async def write_json(self, path: Path, value: Any) -> None:
        await self.write_bytes(path, json.dumps(value, ensure_ascii=False, indent=1).encode())

    def _write_atomic(self, path: Path, content: bytes) -> None:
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
