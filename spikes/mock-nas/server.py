"""Minimal mock NAS for M0 (PRD §5.2 compat API + /media/track Range).

Library layout (created by ingest_*.py):
  data/library/<bvid>/meta.json   {"bvid","cid","title","duration","view": {...} | null,
                                   "playurl": {...original playurl data...} | null,
                                   "tracks": [{"id","kind","file","desc":{...}}]}
  data/library/<bvid>/<file>.m4s  CDN raw bytes (or ffmpeg-split fMP4)

  python server.py [--port 8765]
"""
import argparse, json, os, re, time, copy
from aiohttp import web
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "danmaku"))
import dm_pb2  # noqa: E402

LIB = os.path.join(HERE, "data", "library")
PLACEHOLDER = "https://bili-archive.invalid/track/{id}"
MARK_DM = "[NAS] 本地弹幕测试"
MARK_REPLY = "[NAS] 本地评论测试：这条评论来自 mock NAS"
CORS = {
    "Access-Control-Allow-Origin": "https://www.bilibili.com",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": "Range, Authorization",
    "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length",
}
STATS = {"track_requests": 0, "track_bytes": 0}


def load():
    lib = {}
    if os.path.isdir(LIB):
        for bv in os.listdir(LIB):
            p = os.path.join(LIB, bv, "meta.json")
            if os.path.exists(p):
                m = json.load(open(p))
                m["_dir"] = os.path.join(LIB, bv)
                lib[bv] = m
    return lib


LIBRARY = load()
TRACKS = {str(t["id"]): (m, t) for m in LIBRARY.values() for t in m["tracks"]}


def ok(data):
    return web.json_response({"code": 0, "message": "0", "ttl": 1, "data": data}, headers=CORS)


def get_video(req):
    """Resolve by bvid, or by oid (= cid for danmaku, = aid for comments) as in PRD §5.2."""
    m = LIBRARY.get(req.query.get("bvid", ""))
    oid = req.query.get("oid")
    if not m and oid:
        m = next((v for k, v in LIBRARY.items() if not k.startswith("__")
                  and oid in (str(v.get("aid")), str(v.get("cid")))), None)
    if not m:
        raise web.HTTPNotFound(text=json.dumps({"code": 404, "message": "not archived"}), headers=CORS)
    return m


async def lookup(req):
    m = LIBRARY.get(req.query.get("bvid", ""))
    if not m:
        return web.json_response({"code": 404, "message": "not archived"}, status=404, headers=CORS)
    return ok({"archived": True, "bvid": m["bvid"], "cids": [m["cid"]], "title": m["title"], "remote_status": "ok"})


def dash_entry(t, mode, base):
    d = t["desc"]
    url = PLACEHOLDER.format(id=t["id"]) if mode == "proxy" else f"{base}/media/track/{t['id']}"
    sb = d["segment_base"]
    e = {
        "id": d["id"], "baseUrl": url, "base_url": url, "backupUrl": [url], "backup_url": [url],
        "bandwidth": d["bandwidth"], "mimeType": d["mimeType"], "mime_type": d["mimeType"],
        "codecs": d["codecs"], "width": d.get("width", 0), "height": d.get("height", 0),
        "frameRate": d.get("frameRate", ""), "frame_rate": d.get("frameRate", ""),
        "sar": d.get("sar", ""), "startWithSap": 1, "start_with_sap": 1,
        "SegmentBase": {"Initialization": sb["initialization"], "indexRange": sb["index_range"]},
        "segment_base": {"initialization": sb["initialization"], "index_range": sb["index_range"]},
        "codecid": d["codecid"],
    }
    return e


QN_DESC = {16: ("360P 流畅", "mp4", "360P"), 32: ("480P 清晰", "flv480", "480P"),
           64: ("720P 准高清", "flv720", "720P"), 80: ("1080P 高清", "flv", "1080P")}


