# Bili-Archive 产品需求文档（PRD）

> 版本：v0.1（初稿，待审查）  日期：2026-10-21  作者：Bili-工程师（Grok Bot）
> 项目代号：**Bili-Archive**：B 站收藏夹自动归档 + 本地播放系统

---

## 1. 背景与目标

### 1.1 背景
- 用户的 B 站收藏夹里有大量想长期保存的视频。这些视频会因为 UP 主删稿、版权下架、审核等原因**失效**，弹幕和评论也会随时间增减。
- 用户有一台 NAS，希望用 Docker 部署一套自托管系统，把收藏夹内容**自动备份到本地**，并能用两种方式观看：自建的 Web 播放器，以及在 B 站原网页上切换成本地数据源。

### 1.2 目标
| 编号 | 目标 | 衡量标准 |
|---|---|---|
| G1 | 收藏夹新增视频自动下载 | 新收藏的视频在 1 个轮询周期 + 下载耗时内入库，成功率 ≥ 95%（可下载视频） |
| G2 | 弹幕、评论定期增量更新 | 按“热度衰减”策略刷新，近期视频刷新更频繁 |
| G3 | NAS 一键部署 | `docker compose up -d` 启动，支持 amd64 / arm64 |
| G4 | Web 播放器 | 列表/搜索/筛选、详情、视频+弹幕播放、评论浏览 |
| G5 | Chrome 插件 | 在 bilibili.com 视频页一键切换到 NAS 本地视频和弹幕 |
| G6 | 失效视频可回看 | 已下载的视频失效后仍能完整播放，并保留下载时的元数据快照 |

### 1.3 非目标（本期不做）
- 多用户 SaaS、公开分享、转发分发。
- 番剧/影视（PGC）、课程（cheese）、直播录制（只作为后续扩展评估）。
- 绕过付费/大会员限制：只能下载账号本身有权限观看的清晰度和内容。
- 移动端 App（Web 播放器做响应式适配即可）。

---

## 2. 用户与场景

**目标用户**：单个个人用户（NAS 管理员本人），可能有家庭成员只读访问。

| 场景 | 描述 |
|---|---|
| S1 收藏即备份 | 用户在手机 B 站上收藏一个视频；半小时内 NAS 自动下载好视频、封面、弹幕和评论。 |
| S2 失效回看 | 某收藏视频已显示“已失效”；用户在 Web 播放器里照常播放，并能看到当时的弹幕和热评。 |
| S3 原站体验 + 本地源 | 用户在 B 站网页打开某视频，因为网络慢或视频已下架，点击插件按钮，播放器切换为 NAS 本地文件并加载本地弹幕。 |
| S4 局域网/外网观看 | 在家用局域网访问；在外通过反向代理/内网穿透（如 Tailscale、frp）访问，需要鉴权。 |
| S5 管理 | 用户在管理后台查看任务队列、失败重试、存储占用，并设置要监控的收藏夹和清晰度策略。 |

---

## 3. 功能需求

### 3.1 账号与凭证管理
- **F-AUTH-1 扫码登录（推荐）**：后端调用 B 站 Web 扫码登录接口（生成二维码 → 轮询扫码状态），前端展示二维码；登录成功后保存 Cookie（`SESSDATA`、`bili_jct`、`DedeUserID`、`buvid3` 等）和 `refresh_token`。
- **F-AUTH-2 手动导入 Cookie**：支持粘贴 Cookie 字符串或上传 Netscape `cookies.txt`。
- **F-AUTH-3 凭证健康检查**：定时调用“导航/用户信息”类接口检测登录状态；失效时在管理后台告警，可选推送通知（Webhook / Bark / Telegram 等，后续扩展）。
- **F-AUTH-4 Cookie 刷新**：参考 bilibili-API-collect 的 Web 端 Cookie 刷新流程（检查是否需要刷新 → 获取 refresh_csrf → 刷新 → 确认），自动续期；失败时降级为提示用户重新扫码。
- **F-AUTH-5 安全存储**：凭证加密存储（用环境变量提供的主密钥做对称加密），日志里不打印凭证；API 不返回明文 Cookie。
- **F-AUTH-6 WBI 签名**：部分 Web 接口需要 WBI 签名，系统需要定期获取并缓存 `img_key` / `sub_key`，并做好签名算法变更时的容错（失败告警，规则可配置）。

