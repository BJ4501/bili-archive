# hook — page-context hook + Playwright runner (A1/A2/A3)

`hook.js` is installed with `context.add_init_script` in the page context. Real script-manager
injection timing requires the separate verification listed in [TODO](../../docs/TODO.md).
It traps `__playinfo__` / `__INITIAL_STATE__` with
`defineProperty` setters, wraps `fetch` / `XMLHttpRequest`, `Worker` (optional Blob-wrapper
injection of `worker-hook.js`), `RTCPeerConnection`, MSE, and logs media events.
In NAS mode it answers playurl / seg.so / reply from the mock NAS through an emulated
`GM_xmlhttpRequest` (`expose_function`, base64), and serves placeholder track URLs either at
network level (`--seg-mode route`) or from the hook as fake 206 XHR / `Response` (`--seg-mode bridge`).

```sh
mock-nas/restart.sh                                  # mock NAS on 127.0.0.1:8765
cd hook
../.venv/bin/python run.py --sim --name sim-orig --seek 0.5                     # simulated original source
../.venv/bin/python run.py --sim --name n1 --nas --suppress --seg-mode bridge --seek 0.5 --screenshot x
../.venv/bin/python run.py --sim --name a1 --suppress --delay 1500              # A1(b)(c)
../.venv/bin/python run.py --sim --name w --nas --suppress --seg-mode bridge --url-suffix '?worker=1' --hook-workers
../.venv/bin/python metrics.py n1 a1 ...                                        # startup / seek / throughput
../.venv/bin/python bench.py --chunk-mb 0.25 1 4 --only route bridge            # throughput micro-bench
# live bilibili (from an unblocked network; stops immediately on 412):
../.venv/bin/python run.py --bvid BV... --name live1 --hook-workers
../.venv/bin/python run.py --bvid BV... --name live2 --suppress --delay 1500
```
Run outputs: `hook/data/runs/*.json` (git-ignored); screenshots: `hook/data/screenshots/`.
