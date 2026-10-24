from __future__ import annotations

from dataclasses import dataclass, field

from .accounts import AccountService
from .alerts import Alerter
from .bili import BiliClient
from .config import Settings
from .db import Database
from .download.fetcher import ByteRateLimiter
from .download.tools import MediaTools
from .jobs.gates import DiskThresholds
from .jobs.outcomes import JobOutcomes


@dataclass
class AppServices:
    db: Database
    settings: Settings
    client: BiliClient
    accounts: AccountService
    bandwidth: ByteRateLimiter = field(default_factory=ByteRateLimiter)
    media: MediaTools = field(default_factory=MediaTools)
    outcomes: JobOutcomes = field(default_factory=JobOutcomes)
    disk_thresholds: DiskThresholds = field(default_factory=DiskThresholds)
    alerter: Alerter | None = None
