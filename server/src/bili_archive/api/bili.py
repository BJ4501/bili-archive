from __future__ import annotations

import io
from typing import Annotated, Any

import qrcode
import qrcode.image.svg
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from ..accounts import AccountService, UnknownQrKeyError
from ..bili.auth import QR_TTL_SECONDS
from ..bili.credential import CookieParseError
from ..bili.errors import BiliApiError, BiliError, CircuitOpenError, RiskControlError
from ..db.enums import AccountMode
from .deps import account_service, require_admin

router = APIRouter(prefix="/api/bili", dependencies=[Depends(require_admin)])
Accounts = Annotated[AccountService, Depends(account_service)]


class CookieImport(BaseModel):
    cookie: str = Field(min_length=1, description="Cookie header value or cookies.txt content")
    refresh_token: str | None = None


class ModeChange(BaseModel):
    mode: AccountMode
    target_mid: int | None = Field(default=None, gt=0)


def _qr_svg(url: str) -> str:
    buffer = io.BytesIO()
    qrcode.make(url, image_factory=qrcode.image.svg.SvgPathImage).save(buffer)
    return buffer.getvalue().decode()


def _bili_http_error(exc: BiliError) -> HTTPException:
    if isinstance(exc, CircuitOpenError | RiskControlError):
        return HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc))
    if isinstance(exc, BiliApiError):
        return HTTPException(status.HTTP_502_BAD_GATEWAY, f"bilibili error {exc.code}")
    return HTTPException(status.HTTP_502_BAD_GATEWAY, "bilibili unreachable")


@router.post("/qrcode")
async def create_qrcode(accounts: Accounts) -> dict[str, Any]:
    try:
        ticket = await accounts.start_qr()
    except BiliError as exc:
        raise _bili_http_error(exc) from exc
    return {
        "key": ticket.key,
        "url": ticket.url,
        "svg": _qr_svg(ticket.url),
        "expires_in": QR_TTL_SECONDS,
    }


@router.get("/qrcode/{key}/status")
async def qrcode_status(key: str, accounts: Accounts) -> dict[str, Any]:
    try:
        result = await accounts.poll_qr(key)
    except UnknownQrKeyError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "unknown or expired qrcode") from exc
    except BiliError as exc:
        raise _bili_http_error(exc) from exc
    return {"state": result.state.value, "message": result.message}


@router.post("/cookie")
async def import_cookie(body: CookieImport, accounts: Accounts) -> dict[str, Any]:
    try:
        warnings = await accounts.import_cookies(body.cookie, body.refresh_token)
    except CookieParseError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
    return {"warnings": warnings, "status": await accounts.status()}


@router.put("/mode")
async def change_mode(body: ModeChange, accounts: Accounts) -> dict[str, Any]:
    await accounts.switch_mode(body.mode, body.target_mid)
    return await accounts.status()


@router.get("/status")
async def bili_status(accounts: Accounts) -> dict[str, Any]:
    return await accounts.status()
