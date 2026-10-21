from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import httpx

from ..db.enums import Priority
from . import wbi
from .circuit import CircuitBreaker
from .credential import Credential
from .errors import (
    BiliApiError,
    CircuitOpenError,
    NotLoggedInError,
    RiskControlError,
    TransportError,
)
from .fingerprint import TICKET_KEY_ID, Fingerprint, gen_uuid, ticket_hexsign
from .ratelimit import RateLimiter
from .stats import EndpointStats, Outcome

log = logging.getLogger(__name__)

API = "https://api.bilibili.com"
PASSPORT = "https://passport.bilibili.com"
WWW = "https://www.bilibili.com"
REFERER = "https://www.bilibili.com/"
DEFAULT_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/156.0.0.0 Safari/537.36"
)
SPI_URL = f"{API}/x/frontend/finger/spi"
TICKET_URL = f"{API}/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket"
NAV_URL = f"{API}/x/web-interface/nav"

RISK_CODES = frozenset({-412, -352})
NOT_LOGGED_IN = -101
WBI_SIGN_ERROR_CODES = frozenset({-403})
TICKET_RETRY_AFTER = 600.0

FingerprintHook = Callable[[Fingerprint], Awaitable[None]]
CircuitHook = Callable[[dict[str, Any]], Awaitable[None]]


@dataclass
class BiliResponse:
    http: httpx.Response
    payload: dict[str, Any] | None

    @property
    def code(self) -> int | None:
        return None if self.payload is None else self.payload.get("code")

    @property
    def data(self) -> Any:
        return None if self.payload is None else self.payload.get("data")


def endpoint_of(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.netloc}{parts.path}"


def risk_reason(response: httpx.Response, payload: dict[str, Any] | None) -> str | None:
    if response.status_code == 412:
        return "http 412"
    if payload is None:
        return None
    code = payload.get("code")
    if code in RISK_CODES:
        return f"code {code}"
    data = payload.get("data")
    if isinstance(data, dict) and data.get("v_voucher"):
        return "captcha"
    return None


def _json_or_none(response: httpx.Response) -> dict[str, Any] | None:
    if "json" not in response.headers.get("content-type", ""):
        return None
    try:
        body = response.json()
    except ValueError:
        return None
    return body if isinstance(body, dict) else None


