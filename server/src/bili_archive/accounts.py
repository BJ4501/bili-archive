from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import select, update

from .bili import auth
from .bili.client import DEFAULT_UA, BiliClient
from .bili.credential import Credential, parse_cookie_text
from .bili.errors import BiliError
from .bili.fingerprint import Fingerprint
from .crypto import CredentialCipher, DecryptionError
from .db import Database
from .db.enums import AccountMode, AccountStatus
from .db.models import Account
from .settings_store import get_value, put_value

log = logging.getLogger(__name__)

CIRCUIT_KEY = "bili.circuit"
ALT_MODE_NOTICE = "小号模式只能拉取公开收藏夹：需要主号把目标收藏夹设为公开"
NO_REFRESH_TOKEN_NOTICE = "未提供 refresh_token，已禁用自动刷新；Cookie 过期后需要重新导入或扫码"
RELOGIN_NOTICE = "Cookie 自动刷新失败，请重新扫码登录"


class UnknownQrKeyError(KeyError):
    pass


@dataclass
class PendingQr:
    account_id: int
    created_at: float


@dataclass
class AccountRuntime:
    uname: str = ""
    vip: int = 0
    last_check_at: float | None = None
    last_check_error: str = ""
    refresh_error: str = ""
    warnings: list[str] = field(default_factory=list)


def _aad(account_id: int, purpose: str) -> bytes:
    return f"account:{account_id}:{purpose}".encode()


