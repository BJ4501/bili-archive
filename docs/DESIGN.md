# 当前设计

本文按仓库现有代码描述 Node.js 实现。部署和开发入口见[项目 README](../README.md)，问题、迁移验收和待实测事项见 [TODO](TODO.md)。

## 1. 系统组成

Bili-Archive 将 B 站收藏夹中的普通视频归档到本地，提供独立 Web 播放器和 B 站页面上的油猴脚本接管。当前采用单个 Node.js 服务进程，HTTP 服务、调度循环和任务执行器共用事件循环及 SQLite 数据库。

```text
React Web 界面 ──────────── /api、/media ───┐
油猴脚本（GM 请求）──────── /compat、/media ┤
                                         ▼
                              Fastify + createApp
                                │             │
                         JobScheduler       Worker
                                └── job 表 ───┘
                                         │
                         归档、下载、弹幕、评论服务
                              │                 │
                        B 站接口与 CDN     SQLite + 归档文件
```

| 位置 | 实际职责 |
|---|---|
| [server/src](../server/src) | TypeScript 后端，使用 Fastify、better-sqlite3、SQLite、undici 和 ffmpeg/ffprobe |
| [web/src](../web/src) | React、TypeScript、React Router、Tailwind CSS 4；Vite 构建，dash.js 播放 DASH 媒体 |
| [userscript/src](../userscript/src) | 油猴脚本的沙箱、页面 hook、Worker hook 和通信协议 |
| [docker](../docker)、[Dockerfile](../Dockerfile)、[docker-compose.yml](../docker-compose.yml) | 构建前端和脚本，安装后端与媒体工具，配置容器启动和数据卷 |
| [server/tests](../server/tests)、[web/e2e](../web/e2e)、[userscript/e2e](../userscript/e2e) | 后端测试、Web 浏览器测试和模拟 B 站页面测试 |
| [spikes](../spikes) | 独立的接口、浏览器和媒体格式验证代码，不参与生产服务启动 |

后端按职责分层：

- `app/`：显式组装依赖，负责 HTTP、CLI 和后台生命周期。
- `config/`：环境配置、运行时设置的类型与校验。
- `modules/`：账号、认证、设置、视频库、下载、弹幕、评论、搜索、兼容接口、运维和重建。模块按需要分为 `routes`、`service`、`repository`。
- `jobs/`：持久化队列、租约、优先级、刷新策略和执行预算。
- `runtime/`：Worker、周期调度、看门狗和跨业务模块的任务编排。
- `integrations/`：B 站协议、限流、风控、ffmpeg/ffprobe 和 Webhook。
- `infrastructure/`：SQLite、迁移、备份、加密、HTTP 传输、日志和文件存储。
- `shared/`：保留整数精度的 JSON、微秒时间及通用类型。
- `migrations/`：位于 `server/` 下，保留旧数据库的 12 个迁移版本。

路由负责协议转换，不直接查库；业务服务不依赖 Fastify，仓储不负责网络请求。依赖约束由 [dependencies.test.ts](../server/tests/architecture/dependencies.test.ts) 检查。`jobs` 和 `runtime` 仍在同一服务内运行，不是独立服务。

## 2. 启动与配置

### 启动入口

生产入口是 `bili-archive serve`，本地编译后可用 `npm start` 或 `node dist/main.js serve`。入口显式调用 `createApp({ background: true, ... })`，启动 API 和完整后台任务系统。

`createApp()` 默认不启动后台任务，用于测试和只需要 API 的场合。此时 API 可以接收任务，但后台不会消费队列。

CLI 创建配置目录和日志，应用工厂执行数据库迁移、加载运行配置、初始化账号与认证、组装业务服务和后台运行时。生产入口启用后台任务后监听 HTTP；`SIGINT`、`SIGTERM` 会等待任务取消、HTTP 连接、数据库和日志清理。

