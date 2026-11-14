# Bili-Archive PRD v1.0

> 状态：定稿 · 日期：2026-10-21 · 负责人：Jmeow Neko · 协议：MIT
> 本文档是需求唯一真源，需求编号（F-xxx）稳定，供开发引用。

## 1. 目标与范围

**目标**：自动归档 B 站收藏夹（视频、弹幕、评论、元数据），在 NAS 上用 Docker 部署，提供 Web 播放器和 Chrome 插件两种播放方式。

**范围内**
- 监控收藏夹，下载**全部**视频，不预设收藏夹规模。
- 弹幕、评论首次抓取并定期增量刷新。
- 失效视频：优先抢救元数据，已下载内容永久可回看。
- Web 播放器 + 管理后台；Chrome 插件（MV3）。
- Docker 镜像（amd64/arm64）+ docker-compose。

**范围外**
- 网络接入（HTTPS、反代、证书、域名、内网穿透）：由用户自行部署，本项目只提供可配置的服务地址。
- 多用户/分享；PGC（番剧、影视）、课程、直播；音频（只登记条目）；绕过付费或大会员限制；移动 App；armv7。

## 2. 功能需求

### 2.1 账号（F-AUTH）
| 编号 | 需求 |
|---|---|
| F-AUTH-1 | 扫码登录：为 NAS 生成独立会话，保存 Cookie（`SESSDATA`、`bili_jct`、`DedeUserID` 等）和 `refresh_token`。 |
| F-AUTH-2 | 手动导入 Cookie 字符串或 `cookies.txt`，可附带 `refresh_token`；没有 `refresh_token` 时禁用自动刷新并提示。 |
| F-AUTH-3 | 定时检查登录状态；失效时后台告警并发送 Webhook。 |
| F-AUTH-4 | 按 Web 端流程自动刷新 Cookie；失败时提示重新扫码。 |
| F-AUTH-5 | 凭证加密存储（密钥由 `APP_SECRET_KEY` 派生）；日志脱敏；API 不返回明文；Cookie 不通过命令行参数传递。 |
| F-AUTH-6 | WBI：`img_key`/`sub_key` 按天缓存，签名类错误时强制刷新并重试一次。 |
| F-AUTH-7 | 设备指纹：生成、激活并持久化 `buvid3`/`buvid4`/`b_nut`/`_uuid`；定期刷新 `bili_ticket`；每个账号绑定固定 UA。 |
| F-AUTH-8 | **两种账号模式**（系统内只有一个生效账号，可切换）：<br>• **主号模式**：主号扫码；可监控自己的全部收藏夹（含私密），清晰度按主号权限。<br>• **小号模式**：小号登录；输入主号 `mid` 列出其**公开**收藏夹，或直接填 `media_id`；只能拉取公开收藏夹，清晰度按小号权限。后台提示：需要主号把目标收藏夹设为公开。 |

### 2.2 收藏夹监控（F-FAV）
| 编号 | 需求 |
|---|---|
| F-FAV-1 | 列出可监控的收藏夹（主号模式：自己创建的；小号模式：目标 mid 的公开收藏夹或指定的 `media_id`），勾选后开始监控。 |
| F-FAV-2 | 轮询：默认每 30 分钟（最小 10 分钟），±20% 抖动。先比对 `media_count`/`mtime`，没变化就跳过；有变化时按收藏时间倒序至少扫描前 2 页，再翻到出现已知条目为止。每日按“收藏夹全部内容 id”做一次全量对账（识别新增、取消收藏、移动、失效）。 |
| F-FAV-3 | `favorite_item` 记录 `resource_type`；只处理视频（type=2），其他类型只登记。 |
| F-FAV-4 | 取消收藏：只标记 `unfavorited_at`，不删除文件；可选“N 天后删除”（默认关闭）。 |
| F-FAV-5 | 远端状态 `remote_status`：`normal`/`reviewing`/`invisible`/`deleted`/`region_locked`/`charge_only`/`paid`/`converted_pgc`。由错误码映射表判定（可配置），非 `normal` 状态连续 2 次一致才确认；`reviewing` 按退避复查。元数据/状态复查间隔同 F-DM-4（失效后低频复查：每 30 天）。本地归档状态 `archive_status`：`pending`/`partial`/`complete`/`unsalvageable`。 |
| F-FAV-6 | 手动触发：同步某收藏夹、抢救/下载某个 BV 号。 |

