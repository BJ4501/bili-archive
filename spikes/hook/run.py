"""M0 spike runner: open a bilibili video page in Playwright Chromium with the
page-context hook (hook.js) installed via add_init_script (= document-start).

Examples:
  python run.py --bvid BV1xx --name recon                 # observe only
  python run.py --bvid BV1xx --name a1b --suppress --delay 1500
  python run.py --bvid BV1xx --name nas-route --nas --seg-mode route
  python run.py --bvid BV1xx --name nas-bridge --nas --seg-mode bridge
Results: data/runs/<name>.json, screenshots in data/screenshots/.
"""
import argparse, asyncio, base64, json, os, sys, time
import httpx
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, os.path.join(HERE, ".."))
from common.bili import UA, log as reqlog  # noqa: E402

ASSETS = os.path.join(HERE, "data", "screenshots")
RUNS = os.path.join(HERE, "data", "runs")
os.makedirs(RUNS, exist_ok=True)
os.makedirs(ASSETS, exist_ok=True)
LAST_NAV = os.path.join(HERE, "..", "common", "data", "last_nav")


def wait_nav_slot(min_gap=20):
    """Page loads fan out into many requests; keep >=min_gap s between page loads."""
    try:
        last = float(open(LAST_NAV).read())
    except Exception:
        last = 0
    d = time.time() - last
    if d < min_gap:
        time.sleep(min_gap - d)
    open(LAST_NAV, "w").write(str(time.time()))


