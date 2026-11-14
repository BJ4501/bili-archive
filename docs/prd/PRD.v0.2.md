# Bili-Archive 产品需求文档（PRD）

> 版本：**v0.2**（已根据 Claude Code 审查意见修订，修订记录见文末“审查记录”）
> 日期：2026-10-21  负责人：Jmeow Neko（产品负责人）/ 文档整理：Bili-工程师
> 项目代号：**Bili-Archive**：B 站收藏夹自动归档 + 本地播放系统
> 说明：文中标注 **【M0 实测】** 的内容，是对 B 站接口或 Chrome 当前行为的判断，需要在技术验证阶段确认。

---

## 1. 背景与目标

### 1.1 背景
- 用户 B 站收藏夹里有大量想长期保存的视频。这些视频会因为 UP 主删稿、版权下架、审核等原因**失效**，弹幕和评论也会随时间变化。
- 用户有一台 NAS，希望用 Docker 部署一套自托管系统，把收藏夹内容**自动备份到本地**，并能用两种方式观看：自建的 Web 播放器，以及在 B 站原网页上切换成本地数据源。

### 1.2 目标
| 编号 | 目标 | 衡量标准 |
|---|---|---|
| G1 | 收藏夹新增视频自动抢救和下载 | 新收藏的视频在 1 个轮询周期内**开始抢救**（元数据、封面、弹幕、评论快照）；可下载视频的下载成功率 ≥ 95%（分母不含充电专属、付费、地区限制、收藏前已失效的视频） |
| G2 | 弹幕、评论定期增量更新 | 按“热度衰减”策略刷新，近期视频刷新更频繁，并受请求预算约束 |
| G3 | NAS 一键部署 | `docker compose up -d` 启动，支持 amd64 / arm64 |
| G4 | Web 播放器 | 列表/搜索/筛选、详情、视频+弹幕播放、评论浏览 |
| G5 | Chrome 插件 | 在 bilibili.com 视频页/收藏夹播放页一键切换到 NAS 本地视频和弹幕 |
| G6 | 失效视频可回看 | 已下载的视频失效后仍能完整播放，并保留**元数据历史版本**（标题、封面、简介变更）和多版本媒体（换源、清晰度升级） |

### 1.3 非目标（本期不做）
- 多用户 SaaS、公开分享、转发分发；**家庭成员只读账号（viewer 角色）放到 M3 评估**，MVP 只有单一管理员。
- 番剧/影视（PGC）、课程、直播录制、收藏夹里的音频（type=12）内容下载（只记录条目）。
- 绕过付费/大会员限制：只下载账号本身有权限观看的清晰度和内容。
- 移动端 App（Web 播放器做响应式适配）。
- 不支持 armv7 等 32 位架构。

---

## 2. 用户与场景

**目标用户**：单个个人用户（NAS 管理员本人）。

| 场景 | 描述 |
|---|---|
| S1 收藏即抢救 | 用户在手机上收藏一个视频；一个轮询周期内（默认 ≤ 36 分钟）系统抓取元数据、封面、弹幕和评论快照，随后下载视频（下载可能受静默时间窗推迟，**抢救不受静默时间窗影响**）。 |
| S2 失效回看 | 某收藏视频显示“已失效”；用户在 Web 播放器照常播放，查看当时的弹幕、热评和历史标题/封面。 |
| S3 原站体验 + 本地源 | 用户在 B 站网页（`/video/BV...` 或收藏夹播放页 `/list/ml...`）点击插件按钮，切换为 NAS 本地视频和本地弹幕。 |
| S4 局域网/外网观看 | 在家走局域网，在外走 Tailscale 或反向代理，都需要鉴权和 HTTPS。 |
| S5 管理 | 在管理后台查看任务队列、请求预算、失败重试、存储占用，配置监控的收藏夹和清晰度策略。 |

---

## 3. 功能需求

### 3.1 账号、凭证与设备指纹
- **F-AUTH-1 扫码登录（推荐路径）**：用**主账号**扫码，为 NAS 生成一个**独立会话**，不影响浏览器、手机上的登录。保存 Cookie（`SESSDATA`、`bili_jct`、`DedeUserID` 等）和 `refresh_token`。
- **F-AUTH-2 手动导入 Cookie（高级）**：支持粘贴 Cookie 字符串或 `cookies.txt`，可同时填写 `refresh_token`（浏览器 localStorage 里的 `ac_time_value`）。没有 `refresh_token` 时**禁用自动刷新**并在界面提示。提醒用户：如果导入的是浏览器正在使用的会话，NAS 刷新 Cookie 后浏览器那边会被踢下线，因此建议优先使用 F-AUTH-1。
- **F-AUTH-3 凭证健康检查**：定时调用导航/用户信息类接口检测登录状态，失效时后台告警 + Webhook 通知（M1 只做通用 Webhook）。
- **F-AUTH-4 Cookie 刷新**：参考 bilibili-API-collect 文档中的 Web 端 Cookie 刷新流程（检查是否需要刷新 → 获取 refresh_csrf → 刷新 → 确认），自动续期；失败时提示重新扫码。
- **F-AUTH-5 安全存储**：凭证用 `APP_SECRET_KEY` 派生的密钥加密存储；日志脱敏；API 不返回明文 Cookie；Cookie **不得通过命令行参数传给子进程**（会出现在进程列表里）。
- **F-AUTH-6 WBI 签名**：`img_key`/`sub_key` 按天缓存；遇到 -403/-352 等签名相关错误时强制刷新 key 并重试一次；仍失败则告警。
- **F-AUTH-7 设备指纹管理（新增）**：【M0 实测】
  - 获取并持久化 `buvid3`/`buvid4`/`b_nut`/`_uuid` 等设备标识，并按社区文档完成激活（扫码登录本身不一定下发 buvid3）；
  - 定期生成和刷新 `bili_ticket`（社区文档显示有效期约 3 天）；
  - 每个账号绑定**固定的 UA 和指纹**，不随机切换；
  - 预留部分接口需要的额外风控参数（如 `dm_img_*` 系列）的适配位置。
- **F-AUTH-8 账号选择说明**：用小号只能监控**公开**收藏夹，也拿不到主号的大会员清晰度。默认推荐主号扫码，由用户在开放问题中确认。

