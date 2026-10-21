"""Load the real Tampermonkey (MV3) extension in Playwright Chromium, install
m0-probe.user.js, open the *simulated* bilibili page (spikes/sim-page) and measure:
  - document-start injection timing vs inline <script> (__playinfo__ setter)
  - page <-> sandbox postMessage with ArrayBuffer transfer
  - GM_xmlhttpRequest(arraybuffer) throughput from the mock NAS
  python tm_test.py   (expects mock NAS on 127.0.0.1:8765 and data/tm-ext unpacked)
"""
import asyncio, json, os, subprocess, sys
import httpx
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, os.path.join(HERE, "..", "sim-page"))
import sim  # noqa: E402

EXT = os.path.join(HERE, "data", "tm-ext")
PROFILE = os.path.join(HERE, "data", "profile")
ASSETS = os.path.join(REPO, "docs", "m0-assets")
OUT = {}


async def main():
    srv = subprocess.Popen([sys.executable, "-m", "http.server", "8770", "--bind", "127.0.0.1", "--directory", HERE],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    hc = httpx.AsyncClient()
    try:
        async with async_playwright() as p:
            ctx = await p.chromium.launch_persistent_context(
                PROFILE, headless=False, args=[f"--disable-extensions-except={EXT}", f"--load-extension={EXT}"])
            for _ in range(40):  # the extension SW may register before we could subscribe to the event
                if ctx.service_workers:
                    break
                await asyncio.sleep(0.25)
            sw = ctx.service_workers[0]
            print("extension sw", sw.url, flush=True)
            ext_id = sw.url.split("/")[2]
            OUT["ext_id"] = ext_id
            # 1) enable "Allow User Scripts" (required for chrome.userScripts in Chrome >= 138)
            pg = await ctx.new_page()
            await pg.goto(f"chrome://extensions/?id={ext_id}")
            await pg.wait_for_timeout(1500)
            get_state = """() => { const d = document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-detail-view');
              return d.shadowRoot.querySelector('#allow-user-scripts').checked; }"""
            before = await pg.evaluate(get_state)
            if not before and not os.environ.get("TM_NO_TOGGLE"):
                await pg.locator("#allow-user-scripts cr-toggle").click()
                await pg.wait_for_timeout(1000)
            state = {"before": before, "after": await pg.evaluate(get_state)}
            OUT["allow_user_scripts"] = state
            OUT["variant"] = os.environ.get("TM_NO_TOGGLE") and "toggle-off" or "toggle-on"
            print("allow_user_scripts", state, flush=True)
            await pg.screenshot(path=os.path.join(ASSETS, "tm-allow-user-scripts.png"))
            # 2) install the userscript through Tampermonkey's own install page
            install_page = None
            if os.environ.get("TM_REUSE"):
                OUT["variant"] = "restarted-profile"
                await pg.wait_for_timeout(5000)
                await pg.goto(f"chrome-extension://{ext_id}/options.html#nav=dashboard")
                await pg.wait_for_timeout(2500)
                await pg.screenshot(path=os.path.join(ASSETS, "tm-dashboard-after-restart.png"))
                OUT["dashboard_text"] = (await pg.evaluate("document.body.innerText"))[:600]
                if os.environ.get("TM_CLICK"):
                    await pg.mouse.click(83, 167)   # "Enabled" toggle of row #1 (viewport 1280x720)
                await pg.wait_for_timeout(2000)
                await pg.screenshot(path=os.path.join(ASSETS, "tm-dashboard-enabled.png"))
                print("dashboard", OUT["dashboard_text"].replace("\n", " | ")[:600], flush=True)
            await pg.goto("about:blank")
            ctx.on("page", lambda np: OUT.setdefault("opened", []).append(np.url))
            if not os.environ.get("TM_REUSE"):
              try:
                await pg.goto("http://127.0.0.1:8770/m0-probe.user.js", timeout=15000)
              except Exception as e:
                OUT["install_nav"] = str(e)[:200]
            for _ in range(0 if os.environ.get("TM_REUSE") else 30):
                for cand in ctx.pages:
                    if cand.url.startswith(f"chrome-extension://{ext_id}/") and "ask" in cand.url:
                        install_page = cand
                if install_page:
                    break
                await asyncio.sleep(0.5)
            OUT["install_page"] = install_page.url[:120] if install_page else None
            print("install page", OUT["install_page"], OUT.get("opened"), [x.url[:80] for x in ctx.pages], flush=True)
            if install_page:
                await install_page.wait_for_timeout(2000)
                await install_page.screenshot(path=os.path.join(ASSETS, "tm-install-page.png"))
                btn = install_page.locator("input[value='Install'], button:has-text('Install'), input[value='安装']").first
                print("buttons", await install_page.evaluate("[...document.querySelectorAll('input[type=button],button')].map(b=>b.value||b.textContent).slice(0,10)"), flush=True)
                await btn.click(timeout=10000)
                print("clicked install", flush=True)
                await asyncio.sleep(2)
            # 3) simulated bilibili origin + allow GM requests to the mock NAS
            await sim.install(ctx, "http://127.0.0.1:8765", hc, {})
            await ctx.route("http://127.0.0.1:8765/**", lambda r: r.continue_())
            page = await ctx.new_page()
            page.on("console", lambda m: m.type == "error" and print("console:", m.text[:200]))
            await page.goto(f"https://www.bilibili.com/video/{sim.BVID}/", wait_until="domcontentloaded")
            await page.wait_for_timeout(3000)
            print("sim page loaded", flush=True)
            OUT["page"] = await page.evaluate("""() => ({
              m0tm: window.__m0tm ? {events: __m0tm.events, sandbox: __m0tm.sandbox, stashKeys: __m0tm.stash ? Object.keys(__m0tm.stash) : null} : null,
              playinfoVisible: typeof window.__playinfo__,
              dataset: {...document.documentElement.dataset}, title: document.title })""")
            if OUT["page"]["m0tm"]:
                OUT["bench"] = []
                for chunk in (0.25, 1, 4):
                    try:
                        r = await asyncio.wait_for(page.evaluate(
                            "([c]) => window.__m0tm.bench('http://127.0.0.1:8765/media/track/1000', 24, c)", [chunk]), 40)
                    except asyncio.TimeoutError:
                        r = {"chunkMB": chunk, "err": "timeout", "dataset": await page.evaluate("({...document.documentElement.dataset})")}
                    print("bench", json.dumps(r), flush=True)
                    OUT["bench"].append(r)
                OUT["transfer"] = await page.evaluate("document.documentElement.dataset.m0Transfer")
            await page.screenshot(path=os.path.join(ASSETS, f"tm-sim-page-{OUT['variant']}.png"))
            # timing repeats: reloads of the simulated page + a static page over real HTTP (no route)
            probe = """() => ({ ev: window.__m0tm ? __m0tm.events.map(e => e.type + (e.name ? ':' + e.name : '') + '@' + e.t + ' scripts=' + e.scriptsInDom).join(' | ') : 'NO HOOK',
                              sandbox: document.documentElement.dataset.m0Sandbox })"""
            OUT["timing"] = []
            for i in range(3):
                await page.reload(wait_until="domcontentloaded"); await page.wait_for_timeout(800)
                OUT["timing"].append({"page": "sim-reload-%d" % i, **(await page.evaluate(probe))})
            await ctx.unroute("**/*")
            for i in range(3):
                pg2 = await ctx.new_page()
                await pg2.goto("http://127.0.0.1:8770/timing.html", wait_until="domcontentloaded"); await pg2.wait_for_timeout(800)
                OUT["timing"].append({"page": "static-http-%d" % i, **(await pg2.evaluate(probe))})
                await pg2.close()
            for t in OUT["timing"]:
                print("timing", json.dumps(t, ensure_ascii=False), flush=True)
            await ctx.close()
    finally:
        srv.terminate()
        await hc.aclose()
        json.dump(OUT, open(os.path.join(HERE, "data", f"tm-result-{OUT.get('variant', 'x')}.json"), "w"), ensure_ascii=False, indent=1)
        print(json.dumps(OUT, ensure_ascii=False, indent=1)[:4000])

asyncio.run(main())
