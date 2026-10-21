from __future__ import annotations

import json
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from functools import partial
from pathlib import Path
from typing import Any

from sqlalchemy import Engine, create_engine, event
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

BUSY_TIMEOUT_MS = 10_000
BEGIN_MODE_OPTION = "sqlite_begin_mode"
json_serializer = partial(json.dumps, ensure_ascii=False)


def _connect_hook(foreign_keys: bool) -> Callable[[Any, Any], None]:
    def on_connect(dbapi_conn: Any, _record: Any) -> None:
        dbapi_conn.isolation_level = None
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute(f"PRAGMA busy_timeout={BUSY_TIMEOUT_MS}")
        cursor.execute(f"PRAGMA foreign_keys={'ON' if foreign_keys else 'OFF'}")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.close()

    return on_connect


def _on_begin(conn: Connection) -> None:
    mode = conn.get_execution_options().get(BEGIN_MODE_OPTION, "DEFERRED")
    conn.exec_driver_sql(f"BEGIN {mode}")


def install_sqlite_hooks(engine: Engine, *, foreign_keys: bool = True) -> None:
    event.listen(engine, "connect", _connect_hook(foreign_keys))
    event.listen(engine, "begin", _on_begin)


def sqlite_url(path: Path, *, driver: str = "aiosqlite") -> str:
    return f"sqlite+{driver}:///{path}"


def create_sync_engine(path: Path, *, foreign_keys: bool = True) -> Engine:
    engine = create_engine(sqlite_url(path, driver="pysqlite"), json_serializer=json_serializer)
    install_sqlite_hooks(engine, foreign_keys=foreign_keys)
    return engine


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.engine: AsyncEngine = create_async_engine(
            sqlite_url(path), json_serializer=json_serializer
        )
        install_sqlite_hooks(self.engine.sync_engine)
        self.write_engine = self.engine.execution_options(**{BEGIN_MODE_OPTION: "IMMEDIATE"})
        self._read = async_sessionmaker(self.engine, expire_on_commit=False)
        self._write = async_sessionmaker(self.write_engine, expire_on_commit=False)

    @asynccontextmanager
    async def read(self) -> AsyncIterator[AsyncSession]:
        async with self._read() as session:
            yield session

    @asynccontextmanager
    async def write(self) -> AsyncIterator[AsyncSession]:
        async with self._write() as session, session.begin():
            yield session

    async def dispose(self) -> None:
        await self.engine.dispose()