### 3.2 收藏夹监控
- **F-FAV-1 收藏夹选择**：拉取账号创建的收藏夹列表，勾选要监控的；支持填写他人**公开**收藏夹的 media_id（只读）。“稍后再看”和订阅合集放到后续版本。
- **F-FAV-2 轮询策略**：
  - 默认每 30 分钟轮询（可配置，最小 10 分钟），±20% 随机抖动；
  - **先比对收藏夹的 `media_count` 和 `mtime`**，没有变化就跳过分页拉取；
  - 有变化时按收藏时间倒序翻页，**至少扫描前 2 页**，再继续翻到遇到已知条目为止（重新收藏、在收藏夹之间移动都会改变 fav_time）；
  - **每日全量对账**（收藏夹全部内容 id 接口）为准，识别取消收藏、移动、失效；
  - 多个收藏夹串行处理，请求共享全局 API 令牌桶。
- **F-FAV-3 条目类型**：`favorite_item` 记录 `resource_type`（视频 2、音频 12、合集 21 等），MVP 只处理视频，其他类型只登记。
- **F-FAV-4 取消收藏**：默认不删除本地文件，只标记 `unfavorited_at`；可配置“取消收藏 N 天后删除”（默认关闭）。
- **F-FAV-5 失效识别（状态机）**：维护“错误码/特征 → `remote_status`”映射表，区分临时和永久状态：
  | remote_status | 典型特征（【M0 实测】） | 处理 |
  |---|---|---|
  | `normal` | 正常 | 正常刷新 |
  | `reviewing` | 审核中（如 62004） | 临时状态，按退避重新检查 |
  | `invisible` | 稿件不可见/仅 UP 主可见（如 62002、62012） | 连续两次一致才确认，之后低频复查 |
  | `deleted` | -404、收藏列表显示“已失效视频” | 确认后停止刷新 |
  | `region_locked` / `charge_only` / `paid` | 地区限制、充电专属、付费 | 不计入下载成功率分母 |
  | `converted_pgc` | 转为番剧（带 `redirect_url`） | 记录跳转目标，不下载 |
  本地归档状态单独记为 `archive_status`：`pending` / `partial` / `complete` / `unsalvageable`（失效前没来得及抢救）。
- **F-FAV-6 手动触发**：后台和 API 支持“立即同步某收藏夹”“立即抢救/下载某 BV 号”。

### 3.3 任务调度与请求预算（新增）
- **F-JOB-1 优先级队列**：`P0 新收藏抢救（元数据+封面+弹幕+评论快照）` > `P1 视频下载` > `P2 首次完整弹幕/评论` > `P3 周期刷新` > `P4 历史回填（历史弹幕、评论全量）`。
- **F-JOB-2 两类限流相互独立**：
  - **API 令牌桶**：所有 B 站 API 请求（含 playurl、弹幕、评论）统一走，默认 1 req/s，支持按任务类别设配额（比如 P3+P4 合计不超过 50%）；
  - **CDN 带宽限制**：视频文件下载**不占用** API 令牌桶，只受带宽上限和下载并发控制。
- **F-JOB-3 熔断**：遇到 -412/-352/验证码类响应时全局熔断，暂停 30–60 分钟后指数退避；验证码无法自动处理，后台提示“请在浏览器中手动完成验证”；恢复时先发少量探测请求。
- **F-JOB-4 任务可靠性**：任务带去重键（同一目标同时只有一个活动任务）、租约（`lease_owner`/`lease_expires_at`，进程崩溃后可被回收）、payload、优先级、重试次数。
- **F-JOB-5 请求预算估算**（默认参数，供调参用，【M0 实测】校准）：
  | 任务 | 单视频请求数（估算） | 说明 |
  |---|---|---|
  | 元数据 + playurl | 2–3 / 每 P | view + playurl |
  | 实时弹幕 | ceil(时长/6min) / 每 P | 10 分钟视频约 2 次 |
  | 评论快照（默认） | ~10 + ≤50 | 一级热评 200 条约 10 页；楼中楼只展开回复数最多的前 50 条，每条取 1 页 |
  | 历史弹幕回溯 30 天 | ~1 + 30 / 每 P | 月索引 + 按天拉取 |
  - 按 1 req/s 估算：单视频首次完整抓取约 1–2 分钟的 API 配额；首次导入 2000 个历史收藏约需 1–3 天。后台展示“预计完成时间”。
  - 首次导入历史收藏时，默认先对全部条目做 P0 抢救，再按收藏时间倒序下载。

### 3.4 视频下载
- **F-DL-1 元数据**：通过视频详情接口获取 aid/bvid、标题、简介、UP 主、发布时间、时长、分 P 列表（cid、分 P 标题、时长）、封面、标签、统计快照；每次刷新时如果元数据有变化，写入**新的 `video_revision`**。
- **F-DL-2 取流**：playurl 优先请求 DASH（`fnval` 包含 DASH/HDR/4K/AV1 等标志位，`fourk=1`）；未登录时清晰度很低，下载默认要求登录态。CDN 选择：优先 upos 主域名或 `backup_url`，避开不稳定的 MCDN/PCDN 节点（如 `*.mcdn.bilivideo.cn`）【M0 实测】。取流 URL 有时效（约 2 小时），下载中途过期时自动重新取流并续传。
- **F-DL-3 清晰度与编码策略**：
  - 策略：`best`（账号可用最高）或 `max:<清晰度>`（默认 `max:1080p`）；
  - **回退顺序：先满足清晰度，再选编码**。在目标清晰度内按编码偏好 `avc > hevc > av1` 选择（可配置）。B 站高档位（4K、1080P60、高码率）经常只有 HEVC/AV1，此时接受非 AVC 编码，并在详情页标注编码；
  - 音频：**始终保留一条 AAC 音轨作为默认轨**；Hi-Res（FLAC）和杜比（E-AC-3）作为可选附加音轨或附加文件（Chrome 对 E-AC-3 基本不支持）；
  - 杜比视界/HDR 默认关闭。
