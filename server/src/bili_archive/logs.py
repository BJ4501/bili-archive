"""Structured logs (§7): JSON lines under /config/logs, rotated daily, credentials redacted."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime
from logging.handlers import TimedRotatingFileHandler
from pathlib import Path
from typing import Any

from .logredact import RedactingFilter, redact

LOG_FILE = "app.log"
RETENTION_DAYS = 14
DEFAULT_LIMIT = 200
_RESERVED = frozenset(logging.makeLogRecord({}).__dict__) | {"message", "asctime"}


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "message": redact(record.getMessage()),
        }
        extra = {k: v for k, v in record.__dict__.items() if k not in _RESERVED}
        if extra:
            entry["extra"] = json.loads(redact(json.dumps(extra, ensure_ascii=False, default=str)))
        if record.exc_info:
            entry["exc"] = redact(self.formatException(record.exc_info))
        return json.dumps(entry, ensure_ascii=False)


def install_file_logging(log_dir: Path, level: int = logging.INFO) -> logging.Handler:
    log_dir.mkdir(parents=True, exist_ok=True)
    handler = TimedRotatingFileHandler(
        log_dir / LOG_FILE, when="midnight", backupCount=RETENTION_DAYS, encoding="utf-8"
    )
    handler.setFormatter(JsonFormatter())
    handler.addFilter(RedactingFilter())
    handler.setLevel(level)
    root = logging.getLogger()
    if root.level > level or root.level == logging.NOTSET:
        root.setLevel(level)
    root.addHandler(handler)
    return handler


def remove_handler(handler: logging.Handler) -> None:
    logging.getLogger().removeHandler(handler)
    handler.close()


def parse_level(name: str) -> int:
    level = logging.getLevelName(name.strip().upper())
    if not isinstance(level, int):
        raise ValueError(f"unknown log level {name!r}")
    return level


def _file_day(path: Path) -> date | None:
    """Rotated files carry the day they cover as suffix; the live file is today (None)."""
    suffix = path.name.removeprefix(LOG_FILE).lstrip(".")
    try:
        return date.fromisoformat(suffix) if suffix else None
    except ValueError:
        return date.min


def log_files(log_dir: Path) -> list[Path]:
    """Newest first."""
    files = [p for p in log_dir.glob(f"{LOG_FILE}*") if p.is_file()]
    return sorted(files, key=lambda p: _file_day(p) or date.max, reverse=True)


@dataclass(frozen=True)
class LogQuery:
    level: int = logging.NOTSET
    since: datetime | None = None
    limit: int = DEFAULT_LIMIT

    def matches(self, entry: dict[str, Any]) -> bool:
        if parse_level(str(entry.get("level", "NOTSET"))) < self.level:
            return False
        return self.since is None or datetime.fromisoformat(entry["ts"]) >= self.since


def _entries(path: Path) -> Iterator[dict[str, Any]]:
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    for line in reversed(lines):
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if isinstance(entry, dict) and "ts" in entry:
            yield entry


def read_logs(log_dir: Path, query: LogQuery) -> list[dict[str, Any]]:
    """Newest first, at most `query.limit` entries."""
    result: list[dict[str, Any]] = []
    for path in log_files(log_dir):
        day = _file_day(path)
        if query.since is not None and day is not None and day < query.since.astimezone().date():
            break
        for entry in _entries(path):
            if query.matches(entry):
                result.append(entry)
                if len(result) >= query.limit:
                    return result
    return result