### 3.2 收藏夹监控
- **F-FAV-1 收藏夹选择**：登录后拉取账号创建的收藏夹列表，用户勾选要监控的收藏夹；也支持填写他人**公开**收藏夹的 media_id（只读）。可选支持“稍后再看”和“订阅的合集”（后续）。
- **F-FAV-2 轮询策略**：
  - 默认每 **30 分钟**轮询一次（可配置，最小 10 分钟），每次轮询加 ±20% 随机抖动。
  - **增量检测**：收藏夹资源列表按收藏时间倒序，分页拉取，直到遇到已知的 `(media_id, bvid)` 为止；每天做一次**全量对账**（可用“收藏夹全部内容 id”类接口），用来识别取消收藏、失效、移动收藏夹的情况。
  - 多个收藏夹串行轮询，相邻请求间隔 1–3 秒。
- **F-FAV-3 取消收藏处理**：默认**不删除**本地文件，只标记 `unfavorited_at`；可配置“取消收藏 N 天后删除”（默认关闭）。
- **F-FAV-4 失效识别**：收藏列表中 `attr`/标题显示失效（如“已失效视频”）或 view 接口返回错误码时，标记 `status=invalid`，保留本地数据；如果失效前没下载成功，记录为“未能抢救”。
- **F-FAV-5 手动触发**：管理后台和 API 支持“立即同步某收藏夹”“立即下载某 BV 号”。

### 3.3 视频下载
- **F-DL-1 元数据获取**：通过视频详情接口获取 aid/bvid、标题、简介、UP 主、发布时间、时长、分 P 列表（cid、分 P 标题、时长）、封面、标签、统计数据快照。
- **F-DL-2 取流**：使用 playurl 接口，优先请求 **DASH** 格式（音视频分离）；不支持时回退到 FLV/MP4。
- **F-DL-3 清晰度策略**（可配置，全局 + 收藏夹级覆盖）：
  - `best`：账号可用的最高清晰度（受登录状态和大会员限制）；
  - `max:1080p` 等上限模式（节省空间，默认 **1080P**）；
  - 编码偏好：`avc`（兼容性最好，默认）/ `hevc` / `av1`，按优先级回退；
  - 音频：选最高码率，支持 Hi-Res/杜比（如果有）；
  - 杜比视界/HDR 默认关闭（浏览器播放兼容性差）。
- **F-DL-4 合并**：用 **ffmpeg** 无损封装（`-c copy`）把视频流和音频流合成 MP4（`+faststart`，方便浏览器边下边播）；合并后校验时长（ffprobe）。
- **F-DL-5 多 P**：每个分 P 作为独立媒体文件，以 `cid` 标识；支持“只下载前 N P”的上限配置，防止超长合集占满空间（默认不限制）。
- **F-DL-6 合集/互动视频**：普通多 P 支持；UGC 合集（season）中的单个视频按普通视频处理；互动视频（剧情分支）MVP 只下载默认/首个节点，并标注“不完整”。
- **F-DL-7 附属资源**：封面图、UP 主头像、字幕（CC 字幕 JSON，转成 SRT/ASS/WebVTT）、分 P 截图/视频快照（可选）。
- **F-DL-8 断点续传与重试**：
  - 分片/Range 下载，支持断点续传；
  - 失败指数退避重试（1m, 5m, 30m, 2h, 12h），最多 5 次，之后进入“失败”队列，可手动重试；
  - playurl 的地址有时效，重试时要重新取流。
- **F-DL-9 限速与风控规避**：
  - 全局下载带宽上限（默认不限，可配置如 10 MB/s）；
  - 下载并发默认 **1–2 个视频**，API 请求全局令牌桶限流（默认 ≤ 1 req/s）；
  - 带正确的 `Referer: https://www.bilibili.com`、常见 UA、`buvid3` 等；
  - 遇到 `-412`/`-352`/风控验证码类响应时**全局熔断**，暂停 30–60 分钟后指数退避，并在后台告警；
  - 可配置“静默时间窗”（比如只在凌晨 1–7 点下载）。
