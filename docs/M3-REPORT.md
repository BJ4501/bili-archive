# M3 报告

## M3-01 历史弹幕回溯（F-DM-1 P4、F-JOB-1）

### 实现
- `bili/dm.py`：`fetch_history_index`（`/x/v2/dm/history/index`，`data: null` → `[]`）、`fetch_history_seg`（`/x/v2/dm/web/history/seg.so`）。seg.so 以 HTTP 200 返回 JSON（不论 content-type）时按 code 处理，`-101` → `NotLoggedInError`，其他非零 → `BiliApiError`。
- 存储：`danmaku/{cid}/{fetched_at}.history.{YYYY-MM-DD}.pb.zst`（`Storage.danmaku_history_path`），与 `rebuild` 的文件名正则一致。
- 进度：迁移 0007，`page.history_backfill_to`（已处理的最晚日期，含）、`page.history_done_at`。
- `DanmakuService.backfill_history(aid, until=…, budget=…)`：范围 [pubdate 所在月（无则 `video.first_seen_at`，按 Asia/Shanghai 取日期）, `until`]；每天 `append_zst` + `from_segment` + `merge_danmaku(HISTORY)`，并在同一事务内提交 `history_backfill_to`。整月处理完后进度推进到月末（或 `until`），续跑不会重复请求空月；到达 `until` 时写 `history_done_at`。已有 dmid 只更新 `last_seen_at`，`source` 保持首次来源。
- Job：`danmaku_history`，dedup `danmaku_history:{aid}`，P4。单次预算 `Budget(requests=60, duration=5min)`，用完返回同 key 续跑；默认 lease 未改。未登录（账号状态或接口 -101）抛 `NotLoggedInError`，由 worker defer 30 分钟，已完成的天数不丢。
- 触发：① `danmaku` 非 snapshot 成功后（P2/P3）检查待回填 page；② `JobSystem.start` 一次性 sweep（已有非 snapshot 弹幕抓取，即 `refresh_schedule(danmaku).last_ok_at` 非空），`sort_key` 按 fav_time 倒序；③ 手动接口。
- 运行参数 `history_danmaku_enabled`（默认 true，`PUT /api/settings` 可关）：关闭后不再入队，已排队的任务运行时直接跳过。

### PRD §5.1 增补
| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/videos/{bvid}/danmaku/history` | 手动入队 P4 历史弹幕回填（`sort_key=MANUAL`，排在其他 P4 前）。202 `{id, status, created, aid}`；未知视频 404；已关闭或没有待回填 page 时 409。 |

### 设计取舍
- `until` 取任务**首次创建日**：触发入队时不写入 payload，handler 首次运行时从 `job.created_at`（Asia/Shanghai）求出，之后只由续跑请求携带。原因是 `enqueue` 会把新 payload 合并进排队中的同 key 任务，如果触发时也写 `until`，后来的触发就会把它往后推。
- sweep 不按 `remote_status` 过滤：已失效视频的历史接口是否还能用不确定，失败了走普通重试。
- 预算是常量（`handlers.HISTORY_BUDGET`），暂未开放为配置项。

### 遗留
- `rebuild-index` 能从 `history.*.pb.zst` 重新导入弹幕，但不会恢复 `page.history_backfill_to` / `history_done_at`。重建后 sweep 会从头回填，已有天数会再请求一次，dmid 去重保证入库结果不变，只多占请求和存储。
- 请求量估算：每个 cid 约需「月数 + 有弹幕的天数」次请求。发布 2 年、每天都有弹幕的视频约 24 + 730 ≈ 754 次，在默认 0.5 req/s 下至少要 25 分钟令牌桶时间，分 13 次续跑完成；多 P 视频按 P 数成倍增加。P4 优先级最低，只在空闲时消耗令牌。
- 存储估算：历史 seg.so 每天返回的是**当日可见的整个弹幕池**，不是增量。按每天 3000 条、每条约 80 B 计算，原始约 240 KB/天，zstd 后约 60–80 KB/天，2 年约 50 MB/cid。
- 按日历史高度重复：相邻两天的响应大部分 dmid 相同，入库按 dmid 去重不受影响，但原始归档很冗余。后续可以考虑只保存相对前一天有新 dmid 的日期，或按月合并归档（这需要放宽 F-DM-2「原始响应只追加归档」的口径）。
- 待补管理界面：设置页还没有 `history_danmaku_enabled` 开关，也没有手动回填按钮（本模块不改 web/）。
