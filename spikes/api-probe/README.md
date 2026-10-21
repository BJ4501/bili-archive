# api-probe — live anonymous API probe
`../.venv/bin/python probe.py --bvid BV... [--items spi ticket nav wbiview playurl dmseg reply playerv2 media]`
One request per item, >= 5 s apart, anonymous (only buvid/bili_ticket cookies a browser would also get). Any HTTP 412 or code -352/-412 marks the item `risk-blocked` (no retry). Results: `data/probe-<bvid>.json`, raw responses `data/raw/`.