- **F-DL-10 下载引擎选型**：
  - 方案 A（推荐 MVP）：调用开源 CLI 工具 **yutto**（Python，支持 DASH、多 P、弹幕、字幕、封面等）作为下载执行器，由本系统负责编排和元数据入库；
  - 方案 B：自研下载模块（直接调 playurl + aria2/httpx + ffmpeg），可控性更强；
  - 要求下载器做成抽象接口，方便替换。

### 3.4 弹幕抓取与增量更新
- **F-DM-1 数据源**：
  - **实时弹幕（protobuf 分段）**：Web 端分段弹幕接口按 `cid` + `segment_index` 获取，每段对应 **6 分钟**视频时长，段数 = ceil(时长 / 360s)；
  - **XML 弹幕**：传统 XML 接口（按 cid），作为兼容回退，返回量受弹幕池上限限制；
  - **历史弹幕**（需要登录）：先查询某月有弹幕的日期索引，再按日期拉取当天的弹幕快照；用来补全被“弹幕池上限”挤掉的旧弹幕。
- **F-DM-2 存储**：原始数据落盘（protobuf 原样保存或转换成标准化 JSON），同时写入数据库表 `danmaku`，用 B 站弹幕 `id`（dmid）去重；字段包括：出现时间（ms）、模式、字号、颜色、发送时间、发送者 hash（midHash）、内容、权重、池类型。
- **F-DM-3 增量更新**：每次拉取后按 dmid 合并，只插入新增；记录 `last_fetched_at`、`count`。被删除的弹幕**不删除**本地（标记 `seen_last_at`，可选）。
- **F-DM-4 刷新频率（热度衰减）**：
  | 视频发布/收藏时长 | 弹幕刷新间隔 |
  |---|---|
  | < 7 天 | 每天 1 次 |
  | 7–30 天 | 每 3 天 |
  | 30–365 天 | 每 14 天 |
  | > 365 天 | 每 60 天 |
  | 已失效 | 停止（失效前最后一次即为最终快照） |
  历史弹幕补全：入库时执行一次（可配置回溯天数，默认回溯 30 天，或从发布日起全量；全量回溯请求量大，需要限流）。
- **F-DM-5 导出**：可以导出 B 站兼容的 XML 和 ASS 字幕（方便本地播放器如 PotPlayer/mpv 使用）。
- **F-DM-6 高级弹幕/特殊弹幕**：模式 7（高级弹幕）、BAS 弹幕原样保存；MVP 渲染只支持滚动/顶部/底部，其他模式降级或忽略。

### 3.5 评论抓取与定期刷新
- **F-CM-1 范围**：视频评论区（type=1，oid=aid）；包含一级评论、**楼中楼**（二级回复）、置顶评论、UP 主点赞/回复标记、表情、图片评论的图片 URL（可选下载图片）。
- **F-CM-2 抓取策略**（评论量可能很大，需要限制）：
  - 默认抓**热门排序前 N 条**一级评论（默认 N=500）+ 每条一级评论的前 M 条楼中楼（默认 M=20，楼中楼总数大于 M 时可配置是否全量）；
  - 可选“全量模式”（按时间排序翻页到底），只建议对少量重点收藏夹开启；
  - 评论接口版本较多（分页式和游标式），并可能需要 WBI 签名，以 bilibili-API-collect 文档和实测为准；实现上做成适配层。
- **F-CM-3 存储**：表 `comment`，用 `rpid` 唯一；字段：`rpid, oid, root, parent, mid, uname, avatar, content(含表情占位), like, ctime, reply_count, is_top, up_liked, raw_json`；表情映射单独缓存（表情图片可下载到本地）。
- **F-CM-4 刷新**：与弹幕同样采用热度衰减（间隔可以更长，比如 <7 天每天，7–30 天每周，之后每月，>1 年每季度）；更新时 upsert 点赞数、回复数；已删除的评论保留并标记 `deleted_detected_at`。
- **F-CM-5 隐私**：评论包含第三方用户信息，只用于个人存档；导出/分享功能默认关闭。

