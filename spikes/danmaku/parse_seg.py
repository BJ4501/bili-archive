"""Parse a seg.so (DmSegMobileReply) file: python parse_seg.py file.pb [...]"""
import sys, collections
sys.path.insert(0, __import__("os").path.dirname(__file__))
import dm_pb2
for path in sys.argv[1:]:
    r = dm_pb2.DmSegMobileReply(); r.ParseFromString(open(path, "rb").read())
    print(path, "elems:", len(r.elems), "state:", r.state, "ai_flags:", len(r.ai_flag.dm_flags), "colorfulSrc:", len(r.colorfulSrc))
    used = collections.Counter()
    for e in r.elems:
        for f, _ in e.ListFields(): used[f.name] += 1
    print(" fields present:", dict(used))
    for e in list(r.elems)[:5]:
        print("  ", e.id, e.progress, e.mode, e.fontsize, hex(e.color), e.midHash, repr(e.content), e.ctime, e.weight, e.pool, e.idStr, e.attr)
