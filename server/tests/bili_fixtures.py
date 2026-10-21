from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import httpx
import respx

from bili_archive.bili.auth import (
    CONFIRM_REFRESH_URL,
    COOKIE_INFO_URL,
    COOKIE_REFRESH_URL,
    QR_GENERATE_URL,
    QR_POLL_URL,
)
from bili_archive.bili.client import NAV_URL, SPI_URL, TICKET_URL

RAW_DIR = Path(__file__).parent / "fixtures" / "bili"
IMG_KEY = "7cd084941338484aae1ad9425b84077c"
SUB_KEY = "4932caff0ff746eab6f01bf08b70ac45"
BUVID3 = "F3E224A3-1A9B-4C1D-9E2F-000000000000infoc"
BUVID4 = "D0CFD182-C5F0-4B6A-8E1D-000000000000-024102023-abc=="
SESSDATA = "abcd1234%2C1792554570%2Cef01*a1CjAAAA"
BILI_JCT = "0123456789abcdef0123456789abcdef"
MID = 123456789
QR_KEY = "8f3c2b1a0d9e8f7a6b5c4d3e2f1a0b9c"
OLD_REFRESH = "old-refresh-token-0000"
NEW_REFRESH = "new-refresh-token-1111"


def envelope(data: Any = None, code: int = 0, message: str = "0") -> dict[str, Any]:
    return {"code": code, "message": message, "ttl": 1, "data": data}


def wbi_img(img: str = IMG_KEY, sub: str = SUB_KEY) -> dict[str, str]:
    return {
        "img_url": f"https://i0.hdslb.com/bfs/wbi/{img}.png",
        "sub_url": f"https://i0.hdslb.com/bfs/wbi/{sub}.png",
    }


def nav_logged_out(**keys: str) -> dict[str, Any]:
    return envelope({"isLogin": False, "wbi_img": wbi_img(**keys)}, -101, "账号未登录")


def nav_logged_in(mid: int = MID, uname: str = "tester") -> dict[str, Any]:
    return envelope(
        {"isLogin": True, "mid": mid, "uname": uname, "vipStatus": 1, "wbi_img": wbi_img()}
    )


def spi_response() -> httpx.Response:
    return httpx.Response(
        200,
        json=envelope({"b_3": BUVID3, "b_4": BUVID4}),
        headers={"set-cookie": "b_nut=1792554570; Path=/; Domain=bilibili.com"},
    )


def ticket_response() -> httpx.Response:
    body = json.loads((RAW_DIR / "ticket.json").read_text())
    body["data"]["created_at"] = int(time.time())
    return httpx.Response(200, json=body)


def session_cookies(sessdata: str = SESSDATA, jct: str = BILI_JCT) -> list[tuple[str, str]]:
    domain = "; Path=/; Domain=bilibili.com; HttpOnly"
    return [
        ("set-cookie", f"SESSDATA={sessdata}{domain}"),
        ("set-cookie", f"bili_jct={jct}; Path=/; Domain=bilibili.com"),
        ("set-cookie", f"DedeUserID={MID}; Path=/; Domain=bilibili.com"),
        ("set-cookie", "DedeUserID__ckMd5=deadbeef; Path=/; Domain=bilibili.com"),
        ("set-cookie", "sid=abc123; Path=/; Domain=bilibili.com"),
    ]


def qr_poll_response(code: int, message: str = "") -> httpx.Response:
    if code != 0:
        data = {"url": "", "refresh_token": "", "timestamp": 0, "code": code, "message": message}
        return httpx.Response(200, json=envelope(data))
    url = (
        "https://passport.biligame.com/x/passport-login/web/crossDomain?"
        f"DedeUserID={MID}&DedeUserID__ckMd5=deadbeef&Expires=1807000000"
        f"&SESSDATA={SESSDATA}&bili_jct={BILI_JCT}&gourl=https%3A%2F%2Fwww.bilibili.com"
    )
    data = {"url": url, "refresh_token": OLD_REFRESH, "timestamp": 1, "code": 0, "message": ""}
    return httpx.Response(200, json=envelope(data), headers=session_cookies())


def install_defaults(mock: respx.MockRouter) -> None:
    mock.get(SPI_URL, name="spi").mock(side_effect=lambda _: spi_response())
    mock.post(TICKET_URL, name="ticket").mock(side_effect=lambda _: ticket_response())
    mock.get(NAV_URL, name="nav").mock(return_value=httpx.Response(200, json=nav_logged_out()))


def install_login(mock: respx.MockRouter) -> None:
    gen = {"url": f"https://account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key={QR_KEY}"}
    mock.get(QR_GENERATE_URL, name="qr_generate").mock(
        return_value=httpx.Response(200, json=envelope(gen | {"qrcode_key": QR_KEY}))
    )
    mock.get(QR_POLL_URL, name="qr_poll")


def install_refresh(mock: respx.MockRouter, *, refresh: bool = True) -> None:
    mock.get(COOKIE_INFO_URL, name="cookie_info").mock(
        return_value=httpx.Response(
            200, json=envelope({"refresh": refresh, "timestamp": 1792554570123})
        )
    )
    mock.get(url__startswith="https://www.bilibili.com/correspond/1/", name="correspond").mock(
        return_value=httpx.Response(
            200,
            text='<html><div id="1-name">fresh-csrf-token</div></html>',
            headers={"content-type": "text/html"},
        )
    )
    mock.post(COOKIE_REFRESH_URL, name="cookie_refresh").mock(
        return_value=httpx.Response(
            200,
            json=envelope({"status": 0, "message": "", "refresh_token": NEW_REFRESH}),
            headers=session_cookies("newsess%2C1", "fedcba9876543210fedcba9876543210"),
        )
    )
    mock.post(CONFIRM_REFRESH_URL, name="confirm_refresh").mock(
        return_value=httpx.Response(200, json=envelope(None))
    )
