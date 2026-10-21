from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import secrets
import time

from .config import Settings
from .crypto import derive_key
from .db import Database
from .settings_store import get_value, put_value

log = logging.getLogger(__name__)

SESSION_COOKIE = "ba_session"
SESSION_TTL = 7 * 86400
PASSWORD_HASH_KEY = "admin.password_hash"
_SCRYPT = {"n": 2**14, "r": 8, "p": 1}


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, **_SCRYPT)
    return f"scrypt${salt.hex()}${digest.hex()}"


def check_password(password: str, stored: str) -> bool:
    try:
        scheme, salt_hex, _ = stored.split("$")
    except ValueError:
        return False
    if scheme != "scrypt":
        return False
    return hmac.compare_digest(hash_password(password, bytes.fromhex(salt_hex)), stored)


class AdminAuth:
    """Admin session (§5.3): password from ADMIN_PASSWORD, else generated once and logged."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._key = derive_key(settings.app_secret_key, "admin-session")
        self._hash = ""

    async def initialize(self, db: Database) -> str | None:
        if self._settings.admin_password:
            self._hash = hash_password(self._settings.admin_password)
            return None
        async with db.write() as session:
            stored = await get_value(session, PASSWORD_HASH_KEY)
            if stored:
                self._hash = stored
                return None
            password = secrets.token_urlsafe(12)
            self._hash = hash_password(password)
            await put_value(session, PASSWORD_HASH_KEY, self._hash)
        log.warning("ADMIN_PASSWORD not set; generated admin password is %s", password)
        return password

    def verify(self, password: str) -> bool:
        return bool(self._hash) and check_password(password, self._hash)

    def _sign(self, payload: str) -> str:
        mac = hmac.new(self._key, f"{payload}|{self._hash}".encode(), hashlib.sha256).digest()
        return base64.urlsafe_b64encode(mac).decode().rstrip("=")

    def issue(self, now: float | None = None) -> str:
        expires = int((now or time.time()) + SESSION_TTL)
        payload = f"{expires}.{secrets.token_urlsafe(8)}"
        return f"{payload}.{self._sign(payload)}"

    def validate(self, token: str | None, now: float | None = None) -> bool:
        if not token or not self._hash:
            return False
        payload, _, signature = token.rpartition(".")
        expires, _, _ = payload.partition(".")
        if not expires.isdigit() or int(expires) < (now or time.time()):
            return False
        return hmac.compare_digest(self._sign(payload), signature)
