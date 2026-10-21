from __future__ import annotations

import logging
import re

SENSITIVE_KEYS = (
    "SESSDATA",
    "bili_jct",
    "DedeUserID__ckMd5",
    "DedeUserID",
    "sid",
    "refresh_token",
    "refresh_csrf",
    "csrf",
    "qrcode_key",
    "bili_ticket",
    "buvid3",
    "buvid4",
    "_uuid",
    "access_key",
    "password",
    "token",
    "sig",
)
MASK = "***"
_KEYS = "|".join(re.escape(k) for k in sorted(SENSITIVE_KEYS, key=len, reverse=True))
_PATTERN = re.compile(
    rf"""(?P<key>(?<![A-Za-z0-9_])(?:{_KEYS}))(?P<sep>\s*=\s*|["']?\s*:\s*["']?)(?P<value>[^;&\s"',}}]+)""",
    re.IGNORECASE,
)


def redact(text: str) -> str:
    """F-AUTH-5: mask credential values in `k=v`, query strings, cookies and JSON-ish text."""
    return _PATTERN.sub(lambda m: f"{m['key']}{m['sep']}{MASK}", text)


class RedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        redacted = redact(message)
        if redacted != message:
            record.msg, record.args = redacted, ()
        return True


def install_redaction(logger: logging.Logger | None = None) -> None:
    target = logger or logging.getLogger()
    for handler in target.handlers:
        if not any(isinstance(f, RedactingFilter) for f in handler.filters):
            handler.addFilter(RedactingFilter())
