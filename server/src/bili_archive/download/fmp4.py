"""ISO-BMFF helpers (F-DL-4): top-level boxes, segment_base verification/derivation and
RFC 6381 codec strings from the init segment."""

from __future__ import annotations

import os
import struct
from dataclasses import dataclass
from pathlib import Path

STSD_PATH = ("moov", "trak", "mdia", "minf", "stbl", "stsd")
SAMPLE_ENTRY_SKIP = {"stsd": 8, "avc1": 78, "avc3": 78, "hvc1": 78, "hev1": 78, "av01": 78}


class BoxError(ValueError):
    pass


@dataclass(frozen=True)
class Box:
    type: str
    offset: int
    size: int

    @property
    def end(self) -> int:
        return self.offset + self.size - 1

    @property
    def range(self) -> str:
        return f"{self.offset}-{self.end}"


def top_level_boxes(path: Path) -> list[Box]:
    boxes = []
    with path.open("rb") as handle:
        total = os.fstat(handle.fileno()).st_size
        offset = 0
        while offset < total:
            handle.seek(offset)
            header = handle.read(16)
            if len(header) < 8:
                raise BoxError(f"truncated box header at {offset}")
            size, raw_type = struct.unpack(">I4s", header[:8])
            if size == 1:
                if len(header) < 16:
                    raise BoxError(f"truncated largesize at {offset}")
                size = struct.unpack(">Q", header[8:16])[0]
            elif size == 0:
                size = total - offset
            if size < 8 or offset + size > total:
                raise BoxError(f"bad box size {size} at {offset}")
            boxes.append(Box(raw_type.decode("latin1"), offset, size))
            offset += size
    return boxes


def parse_range(value: str) -> tuple[int, int]:
    start, _, end = value.partition("-")
    return int(start), int(end)


@dataclass(frozen=True)
class SegmentBase:
    initialization: str
    index_range: str


def derive_segment_base(path: Path) -> SegmentBase:
    """init = ftyp..moov, index = sidx (what the CDN reports for DASH tracks)."""
    boxes = top_level_boxes(path)
    moov = next((b for b in boxes if b.type == "moov"), None)
    sidx = next((b for b in boxes if b.type == "sidx"), None)
    if moov is None or sidx is None:
        raise BoxError(f"{path.name}: missing moov or sidx")
    return SegmentBase(f"0-{moov.end}", sidx.range)


def verify_segment_base(path: Path, initialization: str | None, index_range: str | None) -> bool:
    """The stored bytes must match the playurl segment_base exactly (F-US-6)."""
    if not initialization or not index_range:
        return True
    try:
        boxes = top_level_boxes(path)
    except BoxError:
        return False
    init_start, init_end = parse_range(initialization)
    index_start, index_end = parse_range(index_range)
    ends = {b.end for b in boxes}
    sidx = next((b for b in boxes if b.type == "sidx"), None)
    return (
        init_start == 0
        and init_end in ends
        and sidx is not None
        and (sidx.offset, sidx.end) == (index_start, index_end)
    )


def sidx_references_moofs(path: Path) -> bool:
    boxes = top_level_boxes(path)
    moofs = {b.offset for b in boxes if b.type == "moof"}
    sidx = next((b for b in boxes if b.type == "sidx"), None)
    if sidx is None:
        return False
    with path.open("rb") as handle:
        handle.seek(sidx.offset)
        data = handle.read(sidx.size)
    version = data[8]
    pos = 20
    if version == 0:
        first = struct.unpack(">I", data[pos + 4 : pos + 8])[0]
        pos += 8
    else:
        first = struct.unpack(">Q", data[pos + 8 : pos + 16])[0]
        pos += 16
    count = struct.unpack(">H", data[pos + 2 : pos + 4])[0]
    pos += 4
    cursor = sidx.offset + sidx.size + first
    for _ in range(count):
        if cursor not in moofs:
            return False
        cursor += struct.unpack(">I", data[pos : pos + 4])[0] & 0x7FFFFFFF
        pos += 12
    return True


def find_box(buf: bytes, path: tuple[str, ...]) -> bytes | None:
    i = 0
    while i + 8 <= len(buf):
        size, raw_type = struct.unpack(">I4s", buf[i : i + 8])
        header = 8
        if size == 1:
            size = struct.unpack(">Q", buf[i + 8 : i + 16])[0]
            header = 16
        if size < 8:
            return None
        box_type = raw_type.decode("latin1")
        if box_type == path[0]:
            payload = buf[i + header : i + size]
            if len(path) == 1:
                return payload
            found = find_box(payload[SAMPLE_ENTRY_SKIP.get(box_type, 0) :], path[1:])
            if found is not None:
                return found
        i += size
    return None


def _avc(config: bytes) -> str:
    return f"avc1.{config[1]:02X}{config[2]:02X}{config[3]:02X}"


def _hevc(config: bytes, entry: str) -> str:
    profile_space = (config[1] >> 6) & 0x3
    tier = "H" if (config[1] >> 5) & 0x1 else "L"
    profile = config[1] & 0x1F
    compat = int.from_bytes(config[2:6], "big")
    compat_rev = int(f"{compat:032b}"[::-1], 2)
    constraints = bytearray(config[6:12])
    while constraints and constraints[-1] == 0:
        constraints.pop()
    level = config[12]
    space = "ABC"[profile_space - 1] if profile_space else ""
    parts = [entry, f"{space}{profile}", f"{compat_rev:X}", f"{tier}{level}"]
    parts += [f"{b:X}" for b in constraints]
    return ".".join(parts)


def _av1(config: bytes) -> str:
    profile = (config[1] >> 5) & 0x7
    level = config[1] & 0x1F
    tier = "H" if (config[2] >> 7) & 0x1 else "M"
    high_bitdepth = (config[2] >> 6) & 0x1
    twelve_bit = (config[2] >> 5) & 0x1
    depth = 12 if twelve_bit else 10 if high_bitdepth else 8
    return f"av01.{profile}.{level:02d}{tier}.{depth:02d}"


def codec_string(init: bytes, codec_name: str, profile: str | None = None) -> str:
    """RFC 6381 codecs value as used by playurl (`avc1.64001F`, `hvc1.1.6.L120.90`, ...)."""
    if codec_name == "h264":
        for entry in ("avc1", "avc3"):
            if config := find_box(init, (*STSD_PATH, entry, "avcC")):
                return _avc(config)
    if codec_name == "hevc":
        for entry in ("hvc1", "hev1"):
            if config := find_box(init, (*STSD_PATH, entry, "hvcC")):
                return _hevc(config, entry)
    if codec_name == "av1" and (config := find_box(init, (*STSD_PATH, "av01", "av1C"))):
        return _av1(config)
    if codec_name == "aac":
        return {"HE-AAC": "mp4a.40.5", "HE-AACv2": "mp4a.40.29"}.get(profile or "", "mp4a.40.2")
    raise BoxError(f"unsupported codec {codec_name}")
