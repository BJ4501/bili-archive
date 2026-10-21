from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta

from bili_archive.config import RuntimeSettings

START = datetime(2026, 10, 21, 4, 0, tzinfo=UTC)  # 12:00 Asia/Shanghai


class FakeClock:
    def __init__(self, start: datetime = START) -> None:
        self._now = start
        self._sleepers: list[tuple[datetime, asyncio.Future[None]]] = []

    def now(self) -> datetime:
        return self._now

    def timestamp(self) -> float:
        return self._now.timestamp()

    async def sleep(self, seconds: float) -> None:
        future: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        self._sleepers.append((self._now + timedelta(seconds=seconds), future))
        await future

    def advance(self, delta: timedelta) -> None:
        self._now += delta
        due = [(t, f) for t, f in self._sleepers if t <= self._now]
        self._sleepers = [(t, f) for t, f in self._sleepers if t > self._now]
        for _, future in due:
            if not future.done():
                future.set_result(None)


class Runtime:
    def __init__(self, **values: object) -> None:
        self.settings = RuntimeSettings.model_validate(values)

    def set(self, **values: object) -> None:
        self.settings = RuntimeSettings.model_validate({**self.settings.model_dump(), **values})

    async def __call__(self) -> RuntimeSettings:
        return self.settings
