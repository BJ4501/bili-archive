from collections.abc import Iterator
from pathlib import Path

import pytest
import respx
from fastapi.testclient import TestClient

from bili_archive.app import create_app
from bili_archive.config import Settings

from .conftest import TEST_SECRET

INDEX = "<!doctype html><div id=app></div>"
BVID = "BV1ASnE65EWM"


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text(INDEX)
    (root / "assets" / "index-abc.js").write_text("console.log(1)")
    (root / "favicon.svg").write_text("<svg/>")
    (tmp_path / "secret.txt").write_text("nope")
    return root


def _client(settings: Settings, dist: Path | None) -> TestClient:
    return TestClient(create_app(settings.model_copy(update={"web_dist_dir": dist})))


@pytest.fixture
def web(settings: Settings, dist: Path, bili_mock: respx.MockRouter) -> Iterator[TestClient]:
    with _client(settings, dist) as client:
        yield client


def test_web_dist_dir_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_SECRET_KEY", TEST_SECRET)
    monkeypatch.setenv("WEB_DIST_DIR", "")
    assert Settings().web_dist_dir is None
    monkeypatch.setenv("WEB_DIST_DIR", "/app/web")
    assert Settings().web_dist_dir == Path("/app/web")


def test_spa_routes_return_index(web: TestClient) -> None:
    for path in ("/", "/login", "/admin/jobs", f"/watch/{BVID}", "/watch/anything?p=2"):
        response = web.get(path)
        assert response.status_code == 200, path
        assert response.text == INDEX
        assert response.headers["content-type"].startswith("text/html")
        assert response.headers["cache-control"] == "no-cache"
    assert web.head(f"/watch/{BVID}").status_code == 200


def test_assets_and_public_files(web: TestClient) -> None:
    asset = web.get("/assets/index-abc.js")
    assert asset.status_code == 200 and asset.text == "console.log(1)"
    assert "immutable" in asset.headers["cache-control"]
    assert web.get("/favicon.svg").text == "<svg/>"
    for path in ("/assets/missing.js", "/assets/%2e%2e/index.html", "/assets/"):
        missing = web.get(path)
        assert missing.status_code == 404, path
        assert missing.headers["content-type"] == "application/json"
    assert web.get("/%2e%2e/secret.txt").text == INDEX


def test_reserved_paths_keep_json_404(web: TestClient) -> None:
    for path in ("/api/x", "/api", "/media/x", "/compat/view", "/userscript/x.js", "/metrics/x"):
        response = web.get(path)
        assert response.status_code == 404, path
        assert response.json() == {"detail": "Not Found"}
    assert web.post("/api/x").status_code == 404
    assert web.post("/login").status_code == 404
    assert web.delete("/api/health").status_code == 405


def test_endpoint_404_and_auth_unchanged(web: TestClient) -> None:
    assert web.get(f"/api/videos/{BVID}").status_code == 401
    assert web.post("/api/auth/login", json={"password": "x"}).status_code == 401
    assert web.get("/api/health").json()["status"] == "ok"
    assert web.get("/media/track/1").status_code == 401


def test_openapi_and_docs(web: TestClient) -> None:
    spec = web.get("/openapi.json")
    assert spec.status_code == 200 and "/api/health" in spec.json()["paths"]
    assert "/watch/{bvid}" not in spec.json()["paths"]
    assert "swagger" in web.get("/docs").text.lower()
    assert web.get("/redoc").status_code == 200


def test_missing_dist_still_starts(
    settings: Settings, tmp_path: Path, bili_mock: respx.MockRouter
) -> None:
    with _client(settings, tmp_path / "absent") as client:
        assert client.get("/api/health").json()["status"] == "ok"
        response = client.get(f"/watch/{BVID}")
        assert response.status_code == 404 and response.json() == {"detail": "web ui not built"}
        assert client.get("/").status_code == 404
        assert client.get("/api/x").json() == {"detail": "Not Found"}


def test_not_hosted_by_default(settings: Settings, bili_mock: respx.MockRouter) -> None:
    with _client(settings, None) as client:
        assert client.get("/").status_code == 404
        assert client.get(f"/watch/{BVID}").status_code == 404
