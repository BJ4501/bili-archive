# Bili-Archive

自动归档 B 站收藏夹（视频、弹幕、评论、元数据）到 NAS，提供 Web 播放器和管理后台。需求见 [PRD.md](PRD.md)。

> **合规提示**：本项目仅限个人备份与学习使用。请遵守哔哩哔哩用户协议及相关法律法规，尊重内容创作者的版权；不得将归档内容公开传播、分享或用于商业用途。本项目不提供分享功能，也不绕过付费或大会员限制。

## 部署（Docker Compose）

镜像支持 `linux/amd64` 和 `linux/arm64`，内置 ffmpeg/ffprobe。

```sh
mkdir bili-archive && cd bili-archive
curl -fsSLO https://raw.githubusercontent.com/<owner>/bili-archive/main/docker-compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/<owner>/bili-archive/main/.env.example
# 编辑 .env：APP_SECRET_KEY 必填（openssl rand -hex 32），PUID/PGID 设为 NAS 上数据目录的属主
docker compose up -d
docker compose logs -f   # 未设置 ADMIN_PASSWORD 时，首次启动会在日志里打印随机管理员密码
```

然后访问 `http://<NAS 地址>:8686`。

- 数据卷：`./config`（数据库、备份、日志）和 `./data`（媒体、弹幕、评论归档）。容器以 root 启动，按 `PUID`/`PGID` 修正这两个目录的属主后降权运行。
- 启动时自动迁移数据库（迁移前自动备份到 `config/backups`）；健康检查：`GET /api/health`。
- 环境变量完整列表见 [PRD §6](PRD.md#6-部署)，后台设置优先于环境变量。
- 磁盘剩余低于 `DISK_MIN_FREE_RATIO`（默认 `0.10`）或 `DISK_MIN_FREE_BYTES`（默认 50 GiB；可写整数字节或 `500M`/`50G`/`1T`，1024 进制）时暂停 P1 下载并告警；后台「设置 → 磁盘」修改后立即生效。
- HTTPS、反向代理、域名等网络接入需自行部署；使用油猴脚本或外部访问时请设置 `PUBLIC_BASE_URL`。

从源码构建：

```sh
docker compose build                       # 本机架构
scripts/build-multiarch.sh 1.0.0 --push    # amd64 + arm64，需要 docker buildx（arm64 交叉构建需 QEMU/binfmt）
```

## M3：历史弹幕、全量评论、搜索与统计曲线

登录 B 站账号后，空闲时会以最低优先级（P4）分片回溯历史弹幕。收藏夹开启 `full_comment_mode` 后，会按时间序抓取全部主楼评论，再展开回复最多的 50 条主楼的楼中楼（各 10 条）。顶栏「搜索」可以全文搜索已归档的弹幕和评论；播放页和后台统计页有统计曲线。接口、迁移、预算和遗留问题见 [docs/M3-REPORT.md](docs/M3-REPORT.md)。

## PRD v1.3 对齐（Gaps）

「不再同步」列表、全量评论楼中楼、历史弹幕按月合并、可配磁盘阈值、F-DL-11 按 accept_quality 探测已对齐 PRD v1.3，见 [docs/GAPS-REPORT.md](docs/GAPS-REPORT.md)；仍未对齐的项见 [docs/PRD-v1.3-CODE-GAPS.md](docs/PRD-v1.3-CODE-GAPS.md)。

## 架构

分层、循环依赖与注释的审查见 [docs/ARCHITECTURE-REVIEW.md](docs/ARCHITECTURE-REVIEW.md)；据此完成的重构、新分层图和环检测方法见 [docs/ARCHITECTURE-REFACTOR.md](docs/ARCHITECTURE-REFACTOR.md)。

Web 界面的视觉方向、色板 token、前后截图和遗留问题见 [docs/UI-POLISH.md](docs/UI-POLISH.md)。

## 油猴脚本

装好 Tampermonkey（Chrome 需在扩展详情里打开“允许用户脚本”）后访问 `http://<NAS 地址>:8686/userscript/bili-archive.user.js` 安装，在 NAS 后台“脚本 Token”创建 `us:read` Token，再在脚本菜单“设置”里填 NAS 地址和 Token。B 站视频页上已归档的视频会改用 NAS 的视频、弹幕、评论和字幕。真机验收步骤见 [docs/M2-ACCEPTANCE.md](docs/M2-ACCEPTANCE.md)。

## 风控提示

- **请部署在家用网络。** 数据中心/VPS 的出口 IP 经常被 B 站直接 412 拦截。
- 默认参数（轮询 30 分钟、下载间隔 10 分钟、单并发、API 0.5 次/秒）是有意保守的，不建议调高；触发风控时程序会熔断并暂停，请在后台查看提示，不要尝试绕过。
- 账号凭证加密保存在 `config/app.db`，请妥善保管 `APP_SECRET_KEY` 和备份。

## 开发

```sh
cd server
python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'
.venv/bin/pytest -q && .venv/bin/ruff check .
```

前端（`web/`，Node ≥ 20.19）：

```sh
cd web
npm ci
npm run dev                      # Vite 开发服务器，/api、/media 代理到 127.0.0.1:8686（BACKEND_URL 可改）
npm test                         # vitest 单元测试
npm run build                    # 产物在 web/dist；后端设置 WEB_DIST_DIR=web/dist 即可托管
npx playwright install chromium  # 首次运行 e2e 前
npm run e2e                      # 需先 build；自动写入演示数据并在 18686 端口启动隔离后端
npm run screenshots -- <base-url> <管理员密码> ../docs/web-assets [bvid]  # 1440x900 截图：库、播放页、管理统计
npm run screenshots -- --m3 <base-url> <管理员密码> ../docs/m3-assets <bvid>  # M3 截图：搜索、统计曲线、P4 任务
```

油猴脚本（`userscript/`，Node ≥ 20.19）：

```sh
cd userscript
npm ci && npm test && npm run build   # 产物 userscript/dist/bili-archive.user.js；后端 USERSCRIPT_PATH 指向它
npm run e2e                           # 模拟 B 站页 + GM shim，18687 端口隔离后端
npm run e2e:tm                        # 真实 Tampermonkey（需 spikes/tampermonkey/data/tm-ext 和 X 显示，默认 DISPLAY=:5），非门禁
npm run screenshots                   # docs/m2-assets 截图
```

演示数据可单独生成：`cd server && .venv/bin/python -m tests.seed_demo <config_dir> <data_dir>`（管理员密码 `demo-admin-pass`）。

## 许可证

[MIT](LICENSE)