依据：[cli.ts](../server/src/app/cli.ts)、[create-app.ts](../server/src/app/create-app.ts)、[runtime/system.ts](../server/src/runtime/system.ts)。

### 配置来源

1. `Settings` 从进程环境读取配置，**不自动读取 `.env`**。Compose 读取仓库根目录的 `.env`，再通过服务的 `environment` 配置传入容器。
2. 后台设置写入 SQLite 的 `setting` 表。属于 `RuntimeSettings` 的字段以数据库覆盖值优先，环境变量提供默认值；将覆盖值设为 `null` 会恢复环境默认值。
3. 路径、监听地址、CORS 和运维采样间隔等属于启动配置，需要重启。将新变量写入 Compose 的 `.env` 前，还需要确认 Compose 文件确实向容器传递该变量。

| 配置 | 代码默认值或含义 |
|---|---|
| `APP_SECRET_KEY` | 必填，用于凭证加密、管理员会话和媒体 URL 签名；需与数据库备份一并保管 |
| `ADMIN_PASSWORD` | 数据库没有管理员密码哈希时必填；环境密码优先，不生成或输出随机密码 |
| `CONFIG_DIR`、`DATA_DIR` | `/config`、`/data`；本地启动需指定可写目录 |
| `HOST`、`PORT` | `0.0.0.0`、`8686`；Compose 的宿主端口由 `HOST_PORT` 控制 |
| `WEB_DIST_DIR`、`USERSCRIPT_PATH` | 默认未设置；分别指定 Web 构建目录和 `.user.js` 文件，容器中已配置 |
| `POLL_INTERVAL` | 30 分钟，收藏夹轮询带 ±20% 抖动 |
| `DOWNLOAD_CONCURRENCY`、`DOWNLOAD_INTERVAL` | 1；两次视频下载开始时间至少相隔 10 分钟 |
| `RATE_LIMIT_RPS`、`BANDWIDTH_LIMIT` | B 站 API 每秒 0.5 次；媒体下载默认不限带宽 |
| `QUALITY_POLICY`、`CODEC_PREFERENCE` | `max:1080p`；依次偏好 `avc`、`hevc`、`av1` |
| `HISTORY_DANMAKU_ENABLED` | 默认开启历史弹幕回填 |
| `FAVORITE_SINCE` | 收藏夹默认归档起点（UTC 时间或日期），留空表示不限制 |
| `DISK_MIN_FREE_RATIO`、`DISK_MIN_FREE_BYTES` | 10%、50 GiB；任一阈值不足即视为低磁盘空间 |
| `PUBLIC_BASE_URL` | 浏览器可访问的 NAS 地址，用于脚本更新地址等响应 |
| `OPS_SNAPSHOT_INTERVAL` | 默认 30 分钟，最小 1 分钟；运维采样保留 180 天 |

容器默认以 root 运行入口脚本，按 `PUID`、`PGID` 调整目录属主，再通过 `su-exec` 降权。媒体下载、格式检查、封面缩放和导出依赖 ffmpeg/ffprobe；在容器外运行时需自行安装。

依据：[config/settings.ts](../server/src/config/settings.ts)、[settings/service.ts](../server/src/modules/settings/service.ts)、[entrypoint.sh](../docker/entrypoint.sh)、[operations/service.ts](../server/src/modules/operations/service.ts)。

## 3. 归档与任务流程

### 账号和收藏夹

系统支持主号、小号两种模式，同一时间只有一个当前 B 站账号。支持扫码登录和 Cookie 导入；Cookie 缺少 `refresh_token` 时无法自动刷新。凭证与设备指纹加密存入数据库，风控状态也会保存并在启动时恢复。

收藏夹同步比较远端条目数和修改时间，按需分页读取并核对成员。普通视频资源（`type=2`）进入视频归档流程；其他资源类型只登记收藏关系。取消收藏会更新关系上的 `unfavorited_at`，不会自动删除本地视频。

