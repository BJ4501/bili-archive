"""Throughput micro-benchmark from inside the (simulated) www.bilibili.com page:
sequential Range reads of a 1080p NAS track via
  route  : page fetch(placeholder) -> Playwright route -> NAS     (network-level proxy)
  bridge : page -> expose_function (base64) -> NAS -> ArrayBuffer  (emulated GM_xmlhttpRequest)
  direct : page fetch('http://<host>:<port>/media/track/..')       (PRD direct mode, no TLS)
python bench.py [--chunk-mb 1 2 4] [--lan-host 172.30.0.2:8766]
"""
import argparse, asyncio, base64, json, os, sys, time
import httpx
from playwright.async_api import async_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "sim-page")); sys.path.insert(0, os.path.join(HERE, ".."))
import sim  # noqa
from common.bili import UA  # noqa

JS = """async ([mode, url, chunk, total]) => {
  const out = {mode, chunk, bytes: 0, n: 0, ms: 0, err: null};
  const t0 = performance.now();
  try {
    for (let off = 0; off < total; off += chunk) {
      const range = `bytes=${off}-${Math.min(off + chunk, total) - 1}`;
      let buf;
      if (mode === 'bridge') {
        const r = await window.__m0_gm({url, range});
        const bin = atob(r.b64); const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        buf = u8.buffer;
      } else {
        const r = await fetch(url, {headers: {Range: range}});
        if (r.status !== 206) throw new Error('status ' + r.status);
        buf = await r.arrayBuffer();
      }
      out.bytes += buf.byteLength; out.n++;
    }
  } catch (e) { out.err = String(e); }
  out.ms = performance.now() - t0;
  out.MBps = out.bytes / 1e6 / (out.ms / 1000);
  return out;
}"""


async def main(a):
    nas = "http://127.0.0.1:8765"
    hc = httpx.AsyncClient(timeout=60)
    total = 24 * 1024 * 1024
    res = []
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=False, args=a.chrome_arg)
        ctx = await b.new_context(user_agent=UA)
        if a.grant:
            cdp = await b.new_browser_cdp_session()
            for perm in a.grant:
                try:
                    await cdp.send("Browser.setPermission", {"permission": {"name": perm}, "setting": "granted",
                                                             "origin": "https://www.bilibili.com"})
                    print("granted", perm, flush=True)
                except Exception as e:
                    print("grant failed", perm, str(e)[:200], flush=True)
        await sim.install(ctx, nas, hc, {})

        async def gm(req):
            url = req["url"].replace("https://bili-archive.invalid/", nas + "/media/")
            r = await hc.get(url, headers={"Range": req["range"]})
            return {"status": r.status_code, "headers": {}, "b64": base64.b64encode(r.content).decode()}
        await ctx.expose_function("__m0_gm", gm)

        async def route_ph(route):
            r = await hc.get(route.request.url.replace("https://bili-archive.invalid/", nas + "/media/"),
                             headers={"Range": await route.request.header_value("range") or ""})
            if route.request.method == "OPTIONS":
                return await route.fulfill(status=204, headers={"access-control-allow-origin": "*", "access-control-allow-headers": "range"})
            await route.fulfill(status=r.status_code, body=r.content, headers={
                "access-control-allow-origin": "https://www.bilibili.com", "content-range": r.headers.get("content-range", "")})
        await ctx.route("https://bili-archive.invalid/**", route_ph)
        # let direct-mode requests to the NAS bypass the simulated-origin catch-all
        for h in [nas] + ([f"http://{a.lan_host}"] if a.lan_host else []):
            await ctx.route(h + "/**", lambda route: route.continue_())
        page = await ctx.new_page()
        page.on("console", lambda m: m.type in ("error", "warning") and "sim-player" not in m.text and print("console:", m.type, m.text[:400], flush=True))
        await page.goto(f"https://www.bilibili.com/video/{sim.BVID}/", wait_until="domcontentloaded")
        await page.evaluate("document.querySelector('video') && document.querySelector('video').pause()")
        targets = [("route", "https://bili-archive.invalid/track/1000"), ("bridge", "https://bili-archive.invalid/track/1000"),
                   ("direct-127.0.0.1", nas + "/media/track/1000")]
        if a.lan_host:
            targets.append((f"direct-{a.lan_host}", f"http://{a.lan_host}/media/track/1000"))
        for chunk_mb in a.chunk_mb:
            for name, url in targets:
                if a.only and not any(name.startswith(o) for o in a.only):
                    continue
                mode = "bridge" if name == "bridge" else "fetch"
                print("->", name, chunk_mb, flush=True)
                try:
                    r = await asyncio.wait_for(page.evaluate(JS, [mode, url, int(chunk_mb * 1024 * 1024), total]), a.timeout)
                except asyncio.TimeoutError:
                    r = {"err": "timeout 40s (no response; e.g. blocked/permission prompt)", "chunk": chunk_mb}
                r["mode"] = name
                res.append(r)
                print(json.dumps(r), flush=True)
        await b.close()
    json.dump(res, open(os.path.join(HERE, "data", "runs", a.out + ".json"), "w"), indent=1)

ap = argparse.ArgumentParser()
ap.add_argument("--chunk-mb", type=float, nargs="+", default=[0.5, 1, 4])
ap.add_argument("--lan-host")
ap.add_argument("--chrome-arg", action="append", default=[])
ap.add_argument("--only", nargs="*")
ap.add_argument("--out", default="bench")
ap.add_argument("--timeout", type=int, default=40)
ap.add_argument("--grant", nargs="*", help="CDP permission names to grant to https://www.bilibili.com")
asyncio.run(main(ap.parse_args()))
