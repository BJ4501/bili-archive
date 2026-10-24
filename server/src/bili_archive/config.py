from __future__ import annotations

import re
from datetime import time, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Any

from pydantic import BaseModel, BeforeValidator, Field, PlainSerializer, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

_DURATION_RE = re.compile(r"(\d+(?:\.\d+)?)([smhd])")
_DURATION_UNITS = {"s": 1, "m": 60, "h": 3600, "d": 86400}
_SIZE_RE = re.compile(r"(\d+(?:\.\d+)?)\s*([kmgt]?)i?b?(?:/s)?", re.IGNORECASE)
_SIZE_UNITS = {"": 1, "k": 1024, "m": 1024**2, "g": 1024**3, "t": 1024**4}
_QUIET_RE = re.compile(r"(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})")
QUALITY_POLICY_RE = re.compile(r"best|max:[0-9a-z+]+")
CODECS = ("avc", "hevc", "av1")

PLACEHOLDER_SECRETS = frozenset(
    {
        "",
        "changeme",
        "change-me",
        "change_me",
        "secret",
        "your-secret-key",
        "your_secret_key",
        "please-change-me",
        "replace-me",
        "example",
        "${app_secret_key}",
    }
)
MIN_SECRET_LENGTH = 16
MIN_POLL_INTERVAL = timedelta(minutes=10)
MIN_OPS_SNAPSHOT_INTERVAL = timedelta(minutes=1)
DISK_MIN_FREE_RATIO = 0.10
DISK_MIN_FREE_BYTES = 50 * 1024**3


def parse_duration(value: Any) -> timedelta:
    if isinstance(value, timedelta):
        return value
    if isinstance(value, int | float):
        return timedelta(seconds=value)
    text = str(value).strip().lower().replace(" ", "")
    if re.fullmatch(r"\d+(?:\.\d+)?", text):
        return timedelta(seconds=float(text))
    if not text or _DURATION_RE.sub("", text):
        raise ValueError(f"invalid duration: {value!r}")
    seconds = sum(float(n) * _DURATION_UNITS[u] for n, u in _DURATION_RE.findall(text))
    return timedelta(seconds=seconds)


def format_duration(value: timedelta) -> str:
    return f"{int(value.total_seconds())}s"


def parse_size(value: Any) -> int:
    if isinstance(value, int):
        return value
    match = _SIZE_RE.fullmatch(str(value).strip())
    if not match:
        raise ValueError(f"invalid size: {value!r}")
    return int(float(match.group(1)) * _SIZE_UNITS[match.group(2).lower()])


class QuietWindow(BaseModel):
    start: time
    end: time

    def contains(self, moment: time) -> bool:
        if self.start <= self.end:
            return self.start <= moment < self.end
        return moment >= self.start or moment < self.end

    def __str__(self) -> str:
        return f"{self.start:%H:%M}-{self.end:%H:%M}"


def parse_quiet_hours(value: Any) -> list[QuietWindow]:
    if isinstance(value, list):
        return [w if isinstance(w, QuietWindow) else QuietWindow.model_validate(w) for w in value]
    windows = []
    for part in filter(None, (p.strip() for p in str(value or "").split(","))):
        match = _QUIET_RE.fullmatch(part)
        if not match:
            raise ValueError(f"invalid quiet hours window: {part!r}")
        h1, m1, h2, m2 = map(int, match.groups())
        windows.append(QuietWindow(start=time(h1, m1), end=time(h2, m2)))
    return windows


Duration = Annotated[
    timedelta, BeforeValidator(parse_duration), PlainSerializer(format_duration, return_type=str)
]
ByteRate = Annotated[int, BeforeValidator(parse_size), Field(ge=0)]
ByteSize = ByteRate


def parse_codecs(value: Any) -> list[str]:
    items = value if isinstance(value, list) else str(value or "").split(",")
    codecs = [str(c).strip().lower() for c in items if str(c).strip()]
    if not codecs or any(c not in CODECS for c in codecs):
        raise ValueError(f"codec preference must be a list of {', '.join(CODECS)}")
    return codecs


def check_quality_policy(value: str) -> str:
    value = value.strip().lower()
    if not QUALITY_POLICY_RE.fullmatch(value):
        raise ValueError(f"invalid quality policy: {value!r}")
    return value


QualityPolicy = Annotated[str, BeforeValidator(lambda v: check_quality_policy(str(v)))]
CodecPreference = Annotated[
    list[str],
    NoDecode,
    BeforeValidator(parse_codecs),
    PlainSerializer(lambda cs: ",".join(cs), return_type=str),
]


def parse_origins(value: Any) -> list[str]:
    items = value if isinstance(value, list) else str(value or "").split(",")
    return [str(o).strip().rstrip("/") for o in items if str(o).strip()]


CorsOrigins = Annotated[list[str], NoDecode, BeforeValidator(parse_origins)]
DEFAULT_CORS_ORIGINS = ["https://www.bilibili.com"]
QuietHours = Annotated[
    list[QuietWindow],
    NoDecode,
    BeforeValidator(parse_quiet_hours),
    PlainSerializer(lambda ws: ",".join(map(str, ws)), return_type=str),
]


