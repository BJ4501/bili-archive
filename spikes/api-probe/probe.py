"""Live anonymous API probe (M0). One request per item, >=5s apart, no retries:
an item that hits HTTP 412 / code -352/-412 is recorded as risk-blocked and skipped.

  python probe.py --bvid BV... [--items spi ticket wbiview playurl dmseg reply playerv2 media]
Outputs: data/probe-<bvid>.json (+ raw responses data/raw/*)
"""
import argparse, hashlib, hmac, json, math, os, sys, time, urllib.parse
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "danmaku"))
from common import bili  # noqa: E402
from common.bili import RiskBlocked, get, client, wbi_sign, keys_from_nav  # noqa: E402

bili.MIN_INTERVAL = 5.0
RAW = os.path.join(HERE, "data", "raw")
os.makedirs(RAW, exist_ok=True)
R = {"items": {}}


def save(name, content):
    p = os.path.join(RAW, name)
    open(p, "wb" if isinstance(content, bytes) else "w").write(content)
    return os.path.relpath(p, HERE)


def item(name):
    def deco(fn):
        def run(ctx):
            try:
                R["items"][name] = {"status": "ok", **(fn(ctx) or {})}
            except RiskBlocked as e:
                R["items"][name] = {"status": "risk-blocked", "detail": str(e)}
            except Exception as e:
                R["items"][name] = {"status": "error", "detail": f"{type(e).__name__}: {e}"[:400]}
            print(name, json.dumps(R["items"][name], ensure_ascii=False)[:300], flush=True)
        run.__name__ = name
        return run
    return deco


@item("spi")
def spi(ctx):
    j = get("https://api.bilibili.com/x/frontend/finger/spi", tag="spi").json()
    d = j["data"]
    # a browser stores these as cookies; b_nut = first-visit unix time
    client().cookies.set("buvid3", d["b_3"], domain=".bilibili.com")
    client().cookies.set("buvid4", d["b_4"], domain=".bilibili.com")
    client().cookies.set("b_nut", str(int(time.time())), domain=".bilibili.com")
    return {"b_3": d["b_3"][:12] + "…", "b_4": d["b_4"][:12] + "…", "cookies_now": list(client().cookies.keys())}


@item("ticket")
def ticket(ctx):
    # GenWebTicket per bilibili-API-collect docs/misc/sign/bili_ticket.md
    ts = int(time.time())
    hexsign = hmac.new(b"XgwSnGZ1p", f"ts{ts}".encode(), hashlib.sha256).hexdigest()
    url = "https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket"
    bili.wait_turn("ticket")
    r = client().post(url, params={"key_id": "ec02", "hexsign": hexsign, "context[ts]": ts, "csrf": ""})
    bili.log(f"ticket POST {url} -> {r.status_code} {len(r.content)}B")
    if r.status_code == 412:
        raise RiskBlocked("HTTP 412 GenWebTicket")
    j = r.json()
    d = j.get("data") or {}
    if d.get("ticket"):
        client().cookies.set("bili_ticket", d["ticket"], domain=".bilibili.com")
        client().cookies.set("bili_ticket_expires", str(d["created_at"] + d["ttl"]), domain=".bilibili.com")
    nav = d.get("nav") or {}
    if nav.get("img"):
        ctx["wbi"] = (nav["img"].rsplit("/", 1)[1].split(".")[0], nav["sub"].rsplit("/", 1)[1].split(".")[0])
    return {"code": j.get("code"), "ttl": d.get("ttl"), "has_ticket": bool(d.get("ticket")),
            "nav_keys_in_ticket": nav, "raw": save("ticket.json", json.dumps(j, ensure_ascii=False, indent=1))}


@item("nav")
def nav(ctx):
    j = get("https://api.bilibili.com/x/web-interface/nav", tag="nav", check_code=False).json()
    ctx["wbi"] = keys_from_nav(j)
    return {"code": j["code"], "img_key": ctx["wbi"][0], "sub_key": ctx["wbi"][1]}


