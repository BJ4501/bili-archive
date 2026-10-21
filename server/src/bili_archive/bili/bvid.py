"""Local BV <-> AV conversion (no API call)."""

from __future__ import annotations

import re

ALPHABET = "FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf"
XOR_CODE = 23442827791579
MASK_CODE = (1 << 51) - 1
MAX_AID = 1 << 51
BASE = 58
BVID_RE = re.compile(r"^BV1[1-9A-HJ-NP-Za-km-z]{9}$")


def is_bvid(value: str) -> bool:
    return bool(BVID_RE.match(value))


def _swap(chars: list[str]) -> None:
    chars[3], chars[9] = chars[9], chars[3]
    chars[4], chars[7] = chars[7], chars[4]


def bv2av(bvid: str) -> int:
    if not is_bvid(bvid):
        raise ValueError(f"invalid bvid: {bvid!r}")
    chars = list(bvid)
    _swap(chars)
    value = 0
    for char in chars[3:]:
        value = value * BASE + ALPHABET.index(char)
    return (value & MASK_CODE) ^ XOR_CODE


def av2bv(aid: int) -> str:
    if not 0 < aid < MAX_AID:
        raise ValueError(f"aid out of range: {aid}")
    chars = list("BV1000000000")
    value = (MAX_AID | aid) ^ XOR_CODE
    for i in range(len(chars) - 1, 2, -1):
        chars[i] = ALPHABET[value % BASE]
        value //= BASE
    _swap(chars)
    return "".join(chars)
