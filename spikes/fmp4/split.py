"""Non-DASH fallback (F-DL-4): split a progressive MP4 into DASH-style fMP4
tracks (ftyp+moov | sidx | moof/mdat...) with ffmpeg -c copy, then compute
segment_base (initialization / index_range) on our side and derive codecs /
bandwidth / frame_rate with ffprobe, producing a playurl-like track description.

  python split.py input.mp4 outdir [--quality 32]
Also usable as a library: describe(path, kind) -> dict
"""
import json, os, struct, subprocess, sys

CODECID = {"h264": 7, "hevc": 12, "av1": 13}


def boxes(path):
    """Top-level ISO-BMFF boxes: [(type, offset, size)]"""
    out = []
    with open(path, "rb") as f:
        size_total = os.fstat(f.fileno()).st_size
        off = 0
        while off < size_total:
            f.seek(off)
            hdr = f.read(16)
            size, typ = struct.unpack(">I4s", hdr[:8])
            if size == 1:
                size = struct.unpack(">Q", hdr[8:16])[0]
            elif size == 0:
                size = size_total - off
            out.append((typ.decode("latin1"), off, size))
            off += size
    return out


def find_child(buf, path):
    """Find nested box payload by path like ['moov','trak',...] (first match)."""
    def walk(b, p):
        i = 0
        while i + 8 <= len(b):
            size, typ = struct.unpack(">I4s", b[i:i + 8])
            hdr = 8
            if size == 1:
                size = struct.unpack(">Q", b[i + 8:i + 16])[0]; hdr = 16
            if size < 8:
                return None
            if typ.decode("latin1") == p[0]:
                payload = b[i + hdr:i + size]
                if len(p) == 1:
                    return payload
                skip = {"stsd": 8, "avc1": 78, "hvc1": 78, "hev1": 78, "av01": 78, "mp4a": 28}.get(p[0], 0)
                r = walk(payload[skip:], p[1:])
                if r is not None:
                    return r
            i += size
        return None
    return walk(buf, path)


def codec_string(init_bytes, codec_name):
    stsd = ["moov", "trak", "mdia", "minf", "stbl", "stsd"]
    if codec_name == "h264":
        avcc = find_child(init_bytes, stsd + ["avc1", "avcC"])
        return "avc1.%02x%02x%02x" % (avcc[1], avcc[2], avcc[3])
    if codec_name == "aac":
        return "mp4a.40.2"
    if codec_name == "av1":
        return "av01"  # spike: not needed
    return codec_name


def ffprobe(path):
    j = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", path],
                       capture_output=True, text=True, check=True).stdout
    return json.loads(j)


def describe(path, kind, quality=32, track_id=None):
    bx = boxes(path)
    types = [b[0] for b in bx]
    moov = next(b for b in bx if b[0] == "moov")
    sidx = next((b for b in bx if b[0] == "sidx"), None)
    init_end = moov[1] + moov[2] - 1
    with open(path, "rb") as f:
        init = f.read(init_end + 1)
    pr = ffprobe(path)
    st = pr["streams"][0]
    dur = float(pr["format"]["duration"])
    size = os.path.getsize(path)
    d = {
        "id": quality if kind == "video" else 30280,
        "codecid": CODECID.get(st["codec_name"], 0) if kind == "video" else 0,
        "codecs": codec_string(init, st["codec_name"]),
        "bandwidth": int(size * 8 / dur),
        "mimeType": "video/mp4" if kind == "video" else "audio/mp4",
        "duration_s": dur,
        "size": size,
        "top_level_boxes": types[:6] + (["..."] if len(types) > 6 else []),
        "segment_base": {
            "initialization": f"0-{init_end}",
            "index_range": f"{sidx[1]}-{sidx[1] + sidx[2] - 1}" if sidx else None,
        },
    }
    if kind == "video":
        num, den = map(int, st["avg_frame_rate"].split("/"))
        d.update(width=st["width"], height=st["height"], frameRate=str(round(num / den, 3)).rstrip("0").rstrip("."), sar="1:1")
    return d


def split(src, outdir, quality=32):
    os.makedirs(outdir, exist_ok=True)
    flags = "+frag_keyframe+empty_moov+default_base_moof+global_sidx"
    res = {}
    for kind, sel in (("video", ["-map", "0:v:0", "-an"]), ("audio", ["-map", "0:a:0", "-vn"])):
        out = os.path.join(outdir, f"{kind}.m4s")
        extra = ["-frag_duration", "2000000"] if kind == "audio" else []  # ~2s audio fragments
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, *sel, "-c", "copy", "-f", "mp4",
                        "-movflags", flags, *extra, out], check=True)
        res[kind] = describe(out, kind, quality)
        res[kind]["path"] = out
    return res


if __name__ == "__main__":
    src, outdir = sys.argv[1], sys.argv[2]
    q = int(sys.argv[sys.argv.index("--quality") + 1]) if "--quality" in sys.argv else 32
    print(json.dumps(split(src, outdir, q), indent=1, ensure_ascii=False))


def check_sidx(path):
    """Verify every sidx reference points at a moof box. Returns (n_refs, ok)."""
    bx = boxes(path)
    moofs = {o for t, o, s in bx if t == "moof"}
    _, off, size = next(b for b in bx if b[0] == "sidx")
    with open(path, "rb") as f:
        f.seek(off); b = f.read(size)
    ver = b[8]
    p = 12 + 8  # fullbox hdr + ref_id + timescale
    if ver == 0:
        first = struct.unpack(">I", b[p + 4:p + 8])[0]; p += 8
    else:
        first = struct.unpack(">Q", b[p + 8:p + 16])[0]; p += 16
    p += 2
    n = struct.unpack(">H", b[p:p + 2])[0]; p += 2
    pos = off + size + first
    ok = True
    for _ in range(n):
        ref = struct.unpack(">I", b[p:p + 4])[0] & 0x7FFFFFFF
        ok &= pos in moofs
        pos += ref; p += 12
    return n, ok and pos == os.path.getsize(path) - sum(s for t, o, s in bx if t == "mfra")