@item("wbiview")
def wbiview(ctx):
    p = wbi_sign({"bvid": ctx["bvid"]}, *ctx["wbi"])
    r = get("https://api.bilibili.com/x/web-interface/wbi/view", params=p, tag="wbiview")
    j = r.json()
    save(f"view-{ctx['bvid']}.json", json.dumps(j, ensure_ascii=False, indent=1))
    if j["code"] != 0:
        return {"code": j["code"], "message": j["message"]}
    d = j["data"]
    ctx.update(aid=d["aid"], cid=d["cid"], duration=d["duration"])
    return {"code": 0, "title": d["title"], "owner": d["owner"], "duration": d["duration"], "aid": d["aid"],
            "cid": d["cid"], "pages": len(d["pages"]), "copyright": d.get("copyright"),
            "top_level_keys": sorted(d.keys())}


@item("playurl")
def playurl(ctx):
    p = wbi_sign({"bvid": ctx["bvid"], "cid": ctx["cid"], "qn": 0, "fnver": 0, "fnval": 4048, "fourk": 1}, *ctx["wbi"])
    j = get("https://api.bilibili.com/x/player/wbi/playurl", params=p, tag="playurl").json()
    save(f"playurl-{ctx['bvid']}.json", json.dumps(j, ensure_ascii=False, indent=1))
    d = j["data"]
    ctx["playurl"] = d
    hosts, deadlines = set(), set()
    for t in d["dash"]["video"] + d["dash"]["audio"]:
        for u in [t["baseUrl"]] + (t.get("backupUrl") or []):
            pu = urllib.parse.urlparse(u)
            hosts.add(pu.hostname)
            q = urllib.parse.parse_qs(pu.query)
            if "deadline" in q:
                deadlines.add(int(q["deadline"][0]))
    now = int(time.time())
    return {"code": j["code"], "quality": d["quality"], "accept_quality": d["accept_quality"],
            "accept_description": d["accept_description"],
            "video_ids_codecs": sorted({(t["id"], t["codecid"], t["codecs"]) for t in d["dash"]["video"]}),
            "audio_ids": sorted({t["id"] for t in d["dash"]["audio"]}),
            "dolby": d["dash"].get("dolby"), "flac": d["dash"].get("flac"),
            "cdn_hosts": sorted(hosts), "deadline_minus_now_s": sorted({x - now for x in deadlines}),
            "data_keys": sorted(d.keys()), "dash_keys": sorted(d["dash"].keys()),
            "video_track_keys": sorted(d["dash"]["video"][0].keys())}


@item("dmseg")
def dmseg(ctx):
    import dm_pb2
    n = math.ceil(ctx["duration"] / 360)
    p = wbi_sign({"type": 1, "oid": ctx["cid"], "pid": ctx["aid"], "segment_index": 1}, *ctx["wbi"])
    r = get("https://api.bilibili.com/x/v2/dm/wbi/web/seg.so", params=p, tag="dmseg")
    save(f"dmseg-{ctx['cid']}-1.pb", r.content)
    m = dm_pb2.DmSegMobileReply(); m.ParseFromString(r.content)
    used = {}
    for e in m.elems:
        for f, _ in e.ListFields():
            used[f.name] = used.get(f.name, 0) + 1
    prog = [e.progress for e in m.elems]
    seg2 = None
    if ctx.get("check_seg2"):  # duration < 360 s -> segment 2 should be empty
        p2 = wbi_sign({"type": 1, "oid": ctx["cid"], "pid": ctx["aid"], "segment_index": 2}, *ctx["wbi"])
        r2 = get("https://api.bilibili.com/x/v2/dm/wbi/web/seg.so", params=p2, tag="dmseg2")
        m2 = dm_pb2.DmSegMobileReply(); m2.ParseFromString(r2.content)
        seg2 = {"http": r2.status_code, "bytes": len(r2.content), "elems": len(m2.elems)}
    return {"segment2": seg2, "http": r.status_code, "content_type": r.headers.get("content-type"), "bytes": len(r.content),
            "elems": len(m.elems), "fields_present": used, "state": m.state,
            "progress_ms_range": [min(prog), max(prog)] if prog else None,
            "expected_segments_ceil_dur_360": n, "sample": [e.content for e in list(m.elems)[:3]]}


