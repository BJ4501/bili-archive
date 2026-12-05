# Bili-Archive

基于 TypeScript、Node.js 和 React 的 B 站收藏夹归档工具，将视频、弹幕、评论和元数据保存到 NAS，提供 Web 播放器、管理后台和油猴脚本。后端使用 Fastify，Web 前端使用 Vite 和 Tailwind CSS 4。

> **合规提示**：本项目仅限个人备份与学习使用。请遵守哔哩哔哩用户协议及相关法律法规，尊重内容创作者的版权；不得将归档内容公开传播、分享或用于商业用途。本项目不提供分享功能，也不绕过付费或大会员限制。

## 部署（Docker Compose）

需要 Docker 与 Docker Compose。镜像基于 Node.js 24，内置 ffmpeg/ffprobe。CI 自动发布 `linux/amd64` 镜像至 GHCR（`ghcr.io/bj4501/bili-archive`）；如需在 `linux/arm64` 上运行，请使用「方式二」从源码本地构建。

替换现有部署前，请备份 `config/`、`data/` 和 `APP_SECRET_KEY`。已有凭证依赖原密钥，不要重新生成密钥。

### 方式一：拉取预构建镜像（推荐，`linux/amd64`）

无需克隆源码，在 NAS 上新建部署目录并创建 `docker-compose.yml`：

```yaml
services:
  bili-archive:
    # 预构建镜像（由 CI 自动发布 linux/amd64 版本）
    image: ghcr.io/bj4501/bili-archive:latest
    container_name: bili-archive
    restart: unless-stopped
    ports:
      # 宿主机端口:容器端口，可根据需要修改左侧端口
      - "8686:8686"
    environment:
      - TZ=Asia/Shanghai
      # 将以下两项改为 NAS 上挂载目录属主的 UID / GID（可通过 `id` 命令查看）
      - PUID=1000
      - PGID=1000
      # [必填] 加密密钥，请使用 `openssl rand -hex 32` 生成并妥善保管，切勿随意更换
      - APP_SECRET_KEY=请替换为_openssl_rand_-hex_32_生成的密钥
      # [首次部署必填] 管理员登录密码；数据库已有密码哈希后可省略或留空
      - ADMIN_PASSWORD=请替换为管理员密码
      # 以下为可选运行参数（后台「设置」中的修改优先级高于环境变量）
      # - POLL_INTERVAL=30m        # 收藏夹与订阅轮询间隔
      # - DOWNLOAD_INTERVAL=10m    # 单个视频下载间隔
      # - DOWNLOAD_CONCURRENCY=1   # 下载并发数（不建议调高，避免触发风控）
      # - BANDWIDTH_LIMIT=0        # 下载限速，0 表示不限速（支持 K/M 单位，如 5M）
      # - QUIET_HOURS=             # 静默时段，如 01:00-07:00
      # - RATE_LIMIT_RPS=0.5       # B 站 API 请求速率上限
      # - PUBLIC_BASE_URL=         # 外部访问地址（使用反代或油猴脚本时建议填写）
      # - WEBHOOK_URL=             # 异常与风控告警 Webhook 地址
      # - FAVORITE_SINCE=          # 收藏夹默认归档起点（UTC 时间或日期，留空不限制）
      # - DISK_MIN_FREE_RATIO=0.10 # 剩余空间比例低于 10% 时暂停新下载并告警
      # - DISK_MIN_FREE_BYTES=50G  # 剩余空间低于 50 GiB 时暂停新下载并告警
    volumes:
      # 持久化数据库、自动备份与运行日志
      - ./config:/config
      # 持久化归档的视频、弹幕、评论与封面
      - ./data:/data
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://localhost:8686/api/health"]
      interval: 60s
      timeout: 10s
      start_period: 60s
      retries: 3
```

在 `docker-compose.yml` 所在目录启动并查看日志：

```sh
docker compose up -d
docker compose logs -f
```

后续更新镜像：

```sh
docker compose pull
docker compose up -d
```

### 方式二：从源码本地构建

克隆仓库后，在仓库根目录复制环境配置文件：

```sh
cp .env.example .env
```

编辑 `.env`，用 `openssl rand -hex 32` 生成并填写 `APP_SECRET_KEY`，设置 `ADMIN_PASSWORD`，将 `PUID`、`PGID` 设为宿主机数据目录属主的 UID、GID。然后构建并启动：

```sh
docker compose up -d --build
docker compose logs -f
```

### 部署说明

- 访问 `http://<NAS 地址>:8686`。数据库没有管理员密码哈希时，必须提供 `ADMIN_PASSWORD`；程序不会生成或输出随机密码。已保存密码哈希时可省略该变量，环境密码仍优先于数据库密码。
- 数据卷：`./config`（数据库、备份、日志）和 `./data`（媒体、弹幕、评论归档）。容器以 root 启动，按 `PUID`/`PGID` 修正这两个目录的属主后降权运行。
- 启动时自动迁移数据库（迁移前自动备份到 `config/backups`）；健康检查：`GET /api/health`。
- 完整环境变量说明见 [.env.example](.env.example)，后台设置优先于环境变量。
- HTTPS、反向代理、域名等网络接入需自行部署；使用油猴脚本或外部访问时请设置 `PUBLIC_BASE_URL`。

## 订阅监控

在后台「订阅」页粘贴 UP 主空间、合集或系列链接（也可直接填 UID），新发布的视频会按收藏夹相同的流程归档。

- 只保存发布时间不早于订阅「起始时间」的视频，默认为添加时刻；提前起始时间会补充归档更早的视频。
- 轮询间隔沿用收藏夹轮询间隔。删除订阅不会删除已归档视频。
- UP 主投稿接口风控较严，建议登录后使用。一旦触发风控，熔断会暂停所有访问 B 站 API 的任务，包括收藏夹同步。