- 归档起点支持全局默认（`FAVORITE_SINCE`）与单收藏夹覆盖（`favorite_folder.since`）；覆盖值为 `NULL` 时继承全局，设为 `1970-01-01T00:00:00Z` 表示本收藏夹显式不限制。
- 收藏时间早于生效起点的视频只登记收藏关系，不创建视频记录与任务，因此范围外视频在 B 站失效时无法自动抢救；已有视频记录的旧条目照常复查。
- `synced_since` 记录上次成功同步的生效起点；起点前移时进入回填模式，忽略快速跳过与已知条目提前停止，补录新纳入区间的视频；起点后移保留已归档和已入队内容。

依据：[accounts/service.ts](../server/src/modules/accounts/service.ts)、[library/folders-service.ts](../server/src/modules/library/folders-service.ts)。

### 订阅

订阅是收藏夹之外的另一种发现来源，支持 UP 主投稿、合集和系列。`subscription_sync` 任务只负责发现视频，并与收藏夹共用 `LibraryService.trackSource`：遵守「不再同步」列表，未归档的新视频创建 P0 `rescue`，之后的流程完全相同。

- 发布时间早于 `since` 的视频不入库。`since` 默认为添加时刻；修改后清空同步水位并重新扫描。
- 投稿列表按发布时间倒序，翻页到早于 `since` 的条目为止；完成过一次扫描后，遇到含已知条目的页即停止。
- 合集按合集内顺序返回，新条目可能出现在任意位置，因此合集和系列扫描全部分页。条目总数与首页都无变化时跳过，但每天及手动同步时完整扫描。
- 单次同步最多读取 200 页（6000 条），超出部分记录告警，不会自动续扫。
- 扫描结果在一个事务中落库，中途请求失败不写入任何条目。
- 清晰度策略与全量评论开关和收藏夹合并生效。订阅信息只存数据库，离线重建不能从归档文件恢复。

依据：[library/subscriptions-service.ts](../server/src/modules/library/subscriptions-service.ts)、[bilibili/space.ts](../server/src/integrations/bilibili/space.ts)。

### 新视频进入系统

1. 收藏夹同步登记视频和收藏关系，创建 P0 `rescue` 任务。
2. `rescue` 获取视频元数据、封面和头像，保存元数据版本。接口无法返回完整资料时，可能使用收藏夹列表中的资料保存快照。
3. 本次元数据获取成功且远端状态正常时，创建 P0 弹幕快照、P0 评论快照和 P1 视频下载任务。无法下载的条目不会继续安排这些后续任务。
4. 刷新计划另行安排 P2 首次弹幕、评论抓取；首次抓取完成后按策略安排周期刷新，并按配置创建历史弹幕或全量评论任务。

P1 下载在元数据任务结束后即可入队，**不会等待全部 P0 弹幕和评论任务结束**。手动下载已知视频可以直接创建 P1 任务，未知视频先创建 `rescue`。

依据：[runtime/handlers.ts](../server/src/runtime/handlers.ts)、[library/service.ts](../server/src/modules/library/service.ts)、[jobs/schedules.ts](../server/src/jobs/schedules.ts)。

### 优先级与执行资源

| 优先级 | 当前承载的任务 |
|---|---|
| P0 | 收藏夹与订阅同步、元数据归档、弹幕与评论快照；界面称为「抢救」 |
| P1 | 视频下载及清晰度升级下载 |
| P2 | 首次常规弹幕、评论抓取 |
| P3 | 元数据、弹幕、评论周期刷新，以及清晰度探测 |
| P4 | 历史弹幕、全量评论回填 |

Worker 有两类执行名额：普通任务默认 2 个，P1 下载按 `DOWNLOAD_CONCURRENCY` 单独控制。队列按 `priority → sort_key → next_run_at → id` 领取到期任务。P0 内收藏夹同步、手动任务、疑似失效条目和普通条目还有各自排序。