- **F-DL-4 合并**：ffmpeg 无损封装（`-c copy`）成 MP4，加 `-movflags +faststart`（moov 放到文件头，便于浏览器流式播放和拖动）；合并后用 ffprobe 校验时长。
- **F-DL-5 多 P**：每个分 P 独立文件，以 `cid` 标识；可配置“只下载前 N P”（默认不限）。
- **F-DL-6 合集/互动视频**：UGC 合集中的单个视频按普通视频处理；互动视频 MVP 只下载首个节点（每个节点有独立 cid），标注“不完整”。
- **F-DL-7 附属资源**：封面、UP 主头像、CC 字幕（JSON 转 WebVTT/SRT）。
- **F-DL-8 断点续传与重试**：Range 分片下载；失败按 1m/5m/30m/2h/12h 指数退避，最多 5 次，之后进入失败队列可手动重试；每次重试都重新取流。
- **F-DL-9 下载侧限速与风控**：下载并发默认 1；带宽上限可配；请求带 `Referer: https://www.bilibili.com` 和账号绑定的固定 UA；可配置静默时间窗（**只影响 P1 视频下载**，不影响 P0 抢救）。
- **F-DL-10 下载引擎**：
  - M0：可用 **yutto** 快速验证下载链路；
  - M1 起：**API 调用全部由自有适配层完成**（playurl、弹幕、评论统一走全局令牌桶和熔断），只把“CDN 文件下载 + ffmpeg 合并”做成可替换的执行器（内置 httpx 实现，可选 aria2）；
  - 不以库的方式引入 GPL 协议的项目代码（yutto、bilibili-api 的协议以其仓库声明为准），项目协议在立项时确定（见开放问题）。
- **F-DL-11 清晰度补下（新增）**：下载到的清晰度低于策略上限，且视频发布不足 48 小时（B 站高清晰度转码可能滞后），就在 6/24/48 小时后重新探测，有更高清晰度时下载为新版本，旧版本可配置保留或删除。
- **F-DL-12 换源检测（新增）**：刷新元数据时比对 cid 列表，出现新 cid 时下载新版本，**旧版本保留**并标记 `removed_at`。

### 3.5 弹幕抓取与增量更新
- **F-DM-1 数据源**：
  - **实时弹幕（protobuf 分段）**：按 `cid` + `segment_index` 获取，每段 6 分钟，段数 = ceil(时长/360s)；
  - **XML 弹幕**：按 cid，作为兼容回退（受弹幕池上限约束）；
  - **历史弹幕**（需登录）：先查某月有弹幕的日期索引，再按日期拉取，补全被弹幕池上限挤掉的旧弹幕。
- **F-DM-2 存储**：原始响应以**只追加**方式归档到文件（见 3.8）；数据库表 `danmaku` 以 dmid 去重，字段含出现时间（ms）、模式、字号、颜色、发送时间、midHash、内容、池、权重、attr、来源（seg/history/xml）、`first_seen_at`/`last_seen_at`。
- **F-DM-3 增量更新**：按 dmid 合并，只插入新增，更新 `last_seen_at`。**不推断“已删除”**：分段接口只返回弹幕池上限内的结果，某条弹幕这次没拉到不代表被删除。
- **F-DM-4 刷新频率（热度衰减）**：基准时间 = `max(发布时间, 收藏时间)`（取较近者）。
  | 距基准时间 | 弹幕刷新间隔 |
  |---|---|
  | < 7 天 | 每天 |
  | 7–30 天 | 每 3 天 |
  | 30–365 天 | 每 14 天 |
  | > 365 天 | 每 60 天 |
  | `deleted`/`invisible` | 停止（最后一次即最终快照） |
  每个目标的下次刷新时间存于 `refresh_schedule` 表。
- **F-DM-5 历史弹幕**：M1 不做；**M3** 提供历史弹幕回溯（默认回溯 30 天，可配置，走 P4 队列）。
- **F-DM-6 导出**：导出 B 站兼容 XML 和 ASS（供 PotPlayer/mpv）。
- **F-DM-7 特殊弹幕**：高级弹幕（mode 7）、BAS 弹幕原样保存；MVP 只渲染滚动/顶部/底部。
- **F-DM-8 大整数**：dmid、rpid、aid 在 API 输出中**一律用字符串**（超过 JS 的 2^53 精度）。

### 3.6 评论抓取与定期刷新
- **F-CM-1 范围**：视频评论区（type=1，oid=aid）：一级评论、楼中楼、置顶、UP 主点赞/回复标记、表情；评论图片 URL 可选下载。评论抓取**默认要求登录态**（未登录时能看到的评论有限）。
- **F-CM-2 抓取策略**：
  - 默认：热门排序前 **200** 条一级评论；楼中楼只对回复数最多的前 **50** 条展开，每条取前 **10** 条；
  - 可选“全量模式”（按时间翻到底），只建议对少量重点收藏夹开启（P4 队列）；
  - 评论接口以 WBI 游标式为主（翻页参数如 `pagination_str`），接口版本多，以 bilibili-API-collect 文档和实测为准，做成适配层。
- **F-CM-3 存储**：表 `comment`，`rpid` 唯一；字段：`rpid, type, oid, root, parent, dialog, mid, content, like, ctime, reply_count, flags(置顶/UP赞/UP回复), first_seen_at, last_seen_at, raw_json(压缩)`；用户信息去冗余到 `bili_user`；表情映射单独缓存。
- **F-CM-4 刷新**：热度衰减（< 7 天每天，7–30 天每周，30–365 天每月，> 1 年每季度）；upsert 点赞数和回复数，更新 `last_seen_at`。**不推断“已删除”**（跌出前 N 不等于被删除）；只有在全量模式下才对单条评论做定向复查。
- **F-CM-5 隐私**：评论和 midHash（mid 的 CRC32，可被反推）都属于第三方个人信息，只用于个人存档；导出功能默认关闭，导出时可选脱敏。

