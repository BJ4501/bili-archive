"""Put an ffmpeg-split fMP4 pair (spikes/fmp4/split.py) into the mock NAS library.
Used when real CDN m4s cannot be fetched (e.g. risk-blocked), and for the
non-DASH fallback test.

  python ingest_synthetic.py --bvid BV... --cid 123 --title "[NAS] ..." --src in.mp4 [--view view.json]
"""
import argparse, json, os, shutil, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "fmp4"))
import split  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--bvid", required=True); ap.add_argument("--cid", type=int, required=True)
ap.add_argument("--aid", type=int, default=0)
ap.add_argument("--title", required=True); ap.add_argument("--src", required=True)
ap.add_argument("--view"); ap.add_argument("--quality", type=int, default=32)
ap.add_argument("--id-base", type=int, default=1000)
a = ap.parse_args()
d = os.path.join(HERE, "data", "library", a.bvid)
os.makedirs(d, exist_ok=True)
res = split.split(a.src, os.path.join(d, "_split"), a.quality)
tracks = []
for i, kind in enumerate(("video", "audio")):
    desc = res[kind]
    fn = f"{kind}_{desc['id']}_{desc['codecid']}.m4s"
    shutil.move(desc.pop("path"), os.path.join(d, fn))
    tracks.append({"id": a.id_base + i, "kind": kind, "file": fn, "desc": desc,
                   "sidx_check": split.check_sidx(os.path.join(d, fn))})
shutil.rmtree(os.path.join(d, "_split"))
view = json.load(open(a.view)) if a.view else None
meta = {"bvid": a.bvid, "cid": a.cid, "aid": a.aid, "title": a.title,
        "duration": max(t["desc"]["duration_s"] for t in tracks), "view": view, "playurl": None,
        "source": "synthetic (ffmpeg split, non-DASH fallback path)", "tracks": tracks}
json.dump(meta, open(os.path.join(d, "meta.json"), "w"), ensure_ascii=False, indent=1)
print(json.dumps(tracks, indent=1, ensure_ascii=False))