优先级影响等待任务的领取和 API 请求排序，不会抢占已经运行的任务。P1 受登录状态、磁盘空间、静默时段和下载间隔限制；API 风控暂停作用于使用 B 站 API 的任务。令牌桶限制 B 站 API 请求，媒体 CDN 下载使用独立的字节限速器。

队列持久化在 `job` 表中，活跃任务通过去重键和唯一索引防止重复入队。领取、状态更新及成功后的后续任务入队使用数据库写事务。租约由心跳续期，过期任务会被回收；普通可重试失败的等待时间依次为 1 分钟、5 分钟、30 分钟、2 小时、12 小时，即首次执行后最多再重试 5 次。风控、未登录等延后执行情况有单独处理。

当前启动逻辑会回收所有 `running` 任务，限流器和执行器也按进程维护，因此部署应保持单实例、单进程。不能直接使用 Node.js cluster、多进程管理器或多个容器共享同一数据库。

依据：[runtime/worker.ts](../server/src/runtime/worker.ts)、[jobs/queue.ts](../server/src/jobs/queue.ts)、[jobs/types.ts](../server/src/jobs/types.ts)、[jobs/gates.ts](../server/src/jobs/gates.ts)、[jobs/policy.ts](../server/src/jobs/policy.ts)、[bilibili/rate-limit.ts](../server/src/integrations/bilibili/rate-limit.ts)。

## 4. 各类内容的实际覆盖范围

### 视频与元数据

元数据变化会生成 `video_revision`。分 P 以 `cid` 标识；远端移除的分 P 会被标记，本地已有文件可以继续保留。远端状态与本地归档状态分别记录，非正常远端状态需要连续观测确认；远端失效不会自动进入「不再同步」列表。

下载按活动分 P 处理，优先保存 DASH 原始音视频分轨。非 DASH 源经过 ffmpeg 合并、拆分为 fMP4；媒体处理使用流复制，浏览器能否播放仍取决于原始编码。下载支持 Range 续传、过期取流地址刷新、分段索引与时长检查，文件验证后从临时目录移入归档目录。

`archive_status=complete` 表示视频下载流程判定活动分 P 的媒体已完成，且没有记录不完整原因。**它不表示评论、弹幕和历史回填全部完成。** 互动视频会记录不完整原因。

新投稿的清晰度补档依赖当前 `accept_quality` 中存在符合策略且尚未下载的更高档位，随后在发布时间后的 6、24、48 小时安排探测；单纯低于清晰度上限不会触发补档计划。

依据：[library/metadata.ts](../server/src/modules/library/metadata.ts)、[library/repository.ts](../server/src/modules/library/repository.ts)、[download/service.ts](../server/src/modules/download/service.ts)、[download/fetcher.ts](../server/src/modules/download/fetcher.ts)、[ffmpeg/tools.ts](../server/src/integrations/ffmpeg/tools.ts)。

### 弹幕

当前弹幕按分 P、分段抓取 protobuf，部分分段接口错误会走代码定义的 XML 回退。原始响应压缩归档，数据库按 `dmid` 合并记录。

P0 弹幕快照与 P2 首次抓取调用同一完整抓取方法。P0 不更新首次抓取计划的完成时间，因此后续 P2 会再次抓取；P0 并没有独立的轻量取样逻辑。

历史弹幕需要登录，按月查询索引、按日期读取，再按月合并原始 protobuf 并按 `dmid` 去重；合并保留未知字段的原始字节。回填以任务创建时的截止日期为边界，用持久化进度继续执行；每次任务默认最多使用 60 次请求或 5 分钟。

依据：[danmaku/service.ts](../server/src/modules/danmaku/service.ts)、[danmaku/history-archive.ts](../server/src/modules/danmaku/history-archive.ts)、[runtime/handlers.ts](../server/src/runtime/handlers.ts)、[jobs/budget.ts](../server/src/jobs/budget.ts)。

### 评论