### 3.7 元数据存储
- 数据库：**MVP 只支持 SQLite**（WAL 模式，`busy_timeout`，写事务用 `BEGIN IMMEDIATE`）；PostgreSQL 放到 M3 以后评估。
- **SQLite 文件必须放在 NAS 本地卷上**，不能放在 SMB/NFS 网络共享上（WAL 会损坏）。
- 数据库迁移：使用迁移工具（如 Alembic），每次迁移前自动备份。
- 核心表（示意）：
```text
account(id, mid, cookie_enc, refresh_token_enc, ua, buvid_json_enc, status, updated_at)
favorite_folder(media_id PK, title, owner_mid, monitored, quality_policy, media_count, mtime, last_synced_at)
favorite_item(folder_id, resource_type, resource_id, fav_time, unfavorited_at, PK(folder_id, resource_type, resource_id))
video(aid PK, bvid UNIQUE, owner_mid, pubdate, duration,
      remote_status, archive_status, first_seen_at, last_checked_at)
video_revision(id, aid, title, desc, cover_path, tags_json, raw_json, captured_at)   -- 元数据历史
page(aid, cid, page_no, part_title, duration, first_seen_at, removed_at)             -- 换源会新增 cid
media_file(id, cid, quality_qn, codec, audio_codec, path, size, created_at, is_primary)  -- 多版本
danmaku(dmid PK, cid, progress_ms, mode, fontsize, color, ctime, mid_hash, content,
        pool, weight, attr, source, first_seen_at, last_seen_at)
comment(rpid PK, type, oid, root, parent, dialog, mid, content, like, ctime,
        reply_count, flags, first_seen_at, last_seen_at, raw_json_zst)
bili_user(mid PK, uname, face_path, updated_at)
refresh_schedule(target_type, target_id, next_run_at, interval_policy, last_ok_at)
job(id, type, target, dedup_key, priority, payload_json, status, attempts,
    next_run_at, lease_owner, lease_expires_at, error, created_at)
stat_snapshot(aid, view, like, coin, fav, danmaku, reply, captured_at)              -- 可选
api_token(id, name, scopes, hash, created_at, revoked_at)
```
- **全文搜索**：SQLite FTS5 使用 **`trigram` 分词器**（需要 SQLite ≥ 3.34），少于 3 个字的查询用 LIKE 兜底；可选弹幕/评论内容索引（M3）。【M0 实测】中文效果。

### 3.8 存储目录结构与权威数据源
- **原则**：`/data` 下的归档文件是**权威来源**（只追加）；数据库是索引和缓存，可以通过 `rebuild-index` 从 `/data` 重建。评论快照**默认开启**。
```
/data                                   # 媒体卷（可以是 NAS 共享目录）
├── videos/
│   └── {bvid 末两位}/{bvid}/            # 按前缀分桶，避免单目录过大
│       ├── revisions/{captured_at}.json # 元数据历史快照
│       ├── cover_{captured_at}.jpg
│       ├── media/
│       │   └── p{page_no:04d}_{cid}_{qn}_{codec}.mp4
│       ├── subtitles/{cid}.{lang}.vtt
│       ├── danmaku/{cid}/{fetched_at}.{seg|history}.pb.zst
│       └── comments/{fetched_at}.json.zst
├── avatars/{mid}.jpg
├── emotes/
└── tmp/                                # 下载中间文件（与 media 同一卷，合并后原子移动）
/config                                 # 必须在本地卷
├── app.db
├── config.yaml
├── backups/
└── logs/
```
- 文件与数据库的映射以 `media_file` 表为准（分 P 序号可能变化，路径里的 page_no 仅供人工浏览）。
- 可选“人类可读视图”（M3）：生成 NFO + **硬链接**（同一卷内）或相对路径，给 Jellyfin/Emby 刮削；不使用软链接（跨容器路径映射不同、Windows SMB 不支持）。

---

## 4. Web 播放器

### 4.1 列表页
- 卡片网格：封面、标题、UP 主、时长、分 P 数、收藏时间、状态徽标（已下载/抢救中/下载中/失败/已失效/未能抢救）。
- 筛选：收藏夹、UP 主、远端状态、归档状态、时间范围、时长、清晰度/编码；排序：收藏时间/发布时间/播放量/时长。
- 搜索：标题/简介/UP 主/标签（FTS5 trigram）。
- 分页/无限滚动，封面缩略图服务端生成、懒加载。

### 4.2 详情/播放页
- 视频：HTML5 `<video>` + HTTP Range；分 P 列表；多版本切换（换源/不同清晰度）；倍速、画中画、全屏、快捷键。显示当前文件编码，浏览器不支持（如 iOS Safari 下的 AV1/FLAC）时提示。
- 弹幕渲染：选用维护活跃的开源播放器/弹幕库（ArtPlayer、DPlayer 等，选型时核实维护状态），或基于 Canvas 自研；支持滚动/顶部/底部、颜色、字号、开关、透明度、显示区域、密度、屏蔽词/正则；大量弹幕按时间窗口分批加载（`/api/.../danmaku?from=&to=`）。弹幕模块抽成独立包，**与 Chrome 插件复用**。
- 基础信息：标题、UP 主、发布时间、简介、标签、统计快照、**元数据历史**（标题/封面变更时间线）、原视频链接、失效标识。
- 评论区：热门/时间排序、楼中楼展开、表情、UP 主标记、分页。
- 字幕：WebVTT 轨道切换（同源加载）。
- **XSS 防护**：评论、弹幕、简介一律转义或白名单渲染。

### 4.3 管理后台
- B 站登录（扫码/Cookie 状态、指纹状态）、收藏夹监控配置、清晰度策略、限速/时间窗、刷新策略。
- 任务队列看板：按优先级分组，进行中/等待/失败，手动重试/取消，日志查看；**请求预算面板**（各类任务配额使用、预计完成时间）；**接口成功率按端点统计**（方便定位接口变更）。
- 存储统计：总占用、按收藏夹/UP 主统计；磁盘告警阈值 = **剩余 < 10% 或 < 50 GB，先到者生效**，触发后暂停 P1 下载（P0 抢救继续）。
- 插件 Token 管理（创建、作用域、撤销）。

---

## 5. Chrome 插件

### 5.1 基本信息
- **Manifest V3**；组件：content script、service worker、options 页（NAS 地址/Token）、popup（当前视频本地状态）。
- content script `matches`：`https://www.bilibili.com/video/*`、`https://www.bilibili.com/list/*`（收藏夹播放页 `/list/ml{media_id}?bvid=...`、稍后再看 `/list/watchlater`）。
- `host_permissions` 只按 origin 匹配；NAS 地址通过 `optional_host_permissions` 在 options 页运行时申请。
- **分发**：MVP 只支持“开发者模式加载已解压的扩展”（Chrome、Edge 均可）；Chrome 应用商店上架视审核情况后续评估。