### 2.3 调度与限流（F-JOB）
| 编号 | 需求 |
|---|---|
| F-JOB-1 | 优先级：**P0 抢救**（元数据、封面、弹幕、评论快照）> **P1 视频下载** > P2 首次完整弹幕/评论 > P3 周期刷新 > P4 回填（历史弹幕、评论全量）。 |
| F-JOB-2 | **新收藏**先入 P0，P0 完成后再入 P1。**已失效或疑似失效**（非 `normal`）的条目在 P0 内排最前，尽量抢救失效列表里还能拿到的元数据。 |
| F-JOB-3 | **视频下载节奏**：P1 默认串行（`DOWNLOAD_CONCURRENCY` 默认 1，可调大）；两个视频开始下载的最小间隔 `DOWNLOAD_INTERVAL` 可配置（默认 **10 分钟**，可设为 0）；另有带宽上限、静默时间窗（只作用于 P1）。 |
| F-JOB-4 | **API 令牌桶**：所有 B 站 API 请求共用（默认 1 req/s），可按优先级设置配额；CDN 文件下载不占用令牌桶。 |
| F-JOB-5 | 熔断：遇到 -412/-352/验证码时全局暂停 30–60 分钟并指数退避；后台提示“请在浏览器中手动完成验证”；恢复时先发少量探测请求。 |
| F-JOB-6 | 任务表支持去重键（每个目标同时只有一个活动任务）、租约（崩溃后可回收）、优先级、payload、重试次数。 |
| F-JOB-7 | 首次导入：全部条目先入 P0，然后按收藏时间倒序入 P1，所有视频都下载。 |

### 2.4 视频下载（F-DL）
| 编号 | 需求 |
|---|---|
| F-DL-1 | 元数据：aid/bvid、标题、简介、UP 主、发布时间、时长、分 P（cid、标题、时长）、封面、标签、统计。内容有变化时写入新的 `video_revision`。 |
| F-DL-2 | 取流：playurl 优先 DASH（`fnval` 含 DASH/HDR/4K/AV1 位，`fourk=1`），不可用时回退 FLV/MP4；优先 upos/`backup_url`，避开 MCDN/PCDN；取流 URL 过期时重新取流并续传。 |
| F-DL-3 | 清晰度：全局策略加收藏夹级覆盖，`max:<清晰度>`（**默认 `max:1080p`**）或 `best`。先满足清晰度，再按编码偏好选择（默认 `avc > hevc > av1`）。默认音轨始终为 AAC；Hi-Res/杜比可选作为附加音轨。HDR/杜比视界默认关闭。 |
| F-DL-4 | ffmpeg `-c copy` 封装为 MP4，加 `-movflags +faststart`；合并后用 ffprobe 校验时长。 |
| F-DL-5 | 多 P：每个分 P 单独成文件，以 cid 标识，全部下载。 |
| F-DL-6 | UGC 合集里的单个视频按普通视频处理；互动视频只下载首个节点，标记为“不完整”。 |
| F-DL-7 | 附属资源：封面、UP 主头像、CC 字幕（转 WebVTT）。 |
| F-DL-8 | Range 断点续传；按 1m/5m/30m/2h/12h 退避重试，共 5 次，之后进入失败队列，可手动重试。 |
| F-DL-9 | 请求头带 `Referer: https://www.bilibili.com` 和账号绑定的固定 UA。 |
| F-DL-10 | 所有 API 调用走自有适配层（受令牌桶和熔断约束）；“CDN 下载 + ffmpeg 合并”实现为可替换执行器（内置 httpx）。不以库的方式引入 GPL 代码。 |
| F-DL-11 | 清晰度补下：发布不足 48 小时且清晰度低于策略上限时，在 6/24/48 小时后重新探测，更高清晰度作为新版本下载。 |
| F-DL-12 | 换源：刷新元数据时比对 cid 列表，新 cid 下载为新版本；**旧版本始终保留**（标记 `removed_at`）。 |