class RuntimeSettings(BaseModel):
    """Parameters that the admin UI may override (PRD §6); DB values win over env."""

    poll_interval: Duration = timedelta(minutes=30)
    download_interval: Duration = timedelta(minutes=10)
    download_concurrency: int = Field(default=1, ge=1)
    bandwidth_limit: ByteRate = 0
    quiet_hours: QuietHours = []
    rate_limit_rps: float = Field(default=0.5, gt=0)
    public_base_url: str = ""
    webhook_url: str = ""
    quality_policy: QualityPolicy = "max:1080p"
    codec_preference: CodecPreference = ["avc", "hevc", "av1"]
    hdr: bool = False
    extra_audio: bool = False
    history_danmaku_enabled: bool = True
    disk_min_free_ratio: float = Field(default=DISK_MIN_FREE_RATIO, ge=0, le=1)
    disk_min_free_bytes: ByteSize = DISK_MIN_FREE_BYTES

    @field_validator("poll_interval")
    @classmethod
    def _min_poll(cls, v: timedelta) -> timedelta:
        if v < MIN_POLL_INTERVAL:
            raise ValueError("poll_interval must be at least 10 minutes (F-FAV-2)")
        return v

    @field_validator("download_interval")
    @classmethod
    def _non_negative(cls, v: timedelta) -> timedelta:
        if v < timedelta(0):
            raise ValueError("download_interval must not be negative")
        return v

    @field_validator("public_base_url")
    @classmethod
    def _strip_slash(cls, v: str) -> str:
        return v.strip().rstrip("/")


RUNTIME_KEYS = frozenset(RuntimeSettings.model_fields)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=None, extra="ignore", case_sensitive=False)

    app_secret_key: str = Field(default="", repr=False)
    admin_password: str | None = Field(default=None, repr=False)
    tz: str = "Asia/Shanghai"
    puid: int = 1000
    pgid: int = 1000

    poll_interval: Duration = timedelta(minutes=30)
    download_interval: Duration = timedelta(minutes=10)
    download_concurrency: int = 1
    bandwidth_limit: ByteRate = 0
    quiet_hours: QuietHours = []
    rate_limit_rps: float = 0.5
    public_base_url: str = ""
    webhook_url: str = ""
    quality_policy: QualityPolicy = "max:1080p"
    codec_preference: CodecPreference = ["avc", "hevc", "av1"]
    hdr: bool = False
    extra_audio: bool = False
    history_danmaku_enabled: bool = True
    disk_min_free_ratio: float = DISK_MIN_FREE_RATIO
    disk_min_free_bytes: ByteSize = DISK_MIN_FREE_BYTES

    cors_origins: CorsOrigins = DEFAULT_CORS_ORIGINS
    compat_dm_seg_limit: int = Field(default=3000, ge=1)
    ops_snapshot_interval: Duration = timedelta(minutes=30)

    config_dir: Path = Path("/config")
    data_dir: Path = Path("/data")
    web_dist_dir: Annotated[Path | None, BeforeValidator(lambda v: v or None)] = None
    userscript_path: Annotated[Path | None, BeforeValidator(lambda v: v or None)] = None
    host: str = "0.0.0.0"
    port: int = 8686

    @field_validator("app_secret_key")
    @classmethod
    def _check_secret(cls, v: str) -> str:
        v = v.strip()
        if v.lower() in PLACEHOLDER_SECRETS:
            raise ValueError("APP_SECRET_KEY is missing or uses an example value")
        if len(v) < MIN_SECRET_LENGTH:
            raise ValueError(f"APP_SECRET_KEY must be at least {MIN_SECRET_LENGTH} characters")
        return v

    @field_validator("ops_snapshot_interval")
    @classmethod
    def _min_ops_interval(cls, v: timedelta) -> timedelta:
        if v < MIN_OPS_SNAPSHOT_INTERVAL:
            raise ValueError("ops_snapshot_interval must be at least 1 minute")
        return v

    @field_validator("admin_password")
    @classmethod
    def _empty_password(cls, v: str | None) -> str | None:
        return v or None

    def model_post_init(self, context: Any) -> None:
        RuntimeSettings.model_validate(self._runtime_values())

    def _runtime_values(self) -> dict[str, Any]:
        return {key: getattr(self, key) for key in RUNTIME_KEYS}

    def runtime(self, overrides: dict[str, Any] | None = None) -> RuntimeSettings:
        return RuntimeSettings.model_validate({**self._runtime_values(), **(overrides or {})})

    @property
    def db_path(self) -> Path:
        return self.config_dir / "app.db"

    @property
    def backup_dir(self) -> Path:
        return self.config_dir / "backups"

    @property
    def log_dir(self) -> Path:
        return self.config_dir / "logs"

    @property
    def tmp_dir(self) -> Path:
        return self.data_dir / "tmp"


@lru_cache
def get_settings() -> Settings:
    return Settings()
