"""F-DM-2: history danmaku archived as one file per cid and month, a protobuf-level superset
of every day fetched in that month (legacy per-day files are folded in)."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from google.protobuf.message import DecodeError

from ..archive.storage import Storage, stamp, zstd_compress, zstd_decompress
from ..bili.dm import DmSegMobileReply

HISTORY_FILE = re.compile(
    r"(?P<stamp>\d{8}T\d{12}Z)\.history\.(?P<month>\d{4}-\d{2})(?P<day>-\d{2})?\.pb\.zst"
)
ELEMS = 1


def _read_varint(content: bytes, pos: int) -> tuple[int, int]:
    value = shift = 0
    while pos < len(content) and shift < 64:
        byte = content[pos]
        pos += 1
        value |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return value, pos
        shift += 7
    raise DecodeError("truncated varint")


def top_level_fields(content: bytes) -> list[tuple[int, bytes]]:
    """(field number, raw tag+value bytes) of every top-level field, in wire order."""
    fields: list[tuple[int, bytes]] = []
    pos = 0
    while pos < len(content):
        start = pos
        key, pos = _read_varint(content, pos)
        number, wire = key >> 3, key & 7
        if wire == 0:
            _, pos = _read_varint(content, pos)
        elif wire == 1:
            pos += 8
        elif wire == 2:
            size, pos = _read_varint(content, pos)
            pos += size
        elif wire == 5:
            pos += 4
        else:
            raise DecodeError(f"unsupported wire type {wire}")
        if number == 0 or pos > len(content):
            raise DecodeError("truncated field")
        fields.append((number, content[start:pos]))
    return fields


def _segment_fields(content: bytes) -> list[tuple[int, bytes]] | None:
    """None for content that cannot take part: empty, a JSON error body or not protobuf."""
    if not content or content.startswith(b"{"):
        return None
    try:
        DmSegMobileReply.FromString(content)
        return top_level_fields(content)
    except DecodeError:
        return None


def _elem_key(raw: bytes) -> int | bytes:
    elem = DmSegMobileReply.FromString(raw).elems[0]
    if elem.id:
        return int(elem.id)
    return int(elem.idStr) if elem.idStr.isdigit() else raw


def merge_segments(contents: Iterable[bytes]) -> bytes | None:
    """Superset of DmSegMobileReply bodies, oldest first: elems by id (a later copy replaces
    an earlier one in place), other fields (state, ai_flag, unknown) kept once, latest last."""
    elems: dict[int | bytes, bytes] = {}
    others: dict[bytes, None] = {}
    valid = False
    for content in contents:
        fields = _segment_fields(content)
        if fields is None:
            continue
        valid = True
        for number, raw in fields:
            if number == ELEMS:
                elems[_elem_key(raw)] = raw
            else:
                others.pop(raw, None)
                others[raw] = None
    if not valid:
        return None
    return b"".join(elems.values()) + b"".join(others)


@dataclass(frozen=True)
class _Existing:
    stamp: str
    monthly: bool
    path: Path


def _existing(directory: Path, month: str) -> list[_Existing]:
    found = []
    for path in directory.glob(f"*.history.{month}*.pb.zst"):
        match = HISTORY_FILE.fullmatch(path.name)
        if match and match["month"] == month:
            found.append(_Existing(match["stamp"], match["day"] is None, path))
    return sorted(found, key=lambda e: (e.stamp, e.monthly))


def _read(path: Path) -> bytes | None:
    try:
        return zstd_decompress(path.read_bytes())
    except Exception:  # noqa: BLE001 - an unreadable file is left untouched
        return None


def _merged_or_empty(body: bytes) -> bool:
    return not body or _segment_fields(body) is not None


def _target_stamp(existing: list[_Existing], fetched_at: datetime) -> str:
    monthly = [e.stamp for e in existing if e.monthly]
    return min(monthly or [e.stamp for e in existing] or [stamp(fetched_at)])


def write_month(
    storage: Storage, bvid: str, cid: int, fetched_at: datetime, day: str, content: bytes
) -> Path | None:
    """Fold `content` (history of `day`) into its month file; the merged file replaces the
    month's older files atomically. None when nothing valid exists to archive."""
    month = day[:7]
    existing = _existing(storage.danmaku_dir(bvid, cid), month)
    bodies = {e.path: _read(e.path) for e in existing}
    merged = merge_segments([b for b in bodies.values() if b is not None] + [content])
    if merged is None:
        return None
    target = storage.danmaku_history_month_path(
        bvid, cid, _target_stamp(existing, fetched_at), month
    )
    storage.write_atomic(target, zstd_compress(merged))
    for path, body in bodies.items():
        if path != target and body is not None and _merged_or_empty(body):
            path.unlink(missing_ok=True)
    return target


async def archive_history_day(
    storage: Storage, bvid: str, cid: int, fetched_at: datetime, day: str, content: bytes
) -> Path | None:
    return await asyncio.to_thread(write_month, storage, bvid, cid, fetched_at, day, content)
