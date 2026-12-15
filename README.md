# Bili-Archive

[![CI](https://github.com/BJ4501/bili-archive/actions/workflows/ci.yml/badge.svg)](https://github.com/BJ4501/bili-archive/actions/workflows/ci.yml)
[![GHCR](https://img.shields.io/badge/ghcr.io-bj4501%2Fbili--archive-blue?logo=docker)](https://github.com/BJ4501/bili-archive/pkgs/container/bili-archive)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

面向个人 NAS 的 B 站收藏夹与订阅归档工具，基于 TypeScript、Node.js（Fastify）、SQLite 和 React（Vite + Tailwind CSS 4）构建。自动将视频、元数据、弹幕、评论和字幕保存到本地，提供独立 Web 播放器、管理后台与油猴脚本。

> [!IMPORTANT]
> **合规提示**：本项目仅限个人备份与学习使用。请遵守哔哩哔哩用户协议及相关法律法规，尊重内容创作者的版权；不得将归档内容公开传播、分享或用于商业用途。本项目不提供分享功能，也不绕过付费或大会员限制。

## 核心功能

- **收藏夹归档与起始时间**：按需开启单个收藏夹同步，支持全局默认起点（`FAVORITE_SINCE`）与单收藏夹覆盖；早于起点的视频仅登记关系不占用下载队列，前移起点后自动补录。
- **订阅监控**：支持监控 UP 主投稿、合集与系列，只归档发布时间不早于起始时间的视频。
- **完整本地保存**：保存视频音画轨、封面、元数据历史版本、弹幕（支持历史弹幕回填与 ASS 导出）、评论和字幕。
- **浏览与播放**：视频库支持筛选、网格和列表视图，返回时恢复浏览位置。播放器支持自动连播、网页全屏和迷你播放。
- **内容搜索**：搜索视频、弹幕或评论。点击弹幕结果跳转到对应播放时间，点击评论结果定位到原评论。
- **归档管理**：按视频标题搜索任务，在详情中查看失败原因。通过统计图表、日志筛选和磁盘监控排查问题，保存设置前可预览修改。
- **油猴脚本接管**：在 B 站原视频页自动使用 NAS 上的已归档视频、弹幕、评论和字幕。
- **保守限流与保护**：内置请求限速、风控熔断、静默时段、磁盘低水位暂停下载与 Webhook 告警。

## 快速开始

需要 Docker 与 Docker Compose。容器镜像基于 Node.js 24，内置 ffmpeg/ffprobe。

- **预构建镜像**：推送版本标签或手动触发工作流后，CI 在检查通过时向 GHCR 发布 `linux/amd64` 镜像。普通 `master` 推送只运行检查。
- **ARM64 设备**：`linux/arm64` 请使用「从源码构建」。
- **升级提醒**：替换现有部署前，请备份 `config/`、`data/` 和 `APP_SECRET_KEY`。已有凭证依赖原密钥，切勿重新生成密钥。

### 方式一：使用 GHCR 预构建镜像（推荐，`linux/amd64`）

无需克隆仓库，在部署目录创建 `docker-compose.yml`：

```yaml
services:
  bili-archive:
    image: ghcr.io/bj4501/bili-archive:latest
    container_name: bili-archive
    restart: unless-stopped
    ports:
      - "8686:8686"
    environment:
      - TZ=Asia/Shanghai
      # 宿主机挂载目录属主的 UID / GID（可通过 `id` 查看）
      - PUID=1000
      - PGID=1000
      # [必填] 加密密钥，使用 `openssl rand -hex 32` 生成并妥善保管
      - APP_SECRET_KEY=请替换为_openssl_rand_-hex_32_生成的密钥
      # [首次部署必填] 管理员密码；数据库已有密码哈希后可省略
      - ADMIN_PASSWORD=请替换为管理员密码
      # 以下为可选运行参数（后台「设置」优先级高于环境变量）
      # - POLL_INTERVAL=30m
      # - DOWNLOAD_INTERVAL=10m
      # - DOWNLOAD_CONCURRENCY=1
      # - BANDWIDTH_LIMIT=0
      # - QUIET_HOURS=
      # - RATE_LIMIT_RPS=0.5
      # - PUBLIC_BASE_URL=
      # - WEBHOOK_URL=
      # - FAVORITE_SINCE=
      # - DISK_MIN_FREE_RATIO=0.10
      # - DISK_MIN_FREE_BYTES=50G
    volumes:
      - ./config:/config
      - ./data:/data
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8686/api/health"]
      interval: 60s
      timeout: 10s
      start_period: 60s
      retries: 3
```

启动服务并查看日志：

```sh
docker compose up -d
docker compose logs -f
```

使用 `latest` 跟踪稳定版，或将示例中 `image` 的标签改为 `0.3.0` 固定版本。升级前备份数据并保留原密钥，然后执行：

```sh
docker compose pull
docker compose up -d
```

### 方式二：从源码构建（适用于 `linux/arm64` 或自定义修改）

```sh
git clone https://github.com/BJ4501/bili-archive.git
cd bili-archive
cp .env.example .env
```

编辑 `.env`，填写 `APP_SECRET_KEY`（`openssl rand -hex 32`）、`ADMIN_PASSWORD` 以及宿主机目录属主的 `PUID`、`PGID`，然后构建并启动：

```sh
docker compose up -d --build
docker compose logs -f
```

### 首次使用

1. 浏览器访问 `http://<NAS 地址>:8686`，使用 `ADMIN_PASSWORD` 登录管理后台。
2. 在「账号」页扫码登录或导入 Cookie。
3. 在「收藏夹」页从 B 站刷新列表，为需要归档的收藏夹开启同步，并选择归档起始时间。

## 配置说明

完整环境变量模板见 [.env.example](.env.example)。属于运行参数的设置项可在后台「设置」页热更新，后台覆盖值优先于环境变量。

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_SECRET_KEY` | 无（必填） | 用于凭证加密、会话和签名 URL，切勿随意更换 |
| `ADMIN_PASSWORD` | 无（首次必填） | 管理员密码；数据库无密码哈希时必填，不会生成随机密码；设置后优先于数据库密码 |
| `TZ` | `Asia/Shanghai` | 容器与静默时段使用的时区 |
| `PUID` / `PGID` | `1000` / `1000` | 容器以 root 启动后按此修正 `/config` 与 `/data` 属主再降权运行 |
| `POLL_INTERVAL` | `30m` | 收藏夹与订阅轮询间隔（不少于 `10m`） |
| `FAVORITE_SINCE` | 空（不限制） | 收藏夹默认归档起点（UTC 时间或日期，如 `2026-01-01`） |
| `DOWNLOAD_INTERVAL` | `10m` | 两次视频下载开始时间的最小间隔 |
| `DOWNLOAD_CONCURRENCY` | `1` | 下载并发数（不建议调高，避免触发风控） |
| `BANDWIDTH_LIMIT` | `0` | 下载限速，单位字节/秒，支持 `K`/`M`/`G` 后缀，`0` 为不限 |
| `QUIET_HOURS` | 空 | P1 下载静默时段，如 `01:00-07:00,12:00-13:00` |
| `RATE_LIMIT_RPS` | `0.5` | B 站 API 请求速率上限（次/秒） |
| `DISK_MIN_FREE_RATIO` | `0.10` | 剩余空间比例低于此值时暂停新下载并告警 |
| `DISK_MIN_FREE_BYTES` | `50G` | 剩余空间低于此容量时暂停新下载并告警 |
| `PUBLIC_BASE_URL` | 空 | 外部访问地址，使用反向代理或油猴脚本时建议填写 |
| `WEBHOOK_URL` | 空 | 异常与风控告警 Webhook 地址 |

**部署细节**：

- **数据卷**：`./config` 存放 SQLite 数据库、自动备份与日志；`./data` 存放媒体、弹幕、评论与封面。
- **自动迁移与健康检查**：启动时自动执行数据库迁移（迁移前自动备份到 `config/backups`）；健康检查端点为 `GET /api/health`。
- **反向代理与 HTTPS**：需自行部署；启用反代或油猴脚本时请配置 `PUBLIC_BASE_URL`。

## 界面预览

以下截图使用演示数据，点击可查看大图。

| 运行统计 | 订阅管理 | 设置预览 |
| --- | --- | --- |
| [![运行统计](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![订阅管理](docs/screenshots/subscriptions.png)](docs/screenshots/subscriptions.png) | [![设置预览](docs/screenshots/settings.png)](docs/screenshots/settings.png) |

## 使用指南

### 收藏夹归档范围

- 开启收藏夹同步时会弹出范围选择，可在「跟随全局设置」「指定起始时间」和「全部历史收藏」之间选择。
- 收藏时间早于生效起点的视频仅记录收藏关系，不创建视频记录与下载任务；在 B 站失效时也无法自动抢救。
- 后续在收藏夹列表点击「配置」将起点前移时，系统自动补排同步并归档新纳入区间的视频；将起点后移时，已归档与已排队的任务保持不变。

### 订阅监控

在后台「订阅」页粘贴 UP 主空间、合集或系列链接（或直接填 UID），新发布的视频按与收藏夹相同的流程归档：

- 只保存发布时间不早于订阅「起始时间」的视频，默认为添加时刻；前移起始时间会自动补充更早的视频。
- 轮询间隔沿用收藏夹轮询间隔；删除订阅不会删除已归档视频。
- UP 主投稿接口风控较严，建议登录后使用。触发风控后，熔断会暂停所有访问 B 站 API 的任务（包括收藏夹同步）。

### 油猴脚本

1. 安装 Tampermonkey；Chrome 需在扩展详情中开启「允许用户脚本」。
2. 访问 `http://<NAS 地址>:8686/userscript/bili-archive.user.js` 安装脚本。
3. 在后台「脚本 Token」创建 `us:read` Token，并在脚本菜单「设置」中填写 NAS 地址与 Token。

安装并配置完成后，在 B 站打开已归档视频页时，脚本会自动接管为本地视频、弹幕、评论和字幕。

## 运行注意事项

- **请部署在家用网络**：数据中心/VPS 的出口 IP 经常被 B 站直接返回 412 拦截。
- **保持保守参数**：默认速率与间隔（轮询 30 分钟、下载间隔 10 分钟、单并发、API 0.5 次/秒）是有意保守的，不建议调高；触发风控时程序会自动熔断暂停，请在后台查看提示，不要尝试绕过。
- **磁盘保护**：剩余空间低于 `DISK_MIN_FREE_RATIO` 或 `DISK_MIN_FREE_BYTES` 任一阈值时暂停新下载并告警，可在后台「设置 → 存储管理」实时调整。
- **密钥与备份**：B 站账号凭证加密保存在 `config/app.db`，请妥善保管 `APP_SECRET_KEY` 及数据库备份。

## 本地开发

需要 Node.js 22.22+（22.x）或 24.x，以及可在 `PATH` 中调用的 `ffmpeg` / `ffprobe`。运行时不依赖 Python；原生依赖缺少预编译包时，安装阶段需要 `node-gyp` 工具链（Docker 构建阶段已内置 Python 3、make 和 g++）。

<details>
<summary>目录结构</summary>

```text
bili-archive/
├── server/                 # TypeScript / Node.js 后端
│   ├── src/
│   │   ├── app/            # 依赖组装、HTTP、CLI 与生命周期
│   │   ├── config/         # 环境配置与校验
│   │   ├── modules/        # 按业务划分的路由、服务与仓储
│   │   ├── jobs/           # 持久化队列、租约与调度策略
│   │   ├── runtime/        # Worker、定时调度与任务编排
│   │   ├── integrations/   # B 站接口、ffmpeg 与 Webhook
│   │   ├── infrastructure/ # SQLite、加密、HTTP、存储与日志
│   │   └── shared/         # 大整数 JSON、时间与通用类型
│   ├── migrations/         # 保留旧版本号的 SQL 迁移
│   ├── scripts/            # 构建、演示数据与隔离测试服务
│   └── tests/              # API、集成、单元、架构测试与兼容样本
├── web/                    # React 前端，浏览器测试位于 e2e/
│   └── src/
│       ├── app/            # 路由、布局与全局样式
│       ├── api/            # HTTP 接口与响应类型
│       ├── features/       # 登录、视频库、搜索、播放与管理功能
│       └── shared/         # 通用 UI、hooks、模型与工具
├── userscript/             # 油猴脚本源码、单元测试与浏览器测试
├── docs/                   # 架构设计与待办事项
├── docker/                 # 容器入口脚本
├── scripts/                # 镜像构建脚本
├── spikes/                 # 技术验证代码
├── Dockerfile              # 多阶段镜像构建
├── docker-compose.yml      # 服务与数据卷配置
└── .env.example            # 环境变量模板
```

</details>

### 后端（`server/`）

```sh
cd server
npm ci
npm run format:check && npm run lint && npm run typecheck && npm test && npm run build
```

本地开发启动（使用独立临时目录，不读写现有归档；应用不自动加载 `.env`）：

```sh
cd server
scratch="$(mktemp -d)"
export CONFIG_DIR="$scratch/config" DATA_DIR="$scratch/data"
export APP_SECRET_KEY="$(openssl rand -hex 32)"
export ADMIN_PASSWORD='替换为管理员密码'
npm run dev
```

需要保留开发数据时，应固定 `CONFIG_DIR`、`DATA_DIR` 和 `APP_SECRET_KEY`，且不要指向生产数据目录。`npm start` 启动编译后的服务。

### 前端（`web/`）

前端开发需先启动后端，Vite 默认将 `/api`、`/media` 代理到 `http://127.0.0.1:8686`（可通过 `BACKEND_URL` 覆盖）。目标浏览器为 Chrome 111+、Firefox 128+、Safari 16.4+。

```sh
cd web
npm ci
npm run dev
```

检查与构建（产物输出至 `web/dist/`，后端通过 `WEB_DIST_DIR` 托管）：

```sh
npm run format:check && npm run lint && npm run typecheck && npm test && npm run build
```

前后端枚举契约测试位于 [web-contracts.test.ts](server/tests/architecture/web-contracts.test.ts)，随后端测试一起执行。

### 油猴脚本（`userscript/`）

```sh
cd userscript
npm ci
npm run typecheck && npm test && npm run build
```

产物输出至 `userscript/dist/bili-archive.user.js`，后端通过 `USERSCRIPT_PATH` 提供安装地址。

### 浏览器测试与设计文档

- 浏览器 E2E 与截图命令见 [web/package.json](web/package.json) 与 [userscript/package.json](userscript/package.json)；运行前需安装后端开发依赖、构建对应产物并执行 `npx playwright install chromium`。
- 浏览器测试使用隔离后端与临时目录；显式指定 `E2E_DIR` 或 `US_E2E_DIR` 时必须为空目录，不会自动删除旧数据。
- 架构与实现细节见 [设计文档](docs/DESIGN.md)，已知问题与待办事项见 [TODO](docs/TODO.md)。

## 许可证

[MIT](LICENSE)
