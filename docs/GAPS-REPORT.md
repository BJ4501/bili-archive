# Gaps 阶段报告（PRD v1.3 行为对齐）

目标：把 `docs/PRD-v1.3-CODE-GAPS.md` 列出的行为缺口对齐到 PRD v1.3。逐项状态与实现要点见该文件。

## 模块

| 模块 | 内容 | 迁移 |
|---|---|---|
| gaps-01 不再同步 | F-FAV-7：`sync_exclusion` 快照、DELETE 不入队、同步/sweep/回填/rebuild 跳过、手动入队 409、`GET/DELETE /api/sync-exclusions*`、删除框说明与管理页列表 | 0011 |
| gaps-02 全量楼中楼 | F-CM-2 全量路径：`reply/reply`，主楼翻完后回复最多前 50 × 各 10，P4 分片续跑；`comment_full_capped` 与 partial 分开，API/UI 标注 | 0012 |
| gaps-03 历史弹幕按月 | F-DM-2：`*.history.{YYYY-MM}.pb.zst`，protobuf 层 dmid 超集合并、原子替换、折叠旧按日文件 | — |
| gaps-04 磁盘阈值 / F-DL-11 | §6 `DISK_MIN_FREE_*` 进 RuntimeSettings，闸门/watchdog/统计共用；设置页可改。F-DL-11 改为比对 `accept_quality` | — |
| gaps-05 收尾 | 播放页回填/全量按钮、收藏夹页 `full_comment_jobs` 提示；CODE-GAPS、PRD 实现注清理 | — |

**F-DL-11 口径**：按 v1.3，只有 playurl 的 `accept_quality` 里存在策略允许且未下载的更高档才在 6/24/48 h 探测；`accept_quality` 没有更高档就不探测，即使当前清晰度低于策略上限。这依赖「新投稿的高清晰度会先出现在 accept_quality 里」这一假设，与 PRD §9 待验证清单里的「新投稿高清晰度的出现时间（校准 F-DL-11）」直接相关：要是真机复测发现高档出现得晚、而且出现前 accept_quality 里也没有，那 48 h 窗口可能漏补，需要据此调整探测时点。

## 门禁（gaps-05 末）

| 项 | 结果 |
|---|---|
| server `pytest -q` | 619 passed |
| server `ruff check .` | 通过 |
| web `npm test` / `build` / `e2e` | 136 passed / 通过 / 32 passed |
| userscript `npm test` / `build` / `e2e` | 279 passed / 通过 / 43 passed |

测试全部 mock，不访问真实 B 站；fixtures 在 `server/tests/fixtures/bili/`。

## 提交范围

`a7102c9`（Gaps: add sync_exclusion table and migration 0011）至本报告提交，均以 `Gaps:` 为前缀，一个原子改动一个提交。

## 遗留

- **F-CM-2 热门默认路径的楼中楼仍未做**：默认策略的「回复最多前 50 × 各 10」只在全量路径实现，热门路径仍只用主楼响应自带的预览回复。这是行为缺口，不算已对齐。
- 视频库没有「已排除」筛选，只能在管理页「不再同步」列表查看。
- `FULL_MAX_PAGES=2000` 是常量（截断会标注 capped）。
- `rebuild-index` 不恢复 `history_backfill_to` / `comment_full_fetched_at`；搜索评论不定位 rpid。
- F-DL-11 时点待真机校准（见上）。
