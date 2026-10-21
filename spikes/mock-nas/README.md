# mock-nas
aiohttp server implementing the PRD §5.2 compat endpoints with B站-shaped payloads:
`/compat/lookup`, `/compat/playurl` (camelCase + snake_case, placeholder `https://bili-archive.invalid/track/{id}` in proxy mode),
`/compat/view`, `/compat/dm/seg.so` (protobuf, marker danmaku `[NAS] 本地弹幕测试`),
`/compat/reply/main` (marker comment), `/compat/reply/reply`, `/media/track/{id}` (Range → 206).

```sh
../.venv/bin/python ingest_synthetic.py --bvid BV1Sim4y1M0x --cid 900000001 --aid 900000000 \
   --title "[NAS] Bili-Archive 本地归档测试视频" --src ../fmp4/data/nas.mp4 --quality 80 --id-base 1000
./restart.sh            # 127.0.0.1:8765 ; ./restart.sh --host 0.0.0.0 --port 8766 for a LAN instance
```
Library: `data/library/<bvid>/meta.json` + `*.m4s` (git-ignored). Real CDN bytes could not be fetched (412), see report.
