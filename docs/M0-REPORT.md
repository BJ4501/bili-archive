# Bili-Archive M0 验证报告

| 项 | 内容 |
|---|---|
| 日期 | 2026-10-20（所有实验与探针均在当日完成） |
| 需求基线 | [PRD v1.1](prd/PRD.v1.1.md) §9 待验证清单 + §2.8 三个关键假设（本报告**不修改** PRD） |
| 环境 | Linux 容器（美国数据中心出口 IP）；Playwright 1.64.0 + 自带 Chromium（build 1248）；Python 3.13.5；SQLite 3.46.1；dash.js 4.7.4；Tampermonkey 5.5.1（crx 解包加载）；**全程未登录 B 站** |
| 代码 | `spikes/`（一次性验证代码，非 M1 代码），说明见 `spikes/README.md` 与各子目录 README |
| 原始数据 | `spikes/**/data/`（含媒体，已 git-ignore，不入库）；截图 `docs/m0-assets/` |

## 0. 方法与可信度说明

**关键限制：本机访问真实 `www.bilibili.com` 被 HTTP 412 风控阻断。**

- 证据：`docs/m0-assets/live-412-riskblock.png`（“错误号: 412 由于触发哔哩哔哩安全风控策略，该次访问请求被拒绝”）；`spikes/hook/data/runs/live-recheck1.json`（`risk.status=412`，页面加载 `security.bilibili.com/static/js/412.js`，脚本立即停止）；`spikes/hook/data/runs/recon1.json`（`playing=false`，`title="出错啦! - bilibili.com"`，无 `video`，`__INITIAL_STATE__=null`）。
- 另：`common/data/requests.log` 中，未带 buvid 的非 WBI 接口 `/x/web-interface/view?bvid=BV1GJ411x7h7` 也返回 412（23:03:15）；带上 spi 下发的 buvid3/buvid4 后 WBI 接口全部 200。

因此本报告把每条结论标注为以下三类之一：

| 标签 | 含义 |
|---|---|
| **live** | 对真实 B 站服务器发出请求得到的结果（仅限匿名 httpx 探针 `spikes/api-probe`，未用浏览器打开真实视频页） |
| **sim** | 在 **sim-page**（Playwright route 在本地伪造的 `https://www.bilibili.com/video/BV1Sim4y1M0x/` 源：SSR 结构仿真、内联 `__playinfo__`/`__INITIAL_STATE__`、**dash.js 替身播放器**、`<bili-comments>` shadow DOM 替身）+ **mock-nas**（`/compat/*` + `/media/track/{id}` Range 206）上，用 `context.add_init_script`（等价 TM `document-start`）注入 `spikes/hook/hook.js` 得到的结果 |
| **本地** | 与 B 站无关的本地计算（ffmpeg、SQLite、protobuf 解析等） |
| **未验证** | 没有可用证据 |

**解读原则**：sim 通过 ≠ live 已证实。sim-page 的播放器是我们按 PRD 假设写的替身（`spikes/sim-page/static/player.js`：“有 `__playinfo__` 就用，没有就请求 playurl”），所以 sim 只能证明 **hook 机制本身**（时序、拦截、桥接、MSE/Range 应答、吞吐）在结构上可行；它**不能**证明 B 站真实播放器的行为。反过来，sim 能证伪“方案在结构上不可行”，目前没有出现这种证伪。

**合规说明**：仅以个人备份与学习为目的；全程匿名，未登录、未使用任何账号 Cookie；API 探针全局 ≥5 s 间隔、每项只请求 1 次、遇 412/-352/-412 立即停止且不重试（全部请求见 `spikes/common/data/requests.log`，共 43 行，含 2 次 412）；只对 1 个公开视频（BV1ASnE65EWM，32 s）下载了一次 480P 分轨用于结构校验，媒体不入库；未尝试绕过 412 风控。

---

## §1 总表

A1–A3 为 PRD §2.8 的三个关键假设（对应 §9 第 8、9、10 条），其余按 §9 顺序。

