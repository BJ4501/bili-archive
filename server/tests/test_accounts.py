from collections.abc import AsyncIterator

import httpx
import pytest
import respx
from sqlalchemy import select

from bili_archive.accounts import (
    ALT_MODE_NOTICE,
    CIRCUIT_KEY,
    NO_REFRESH_TOKEN_NOTICE,
    AccountService,
    UnknownQrKeyError,
)
from bili_archive.bili import BiliClient
from bili_archive.bili.auth import QrState
from bili_archive.bili.client import DEFAULT_UA
from bili_archive.bili.credential import CookieParseError
from bili_archive.bili.errors import RiskControlError
from bili_archive.config import Settings
from bili_archive.crypto import CredentialCipher
from bili_archive.db import Database
from bili_archive.db.enums import AccountMode, AccountStatus
from bili_archive.db.models import Account
from bili_archive.settings_store import get_value

from .bili_fixtures import (
    BILI_JCT,
    MID,
    NEW_REFRESH,
    OLD_REFRESH,
    QR_KEY,
    SESSDATA,
    envelope,
    install_login,
    install_refresh,
    nav_logged_in,
    qr_poll_response,
)

COOKIE = f"SESSDATA={SESSDATA}; bili_jct={BILI_JCT}; DedeUserID={MID}"


@pytest.fixture
async def service(
    db: Database, settings: Settings, client: BiliClient
) -> AsyncIterator[AccountService]:
    svc = AccountService(db, CredentialCipher(settings.app_secret_key), client)
    await svc.start()
    yield svc


async def accounts(db: Database) -> list[Account]:
    async with db.read() as session:
        return list(await session.scalars(select(Account).order_by(Account.id)))


async def test_start_creates_current_main_account(service: AccountService, db: Database) -> None:
    rows = await accounts(db)
    assert len(rows) == 1
    assert rows[0].mode is AccountMode.MAIN and rows[0].is_current
    assert rows[0].status is AccountStatus.LOGGED_OUT
    assert rows[0].ua == DEFAULT_UA
    assert not service.logged_in


async def test_import_cookies_encrypts_and_verifies(
    service: AccountService, db: Database, bili_mock: respx.MockRouter
) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    warnings = await service.import_cookies(f"Cookie: {COOKIE}; buvid3=browser", None)
    assert warnings == [NO_REFRESH_TOKEN_NOTICE]
    row = (await accounts(db))[0]
    assert row.status is AccountStatus.ACTIVE
    assert (row.mid, row.target_mid) == (MID, MID)
    assert SESSDATA.encode() not in row.cookie_enc
    assert row.refresh_token_enc is None
    assert row.fingerprint_enc is not None
    status = await service.status()
    assert status["logged_in"] and status["uname"] == "tester"
    assert status["auto_refresh"] is False
    assert NO_REFRESH_TOKEN_NOTICE in status["notices"]
    nav_cookie = bili_mock["nav"].calls.last.request.headers["cookie"]
    assert f"SESSDATA={SESSDATA}" in nav_cookie and "buvid3=browser" not in nav_cookie


async def test_credentials_survive_restart(
    service: AccountService, db: Database, settings: Settings, bili_mock: respx.MockRouter
) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    assert await service.import_cookies(COOKIE, "rt-123") == []
    fingerprint = service.client.fingerprint
    restarted = BiliClient(rate=1000)
    try:
        svc = AccountService(db, CredentialCipher(settings.app_secret_key), restarted)
        await svc.start()
        assert restarted.credential is not None
        assert restarted.credential.refresh_token == "rt-123"
        assert restarted.credential.cookies["SESSDATA"] == SESSDATA
        assert restarted.fingerprint == fingerprint
    finally:
        await restarted.aclose()


async def test_wrong_secret_cannot_decrypt(
    service: AccountService, db: Database, bili_mock: respx.MockRouter
) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    await service.import_cookies(COOKIE)
    other = BiliClient(rate=1000)
    try:
        svc = AccountService(db, CredentialCipher("another-secret-key-0123456789"), other)
        await svc.start()
        assert other.credential is None
        assert not other.fingerprint.activated
    finally:
        await other.aclose()


async def test_import_invalid_cookie(service: AccountService) -> None:
    with pytest.raises(CookieParseError):
        await service.import_cookies("foo=bar")


async def test_import_expired_cookie_marks_expired(
    service: AccountService, db: Database, bili_mock: respx.MockRouter
) -> None:
    warnings = await service.import_cookies(COOKIE, "rt")
    assert warnings == ["登录已失效"]
    assert (await accounts(db))[0].status is AccountStatus.EXPIRED
    assert not service.logged_in


async def test_check_login_network_error_keeps_session(
    service: AccountService, bili_mock: respx.MockRouter
) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    await service.import_cookies(COOKIE, "rt")
    bili_mock["nav"].mock(side_effect=httpx.ConnectTimeout("t"))
    assert await service.check_login() is True
    assert service.logged_in
    assert service.runtime.last_check_error


