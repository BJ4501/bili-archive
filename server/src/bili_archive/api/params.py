"""Shared query parameter parsing for the HTTP API."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import HTTPException, status


def moment(value: str | None) -> datetime | None:
    """Unix seconds or ISO 8601 (naive = UTC); a bad value is a 422."""
    if not value:
        return None
    try:
        if value.isdigit():
            return datetime.fromtimestamp(int(value), UTC)
        parsed = datetime.fromisoformat(value)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"bad time {value!r}") from exc
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