## 油猴脚本

1. 安装 Tampermonkey；Chrome 需在扩展详情中打开「允许用户脚本」。
2. 访问 `http://<NAS 地址>:8686/userscript/bili-archive.user.js` 安装脚本。
3. 在 NAS 后台「脚本 Token」创建 `us:read` Token，再在脚本菜单「设置」中填写 NAS 地址和 Token。

在 B 站视频页打开已归档的视频时，脚本会使用 NAS 上的视频、弹幕、评论和字幕。

## 目录结构

```text
bili-archive/
├── server/              # TypeScript / Node.js 后端
│   ├── src/
│   │   ├── app/         # 依赖组装、HTTP、CLI 与生命周期
│   │   ├── config/      # 环境配置与校验
│   │   ├── modules/     # 按业务划分的路由、服务与仓储
│   │   ├── jobs/        # 持久化队列、租约和调度策略
│   │   ├── runtime/     # Worker、定时调度与任务编排
│   │   ├── integrations/   # B 站、ffmpeg 和 Webhook
│   │   ├── infrastructure/ # SQLite、加密、HTTP、存储和日志
│   │   └── shared/      # 大整数 JSON、时间和通用类型
│   ├── migrations/     # 保留旧版本号的 SQL 迁移
│   ├── scripts/        # 构建、演示数据和隔离测试服务
│   └── tests/          # API、集成、单元、架构测试与兼容样本
├── web/                 # React 前端，浏览器测试位于 e2e/
│   └── src/
│       ├── app/         # 路由、布局与全局样式
│       ├── api/         # HTTP 接口与响应类型
│       ├── features/    # 登录、视频库、搜索、播放与管理功能
│       └── shared/      # 通用 UI、hooks、模型与工具
├── userscript/          # 油猴脚本，包含源码、单元测试与浏览器测试
├── docs/                # 当前设计与 TODO
├── docker/              # 容器启动脚本
├── scripts/             # 镜像构建脚本
├── spikes/              # 技术验证代码
├── Dockerfile           # 多阶段镜像构建
├── docker-compose.yml   # 服务与数据卷配置
└── .env.example         # 环境变量模板
```

系统的当前实现见[设计文档](docs/DESIGN.md)，已知问题和重构待办见 [TODO](docs/TODO.md)。

## 开发与测试

需要 Node.js 22.22+（22.x）或 24.x，以及可从 `PATH` 调用的 ffmpeg/ffprobe。运行时不再依赖 Python；原生依赖没有可用预编译包时，安装阶段需要 node-gyp 工具链。Docker 编译阶段已提供 Python 3、make 和 g++。下列各组命令均从仓库根目录执行。

后端：

```sh
cd server
npm ci
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

本地启动后端时，显式设置密钥、密码和数据目录。以下示例使用新建临时目录，不读取现有归档：

```sh
cd server
scratch="$(mktemp -d)"
export CONFIG_DIR="$scratch/config" DATA_DIR="$scratch/data"
export APP_SECRET_KEY="$(openssl rand -hex 32)"
export ADMIN_PASSWORD='替换为管理员密码'
npm run dev
```

`npm start` 启动编译后的 API 和后台任务。应用不自动读取 `.env`；需要保留开发数据时，应固定 `CONFIG_DIR`、`DATA_DIR` 和密钥，且不要指向生产数据目录。

前端开发需要后端服务已运行，可使用上述 Compose 部署：

```sh
cd web
npm ci
npm run dev
```

Vite 默认将 `/api`、`/media` 代理到 `http://127.0.0.1:8686`，可通过 `BACKEND_URL` 修改。前端浏览器目标为 Chrome 111+、Firefox 128+、Safari 16.4+。

在 `web/` 下执行检查与构建：

```sh
npm run lint
npm test -- src/api
npm run typecheck
npm run build
```

`npm test` 执行全部前端单元测试。构建产物位于 `web/dist/`，后端可通过 `WEB_DIST_DIR` 指定该目录以托管静态页面。前后端枚举契约测试位于 [web-contracts.test.ts](server/tests/architecture/web-contracts.test.ts)，随后端测试运行。

油猴脚本：

```sh
cd userscript
npm ci
npm test
npm run build
```

脚本产物位于 `userscript/dist/bili-archive.user.js`，后端通过 `USERSCRIPT_PATH` 指定该文件。其他测试和截图命令见 [web/package.json](web/package.json) 与 [userscript/package.json](userscript/package.json)；运行浏览器测试前需安装后端开发依赖、执行对应项目的 `npm run build`，并运行 `npx playwright install chromium`。

Web 和油猴浏览器测试使用 Node 种子脚本和禁止外网请求的隔离后端。默认每次创建新临时目录；显式指定 `E2E_DIR` 或 `US_E2E_DIR` 时必须使用空测试目录，不会自动删除旧数据。常规回归以 lint、API、单元/集成测试及编译检查为主，浏览器实测另列在 TODO 中。

## 运行注意事项

- **请部署在家用网络。** 数据中心/VPS 的出口 IP 经常被 B 站直接 412 拦截。
- 默认参数（轮询 30 分钟、下载间隔 10 分钟、单并发、API 0.5 次/秒）是有意保守的，不建议调高；触发风控时程序会熔断并暂停，请在后台查看提示，不要尝试绕过。
- 磁盘剩余低于 `DISK_MIN_FREE_RATIO`（默认 `0.10`）或 `DISK_MIN_FREE_BYTES`（默认 50 GiB）时暂停新视频下载并告警；可在后台「设置 → 磁盘」调整，修改后立即生效。
- 账号凭证加密保存在 `config/app.db`，请妥善保管 `APP_SECRET_KEY` 和备份。

## 许可证

[MIT](LICENSE)