@item("reply")
def reply(ctx):
    p = wbi_sign({"oid": ctx["aid"], "type": 1, "mode": 3, "pagination_str": json.dumps({"offset": ""}, separators=(",", ":")),
                  "plat": 1, "web_location": 1315875}, *ctx["wbi"])
    j = get("https://api.bilibili.com/x/v2/reply/wbi/main", params=p, tag="reply").json()
    save(f"reply-{ctx['aid']}.json", json.dumps(j, ensure_ascii=False, indent=1))
    if j["code"] != 0:
        return {"code": j["code"], "message": j["message"]}
    d = j["data"]
    rp = (d.get("replies") or [{}])[0]
    return {"code": 0, "data_keys": sorted(d.keys()), "cursor": d.get("cursor"),
            "n_replies": len(d.get("replies") or []), "n_top": len(d.get("top_replies") or []),
            "upper": d.get("upper"), "config": d.get("config"),
            "reply_keys": sorted(rp.keys()), "member_keys": sorted((rp.get("member") or {}).keys())}


@item("playerv2")
def playerv2(ctx):
    p = wbi_sign({"aid": ctx["aid"], "cid": ctx["cid"]}, *ctx["wbi"])
    j = get("https://api.bilibili.com/x/player/wbi/v2", params=p, tag="playerv2").json()
    save(f"playerv2-{ctx['cid']}.json", json.dumps(j, ensure_ascii=False, indent=1))
    d = j.get("data") or {}
    return {"code": j["code"], "subtitle": d.get("subtitle"), "need_login_subtitle": d.get("need_login_subtitle"),
            "data_keys": sorted(d.keys())}


@item("media")
def media(ctx):
    """Download the lowest-bitrate video + audio DASH tracks (raw CDN bytes)."""
    d = ctx["playurl"]
    v = min((t for t in d["dash"]["video"] if t["codecid"] == 7), key=lambda t: t["bandwidth"])
    a = min(d["dash"]["audio"], key=lambda t: t["bandwidth"])
    out = os.path.join(HERE, "data", "media", ctx["bvid"])
    os.makedirs(out, exist_ok=True)
    res = {}
    for kind, t in (("video", v), ("audio", a)):
        url = t["backupUrl"][0] if t.get("backupUrl") else t["baseUrl"]  # prefer upos backup (F-DL-2)
        r = get(url, tag=f"media-{kind}", check_code=False)
        fn = os.path.join(out, f"{kind}_{t['id']}_{t['codecid']}.m4s")
        open(fn, "wb").write(r.content)
        res[kind] = {"http": r.status_code, "bytes": len(r.content), "host": urllib.parse.urlparse(url).hostname,
                     "id": t["id"], "codecs": t["codecs"], "segment_base": t["segment_base"], "file": fn}
    json.dump({"video": v, "audio": a}, open(os.path.join(out, "tracks.json"), "w"), indent=1)
    return res


ORDER = [spi, ticket, nav, wbiview, playurl, dmseg, reply, playerv2, media]

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--bvid", required=True)
    ap.add_argument("--items", nargs="*")
    ap.add_argument("--check-seg2", action="store_true")
    a = ap.parse_args()
    ctx = {"bvid": a.bvid, "check_seg2": a.check_seg2}
    R["bvid"] = a.bvid
    R["started"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    for fn in ORDER:
        if a.items and fn.__name__ not in a.items:
            continue
        needs = {"wbiview": ["wbi"], "playurl": ["cid"], "dmseg": ["cid"], "reply": ["aid"], "playerv2": ["cid"], "media": ["playurl"]}
        miss = [k for k in needs.get(fn.__name__, []) if k not in ctx]
        if miss:
            R["items"][fn.__name__] = {"status": "skipped", "detail": f"missing {miss} (earlier item failed)"}
            print(fn.__name__, "skipped", miss)
            continue
        fn(ctx)
    json.dump(R, open(os.path.join(HERE, "data", f"probe-{a.bvid}.json"), "w"), ensure_ascii=False, indent=1)