### 5.2 匹配逻辑
1. 解析 BV 号：`/video/BV...`、`/video/av{aid}`、`/list/...?bvid=`；`b23.tv` 短链跳转后由最终 URL 解析；
2. 分 P：优先读取页面状态（MAIN world 读取 `__INITIAL_STATE__` 等），与 `?p=` 不一致时以页面状态为准；或交给 NAS API 用 bvid + p 查 cid；
3. 监听 SPA 路由变化（切换分 P、连播、推荐视频）重新匹配；
4. 调用 NAS API `GET /api/ext/lookup?bvid=&p=` → 返回是否存在、可用版本、签名媒体 URL、弹幕/评论数据地址；
5. 状态：🟢 本地已有 / 🟡 抢救或下载中 / ⚪ 未收录（有 `ext:enqueue` 权限时可一键加入下载）；
6. **失效视频页**：失效视频可能跳转到 404 页、URL 中没有 BV 号【M0 实测】。兜底：用 `tabs.onUpdated`/`webNavigation` 在跳转前记录 BV 号；popup 提供“输入或搜索 BV 号播放”；
7. MAIN world 与 isolated world 之间用 postMessage 通信，**消息来源不可信**（页面可伪造），必须校验来源和格式，敏感操作（Token、加入下载）只在 service worker 中完成。

### 5.3 视频源替换方案
B 站播放器通过 MSE（`blob:` URL）播放 DASH 流，直接改原 `<video>` 的 `src` 很可能被播放器逻辑覆盖。

| 方案 | 做法 | 优点 | 缺点 |
|---|---|---|---|
| A 覆盖层（MVP） | 暂停并静音原播放器，在播放器容器上叠加插件自己的播放器 | 稳定、与 B 站播放器解耦 | 没有原播放器 UI，需要自绘控制条 |
| A′ 覆盖层 iframe（A 的备选实现） | 覆盖层用扩展自身页面（`web_accessible_resources`）的 iframe，由扩展页面加载 NAS 资源 | 可能规避页面级的本地网络访问/混合内容限制，样式隔离好 | 【M0 实测】可行性 |
| B 替换 src | 直接替换原 `<video>` 的 `src` | 保留原 UI | 与 MSE 逻辑冲突，易失效 |
| C 改写 playurl | MAIN world hook fetch/XHR，把 playurl 响应改写成 NAS 的 DASH 地址 | 原生体验最好 | 复杂、脆弱；需要 NAS 提供 fMP4 + SegmentBase（可从合并后的 MP4 用 `-c copy` 重新封装，不必保留原始 m4s） |

- MVP：方案 A，M0 同时验证 A′，根据结果选定实现。方案 C 放到 M4。
- **覆盖层副作用处理**：持续监听原 `<video>` 并强制暂停（防止自动连播、广告、播放器重建后恢复播放）；拦截键盘事件冒泡，避免与页面快捷键冲突；用 Shadow DOM 隔离样式。
- 弹幕：覆盖层内复用 Web 播放器弹幕模块渲染本地弹幕；视频仍在线时可选“使用 B 站在线弹幕”（后续）。
- 评论：在原评论区上方插入“本地评论快照”标签页（Shadow DOM 隔离，内容转义）。
- 失效视频页没有播放器容器时，在页面主体插入完整本地播放器。

### 5.4 HTTPS、本地网络访问与跨域
- **混合内容**：bilibili.com 是 HTTPS 页面，`http://` 媒体会被自动升级或拦截，因此 **NAS 必须通过 HTTPS 提供服务**。
- **本地网络访问（Local Network Access）**：Chrome 正在对“公网页面访问私有网络地址”增加用户授权/拦截限制，覆盖层里的 `<video>` 发起方是 bilibili.com，可能受影响。【M0 实测】：Chrome 稳定版下分别用 LAN IP、Tailscale `*.ts.net`、内网解析的自有域名测试视频和字幕加载，以及是否弹出授权提示；同时测试 A′ 方案。
- **HTTPS 推荐方案（按推荐度排序）**：
  1. **Tailscale `*.ts.net` 证书**：配置最简单，内外网统一地址；
  2. **自有域名 + DNS-01 签证书 + 内网 DNS 覆盖解析到内网 IP**：注意部分路由器开启 DNS rebinding 保护，会拦截“公网域名解析到私网 IP”，需要加白名单；
  3. 群晖/威联通厂商 DDNS 证书 + 自带反向代理；
  4. 自签证书（不推荐，仅限高级用户）。
- **跨域**：插件 API 请求、字幕和弹幕数据都由 **service worker** 拉取（有 host_permissions，不受页面 CORS 限制），再以数据或 blob URL 交给页面，**页面不直接跨域请求**；`<video>` 媒体请求本身不需要 CORS（字幕 `<track>` 跨域才需要，因此改为 blob 方式）。服务端 CORS 白名单可配置。
- **地址配置**：options 页可配置多个地址（如 ts.net、局域网域名、外网域名），插件按顺序探测 `/api/health` 选用。
- **降级结论**：如果 M0 证明局域网地址在 LNA 限制下不可行，插件 MVP 只支持 ts.net 或公网 HTTPS 地址，并在文档中写明。

### 5.5 鉴权
- 服务端生成 **API Token**（可撤销，作用域 `ext:read`、`ext:enqueue`），插件存于 `chrome.storage.local`，只在 service worker 中使用。
- `<video>` 无法自定义请求头，媒体使用**短时签名 URL**：`/media/{file_id}?exp=&tid=&sig=HMAC(path|exp|token_id)`，默认有效期 6 小时；Token 撤销后对应签名 URL 一并失效。
- **续签**：播放器捕获媒体错误（如 403）→ 重新调用 lookup → 换 src 并恢复原播放进度。
- 长期 Token 不出现在 URL 中。

---

## 6. 系统架构

### 6.1 架构图
```mermaid
flowchart LR
  subgraph NAS[Docker on NAS]
    RP[反向代理 HTTPS<br/>Caddy/NAS自带/Tailscale]
    APP[bili-archive 单进程<br/>API + 调度 + 异步 worker]
    DB[(SQLite<br/>本地卷)]
    FS[(/data 归档与媒体)]
  end
  BILI[(bilibili.com API)]
  CDN[(B 站 CDN)]
  WEB[Web 播放器/管理后台]
  EXT[Chrome 插件]

  APP -- API 令牌桶/熔断 --> BILI
  APP -- 带宽限制 --> CDN
  APP --> DB
  APP --> FS
  WEB --> RP --> APP
  EXT -- service worker / 签名 URL --> RP
  RP -. 可选:媒体文件直出 .-> FS
  EXT -. 原页面 .-> BILI
```

