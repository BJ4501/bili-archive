from __future__ import annotations

from fastapi import HTTPException, Request, status

from ..accounts import AccountService
from ..admin import SESSION_COOKIE, AdminAuth
from ..jobs.queue import JobQueue


def admin_auth(request: Request) -> AdminAuth:
    return request.app.state.admin


def require_admin(request: Request) -> None:
    if not admin_auth(request).validate(request.cookies.get(SESSION_COOKIE)):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "login required")


def account_service(request: Request) -> AccountService:
    return request.app.state.accounts


def job_queue(request: Request) -> JobQueue:
    return request.app.state.jobs


def wake_worker(request: Request) -> None:
    if wake := getattr(request.app.state.scheduler, "wake", None):
        wake()