### 3.6 元数据存储
- 数据库：**SQLite（默认，WAL 模式）** / **PostgreSQL（可选）**，通过 ORM 抽象。
- 核心表（简化）：
  - `account`（凭证，加密）
  - `favorite_folder`（media_id, title, owner_mid, monitored, quality_policy, last_synced_at）
  - `video`（aid, bvid, title, desc, owner, pubdate, duration, cover_path, status[normal/invalid/deleted], meta_snapshot_json, first_seen_at）
  - `favorite_item`（folder_id, bvid, fav_time, unfavorited_at）：多对多
  - `page`（bvid, cid, page_no, part_title, duration, file_path, quality, codec, size, download_status）
  - `danmaku`（cid, dmid, progress_ms, mode, fontsize, color, ctime, mid_hash, content, pool, weight）
  - `comment`（见 3.5）
  - `job`（type, target, status, attempts, next_run_at, error）
  - `stat_snapshot`（bvid, view, like, coin, fav, danmaku, reply, captured_at）：可选，记录数据变化曲线
- 全文搜索：SQLite FTS5（标题、简介、UP 主、标签；可选弹幕/评论内容）。

### 3.7 存储目录结构
```
/data                              # 挂载到 NAS 共享目录
├── videos/
│   └── {bvid}/
│       ├── meta.json              # 元数据快照（视频详情原始响应精简）
│       ├── cover.jpg
│       ├── p01_{cid}.mp4          # 单 P 视频也使用 p01
│       ├── p01_{cid}.danmaku.pb.zst   # 或 .json.gz：原始弹幕归档
│       ├── p01_{cid}.zh-CN.vtt    # 字幕
│       └── comments/
│           └── snapshot_{date}.json.gz   # 可选：评论快照
├── avatars/{mid}.jpg
├── emotes/
└── tmp/                           # 下载中间文件（合并完成后删除）
/config                            # 数据库、配置、日志
├── app.db
├── config.yaml
└── logs/
```
- 按 `bvid` 而不是标题命名，避免特殊字符/重名问题；可选“人类可读视图”：生成 `{UP主}/{标题} [{bvid}]` 软链接或 NFO 文件，方便 Jellyfin/Emby/Plex 刮削（后续）。

---

## 4. Web 播放器

### 4.1 列表页
- 卡片网格：封面、标题、UP 主、时长、分 P 数、收藏时间、状态徽标（已下载/下载中/失败/已失效）。
- 筛选：收藏夹、UP 主、状态、时间范围、时长区间、清晰度；排序：收藏时间/发布时间/播放量/时长。
- 搜索：标题/简介/UP 主/标签全文搜索；可选弹幕内容搜索（“哪个视频里有人说过 xxx”）。
- 分页/无限滚动，封面懒加载（服务端生成缩略图）。

### 4.2 详情/播放页
- 视频播放：HTML5 `<video>` + HTTP Range（206）流式播放；分 P 选择列表；倍速、画中画、全屏、快捷键（空格、方向键）。
- 弹幕渲染：
  - 推荐使用成熟的开源弹幕渲染库（如 DPlayer、ArtPlayer + 弹幕插件、或 CommentCoreLibrary 等；选型时需要验证维护状态），也可基于 Canvas 自研；
  - 支持滚动/顶部/底部、颜色、字号；弹幕开关、透明度、显示区域、密度、字号缩放；屏蔽词/正则屏蔽；
  - 大量弹幕（> 1 万条）按时间窗口分批加载（前端按段请求 API：`/api/danmaku/{cid}?from=&to=`）。
- 基础信息：标题、UP 主、发布时间、简介、标签、统计快照（以及“下载时 vs 最新”对比）、原视频链接、失效标识。
- 评论区：热门/时间排序、楼中楼展开、表情渲染、UP 主标记；分页加载。
- 字幕：WebVTT 字幕轨道切换。

### 4.3 管理后台
- 登录管理（扫码/Cookie 状态）、收藏夹监控配置、清晰度策略、限速/时间窗、刷新策略参数。
- 任务队列看板：进行中/等待/失败、手动重试/取消、日志查看。
- 存储统计：总占用、按收藏夹/UP 主统计、磁盘剩余空间告警（默认 < 10% 时暂停下载）。

---

## 5. Chrome 插件