| 编号 | 项目 | 结论 | 环境 | 证据路径 | 对 PRD 影响（一句话） |
|---|---|---|---|---|---|
| **A1** | 丢弃 `__playinfo__` 后播放器改走 playurl，且 hook 可异步等待 lookup | **部分通过**（sim 通过；TM 真实注入时序有风险；B 站真播放器未验证） | sim | `hook/data/runs/sim-nas-bridge.json`、`a1-suppress.json`、`a1-suppress-delay1500.json`、`a1-nas-delay2000.json`；`tampermonkey/data/tm-result*.json` | F-US-4 结构可行，但需补“hook 晚于内联脚本时”的兜底 |
| **A2** | 播放器拉分段方式（XHR/fetch/Worker/PCDN）能被页面 hook 拦截 | **部分通过**（sim 通过，live 未验证） | sim | `sim-orig.json`、`sim-nas-bridge.json`、`sim-worker.json`、`sim-worker-hooked.json` | 主线程 XHR/fetch 可全拦；Worker 内请求会漏，须保留 Worker 构造函数 hook |
| **A3** | proxy 模式 GM 代拉 1080P 分段的吞吐与起播 | **通过**（sim/本机回环；真实网络与真实 TM 下仅部分数据） | sim | `sim-nas-bridge.json`、`m-{orig,route,bridge}-{1,2,3}.json`、`bench-chunks.json`、`bench-direct-*.json`、`tampermonkey/data/tm-result-toggle-on.json` | proxy 可作为默认；direct 受 LNA/混合内容阻断 |
| 9-1 | 风控：buvid 激活、`bili_ticket`、`dm_img_*`、24h -352/-412 出现率 | **部分通过**（spi/ticket 可用；`dm_img_*`、24h 未验证） | live | `api-probe/data/probe-*.json`、`common/data/requests.log` | 需 buvid 才能避开 412；24h 风控率须在用户家宽验证 |
| 9-2 | 错误码 → `remote_status` 映射；失效页 URL/DOM | **未验证**（仅得到 1 个样本：wbi/view `-404 啥都木有`） | live | `api-probe/data/probe-BV1GJ411x7h7.json` | 映射表先按 -404→deleted 起步，其余待补 |
| 9-3 | MCDN/PCDN 域名特征；取流 URL 有效期 | **部分通过**（upos/akamai 域名、deadline=7200 s；未见 MCDN/PCDN） | live | `probe-BV1ASnE65EWM.json`、`api-probe/data/media/*/tracks.json` | URL 2 小时过期需在 F-DL-2 体现 |
| 9-4 | 刷新 Cookie 不影响浏览器会话 | **未验证**（需登录） | — | — | 需用户协助 |
| 9-5 | `/list/ml…` 页面结构与分 P 状态 | **未验证**（412 + 需登录） | — | — | 需用户协助 |
| 9-6 | 新投稿高清晰度出现时间 | **未验证**（需登录 + 长期观察） | — | — | F-DL-11 时间点暂保留 |
| 9-7 | TM(MV3)/VM 下 `document-start` 是否早于 B 站脚本；unsafeWindow | **部分通过**（TM 可装可注入，但实测晚于首个内联脚本；VM、live 未验证） | sim | `tampermonkey/data/tm-result*.json`、`docs/m0-assets/tm-*.png` | F-US-1 “必须早于 B 站脚本”不能被假定，需兜底 |
| 9-8 | = A1 | 见 A1 | sim | 同 A1 | 同 A1 |
| 9-9 | = A2 | 见 A2 | sim | 同 A2 | 同 A2 |
| 9-10 | = A3 | 见 A3 | sim | 同 A3 | 同 A3 |
| 9-11 | 播放器对改写后 playurl 的必需字段 | **部分通过**（真实 playurl 字段已录得；仅替身播放器消费过改写结果） | live + sim | `probe-BV1ASnE65EWM.json`（`video_track_keys`）、`mock-nas/server.py` | 双命名改写清单与真实字段一致；真播放器必需字段待 live |
| 9-12 | view、seg.so、reply、player v2 路径与字段；评论组件渲染 | **部分通过**（路径/字段 live 通过；评论仅替身组件渲染） | live + sim | `probe-BV1ASnE65EWM.json`、`api-probe/data/raw/*`、`docs/m0-assets/sim-nas-bridge-comments.png` | §5.2 结构可按录制响应定契约 |
| 9-13 | 非 DASH 回退转 fMP4 分轨后能否在原生播放器播放 | **部分通过**（本地 split+sidx 校验通过、dash.js 替身可播；B 站真播放器未验证） | 本地 + sim | `fmp4/split.py`、`mock-nas/data/library/*/meta.json`、`sim-nas-bridge.json` | F-DL-4 转封装方案结构正确 |
| 9-14 | 页面 ↔ 沙箱 `postMessage` 传 ArrayBuffer | **部分通过**（Chrome TM 单次运行 transfer 成功；Firefox 未验证；重启 profile 后脚本未注入） | sim | `tampermonkey/data/tm-result-toggle-on.json`、`tm-result-restarted-profile.json` | F-US-1 桥接设计可用，需再验证稳定性 |
| 9-15 | FTS5 trigram 中文搜索 | **通过**（含 WAL 并发） | 本地 | `sqlite/fts5_trigram.py`、`sqlite/wal_concurrency.py` 输出（§3.8） | F-WEB-1 “<3 字用 LIKE”被证实必要 |
| 附 | buvid/bili_ticket/WBI 签名 | **通过** | live | `probe-*.json`（spi/ticket/nav） | F-AUTH-6/7 可按现方案实现 |
| 附 | protobuf 弹幕解析 | **通过** | live + 本地 | `api-probe/data/raw/dmseg-42861201238-1.pb`、`danmaku/dm.proto` | F-DM-1 可按 DmSegMobileReply 实现 |
| 附 | 未登录可取清晰度 | **已确认**：最高 480P（quality=32） | live | `probe-BV1ASnE65EWM.json` | 下载必须登录 |

---

## §2 三个关键假设（详细）

