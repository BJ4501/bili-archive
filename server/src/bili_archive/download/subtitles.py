"""CC subtitles (F-DL-7): raw BCC JSON plus a WebVTT conversion."""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from typing import Any

import httpx

from ..archive.metadata import https
from ..archive.storage import Storage
from ..bili.client import BiliClient
from ..bili.errors import BiliApiError, TransportError
from ..bili.playurl import player_info

log = logging.getLogger(__name__)

LANG_UNSAFE = re.compile(r"[^A-Za-z0-9_-]")


def vtt_timestamp(seconds: float) -> str:
    millis = max(0, round(seconds * 1000))
    hours, rest = divmod(millis, 3_600_000)
    minutes, rest = divmod(rest, 60_000)
    secs, millis = divmod(rest, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}.{millis:03d}"


def _cue_text(content: str) -> str:
    text = content.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return "\n".join(line for line in text.splitlines() if line.strip()) or " "


def bcc_to_vtt(bcc: dict[str, Any]) -> str:
    lines = ["WEBVTT", ""]
    for n, cue in enumerate(bcc.get("body") or [], start=1):
        start, end = float(cue.get("from") or 0), float(cue.get("to") or 0)
        lines += [str(n), f"{vtt_timestamp(start)} --> {vtt_timestamp(end)}"]
        lines += [_cue_text(str(cue.get("content") or "")), ""]
    return "\n".join(lines)


def safe_lang(lang: str) -> str:
    return LANG_UNSAFE.sub("_", lang) or "und"


@dataclass(frozen=True)
class SubtitleRef:
    lang: str
    url: str


def subtitle_refs(info: dict[str, Any]) -> list[SubtitleRef]:
    subtitles = (info.get("subtitle") or {}).get("subtitles") or []
    return [
        SubtitleRef(safe_lang(str(s.get("lan") or "")), https(str(s["subtitle_url"])))
        for s in subtitles
        if s.get("subtitle_url")
    ]


class SubtitleFetcher:
    def __init__(self, client: BiliClient, storage: Storage) -> None:
        self.client = client
        self.storage = storage

    async def fetch(self, aid: int, bvid: str, cid: int, priority: int) -> list[str]:
        """Returns the languages saved; failures are logged and retried on the next download."""
        try:
            refs = subtitle_refs(await player_info(self.client, aid, cid, priority))
        except (BiliApiError, TransportError) as exc:
            log.info("subtitles for %s/%s unavailable: %s", bvid, cid, exc)
            return []
        saved = []
        for ref in refs:
            bcc_path = self.storage.subtitle_path(bvid, cid, ref.lang, "bcc.json")
            if bcc_path.exists():
                saved.append(ref.lang)
                continue
            try:
                raw, bcc = await self._download(ref.url)
            except (httpx.HTTPError, ValueError, TransportError) as exc:
                log.info("subtitle %s for %s/%s failed: %s", ref.lang, bvid, cid, exc)
                continue
            vtt_path = self.storage.subtitle_path(bvid, cid, ref.lang, "vtt")
            await self.storage.write_bytes(vtt_path, bcc_to_vtt(bcc).encode())
            await self.storage.write_bytes(bcc_path, raw)
            saved.append(ref.lang)
        return saved

    async def _download(self, url: str) -> tuple[bytes, dict[str, Any]]:
        response = await self.client.cdn.get(url)
        if response.status_code != 200:
            raise TransportError(f"subtitle HTTP {response.status_code}")
        body = json.loads(response.content)
        if not isinstance(body, dict):
            raise ValueError("subtitle is not a JSON object")
        return response.content, body