- P0 快照只抓热门评论第一页；未登录时常规抓取也只保留第一页，并标记 `comment_partial`。
- 登录后的常规抓取最多收集 200 条普通主楼，另含置顶评论。默认热门路径不主动请求楼中楼接口。
- P4 全量模式按时间顺序遍历主楼，设置 2000 页上限；达到上限会记录 `comment_full_capped`。主楼结束后，选回复最多的 50 个主楼，每个抓取第一页 10 条子回复。
- 全量任务按请求数和时间预算分片，游标保存在后续任务 payload 中；原始响应逐份归档。
- 评论以 `rpid` 入库，远端不再返回的评论不会据此从本地删除。

「全量评论」仍有页数和楼中楼覆盖上限。未登录导致的数据缺口与达到页数上限分别记录。

依据：[comments/service.ts](../server/src/modules/comments/service.ts)、[runtime/handlers.ts](../server/src/runtime/handlers.ts)、[comments/index-service.ts](../server/src/modules/comments/index-service.ts)。

## 5. 持久化、删除与恢复

### 数据库

SQLite 使用 WAL、外键约束和 busy timeout。`better-sqlite3` 写事务通过 `BEGIN IMMEDIATE` 取得写锁；事务回调必须同步，不能跨 `await`。队列领取中的查询与更新、成功后的后续任务入队都保持在各自写事务中。

SQL 迁移保留 `0001`～`0013`（`0013` 起为 Node 版新增的订阅表）及 `alembic_version` 记录，不需要 Alembic 运行时。迁移失败会回滚，升级已有数据库前创建在线备份。64 位 ID 在数据库和业务层使用 `bigint`，HTTP 边界按旧契约输出数字或十进制字符串；时间工具保留微秒，避免经 `Date` 丢失归档精度。

| 数据 | 主要表 |
|---|---|
| 账号、设置和脚本权限 | `account`、`setting`、`api_token` |
| 收藏关系与手动排除 | `favorite_folder`、`favorite_item`、`sync_exclusion` |
| 订阅 | `subscription`、`subscription_item` |
| 视频及媒体索引 | `video`、`video_revision`、`page`、`media_track` |
| 弹幕、评论和用户 | `danmaku`、`comment`、`bili_user` |
| 调度和运行状态 | `job`、`refresh_schedule` |
| 统计数据 | `stat_snapshot`、`ops_metric_snapshot` |

视频、弹幕和评论搜索使用 FTS5 trigram；短关键词使用 `LIKE`。弹幕、评论搜索返回纯文本和 Unicode 码点高亮区间。运维接口成功率来自进程启动以来的累计计数。

依据：[database.ts](../server/src/infrastructure/database/database.ts)、[migrations](../server/migrations)、[shared/json.ts](../server/src/shared/json.ts)、[shared/time.ts](../server/src/shared/time.ts)、[search/repository.ts](../server/src/modules/search/repository.ts)、[operations/service.ts](../server/src/modules/operations/service.ts)。

### 文件布局

```text
/config/
├── app.db
├── backups/
└── logs/

/data/
├── videos/<BV 号末两位>/<BV 号>/
│   ├── revisions/*.json
│   ├── cover_*.jpg
│   ├── media/p<分P序号>_<cid>/
│   │   ├── video_*.m4s、audio_*.m4s
│   │   └── tracks.json
│   ├── subtitles/<cid>.<lang>.bcc.json、*.vtt
│   ├── danmaku/<cid>/*.pb.zst、*.xml.zst
│   └── comments/*.json.zst
├── avatars/<mid>.jpg
└── tmp/
    ├── download/
    ├── export/
    └── covers/
```

文件通过同一数据卷内的临时文件和替换操作写入，追加型快照不覆盖已有归档。存储层解析符号链接并拒绝越过 `DATA_DIR` 的路径。文件系统写入与数据库事务分别提交，原始归档和 `tracks.json` 用于重建内容索引。

依据：[storage.ts](../server/src/infrastructure/storage/storage.ts)、[download/subtitles.ts](../server/src/modules/download/subtitles.ts)。

### 删除与恢复边界