所有时间为 `performance.now()` 毫秒（从导航开始计）。摘要命令：`spikes/.venv/bin/python spikes/hook/summarize.py <run>`、`spikes/.venv/bin/python spikes/hook/metrics.py <runs…>`。

### A1：丢弃 `__playinfo__` → 播放器改走 playurl，并可异步等待

**方法**

- `hook.js` 在 `add_init_script` 中执行，对 `window.__playinfo__`、`window.__INITIAL_STATE__` 用 `Object.defineProperty` 装 setter：`__playinfo__` 的值暂存（stash），getter 始终返回 `undefined`；`__INITIAL_STATE__` 只读。
- sim-page 的 `<head>` 第 1 个 `<script>` 就是内联 `window.__playinfo__=…`（与 B 站 SSR 结构一致），之后是内联 `__INITIAL_STATE__`（执行后自删），再是播放器 bundle。
- `--delay N`：hook 拦到 playurl 后人为延迟 N ms 再应答，模拟“等 `/compat/lookup` 返回后再决定”。

**事件时间线（sim-nas-bridge，NAS 接管 + bridge 分段）**

| t (ms) | 事件 |
|---|---|
| 23.0 | `hook-installed`：`readyState=loading`，**`scriptsInDom=0`**，`hasDocEl=false` |
| 24.7 | `init-set __playinfo__`：**`suppressed=true`**，`byInlineScript=true`，`scriptsInDom=1` |
| 26.0 | `init-set __INITIAL_STATE__`：`suppressed=false`（只读） |
| 119.5 | 播放器发出 **playurl XHR**（`/x/player/wbi/playurl?…fnval=4048&fourk=1…`），`servedBy=nas` |
| 120.1 / 163.0 | reply/main、dm seg.so 被拦截并由 NAS 应答 |
| 120.7 | `dom-replace`：标题/h1/简介替换为 NAS 版本 |
| 195.8 | MSE `addSourceBuffer`（`avc1.640028` / `mp4a.40.2`） |
| 337.8 | **`playing`** |
| 6405.6 → 6676.0 | seek 到 60 s → `playing`（恢复 271 ms） |

最终状态：`hasPlayinfo="undefined"`、`stash=["__playinfo__"]`、`video` 1920×1080、`paused=false`。

**其它 A1 运行**

| run | 配置 | playurl XHR | playing | 说明 |
|---|---|---|---|---|
| `a1-suppress` | 仅抑制，不接管（原站 CDN 模拟） | 102.2 | 345.6 | 抑制后播放器自行请求 playurl，正常起播 |
| `a1-suppress-delay1500` | 抑制 + playurl 延迟 1500 ms | 129.0 | 1832.4 | 等待期间无报错，应答后正常起播 |
| `a1-nas-delay2000` | NAS 接管 + playurl 延迟 2000 ms | 103.3 | 2275.6 | 异步 2 s 后仍起播；bridge 39 次 GM 调用，网络侧分段请求 0 |

所有运行 `hook-installed` 时 `scriptsInDom=0`，`__playinfo__` 均被 `byInlineScript` 的 setter 捕获并抑制。

**截图**：`docs/m0-assets/sim-nas-bridge.png`（标题为 `[NAS] Bili-Archive 本地归档测试视频`，NAS 弹幕可见）、`docs/m0-assets/sim-orig.png`（未接管对照）。

**结论**：**sim 通过**。`defineProperty` setter 能在内联脚本赋值时截获并保持 `__playinfo__` 为空；“先挂起 playurl 请求、等 lookup 后再应答”在 2 s 内无副作用。

**局限**

1. **B 站真实播放器在 `__playinfo__` 为空时是否会请求 playurl，未验证**（412）。sim 播放器的回退逻辑是按 PRD 假设写的，这一点本身就是被测假设，sim 无法证明。
2. **真实 Tampermonkey 的注入时序晚于 `add_init_script`**（见 §3.7）：TM 5.5.1 在 sim 页注入时沙箱 `scriptsInDom=2`、页面 hook `scriptsInDom=3`，此时内联 `__playinfo__` 已执行，`stashKeys=null`（setter 未捕获原值）。由于随后用 getter 覆盖，页面读到的 `__playinfo__` 仍为 `undefined`（`playinfoVisible="undefined"`），但 **原值未被暂存**；若 B 站播放器在 hook 生效前已读取 `__playinfo__`，则抑制失败。这在 live 上是否发生取决于 B 站播放器 bundle 的加载时机，**未验证**。
3. 未测 B 站 SPA 内路由切换（换 P、相关视频跳转）时的重新识别。

### A2：分段请求方式能否被页面 hook 拦截

**方法**：`hook.js` 包装 `XMLHttpRequest`、`fetch`，并记录 `Worker`/`SharedWorker`/`serviceWorker.register`/`RTCPeerConnection`/MSE；Playwright 同时记录网络层所有请求，比较“hook 看到的分段请求”和“真正到达网络的分段请求”。

