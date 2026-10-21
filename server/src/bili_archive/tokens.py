"""Script tokens and signed media URLs (PRD §5.3)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
from collections.abc import Iterable
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .crypto import derive_key
from .db.models import ApiToken

SCOPE_READ = "us:read"
SCOPE_ENQUEUE = "us:enqueue"
SCOPES = frozenset({SCOPE_READ, SCOPE_ENQUEUE})
SIGNED_URL_TTL = timedelta(hours=6)
TOKEN_PREFIX = "ba_"


class InvalidScopeError(ValueError):
    pass


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_token() -> str:
    return TOKEN_PREFIX + secrets.token_urlsafe(32)


def normalize_scopes(scopes: Iterable[str]) -> list[str]:
    chosen = sorted(set(scopes))
    unknown = set(chosen) - SCOPES
    if not chosen or unknown:
        raise InvalidScopeError(f"scopes must be a non-empty subset of {sorted(SCOPES)}")
    return chosen


async def create_token(
    session: AsyncSession, name: str, scopes: Iterable[str], now: datetime
) -> tuple[ApiToken, str]:
    """Only the hash is stored; the plaintext is returned once to the caller."""
    plaintext = new_token()
    row = ApiToken(
        name=name, scopes=normalize_scopes(scopes), hash=hash_token(plaintext), created_at=now
    )
    session.add(row)
    await session.flush()
    return row, plaintext


async def list_tokens(session: AsyncSession) -> list[ApiToken]:
    return list(await session.scalars(select(ApiToken).order_by(ApiToken.id)))


async def revoke_token(session: AsyncSession, token_id: int, now: datetime) -> ApiToken | None:
    row = await session.get(ApiToken, token_id)
    if row is not None and row.revoked_at is None:
        row.revoked_at = now
    return row


async def active_token(
    session: AsyncSession, token_id: int, scope: str | None = None
) -> ApiToken | None:
    row = await session.get(ApiToken, token_id)
    if row is None or row.revoked_at is not None:
        return None
    return row if scope is None or scope in (row.scopes or []) else None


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

    def url(self, base_url: str, path: str, token_id: int, now: datetime) -> str:
        return f"{base_url}{path}?{self.signed_query(path, token_id, now)}"

    def verify(self, path: str, exp: int, token_id: int, sig: str, now: datetime) -> bool:
        if exp < now.timestamp():
            return False
        return hmac.compare_digest(self.sign(path, exp, token_id), sig)
