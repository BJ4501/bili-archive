"""Summarise run JSONs: startup (nav -> first 'playing'), playurl timing, seek recovery,
segment throughput. python metrics.py run1 run2 ..."""
import json, os, statistics, sys
RUNS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "runs")


def m(name):
    r = json.load(open(os.path.join(RUNS, name + ".json")))
    ev = r.get("events", [])
    first = lambda f: next((e for e in ev if f(e)), None)
    play = first(lambda e: e["type"] == "media" and e["name"] == "playing")
    pu = first(lambda e: e.get("kind") == "playurl")
    gm = [e for e in ev if e["type"] == "gm" and "track" in e["url"]]
    net = [n for n in r["net"] if (".m4s" in n["url"] or "bili-archive.invalid" in n["url"])
           and n["method"] != "OPTIONS" and n.get("bytes")]
    out = {"run": name, "playing": r["playing"], "startup_ms": play and play["t"],
           "playurl_req_ms": pu and pu["t"], "playurl_delayed": pu and pu.get("delayed"),
           "seek_recover_ms": (r.get("seek") or {}).get("recover_ms"),
           "playinfo_seen_by_page": (r.get("state") or {}).get("hasPlayinfo")}
    if gm:
        b = sum(e["bytes"] for e in gm); t = sum(e["rtt"] + e["decode"] for e in gm)
        out.update(seg_n=len(gm), seg_MB=round(b / 1e6, 1), seg_MBps=round(b / 1e6 / (t / 1000), 1),
                   seg_ms_per_MB=round(t / (b / 1e6), 1), b64_overhead=round(r["bridge"]["b64_bytes"] / max(1, r["bridge"]["bytes"]), 2))
    elif net:
        b = sum(n["bytes"] for n in net); t = sum(n["dur_ms"] or 0 for n in net)
        out.update(seg_n=len(net), seg_MB=round(b / 1e6, 1), seg_MBps=round(b / 1e6 / (t / 1000), 1) if t else None,
                   seg_ms_per_MB=round(t / (b / 1e6), 1) if b else None)
    return out


if __name__ == "__main__":
    rows = [m(n) for n in sys.argv[1:]]
    for r in rows:
        print(json.dumps(r, ensure_ascii=False))
    groups = {}
    for r in rows:
        groups.setdefault(r["run"].rsplit("-", 1)[0], []).append(r)
    for g, rs in groups.items():
        if len(rs) > 1:
            med = lambda k: statistics.median([x[k] for x in rs if x.get(k) is not None]) if any(x.get(k) is not None for x in rs) else None
            print(f"MEDIAN {g}: startup {med('startup_ms')} ms, seek {med('seek_recover_ms')} ms, seg {med('seg_MBps')} MB/s ({med('seg_ms_per_MB')} ms/MB)")
