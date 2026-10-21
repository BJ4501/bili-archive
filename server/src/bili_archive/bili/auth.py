from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from ..db.enums import Priority
from .client import PASSPORT, WWW, BiliClient, endpoint_of, raise_for_code
from .credential import Credential, cookies_from_url, filter_auth_cookies
from .errors import BiliApiError, BiliError

log = logging.getLogger(__name__)

QR_GENERATE_URL = f"{PASSPORT}/x/passport-login/web/qrcode/generate"
QR_POLL_URL = f"{PASSPORT}/x/passport-login/web/qrcode/poll"
COOKIE_INFO_URL = f"{PASSPORT}/x/passport-login/web/cookie/info"
COOKIE_REFRESH_URL = f"{PASSPORT}/x/passport-login/web/cookie/refresh"
CONFIRM_REFRESH_URL = f"{PASSPORT}/x/passport-login/web/confirm/refresh"
CORRESPOND_URL = f"{WWW}/correspond/1/{{path}}"
CORRESPOND_ENDPOINT = "www.bilibili.com/correspond/1"
QR_TTL_SECONDS = 180

CORRESPOND_PUBLIC_KEY = b"""-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDLgd2OAkcGVtoE3ThUREbio0Eg
Uc/prcajMKXvkCKFCWhJYJcLkcM2DKKcSeFpD/j6Boy538YXnR6VhcuUJOhH2x71
nzPjfdTcqMz7djHum0qSZA0AyCBDABUqCrfNgCiJ00Ra7GmRj+YCK1NJEuewlb40
JNrRuoEUXpabUzGB8QIDAQAB
-----END PUBLIC KEY-----"""
_REFRESH_CSRF_RE = re.compile(r'<div\s+id="1-name"\s*>\s*([^<\s]+)\s*</div>')


class QrState(StrEnum):
    WAITING = "waiting"
    SCANNED = "scanned"
    EXPIRED = "expired"
    SUCCESS = "success"


QR_STATES = {
    0: QrState.SUCCESS,
    86101: QrState.WAITING,
    86090: QrState.SCANNED,
    86038: QrState.EXPIRED,
}


@dataclass(frozen=True)
class QrTicket:
    key: str
    url: str


@dataclass(frozen=True)
class QrResult:
    state: QrState
    message: str = ""
    credential: Credential | None = None


class RefreshError(Exception):
    pass


async def qr_generate(client: BiliClient) -> QrTicket:
    data = await client.get(QR_GENERATE_URL, priority=Priority.RESCUE)
    return QrTicket(key=data["qrcode_key"], url=data["url"])


async def qr_poll(client: BiliClient, key: str) -> QrResult:
    """F-AUTH-1: on success the session cookies come from Set-Cookie (or the cross-domain url)."""
    response = await client.call(
        "GET", QR_POLL_URL, params={"qrcode_key": key}, priority=Priority.RESCUE
    )
    data: dict[str, Any] = response.data or {}
    code = int(data.get("code", -1))
    state = QR_STATES.get(code)
    if state is None:
        raise BiliApiError(endpoint_of(QR_POLL_URL), code, data.get("message", ""))
    if state is not QrState.SUCCESS:
        return QrResult(state, data.get("message", ""))
    cookies = cookies_from_url(data.get("url", ""))
    cookies.update(filter_auth_cookies(dict(response.http.cookies.items())))
    if not cookies.get("SESSDATA") or not cookies.get("bili_jct"):
        raise BiliApiError(endpoint_of(QR_POLL_URL), 0, "login succeeded without session cookies")
    return QrResult(state, "", Credential(cookies, data.get("refresh_token") or None))


async def login_info(client: BiliClient) -> dict[str, Any]:
    """F-AUTH-3: {'is_login': bool, 'mid': int|None, 'uname': str, 'vip': int}."""
    data = await client.nav()
    is_login = bool(data.get("isLogin"))
    return {
        "is_login": is_login,
        "mid": int(data["mid"]) if is_login and data.get("mid") else None,
        "uname": data.get("uname", "") if is_login else "",
        "vip": int(data.get("vipStatus") or 0) if is_login else 0,
    }


async def cookie_info(client: BiliClient) -> tuple[bool, int]:
    csrf = client.credential.csrf if client.credential else ""
    data = await client.get(COOKIE_INFO_URL, params={"csrf": csrf}, priority=Priority.RESCUE)
    return bool(data.get("refresh")), int(data.get("timestamp") or time.time() * 1000)


def correspond_path(timestamp_ms: int, public_key_pem: bytes = CORRESPOND_PUBLIC_KEY) -> str:
    key = serialization.load_pem_public_key(public_key_pem)
    if not isinstance(key, rsa.RSAPublicKey):
        raise TypeError("correspond key must be RSA")
    oaep = padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None)
    return key.encrypt(f"refresh_{timestamp_ms}".encode(), oaep).hex()


def parse_refresh_csrf(html: str) -> str:
    match = _REFRESH_CSRF_RE.search(html)
    if not match:
        raise RefreshError("refresh_csrf not found in correspond page")
    return match.group(1)


async def fetch_refresh_csrf(client: BiliClient, timestamp_ms: int) -> str:
    await client.ensure_ready(Priority.RESCUE)
    url = CORRESPOND_URL.format(path=correspond_path(timestamp_ms))
    response = await client.send("GET", url, priority=Priority.RESCUE, endpoint=CORRESPOND_ENDPOINT)
    return parse_refresh_csrf(response.http.text)


async def refresh_cookie(client: BiliClient, credential: Credential) -> Credential:
    """F-AUTH-4: Web flow — correspond path → refresh_csrf → refresh → confirm."""
    if not credential.refresh_token:
        raise RefreshError("no refresh_token; automatic refresh disabled")
    _, timestamp = await cookie_info(client)
    refresh_csrf = await fetch_refresh_csrf(client, timestamp)
    response = await client.call(
        "POST",
        COOKIE_REFRESH_URL,
        data={
            "csrf": credential.csrf,
            "refresh_csrf": refresh_csrf,
            "source": "main_web",
            "refresh_token": credential.refresh_token,
        },
        priority=Priority.RESCUE,
        check=False,
    )
    try:
        raise_for_code(endpoint_of(COOKIE_REFRESH_URL), response)
    except BiliApiError as exc:
        raise RefreshError(f"cookie refresh rejected: code {exc.code}") from exc
    new_token = (response.data or {}).get("refresh_token")
    cookies = filter_auth_cookies(dict(response.http.cookies.items()))
    if not new_token or "SESSDATA" not in cookies or "bili_jct" not in cookies:
        raise RefreshError("cookie refresh returned no new session")
    refreshed = Credential({**credential.cookies, **cookies}, new_token)
    await confirm_refresh(client, refreshed, credential.refresh_token)
    return refreshed


async def confirm_refresh(client: BiliClient, refreshed: Credential, old_token: str) -> None:
    client.set_credential(refreshed)
    try:
        await client.post(
            CONFIRM_REFRESH_URL,
            data={"csrf": refreshed.csrf, "refresh_token": old_token},
            priority=Priority.RESCUE,
        )
    except BiliError as exc:
        log.warning("confirm refresh failed (new session kept): %s", exc)