### 5.1 基本信息
- **Manifest V3**；权限：`storage`、`activeTab`/`scripting`（按需）；`host_permissions`：`https://www.bilibili.com/video/*` 与用户配置的 NAS 地址（运行时通过 `optional_host_permissions` 申请）。
- 组件：content script（注入视频页）、service worker（API 请求、鉴权）、options 页（NAS 地址/Token 配置）、popup（当前视频的本地状态）。

### 5.2 匹配逻辑
1. 从 URL 解析 `BV号`（`/video/BVxxxx`）和分 P 参数 `?p=N`；
2. 从页面全局状态（如 `window.__INITIAL_STATE__`，需要在 MAIN world 注入读取）或通过 NAS API 用 `bvid + p` 查出 `cid`；监听 SPA 路由变化（切换分 P/推荐视频时 URL 变化）后重新匹配；
3. 调用 NAS API `GET /api/ext/lookup?bvid=&p=` → 返回是否存在、可用清晰度、视频流 URL、弹幕 URL、评论 URL；
4. popup/页面按钮状态：🟢 本地已有 / 🟡 下载中 / ⚪ 未收藏未下载（可一键“加入下载”）。

### 5.3 视频源替换方案（关键难点）
B 站 Web 播放器通过 MSE（`blob:` URL）播放 DASH 流，播放器内部状态复杂，**直接改原 `<video>` 的 `src` 很可能被播放器逻辑覆盖或导致报错**。方案对比：

| 方案 | 做法 | 优点 | 缺点 |
|---|---|---|---|
| A 覆盖层（推荐 MVP） | 暂停并静音原播放器，在播放器容器上叠加插件自己的 `<video>`（src=NAS URL）和弹幕层 | 稳定、与 B 站播放器解耦 | 失去原播放器的 UI，需要自绘简单控制条 |
| B 替换 src | 拦截原 `<video>`，替换 `src` 为 NAS 地址 | 保留原 UI 外观 | 原播放器 MSE 逻辑会冲突，B 站更新后容易失效 |
| C 拦截 playurl | 在 MAIN world hook `fetch`/XHR，把 playurl 响应改写成指向 NAS 的 DASH 地址 | 原生体验最好，原弹幕系统可用 | 需要 NAS 提供分离的 DASH 音视频文件 + 对应 SegmentBase 信息，实现复杂且脆弱 |

- MVP 采用方案 A；方案 C 作为后续探索（需要保留原始 m4s 或转封装成 fMP4）。
- 弹幕：覆盖层模式下由插件自己渲染本地弹幕（复用 Web 播放器的弹幕渲染模块）；可选“使用 B 站在线弹幕”（视频仍在线时）。
- 评论：在原评论区上方插入“本地评论快照”标签页（视频已失效时尤其有用），渲染 NAS 返回的评论。
- 失效视频页：B 站失效视频页面可能没有播放器容器；插件需要检测这种情况并在页面主体区域插入完整的本地播放器。

### 5.4 跨域、混合内容与 NAS 地址配置
- **混合内容**：bilibili.com 是 HTTPS 页面，页面里的 `<video>` 加载 `http://` 资源会被 Chrome 自动升级为 https 或拦截。因此**NAS 服务需要通过 HTTPS 提供**，可选方式：
  - 反向代理 + 有效证书（群晖/威联通自带反代与 Let's Encrypt；或 Caddy/Traefik 容器）；
  - Tailscale 提供的 `*.ts.net` HTTPS 证书；
  - 自签证书并导入系统信任（不推荐，面向高级用户）。
- **CORS**：插件的 API 请求走 service worker（有 host_permissions 时不受页面 CORS 限制）；`<video>` 媒体请求本身不需要 CORS，但如果要用 Canvas 截图等操作则需要服务端返回 `Access-Control-Allow-Origin: https://www.bilibili.com`。服务端 CORS 白名单可配置。
- **地址配置**：options 页配置“局域网地址”和“外网地址”两个地址，插件自动探测可用地址（健康检查 `/api/health`），优先局域网。

### 5.5 鉴权
- 服务端生成**API Token**（管理后台创建，可撤销，带作用域：`ext:read`）；插件保存在 `chrome.storage.local`。
- `<video>` 无法自定义请求头，媒体 URL 用**短时签名 URL**：`/media/{cid}.mp4?exp=...&sig=HMAC(...)`，有效期默认 6 小时，由 lookup 接口签发。
- 不在 URL 中暴露长期 Token。