| run | 分段请求方式 | hook 看到 | 到达网络 | 说明 |
|---|---|---|---|---|
| `sim-orig` | 主线程 XHR | 80（xhr 80 / fetch 0） | 80，28.3 MB | 无 Worker、无 SW、无 WebRTC，hook 全部看到 |
| `sim-nas-bridge` | 主线程 XHR | 86（xhr 86） | **0** | 全部由 hook 以伪 206 应答，经 GM 桥代拉 |
| `sim-worker` | 主线程 XHR + `Worker(/sim/seg-worker.js)` 内 `fetch` | 37（xhr） | **1**（`https://bili-archive.invalid/track/1000`，`Range: bytes=0-797`，206，780 B） | 有 `worker-new` 事件；**Worker 内的 fetch 绕过了页面 hook**，直接打到占位地址 |
| `sim-worker-hooked` | 同上，开启 `--hook-workers` | 37（xhr）+ 1（`worker-proxied`，798 B，`transferred=true`） | **0** | `Worker` 构造函数被替换为 blob Worker，先注入 `worker-hook.js` 再 `importScripts` 原脚本；Worker 内请求经 postMessage 回到页面桥 |

注：sim-worker 中那 1 个请求能拿到 206 只是因为 sim 的 Playwright route 兜住了 `.invalid` 域名；真实环境下它会 DNS 失败。

**结论**：**sim 通过，live 未验证**。
- 主线程 XHR/fetch：页面 hook 可 100% 拦截（sim-orig、sim-nas-bridge）。
- Worker：页面 hook **会漏**，但通过 hook `Worker` 构造函数 + blob 注入可以补上（sim-worker → sim-worker-hooked）。

**局限**

- **真实 B 站播放器是否使用 Worker、是否启用 PCDN/P2P SDK（WebRTC）、是否注册 Service Worker，因 live 412 未验证。** `recon1` 只拿到 412 页（33 个网络请求全部是风控页资源），没有任何播放器信息。
- blob Worker 方案在 B 站 CSP（`worker-src`）下是否被允许，未验证。
- SharedWorker/Service Worker 中的请求页面 hook 无法拦截，本次只做了观察埋点，未出现。

### A3：proxy 模式下 GM 代拉 1080P 分段的吞吐与起播延迟

**方法**

- 测试媒体：ffmpeg 合成 1920×1080 30 fps、120 s、H.264 `avc1.640028` ≈3.0 Mbps + AAC，按 F-DL-4 回退路径转为带 sidx 的 fMP4 分轨（`mock-nas/data/library/BV1Sim4y1M0x`）。
- 三种分段供给方式：
  - **orig**：sim CDN 直接由网络层返回（对照）；
  - **route**：placeholder URL 在网络层被 route 到 NAS（近似“页面直连 NAS”的上限）；
  - **bridge**：hook 拦截 XHR，经模拟 `GM_xmlhttpRequest`（Playwright `expose_function`，**base64 编码**跨界）向 NAS 取字节，再构造 206 响应——即 proxy 模式的完整路径。
- `bench.py`：页面内顺序拉 24 MB，比较 chunk 大小影响。

**起播与 seek**

| run | startup（→`playing`） | seek 60 s 恢复 | 分段吞吐 |
|---|---|---|---|
| `sim-orig`（单次） | 563.1 ms | 316.5 ms | 17.2 MB/s |
| `sim-nas-bridge`（单次） | **337.8 ms** | **271.3 ms** | 10.0 MB/s（GM 86 次，30.7 MB，串行等效 **10.4 MB/s**，base64 膨胀 1.33×，解码累计 130 ms） |
| `m-orig-1..3` 中位数 | 389.3 ms | 199.3 ms | 20.2 MB/s |
| `m-route-1..3` 中位数 | 311.2 ms | 222.7 ms | 22.4 MB/s |
| `m-bridge-1..3` 中位数 | 334.1 ms | 253.6 ms | 10.7 MB/s |

（单次 `sim-orig` 的 563 ms 偏高，三次重复中位数为 389 ms；结论按中位数看：bridge 起播与原站同量级，seek 恢复多约 50 ms。）

**吞吐微基准**（`bench-chunks.json`，24 MB 顺序读取）

| chunk | route | bridge（base64） |
|---|---|---|
| 256 KB | 22.6 MB/s | 25.2 MB/s |
| 1 MB | **31.9 MB/s** | **18.2 MB/s** |
| 4 MB | 20.8 MB/s | 14.5 MB/s |

**真实 Tampermonkey `GM_xmlhttpRequest(arraybuffer)` + postMessage transfer**（`tm-result-toggle-on.json`，sim 页，单次运行）：0.25 MB chunk 2.2 MB/s；1 MB 8.5 MB/s；4 MB **31.3 MB/s**；首个 box `ftyp`，页面侧类型 `[object ArrayBuffer]`。真实 TM 每次调用的固定开销明显高于 Playwright 模拟，**chunk 越大越好**。

**direct 模式**（页面直接 `fetch` NAS，`bench-direct-*.json`）

| 配置 | 127.0.0.1 | LAN IP `172.30.0.2:8766`（http） |
|---|---|---|
| 默认 | 40 s 超时（Local Network Access 权限挂起） | 40 s 超时 |
| 通过 CDP 授予权限 | 40 s 超时 | 40 s 超时 |
| `--disable-features=LocalNetworkAccessChecks,…` | **55.3 MB/s** | `TypeError: Failed to fetch`（https 页面请求 http LAN 地址 = 混合内容） |

