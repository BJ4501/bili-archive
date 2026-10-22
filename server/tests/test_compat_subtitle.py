import json

import pytest
from fastapi.testclient import TestClient

from .compat_fixtures import BCC, CID, CID_P2, ENQUEUER, bearer


def test_subtitle_stored_bcc_returned_as_is(compat_api: TestClient) -> None:
    resp = compat_api.get(f"/compat/subtitle/{CID}/zh-CN.json", headers=bearer())
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("application/json")
    assert resp.json() == BCC


def test_subtitle_converted_from_vtt(compat_api: TestClient) -> None:
    resp = compat_api.get(f"/compat/subtitle/{CID}/ai-en.json", headers=bearer())
    body = json.loads(resp.content)
    assert resp.status_code == 200 and body["lang"] == "ai-en"
    assert [(c["from"], c["to"], c["content"]) for c in body["body"]] == [
        (c["from"], c["to"], c["content"]) for c in BCC["body"]
    ]


@pytest.mark.parametrize(
    ("path", "status", "code"),
    [
        (f"/compat/subtitle/{CID}/en-US.json", 404, -404),
        (f"/compat/subtitle/{CID_P2}/zh-CN.json", 404, -404),
        ("/compat/subtitle/1/zh-CN.json", 404, -404),
        (f"/compat/subtitle/{CID}/zh.CN.json", 400, -400),
        (f"/compat/subtitle/{CID}/..x.json", 400, -400),
    ],
)
def test_subtitle_errors(compat_api: TestClient, path: str, status: int, code: int) -> None:
    resp = compat_api.get(path, headers=bearer())
    assert resp.status_code == status and resp.json()["code"] == code


def test_subtitle_requires_read(compat_api: TestClient) -> None:
    path = f"/compat/subtitle/{CID}/zh-CN.json"
    assert compat_api.get(path).status_code == 401
    assert compat_api.get(path, headers=bearer(ENQUEUER)).status_code == 403
