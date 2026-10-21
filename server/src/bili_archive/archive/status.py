"""Remote status (F-FAV-5): configurable error-code map and two-hit confirmation."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from ..db.enums import RemoteStatus
from ..db.models import Video
from ..settings_store import get_value

CODE_MAP_KEY = "remote_status.code_map"
CONFIRM_HITS = 2
# view error code -> status; only -404 is verified (M0 9-2), the rest follow bilibili-API-collect.
DEFAULT_CODE_MAP: dict[int, RemoteStatus] = {
    -404: RemoteStatus.DELETED,
    62002: RemoteStatus.INVISIBLE,
    62004: RemoteStatus.REVIEWING,
    62012: RemoteStatus.INVISIBLE,
    -10403: RemoteStatus.REGION_LOCKED,
}


async def load_code_map(session: AsyncSession) -> dict[int, RemoteStatus]:
    """Defaults overlaid with the `remote_status.code_map` setting ({"code": "status"})."""
    overrides = await get_value(session, CODE_MAP_KEY) or {}
    return DEFAULT_CODE_MAP | {int(k): RemoteStatus(v) for k, v in overrides.items()}


def status_from_view(
    code: int | None, data: Any, code_map: Mapping[int, RemoteStatus]
) -> RemoteStatus | None:
    """None: the code is not in the map, i.e. a transient/unknown error."""
    if code not in (0, None):
        return code_map.get(code)
    if not isinstance(data, dict):
        return None
    if "bangumi" in str(data.get("redirect_url") or ""):
        return RemoteStatus.CONVERTED_PGC
    if data.get("is_upower_exclusive"):
        return RemoteStatus.CHARGE_ONLY
    rights = data.get("rights") or {}
    if rights.get("ugc_pay") or rights.get("arc_pay"):
        return RemoteStatus.PAID
    return RemoteStatus.NORMAL


@dataclass(frozen=True)
class Observation:
    status: RemoteStatus
    confirmed: bool
    changed: bool

    @property
    def pending(self) -> bool:
        """A non-normal reading still waiting for its confirming second hit."""
        return not self.confirmed


def observe(video: Video, seen: RemoteStatus) -> Observation:
    """`normal` applies at once; any other status needs CONFIRM_HITS consecutive equal readings."""
    before = video.remote_status
    if seen is RemoteStatus.NORMAL:
        video.remote_status = seen
        video.remote_status_candidate = None
        video.remote_status_hits = 0
        return Observation(seen, True, before is not seen)
    if video.remote_status_candidate is seen:
        video.remote_status_hits += 1
    else:
        video.remote_status_candidate = seen
        video.remote_status_hits = 1
    confirmed = video.remote_status_hits >= CONFIRM_HITS or before is seen
    if confirmed:
        video.remote_status = seen
    return Observation(seen, confirmed, before is not video.remote_status)


def suspect(video: Video | None) -> bool:
    """F-JOB-2: confirmed or suspected non-normal."""
    if video is None:
        return False
    return video.remote_status is not RemoteStatus.NORMAL or (
        video.remote_status_candidate not in (None, RemoteStatus.NORMAL)
    )