手动删除视频会将其加入 `sync_exclusion`，取消相关活跃任务记录并删除视频索引。默认保留媒体文件，只有 `files=true` 才请求删除视频归档目录和封面缓存。收藏夹同步、手动入队、后台回填和重建索引都会检查排除列表；从列表移出后，仍受监控的收藏视频会重新创建 P0 任务。

升级已有数据库前会生成迁移备份；后台定期备份至少相隔 23 小时，保留最近 7 份定期备份，不清理迁移前备份。备份包含 WAL 中已提交的数据，完成后才发布最终文件。

`bili-archive rebuild-index [BV...]` 应在服务停止后运行，本地编译后可用 `npm run rebuild-index -- [BV...]`。它不监听 HTTP，也不要求管理员密码，但仍需设置密钥和路径。重建从 `/data` 恢复视频、分 P、轨道、元数据版本、弹幕和评论等索引；按视频提交事务，任一后续文件损坏时回滚整个视频，不覆盖已有完整归档状态、排除记录或已确认的远端状态。

`/data` 不包含完整系统状态。账号、Token、收藏关系、后台设置、排除列表及任务状态等需要数据库备份；仅重建内容文件不能恢复这些信息，也不能在空数据库中恢复原有的「不再同步」决定。加密凭证还依赖原来的 `APP_SECRET_KEY`。

依据：[library/service.ts](../server/src/modules/library/service.ts)、[database/migrations.ts](../server/src/infrastructure/database/migrations.ts)、[database/backup.ts](../server/src/infrastructure/database/backup.ts)、[rebuild/service.ts](../server/src/modules/rebuild/service.ts)、[rebuild.test.ts](../server/tests/integration/rebuild.test.ts)。

## 6. HTTP、Web 与油猴脚本

### 接口与认证

| 接口范围 | 用途与访问方式 |
|---|---|
| `/api/auth/*` | 管理员登录、退出；登录后使用 `ba_session` Cookie |
| `/api/bili`、`/api/folders`、`/api/videos`、`/api/pages` 等 | Web 数据与管理操作，使用管理员会话 |
| `/api/jobs`、`/api/settings`、`/api/stats`、`/api/logs` | 任务控制、配置与运行信息 |
| `/compat/*` | 油猴脚本读取归档，使用管理员会话或 `us:read` Token；`/compat/enqueue` 需要 `us:enqueue` |
| `/media/*` | Range 媒体读取、封面和 MP4 导出；支持管理员会话、`us:read` Token 或签名 URL |
| `/userscript/bili-archive.user.js` | 无需登录，分发构建后的脚本并填入服务地址 |
| `/api/health`、`/metrics` | 无需登录；健康检查当前只检查数据库连通性 |
| `/docs`、`/redoc`、`/openapi.json` | Swagger、兼容的 ReDoc 入口及 OpenAPI schema |

脚本 Token 只存储哈希，明文仅在创建时返回。媒体 URL 签名绑定路径、过期时间和 Token ID，默认有效期 6 小时；撤销 Token 会使对应签名 URL 失效。管理员会话 Cookie 使用 `HttpOnly`、`SameSite=Lax`，HTTPS 请求下设置 `Secure`。

接口字段以 [modules](../server/src/modules) 中的路由、服务返回值和冻结的兼容样本为准。请求使用 TypeBox 校验，部分响应仍使用 `JsonObject`；Web 的 TypeScript 接口仍手工维护，尚未形成完整的生成式响应契约。

依据：[auth/guards.ts](../server/src/modules/auth/guards.ts)、[auth/routes.ts](../server/src/modules/auth/routes.ts)、[auth/signatures.ts](../server/src/modules/auth/signatures.ts)、[download/routes.ts](../server/src/modules/download/routes.ts)、[operations/health.ts](../server/src/modules/operations/health.ts)、[operations/routes.ts](../server/src/modules/operations/routes.ts)。

### Web 界面

