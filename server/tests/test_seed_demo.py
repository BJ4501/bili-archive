import asyncio
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from bili_archive.bili.dm import parse_segment

from .e2e_server import OutboundRequestError, build_app, refusing_transport
from .seed_demo import XSS, seed


@pytest.fixture(scope="module")
def demo(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, Path, dict[str, Any]]:
    root = tmp_path_factory.mktemp("demo")
    config, data = root / "config", root / "data"
    return config, data, asyncio.run(seed(config, data))


@pytest.fixture
def api(demo: tuple[Path, Path, dict[str, Any]], tmp_path: Path) -> Iterator[TestClient]:
    config, data, info = demo
    with TestClient(build_app(config, data, tmp_path / "no-dist")) as client:
        login = client.post("/api/auth/login", json={"password": info["password"]})
        assert login.status_code == 200
        yield client


def test_seeded_library(api: TestClient, demo: tuple[Path, Path, dict[str, Any]]) -> None:
    info = demo[2]
    listing = api.get("/api/videos").json()
    assert listing["total"] == 5
    assert {v["bvid"] for v in listing["items"]} == set(info["videos"].values())
    statuses = {v["remote_status"] for v in listing["items"]}
    assert {"normal", "deleted", "invisible"} <= statuses
    assert any(XSS in (v["title"] or "") for v in listing["items"])

    detail = api.get(f"/api/videos/{info['videos']['main']}").json()
    pages = {p["cid"]: p for p in detail["pages"]}
    assert pages[info["cids"]["main_p1_old"]]["removed_at"] is not None
    codecs = {t["codecid"] for t in pages[info["cids"]["main_p1"]]["media_tracks"]}
    assert codecs == {0, 7, 12}
    assert len(detail["revisions"]) == 2


def test_seeded_covers_and_search(api: TestClient) -> None:
    items = api.get("/api/videos").json()["items"]
    assert all(v["cover"] for v in items)
    for v in items:
        response = api.get(v["cover"], params={"w": 320})
        assert response.status_code == 200 and response.content[:2] == b"\xff\xd8"
    found = api.get("/api/videos", params={"q": "onerror"}).json()["items"]
    assert found and all(v["bvid"] in {i["bvid"] for i in items} for v in found)


def test_seeded_track_range(api: TestClient, demo: tuple[Path, Path, dict[str, Any]]) -> None:
    info = demo[2]
    detail = api.get(f"/api/videos/{info['videos']['main']}").json()
    track = detail["pages"][1]["media_tracks"][0]
    response = api.get(f"/media/track/{track['id']}", headers={"Range": "bytes=0-99"})
    assert response.status_code == 206 and len(response.content) == 100
    assert response.headers["content-range"].endswith(f"/{track['size']}")
    mpd = api.get(f"/api/pages/{info['cids']['main_p1']}/manifest.mpd")
    assert mpd.status_code == 200 and "hvc1" in mpd.text
    subtitles = api.get(f"/api/pages/{info['cids']['main_p1']}/subtitles").json()
    assert [s["lang"] for s in subtitles] == ["zh-CN"]
    vtt = api.get(subtitles[0]["url"])
    assert vtt.headers["content-type"].startswith("text/vtt") and "第一句字幕" in vtt.text


def test_seeded_danmaku_comments_ops(
    api: TestClient, demo: tuple[Path, Path, dict[str, Any]]
) -> None:
    info = demo[2]
    windows = [
        api.get(f"/api/pages/{info['cids']['main_p2']}/danmaku", params={"from": a, "to": a + 360})
        for a in (0, 360, 720)
    ]
    assert all(w.json()["count"] > 0 for w in windows)
    comments = api.get(f"/api/videos/{info['videos']['main']}/comments").json()
    assert comments["items"][0]["top"] and comments["next_cursor"] == "20"
    assert any(c["up_like"] and c["emotes"] for c in comments["items"])
    jobs = {j["status"] for j in api.get("/api/jobs").json()["items"]}
    assert {"queued", "failed", "succeeded"} <= jobs
    levels = {e["level"] for e in api.get("/api/logs").json()["items"]}
    assert {"INFO", "WARNING", "ERROR"} <= levels
    tokens = api.get("/api/tokens").json()
    assert sorted(t["revoked_at"] is None for t in tokens["items"]) == [False, True, True]
    folders = api.get("/api/folders", params={"remote": "false"}).json()["folders"]
    assert len(folders) == 2 and not any(f["monitored"] for f in folders)


def test_seeded_search(api: TestClient, demo: tuple[Path, Path, dict[str, Any]]) -> None:
    info = demo[2]

    def search(q: str, type: str) -> list[dict[str, Any]]:
        return api.get("/api/search", params={"q": q, "type": type}).json()["items"]

    for q in ("彩虹", "彩虹桥"):
        hits = search(q, "danmaku")
        assert [h["content"] for h in hits] == ["彩虹桥打卡 到此一游", "🌈彩虹桥再见"]
        assert hits[0]["cid"] == info["cids"]["main_p2"] and hits[0]["page_no"] == 2
        assert hits[1]["highlights"] == [[1, 1 + len(q)]]
    comments = [h["content"] for h in search("彩虹", "comment")]
    assert comments == ["彩虹桥下的第一条评论", f"彩虹评论{XSS}"]
    assert [h["bvid"] for h in search("彩虹桥", "comment")] == [info["videos"]["deleted"]]
    assert any(XSS in h["content"] for h in search("弹幕", "danmaku"))