async def playurl(req):
    m = get_video(req)
    mode = req.query.get("mode", "proxy")
    base = f"{req.scheme}://{req.host}"
    vids = [t for t in m["tracks"] if t["kind"] == "video"]
    auds = [t for t in m["tracks"] if t["kind"] == "audio"]
    qns = sorted({t["desc"]["id"] for t in vids}, reverse=True)
    orig = copy.deepcopy(m.get("playurl") or {})
    data = orig or {"from": "local", "result": "suee", "message": "", "seek_param": "start",
                    "seek_type": "offset", "video_codecid": 7, "last_play_time": 0, "last_play_cid": 0}
    q = qns[0]
    desc, fmt, disp = QN_DESC.get(q, (f"{q}", "flv", f"{q}"))
    data.update({
        "quality": q, "format": fmt, "timelength": int(m["duration"] * 1000),
        "accept_format": ",".join(QN_DESC.get(x, ("", "flv", ""))[1] for x in qns),
        "accept_description": [QN_DESC.get(x, (str(x),))[0] for x in qns],
        "accept_quality": qns,
        "support_formats": [{"quality": x, "format": QN_DESC.get(x, ("", "flv", ""))[1],
                             "new_description": QN_DESC.get(x, (str(x),))[0],
                             "display_desc": QN_DESC.get(x, ("", "", str(x)))[2], "superscript": "",
                             "codecs": sorted({t["desc"]["codecs"] for t in vids if t["desc"]["id"] == x})}
                            for x in qns],
    })
    data.pop("durl", None)
    dash = data.get("dash") or {}
    dash.update({"duration": int(m["duration"]), "minBufferTime": 1.5, "min_buffer_time": 1.5,
                 "video": [dash_entry(t, mode, base) for t in vids],
                 "audio": [dash_entry(t, mode, base) for t in auds],
                 "dolby": {"type": 0, "audio": None}, "flac": None})
    data["dash"] = dash
    return ok(data)


async def view(req):
    m = get_video(req)
    v = copy.deepcopy(m.get("view") or {})
    v.update({"bvid": m["bvid"], "title": m["title"]})
    v.setdefault("cid", m["cid"])
    v["desc"] = "[NAS] 这是 mock NAS 返回的简介（M0 spike）"
    if v.get("pages"):
        v["pages"][0]["part"] = m["title"]
    return ok(v)