**1080P 需求估算**：B 站 1080P 码率通常在数 Mbps 量级（本次合成 1080P 为 3.0 Mbps ≈ 0.38 MB/s）。bridge 在最差情况下 10 MB/s（模拟）、真实 TM 1 MB chunk 8.5 MB/s，均为所需码率的 20 倍以上。

**截图**：`docs/m0-assets/sim-nas-bridge.png`（NAS 接管播放中）、`docs/m0-assets/sim-nas-bridge-comments.png`（NAS 评论“[NAS] 本地评论测试”在替身评论组件中渲染）、`docs/m0-assets/sim-orig.png`（对照）。

**结论**：**通过（sim / 本机回环）**。proxy 模式起播延迟与原站同量级，吞吐远高于 1080P 码率需求；direct 模式在默认 Chrome 下被 LNA + 混合内容阻断。

**局限**：NAS 与浏览器在同一台机器（回环），未测真实家用局域网/公网 NAS；吞吐为顺序读，未测并发；真实 TM 吞吐仅 1 次运行；未在真实 B 站页面、真实 B 站播放器下测量；高码率 HEVC/AV1、4K 未测。

---

## §3 其余项

### 3.1 接口路径与字段（live，匿名，BV1ASnE65EWM）

样本选择：首个样本 **BV1GJ411x7h7** 的 `wbi/view` 返回 **`code=-404, message="啥都木有"`**（视频已失效或不可见），后续 playurl/dmseg/reply/playerv2 因缺少 cid/aid 全部 `skipped`；随后改用 `/x/web-interface/popular` 中的公开视频 **BV1ASnE65EWM**（32 s，aid 117465275176769，cid 42861201238），全部项目成功。

| 项 | 路径 | 结果 | 关键字段 |
|---|---|---|---|
| spi | `GET /x/frontend/finger/spi` | 200 | `b_3`/`b_4` → cookie `buvid3`/`buvid4`（另设 `b_nut`） |
| ticket | `POST /bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket`（`key_id=ec02`，HMAC-SHA256 `hexsign`） | code 0 | `ttl=259200`（3 天）；响应中也带 WBI img/sub URL |
| nav | `GET /x/web-interface/nav` | code -101（未登录），但 `wbi_img` 正常 | `img_key=7cd08494…`、`sub_key=4932caff…` |
| view | `GET /x/web-interface/wbi/view` | code 0 | 顶层 45 个键（`aid,bvid,cid,pages,owner,stat,rights,subtitle,…`）；`copyright=3` |
| playurl | `GET /x/player/wbi/playurl?fnval=4048&fourk=1&qn=0` | code 0 | **`quality=32`（480P）**；`accept_quality=[120,112,80,64,32,16]`；`video` 仅含 16/32 两档，每档 avc/hevc/av1；音频 30216/30232/30280；`dolby.type=0`、`flac=null` |
| dm seg.so | `GET /x/v2/dm/wbi/web/seg.so?oid=<cid>&pid=<aid>&segment_index=1` | 200，9631 B | **84 条**；`segment_index=2` 返回 **304 / 0 B**（32 s 视频只有 1 段，与 ceil(32/360)=1 一致） |
| reply | `GET /x/v2/reply/wbi/main?oid=<aid>&type=1&mode=3&pagination_str=…` | code 0 | data 键：`cursor,config,top,top_replies,upper,replies,…`；`cursor.all_count=1670`、`mode=3`、`support_mode=[2,3]`、`pagination_reply`；未登录仅返回 **3 条** 一级评论 |
| player v2 | `GET /x/player/wbi/v2?aid=&cid=` | code 0 | `subtitle.subtitles=[]`（该视频无 CC）；`need_login_subtitle=false` |

playurl 中每个轨道同时含两套命名：`baseUrl/base_url`、`backupUrl/backup_url`、`SegmentBase/segment_base`、`mimeType/mime_type`、`frameRate/frame_rate`、`startWithSap/start_with_sap`，与 F-US-5 的改写清单一致。

### 3.2 WBI 签名（live，通过）

nav 在未登录时（code -101）仍返回 `wbi_img.img_url/sub_url`，取文件名得到 img_key/sub_key；签名后的 view/playurl/seg.so/reply/player v2 全部成功，未出现签名错误。实现：`spikes/common/bili.py`（`wbi_sign`、`keys_from_nav`）。

### 3.3 buvid / bili_ticket（live，通过）

spi → buvid3/buvid4 + b_nut、GenWebTicket 均成功。对照：首次在**没有 buvid** 时请求非 WBI `view` 被 **412**（`requests.log` 23:03:15）；带 buvid 后所有 API 均 200。`_uuid`、`dm_img_*` 参数**未测**；24 小时全流程 -352/-412 出现率**未测**（会产生大量请求，且本机 IP 已被风控，结果不具代表性）。

### 3.4 CDN 与取流 URL（live，部分通过）

