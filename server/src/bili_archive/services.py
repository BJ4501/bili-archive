"""Dependency container for the composition root (`AppServices`). Not to be confused with
the per-domain `*Service` classes."""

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
    """Process-wide singletons shared by the API, the job runtime and the scheduler.

    Built once per app lifespan by `create_app`; the lifespan owns `db`, `client`,
    `accounts` and `alerter` and closes them on shutdown. The defaulted fields hold
    in-process state (bandwidth limiter, media tools, outcome counters, disk thresholds)
    that lives exactly as long as this instance and needs no cleanup.
    """

    db: Database
    settings: Settings
    client: BiliClient
    accounts: AccountService
    bandwidth: ByteRateLimiter = field(default_factory=ByteRateLimiter)
    media: MediaTools = field(default_factory=MediaTools)
    outcomes: JobOutcomes = field(default_factory=JobOutcomes)
    disk_thresholds: DiskThresholds = field(default_factory=DiskThresholds)
    alerter: Alerter | None = None
