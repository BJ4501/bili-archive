from collections.abc import Iterator
from pathlib import Path

import pytest
import respx
from fastapi.testclient import TestClient

from bili_archive.api.userscript import render_userscript
from bili_archive.app import create_app
from bili_archive.config import Settings
from bili_archive.settings_store import update_overrides

from .conftest import TEST_SECRET

URL = "/userscript/bili-archive.user.js"
PLACEHOLDER_URL = "__BA_BASE_URL__/userscript/bili-archive.user.js"
SCRIPT = f"""// ==UserScript==
// @name         Bili-Archive
// @version      0.1.0
// @updateURL    {PLACEHOLDER_URL}
// @downloadURL  {PLACEHOLDER_URL}
// ==/UserScript==
const keep = "__BA_BASE_URL__";
"""


@pytest.fixture
def script(tmp_path: Path) -> Path:
    path = tmp_path / "bili-archive.user.js"
    path.write_text(SCRIPT, encoding="utf-8")
    return path


def _client(settings: Settings, path: Path | None) -> TestClient:
    return TestClient(create_app(settings.model_copy(update={"userscript_path": path})))


@pytest.fixture
def api(settings: Settings, script: Path, bili_mock: respx.MockRouter) -> Iterator[TestClient]:
    with _client(settings, script) as client:
        yield client


def test_userscript_path_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_SECRET_KEY", TEST_SECRET)
    assert Settings().userscript_path is None
    monkeypatch.setenv("USERSCRIPT_PATH", "/app/userscript/bili-archive.user.js")
    assert Settings().userscript_path == Path("/app/userscript/bili-archive.user.js")


def test_userscript_served_without_auth_with_request_base(api: TestClient) -> None:
    response = api.get(URL)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/javascript; charset=utf-8"
    assert "// @updateURL    http://testserver/userscript/bili-archive.user.js" in response.text
    assert "// @downloadURL  http://testserver/userscript/bili-archive.user.js" in response.text
    assert 'const keep = "__BA_BASE_URL__";' in response.text


def test_userscript_uses_public_base_url(api: TestClient) -> None:
    async def configure() -> None:
        app = api.app
        await update_overrides(
            app.state.db, app.state.settings, {"public_base_url": "https://nas.example.org/"}
        )

    api.portal.call(configure)
    text = api.get(URL).text
    assert "// @updateURL    https://nas.example.org/userscript/bili-archive.user.js" in text


def test_userscript_head(api: TestClient) -> None:
    response = api.head(URL)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/javascript")


@pytest.mark.parametrize("configured", [False, True])
def test_userscript_missing_is_404(
    settings: Settings, tmp_path: Path, bili_mock: respx.MockRouter, configured: bool
) -> None:
    path = tmp_path / "absent.user.js" if configured else None
    with _client(settings, path) as client:
        response = client.get(URL)
    assert response.status_code == 404


def test_userscript_with_web_dist_is_not_spa(
    settings: Settings, script: Path, tmp_path: Path, bili_mock: respx.MockRouter
) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<div id=app></div>")
    app_settings = settings.model_copy(update={"userscript_path": script, "web_dist_dir": dist})
    with TestClient(create_app(app_settings)) as client:
        assert client.get(URL).text.startswith("// ==UserScript==")
        assert client.get("/userscript/other.js").status_code == 404


def test_render_userscript_without_header_is_unchanged() -> None:
    assert render_userscript("x = '__BA_BASE_URL__'", "http://a") == "x = '__BA_BASE_URL__'"