class AccountService:
    """Single active bilibili account with main/alt modes (F-AUTH-1~5, F-AUTH-8)."""

    def __init__(self, db: Database, cipher: CredentialCipher, client: BiliClient) -> None:
        self.db = db
        self.cipher = cipher
        self.client = client
        self.runtime = AccountRuntime()
        self._account_id: int | None = None
        self._pending_qr: dict[str, PendingQr] = {}
        self._lock = asyncio.Lock()
        self._refresh_lock = asyncio.Lock()
        client.on_fingerprint_change = self._save_fingerprint
        client.on_circuit_change = self._save_circuit

    async def start(self) -> None:
        async with self.db.write() as session:
            account = await session.scalar(select(Account).where(Account.is_current.is_(True)))
            if account is None:
                account = Account(mode=AccountMode.MAIN, ua=DEFAULT_UA, is_current=True)
                session.add(account)
                await session.flush()
            circuit = await get_value(session, CIRCUIT_KEY)
        if circuit:
            self.client.breaker.restore(circuit)
        self._load(account)

    async def current(self) -> Account:
        async with self.db.read() as session:
            account = await session.get(Account, self._account_id)
        if account is None:
            raise RuntimeError("account service not started")
        return account

    @property
    def logged_in(self) -> bool:
        return self.client.credential is not None

    def _decrypt(self, blob: bytes | None, account_id: int, purpose: str) -> str | None:
        if blob is None:
            return None
        try:
            return self.cipher.decrypt_str(blob, _aad(account_id, purpose))
        except DecryptionError:
            log.error("cannot decrypt account %s %s; APP_SECRET_KEY changed?", account_id, purpose)
            return None

    def _load(self, account: Account) -> None:
        self._account_id = account.id
        fp_raw = self._decrypt(account.fingerprint_enc, account.id, "fingerprint")
        fingerprint = Fingerprint.from_json(fp_raw) if fp_raw else Fingerprint()
        credential = None
        if account.status is AccountStatus.ACTIVE:
            cookies = self._decrypt(account.cookie_enc, account.id, "cookie")
            token = self._decrypt(account.refresh_token_enc, account.id, "refresh_token")
            credential = Credential.from_stored(cookies, token) if cookies else None
        self.client.use(account.ua, fingerprint, credential)
        self.runtime = AccountRuntime()

    async def _save_fingerprint(self, fingerprint: Fingerprint) -> None:
        account_id = self._account_id
        if account_id is None:
            return
        blob = self._encrypt(fingerprint.to_json(), account_id, "fingerprint")
        async with self.db.write() as session:
            await session.execute(
                update(Account).where(Account.id == account_id).values(fingerprint_enc=blob)
            )

    async def _save_circuit(self, snapshot: dict[str, Any]) -> None:
        async with self.db.write() as session:
            await put_value(session, CIRCUIT_KEY, snapshot)

    def _encrypt(self, value: str | None, account_id: int, purpose: str) -> bytes | None:
        return None if value is None else self.cipher.encrypt(value, _aad(account_id, purpose))

    async def _save_credential(self, account_id: int, credential: Credential) -> None:
        token = credential.refresh_token
        values: dict[str, Any] = {
            "cookie_enc": self._encrypt(credential.cookies_json(), account_id, "cookie"),
            "refresh_token_enc": self._encrypt(token, account_id, "refresh_token"),
            "status": AccountStatus.ACTIVE,
        }
        if credential.mid is not None:
            values["mid"] = credential.mid
        async with self.db.write() as session:
            account = await session.get(Account, account_id)
            if account is None:
                raise RuntimeError(f"account {account_id} vanished")
            for key, value in values.items():
                setattr(account, key, value)
            if account.mode is AccountMode.MAIN and account.mid is not None:
                account.target_mid = account.mid
        if account_id == self._account_id:
            self.client.set_credential(credential)

    async def _set_status(self, status: AccountStatus) -> None:
        async with self.db.write() as session:
            await session.execute(
                update(Account).where(Account.id == self._account_id).values(status=status)
            )
        if status is not AccountStatus.ACTIVE:
            self.client.set_credential(None)

    async def switch_mode(self, mode: AccountMode, target_mid: int | None = None) -> Account:
        """F-AUTH-8: each mode keeps its own account row; exactly one is current."""
        async with self._lock, self.db.write() as session:
            await session.execute(update(Account).values(is_current=False))
            account = await session.scalar(
                select(Account).where(Account.mode == mode).order_by(Account.id).limit(1)
            )
            if account is None:
                account = Account(mode=mode, ua=DEFAULT_UA)
                session.add(account)
            account.is_current = True
            if mode is AccountMode.ALT:
                if target_mid is not None:
                    account.target_mid = target_mid
            else:
                account.target_mid = account.mid
            await session.flush()
            self._load(account)
            return account

    async def start_qr(self) -> auth.QrTicket:
        ticket = await auth.qr_generate(self.client)
        now = time.time()
        self._pending_qr = {
            k: v for k, v in self._pending_qr.items() if now - v.created_at < auth.QR_TTL_SECONDS
        }
        self._pending_qr[ticket.key] = PendingQr(self._account_id or 0, now)
        return ticket

    async def poll_qr(self, key: str) -> auth.QrResult:
        pending = self._pending_qr.get(key)
        if pending is None:
            raise UnknownQrKeyError(key)
        result = await auth.qr_poll(self.client, key)
        if result.state in (auth.QrState.SUCCESS, auth.QrState.EXPIRED):
            self._pending_qr.pop(key, None)
        if result.credential is not None:
            await self._save_credential(pending.account_id, result.credential)
            log.info("qr login succeeded for account %s", pending.account_id)
            if pending.account_id == self._account_id:
                await self.check_login()
        return result

    async def import_cookies(self, text: str, refresh_token: str | None = None) -> list[str]:
        """F-AUTH-2: returns warnings (e.g. auto refresh disabled, verification failed)."""
        credential = Credential(parse_cookie_text(text), (refresh_token or "").strip() or None)
        account_id = self._account_id
        if account_id is None:
            raise RuntimeError("account service not started")
        await self._save_credential(account_id, credential)
        warnings = [] if credential.refresh_token else [NO_REFRESH_TOKEN_NOTICE]
        if not await self.check_login() or self.runtime.last_check_error:
            warnings.append(self.runtime.last_check_error or "Cookie 无效或已过期")
        self.runtime.warnings = warnings
        return warnings

    async def check_login(self) -> bool:
        """F-AUTH-3: verify via nav; marks the account expired when bilibili says logged out."""
        if self.client.credential is None:
            return False
        self.runtime.last_check_at = time.time()
        try:
            info = await auth.login_info(self.client)
        except BiliError as exc:
            self.runtime.last_check_error = str(exc)
            log.warning("login check failed: %s", exc)
            return True
        self.runtime.last_check_error = ""
        if not info["is_login"]:
            self.runtime.last_check_error = "登录已失效"
            log.warning("bilibili session expired for account %s", self._account_id)
            await self._set_status(AccountStatus.EXPIRED)
            return False
        self.runtime.uname, self.runtime.vip = info["uname"], info["vip"]
        async with self.db.write() as session:
            account = await session.get(Account, self._account_id)
            if account is not None and account.mid != info["mid"]:
                account.mid = info["mid"]
                if account.mode is AccountMode.MAIN:
                    account.target_mid = info["mid"]
        return True

    async def refresh_if_needed(self, force: bool = False) -> bool:
        """F-AUTH-4: returns True when cookies were refreshed."""
        async with self._refresh_lock:
            credential = self.client.credential
            if credential is None or not credential.refresh_token:
                return False
            try:
                needed, _ = await auth.cookie_info(self.client)
                if not (needed or force):
                    return False
                refreshed = await auth.refresh_cookie(self.client, credential)
            except auth.RefreshError as exc:
                self.runtime.refresh_error = f"{RELOGIN_NOTICE}（{exc}）"
                log.warning("cookie refresh failed: %s", exc)
                return False
            except BiliError as exc:
                self.runtime.refresh_error = str(exc)
                log.warning("cookie refresh failed: %s", exc)
                return False
            if self._account_id is not None:
                await self._save_credential(self._account_id, refreshed)
            self.runtime.refresh_error = ""
            log.info("cookie refreshed for account %s", self._account_id)
            return True

    async def status(self) -> dict[str, Any]:
        """Admin view of the current account and client session (F-WEB-6): login state,
        credential refresh capability, last check, fingerprint, WBI key day, circuit and
        rate limit. `notices` collects runtime warnings, the alt-mode and missing
        `refresh_token` hints (F-AUTH-2) and the last refresh error, deduplicated in order."""
        account = await self.current()
        credential = self.client.credential
        fingerprint = self.client.fingerprint
        notices = list(self.runtime.warnings)
        if account.mode is AccountMode.ALT:
            notices.append(ALT_MODE_NOTICE)
        if credential is not None and not credential.refresh_token:
            notices.append(NO_REFRESH_TOKEN_NOTICE)
        if self.runtime.refresh_error:
            notices.append(self.runtime.refresh_error)
        return {
            "account_id": account.id,
            "mode": account.mode.value,
            "status": account.status.value,
            "logged_in": credential is not None,
            "mid": account.mid,
            "target_mid": account.target_mid,
            "uname": self.runtime.uname,
            "vip": self.runtime.vip,
            "ua": account.ua,
            "auto_refresh": bool(credential and credential.refresh_token),
            "last_check_at": self.runtime.last_check_at,
            "last_check_error": self.runtime.last_check_error,
            "fingerprint": {
                "activated": fingerprint.activated,
                "ticket_expires": fingerprint.ticket_expires or None,
            },
            "wbi_keys_day": str(self.client.wbi_keys.day) if self.client.wbi_keys else None,
            "circuit": self.client.breaker.status(),
            "rate_limit_rps": self.client.limiter.rate,
            "notices": list(dict.fromkeys(notices)),
        }