### 6.2 服务拆分
| 模块 | 职责 |
|---|---|
| API | REST API、静态前端、鉴权、签名 URL；媒体 Range 输出（或交给反向代理直出） |
| 调度器 | 收藏夹轮询、`refresh_schedule` 驱动的刷新任务、凭证/指纹/WBI key 维护、清晰度补下和换源检测 |
| worker | 执行任务；所有 B 站 API 调用经同一适配层（令牌桶 + 熔断） |
| 反向代理（可选容器） | HTTPS；可用 `X-Accel-Redirect`/`file_server` 直出媒体文件，API 只负责鉴权 |

- **MVP 采用单进程 + 异步任务**（API、调度、worker 在同一进程内），从结构上避免 SQLite 多进程写锁竞争，也让“全局令牌桶”有明确边界。Redis、多 worker 拆分放到 M3 以后，届时同步迁移 PostgreSQL。

### 6.3 技术选型建议
| 层 | 建议 | 理由 |
|---|---|---|
| 后端 | Python 3.12 + FastAPI + SQLAlchemy + Alembic | 异步 IO 适合抓取；社区资料丰富 |
| 任务队列 | 基于 DB 的轻量队列（租约 + 去重 + 优先级） | NAS 资源有限，少一个组件 |
| HTTP/下载 | httpx（API 适配层）+ 内置分片下载器（可选 aria2）+ ffmpeg | 统一限流 |
| 前端 | Vue 3 或 React + Vite；播放器/弹幕库选型时核实 | 轻量 |
| 插件 | TypeScript + Vite，MV3 | 与 Web 播放器共享弹幕模块 |
| 数据库 | SQLite（MVP） | 单用户足够 |

### 6.4 API 设计概要
```
# 系统认证
POST   /api/auth/login
POST   /api/tokens                     # 创建插件 Token（scopes: ext:read, ext:enqueue）
DELETE /api/tokens/{id}
# B 站账号
POST   /api/bili/qrcode
GET    /api/bili/qrcode/{key}/status
POST   /api/bili/cookie                # 可附带 refresh_token
GET    /api/bili/status                # 登录/指纹/WBI 状态
# 收藏夹
GET    /api/folders
PATCH  /api/folders/{media_id}
POST   /api/folders/{media_id}/sync
# 视频（aid/dmid/rpid 均以字符串返回）
GET    /api/videos?q=&folder=&up=&remote_status=&archive_status=&sort=&page=
GET    /api/videos/{bvid}              # 含 revisions、pages、media_files
POST   /api/videos/{bvid}/rescue       # 立即抢救
POST   /api/videos/{bvid}/download
DELETE /api/videos/{bvid}?files=true
GET    /api/pages/{cid}/danmaku?from=&to=&format=json|xml
GET    /api/videos/{bvid}/comments?sort=hot|time&cursor=&root=
# 媒体
GET    /media/{file_id}                # Range；会话或签名 URL
GET    /media/covers/{bvid}?w=
# 插件
GET    /api/ext/lookup?bvid=&p=        # ext:read
POST   /api/ext/enqueue                # ext:enqueue
# 任务/系统
GET    /api/jobs?status=&priority=
POST   /api/jobs/{id}/retry
GET    /api/stats/budget               # 请求预算与预计完成时间
GET    /api/health
GET    /metrics                        # 可选
```

---

## 7. 部署

### 7.1 docker-compose 示例（示意，非最终）
```yaml
services:
  bili-archive:
    image: ghcr.io/<owner>/bili-archive:0.1.0     # 固定版本标签，同时提供 latest
    container_name: bili-archive
    restart: unless-stopped
    user: "1026:100"                              # 方案一：直接用 NAS 用户 UID:GID 运行（非 root）
    ports:
      - "192.168.1.10:8686:8686"                  # 绑定到局域网 IP；或 127.0.0.1 仅供反代使用
    environment:
      - TZ=Asia/Shanghai
      - APP_SECRET_KEY=${APP_SECRET_KEY}          # 必填，未设置或为示例值时拒绝启动
      - ADMIN_PASSWORD=${ADMIN_PASSWORD:-}        # 为空则首次启动随机生成并打印到日志
      - DOWNLOAD_CONCURRENCY=1
      - RATE_LIMIT_RPS=1
    volumes:
      - /volume1/docker/bili-archive/config:/config   # 必须是本地卷
      - /volume1/bili-archive:/data
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://localhost:8686/api/health"]
      interval: 60s
      timeout: 5s
      retries: 3
  # 可选：HTTPS 反向代理（Caddy）或使用 NAS 自带反代 / Tailscale
```
- **运行用户**：方案一用 compose 的 `user:`（推荐，全程非 root）；方案二提供 `PUID/PGID`，由 entrypoint 以 root 启动后用 gosu 降权。两种方式文档都要写清楚。
- **端口**：Docker `ports` 默认绑定 0.0.0.0，且可能绕过宿主机防火墙；示例默认绑定到局域网 IP 或 127.0.0.1。

### 7.2 环境变量（主要）
| 变量 | 说明 | 默认 |
|---|---|---|
| `TZ` | 时区 | Asia/Shanghai |
| `APP_SECRET_KEY` | 加密与签名主密钥（**必填**；丢失后需要重新登录 B 站，签名 URL 全部失效；提供轮换命令） | 无 |
| `ADMIN_PASSWORD` | 首次启动管理员密码 | 随机生成 |
| `PUID/PGID` | 方案二使用 | 空 |
| `DOWNLOAD_CONCURRENCY` | 并发下载数 | 1 |
| `RATE_LIMIT_RPS` | B 站 API 令牌桶 | 1 |
| `BANDWIDTH_LIMIT` | CDN 下载带宽 | 0（不限） |
| `QUIET_HOURS` | 视频下载时间窗（不影响抢救） | 空 |
| `PUBLIC_BASE_URL` | 外部访问地址（生成签名 URL） | 空 |

### 7.3 NAS 兼容
- **群晖 DSM 7.2+**：Container Manager 导入 compose 项目；HTTPS 用 DSM 反代 + 证书，或 Tailscale 套件。
- **威联通 QTS/QuTS hero**：Container Station 3 支持 compose。
- **Unraid**：提供 Community Applications 模板或 compose 插件；`/config` 放 `appdata`（缓存盘/本地）。
- **通用 Linux / TrueNAS SCALE / 飞牛等**：标准 compose。
- **架构**：buildx 构建 `linux/amd64` + `linux/arm64` 多架构镜像，镜像内置 ffmpeg/ffprobe；不支持 armv7。
- 低配 NAS：只做 `-c copy` 封装，不做服务端转码（后续可选硬件转码）。