### 2.5 弹幕（F-DM）
| 编号 | 需求 |
|---|---|
| F-DM-1 | 来源：protobuf 分段（每段 6 分钟，段数 = ceil(时长/360s)）为主，XML 作回退；历史弹幕（需登录，先查月日期索引再按天拉取）只在 P4 执行（M3）。 |
| F-DM-2 | 原始响应只追加归档到文件；按 dmid 去重入库。 |
| F-DM-3 | 增量合并：插入新增弹幕，更新 `last_seen_at`；不推断“已删除”。 |
| F-DM-4 | 刷新间隔（基准时间 = max(发布时间, 收藏时间)）：<7 天每天；7–30 天每 3 天；30–365 天每 14 天；>365 天每 60 天；`deleted`/`invisible` 停止刷新。 |
| F-DM-5 | 导出 XML / ASS。 |
| F-DM-6 | mode 7 / BAS 弹幕原样保存；渲染只支持滚动、顶部、底部。 |

### 2.6 评论（F-CM）
| 编号 | 需求 |
|---|---|
| F-CM-1 | 抓取对象：type=1、oid=aid；一级评论、楼中楼、置顶、UP 主点赞/回复标记、表情。需要登录态。 |
| F-CM-2 | 默认策略：热门前 200 条一级评论；楼中楼只对回复数最多的前 50 条展开，每条取 10 条（均可配置）。全量模式（按时间翻到底）可在收藏夹级开启，走 P4。适配 WBI 游标接口（`pagination_str`）。 |
| F-CM-3 | 按 `rpid` upsert 点赞数、回复数和 `last_seen_at`；不推断“已删除”；评论快照只追加归档。 |
| F-CM-4 | 刷新间隔：<7 天每天；7–30 天每周；30–365 天每月；>365 天每季度。 |
| F-CM-5 | 评论和 midHash 属于第三方个人信息：只做个人存档，导出默认关闭，导出时可选脱敏。 |

### 2.7 Web 播放器与管理后台（F-WEB）
| 编号 | 需求 |
|---|---|
| F-WEB-1 | 列表：卡片（封面、标题、UP 主、时长、分 P 数、收藏时间、状态徽标）；按收藏夹、UP 主、`remote_status`、`archive_status`、时间、时长、清晰度/编码筛选；排序；FTS5 trigram 搜索（标题、简介、UP 主、标签；少于 3 字时用 LIKE）；封面缩略图懒加载。 |
| F-WEB-2 | 播放：`<video>` + Range；分 P 切换；版本切换（换源/清晰度）；倍速、画中画、全屏、快捷键；显示编码，浏览器不支持时提示。 |
| F-WEB-3 | 弹幕：滚动/顶部/底部、颜色、字号；开关、透明度、显示区域、密度、屏蔽词/正则；按时间窗分批加载。弹幕渲染做成独立模块，插件复用。 |
| F-WEB-4 | 详情：基础信息、统计、元数据历史时间线、原链接、失效标识；评论（热门/时间排序、楼中楼、表情）；WebVTT 字幕。 |
| F-WEB-5 | 所有 UGC（评论、弹幕、简介）转义或白名单渲染。 |
| F-WEB-6 | 后台：账号模式与登录状态、收藏夹监控、清晰度策略、下载节奏/限流/时间窗、刷新策略；按优先级查看任务队列，可重试/取消，查看日志；按端点统计接口成功率；存储统计；磁盘告警（剩余 <10% 或 <50 GB 时暂停 P1）；插件 Token 管理。 |

### 2.8 Chrome 插件（F-EXT）
**方案：覆盖层**。暂停原播放器，在其容器上叠加插件自己的播放器（Shadow DOM），播放 NAS 本地视频并渲染本地弹幕。

