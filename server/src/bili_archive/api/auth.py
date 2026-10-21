from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel

from ..admin import SESSION_COOKIE, SESSION_TTL, AdminAuth
from .deps import admin_auth

router = APIRouter(prefix="/api/auth")


class LoginRequest(BaseModel):
    password: str


@router.post("/login")
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    auth: Annotated[AdminAuth, Depends(admin_auth)],
) -> dict[str, bool]:
    if not auth.verify(body.password):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid password")
    response.set_cookie(
        SESSION_COOKIE,
        auth.issue(),
        max_age=SESSION_TTL,
        httponly=True,
        samesite="lax",
        secure=request.url.scheme == "https",
    )
    return {"ok": True}


@router.post("/logout")
async def logout(response: Response) -> dict[str, bool]:
    response.delete_cookie(SESSION_COOKIE)
    return {"ok": True}
