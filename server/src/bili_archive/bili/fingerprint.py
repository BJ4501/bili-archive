from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import time
from dataclasses import asdict, dataclass, replace

TICKET_HMAC_KEY = b"XgwSnGZ1p"
TICKET_KEY_ID = "ec02"
TICKET_REFRESH_MARGIN = 12 * 3600
_UUID_ALPHABET = "0123456789ABCDEF"


@dataclass(frozen=True)
class Fingerprint:
    """Device fingerprint cookies (F-AUTH-7), persisted encrypted in account.fingerprint_enc."""

    buvid3: str = ""
    buvid4: str = ""
    b_nut: str = ""
    uuid: str = ""
    bili_ticket: str = ""
    ticket_expires: int = 0

    @property
    def activated(self) -> bool:
        return bool(self.buvid3 and self.buvid4)

    def ticket_due(self, now: float) -> bool:
        return not self.bili_ticket or now >= self.ticket_expires - TICKET_REFRESH_MARGIN

    def cookies(self) -> dict[str, str]:
        values = {
            "buvid3": self.buvid3,
            "buvid4": self.buvid4,
            "b_nut": self.b_nut,
            "_uuid": self.uuid,
            "bili_ticket": self.bili_ticket,
            "bili_ticket_expires": str(self.ticket_expires) if self.ticket_expires else "",
        }
        return {k: v for k, v in values.items() if v}

    def with_ticket(self, ticket: str, expires: int) -> Fingerprint:
        return replace(self, bili_ticket=ticket, ticket_expires=expires)

    def to_json(self) -> str:
        return json.dumps(asdict(self), separators=(",", ":"))

    @classmethod
    def from_json(cls, raw: str) -> Fingerprint:
        data = json.loads(raw)
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})


def _rand_hex(n: int) -> str:
    return "".join(secrets.choice(_UUID_ALPHABET) for _ in range(n))


def gen_uuid(now_ms: int | None = None) -> str:
    ms = int(time.time() * 1000) if now_ms is None else now_ms
    groups = "-".join(_rand_hex(n) for n in (8, 4, 4, 4, 12))
    return f"{groups}{ms % 100000:05d}infoc"


def ticket_hexsign(ts: int) -> str:
    return hmac.new(TICKET_HMAC_KEY, f"ts{ts}".encode(), hashlib.sha256).hexdigest()
