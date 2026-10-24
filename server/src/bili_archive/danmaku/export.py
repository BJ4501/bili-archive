"""Danmaku export (F-DM-5): Bilibili XML and ASS. ASS renders scroll/top/bottom only (F-DM-6)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from xml.sax.saxutils import escape, quoteattr

from ..db.models import Danmaku

SCROLL_MODES = frozenset({1, 2, 3, 6})
BOTTOM_MODE = 4
TOP_MODE = 5
XML_INVALID = dict.fromkeys(c for c in range(0x20) if c not in (0x09, 0x0A, 0x0D))


def _ctime(dm: Danmaku) -> int:
    return int(dm.ctime.timestamp()) if dm.ctime else 0


def xml_p(dm: Danmaku) -> str:
    fields = (
        f"{dm.progress_ms / 1000:.5f}",
        dm.mode,
        dm.fontsize,
        dm.color,
        _ctime(dm),
        dm.pool,
        dm.mid_hash or "",
        dm.dmid,
        dm.weight,
    )
    return ",".join(str(f) for f in fields)


def to_xml(cid: int, items: Sequence[Danmaku]) -> str:
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<i>",
        "<chatserver>chat.bilibili.com</chatserver>",
        f"<chatid>{cid}</chatid>",
        "<mission>0</mission>",
        f"<maxlimit>{max(len(items), 1)}</maxlimit>",
        "<state>0</state>",
        "<real_name>0</real_name>",
        "<source>k-v</source>",
    ]
    for dm in items:
        text = escape(dm.content.translate(XML_INVALID))
        lines.append(f"<d p={quoteattr(xml_p(dm))}>{text}</d>")
    lines.append("</i>")
    return "\n".join(lines) + "\n"


@dataclass(frozen=True)
class AssStyle:
    width: int = 1920
    height: int = 1080
    font: str = "Microsoft YaHei"
    scale: float = 1.8
    scroll_seconds: float = 8.0
    fixed_seconds: float = 4.0
    alpha: int = 0x30
    area: float = 1.0


def ass_time(seconds: float) -> str:
    centis = max(0, round(seconds * 100))
    hours, rest = divmod(centis, 360_000)
    minutes, rest = divmod(rest, 6000)
    secs, centis = divmod(rest, 100)
    return f"{hours}:{minutes:02d}:{secs:02d}.{centis:02d}"


def ass_color(rgb: int) -> str:
    r, g, b = (rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF
    return f"&H{b:02X}{g:02X}{r:02X}"


def ass_text(content: str) -> str:
    text = content.replace("\\", "\\\\").replace("{", "\\{").replace("}", "\\}")
    return text.replace("\r", "").replace("\n", "\\N")


def text_width(content: str, size: float) -> float:
    return sum(size if ord(ch) > 0x7F else size / 2 for ch in content)


class _Lanes:
    """Row allocation: a row is free once the previous item no longer collides."""

    def __init__(self, rows: int) -> None:
        self.free_at = [0.0] * max(1, rows)

    def take(self, start: float, busy_until: float) -> int | None:
        for row, free in enumerate(self.free_at):
            if free <= start:
                self.free_at[row] = busy_until
                return row
        return None


def _header(style: AssStyle) -> list[str]:
    size = round(25 * style.scale)
    return [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {style.width}",
        f"PlayResY: {style.height}",
        "WrapStyle: 2",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, "
        "BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, "
        "BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        f"Style: Danmaku,{style.font},{size},&H{style.alpha:02X}FFFFFF,&H{style.alpha:02X}FFFFFF,"
        f"&H{style.alpha:02X}000000,&H{style.alpha:02X}000000,0,0,0,0,100,100,0,0,1,1.5,0,"
        "7,0,0,0,1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]


def to_ass(items: Sequence[Danmaku], style: AssStyle | None = None) -> str:
    """Render danmaku as an ASS script (F-DM-5).

    Items are laid out in time order on separate scroll, top and bottom lanes sized from
    `style`; an item that finds no free row is dropped, as are modes other than scroll,
    top and bottom (F-DM-6). Default white colour and default size emit no override tags.
    """
    style = style or AssStyle()
    row_height = round(25 * style.scale) + 4
    rows = int(style.height * style.area) // row_height
    scroll, top, bottom = _Lanes(rows), _Lanes(rows), _Lanes(rows)
    lines = _header(style)
    for dm in sorted(items, key=lambda d: (d.progress_ms, d.dmid)):
        size = dm.fontsize * style.scale
        start = dm.progress_ms / 1000
        width = text_width(dm.content, size)
        color = "" if dm.color == 0xFFFFFF else f"\\c{ass_color(dm.color)}"
        if dm.mode in SCROLL_MODES:
            end = start + style.scroll_seconds
            enter = start + style.scroll_seconds * width / (style.width + width)
            row = scroll.take(start, enter)
            if row is None:
                continue
            y = row * row_height
            tags = f"\\move({style.width},{y},{-round(width)},{y})"
        elif dm.mode in (TOP_MODE, BOTTOM_MODE):
            end = start + style.fixed_seconds
            row = (top if dm.mode == TOP_MODE else bottom).take(start, end)
            if row is None:
                continue
            y = row * row_height
            if dm.mode == BOTTOM_MODE:
                y = style.height - row_height - y
            tags = f"\\an8\\pos({style.width // 2},{y})"
        else:
            continue
        if abs(size - 25 * style.scale) > 0.5:
            tags += f"\\fs{round(size)}"
        text = "{" + tags + color + "}" + ass_text(dm.content)
        lines.append(f"Dialogue: 0,{ass_time(start)},{ass_time(end)},Danmaku,,0,0,0,,{text}")
    return "\n".join(lines) + "\n"
