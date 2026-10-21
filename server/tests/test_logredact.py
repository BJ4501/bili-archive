import logging

import pytest

from bili_archive.logredact import RedactingFilter, install_redaction, redact


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (
            "Cookie: SESSDATA=abc%2C123; bili_jct=xyz; foo=1",
            "Cookie: SESSDATA=***; bili_jct=***; foo=1",
        ),
        ("GET /poll?qrcode_key=deadbeef&x=1", "GET /poll?qrcode_key=***&x=1"),
        ('{"refresh_token": "rt-1", "ok": 1}', '{"refresh_token": "***", "ok": 1}'),
        ("csrf=a&refresh_csrf=b", "csrf=***&refresh_csrf=***"),
        ("DedeUserID__ckMd5=ff DedeUserID=42", "DedeUserID__ckMd5=*** DedeUserID=***"),
        ("buvid3=x _uuid=y bili_ticket=z", "buvid3=*** _uuid=*** bili_ticket=***"),
        ("side: left, consider=1", "side: left, consider=1"),
    ],
)
def test_redact(raw: str, expected: str) -> None:
    assert redact(raw) == expected


def test_filter_rewrites_record() -> None:
    record = logging.LogRecord("x", logging.INFO, __file__, 1, "cookie %s", ("SESSDATA=s1",), None)
    assert RedactingFilter().filter(record)
    assert record.getMessage() == "cookie SESSDATA=***"


def test_install_redaction_on_handlers(caplog: pytest.LogCaptureFixture) -> None:
    logger = logging.getLogger("redaction-test")
    handler = logging.StreamHandler()
    logger.addHandler(handler)
    try:
        install_redaction(logger)
        install_redaction(logger)
        assert sum(isinstance(f, RedactingFilter) for f in handler.filters) == 1
    finally:
        logger.removeHandler(handler)


def test_generated_password_line_not_masked() -> None:
    line = "ADMIN_PASSWORD not set; generated admin password is Abc-123_xyz"
    assert redact(line) == line