class BiliClient:
    """Bilibili API adapter (F-DL-10): every API call goes through the shared token bucket and
    circuit breaker, carries the account's fixed UA + Referer, and is counted per endpoint.
    CDN downloads use `cdn`, which bypasses both (F-JOB-4)."""

    def __init__(
        self,
        *,
        rate: float = 0.5,
        quotas: Mapping[int, float] | None = None,
        breaker: CircuitBreaker | None = None,
        tz: str = "Asia/Shanghai",
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = 20.0,
    ) -> None:
        self.limiter = RateLimiter(rate, quotas=quotas)
        self.breaker = breaker or CircuitBreaker()
        self.stats = EndpointStats()
        self.tz = ZoneInfo(tz)
        self._http = httpx.AsyncClient(transport=transport, timeout=timeout)
        self.cdn = httpx.AsyncClient(
            transport=transport,
            timeout=httpx.Timeout(timeout, read=60.0),
            follow_redirects=True,
            headers={"User-Agent": DEFAULT_UA, "Referer": REFERER},
        )
        self.ua = DEFAULT_UA
        self.fingerprint = Fingerprint()
        self.credential: Credential | None = None
        self.wbi_keys: wbi.WbiKeys | None = None
        self.on_fingerprint_change: FingerprintHook | None = None
        self.on_circuit_change: CircuitHook | None = None
        self._ready_lock = asyncio.Lock()
        self._wbi_lock = asyncio.Lock()
        self._ticket_retry_at = 0.0

    async def aclose(self) -> None:
        await self._http.aclose()
        await self.cdn.aclose()

    def use(self, ua: str, fingerprint: Fingerprint, credential: Credential | None) -> None:
        self.ua = ua
        self.fingerprint = fingerprint
        self.credential = credential
        self.cdn.headers["User-Agent"] = ua
        self._ticket_retry_at = 0.0

    def set_credential(self, credential: Credential | None) -> None:
        self.credential = credential

    def today(self) -> date:
        return datetime.now(self.tz).date()

    def cookie_header(self) -> str:
        cookies = self.fingerprint.cookies()
        if self.credential:
            cookies.update(self.credential.cookies)
        return "; ".join(f"{k}={v}" for k, v in cookies.items())

    def _headers(self, method: str, extra: Mapping[str, str] | None) -> dict[str, str]:
        headers = {"User-Agent": self.ua, "Referer": REFERER}
        if method != "GET":
            headers["Origin"] = WWW.rstrip("/")
        if cookie := self.cookie_header():
            headers["Cookie"] = cookie
        return headers | dict(extra or {})

    async def send(
        self,
        method: str,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        data: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
        priority: int = Priority.REFRESH,
        endpoint: str | None = None,
    ) -> BiliResponse:
        """One rate-limited, breaker-guarded request; no fingerprint/WBI/code handling."""
        endpoint = endpoint or endpoint_of(url)
        self.breaker.raise_if_paused()
        await self.limiter.acquire(priority)
        probe = self.breaker.check()
        try:
            response = await self._http.request(
                method, url, params=params, data=data, headers=self._headers(method, headers)
            )
        except httpx.HTTPError as exc:
            self.breaker.release(probe)
            self.stats.record(endpoint, Outcome.HTTP_ERROR)
            raise TransportError(f"{endpoint}: {type(exc).__name__}") from exc
        except BaseException:
            self.breaker.release(probe)
            raise
        finally:
            self._http.cookies.clear()
        payload = _json_or_none(response)
        if reason := risk_reason(response, payload):
            self.stats.record(endpoint, Outcome.RISK, payload and payload.get("code"))
            if self.breaker.trip(reason):
                log.warning("circuit opened by %s on %s", reason, endpoint)
                await self._circuit_changed()
            raise RiskControlError(endpoint, reason)
        if response.status_code >= 400:
            self.breaker.release(probe)
            self.stats.record(endpoint, Outcome.HTTP_ERROR, response.status_code)
            raise TransportError(f"{endpoint}: HTTP {response.status_code}")
        code = payload.get("code") if payload else None
        self.stats.record(endpoint, Outcome.OK if code in (0, None) else Outcome.API_ERROR, code)
        if self.breaker.record_success(probe):
            log.info("circuit closed after successful probes")
            await self._circuit_changed()
        return BiliResponse(response, payload)

    async def _circuit_changed(self) -> None:
        if self.on_circuit_change:
            await self.on_circuit_change(self.breaker.snapshot())

    async def call(
        self,
        method: str,
        url: str,
        *,
        params: Mapping[str, Any] | None = None,
        data: Mapping[str, Any] | None = None,
        priority: int = Priority.REFRESH,
        endpoint: str | None = None,
        signed: bool = False,
        check: bool = True,
    ) -> BiliResponse:
        """API call: ensures spi activation first (F-AUTH-7), WBI-signs when asked (F-AUTH-6)
        and raises BiliApiError on non-zero codes when `check`."""
        await self.ensure_ready(priority)
        endpoint = endpoint or endpoint_of(url)
        response = await self._call_once(method, url, params, data, priority, endpoint, signed)
        if signed and response.code in WBI_SIGN_ERROR_CODES:
            log.info("wbi sign rejected on %s, refreshing keys", endpoint)
            await self.refresh_wbi_keys(priority, force=True)
            response = await self._call_once(method, url, params, data, priority, endpoint, True)
        if check:
            raise_for_code(endpoint, response)
        return response

    async def _call_once(
        self,
        method: str,
        url: str,
        params: Mapping[str, Any] | None,
        data: Mapping[str, Any] | None,
        priority: int,
        endpoint: str,
        signed: bool,
    ) -> BiliResponse:
        if signed:
            keys = await self.refresh_wbi_keys(priority)
            params = wbi.sign(params or {}, keys.mixin_key)
        return await self.send(
            method, url, params=params, data=data, priority=priority, endpoint=endpoint
        )

    async def get(self, url: str, **kwargs: Any) -> Any:
        return (await self.call("GET", url, **kwargs)).data

    async def post(self, url: str, **kwargs: Any) -> Any:
        return (await self.call("POST", url, **kwargs)).data

    async def ensure_ready(self, priority: int = Priority.RESCUE) -> None:
        if self.fingerprint.activated and not self._ticket_due():
            return
        async with self._ready_lock:
            if not self.fingerprint.activated:
                await self._activate(priority)
            if self._ticket_due():
                await self._refresh_ticket(priority)

    def _ticket_due(self) -> bool:
        now = time.time()
        return now >= self._ticket_retry_at and self.fingerprint.ticket_due(now)

    async def _activate(self, priority: int) -> None:
        response = await self.send("GET", SPI_URL, priority=priority)
        raise_for_code(endpoint_of(SPI_URL), response)
        data = response.data or {}
        if not data.get("b_3") or not data.get("b_4"):
            raise BiliApiError(endpoint_of(SPI_URL), -1, "spi returned no buvid")
        b_nut = response.http.cookies.get("b_nut") or str(int(time.time()))
        self.fingerprint = Fingerprint(
            buvid3=data["b_3"], buvid4=data["b_4"], b_nut=b_nut, uuid=gen_uuid()
        )
        log.info("device fingerprint activated")
        await self._fingerprint_changed()

    async def _refresh_ticket(self, priority: int) -> None:
        ts = int(time.time())
        params = {
            "key_id": TICKET_KEY_ID,
            "hexsign": ticket_hexsign(ts),
            "context[ts]": ts,
            "csrf": self.credential.csrf if self.credential else "",
        }
        try:
            response = await self.send("POST", TICKET_URL, params=params, priority=priority)
            raise_for_code(endpoint_of(TICKET_URL), response)
            data = response.data or {}
            self.fingerprint = self.fingerprint.with_ticket(
                data["ticket"], int(data["created_at"]) + int(data["ttl"])
            )
        except (BiliApiError, TransportError, KeyError, TypeError, ValueError) as exc:
            self._ticket_retry_at = time.time() + TICKET_RETRY_AFTER
            log.warning("bili_ticket refresh failed: %s", exc)
            return
        self._absorb_wbi_from_ticket(data)
        await self._fingerprint_changed()

    def _absorb_wbi_from_ticket(self, data: Mapping[str, Any]) -> None:
        nav = data.get("nav") or {}
        if nav.get("img") and nav.get("sub"):
            self.wbi_keys = wbi.WbiKeys(
                wbi.key_from_url(nav["img"]), wbi.key_from_url(nav["sub"]), self.today()
            )

    async def _fingerprint_changed(self) -> None:
        if self.on_fingerprint_change:
            await self.on_fingerprint_change(self.fingerprint)

    async def nav(self, priority: int = Priority.RESCUE) -> dict[str, Any]:
        """`nav` data; code -101 (logged out) is not an error and still carries wbi_img."""
        await self.ensure_ready(priority)
        response = await self.send("GET", NAV_URL, priority=priority)
        if response.code not in (0, NOT_LOGGED_IN):
            raise_for_code(endpoint_of(NAV_URL), response)
        data = response.data or {}
        if data.get("wbi_img"):
            self.wbi_keys = wbi.keys_from_nav(data, self.today())
        return data

    async def refresh_wbi_keys(
        self, priority: int = Priority.RESCUE, *, force: bool = False
    ) -> wbi.WbiKeys:
        async with self._wbi_lock:
            keys = self.wbi_keys
            if force or keys is None or keys.day != self.today():
                await self.nav(priority)
            if self.wbi_keys is None:
                raise BiliApiError(endpoint_of(NAV_URL), -1, "nav returned no wbi keys")
            return self.wbi_keys


def raise_for_code(endpoint: str, response: BiliResponse) -> None:
    code = response.code
    if code in (0, None):
        return
    message = str((response.payload or {}).get("message", ""))
    if code == NOT_LOGGED_IN:
        raise NotLoggedInError(endpoint, code, message)
    raise BiliApiError(endpoint, code, message)


__all__ = ["DEFAULT_UA", "BiliClient", "BiliResponse", "CircuitOpenError", "raise_for_code"]
