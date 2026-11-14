# PRD v1.3 待对齐实现

PRD 已定稿为 v1.3。本表对照 [PRD.md](prd/PRD.md) 与代码，记录 Gaps 阶段（gaps-01～05）后的对齐状态；总览见 `docs/GAPS-REPORT.md`。

## 行为缺口（仍未做）

| 项 | PRD | 现状 | 建议 |
|---|---|---|---|
| 热门默认路径楼中楼 | F-CM-2 默认策略：热门前 200 条一级评论 + 回复最多前 50 条各展开 10 条 | 热门路径（`CommentService.fetch`）只翻 HOT 主楼，楼中楼仅保留主楼响应自带的预览 `replies`，**不调用 reply/reply 接口**。Gaps 只在全量路径（P4）做了「前 50×10」 | 热门快照后按 `rcount` 选前 50，复用 `reply_page`/`nested_roots` 拉第 1 页 10 条，预算计入 P3 评论任务；快照写 `nested` 段供 rebuild |

## 已对齐（Gaps 阶段）

- **F-FAV-7 手动删除 → 不再同步**：迁移 0011 `sync_exclusion`；`DELETE /api/videos/{bvid}` 先写快照再硬删并取消任务；收藏夹同步只登记不建 video、不 rescue；history/全量评论待办与按视频任务跳过；`rebuild-index` 跳过；手动 rescue/download/compat 命中 → 409；`GET/DELETE /api/sync-exclusions*`，移出时仍在监控收藏夹则立即补救；删除确认框说明，管理页「不再同步」列表。
- **F-CM-2 全量路径楼中楼**：`bili/reply.py` 增 `reply/reply`；全量模式主楼翻完后冻结回复最多前 50 个根，各取 10 条，按 P4 分片续跑（`FullCursor` 阶段 MAIN→NESTED），快照分段写 `nested`；rebuild 恢复楼中楼行。
- **全量评论页上限**：保留 `FULL_MAX_PAGES=2000` 安全上限，迁移 0012 `video.comment_full_capped` 与 partial（未登录缺口）分开记录；评论 API 返回完成/截断状态，评论面板分别标注；rebuild 从快照恢复 capped。
- **F-DM-2 历史弹幕按月合并**：`*.history.{YYYY-MM}.pb.zst`，protobuf 层按 dmid 超集合并，原子替换并折叠旧的按日文件；rebuild 两种命名都认。
- **§6 `DISK_MIN_FREE_*` / F-WEB-6 磁盘阈值可配**：环境变量给默认，`RuntimeSettings` + settings API 可改；闸门、watchdog、`metrics.disk_stats` 共用实时阈值；设置页可编辑，统计页以服务端 `low` 标志与阈值为准；README 已说明。
- **F-DL-11 触发条件**：`higher_undownloaded(accept_quality, current, prefs)`——仅当 playurl `accept_quality` 中有策略允许且尚未下载的更高档才探测；`DownloadReport` 记录各 cid 的 accept_quality；`better_available` 不再以 below_cap 短路。

### 早已对齐或文档向（无需开工）

- F-US-11 取 bvid：URL → GM mark → referrer（`userscript/src/sandbox/dead.ts`）。
- F-US-10 字幕双模式占位代拉；F-US-4 晚注入；F-US-6 分块 2–16 MB；folder_sync=P0；重试首次+5；运维 30 min/180 天/进程累计成功率；qn/codec 任一分 P；收藏时间筛选。
- §5.1 M3 接口、logout、字幕、covers `w`、`WEB_DIST_DIR`、CORS、`/metrics` 不鉴权：文档已补，实现已有。

## 次要 / 体验

已做：

- 设置页 `history_danmaku_enabled` 开关。
- 播放页「回填历史弹幕」「全量评论」按钮（调用 `POST /api/videos/{bvid}/danmaku/history`、`/comments/full`，结果或 409 原因就地提示）。
- 收藏夹页打开「全量评论」时提示本次新排入的 `full_comment_jobs` 数。

仍遗留：

- 视频库列表没有「已排除」筛选：已排除视频的 video 行被硬删，只能在管理页「不再同步」列表查看（F-FAV-7「可筛『已排除』查看」的形态差异）。
- `FULL_MAX_PAGES` 是代码常量，不在设置里。
- `rebuild-index` 不恢复 `history_backfill_to` / `comment_full_fetched_at`（M3 遗留）。
- 搜索评论不定位到具体 rpid；endpoint 成功率重启断点（PRD 已承认口径）。
