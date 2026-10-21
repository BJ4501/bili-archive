# M0 spikes

Throwaway verification code for PRD v1.1 §9 (M0). **Not M1 code.** Report: `docs/M0-REPORT.md`.

Setup (once):
```sh
python3 -m venv spikes/.venv
spikes/.venv/bin/pip install playwright httpx protobuf aiohttp grpcio-tools
spikes/.venv/bin/playwright install --with-deps chromium
(cd spikes/sim-page && npm install)      # dash.js stand-in player
```

| dir | what |
|---|---|
| `common/` | rate-limited anonymous client (>=2 s global spacing, request log in `common/data/requests.log`), WBI signing |
| `hook/` | page-context hook (`hook.js`, = userscript's injected script), worker hook, Playwright runner `run.py`, metrics, throughput bench |
| `sim-page/` | fully local *simulated* bilibili origin (SSR-like page + dash.js stand-in player) used because the box is risk-blocked (412) |
| `mock-nas/` | mock NAS: `/compat/*` + `/media/track/{id}` (Range 206) |
| `fmp4/` | non-DASH fallback: MP4 → fMP4 split tracks with sidx + segment_base computation |
| `danmaku/` | `dm.proto` (DmSegMobileReply) + parser |
| `api-probe/` | live anonymous API probe (one request per item, stops on 412/-352) |
| `sqlite/` | FTS5 trigram + WAL concurrency |

All downloaded/generated media lives under `spikes/**/data/` (git-ignored).