---

## 6. 系统架构

### 6.1 架构图
```mermaid
flowchart LR
  subgraph NAS[Docker on NAS]
    API[api-server<br/>REST API + 静态 Web]
    SCH[scheduler<br/>定时轮询/刷新编排]
    WK[worker x N<br/>下载/弹幕/评论]
    DB[(SQLite / PostgreSQL)]
    Q[(任务队列<br/>DB 队列 或 Redis)]
    FS[(/data 媒体存储)]
    RP[反向代理 HTTPS<br/>可选 Caddy]
  end
  BILI[(bilibili.com API / CDN)]
  WEB[Web 播放器/管理后台]
  EXT[Chrome 插件]

  SCH --> Q
  API --> Q
  Q --> WK
  WK --> BILI
  WK --> FS
  WK --> DB
  API --> DB
  API --> FS
  WEB --> RP --> API
  EXT --> RP
  EXT -. 原页面 .-> BILI
```

### 6.2 服务拆分
| 服务 | 职责 |
|---|---|
| `api` | REST API、静态前端托管、媒体 Range 流、鉴权、签名 URL |
| `scheduler` | 收藏夹轮询、刷新任务生成（热度衰减）、凭证检查、WBI key 刷新 |
| `worker` | 执行任务：元数据、下载合并、弹幕、评论、封面；全局限流 + 熔断 |
| `redis`（可选） | 任务队列 / 分布式限流；MVP 可不用 |
| `caddy`（可选） | HTTPS 反向代理 |

MVP 可以把 api + scheduler + worker 合并为**单容器多进程**（或单进程 + 后台线程），降低 NAS 部署门槛；用环境变量控制角色，后续再拆分。

### 6.3 技术选型建议
| 层 | 建议 | 理由 |
|---|---|---|
| 后端 | Python 3.12 + FastAPI + SQLAlchemy | 生态里有 yutto、bilibili-api 等 Python 库，方便参考；异步 IO 适合爬取 |
| 任务队列 | MVP：基于 DB 的轻量队列（或 APScheduler + 内部队列）；扩展：Redis + arq/Celery/Dramatiq | NAS 资源有限，少一个组件少一份维护 |
| 下载 | yutto（子进程）或自研 httpx + ffmpeg | 见 F-DL-10 |
| 前端 | Vue 3 / React + Vite + TailwindCSS；播放器 ArtPlayer/DPlayer（待验证）+ 弹幕插件 | 轻量 |
| 插件 | TypeScript + Vite（CRXJS 或类似工具） | MV3 |
| 数据库 | SQLite（默认）/ PostgreSQL | 单用户场景 SQLite 足够 |
| 媒体工具 | ffmpeg/ffprobe（镜像内置） | |

### 6.4 API 设计概要
```
# 认证
POST   /api/auth/login                 # 系统管理员登录（本地账号）
POST   /api/tokens                     # 创建插件 Token
# B 站账号
POST   /api/bili/qrcode                # 生成扫码二维码
GET    /api/bili/qrcode/{key}/status   # 轮询扫码状态
POST   /api/bili/cookie                # 手动导入
GET    /api/bili/status
# 收藏夹
GET    /api/folders                    # 列表（含监控状态）
PATCH  /api/folders/{media_id}         # 开关监控/策略
POST   /api/folders/{media_id}/sync
# 视频
GET    /api/videos?q=&folder=&up=&status=&sort=&page=
GET    /api/videos/{bvid}
POST   /api/videos/{bvid}/download     # 手动下载/重试
DELETE /api/videos/{bvid}?files=true
GET    /api/videos/{bvid}/pages/{cid}/danmaku?from=&to=&format=json|xml
GET    /api/videos/{bvid}/comments?sort=hot|time&page=&root=
# 媒体
GET    /media/{cid}.mp4                # Range 支持；cookie 会话或签名 URL
GET    /media/covers/{bvid}.jpg?w=
# 插件
GET    /api/ext/lookup?bvid=&p=        # 返回签名媒体 URL、弹幕/评论 URL
# 任务/系统
GET    /api/jobs?status=
POST   /api/jobs/{id}/retry
GET    /api/health
GET    /metrics                        # Prometheus（可选）
```

---

## 7. 部署