def test_seeded_compat(api: TestClient, demo: tuple[Path, Path, dict[str, Any]]) -> None:
    info = demo[2]
    auth = {"Authorization": f"Bearer {info['token']}"}
    bvid, cid = info["videos"]["main"], int(info["cids"]["main_p1"])
    lookup = api.get("/compat/lookup", params={"bvid": bvid}, headers=auth).json()["data"]
    page = next(p for p in lookup["pages"] if p["cid"] == cid)
    assert page["has_media"] and page["subtitles"] == [{"lan": "zh-CN", "lan_doc": "中文（中国）"}]
    view = api.get("/compat/view", params={"bvid": bvid}, headers=auth).json()["data"]
    assert view["title"] == lookup["title"] and view["owner"]["name"] == "演示UP主"
    assert [p["cid"] for p in view["pages"]] == [cid, int(info["cids"]["main_p2"])]
    assert view["honor_reply"]["honor"][0]["aid"] == lookup["aid"]
    playurl = api.get("/compat/playurl", params={"bvid": bvid, "cid": cid}, headers=auth)
    assert playurl.json()["data"]["accept_quality"] == [64, 32, 16]


def test_seeded_compat_dm_and_replies(
    api: TestClient, demo: tuple[Path, Path, dict[str, Any]]
) -> None:
    info = demo[2]
    auth = {"Authorization": f"Bearer {info['token']}"}
    aid, cid = info["aids"]["main"], info["cids"]["main_p2"]
    segments = [
        api.get(
            "/compat/dm/seg.so", params={"oid": cid, "pid": aid, "segment_index": i}, headers=auth
        )
        for i in (1, 2, 3, 4)
    ]
    assert [len(parse_segment(s.content).elems) > 0 for s in segments[:3]] == [True] * 3
    assert segments[3].status_code == 304
    main = api.get("/compat/reply/main", params={"oid": aid, "mode": 3}, headers=auth).json()
    data = main["data"]
    assert [r["content"]["message"] for r in data["top_replies"]] == ["置顶评论：欢迎观看"]
    assert len(data["replies"]) == 20 and not data["cursor"]["is_end"]
    assert data["cursor"]["all_count"] == 39 and data["control"]["show_type"] == 1
    nested = next(r for r in data["replies"] if str(r["rpid"]) == info["reply_root"])
    assert [s["rpid"] for s in nested["replies"]] == [202, 201]
    root = {"oid": aid, "root": info["reply_root"]}
    sub = api.get("/compat/reply/reply", params=root, headers=auth).json()["data"]
    assert [r["rpid"] for r in sub["replies"]] == [201, 202] and sub["page"]["count"] == 2


def test_e2e_server_cors_origin(demo: tuple[Path, Path, dict[str, Any]], tmp_path: Path) -> None:
    config, data, _ = demo
    origin = "https://www.bilibili.com"
    app = build_app(config, data, tmp_path / "no-dist", [origin])
    with TestClient(app) as client:
        resp = client.options(
            "/compat/lookup",
            headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
        )
    assert resp.headers["access-control-allow-origin"] == origin


def test_seed_refuses_existing_db(demo: tuple[Path, Path, dict[str, Any]]) -> None:
    with pytest.raises(SystemExit):
        asyncio.run(seed(demo[0], demo[1]))


def test_refusing_transport() -> None:
    with (
        httpx.Client(transport=refusing_transport()) as client,
        pytest.raises(OutboundRequestError),
    ):
        client.get("https://api.bilibili.com/x/web-interface/nav")


def test_e2e_server_userscript(demo: tuple[Path, Path, dict[str, Any]], tmp_path: Path) -> None:
    config, data, _ = demo
    script = tmp_path / "bili-archive.user.js"
    script.write_text("// ==UserScript==\n// @updateURL __BA_BASE_URL__/u.js\n// ==/UserScript==\n")
    with TestClient(build_app(config, data, tmp_path / "no-dist", userscript=script)) as client:
        resp = client.get("/userscript/bili-archive.user.js")
    assert resp.status_code == 200 and "http://testserver/u.js" in resp.text


def test_unarchived_video_is_unknown(
    api: TestClient, demo: tuple[Path, Path, dict[str, Any]]
) -> None:
    info = demo[2]
    auth = {"Authorization": f"Bearer {info['token']}"}
    bvid = info["unarchived"]["bvid"]
    assert bvid not in info["videos"].values()
    resp = api.get("/compat/lookup", params={"bvid": bvid}, headers=auth)
    assert resp.status_code == 404


def test_seeded_read_only_token(demo: tuple[Path, Path, dict[str, Any]], tmp_path: Path) -> None:
    config, data, info = demo
    auth = {"Authorization": f"Bearer {info['read_only_token']}"}
    with TestClient(build_app(config, data, tmp_path / "no-dist")) as api:
        lookup = api.get("/compat/lookup", params={"bvid": info["videos"]["main"]}, headers=auth)
        bvid = info["unarchived"]["bvid"]
        enqueue = api.post("/compat/enqueue", params={"bvid": bvid}, headers=auth)
    assert lookup.status_code == 200
    assert enqueue.status_code == 403


def test_seeded_m3_samples(api: TestClient, demo: tuple[Path, Path, dict[str, Any]]) -> None:
    main = demo[2]["videos"]["main"]
    assert len(api.get(f"/api/videos/{main}/stats/series").json()["items"]) >= 10
    assert len(api.get("/api/stats/series", params={"metrics": "videos"}).json()["items"]) >= 10
    queued = api.get("/api/jobs", params={"status": "queued", "priority": 4}).json()["items"]
    assert {j["type"] for j in queued} == {"danmaku_history", "comment_full"}