- 域名：`upos-sz-mirrorcosov.bilivideo.com`、`upos-hz-mirrorakam.akamaized.net`（`os=cosovbv` / `os=akam`），均为 upos 系；**本次未出现 MCDN/PCDN 域名**，样本只有 1 个，不足以归纳特征。
- 有效期：URL 中 `deadline` 与请求时刻之差 **7200 s**（2 小时），akam 另带 `hdnts=exp=…`。
- 实际下载：视频 32 轨 3,346,808 B（HTTP 200）、音频 30216 轨 263,878 B，带 `Referer`，未登录可下载。
- **segment_base 一致性**：playurl 给出的 `initialization=0-914 / index_range=915-1038`（视频）、`0-836 / 837-960`（音频）与文件实际 box 偏移完全一致（ftyp 0+32、moov 32+883、sidx 915+124）；`check_sidx` 校验 7 个引用全部落在 `moof` 上。这为 F-DL-4/F-US-6“字节必须与 segment_base 一致”提供了 live 依据。

### 3.5 protobuf 弹幕（live + 本地，通过）

`danmaku/dm.proto`（DmSegMobileReply 子集）解析 `raw/dmseg-42861201238-1.pb`：84 条，`state=0`；字段出现次数 `id/mode/fontsize/color/midHash/content/ctime/weight/idStr/attr` 各 84，`progress` 81（3 条为 0 被省略，proto3 默认值），`colorful` 5；`progress` 范围 0–31634 ms。mock-nas 用同一 proto 生成 `/compat/dm/seg.so`，sim 播放器解析成功（`sim-nas-bridge-e2e` 中 `simDanmaku=41`，含标记弹幕“[NAS] 本地弹幕测试”）。

### 3.6 非 DASH 回退 → fMP4 分轨（本地 + sim，部分通过）

- `fmp4/split.py`：`ffmpeg -c copy -movflags +frag_keyframe+empty_moov+default_base_moof+global_sidx` 拆为视频/音频两轨，计算 `segment_base`（init = 0..moov 末尾，index = sidx 范围），从 avcC 推导 `codecs`，ffprobe 推导 `bandwidth/frame_rate`。
- 480P 60 s 测试：`video.m4s` / `audio.m4s` box 顺序 `ftyp, moov, sidx, moof, mdat…`，sidx 各 30 个引用校验通过；1080P 120 s 库文件 sidx 60 个引用校验通过。**box 布局与 B 站真实 m4s 相同**（§3.4）。
- 该 1080P 回退产物正是 A1–A3 所有 sim 运行中被 dash.js 播放的媒体（seek 正常）。
- **未在 B 站真实播放器中验证**（412）。

### 3.7 Tampermonkey（sim，部分通过）

方法：`tampermonkey/tm_test.py` 用 Playwright persistent context 加载解包的 TM 5.5.1，安装 `m0-probe.user.js`（`@run-at document-start`，页面上下文注入 hook + 沙箱 `GM_xmlhttpRequest` + postMessage 带随机通道 id 的 ArrayBuffer 桥）。

| 运行 | 结果 |
|---|---|
| `tm-result.json`（首次） | 扩展可安装；Chrome “允许用户脚本”开关为关（`allow_user_scripts.after=false`），但该页仍记录到注入（`page-hook-installed scriptsInDom=3`） |
| `tm-result-toggle-on.json`（打开开关） | sim 页 3 次刷新：沙箱 `t≈39–48 ms, scriptsInDom=2`，页面 hook `scriptsInDom=3`；静态测试页 `timing.html` 3 次：`readyState=complete`、`scriptsInDom=3–4`；**`__playinfo__` setter 未捕获（`stashKeys=null`）**，但 getter 覆盖后页面读到 `undefined`；`sameWindowAsPage=false`（沙箱 window ≠ 页面 window，unsafeWindow 隔离正常）；ArrayBuffer transfer `true`，吞吐见 A3 |
| `tm-result-restarted-profile.json`（重启同一 profile） | 开关仍为开、脚本在 dashboard 中显示，但 6 次页面加载均 **`NO HOOK`** |

截图：`docs/m0-assets/tm-install-page.png`、`tm-allow-user-scripts.png`、`tm-dashboard-enabled.png`、`tm-sim-page-toggle-on.png`、`tm-dashboard-after-restart.png`、`tm-sim-page-restarted-profile.png`（重启后 sim 页显示“（模拟）B站原视频标题”，未接管）。

结论：
- TM MV3 下 `document-start` **不保证早于首个内联 `<script>`**（本环境实测晚 2–3 个脚本；静态页甚至在 `complete` 后）。这可能与 Playwright 自动化环境/首次注册时机有关，但不能排除真实用户环境也有此现象。
- 重启 profile 后失效的原因未查明（可能是自动化环境下 userScripts API 注册未持久化）。
- **未在 live bilibili.com 验证；Violentmonkey、Firefox 未验证；postMessage ArrayBuffer 只在单次运行中成功，未充分验证。**

### 3.8 SQLite FTS5 trigram + WAL（本地，通过）