主要页面是视频库 `/`、播放页 `/watch/:bvid`、搜索页 `/search`、登录页 `/login` 和 `/admin` 下的管理页面。`/admin` 默认转到 `/admin/stats`，管理页还包括账号、收藏夹、不再同步、任务队列、日志、设置和脚本 Token。

前端入口为 `main.tsx`，源码按职责划分：

| 目录 | 职责 |
|---|---|
| `app/` | 应用组装、懒加载路由、导航布局、设计变量和全局样式 |
| `api/` | 共用 fetch 客户端、接口函数和手工维护的响应类型 |
| `features/auth/`、`features/library/`、`features/search/` | 登录回跳、库页筛选与分页、弹幕和评论搜索 |
| `features/watch/` | 视频详情、评论、版本列表、统计曲线；`player/` 管理 dash.js、字幕、快捷键和弹幕 |
| `features/admin/` | 管理页面、管理控件及设置校验、任务状态、运维图表规则 |
| `shared/` | 通用 UI、请求与操作 hooks、视频状态定义、格式化与 URL 参数工具 |

业务规则和纯算法放在所属功能的 `model/`，跨页面复用部分放在 `shared/`。`api/types.ts` 与 `api/admin.ts` 的路径保持稳定，后端枚举契约测试直接读取这两个文件。

`useResource` 在参数切换、重新读取和卸载时取消旧请求，避免旧结果覆盖当前页面。API 返回 401 时跳转到登录页，登录后通过校验的站内 `next` 路径返回。库页和搜索页以 URL 参数为查询状态，搜索高亮以文本片段渲染。

播放器通过本地 DASH 清单读取归档轨道，保留分 P、版本、清晰度、倍速、字幕、全屏、画中画和导出操作。弹幕按播放时间窗口加载，用原生 DOM 和 `requestAnimationFrame` 更新位置；设置保存在 `localStorage`。dash.js、媒体事件、动画、图表 `ResizeObserver`、二维码与任务队列轮询均由 React effect 管理生命周期。

布局和控件使用 Tailwind 工具类，颜色与尺寸由 `app/styles/tokens.css` 提供；弹幕定位和原生媒体控件的专用样式放在 `features/watch/player/player.css`。界面保留 720px 窄屏断点及系统浅色、深色主题，浏览器目标为 Chrome 111+、Firefox 128+、Safari 16.4+。

Vite 开发服务器将 `/api`、`/media` 代理到 `BACKEND_URL`，默认后端地址为 `http://127.0.0.1:8686`。构建后的静态资源由后端托管：`assets/` 使用长期不可变缓存，SPA 入口使用 `no-cache`，支持 GET 和 HEAD。SPA 回退避开 API、媒体等保留路径，不覆盖接口的鉴权失败、404 或 405；资源路径不能通过目录穿越或文件符号链接越界。

依据：[main.tsx](../web/src/main.tsx)、[router.tsx](../web/src/app/router.tsx)、[adminSections.ts](../web/src/app/adminSections.ts)、[useResource.ts](../web/src/shared/hooks/useResource.ts)、[VideoPlayer.tsx](../web/src/features/watch/player/VideoPlayer.tsx)、[DanmakuLayer.tsx](../web/src/features/watch/player/DanmakuLayer.tsx)、[vite.config.ts](../web/vite.config.ts)、[app/web.ts](../server/src/app/web.ts)、[web.test.ts](../server/tests/api/web.test.ts)。

### 油猴脚本

构建产物包含三个执行环境：

- `sandbox/` 保存配置和 Token，通过 `GM_xmlhttpRequest` 访问 NAS，并向页面注入 hook。
- `page/` 拦截页面的 fetch、XHR、播放初始化和路由变化，通过带随机通道 ID 的消息协议请求归档数据。
- `worker/` 为受支持的 Worker 媒体请求安装 hook；其代码先打包，再嵌入页面和沙箱产物。

页面通信协议不包含 NAS Token。它只提供已定义且校验参数的读取操作；加入下载由沙箱菜单发起。

