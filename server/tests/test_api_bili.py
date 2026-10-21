import logging
from collections.abc import Iterator

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from bili_archive.admin import SESSION_COOKIE, AdminAuth, check_password, hash_password
from bili_archive.app import create_app
from bili_archive.config import Settings

from .bili_fixtures import (
    BILI_JCT,
    MID,
    QR_KEY,
    SESSDATA,
    envelope,
    install_login,
    nav_logged_in,
    qr_poll_response,
)

PASSWORD = "admin-pass-123"


@pytest.fixture
def app_settings(settings: Settings) -> Settings:
    return settings.model_copy(update={"admin_password": PASSWORD, "rate_limit_rps": 1000})


@pytest.fixture
def api(app_settings: Settings, bili_mock: respx.MockRouter) -> Iterator[TestClient]:
    with TestClient(create_app(app_settings)) as client:
        yield client


@pytest.fixture
def admin(api: TestClient) -> TestClient:
    assert api.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200
    return api


def test_password_hashing() -> None:
    stored = hash_password("s3cret")
    assert check_password("s3cret", stored)
    assert not check_password("wrong", stored)
    assert not check_password("s3cret", "garbage")


def test_session_tokens(app_settings: Settings) -> None:
    auth = AdminAuth(app_settings)
    auth._hash = hash_password(PASSWORD)
    token = auth.issue(now=1000)
    assert auth.validate(token, now=1001)
    assert not auth.validate(token, now=1000 + 8 * 86400)
    assert not auth.validate(token[:-2] + "xx", now=1001)
    assert not auth.validate("", now=1001)
    auth._hash = hash_password("changed")
    assert not auth.validate(token, now=1001)


def test_login_wrong_password(api: TestClient) -> None:
    resp = api.post("/api/auth/login", json={"password": "nope"})
    assert resp.status_code == 401
    assert SESSION_COOKIE not in resp.cookies


def test_bili_endpoints_require_admin(api: TestClient) -> None:
    assert api.get("/api/bili/status").status_code == 401
    assert api.post("/api/bili/qrcode").status_code == 401
    assert api.post("/api/bili/cookie", json={"cookie": "x"}).status_code == 401
    assert api.put("/api/bili/mode", json={"mode": "alt"}).status_code == 401


def test_logout(admin: TestClient) -> None:
    admin.post("/api/auth/logout")
    assert admin.get("/api/bili/status").status_code == 401


def test_generated_admin_password_logged_once(
    settings: Settings, bili_mock: respx.MockRouter, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING, logger="bili_archive.admin")
    with TestClient(create_app(settings)) as client:
        lines = [r.getMessage() for r in caplog.records if "generated admin password" in r.message]
        assert len(lines) == 1
        password = lines[0].rsplit(" ", 1)[1]
        assert client.post("/api/auth/login", json={"password": password}).status_code == 200
    caplog.clear()
    with TestClient(create_app(settings)) as client:
        assert not [r for r in caplog.records if "generated admin password" in r.message]
        assert client.post("/api/auth/login", json={"password": password}).status_code == 200


def test_status(admin: TestClient) -> None:
    body = admin.get("/api/bili/status").json()
    assert body["mode"] == "main"
    assert body["status"] == "logged_out"
    assert body["logged_in"] is False
    assert body["circuit"]["state"] == "closed"
    assert body["rate_limit_rps"] == 1000


def test_qrcode_flow(admin: TestClient, bili_mock: respx.MockRouter) -> None:
    install_login(bili_mock)
    created = admin.post("/api/bili/qrcode").json()
    assert created["key"] == QR_KEY
    assert created["svg"].lstrip().startswith("<?xml") or "<svg" in created["svg"]
    assert created["expires_in"] == 180
    bili_mock["qr_poll"].mock(side_effect=[qr_poll_response(86090), qr_poll_response(0)])
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    assert admin.get(f"/api/bili/qrcode/{QR_KEY}/status").json()["state"] == "scanned"
    assert admin.get(f"/api/bili/qrcode/{QR_KEY}/status").json()["state"] == "success"
    status = admin.get("/api/bili/status").json()
    assert status["logged_in"] and status["mid"] == MID and status["auto_refresh"]
    assert SESSDATA not in str(status)
    assert admin.get("/api/bili/qrcode/unknown/status").status_code == 404


def test_cookie_import(admin: TestClient, bili_mock: respx.MockRouter) -> None:
    bili_mock["nav"].mock(return_value=httpx.Response(200, json=nav_logged_in()))
    resp = admin.post(
        "/api/bili/cookie",
        json={"cookie": f"SESSDATA={SESSDATA}; bili_jct={BILI_JCT}", "refresh_token": "rt"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["warnings"] == []
    assert body["status"]["logged_in"] and body["status"]["mid"] == MID
    assert SESSDATA not in resp.text and BILI_JCT not in resp.text
    bad = admin.post("/api/bili/cookie", json={"cookie": "foo=bar"})
    assert bad.status_code == 422


def test_mode_switch(admin: TestClient) -> None:
    body = admin.put("/api/bili/mode", json={"mode": "alt", "target_mid": 42}).json()
    assert body["mode"] == "alt" and body["target_mid"] == 42
    assert any("公开" in n for n in body["notices"])
    assert admin.put("/api/bili/mode", json={"mode": "main"}).json()["mode"] == "main"
    assert admin.put("/api/bili/mode", json={"mode": "x"}).status_code == 422
    assert admin.put("/api/bili/mode", json={"mode": "alt", "target_mid": -1}).status_code == 422


def test_risk_control_maps_to_503(admin: TestClient, bili_mock: respx.MockRouter) -> None:
    install_login(bili_mock)
    bili_mock["qr_generate"].mock(return_value=httpx.Response(200, json=envelope(None, -352)))
    assert admin.post("/api/bili/qrcode").status_code == 503
    assert admin.post("/api/bili/qrcode").status_code == 503
    assert bili_mock["qr_generate"].call_count == 1
    assert admin.get("/api/bili/status").json()["circuit"]["state"] == "open"