`sqlite/fts5_trigram.py`（SQLite 3.46.1）：

```
MATCH 3字 '高能预'          -> ['前方高能预警！！！']
MATCH 4字 '前方高能'        -> ['前方高能预警！！！']
MATCH 2字 '高能' (<3 chars) -> []                         ← trigram 不匹配 <3 字
LIKE 2字 '%高能%'           -> ['前方高能预警！！！', '高能']
LIKE 1字 '%好%'             -> 3 条
MATCH case-insensitive 'bgm'-> ['BGM 是什么', 'bgm叫什么名字']
EXPLAIN LIKE uses fts index: SCAN dm VIRTUAL TABLE INDEX 0:L0
```

`sqlite/wal_concurrency.py`：`journal_mode=wal`，2 个写进程各 500 行（`BEGIN IMMEDIATE` + `busy_timeout`）0 错误，4 个读进程各约 76–77 万次读取 0 错误，最终 1000 行。

结论：trigram 适合中文子串检索；**少于 3 字必须回退 LIKE**（PRD F-WEB-1 已写，证实必要）；WAL 多进程读写无锁错误。

### 3.9 未验证项（需登录或用户协助）

失效视频页 URL/DOM 与跳转方式、`/list/` 与 `/list/ml…` 页面、错误码全集 → `remote_status` 映射、Cookie 刷新对浏览器会话的影响、24 小时风控率、`dm_img_*` 要求、新投稿高清晰度出现时间、登录后 1080P/1080P+/4K playurl、真实 B 站播放器取分段方式（Worker/PCDN/SW）、真实评论组件渲染 compat JSON、Violentmonkey/Firefox。详见 §4。

---

## §4 需要登录 / 用户协助的项

| 项 | 为什么本机做不了 | 建议验证方式 |
|---|---|---|
| **A1/A2 live**：真实播放器在 `__playinfo__` 为空时是否请求 playurl；分段走 XHR/fetch/Worker/PCDN/SW | 本机 IP 打开视频页即 412 | 用户在家用网络、日常浏览器（可不登录）运行 `run.py --bvid <公开BV> --name live1 --hook-workers` 和 `--suppress --delay 1500`，回传 `runs/*.json`；或安装 `m0-probe.user.js` 并导出控制台事件 |
| **TM/VM 真实注入时序** | 本机为自动化 Chromium，且 412 | 用户在真实 Chrome（TM）与 Firefox（VM）中打开 B 站视频页，读取 `document.documentElement.dataset.m0Sandbox` 与 `window.__m0tm.events` 的 `scriptsInDom`，确认是否早于内联 `__playinfo__`；重启浏览器后再测一次 |
| postMessage ArrayBuffer（Chrome TM / Firefox VM） | 只跑通 1 次 Chrome TM | 同上，在两种浏览器中执行 `__m0tm.bench(...)` |
| 真实评论组件渲染 compat JSON | 412 | live hook 运行时开启 NAS 接管，截图评论区 |
| 登录后清晰度（1080P/1080P+/4K、HEVC/AV1、杜比/Hi-Res） | 需登录 | 用户用小号（建议非主号）扫码，跑 `probe.py --items playurl` 记录 `quality/accept_quality/dash.video` |
| Cookie 刷新不影响浏览器会话 | 需登录 | 用小号：NAS 扫码独立会话 → 执行一次 Web 端刷新流程 → 在浏览器里确认原会话仍有效 |
| 失效视频页（落地页路径、客户端/服务端跳转、`__INITIAL_STATE__.error`） | 412 | 用户提供若干已失效 BV（已删除/审核中/仅充电/地区限制），在浏览器打开并记录最终 URL、`document.referrer`、`__INITIAL_STATE__` |
| 错误码 → `remote_status` 映射 | 需多种失效样本 | 对上述 BV 用探针请求 view/playurl，汇总 code/message |
| `/list/ml…` 页面结构、分 P 状态 | 需登录 + 412 | 用户打开自己的收藏夹播放页，导出 `__INITIAL_STATE__` 结构 |
| 24 小时风控率、`dm_img_*` 要求 | 本机 IP 已被风控，结果无代表性 | M1 内置的探针/指标在用户 NAS 上运行 24 h，按端点统计 -352/-412 |
| 新投稿高清晰度出现时间 | 需登录 + 长期观察 | 登录后对若干新投稿在 0/1/6/24/48 h 记录 `accept_quality` |
| MCDN/PCDN 域名特征 | 样本太少 | 在用户网络下对多个视频、多个时间点记录 playurl 中的全部 base/backup 域名 |

---

## §5 对 PRD 的建议改动（仅列出，本次不改文件）