| 编号 | 需求 |
|---|---|
| F-EXT-1 | Manifest V3；content script 匹配 `https://www.bilibili.com/video/*` 和 `https://www.bilibili.com/list/*`；NAS 地址通过 `optional_host_permissions` 在运行时申请；以“开发者模式加载已解压扩展”分发（Chrome/Edge）。 |
| F-EXT-2 | 配置（options 页）：**NAS 服务地址**（完整 base URL，可配置多个，按顺序探测 `/api/health`）、API Token。 |
| F-EXT-3 | 识别：从 `/video/BV…`、`/video/av…`、`/list/…?bvid=` 解析视频（av 号本地转为 BV 号）；分 P 以页面状态（MAIN world 读取）为准，其次 `?p=`；监听 SPA 路由变化。 |
| F-EXT-4 | 调用 `GET /api/ext/lookup` 获取状态（本地已有/处理中/未收录）、版本、签名媒体 URL；有 `ext:enqueue` 权限时可一键加入下载。 |
| F-EXT-5 | 覆盖层：持续强制暂停原 `<video>`（防连播、广告、播放器重建）；拦截键盘事件冒泡；复用 F-WEB-3 渲染弹幕。 |
| F-EXT-6 | 本地评论：在原评论区上方插入“本地评论快照”标签页。 |
| F-EXT-7 | 失效视频：跳转前记录 BV 号（`tabs.onUpdated`）；页面没有播放器容器时插入完整播放器；popup 支持输入 BV 号播放。 |
| F-EXT-8 | API、弹幕、字幕、评论数据都由 service worker 请求，页面不直接跨域请求；MAIN world 与 isolated world 之间的 postMessage 要校验来源和格式；Token 只在 service worker 中使用。 |
| F-EXT-9 | 签名 URL 过期（媒体返回 403）时重新 lookup，换 src 并恢复播放进度。 |

## 3. 数据

### 3.1 数据模型（SQLite，WAL）
```text
account(id, mode[main|alt], mid, target_mid, cookie_enc, refresh_token_enc, ua, fingerprint_enc, status, updated_at)
favorite_folder(media_id PK, title, owner_mid, monitored, quality_policy, full_comment_mode, media_count, mtime, last_synced_at)
favorite_item(media_id FK, resource_type, resource_id, fav_time, unfavorited_at, PK(media_id, resource_type, resource_id))
video(aid PK, bvid UNIQUE, owner_mid, pubdate, duration, remote_status, archive_status, first_seen_at, last_checked_at)
video_revision(id, aid, title, desc, cover_path, tags_json, raw_json, captured_at)
page(aid, cid, page_no, part_title, duration, first_seen_at, removed_at)
media_file(id, cid, quality_qn, codec, audio_codec, path, size, created_at, is_primary)
danmaku(dmid PK, cid, progress_ms, mode, fontsize, color, ctime, mid_hash, content, pool, weight, attr, source[seg|xml|history], first_seen_at, last_seen_at)
comment(rpid PK, type, oid, root, parent, dialog, mid, content, like, ctime, reply_count, flags, first_seen_at, last_seen_at, raw_json_zst)
bili_user(mid PK, uname, face_path, updated_at)
refresh_schedule(target_type[danmaku|comment|meta|quality], target_id, next_run_at, interval_policy, last_ok_at)
job(id, type, target, dedup_key, priority, payload_json, status, attempts, next_run_at, lease_owner, lease_expires_at, error, created_at)
stat_snapshot(aid, view, like, coin, fav, danmaku, reply, captured_at)
api_token(id, name, scopes, hash, created_at, revoked_at)
```
- 只支持 SQLite（≥ 3.34，FTS5 trigram）；写事务使用 `BEGIN IMMEDIATE` + `busy_timeout`；`/config` 必须放在本地卷。
- 使用 Alembic 做迁移，迁移前自动备份。
- aid、cid、dmid、rpid 在 API 中一律以字符串输出。

### 3.2 存储目录
`/data` 下的归档文件是权威来源（只追加），数据库可通过 `rebuild-index` 从 `/data` 重建。
```
/data/videos/{bvid末两位}/{bvid}/
  revisions/{captured_at}.json
  cover_{captured_at}.jpg
  media/p{page_no:04d}_{cid}_{qn}_{codec}.mp4
  subtitles/{cid}.{lang}.vtt
  danmaku/{cid}/{fetched_at}.seg{n}.pb.zst | {fetched_at}.history.{date}.pb.zst | {fetched_at}.xml.zst
  comments/{fetched_at}.json.zst
/data/avatars/{mid}.jpg
/data/emotes/
/data/tmp/            # 与 media 同卷，合并完成后原子移动
/config/app.db  config.yaml  backups/  logs/
```
- 文件与记录的映射以 `media_file` 表为准。

