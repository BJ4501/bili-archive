from __future__ import annotations

from dataclasses import dataclass

from .accounts import AccountService
from .bili import BiliClient
from .config import Settings
from .db import Database


@dataclass
class AppServices:
    db: Database
    settings: Settings
    client: BiliClient
    accounts: AccountService
