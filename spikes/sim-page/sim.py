"""Simulated bilibili origin for M0 (used by spikes/hook/run.py --sim).

Every request in the browser context is answered locally via Playwright routes;
anything not matched is aborted, so the simulated run never touches bilibili.
  https://www.bilibili.com/video/<bvid>/          -> static/page.html (SSR-like, inline __playinfo__)
  https://www.bilibili.com/sim/*                  -> static/*
  https://api.bilibili.com/x/player/wbi/playurl   -> "original" playurl (tracks on the simulated CDN)
  https://api.bilibili.com/x/v2/dm/wbi/web/seg.so -> "original" danmaku
  https://api.bilibili.com/x/v2/reply/wbi/main    -> "original" comments
  https://upos-sz-mirrorsim.bilivideo.com/<id>.m4s-> mock NAS /media/track/<id> (same Range semantics as a CDN)
"""
import copy, json, os, sys, time
import httpx

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "danmaku"))
import dm_pb2  # noqa: E402

BVID = "BV1Sim4y1M0x"
CDN_KEY = "__cdn_" + BVID
AID, CID = 900000000, 900000001
CDN = "https://upos-sz-mirrorsim.bilivideo.com"
ORIG_TITLE = "（模拟）B站原视频标题"


def build_fixtures(nas):
    c = httpx.Client(base_url=nas)
    pu = c.get("/compat/playurl", params={"bvid": CDN_KEY, "mode": "direct"}).json()["data"]
    deadline = int(time.time()) + 7200
    for kind in ("video", "audio"):
        for t in pu["dash"][kind]:
            tid = t["baseUrl"].rsplit("/", 1)[1]
            u = f"{CDN}/upgcxcode/sim/{tid}.m4s?e=sim&deadline={deadline}&os=upos&og=sim"
            t["baseUrl"] = t["base_url"] = u
            t["backupUrl"] = t["backup_url"] = [u]
    pu["from"], pu["result"] = "local", "suee"
    view = {"bvid": BVID, "aid": AID, "cid": CID, "title": ORIG_TITLE, "desc": "（模拟）原站简介",
            "duration": pu["dash"]["duration"], "owner": {"mid": 1, "name": "模拟UP主"},
            "pages": [{"cid": CID, "page": 1, "part": ORIG_TITLE, "duration": pu["dash"]["duration"]}]}
    state = {"aid": AID, "bvid": BVID, "p": 1, "videoData": view, "error": {}}
    dm = dm_pb2.DmSegMobileReply()
    for i in range(0, pu["dash"]["duration"], 4):
        e = dm.elems.add(); e.id = 1000 + i; e.idStr = str(e.id); e.progress = i * 1000 + 700
        e.mode = 1; e.fontsize = 25; e.color = 0x88CCFF; e.content = f"（模拟）原站弹幕 {i}s"
    reply = c.get("/compat/reply/main", params={"bvid": BVID, "oid": AID}).json()
    s = json.dumps(reply, ensure_ascii=False).replace("[NAS] 本地评论测试：这条评论来自 mock NAS", "（模拟）原站评论") \
        .replace("[NAS] 归档评论", "（模拟）原站评论").replace("Bili-Archive NAS", "模拟用户")
    html = open(os.path.join(HERE, "static", "page.html"), encoding="utf-8").read()
    html = (html.replace("{{TITLE}}", ORIG_TITLE).replace("{{DESC}}", view["desc"])
            .replace("{{PLAYINFO}}", json.dumps({"code": 0, "message": "0", "ttl": 1, "data": pu}, ensure_ascii=False))
            .replace("{{INITIAL_STATE}}", json.dumps(state, ensure_ascii=False)))
    return {"html": html, "playurl": pu, "dm": dm.SerializeToString(), "reply": s}


async def install(ctx, nas, hc, stats):
    fx = build_fixtures(nas)
    stats.update({"aborted": [], "served": 0})
    jh = {"content-type": "application/json; charset=utf-8",
          "access-control-allow-origin": "https://www.bilibili.com", "access-control-allow-credentials": "true"}

    async def catch_all(route):
        stats["aborted"].append(route.request.url[:200])
        await route.abort()

    async def page(route):
        stats["served"] += 1
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=fx["html"])

    async def static(route):
        name = route.request.url.split("/sim/", 1)[1].split("?")[0]
        await route.fulfill(path=os.path.join(HERE, "static", name))

    async def api(route):
        u = route.request.url
        if route.request.method == "OPTIONS":
            return await route.fulfill(status=204, headers={**jh, "access-control-allow-headers": "*"})
        if "/x/player/wbi/playurl" in u or "/x/player/playurl" in u:
            body = json.dumps({"code": 0, "message": "0", "ttl": 1, "data": fx["playurl"]}, ensure_ascii=False)
            return await route.fulfill(status=200, headers=jh, body=body)
        if "/seg.so" in u:
            return await route.fulfill(status=200, headers={**jh, "content-type": "application/octet-stream"}, body=fx["dm"])
        if "/x/v2/reply/" in u:
            return await route.fulfill(status=200, headers=jh, body=fx["reply"])
        stats["aborted"].append(u[:200])
        await route.abort()

    async def cdn(route):
        req = route.request
        cors = {"access-control-allow-origin": "https://www.bilibili.com", "access-control-allow-headers": "range",
                "access-control-expose-headers": "Content-Range, Content-Length"}
        if req.method == "OPTIONS":
            return await route.fulfill(status=204, headers=cors)
        tid = req.url.split("/upgcxcode/sim/", 1)[1].split(".m4s")[0]
        h = {}
        rng = await req.header_value("range")
        if rng:
            h["Range"] = rng
        r = await hc.get(f"{nas}/media/track/{tid}", headers=h)
        hdr = {**cors, **{k: v for k, v in r.headers.items() if k in ("content-type", "content-range", "accept-ranges")}}
        await route.fulfill(status=r.status_code, headers=hdr, body=r.content)

    # Playwright: the most recently registered matching route wins -> catch-all first.
    await ctx.route("**/*", catch_all)
    await ctx.route("https://www.bilibili.com/video/**", page)
    await ctx.route("https://www.bilibili.com/sim/**", static)
    await ctx.route("https://api.bilibili.com/**", api)
    await ctx.route(CDN + "/**", cdn)
    return f"https://www.bilibili.com/video/{BVID}/"
