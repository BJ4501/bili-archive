from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Annotated

import pytest
import respx
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from bili_archive.api.deps import require_scope
from bili_archive.app import create_app
from bili_archive.config import Settings
from bili_archive.db.models import ApiToken
from bili_archive.tokens import SCOPE_ENQUEUE, SCOPE_READ, TOKEN_PREFIX, hash_token

PASSWORD = "admin-pass-123"
MISSING_TRACK = "/media/track/999"


Enqueuer = Annotated[ApiToken | None, Depends(require_scope(SCOPE_ENQUEUE))]


def _probe_app(app: FastAPI) -> None:
    @app.get("/probe/enqueue")
    async def probe(token: Enqueuer) -> dict:
        return {"token": None if token is None else token.id}


@pytest.fixture
def api(settings: Settings, bili_mock: respx.MockRouter) -> Iterator[TestClient]:
    app = create_app(settings.model_copy(update={"admin_password": PASSWORD}))
    _probe_app(app)
    with TestClient(app) as client:
        yield client


@pytest.fixture
def admin(api: TestClient) -> TestClient:
    assert api.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200
    return api


def create(admin: TestClient, name: str = "chrome", scopes: list[str] | None = None) -> dict:
    resp = admin.post("/api/tokens", json={"name": name, "scopes": scopes or [SCOPE_READ]})
    assert resp.status_code == 201, resp.text
    return resp.json()


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def signed(api: TestClient, token_id: int, path: str = MISSING_TRACK) -> str:
    signer = api.app.state.url_signer
    return signer.url("", path, token_id, datetime.now(UTC))


def test_tokens_require_admin(api: TestClient) -> None:
    assert api.get("/api/tokens").status_code == 401
    assert api.post("/api/tokens", json={"name": "x"}).status_code == 401
    assert api.delete("/api/tokens/1").status_code == 401


async def test_create_list_revoke_stores_only_hash(admin: TestClient) -> None:
    created = create(admin, scopes=[SCOPE_ENQUEUE, SCOPE_READ, SCOPE_READ])
    plaintext = created["token"]
    assert plaintext.startswith(TOKEN_PREFIX) and len(plaintext) > 40
    assert created["scopes"] == [SCOPE_ENQUEUE, SCOPE_READ]
    async with admin.app.state.db.read() as session:
        row = await session.scalar(select(ApiToken))
    assert row.hash == hash_token(plaintext) and plaintext not in row.hash

    listed = admin.get("/api/tokens").json()["items"]
    assert [t["id"] for t in listed] == [created["id"]]
    assert "token" not in listed[0] and "hash" not in listed[0] and listed[0]["active"]

    revoked = admin.delete(f"/api/tokens/{created['id']}").json()
    assert revoked["active"] is False and revoked["revoked_at"]
    again = admin.delete(f"/api/tokens/{created['id']}").json()
    assert again["revoked_at"] == revoked["revoked_at"]
    assert admin.delete("/api/tokens/999").status_code == 404


@pytest.mark.parametrize("scopes", [[], ["admin"], [SCOPE_READ, "us:write"]])
def test_invalid_scopes_rejected(admin: TestClient, scopes: list[str]) -> None:
    assert admin.post("/api/tokens", json={"name": "x", "scopes": scopes}).status_code == 422


def test_bearer_scope_enforced(admin: TestClient) -> None:
    reader = create(admin, "reader", [SCOPE_READ])["token"]
    enqueuer = create(admin, "enqueuer", [SCOPE_ENQUEUE])
    admin.post("/api/auth/logout")
    admin.cookies.clear()
    assert admin.get("/probe/enqueue", headers=bearer(reader)).status_code == 401
    resp = admin.get("/probe/enqueue", headers=bearer(enqueuer["token"]))
    assert resp.status_code == 200 and resp.json() == {"token": enqueuer["id"]}
    unauthorized = admin.get("/probe/enqueue")
    assert unauthorized.status_code == 401
    assert unauthorized.headers["www-authenticate"] == "Bearer"
    assert admin.get(MISSING_TRACK, headers=bearer(reader)).status_code == 404
    assert admin.get(MISSING_TRACK, headers=bearer(enqueuer["token"])).status_code == 401
    assert admin.get(MISSING_TRACK, headers=bearer("ba_unknown")).status_code == 401


def test_admin_session_passes_scope_check(admin: TestClient) -> None:
    assert admin.get("/probe/enqueue").json() == {"token": None}


def test_signed_url_bound_to_token_and_revocation(admin: TestClient) -> None:
    reader = create(admin, "reader", [SCOPE_READ])
    enqueuer = create(admin, "enqueuer", [SCOPE_ENQUEUE])
    url = signed(admin, reader["id"])
    admin.post("/api/auth/logout")
    admin.cookies.clear()
    assert admin.get(url).status_code == 404
    assert admin.get(url.replace(f"tid={reader['id']}", f"tid={enqueuer['id']}")).status_code == 401
    assert admin.get(signed(admin, enqueuer["id"])).status_code == 401
    assert admin.get(signed(admin, reader["id"], "/media/track/998")).status_code == 404
    assert admin.get(url.replace(MISSING_TRACK, "/media/track/998", 1)).status_code == 401

    assert admin.post("/api/auth/login", json={"password": PASSWORD}).status_code == 200
    admin.delete(f"/api/tokens/{reader['id']}")
    admin.post("/api/auth/logout")
    admin.cookies.clear()
    assert admin.get(url).status_code == 401
    assert admin.get(MISSING_TRACK, headers=bearer(reader["token"])).status_code == 401
