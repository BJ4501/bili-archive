from __future__ import annotations

from dataclasses import dataclass, field

from .accounts import AccountService
from .bili import BiliClient
from .config import Settings
from .db import Database
from .download.fetcher import ByteRateLimiter
from .download.tools import MediaTools


@dataclass
class AppServices:
    db: Database
    settings: Settings
    client: BiliClient
    accounts: AccountService
    bandwidth: ByteRateLimiter = field(default_factory=ByteRateLimiter)
    media: MediaTools = field(default_factory=MediaTools)