async def main(a):
    if a.sim and not a.bvid:
        a.bvid = "BV1Sim4y1M0x"
    nas = a.nas_base.rstrip("/")
    hc = httpx.AsyncClient(timeout=60)
    net = []
    t_nav = None

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            headless=a.headless,
            args=["--autoplay-policy=no-user-gesture-required"],
        )
        ctx = await browser.new_context(
            user_agent=UA, viewport={"width": 1440, "height": 900}, locale="zh-CN",
        )
        cfg = dict(suppressPlayinfo=a.suppress, playurlDelayMs=a.delay, nas=a.nas,
                   nasBvid=a.bvid, segMode=a.seg_mode, hookWorkers=a.hook_workers)
        worker_hook = open(os.path.join(HERE, "worker-hook.js")).read()
        await ctx.add_init_script(
            f"window.__M0_CFG = {json.dumps(cfg)}; window.__M0_WORKER_HOOK = {json.dumps(worker_hook)};")
        await ctx.add_init_script(path=os.path.join(HERE, "hook.js"))

        sim_stats = {}
        if a.sim:  # fully local simulated bilibili origin (no request leaves the box)
            sys.path.insert(0, os.path.join(HERE, "..", "sim-page"))
            import sim
            a.url = await sim.install(ctx, nas, hc, sim_stats) + a.url_suffix
            a.bvid = sim.BVID

        # --- emulated GM_xmlhttpRequest: page -> Playwright -> mock NAS (base64 body)
        bridge_stats = {"calls": 0, "bytes": 0, "b64_bytes": 0}

        async def gm(req):
            url = req["url"]
            if url.startswith("https://bili-archive.invalid/"):
                url = nas + "/media/" + url.split("https://bili-archive.invalid/", 1)[1]
            elif url.startswith("/"):
                url = nas + url
            h = {"Range": req["range"]} if req.get("range") else {}
            r = await hc.get(url, headers=h)
            b64 = base64.b64encode(r.content).decode()
            bridge_stats["calls"] += 1
            bridge_stats["bytes"] += len(r.content)
            bridge_stats["b64_bytes"] += len(b64)
            keep = {k: v for k, v in r.headers.items()
                    if k.lower() in ("content-type", "content-range", "accept-ranges", "content-length")}
            return {"status": r.status_code, "headers": keep, "b64": b64}

        if a.nas:
            await ctx.expose_function("__m0_gm", gm)

            # route mode: placeholder URLs are fulfilled at network level from NAS
            async def route_placeholder(route):
                req = route.request
                cors = {"Access-Control-Allow-Origin": "https://www.bilibili.com",
                        "Access-Control-Allow-Headers": "Range",
                        "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length",
                        "Access-Control-Allow-Credentials": "true"}
                if req.method == "OPTIONS":
                    return await route.fulfill(status=204, headers=cors)
                path = req.url.split("https://bili-archive.invalid/", 1)[1]
                h = {}
                rng = await req.header_value("range")
                if rng:
                    h["Range"] = rng
                r = await hc.get(nas + "/media/" + path, headers=h)
                hdr = dict(cors)
                for k in ("content-type", "content-range", "accept-ranges"):
                    if k in r.headers:
                        hdr[k] = r.headers[k]
                await route.fulfill(status=r.status_code, headers=hdr, body=r.content)

            await ctx.route("https://bili-archive.invalid/**", route_placeholder)

        # --- network log (page, workers, service workers)
        def on_request(req):
            sw = None
            try:
                sw = req.service_worker.url if req.service_worker else None
            except Exception:
                pass
            try:
                fr = req.frame.url[:80]
            except Exception:
                fr = None
            net.append({"t": round((time.time() - t_nav) * 1000, 1) if t_nav else None,
                        "url": req.url, "type": req.resource_type, "method": req.method,
                        "frame": fr, "sw": sw, "range": req.headers.get("range"), "_req": req})

        ctx.on("request", on_request)
        workers = []
        page = await ctx.new_page()
        page.on("worker", lambda w: workers.append(w.url))
        page.on("console", lambda m: a.verbose and m.type in ("error", "warning") and print("console:", m.text[:300]))
        page.on("pageerror", lambda e: print("pageerror:", str(e)[:300]))

        if not a.sim:
            wait_nav_slot()
            reqlog(f"browser NAV {a.url or 'https://www.bilibili.com/video/' + a.bvid} name={a.name}")
        t_nav = time.time()
        risk = {}

        async def block_security(route):  # never let the 412 page run its captcha flow
            risk.setdefault("blocked_security_requests", []).append(route.request.url[:120])
            await route.abort()
        if not a.sim:
            await ctx.route("https://security.bilibili.com/**", block_security)
        try:
            resp = await page.goto(a.url or f"https://www.bilibili.com/video/{a.bvid}/",
                                   wait_until="domcontentloaded", timeout=60000)
            if resp is not None and resp.status in (412, 403):
                risk.update(status=resp.status, url=resp.url)
                reqlog(f"browser RISK {resp.status} {resp.url} -> stop")
                path = os.path.join(ASSETS, f"live-{a.name}-{resp.status}.png")
                await page.screenshot(path=path)
                json.dump({"name": a.name, "risk": risk}, open(os.path.join(RUNS, f"{a.name}.json"), "w"), indent=1)
                print("RISK-BLOCKED", resp.status, "- stopping (no retry)")
                await browser.close()
                return
            if resp is not None:
                reqlog(f"browser DOC {resp.status} {resp.url}")
        except Exception as e:
            print("goto error:", e)

        async def wait_event(pred_js, timeout):
            try:
                await page.wait_for_function(pred_js, timeout=timeout * 1000, polling=100)
                return True
            except Exception:
                return False

        playing = await wait_event(
            "() => window.__m0 && __m0.events.some(e => e.type==='media' && e.name==='playing')", a.timeout)
        result = {"name": a.name, "bvid": a.bvid, "cfg": cfg, "playing": playing,
                  "final_url": page.url}
        if playing:
            await page.wait_for_timeout(a.watch * 1000)
        if a.seek is not None and playing:
            n0 = await page.evaluate("__m0.events.length")
            t_seek = await page.evaluate(f"""() => {{ const v=document.querySelector('video');
                const t=performance.now(); v.currentTime = v.duration*{a.seek}; return t; }}""")
            ok = await wait_event(
                f"() => __m0.events.slice({n0}).some(e => e.type==='media' && e.name==='playing')", 30)
            t_play = await page.evaluate(
                f"() => (__m0.events.slice({n0}).find(e => e.type==='media' && e.name==='playing')||{{}}).t")
            result["seek"] = {"fraction": a.seek, "ok": ok, "recover_ms": (t_play - t_seek) if ok else None}
            await page.wait_for_timeout(3000)
        if a.screenshot:
            for i, (shot, scroll) in enumerate([("", 0)] + ([("-comments", a.scroll_comments)] if a.scroll_comments else [])):
                if scroll:
                    await page.mouse.wheel(0, scroll)
                    await page.wait_for_timeout(a.comment_wait * 1000)
                path = os.path.join(ASSETS, f"{a.screenshot}{shot}.png")
                await page.screenshot(path=path)
                result.setdefault("screenshots", []).append(os.path.relpath(path, REPO))
        try:
            result["events"] = await page.evaluate("__m0.events")
            result["state"] = await page.evaluate("""() => { const v=document.querySelector('video');
                return { title: document.title,
                  h1: (document.querySelector('h1')||{}).textContent || null,
                  video: v ? {src: v.currentSrc, t: v.currentTime, dur: v.duration, paused: v.paused,
                              w: v.videoWidth, h: v.videoHeight, rs: v.readyState} : null,
                  hasPlayinfo: typeof window.__playinfo__,
                  simWorker: window.__simWorkerResult || null,
                  simDanmaku: window.__simDanmaku ? window.__simDanmaku.length : null,
                  simDanmakuSample: window.__simDanmaku ? window.__simDanmaku.slice(0, 2) : null,
                  comments: (() => { const c = document.querySelector('bili-comments');
                    return c && c.shadowRoot ? c.shadowRoot.textContent.slice(0, 200) : null; })(),
                  stash: Object.keys(__m0.stash),
                  initState: window.__INITIAL_STATE__ ? { bvid: __INITIAL_STATE__.bvid, cid: (__INITIAL_STATE__.videoData||{}).cid,
                      error: __INITIAL_STATE__.error || null, keys: Object.keys(__INITIAL_STATE__).slice(0,60)} : null } }""")
        except Exception as e:
            result["eval_error"] = str(e)
        result["workers"] = workers
        result["service_workers"] = [w.url for w in ctx.service_workers]
        result["bridge"] = bridge_stats
        result["sim"] = sim_stats
        # sizes / timing for media-ish requests
        for n in net:
            req = n.pop("_req")
            if any(x in n["url"] for x in (".m4s", "bili-archive.invalid", ".mp4", ".flv")) or "playurl" in n["url"]:
                try:
                    s = await req.sizes()
                    n["bytes"] = s["responseBodySize"]
                    tm = req.timing
                    n["dur_ms"] = round(tm["responseEnd"], 1) if tm["responseEnd"] > 0 else None
                    resp = await req.response()
                    n["status"] = resp.status if resp else None
                except Exception as e:
                    n["err"] = str(e)[:100]
        result["net"] = net
        out = os.path.join(RUNS, f"{a.name}.json")
        json.dump(result, open(out, "w"), ensure_ascii=False, indent=1)
        print("saved", out, "playing:", playing)
        await browser.close()
    await hc.aclose()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--bvid", default="")
    ap.add_argument("--sim", action="store_true", help="simulated bilibili origin (spikes/sim-page)")
    ap.add_argument("--url")
    ap.add_argument("--url-suffix", default="")
    ap.add_argument("--name", required=True)
    ap.add_argument("--suppress", action="store_true")
    ap.add_argument("--delay", type=int, default=0)
    ap.add_argument("--nas", action="store_true")
    ap.add_argument("--nas-base", default="http://127.0.0.1:8765")
    ap.add_argument("--seg-mode", default="route", choices=["route", "bridge"])
    ap.add_argument("--hook-workers", action="store_true")
    ap.add_argument("--timeout", type=int, default=40)
    ap.add_argument("--watch", type=int, default=8)
    ap.add_argument("--seek", type=float)
    ap.add_argument("--screenshot")
    ap.add_argument("--scroll-comments", type=int, default=0)
    ap.add_argument("--comment-wait", type=int, default=6)
    ap.add_argument("--headless", action="store_true")
    ap.add_argument("-v", "--verbose", action="store_true")
    asyncio.run(main(ap.parse_args()))
