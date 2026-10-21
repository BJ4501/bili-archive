from __future__ import annotations

import hashlib
import time
import urllib.parse
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from typing import Any

MIXIN_KEY_ENC_TAB = (
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
    61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
    36, 20, 34, 44, 52,
)  # fmt: skip
_FILTERED_CHARS = str.maketrans("", "", "!'()*")


@dataclass(frozen=True)
class WbiKeys:
    img_key: str
    sub_key: str
    day: date

    @property
    def mixin_key(self) -> str:
        return mixin_key(self.img_key, self.sub_key)


def mixin_key(img_key: str, sub_key: str) -> str:
    raw = img_key + sub_key
    return "".join(raw[i] for i in MIXIN_KEY_ENC_TAB)[:32]


def key_from_url(url: str) -> str:
    return url.rsplit("/", 1)[-1].split(".", 1)[0]


def keys_from_nav(data: Mapping[str, Any], day: date) -> WbiKeys:
    wbi = data["wbi_img"]
    return WbiKeys(key_from_url(wbi["img_url"]), key_from_url(wbi["sub_url"]), day)


def sign(params: Mapping[str, Any], mixin: str, wts: int | None = None) -> dict[str, str]:
    """F-AUTH-6: add wts and w_rid (bilibili-API-collect docs/misc/sign/wbi.md)."""
    signed = {k: v for k, v in params.items() if k not in ("w_rid", "wts")}
    signed["wts"] = int(time.time()) if wts is None else wts
    cleaned = {k: str(v).translate(_FILTERED_CHARS) for k, v in sorted(signed.items())}
    query = urllib.parse.urlencode(cleaned, quote_via=urllib.parse.quote)
    cleaned["w_rid"] = hashlib.md5((query + mixin).encode()).hexdigest()
    return cleaned
