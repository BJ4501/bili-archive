import httpx
import pytest
from fastapi.testclient import TestClient

from .compat_fixtures import BVID, CID, bearer

ORIGIN = "https://www.bilibili.com"


def preflight(api: TestClient, path: str, method: str, origin: str = ORIGIN) -> httpx.Response:
    return api.options(
        path,
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": method,
            "Access-Control-Request-Headers": "authorization,range",
        },
    )


@pytest.mark.parametrize(
    ("path", "method"),
    [
        (f"/compat/lookup?bvid={BVID}", "GET"),
        (f"/compat/playurl?bvid={BVID}&cid={CID}", "GET"),
        (f"/compat/subtitle/{CID}/zh-CN.json", "GET"),
        (f"/compat/enqueue?bvid={BVID}", "POST"),
    ],
)
def test_compat_preflight_allows_bilibili(compat_api: TestClient, path: str, method: str) -> None:
    resp = preflight(compat_api, path, method)
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == ORIGIN
    assert method in resp.headers["access-control-allow-methods"]
    allowed = resp.headers["access-control-allow-headers"].lower()
    assert "authorization" in allowed and "range" in allowed


def test_compat_preflight_rejects_other_origin(compat_api: TestClient) -> None:
    resp = preflight(compat_api, f"/compat/lookup?bvid={BVID}", "GET", "https://evil.example")
    assert resp.status_code == 400
    assert "access-control-allow-origin" not in resp.headers


def test_compat_responses_carry_cors_headers(compat_api: TestClient) -> None:
    ok = compat_api.get(f"/compat/lookup?bvid={BVID}", headers={**bearer(), "Origin": ORIGIN})
    assert ok.headers["access-control-allow-origin"] == ORIGIN
    denied = compat_api.get(f"/compat/lookup?bvid={BVID}", headers={"Origin": ORIGIN})
    assert denied.status_code == 401 and denied.headers["access-control-allow-origin"] == ORIGIN
