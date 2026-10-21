from __future__ import annotations

from fastapi import HTTPException, status

from ..bili.errors import BiliApiError, BiliError, CircuitOpenError, RiskControlError


def bili_http_error(exc: BiliError) -> HTTPException:
    if isinstance(exc, CircuitOpenError | RiskControlError):
        return HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc))
    if isinstance(exc, BiliApiError):
        return HTTPException(status.HTTP_502_BAD_GATEWAY, f"bilibili error {exc.code}")
    return HTTPException(status.HTTP_502_BAD_GATEWAY, "bilibili unreachable")
