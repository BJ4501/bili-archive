# PRD v1.3 待对齐实现

PRD 已定稿为 v1.3；下列条目**需求已写明、代码尚未对齐**，供后续开工。对照 `PRD.md` 与 `docs/M3-REPORT.md`。

## 行为缺口（优先）

| 项 | PRD | 现状 | 建议 |
|---|---|---|---|
| 手动删除 → 不再同步 | F-FAV-7；`DELETE /api/videos/{bvid}`；`GET/DELETE /api/sync-exclusions*` | `archive/removal.py` 硬删 video 行与关联，无 `sync_exclusion`，不跳过后续同步 | 加表+迁移；DELETE 写 exclusion、取消任务；列表/sweep/rebuild 跳过；移出列表 API |
| 评论全量楼中楼 | F-CM-2：主楼翻到底 + 仍「前 50×各 10」 | M3 `comment_full` 仅主楼；无楼中楼拉取 | 全量路径接入 reply 接口，预算计入 P4 分片 |
| 历史弹幕按月合并 | F-DM-2；`*.history.{YYYY-MM}.pb.zst` | 仅按日 `history.{date}.pb.zst` 追加，冗余大 | 同月超集合并后原子替换；rebuild 认两种命名 |
| 磁盘阈值可配 | §6 `DISK_MIN_FREE_*`；F-WEB-6 | `jobs/gates.py` 常量 0.10 / 50 GiB，不在 `RuntimeSettings` | 纳入 RuntimeSettings + settings API/UI |
| F-DL-11 触发 | 仅当 `accept_quality` 有策略内更高**未下载**档 | `below_cap(qn, prefs)`：低于策略上限即探测 | 探测条件改为比对 accept_quality 与已存轨道 |
| 评论全量页上限 | 「翻到底」 | `FULL_MAX_PAGES=2000` 后标 partial 结束 | 保留安全上限但写入设置或 PRD 脚注已认可；UI 标明 partial |

## 已对齐或文档向（不必开工）

- F-US-11 取 bvid：代码已是 URL → GM mark → referrer（`userscript/src/sandbox/dead.ts`）。
- F-US-10 字幕双模式占位代拉；F-US-4 晚注入；F-US-6 分块 2–16 MB；folder_sync=P0；重试首次+5；运维 30 min/180 天/进程累计成功率；qn/codec 任一分 P；收藏时间筛选。
- §5.1 M3 接口、logout、字幕、covers `w`、`WEB_DIST_DIR`、CORS、`/metrics` 不鉴权：文档已补；实现大体已有。

## 次要 / 体验

- 管理 UI：`history_danmaku_enabled` 开关、手动历史回填/全量按钮、`full_comment_jobs` 提示。
- `rebuild-index` 不恢复 `history_backfill_to` / `comment_full_fetched_at`（M3 报告遗留）。
- 搜索评论不定位到具体 rpid；endpoint 成功率重启断点（PRD 已承认口径）。