默认 `proxy` 模式把媒体 URL 改为占位地址，由沙箱代拉后返回数据；分块大小允许 1～16 MB，默认 2 MB。`direct` 模式让浏览器请求 NAS 签名媒体 URL，需要满足 HTTPS、CORS 和浏览器本地网络访问限制。字幕通过兼容接口读取。

脚本包含晚注入处理、未归档时使用原站数据、响应校验失败时透传、失效页提示和诊断面板。真实 B 站页面、脚本管理器注入时机及浏览器策略属于外部依赖，验证事项见 [TODO](TODO.md)。

依据：[build.mjs](../userscript/build.mjs)、[sandbox/index.ts](../userscript/src/sandbox/index.ts)、[page/index.ts](../userscript/src/page/index.ts)、[shared/bridge.ts](../userscript/src/shared/bridge.ts)、[shared/rules.ts](../userscript/src/shared/rules.ts)、[sandbox/config.ts](../userscript/src/sandbox/config.ts)。

## 7. 验证入口

| 范围 | 现有入口 |
|---|---|
| 后端行为与静态检查 | `server/` 下执行 `npm run format:check`、`npm run lint`、`npm run typecheck`、`npm test`、`npm run build` |
| 后端依赖边界 | [dependencies.test.ts](../server/tests/architecture/dependencies.test.ts) |
| 前后端枚举 | [web-contracts.test.ts](../server/tests/architecture/web-contracts.test.ts)，只校验其中列出的枚举契约 |
| 旧数据与 API 兼容 | [fixtures/legacy](../server/tests/fixtures/legacy)、[tests/integration](../server/tests/integration)、[tests/api](../server/tests/api)，覆盖旧数据库、密文、归档、大整数、微秒及冻结响应 |
| Web 静态与 API 检查 | `web/` 下执行 `npm run lint`、`npm test -- src/api` |
| Web 编译与单元测试 | `web/` 下执行 `npm run typecheck`、`npm run build`；`npm test` 包含纯规则及 React 静态渲染测试 |
| Web 浏览器测试（按需） | `web/` 下执行 `npm run e2e` |
| 油猴脚本 | `userscript/` 下执行 `npm test`、`npm run build`、`npm run e2e` |
| Tampermonkey 扩展环境 | `userscript/` 下执行 `npm run e2e:tm`，需要本地扩展与图形环境 |

常规浏览器测试需要 Node 后端开发依赖、ffmpeg 和对应前端构建产物。[seed-demo.ts](../server/scripts/seed-demo.ts) 生成合成归档和测试凭证，拒绝覆盖已有数据库或非空数据目录；凭证清单 `seed.json` 限制为当前用户读写，命令输出不打印凭证。[e2e-server.ts](../server/scripts/e2e-server.ts) 启动真实路由和数据库，但关闭后台任务，并用禁止外网连接的 undici `MockAgent` 拦截出站请求。

浏览器测试默认创建独立临时目录；显式指定目录时也不会自动清空数据。油猴脚本常规端到端测试使用模拟 B 站页面，其中 direct 项目显式关闭 Chromium 的 `LocalNetworkAccessChecks`。这部分覆盖不等于默认浏览器安全策略下的局域网验收，也不替代真实 NAS 与 B 站环境测试。

油猴脚本截图写入 `userscript/test-results/screenshots/`，hook 和 Tampermonkey 探针截图写入各自的 `spikes/**/data/screenshots/`。Web 截图命令通过 `out-dir` 参数指定位置，应使用 `web/test-results/` 下的目录。这些产物目录已被 Git 忽略，`docs/` 只维护设计与 TODO。

依据：[web/playwright.config.ts](../web/playwright.config.ts)、[userscript/playwright.config.ts](../userscript/playwright.config.ts)、[userscript/playwright.tm.config.ts](../userscript/playwright.tm.config.ts)、[.gitignore](../.gitignore)。
