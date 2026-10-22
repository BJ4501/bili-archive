"""Archived CC subtitles as bilibili BCC JSON (F-US-10)."""

from __future__ import annotations

from pathlib import Path

from ..archive.storage import Storage
from ..download.subtitles import safe_lang

BCC_EXT, VTT_EXT = "bcc.json", "vtt"
LAN_DOC = {
    "zh-CN": "中文（中国）",
    "zh-Hans": "中文（简体）",
    "zh-Hant": "中文（繁體）",
    "zh-HK": "中文（香港）",
    "zh-TW": "中文（台湾）",
    "ai-zh": "中文（自动生成）",
    "ai-en": "英语（自动生成）",
    "en": "English",
    "en-US": "English",
    "ja": "日本語",
    "ko": "한국어",
}


def lan_doc(lang: str) -> str:
    return LAN_DOC.get(lang, lang)


def subtitle_langs(storage: Storage, bvid: str, cid: int) -> list[str]:
    folder, prefix = storage.subtitle_dir(bvid), f"{cid}."
    if not folder.is_dir():
        return []
    langs = set()
    for path in folder.iterdir():
        for ext in (BCC_EXT, VTT_EXT):
            suffix = f".{ext}"
            if path.name.startswith(prefix) and path.name.endswith(suffix):
                lang = path.name[len(prefix) : -len(suffix)]
                if lang and lang == safe_lang(lang):
                    langs.add(lang)
    return sorted(langs)


def subtitle_file(storage: Storage, bvid: str, cid: int, lang: str, ext: str) -> Path | None:
    path = storage.subtitle_path(bvid, cid, lang, ext)
    return path if path.is_file() else None
