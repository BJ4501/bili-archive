"""Danmaku rows from seg.so protobuf elems and list.so XML (F-DM-1, F-DM-6: content verbatim)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from xml.etree import ElementTree

from ..bili.dm import parse_segment
from ..db.enums import DanmakuSource


@dataclass(frozen=True)
class DanmakuRecord:
    dmid: int
    progress_ms: int
    mode: int
    fontsize: int
    color: int
    ctime: datetime | None
    mid_hash: str | None
    content: str
    pool: int
    weight: int
    attr: int

    def row(self, cid: int, source: DanmakuSource, now: datetime) -> dict[str, Any]:
        return {
            "dmid": self.dmid,
            "cid": cid,
            "progress_ms": self.progress_ms,
            "mode": self.mode,
            "fontsize": self.fontsize,
            "color": self.color,
            "ctime": self.ctime,
            "mid_hash": self.mid_hash,
            "content": self.content,
            "pool": self.pool,
            "weight": self.weight,
            "attr": self.attr,
            "source": source,
            "first_seen_at": now,
            "last_seen_at": now,
        }


def _ts(value: int | float | str) -> datetime | None:
    seconds = int(float(value or 0))
    return datetime.fromtimestamp(seconds, UTC) if seconds > 0 else None


def from_segment(content: bytes) -> list[DanmakuRecord]:
    """Records of one seg.so response; empty body (no danmaku / 304) yields none."""
    if not content:
        return []
    return [
        DanmakuRecord(
            dmid=int(e.id or e.idStr or 0),
            progress_ms=e.progress,
            mode=e.mode or 1,
            fontsize=e.fontsize or 25,
            color=e.color,
            ctime=_ts(e.ctime),
            mid_hash=e.midHash or None,
            content=e.content,
            pool=e.pool,
            weight=e.weight,
            attr=e.attr,
        )
        for e in parse_segment(content).elems
        if e.id or e.idStr
    ]


def _xml_record(p: str, text: str) -> DanmakuRecord | None:
    """`p` = time,mode,size,color,ctime,pool,midHash,dmid[,weight]."""
    parts = p.split(",")
    if len(parts) < 8 or not parts[7].isdigit():
        return None
    return DanmakuRecord(
        dmid=int(parts[7]),
        progress_ms=round(float(parts[0]) * 1000),
        mode=int(parts[1]),
        fontsize=int(parts[2]),
        color=int(parts[3]),
        ctime=_ts(parts[4]),
        mid_hash=parts[6] or None,
        content=text,
        pool=int(parts[5]),
        weight=int(parts[8]) if len(parts) > 8 and parts[8].lstrip("-").isdigit() else 0,
        attr=0,
    )


def from_xml(content: bytes) -> list[DanmakuRecord]:
    root = ElementTree.fromstring(content)
    records = (_xml_record(d.get("p", ""), d.text or "") for d in root.iter("d"))
    return [r for r in records if r is not None]