1. **§2.8 硬约束 / F-US-2**：保持 **proxy 为默认且推荐**；在 direct 模式说明中补充：“direct 需同时满足 NAS 为 HTTPS（否则混合内容直接 `Failed to fetch`）且用户在 Chrome 中允许 Local Network Access（否则请求挂起直至超时）”。依据：`bench-direct-*.json`。
2. **F-US-6**：规定 GM 代拉的 **Range 分块下限，推荐 ≥1–4 MB**（播放器请求的大 Range 不要再切小）。依据：真实 TM 0.25 MB 2.2 MB/s、1 MB 8.5 MB/s、4 MB 31.3 MB/s。
3. **F-US-4**：补充“**playurl 应答可异步挂起**（等待 lookup），建议 lookup 超时上限 2 s，超时则透传”；sim 已证实挂起 2 s 不影响起播（`a1-nas-delay2000`）。另增加兜底条款：“若 hook 注入时 `__playinfo__` 已被赋值（setter 未触发），读取当前值作为暂存原值，并用 getter 覆盖为空；同时在页面角标提示‘接管可能不完整’”。依据：TM 实测 `scriptsInDom=2–3`、`stashKeys=null`。
4. **F-US-1**：把“必须早于 B 站脚本执行”改为“**尽量**早于；注入时记录 `document.scripts.length` 并上报，晚于内联初始化脚本时按 F-US-4 兜底”；并在 F-US-1 注明需要用户在 Chrome 扩展详情页打开“允许用户脚本”（MV3），脚本安装后提示用户检查。依据：`tm-allow-user-scripts.png`、`tm-result-restarted-profile.json`。
5. **F-US-6 / 新增条目**：**保留 Worker 构造函数 hook + blob 注入 worker-hook 作为兜底**（默认可开，live 确认 B 站不用 Worker 后可关）；同时记录 SharedWorker/ServiceWorker/RTCPeerConnection 出现情况用于诊断。依据：`sim-worker` 漏 1 个请求、`sim-worker-hooked` 0 漏。live 待确认，CSP 待确认。
6. **§5.2**：`/compat/dm/seg.so` 与 `/compat/reply/*` 的 `oid` 语义不同（弹幕 `oid=cid`，评论 `oid=aid`），兼容接口需**按 oid 同时匹配 aid/cid 解析视频**，并明确写入接口说明；mock-nas 实现时在此踩过坑（`mock-nas/server.py` `get_video`）。live 请求也确认了 seg.so 用 `oid=cid&pid=aid`、reply 用 `oid=aid`。
7. **F-DL-3 / F-AUTH-8 / §1**：明确“**未登录 playurl 最高 480P（quality=32）**，下载必须使用已登录账号；登录失效时 P1 应暂停而非降级到 480P 下载”（或至少降级需显式确认）。依据：`probe-BV1ASnE65EWM.json`。
8. **F-DL-2**：写明取流 URL 有效期约 **2 小时**（`deadline-now=7200 s`），下载器应在剩余 <10 分钟时主动重新取流；`segment_base` 一致性校验已有 live 依据可保留。
9. **F-AUTH-7 / F-JOB-5**：明确“**任何 B 站请求前必须先完成 spi 激活（buvid3/buvid4/b_nut）**”；未激活直接请求非 WBI 接口会 412。
10. **§6 部署 / README**：新增风控提示：“数据中心/VPS 出口 IP 可能直接被 412 拦截（M0 实测），建议部署在家用网络；首次启动先做少量探测请求，失败时给出明确提示”；`RATE_LIMIT_RPS` 默认值建议**保守**（M0 用 ≥5 s/请求从未被拒，1 req/s 的长期表现未验证，建议 M1 默认 0.5 req/s 并依据 24 h 数据再调）。
11. **F-DM-1**：补充“seg.so 超出段数时返回 **HTTP 304 空响应**（非错误码）”，抓取器应把 304 视为该段为空/结束。依据：`segment2.http=304`。
12. **F-CM-1/2**：注明未登录 `reply/wbi/main` 只返回少量（本例 3 条）一级评论，评论抓取依赖登录（与 PRD“需要登录态”一致，补充证据）。
13. **F-FAV-5**：错误码映射表初始条目加入 `view code=-404 "啥都木有" → deleted（待二次确认）`，其余码待 §4 补齐。
14. **§7 测试**：把 sim-page + mock-nas + `add_init_script` 作为 F-US 的 Playwright 端到端测试基线（不依赖 B 站可达），并另设需要真实网络的“线上探针”分组，二者结果分开报告。

---

## §6 未完成 / 后续

- [ ] A1/A2 在 live bilibili.com 上复测（需非风控网络，见 §4）——**M2 开工前必须完成**。
- [ ] 真实 TM（Chrome）/VM（Firefox）注入时序与重启后持久性复测；查明 restarted-profile `NO HOOK` 原因。
- [ ] B 站真实评论组件、真实播放器消费 compat 响应（必需字段清单）。
- [ ] 登录后：清晰度、Cookie 刷新、`/list/ml…`、失效页、错误码映射、新投稿清晰度时间线。
- [ ] 24 h 风控率与 `dm_img_*`（放到 M1 的线上探针中收集）。
- [ ] proxy 模式在真实局域网 NAS、高码率（HEVC/AV1/4K）下的吞吐复测。
- [ ] 清理：`spikes/mock-nas/README.md` 中“Real CDN bytes could not be fetched (412)”的说法已过时（匿名 API 探针成功下载了真实 CDN 分轨，见 §3.4）。
