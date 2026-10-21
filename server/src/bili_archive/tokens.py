"""Script tokens and signed media URLs (PRD §5.3)."""

from __future__ import annotations

import base64
import hashlib
import hmac
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .crypto import derive_key
from .db.models import ApiToken

SCOPE_READ = "us:read"
SCOPE_ENQUEUE = "us:enqueue"
SIGNED_URL_TTL = timedelta(hours=6)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def active_token(session: AsyncSession, token_id: int) -> ApiToken | None:
    row = await session.get(ApiToken, token_id)
    return row if row is not None and row.revoked_at is None else None


async def bearer_token(session: AsyncSession, token: str, scope: str) -> ApiToken | None:
    row = await session.scalar(select(ApiToken).where(ApiToken.hash == hash_token(token)))
    if row is None or row.revoked_at is not None or scope not in (row.scopes or []):
        return None
    return row


class UrlSigner:
    """`?exp=&tid=&sig=HMAC(path|exp|token_id)`; revoking the token invalidates its URLs."""

    def __init__(self, secret: str) -> None:
        self._key = derive_key(secret, "media-url")

    def sign(self, path: str, exp: int, token_id: int) -> str:
        mac = hmac.new(self._key, f"{path}|{exp}|{token_id}".encode(), hashlib.sha256).digest()
        return base64.urlsafe_b64encode(mac).decode().rstrip("=")

    def signed_query(
        self, path: str, token_id: int, now: datetime, ttl: timedelta = SIGNED_URL_TTL
    ) -> str:
        exp = int((now + ttl).timestamp())
        return f"exp={exp}&tid={token_id}&sig={self.sign(path, exp, token_id)}"

    def verify(self, path: str, exp: int, token_id: int, sig: str, now: datetime) -> bool:
        if exp < now.timestamp():
            return False
        return hmac.compare_digest(self.sign(path, exp, token_id), sig)
