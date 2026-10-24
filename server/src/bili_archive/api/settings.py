"""Runtime settings (§5.1, §6): admin overrides stored in the DB take precedence over env."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, HTTPException, Request, status
from pydantic import ValidationError

from ..config import RuntimeSettings, Settings
from ..db import Database
from ..settings_store import UnknownSettingError, load_overrides, update_overrides
from .deps import database, require_admin, wake_worker

router = APIRouter(prefix="/api/settings", dependencies=[Depends(require_admin)])
Db = Annotated[Database, Depends(database)]


def _settings(request: Request) -> Settings:
    return request.app.state.settings


async def _describe(db: Database, settings: Settings) -> dict[str, Any]:
    async with db.read() as session:
        overrides = await load_overrides(session)
    return {
        "effective": settings.runtime(overrides).model_dump(mode="json"),
        "overrides": overrides,
        "env": settings.runtime().model_dump(mode="json"),
    }


async def apply_runtime(request: Request, runtime: RuntimeSettings) -> None:
    """Push values that live in long-running objects; the rest is re-read on use."""
    await request.app.state.bili.limiter.set_rate(runtime.rate_limit_rps)
    request.app.state.services.disk_thresholds.apply(runtime)
    wake_worker(request)


@router.get("")
async def get_settings(request: Request, db: Db) -> dict[str, Any]:
    return await _describe(db, _settings(request))


@router.put("")
async def put_settings(
    request: Request, db: Db, changes: Annotated[dict[str, Any], Body()]
) -> dict[str, Any]:
    """Partial update; a null value removes the override so the env value applies again."""
    settings = _settings(request)
    try:
        runtime = await update_overrides(db, settings, changes)
    except UnknownSettingError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"unknown: {exc}") from exc
    except ValidationError as exc:
        errors = "; ".join(
            f"{'.'.join(map(str, e['loc']))}: {e['msg']}"
            for e in exc.errors(include_input=False, include_url=False)
        )
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, errors) from exc
    await apply_runtime(request, runtime)
    return await _describe(db, settings)
