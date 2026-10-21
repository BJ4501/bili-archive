"""Script tokens (§5.1, §5.3, F-WEB-6): only hashes are stored; plaintext is shown once."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from ..db import Database
from ..db.models import ApiToken
from ..db.types import utcnow
from ..tokens import SCOPE_READ, InvalidScopeError, create_token, list_tokens, revoke_token
from .deps import database, require_admin

router = APIRouter(prefix="/api/tokens", dependencies=[Depends(require_admin)])
Db = Annotated[Database, Depends(database)]


class TokenCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    scopes: list[str] = Field(default_factory=lambda: [SCOPE_READ])


def _token(row: ApiToken) -> dict[str, Any]:
    return {
        "id": row.id,
        "name": row.name,
        "scopes": list(row.scopes or []),
        "created_at": row.created_at,
        "revoked_at": row.revoked_at,
        "active": row.revoked_at is None,
    }


@router.get("")
async def tokens(db: Db) -> dict[str, Any]:
    async with db.read() as session:
        return {"items": [_token(row) for row in await list_tokens(session)]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def create(body: TokenCreate, db: Db) -> dict[str, Any]:
    try:
        async with db.write() as session:
            row, plaintext = await create_token(session, body.name.strip(), body.scopes, utcnow())
    except InvalidScopeError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
    return _token(row) | {"token": plaintext}


@router.delete("/{token_id}")
async def revoke(token_id: int, db: Db) -> dict[str, Any]:
    """Revocation also invalidates every signed URL issued for this token (§5.3)."""
    async with db.write() as session:
        row = await revoke_token(session, token_id, utcnow())
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown token")
    return _token(row)
