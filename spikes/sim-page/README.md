# sim-page — simulated bilibili origin
Because this box (US datacenter egress) receives HTTP 412 from www.bilibili.com, the hook experiments run against a
*simulated* page: `sim.py` registers Playwright routes so that `https://www.bilibili.com/video/BV1Sim4y1M0x/`,
`api.bilibili.com` playurl/seg.so/reply and a fake `upos-sz-mirrorsim.bilivideo.com` CDN are all answered locally
(catch-all route aborts everything else; nothing reaches bilibili). `static/page.html` mimics the SSR structure
(inline `__playinfo__` in `<head>`, inline `__INITIAL_STATE__`), `static/player.js` is a stand-in player
(dash.js 4.7.4 with a SegmentBase MPD built from playurl `dash`, protobuf danmaku, `<bili-comments>` shadow DOM).
It is NOT bilibili's player — results prove the hook mechanics, not bilibili player compatibility.
`npm install` here to fetch dash.js, then `cp node_modules/dashjs/dist/dash.all.min.js static/`.
