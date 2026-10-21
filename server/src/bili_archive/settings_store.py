from __future__ import annotations

from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import RUNTIME_KEYS, RuntimeSettings, Settings
from .db import Database
from .db.models import Setting
from .db.types import utcnow


class UnknownSettingError(KeyError):
    pass


async def load_overrides(session: AsyncSession) -> dict[str, Any]:
    rows = await session.scalars(select(Setting).where(Setting.key.in_(RUNTIME_KEYS)))
    return {row.key: row.value_json for row in rows}


async def effective_runtime(db: Database, settings: Settings) -> RuntimeSettings:
    async with db.read() as session:
        return settings.runtime(await load_overrides(session))


async def update_overrides(
    db: Database, settings: Settings, changes: dict[str, Any]
) -> RuntimeSettings:
    """Apply admin overrides; a value of None removes the override (env value applies again)."""
    unknown = set(changes) - RUNTIME_KEYS
    if unknown:
        raise UnknownSettingError(", ".join(sorted(unknown)))
    async with db.write() as session:
        overrides = await load_overrides(session)
        overrides.update(changes)
        overrides = {k: v for k, v in overrides.items() if v is not None}
        runtime = settings.runtime(overrides)
        serialized = runtime.model_dump(mode="json")
        removed = [k for k, v in changes.items() if v is None]
        if removed:
            await session.execute(delete(Setting).where(Setting.key.in_(removed)))
        for key in changes.keys() - set(removed):
            await session.merge(Setting(key=key, value_json=serialized[key], updated_at=utcnow()))
    return runtime


async def get_value(session: AsyncSession, key: str) -> Any:
    row = await session.get(Setting, key)
    return None if row is None else row.value_json


async def put_value(session: AsyncSession, key: str, value: Any) -> None:
    await session.merge(Setting(key=key, value_json=value, updated_at=utcnow()))