async def test_qr_login_flow(
    service: AccountService, db: Database, bili_mock: respx.MockRouter
) -> None:
    install_login(bili_mock)
    ticket = await service.start_qr()
    assert ticket.key == QR_KEY
    bili_mock["qr_poll"].mock(
        side_effect=[qr_poll_response(86101), qr_poll_response(86090), qr_poll_response(0)]
    )
    assert (await service.poll_qr(QR_KEY)).state is QrState.WAITING
    assert (await service.poll_qr(QR_KEY)).state is QrState.SCANNED
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    assert (await service.poll_qr(QR_KEY)).state is QrState.SUCCESS
    row = (await accounts(db))[0]
    assert row.status is AccountStatus.ACTIVE and row.mid == MID
    assert service.client.credential is not None
    assert service.client.credential.refresh_token == OLD_REFRESH
    with pytest.raises(UnknownQrKeyError):
        await service.poll_qr(QR_KEY)


async def test_qr_expired_and_unknown(service: AccountService, bili_mock: respx.MockRouter) -> None:
    with pytest.raises(UnknownQrKeyError):
        await service.poll_qr("nope")
    install_login(bili_mock)
    await service.start_qr()
    bili_mock["qr_poll"].mock(return_value=qr_poll_response(86038))
    assert (await service.poll_qr(QR_KEY)).state is QrState.EXPIRED
    with pytest.raises(UnknownQrKeyError):
        await service.poll_qr(QR_KEY)


async def test_switch_modes_keeps_separate_accounts(
    service: AccountService, db: Database, bili_mock: respx.MockRouter
) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    await service.import_cookies(COOKIE, "rt")
    main_fp = service.client.fingerprint

    alt = await service.switch_mode(AccountMode.ALT, target_mid=MID)
    assert alt.mode is AccountMode.ALT and alt.target_mid == MID
    assert not service.logged_in
    assert not service.client.fingerprint.activated
    status = await service.status()
    assert status["mode"] == "alt" and ALT_MODE_NOTICE in status["notices"]

    alt_cookie = f"SESSDATA=altsess; bili_jct={'a' * 32}; DedeUserID=555"
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in(mid=555)))
    await service.import_cookies(alt_cookie, "alt-rt")
    rows = await accounts(db)
    assert [(r.mode, r.mid, r.target_mid, r.is_current) for r in rows] == [
        (AccountMode.MAIN, MID, MID, False),
        (AccountMode.ALT, 555, MID, True),
    ]

    await service.switch_mode(AccountMode.MAIN)
    assert service.client.credential is not None
    assert service.client.credential.cookies["SESSDATA"] == SESSDATA
    assert service.client.fingerprint == main_fp

    again = await service.switch_mode(AccountMode.ALT)
    assert again.target_mid == MID
    assert len(await accounts(db)) == 2


async def test_refresh_if_needed_persists_new_cookies(
    service: AccountService, db: Database, settings: Settings, bili_mock: respx.MockRouter
) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    await service.import_cookies(COOKIE, OLD_REFRESH)
    install_refresh(bili_mock)
    assert await service.refresh_if_needed() is True
    assert service.client.credential is not None
    assert service.client.credential.refresh_token == NEW_REFRESH
    row = (await accounts(db))[0]
    cipher = CredentialCipher(settings.app_secret_key)
    token = cipher.decrypt_str(row.refresh_token_enc, f"account:{row.id}:refresh_token".encode())
    assert token == NEW_REFRESH


async def test_refresh_not_needed(service: AccountService, bili_mock: respx.MockRouter) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    await service.import_cookies(COOKIE, OLD_REFRESH)
    install_refresh(bili_mock, refresh=False)
    assert await service.refresh_if_needed() is False
    assert not bili_mock["cookie_refresh"].called


async def test_refresh_skipped_without_token(
    service: AccountService, bili_mock: respx.MockRouter
) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    await service.import_cookies(COOKIE)
    install_refresh(bili_mock)
    assert await service.refresh_if_needed(force=True) is False
    assert not bili_mock["cookie_info"].called


async def test_refresh_failure_asks_for_relogin(
    service: AccountService, bili_mock: respx.MockRouter
) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    await service.import_cookies(COOKIE, OLD_REFRESH)
    install_refresh(bili_mock)
    bili_mock["cookie_refresh"].mock(return_value=httpx.Response(200, json=envelope(None, 86095)))
    assert await service.refresh_if_needed() is False
    status = await service.status()
    assert any("重新扫码" in n for n in status["notices"])
    assert service.client.credential is not None
    assert service.client.credential.refresh_token == OLD_REFRESH


async def test_circuit_state_persisted_and_restored(
    service: AccountService, db: Database, settings: Settings, bili_mock: respx.MockRouter
) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=envelope(None, -352, "风控")))
    with pytest.raises(RiskControlError):
        await service.client.nav()
    async with db.read() as session:
        stored = await get_value(session, CIRCUIT_KEY)
    assert stored["state"] == "open" and stored["reason"] == "code -352"
    restarted = BiliClient(rate=1000)
    try:
        await AccountService(db, CredentialCipher(settings.app_secret_key), restarted).start()
        assert restarted.breaker.status()["state"] == "open"
    finally:
        await restarted.aclose()
    assert (await service.status())["circuit"]["notice"]