## 4. 架构

```mermaid
flowchart LR
  subgraph Docker[bili-archive 容器]
    API[API + 静态前端]
    SCH[调度器]
    WK[异步 worker]
    AD[B 站 API 适配层<br/>令牌桶 + 熔断]
    DL[下载执行器<br/>httpx + ffmpeg]
  end
  DB[(SQLite /config)]
  FS[(/data)]
  BILI[(B 站 API)]
  CDN[(B 站 CDN)]
  WEB[Web 播放器/后台] --> API
  EXT[Chrome 插件] --> API
  SCH --> DB
  WK --> AD --> BILI
  WK --> DL --> CDN
  API --> DB
  API --> FS
  WK --> DB
  DL --> FS
```
- 单容器、单进程（API、调度器、worker 在同一事件循环）。
- 技术栈：Python 3.12、FastAPI、SQLAlchemy、Alembic、httpx、ffmpeg；前端 Vue 3 或 React + Vite；插件 TypeScript + Vite。
- 任务队列基于数据库实现（见 F-JOB-6）。

## 5. API
```
POST   /api/auth/login
GET    /api/tokens
POST   /api/tokens                       # scopes: ext:read, ext:enqueue
DELETE /api/tokens/{id}
POST   /api/bili/qrcode
GET    /api/bili/qrcode/{key}/status
POST   /api/bili/cookie                  # 可附 refresh_token
PUT    /api/bili/mode                    # main | alt；alt 模式 target_mid 可选
GET    /api/bili/status
GET    /api/folders                      # alt 模式：返回 target_mid 的公开收藏夹
POST   /api/folders                      # 按 media_id 添加
PATCH  /api/folders/{media_id}
POST   /api/folders/{media_id}/sync
GET    /api/videos?q=&folder=&up=&remote_status=&archive_status=&qn=&codec=&dur_min=&dur_max=&fav_from=&fav_to=&sort=fav_time|pubdate|view|duration&order=asc|desc&page=
GET    /api/videos/{bvid}                # 含 revisions、pages、media_files
POST   /api/videos/{bvid}/rescue
POST   /api/videos/{bvid}/download
DELETE /api/videos/{bvid}?files=true
GET    /api/pages/{cid}/danmaku?from=&to=&format=json|xml|ass
GET    /api/videos/{bvid}/comments?sort=hot|time&cursor=&root=
GET    /media/{file_id}                  # Range；会话或签名 URL
GET    /media/covers/{bvid}?w=
GET    /api/ext/lookup?bvid=&p=          # ext:read
POST   /api/ext/enqueue                  # ext:enqueue
GET    /api/jobs?status=&priority=
POST   /api/jobs/{id}/retry
POST   /api/jobs/{id}/cancel
GET    /api/settings                     # 后台可覆盖的运行参数
PUT    /api/settings
GET    /api/logs?level=&since=
GET    /api/stats                        # 存储、队列、按端点接口成功率
GET    /api/health
GET    /metrics
```
- 鉴权：后台使用会话；插件使用 Bearer Token。
- 签名 URL：`/media/{file_id}?exp=&tid=&sig=HMAC(path|exp|token_id)`，默认有效期 6 小时；Token 撤销后对应签名 URL 一并失效。
- CORS 白名单可配置（默认允许 `https://www.bilibili.com` 和插件 origin）。

## 6. 部署
- 镜像：`ghcr.io/<owner>/bili-archive`，`linux/amd64` + `linux/arm64`，内置 ffmpeg/ffprobe；语义化版本标签 + `latest`；启动时自动迁移数据库；内置 healthcheck。

```yaml
services:
  bili-archive:
    image: ghcr.io/<owner>/bili-archive:1.0.0
    restart: unless-stopped
    ports:
      - "8686:8686"
    environment:
      - TZ=Asia/Shanghai
      - PUID=1000
      - PGID=1000
      - APP_SECRET_KEY=${APP_SECRET_KEY}
      - ADMIN_PASSWORD=${ADMIN_PASSWORD:-}
    volumes:
      - ./config:/config
      - ./data:/data
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://localhost:8686/api/health"]
      interval: 60s
```

