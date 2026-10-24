from __future__ import annotations

from collections.abc import Awaitable, Callable

from fastapi import HTTPException, Request, status

from ..accounts import AccountService
from ..admin import SESSION_COOKIE, AdminAuth
from ..archive.storage import Storage
from ..config import Settings
from ..db import Database
from ..db.models import ApiToken
from ..jobs.queue import JobQueue
from ..scheduler import Scheduler
from ..services import AppServices
from ..tokens import UrlSigner, bearer_token


def admin_auth(request: Request) -> AdminAuth:
    return request.app.state.admin


def is_admin(request: Request) -> bool:
    return admin_auth(request).validate(request.cookies.get(SESSION_COOKIE))


def require_admin(request: Request) -> None:
    if not is_admin(request):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "login required")


def database(request: Request) -> Database:
    return request.app.state.db


def settings(request: Request) -> Settings:
    return request.app.state.settings


def storage(request: Request) -> Storage:
    return Storage(settings(request).data_dir)


def url_signer(request: Request) -> UrlSigner:
    return request.app.state.url_signer


def services(request: Request) -> AppServices:
    return request.app.state.services


def scheduler(request: Request) -> Scheduler:
    return request.app.state.scheduler


def bearer_credential(request: Request) -> str | None:
    scheme, _, credential = request.headers.get("authorization", "").partition(" ")
    credential = credential.strip()
    return credential if scheme.lower() == "bearer" and credential else None


async def scoped_token(request: Request, scope: str) -> ApiToken | None:
    if (credential := bearer_credential(request)) is None:
        return None
    async with database(request).read() as session:
        return await bearer_token(session, credential, scope)


def require_scope(scope: str) -> Callable[[Request], Awaitable[ApiToken | None]]:
    """§5.3: admin session or a Bearer token carrying `scope`; returns the token (None = admin)."""

    async def dependency(request: Request) -> ApiToken | None:
        if is_admin(request):
            return None
        token = await scoped_token(request, scope)
        if token is None:
            raise HTTPException(
                status.HTTP_401_UNAUTHORIZED,
                f"login or Bearer token with {scope} required",
                headers={"WWW-Authenticate": "Bearer"},
            )
        return token

    return dependency


def account_service(request: Request) -> AccountService:
    return request.app.state.accounts


def job_queue(request: Request) -> JobQueue:
    return request.app.state.jobs


def wake_worker(request: Request) -> None:
    scheduler(request).wake()