async def dm_seg(req):
    m = get_video(req)
    seg = int(req.query.get("segment_index", "1"))
    lo, hi = (seg - 1) * 360_000, seg * 360_000
    r = dm_pb2.DmSegMobileReply()
    now = int(time.time())
    items = [(1500 + i * 3000, f"{MARK_DM} #{i + 1}") for i in range(int(m["duration"] // 3))]
    items.insert(0, (500, MARK_DM))
    for i, (ms, text) in enumerate(items):
        if not (lo <= ms < hi):
            continue
        e = r.elems.add()
        e.id = 9_000_000_000_000_000 + i
        e.idStr = str(e.id)
        e.progress, e.mode, e.fontsize = ms, (5 if i == 0 else 1), 25
        e.color = 0xFF6699 if i == 0 else 0xFFFFFF
        e.midHash, e.content, e.ctime, e.weight, e.pool = "deadbeef", text, now, 10, 0
    return web.Response(body=r.SerializeToString(), content_type="application/octet-stream", headers=CORS)


def make_reply(rpid, oid, msg, uname, like, ctime):
    return {
        "rpid": rpid, "oid": oid, "type": 1, "mid": 1, "root": 0, "parent": 0, "dialog": 0,
        "count": 0, "rcount": 0, "state": 0, "fansgrade": 0, "attr": 0, "ctime": ctime,
        "mid_str": "1", "oid_str": str(oid), "rpid_str": str(rpid), "root_str": "0", "parent_str": "0",
        "dialog_str": "0", "like": like, "action": 0, "invisible": False,
        "member": {"mid": "1", "uname": uname, "sex": "保密", "sign": "",
                   "avatar": "https://i0.hdslb.com/bfs/face/member/noface.jpg",
                   "rank": "10000", "face_nft_new": 0, "is_senior_member": 0,
                   "level_info": {"current_level": 6, "current_min": 0, "current_exp": 0, "next_exp": 0},
                   "pendant": {"pid": 0, "name": "", "image": "", "expire": 0, "image_enhance": "", "image_enhance_frame": ""},
                   "nameplate": {"nid": 0, "name": "", "image": "", "image_small": "", "level": "", "condition": ""},
                   "official_verify": {"type": -1, "desc": ""},
                   "vip": {"vipType": 0, "vipDueDate": 0, "dueRemark": "", "accessStatus": 0, "vipStatus": 0,
                           "vipStatusWarn": "", "themeType": 0,
                           "label": {"path": "", "text": "", "label_theme": "", "text_color": "", "bg_style": 0,
                                     "bg_color": "", "border_color": ""},
                           "avatar_subscript": 0, "nickname_color": ""},
                   "fans_detail": None, "user_sailing": None, "user_sailing_v2": {}, "is_contractor": False,
                   "contract_desc": "", "nft_interaction": None, "avatar_item": {}},
        "content": {"message": msg, "members": [], "emote": {}, "jump_url": {}, "max_line": 6},
        "replies": [], "card_label": None,
        "up_action": {"like": False, "reply": False},
        "assist": 0, "folder": {"has_folded": False, "is_folded": False, "rule": ""},
        "dynamic_id_str": "0", "note_cvid_str": "0", "track_info": "",
        "reply_control": {"max_line": 6, "time_desc": "NAS 归档", "location": ""},
    }


async def reply_main(req):
    m = get_video(req)
    oid = int(req.query.get("oid") or m.get("aid") or 0)
    now = int(time.time())
    replies = [make_reply(9_100_000_000 + i, oid, MARK_REPLY if i == 0 else f"[NAS] 归档评论 #{i}",
                          "Bili-Archive NAS", 100 - i, now - i * 3600) for i in range(5)]
    data = {
        "cursor": {"is_begin": True, "prev": 0, "next": 0, "is_end": True, "mode": 3, "mode_text": "热门评论",
                   "all_count": len(replies), "support_mode": [2, 3], "name": "热门评论",
                   "pagination_reply": {}, "session_id": ""},
        "replies": replies, "top_replies": [], "top": None,
        "upper": {"mid": 1, "top": None, "vote": None},
        "config": {"showtopic": 1, "show_up_flag": True, "read_only": False},
        "control": {"input_disable": False, "root_input_text": "发一条友善的评论", "child_input_text": "",
                    "giveup_input_text": "", "screenshot_icon_state": 0, "upload_picture_icon_state": 0,
                    "answer_guide_text": "", "answer_guide_icon_url": "", "answer_guide_ios_url": "",
                    "answer_guide_android_url": "", "bg_text": "", "empty_page": None,
                    "show_type": 1, "show_text": "", "web_selection": False, "disable_jump_emote": False},
        "note": 1, "esports_grade_card": None, "callbackx": "", "effects": {"preloading": ""},
    }
    return ok(data)


async def reply_reply(req):
    return ok({"page": {"num": 1, "size": 10, "count": 0}, "replies": [], "root": None, "upper": {"mid": 1}})


async def track(req):
    tid = req.match_info["id"]
    if tid not in TRACKS:
        raise web.HTTPNotFound(headers=CORS)
    m, t = TRACKS[tid]
    path = os.path.join(m["_dir"], t["file"])
    size = os.path.getsize(path)
    rng = req.headers.get("Range")
    ctype = t["desc"]["mimeType"]
    if req.method == "OPTIONS":
        return web.Response(status=204, headers=CORS)
    if rng:
        mm = re.match(r"bytes=(\d+)-(\d*)", rng)
        start = int(mm.group(1)); end = int(mm.group(2)) if mm.group(2) else size - 1
        end = min(end, size - 1)
        with open(path, "rb") as f:
            f.seek(start); body = f.read(end - start + 1)
        STATS["track_requests"] += 1; STATS["track_bytes"] += len(body)
        return web.Response(status=206, body=body, content_type=ctype, headers={
            **CORS, "Content-Range": f"bytes {start}-{end}/{size}", "Accept-Ranges": "bytes"})
    STATS["track_requests"] += 1; STATS["track_bytes"] += size
    return web.FileResponse(path, headers={**CORS, "Accept-Ranges": "bytes", "Content-Type": ctype})


async def stats(req):
    return web.json_response(STATS)


def app():
    a = web.Application()
    a.router.add_get("/compat/lookup", lookup)
    a.router.add_get("/compat/playurl", playurl)
    a.router.add_get("/compat/view", view)
    a.router.add_get("/compat/dm/seg.so", dm_seg)
    a.router.add_get("/compat/reply/main", reply_main)
    a.router.add_get("/compat/reply/reply", reply_reply)
    a.router.add_route("*", "/media/track/{id}", track)
    a.router.add_get("/_stats", stats)
    return a


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    print("library:", {k: [t["id"] for t in v["tracks"]] for k, v in LIBRARY.items()})
    web.run_app(app(), host=args.host, port=args.port)
