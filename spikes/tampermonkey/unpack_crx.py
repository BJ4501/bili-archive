"""Unpack a CRX3 file: python -I unpack_crx.py in.crx outdir"""
import io, struct, sys, zipfile
b = open(sys.argv[1], "rb").read()
assert b[:4] == b"Cr24", b[:4]
ver, hlen = struct.unpack("<II", b[4:12])
zipfile.ZipFile(io.BytesIO(b[12 + hlen:])).extractall(sys.argv[2])
print("crx version", ver, "->", sys.argv[2])