| 环境变量 | 说明 | 默认 |
|---|---|---|
| `APP_SECRET_KEY` | 加密/签名主密钥；必填，缺失或为示例值时拒绝启动 | — |
| `ADMIN_PASSWORD` | 首次启动的管理员密码 | 随机生成并打印到日志 |
| `TZ` | 时区 | Asia/Shanghai |
| `PUID`/`PGID` | 运行用户/组 | 1000/1000 |
| `POLL_INTERVAL` | 收藏夹轮询间隔 | 30m |
| `DOWNLOAD_INTERVAL` | 两个视频开始下载的最小间隔 | 10m |
| `DOWNLOAD_CONCURRENCY` | 并发下载数 | 1 |
| `BANDWIDTH_LIMIT` | 下载带宽上限 | 0（不限） |
| `QUIET_HOURS` | P1 静默时间窗 | 空 |
| `RATE_LIMIT_RPS` | API 令牌桶速率 | 1 |
| `PUBLIC_BASE_URL` | 生成签名 URL 用的外部地址 | 空 |
| `WEBHOOK_URL` | 告警 Webhook | 空 |

- 以上参数在后台可覆盖，后台设置优先。
- 容器以 root 启动，entrypoint 按 `PUID`/`PGID`（默认 1000）修正 `/config`、`/data` 属主后降权运行。

## 7. 非功能需求
| 类别 | 要求 |
|---|---|
| 安全 | 后台登录；Token 可撤销、带作用域；凭证加密；日志脱敏；非 root 运行；UGC 防 XSS |
| 性能 | 列表 P95 < 300 ms；弹幕 6 分钟窗口查询 < 200 ms；常驻内存 < 300 MB |
| 可观测 | 结构化日志按天滚动；指标：任务成功/失败、各优先级队列长度、按端点接口成功率、熔断次数、存储占用；Webhook 告警：凭证失效、熔断/需要验证、磁盘不足、连续失败、端点成功率骤降 |
| 备份 | SQLite 每日在线备份，保留 7 份到 `/config/backups`；`rebuild-index` |
| 测试 | 接口契约测试（录制响应）、每日线上探针、插件 Playwright 端到端测试 |
| 合规 | 仅限个人备份与学习，README 和首次启动时提示；不提供分享功能 |

## 8. 里程碑
| 阶段 | 范围 |
|---|---|
| M0 验证 | 完成第 9 节待验证清单 |
| M1 MVP | 账号两种模式 + 指纹；收藏夹监控；F-JOB 全部；视频下载（含 F-DL-11/12）；弹幕分段抓取与刷新；一级评论快照；Web 列表/详情/播放/弹幕；后台；多架构镜像 |
| M1.5 | 楼中楼、元数据历史时间线、告警完善 |
| M2 插件 | F-EXT 全部 |
| M3 | 历史弹幕回溯、评论全量模式、弹幕/评论全文搜索、统计曲线 |

## 9. 待验证清单（M0）
- [ ] 风控：buvid 激活、`bili_ticket`、`dm_img_*` 参数的实际要求；24 小时全流程的 -352/-412 出现率
- [ ] 错误码 → `remote_status` 映射；失效视频页的 URL/DOM 行为
- [ ] MCDN/PCDN 域名特征；取流 URL 有效期
- [ ] 刷新 Cookie 时 NAS 独立会话不影响浏览器会话
- [ ] `/list/ml…` 页面结构与分 P 状态读取
- [ ] 新投稿视频高清晰度的出现时间（校准 F-DL-11）
- [ ] 覆盖层在 Chrome 稳定版下加载 NAS 媒体的行为（混合内容、本地网络访问提示）
- [ ] FTS5 trigram 中文搜索效果

## 参考
- https://github.com/yutto-dev/yutto
- https://github.com/SocialSisterYi/bilibili-API-collect
- https://ffmpeg.org
- https://developer.chrome.com/docs/extensions
- https://www.sqlite.org/fts5.html