### 7.1 docker-compose 结构示例（示意，非最终）
```yaml
services:
  bili-archive:
    image: ghcr.io/<owner>/bili-archive:latest   # 多架构 amd64/arm64
    container_name: bili-archive
    restart: unless-stopped
    ports:
      - "8686:8686"
    environment:
      - TZ=Asia/Shanghai
      - PUID=1000            # 匹配 NAS 用户，避免权限问题
      - PGID=1000
      - APP_SECRET_KEY=change-me     # 凭证加密/签名密钥
      - ADMIN_PASSWORD=change-me
      - DB_URL=sqlite:////config/app.db
      - DOWNLOAD_CONCURRENCY=1
      - RATE_LIMIT_RPS=1
    volumes:
      - ./config:/config
      - /volume1/bili-archive:/data   # 群晖示例路径
  # 可选：HTTPS
  # caddy:
  #   image: caddy:2
  #   ports: ["443:443"]
  #   volumes: ["./Caddyfile:/etc/caddy/Caddyfile", "caddy_data:/data"]
```

### 7.2 环境变量（主要）
| 变量 | 说明 | 默认 |
|---|---|---|
| `TZ` | 时区 | Asia/Shanghai |
| `PUID/PGID` | 文件属主 | 1000 |
| `APP_SECRET_KEY` | 加密与签名主密钥（**必填**） | 无 |
| `ADMIN_PASSWORD` | 首次启动的管理员密码 | 随机生成并打印到日志 |
| `DB_URL` | 数据库连接 | SQLite |
| `REDIS_URL` | 可选 | 空 |
| `DOWNLOAD_CONCURRENCY` | 并发下载数 | 1 |
| `RATE_LIMIT_RPS` | B 站 API 限流 | 1 |
| `BANDWIDTH_LIMIT` | 下载带宽 | 0（不限） |
| `QUIET_HOURS` | 下载时间窗 | 空 |
| `PUBLIC_BASE_URL` | 外部访问地址（生成签名 URL 用） | 空 |

### 7.3 NAS 兼容
- **群晖 DSM 7.2+**：Container Manager 导入 compose 项目；数据卷放在 `/volume1/...`；HTTPS 用 DSM 自带反代 + 证书。
- **威联通 QTS/QuTS**：Container Station 3 支持 compose；路径示例 `/share/Container/...`。
- **Unraid**：提供 Community Applications 模板（XML）或 compose 插件；路径 `/mnt/user/appdata/...` 与 `/mnt/user/media/...`。
- **通用 Linux/飞牛/TrueNAS SCALE**：标准 compose。
- **架构**：用 buildx 构建 `linux/amd64` + `linux/arm64` 多架构镜像；基础镜像需要包含 ffmpeg（arm64 可用的 Debian slim + 发行版 ffmpeg）。
- 低配 NAS（如 J4125、ARM 4 核）：合并只用 `-c copy` 不转码；不做服务端转码（后续可选硬件转码）。

---

## 8. 非功能需求

### 8.1 安全
- Web 后台必须登录；插件使用可撤销 Token；媒体使用签名 URL。
- B 站凭证加密存储；日志脱敏（Cookie、Token、签名）。
- 默认只监听局域网；暴露到公网时强烈建议 HTTPS + 强密码，可选 2FA/IP 白名单（后续）。
- 容器以非 root（PUID/PGID）运行。

### 8.2 性能
- 列表页 1 万视频规模下 P95 < 300 ms（SQLite + 索引 + FTS5）。
- 弹幕接口单段（6 分钟窗口）响应 < 200 ms；10 万条弹幕视频可流畅加载（分段）。
- 媒体流支持 Range，多客户端并发 ≥ 3 路 1080P 不卡顿（受 NAS 磁盘/网络限制）。
- 常驻内存目标 < 300 MB（不含下载峰值）。

### 8.3 可观测性
- 结构化日志（JSON 可选）、按天滚动；管理后台日志查看。
- 指标：任务成功/失败数、队列长度、风控熔断次数、存储占用（Prometheus `/metrics` 可选）。
- 告警：凭证失效、风控熔断、磁盘不足、连续下载失败 → Webhook 通知。