### 7.4 升级与迁移
- 镜像语义化版本标签；启动时自动执行数据库迁移，迁移前自动备份 `app.db`；发布说明列出破坏性变更。

---

## 8. 非功能需求

### 8.1 安全
- Web 后台必须登录；插件 Token 可撤销、带作用域；媒体签名 URL 绑定 Token。
- B 站凭证和设备指纹加密存储；日志脱敏；Cookie 不进命令行参数。
- 默认绑定局域网 IP；暴露到公网时要求 HTTPS + 强密码，可选 IP 白名单/2FA（后续）。
- 容器非 root 运行（见 7.1）。
- 评论/弹幕/简介渲染防 XSS（Web 播放器和插件注入的 DOM 都适用）。

### 8.2 性能
- 列表页 1 万视频规模下 P95 < 300 ms。
- 弹幕单窗口（6 分钟）响应 < 200 ms；10 万条弹幕的视频分段加载流畅。
- 媒体 Range 并发 ≥ 3 路 1080P（受 NAS 磁盘/网络限制）；高并发时由反向代理直出文件。
- 常驻内存目标 < 300 MB（不含下载峰值）。

### 8.3 可观测性
- 结构化日志，按天滚动，后台可查看。
- 指标：任务成功/失败、队列长度（按优先级）、请求预算使用、**按端点统计的接口成功率**、熔断次数、存储占用；Prometheus `/metrics` 可选。
- 告警（M1：Webhook）：凭证失效、风控熔断/需要手动验证、磁盘不足、连续下载失败、某端点成功率骤降（疑似接口变更）。

### 8.4 备份与恢复
- SQLite 在线备份每日一份，保留 7 份到 `/config/backups`。
- `/data` 归档文件只追加、为权威来源，数据库丢失时用 `rebuild-index` 重建。
- 建议使用 NAS 快照/Hyper Backup 备份 `/config` 和 `/data`。

### 8.5 测试策略（新增）
- B 站接口**契约测试**：录制真实响应作为测试数据。
- **线上探针**：每天定时用少量请求检测关键接口的结构变化，异常时告警。
- 插件端到端测试：Playwright 加载扩展，覆盖 `/video/` 和 `/list/` 页面。

---

## 9. 风险与合规提示
| 风险 | 说明 | 应对 |
|---|---|---|
| 合规 | 内容版权归原作者/平台；本工具**仅用于个人备份与学习**，不得传播、公开分享或商用；评论和 midHash 属于第三方个人信息 | README 和首次启动时显著提示；不提供公开分享；导出默认关闭 |
| 接口变更 | B 站 Web 接口无官方文档，参数和签名（WBI、bili_ticket 等）可能随时变化 | 适配层隔离；参考社区文档；契约测试 + 线上探针 + 按端点成功率告警 |
| 风控 | 高频请求可能触发 -412/-352、验证码、账号风险 | 设备指纹管理、固定 UA、令牌桶、抖动、熔断、请求预算、保守默认参数 |
| 账号安全 | Cookie 泄露等同账号被盗；NAS 与手机出口 IP 不同可能触发异地登录提示 | 加密存储；NAS 独立会话；小号只能监控公开收藏夹（由用户在开放问题中选择） |
| 存储膨胀 | 高清视频、多版本 | 清晰度上限、旧版本保留策略、磁盘告警、取消收藏后可选清理 |
| 插件兼容 | B 站页面/播放器更新、Chrome 本地网络访问政策变化 | 覆盖层方案降低耦合；选择器集中配置；M0 实测 LNA，准备 ts.net/公网 HTTPS 降级 |
| 混合内容 | 没有 HTTPS 时插件无法播放 | 文档强制要求 HTTPS，并给出推荐方案 |
| 开源协议 | 参考或复用 GPL 项目可能影响本项目协议 | 不以库的方式引入 GPL 代码；立项时确定项目协议 |

---

## 10. 里程碑
| 阶段 | 范围 | 产出 |
|---|---|---|
| **M0 技术验证（约 1.5 周）** | 见下方验证清单 | 可行性报告 + 选定插件方案（A/A′）和默认参数 |
| **M1 MVP（3–4 周）** | 单进程单容器部署；扫码登录 + 设备指纹；收藏夹监控；**P0 抢救链路**；视频下载 + 清晰度补下（F-DL-11）+ 换源检测（F-DL-12）；弹幕实时分段抓取与刷新；评论一级热评快照；Web 列表/详情/播放/弹幕；基础管理后台；多架构镜像；版本化数据模型 | v0.1 可用 |
| **M1.5（1–2 周）** | 评论楼中楼、请求预算面板、元数据历史时间线、Webhook 告警完善 | v0.1.x |
| **M2 插件（2 周，依赖 M0 的 LNA 结论）** | 覆盖层（A 或 A′）、`/video` + `/list` 匹配、lookup/签名 URL/续签、本地弹幕、本地评论标签页、失效页兜底 | 插件 v0.1 |
| **M3 增强** | 历史弹幕回溯、评论全量模式、弹幕/评论全文搜索、统计快照曲线、Jellyfin NFO + 硬链接视图、viewer 角色、PostgreSQL/Redis 拆分评估 | v0.2+ |
| **M4 探索** | 插件方案 C、稍后再看/合集订阅、服务端转码、多账号 | 视需要 |

**M0 验证清单**
- [ ] 新 IP、新指纹跑全流程 24 小时（扫码、收藏夹、view、playurl、分段弹幕、评论 WBI 接口），统计 -352/-412 出现率
- [ ] Cookie 刷新端到端，确认 NAS 独立会话刷新不影响浏览器
- [ ] Chrome 稳定版 LNA 表现：LAN IP / ts.net / 内网解析的自有域名 × 视频和字幕；方案 A 与 A′ 对比
- [ ] `/list/ml...` 收藏夹播放页、失效视频页的 URL 和 DOM 行为
- [ ] 新投稿视频在不同时间点可拿到的清晰度变化
- [ ] 评论默认策略、历史弹幕回溯 30 天的实际请求数和耗时，校准请求预算表
- [ ] FTS5 trigram 中文搜索效果
- [ ] 群晖本地卷上 SQLite 并发读写表现

