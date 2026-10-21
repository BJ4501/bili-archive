"""CDN executor (F-DL-4/8/9/10): Range-chunked download into /data/tmp with resume. Before
each resumed request the current stream's total size and segment_base must match the ones
recorded when the part file was started; otherwise the part is discarded and restarted."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import httpx

from ..bili.errors import TransportError
from .streams import RemoteFile

log = logging.getLogger(__name__)

CHUNK_SIZE = 4 * 1024 * 1024
WRITE_BUFFER = 1024 * 1024
MAX_STALLS = 3
MAX_RESTARTS = 2
EXPIRED_STATUSES = frozenset({403, 404, 410})
BURST_SECONDS = 0.5
CONTENT_RANGE = re.compile(r"bytes (\d+)-(\d+)/(\d+|\*)")

Locator = Callable[[bool], Awaitable[RemoteFile]]


class StreamGoneError(TransportError):
    """The track is no longer offered by playurl."""


class SourceChangedError(Exception):
    pass


class UrlsExpiredError(Exception):
    pass


class ByteRateLimiter:
    """Global download bandwidth cap (BANDWIDTH_LIMIT, bytes/s; 0 = unlimited)."""

    def __init__(
        self,
        rate: int = 0,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.rate = rate
        self._clock = clock
        self._sleep = sleep
        self._next = 0.0

    def reserve(self, size: int) -> float:
        """Book `size` bytes; returns how long the caller must wait."""
        if self.rate <= 0:
            return 0.0
        now = self._clock()
        self._next = max(self._next, now) + size / self.rate
        return max(0.0, self._next - now - BURST_SECONDS)

    async def consume(self, size: int) -> None:
        if delay := self.reserve(size):
            await self._sleep(delay)


@dataclass
class PartState:
    total: int
    segment_base: list[str | None] | None

    @staticmethod
    def sidecar(part: Path) -> Path:
        return part.with_name(part.name + ".json")

    @classmethod
    def load(cls, part: Path) -> PartState | None:
        path = cls.sidecar(part)
        if not part.exists() or not path.exists():
            return None
        try:
            raw: dict[str, Any] = json.loads(path.read_text())
            return cls(int(raw["total"]), raw.get("segment_base"))
        except (ValueError, KeyError, TypeError):
            return None

    def start(self, part: Path) -> None:
        part.write_bytes(b"")
        self.save(part)

    def save(self, part: Path) -> None:
        self.sidecar(part).write_text(json.dumps(asdict(self)))

    def matches(self, remote: RemoteFile) -> bool:
        if remote.segment_base is not None and list(remote.segment_base) != self.segment_base:
            return False
        return remote.size is None or remote.size == self.total


def part_size(part: Path) -> int:
    return part.stat().st_size


def discard(part: Path) -> None:
    part.unlink(missing_ok=True)
    PartState.sidecar(part).unlink(missing_ok=True)


def parse_content_range(value: str | None) -> tuple[int, int, int | None] | None:
    match = CONTENT_RANGE.fullmatch((value or "").strip())
    if not match:
        return None
    total = None if match.group(3) == "*" else int(match.group(3))
    return int(match.group(1)), int(match.group(2)), total


class RangeFetcher:
    def __init__(
        self,
        http: httpx.AsyncClient,
        limiter: ByteRateLimiter | None = None,
        *,
        chunk_size: int = CHUNK_SIZE,
    ) -> None:
        self.http = http
        self.limiter = limiter or ByteRateLimiter()
        self.chunk_size = chunk_size

    async def fetch(self, part: Path, locate: Locator) -> int:
        """Download into `part` (resuming if possible); returns the total size."""
        part.parent.mkdir(parents=True, exist_ok=True)
        state = PartState.load(part)
        if state is None:
            discard(part)
        stalls = restarts = 0
        force = False
        while True:
            if restarts > MAX_RESTARTS:
                raise TransportError(f"{part.name}: stream keeps changing")
            remote = await locate(force)
            force = False
            if state is not None and not state.matches(remote):
                log.info("%s: stream changed since the part was started, restarting", part.name)
                state, restarts = self._restart(part), restarts + 1
            offset = part_size(part) if state is not None else 0
            if state is not None and offset >= state.total:
                if offset == state.total:
                    return state.total
                state, restarts = self._restart(part), restarts + 1
                continue
            try:
                state, progressed = await self._chunk(part, remote, offset, state)
            except UrlsExpiredError as exc:
                stalls += 1
                if stalls > MAX_STALLS:
                    raise TransportError(f"{part.name}: {exc}") from exc
                force = True
                continue
            except SourceChangedError as exc:
                log.info("%s: %s, restarting", part.name, exc)
                state, restarts = self._restart(part), restarts + 1
                continue
            except TransportError:
                stalls += 1
                if stalls > MAX_STALLS:
                    raise
                continue
            stalls = 0 if progressed else stalls + 1

    @staticmethod
    def _restart(part: Path) -> None:
        discard(part)

    async def _chunk(
        self, part: Path, remote: RemoteFile, offset: int, state: PartState | None
    ) -> tuple[PartState, bool]:
        if not remote.urls:
            raise UrlsExpiredError("no usable URL")
        end = offset + self.chunk_size - 1
        if state is not None:
            end = min(end, state.total - 1)
        errors: list[str] = []
        expired = 0
        for url in remote.urls:
            try:
                return await self._request(part, url, offset, end, remote, state)
            except UrlsExpiredError as exc:
                expired += 1
                errors.append(str(exc))
            except httpx.HTTPError as exc:
                errors.append(f"{type(exc).__name__}")
            except _PartialError as exc:
                if exc.state is not None and exc.written:
                    log.info("%s: interrupted after %d bytes (%s)", part.name, exc.written, exc)
                    return exc.state, True
                errors.append(str(exc))
        if expired == len(remote.urls):
            raise UrlsExpiredError("; ".join(errors))
        raise TransportError(f"{part.name}: " + "; ".join(errors))

    async def _request(
        self,
        part: Path,
        url: str,
        offset: int,
        end: int,
        remote: RemoteFile,
        state: PartState | None,
    ) -> tuple[PartState, bool]:
        headers = {"Range": f"bytes={offset}-{end}"}
        async with self.http.stream("GET", url, headers=headers) as response:
            if response.status_code in EXPIRED_STATUSES:
                raise UrlsExpiredError(f"HTTP {response.status_code}")
            if response.status_code == 416:
                raise SourceChangedError("range not satisfiable")
            total = self._total(response, offset, remote)
            if state is not None and total != state.total:
                raise SourceChangedError(f"size {total} != recorded {state.total}")
            if state is None:
                segment_base = list(remote.segment_base) if remote.segment_base else None
                state = PartState(total, segment_base)
                state.start(part)
            written = await self._write(part, response, state)
            return state, written > 0

    @staticmethod
    def _total(response: httpx.Response, offset: int, remote: RemoteFile) -> int:
        if response.status_code == 206:
            parsed = parse_content_range(response.headers.get("content-range"))
            if parsed is None or parsed[0] != offset or parsed[2] is None:
                raise _PartialError(None, 0, "bad Content-Range")
            return parsed[2]
        if response.status_code == 200 and offset == 0:
            length = response.headers.get("content-length")
            if length is None and remote.size is None:
                raise _PartialError(None, 0, "unknown length")
            return int(length) if length is not None else int(remote.size or 0)
        raise _PartialError(None, 0, f"HTTP {response.status_code}")

    async def _write(self, part: Path, response: httpx.Response, state: PartState) -> int:
        written = 0
        buffer = bytearray()
        with part.open("ab") as handle:
            try:
                async for piece in response.aiter_bytes():
                    await self.limiter.consume(len(piece))
                    buffer += piece
                    if len(buffer) >= WRITE_BUFFER:
                        written += await self._flush(handle, buffer)
            except httpx.HTTPError as exc:
                written += await self._flush(handle, buffer)
                raise _PartialError(state, written, type(exc).__name__) from exc
            written += await self._flush(handle, buffer)
        return written

    @staticmethod
    async def _flush(handle: Any, buffer: bytearray) -> int:
        if not buffer:
            return 0
        size = len(buffer)
        await asyncio.to_thread(handle.write, bytes(buffer))
        buffer.clear()
        return size


class _PartialError(Exception):
    def __init__(self, state: PartState | None, written: int, reason: str) -> None:
        super().__init__(reason)
        self.state = state
        self.written = written