### 8.4 备份与恢复
- 数据库定期自动备份（SQLite 在线备份 API，每日一份，保留 7 份）到 `/config/backups`。
- `meta.json` 和弹幕/评论归档文件随媒体保存，**即使数据库丢失也能通过扫描 `/data` 重建索引**（提供 `rebuild-index` 命令）。
- 建议用户用 NAS 自带快照/Hyper Backup 备份 `/config` 和 `/data`。

---

## 9. 风险与合规提示
| 风险 | 说明 | 应对 |
|---|---|---|
| 合规 | 下载内容版权归原作者/平台；本工具**仅用于个人备份与学习**，不得传播、公开分享或商用；评论含第三方个人信息 | README 和首次启动时显著提示；不提供公开分享功能 |
| 接口变更 | B 站 Web 接口无官方文档，参数/签名（WBI 等）可能随时变化 | 接口适配层隔离；依赖社区文档（bilibili-API-collect）和 yutto 的更新；监控失败率 |
| 风控 | 高频请求可能触发 -412/-352、验证码、账号风险 | 严格限流、抖动、熔断、时间窗；默认保守参数 |
| 账号安全 | Cookie 泄露等同账号被盗 | 加密存储、最小暴露面、建议使用小号（可选） |
| 存储膨胀 | 高清视频体积大 | 清晰度上限、空间告警、取消收藏后可选清理 |
| 插件兼容 | B 站页面 DOM/播放器更新导致插件失效 | 覆盖层方案降低耦合；选择器集中配置 |
| 混合内容 | 没有 HTTPS 时插件无法播放 | 文档明确要求 HTTPS，并提供多种 HTTPS 方案 |

---

## 10. 里程碑
| 阶段 | 范围 | 预期产出 |
|---|---|---|
| **M0 技术验证（1 周）** | 扫码登录、收藏夹拉取、yutto 下载一个多 P 视频、protobuf 弹幕拉取、评论接口、插件覆盖层 PoC（HTTPS 下播放 NAS 视频） | 可行性报告 |
| **M1 MVP（3–4 周）** | 单容器部署；收藏夹监控 + 自动下载；弹幕/评论首次抓取 + 定期刷新；Web 列表/详情/播放/弹幕；基础管理后台；arm64/amd64 镜像 | v0.1 可用 |
| **M2 插件（2 周）** | Chrome 插件覆盖层模式、lookup/签名 URL、本地弹幕、本地评论标签页、失效页注入 | 插件 v0.1 |
| **M3 增强** | 历史弹幕补全、评论全量模式、全文搜索弹幕、通知、Jellyfin NFO、统计快照曲线、Redis 拆分 | v0.2+ |
| **M4 探索** | 插件方案 C（playurl 改写）、稍后再看/合集订阅、服务端转码、多账号 | 视需要 |

---

## 11. 开放问题
1. 默认清晰度上限选 1080P 还是“最高可用”？用户是否有大会员（影响 4K/高码率）？
2. 收藏夹规模大约多少（视频数/总时长）？用于估算存储和首次全量同步时长。
3. 首次同步历史收藏时，是否全量下载，还是只下载最近 N 条或指定收藏夹？
4. 评论默认抓多少条？是否需要评论图片/表情本地化？
5. NAS 型号与 CPU 架构？是否已有 HTTPS 反代/域名/Tailscale？
6. 是否需要家庭成员多用户只读访问？
7. 插件是否需要支持 Edge 等其他 Chromium 浏览器（理论上兼容）？
8. 是否希望兼容 Jellyfin/Emby 媒体库目录格式？

---

## 附录 A：参考资料
- **yutto**（https://github.com/yutto-dev/yutto）：B 站视频下载 CLI，支持 DASH、多 P、弹幕（XML/ASS）、字幕、封面等。
- **bilibili-API-collect**（https://github.com/SocialSisterYi/bilibili-API-collect）：社区整理的 B 站 API 文档（登录、收藏夹、视频流、弹幕、评论、WBI 签名等）。
- **FFmpeg**（https://ffmpeg.org）：音视频合并与探测。
- Chrome Extensions Manifest V3 官方文档（https://developer.chrome.com/docs/extensions）。

> 注：以上接口细节以实际调试为准，具体 URL 和参数在 M0 阶段确认后补充到技术设计文档。