---

## 11. 开放问题
1. 用主号还是小号登录？（主号可监控私密收藏夹、有大会员清晰度；小号只能监控公开收藏夹）是否有大会员？
2. 默认清晰度上限选 1080P 还是“最高可用”？旧版本（低清/换源前）是否保留？
3. 收藏夹规模大约多少（视频数/总时长）？用于估算存储和首次导入时长。
4. 首次导入历史收藏：全部下载，还是只下载最近 N 条或指定收藏夹（抢救默认全部）？
5. 评论默认 200 条热评 + 楼中楼前 50 条 × 10 是否合适？是否需要评论图片/表情本地化？
6. NAS 型号与 CPU 架构？是否已有 Tailscale、域名或 HTTPS 反代？
7. 是否需要家庭成员只读访问（viewer 角色，当前排在 M3）？
8. 是否需要 Jellyfin/Emby 兼容视图？
9. 项目开源协议（如 MIT/Apache-2.0/GPL-3.0）？是否计划公开代码？

---

## 附录 A：参考资料
- **yutto**（https://github.com/yutto-dev/yutto）：B 站视频下载 CLI，支持 DASH、多 P、弹幕、字幕、封面等。
- **bilibili-API-collect**（https://github.com/SocialSisterYi/bilibili-API-collect）：社区整理的 B 站 API 文档（登录、Cookie 刷新、收藏夹、视频流、弹幕、评论、WBI 签名、bili_ticket 等）。
- **FFmpeg**（https://ffmpeg.org）。
- **Chrome Extensions（Manifest V3）官方文档**（https://developer.chrome.com/docs/extensions）。
- **SQLite FTS5**（https://www.sqlite.org/fts5.html，trigram 分词器）。
> 接口具体 URL 和参数在 M0 确认后写入技术设计文档。

---

## 附录 B：审查记录（v0.1 → v0.2）
审查方式：在本机用 Claude Code（非交互模式，只读权限）以资深架构师/产品经理身份审查 v0.1，完整报告见 [REVIEW.md](../reviews/REVIEW.md)。共 35 条意见 + 11 处不一致。

### 已采纳
| 意见 | 处理 |
|---|---|
| H1 风控前置条件缺失（buvid 激活、bili_ticket、固定 UA） | 新增 F-AUTH-7 设备指纹管理；F-AUTH-6 改为按天缓存 + 出错强制刷新；列入 M0 验证 |
| H2 “建议用小号”与监控私密收藏夹冲突；导入 Cookie 没有 refresh_token | 推荐主号扫码生成 NAS 独立会话；Cookie 导入可附 refresh_token，没有时禁用自动刷新；新增 F-AUTH-8 和开放问题 1 |
| H3 Chrome 本地网络访问限制、局域网 HTTPS、字幕 CORS | 5.4 重写：LNA 风险 + M0 实测、HTTPS 方案排序、DNS rebinding 提示、字幕/弹幕改由 service worker 拉取；新增方案 A′（扩展 iframe）和降级结论 |
| H4 插件 URL 匹配不全（`/list/ml...`、av 号、失效页） | 5.1/5.2 扩充匹配规则、失效页兜底、postMessage 校验 |
| H5 删除检测会误判 | 改为 first_seen_at/last_seen_at，不推断删除 |
| H6 缺少请求预算 | 新增 3.3 任务调度与请求预算：优先级队列、配额、预算表、先抢救后下载；评论默认值下调为 200 + 50×10 |
| H7 yutto 子进程绕开全局限流、Cookie 进命令行、GPL 协议 | yutto 只用于 M0；M1 起 API 全部走自有适配层；CDN 下载不占 API 令牌桶；协议列入开放问题 |
| H8 数据模型缺少版本和任务租约 | 3.7 重做表结构（video_revision、media_file、refresh_schedule、job 租约/去重/优先级、resource_type、remote_status/archive_status 分离）；新增 F-DL-11 清晰度补下、F-DL-12 换源检测，放进 M1 |
| H9 FTS5 中文分词不可用；双数据库工作量翻倍 | 改用 trigram + LIKE 兜底；MVP 只支持 SQLite |
| 中优先级：错误码状态机、轮询优化、playurl/CDN 细节、清晰度与编码回退顺序、AAC 默认音轨、大整数字符串化、评论需登录、验证码处理、覆盖层副作用、`ext:enqueue`、签名 URL 续签、分发方式、XSS、SQLite 不放网络共享、PUID/非 root、默认密钥、端口绑定、迁移/healthcheck、媒体直出、权威数据源、文件命名、软链接、热度基准、磁盘阈值 | 全部写入对应章节 |
| 低优先级：faststart 表述、midHash 隐私、方案 C 不必保留 m4s、编码兼容提示、测试策略、端点成功率面板、viewer 角色、armv7、互动视频 cid | 全部写入（viewer 角色明确列为 M3/非目标） |
| 11 处文档内部不一致 | 逐条修正（S1 改为“开始抢救”、G1 定义分母、历史弹幕归入 M3、M1 告警只做 Webhook、Token 作用域、PostgreSQL 推迟、令牌桶边界、默认密码、评论快照默认开启、小号说明、端口绑定） |
| 里程碑：M0 延长、M1 拆出 M1.5、F-DL-11/12 进 M1、M2 依赖 LNA 结论 | 已调整第 10 节 |

### 未采纳或部分采纳
| 意见 | 原因 |
|---|---|
| 低-26“文档日期 2026-10-21 比今天晚一天” | 不采纳：今天就是 2026-10-21（Asia/Shanghai），审查工具判断有误。“作者”已改为负责人 Jmeow Neko |
| H1 中 `dm_img_*` 参数的具体要求、各 B 站错误码含义、MCDN 域名、Chrome LNA 的具体范围 | 部分采纳：写入文档，但统一标注【M0 实测】，不作为确定结论 |
| H6 中“首次导入几千个收藏要排几周”的估算 | 部分采纳：按调低后的默认参数重新估算为 1–3 天，以 M0 实测为准 |
| 关于 yutto/bilibili-api 为 GPL-3.0 | 部分采纳：以各仓库声明为准，PRD 只规定不以库方式引入 GPL 代码 |
