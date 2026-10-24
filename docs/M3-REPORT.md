# M3 报告

## 总览（M3-06 收尾）

### 范围对照 PRD §8 M3
| PRD M3 项 | 状态 | 细节 |
|---|---|---|
| 历史弹幕回溯（F-DM-1 P4） | 完成 | [M3-01](#m3-01-历史弹幕回溯f-dm-1-p4f-job-1)：`danmaku_history` P4 job，月索引 + 按天 seg.so，`source=history` 入库 |
| 评论全量模式（F-CM-2 P4） | 完成（只有主楼） | [M3-02](#m3-02-评论全量模式f-cm-2-p4f-job-1)：`comment_full` P4 job，TIME 游标分片；没有楼中楼 |
| 弹幕/评论全文搜索 | 完成 | [M3-03](#m3-03-弹幕评论全文搜索) 后端 trigram FTS，[M3-04](#m3-04-web-弹幕评论搜索-ui) `/search` 页 |
| 统计曲线 | 完成 | [M3-05](#m3-05-统计时间序列与曲线)：视频 stat 曲线、运维趋势（库规模 / 队列 / 接口成功率） |

截图（`npm run screenshots -- --m3 <base-url> <密码> ../docs/m3-assets <bvid>`，用 seed 演示数据生成）：

| 搜索页 | 播放页统计曲线 |
|---|---|
| ![搜索](m3-assets/search.png) | ![统计曲线](m3-assets/watch-stat-curve.png) |
| **统计页趋势** | **队列中的 P4 任务** |
| ![趋势](m3-assets/stats-trends.png) | ![P4 任务](m3-assets/jobs-p4.png) |

### PRD §5.1 增补接口（汇总）
| 方法 | 路径 | 模块 |
|---|---|---|
| POST | `/api/videos/{bvid}/danmaku/history` | M3-01 |
| POST | `/api/videos/{bvid}/comments/full` | M3-02 |
| PATCH | `/api/folders/{media_id}`（响应新增 `full_comment_jobs`） | M3-02 |
| GET | `/api/search` | M3-03 |
| GET | `/api/videos/{bvid}/stats/series` | M3-05 |
| GET | `/api/stats/series` | M3-05 |

各接口的参数和返回见对应模块的「PRD §5.1 增补」小节。`PUT /api/settings` 新增运行参数 `history_danmaku_enabled`（M3-01）。

### 新增迁移
| 迁移 | 内容 |
|---|---|
| 0007 | `page.history_backfill_to`（DATE，已回填到的日期，含当天）、`page.history_done_at` |
| 0008 | `video.comment_full_fetched_at` |
| 0009 | `danmaku_fts`、`comment_fts`（FTS5 trigram 外部内容表）及 INSERT / UPDATE OF content / DELETE 触发器 |
| 0010 | `ops_metric_snapshot(captured_at PK, payload_json)` |

### P4 分片预算
- `danmaku_history` 和 `comment_full` 单次运行都受 `Budget(requests=60, duration=5min)` 限制，哪个先到按哪个算。没跑完时把游标写进 payload，返回同 dedup key 的续跑请求（`queue.complete` 先置 SUCCEEDED 再入队，不会冲突）。
- lease 用默认值，没有加长（避免抬高 `registry.max_lease()`），由 worker 按 `lease/3` 心跳。
- 未登录（账号状态或接口 -101，包括 seg.so 以 HTTP 200 返回的 JSON）统一抛 `NotLoggedInError`，worker defer 30 分钟，不消耗重试次数；游标和已提交的进度保留。
- 评论全量另有累计上限 2000 页（`FULL_MAX_PAGES`），达到后标为 partial 并结束。

### 历史弹幕请求量与存储估算
详见 M3-01「遗留」。概要：每个 cid 约需「月数 + 有弹幕的天数」次请求，发布 2 年的视频约 754 次，在 0.5 req/s 下至少 25 分钟，约 13 片；每天的响应是当天可见的整个弹幕池，zstd 后约 60–80 KB/天，2 年约 50 MB/cid。

### 启动 sweep
`JobSystem.start` 在 worker 启动后、调度循环开始前各跑一次：
- `sweep_history`：仅当 `history_danmaku_enabled` 为 true。入队对象是已有一次非 snapshot 弹幕抓取（`refresh_schedule(danmaku).last_ok_at` 非空）且仍有 page 未回填完的视频。
- `sweep_full_comments`：入队对象是仍在 monitored + `full_comment_mode` 收藏夹里、`comment_full_fetched_at` 为空、`remote_status=normal` 的视频。
- 两者都按最新 fav_time 倒序设 `sort_key`，借助 dedup key 去重；已在排队或运行的任务不会重复创建。新建了任务时写一条 info 日志。

### 怎么用
- **开启全量评论**：`PATCH /api/folders/{media_id}`，请求体 `{"full_comment_mode": true}`（收藏夹需要是 monitored）。响应里的 `full_comment_jobs` 是本次新建的任务数。单个视频可以 `POST /api/videos/{bvid}/comments/full`。
- **触发历史弹幕**：默认开启。普通弹幕抓取成功后会自动入队，启动时 sweep 也会补齐；单个视频可以 `POST /api/videos/{bvid}/danmaku/history`。用 `PUT /api/settings` 设置 `{"history_danmaku_enabled": false}` 关闭（或者设环境变量 `HISTORY_DANMAKU_ENABLED=false`）。两者都需要已登录的 B 站账号，未登录时任务会每 30 分钟延后一次。
- 进度在后台「任务队列」页选「P4 回填」查看。

### 门禁与测试数（M3-06 时）
- 后端：`pytest -q` 575 passed；`ruff check .` 通过。
- Web：vitest 133 passed；`npm run build` 通过；Playwright e2e 31 passed。
- 油猴脚本（未改动，回归用）：vitest 279 passed；build 通过；e2e 43 passed。
- `docker build`：**未执行**。本环境没有 docker（`docker: command not found`），也不能访问外网拉基础镜像。M3 没有新增系统依赖，Dockerfile 未改。

### 遗留（汇总）
- **楼中楼**：没有接入楼中楼接口，全量模式只抓主楼（M3-02）。
- **rebuild 不恢复进度**：`rebuild-index` 不会恢复 `page.history_backfill_to` / `history_done_at` / `video.comment_full_fetched_at`。重建后 sweep 会从头回填或重走，入库结果不变，但会多花请求和存储（M3-01、M3-02）。
- **评论 rpid 锚点**：搜索结果里的评论只跳到评论区，不定位到具体 rpid（M3-04）。
- **endpoint 曲线断点**：接口成功率来自内存里的累计计数，重启后归零，曲线会断开或跳变（M3-05）。
- 管理界面还缺：`history_danmaku_enabled` 开关、手动回填 / 全量按钮、`full_comment_jobs` 提示（目前只有 API）。
- 历史弹幕原始归档冗余较大（每天存一份整池）；P4 预算是常量，不能配置；`OPS_SNAPSHOT_INTERVAL` 需要重启才生效；搜索 `total` 封顶 1000，深翻页会变慢。

### PRD 问题
- F-DM-2 规定原始响应「只追加归档」，但历史 seg.so 每天返回的是整个弹幕池，严格照做时存储大约是增量的几十倍。是否允许去重或按月合并归档，需要 PRD 明确。
- F-CM-2 的「全量」没有说明是否包含楼中楼。本实现按只有主楼处理，如果需要楼中楼，要另外确定接口和请求预算。
- §5.1 还没有收录 M3 新增的 6 个接口（见上面的汇总表），按约定只列在本报告里。
- PRD 没有定义运维指标（队列、接口成功率）的历史采样口径；本实现用 30 分钟采样、保留 180 天、成功率为进程累计值。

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

## M3-02 评论全量模式（F-CM-2 P4、F-JOB-1）

### 实现
- 迁移 0008：`video.comment_full_fetched_at`（全量走完的时间）。`comment_partial` / `comment_total` 仍表示最近一次抓取（热门刷新会覆盖）；是否已全量只看 `comment_full_fetched_at`。0008 用普通 `ALTER TABLE`，不用 batch：batch 会重建 `video` 表，弄坏 `video_fts` 触发器。
- `CommentService.fetch_full(aid, offset=…, pages_done=…, part=…, budget=Budget())`：使用 `ReplyMode.TIME`，按 `pagination_str` 翻页，`cursor.is_end`、空页或游标不前进都视为结束。单片上限 60 页或 5 分钟（复用 `danmaku.service.Budget`）。每片单独归档 `comments/{fetched_at}.json.zst`（`mode=2`、`limit=null`、`part=n`、`offset`=本片起始游标），入库时不截断条数。累计达到 2000 页（`FULL_MAX_PAGES`）就停：写 warning 日志，快照和 `comment_partial` 标为 partial，置 `comment_full_fetched_at`，不再续跑。
- 未登录：账号状态未登录，或接口返回 -101（这时会调用 `check_login`），都直接抛 `NotLoggedInError`。本片已取到的页丢弃，不写快照、不改 `comment_*`；worker defer 30 分钟，payload 里的游标保持不变。
- Job：`comment_full`，dedup `comment_full:{aid}`，P4，默认 lease。没走完时返回同 key 续跑，payload 带 `offset`、`pages`（累计页数）、`part`。触发入队的 payload 不带游标，合并进排队中的续跑任务时不会覆盖它。
- 入队条件（`jobs/full_comments.pending_full_comments`）：视频仍在（未取消收藏）某个 `monitored` 且 `full_comment_mode` 的夹里，`comment_full_fetched_at IS NULL`，并且 `remote_status = normal`。`sort_key` 按最新 fav_time 倒序。
- 触发：① `comment` 非 snapshot 成功后；② PATCH 把 `full_comment_mode` 设为 true 时（不管之前是什么值），以及把已开全量的夹改为 monitored 时，对该夹入队，响应里加 `full_comment_jobs`（新建的任务数）；③ `JobSystem.start` 一次性 sweep；④ 手动接口。关闭开关不会取消已排队的任务。
- `rebuild-index`：快照 `limit` 为 `null` 时保留全部回复（以前会按 200 条截断）。

### PRD §5.1 增补
| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/videos/{bvid}/comments/full` | 手动入队 P4 全量评论（`sort_key=MANUAL`），不看收藏夹开关；已经走完的视频会从头再走一遍。202 `{id, status, created, aid}`；未知视频 404；`remote_status` 不是 normal 时 409。 |
| PATCH | `/api/folders/{media_id}`（响应字段） | 触发全量入队时多返回 `full_comment_jobs`。 |

### 设计取舍
- 每片落一个独立快照，不把整个走完的结果合成一个文件：这样中途中断不会丢已抓的页，也符合 F-CM-3「只追加归档」。代价是一次全量会产生多个文件，要按 `part` / `offset` 才能看出它们属于同一轮。
- 不入队已失效（非 normal）的视频：评论区通常已经关闭，入队只会白白重试。手动接口同样返回 409。
- 续跑之间新增的评论：TIME 序是从新到旧，续跑游标指向更旧的评论，所以中途新发的评论不会出现在这一轮里，由之后的热门刷新补上。

### 遗留
- **楼中楼**：代码里没有楼中楼接口（只有 `/x/v2/reply/wbi/main`），全量模式只抓主楼。`stored_json` 仍会丢掉预览里的 `replies`。
- `rebuild-index` 不会恢复 `comment_full_fetched_at`，重建后 sweep 会把全量重走一遍（rpid upsert，入库结果不变）。
- 请求量估算：TIME 每页 20 条，2000 页上限约 4 万条一级评论；在 0.5 req/s 下最多约 67 分钟令牌时间，分 34 片完成。
- 设置页没有 `full_comment_jobs` 提示，也没有手动全量按钮（本模块不改 web/）。

## M3-03 弹幕/评论全文搜索

### 实现
- 迁移 0009：`danmaku_fts`、`comment_fts`，FTS5 外部内容表（`content='danmaku'/'comment'`，rowid 为 `dmid`/`rpid`），`tokenize='trigram'`，迁移时 `rebuild` 回填。触发器为 `AFTER INSERT`、`AFTER UPDATE OF content`、`AFTER DELETE`。入库 upsert 只更新 `last_seen_at`（弹幕），或 `like`/`flags`/`last_seen_at` 等（评论），都不在 `SET` 里写 `content`，所以不会触发重建索引。删 page 级联删除弹幕时也会走删除触发器。
- `db/fts.py`：`is_fts_table` 能识别三张 FTS 表及其影子表（alembic 比对时排除）。
- `search.py` + `api/search.py`：查询词不少于 3 字时用 trigram `MATCH`（`phrase` 转义），少于 3 字用 `LIKE`（`autoescape`，`%`/`_` 按字面匹配）。按 `ctime DESC, id DESC` 排序。`total` 用 `LIMIT 1001` 计数，最多到 1000。

### PRD §5.1 增补
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/search?q=&type=danmaku\|comment&bvid=&page=&page_size=` | admin。`q` 去掉首尾空白后为空时 422；`type` 必填，不支持 `all`；`bvid` 格式不对时 422；`page_size` ≤ 100。返回 `{q, type, page, page_size, total, total_capped, items}`。弹幕 item：`dmid,cid,aid,bvid,page_no,progress_ms,content,highlights,ctime,title`；评论 item：`rpid,aid,bvid,root,content,highlights,ctime,mid,uname,like,title`。ID 都是字符串，`ctime` 为 Unix 秒，`title` 取最新 revision。 |

### 设计取舍
- 高亮返回 `highlights: [[start, end), …]`，偏移单位是 **Unicode 码点**（Python 字符串下标），不是 UTF-16。前端要用 `Array.from(content)` 来切分，否则 emoji 之后的位置会错位。匹配不区分大小写，按顺序找、不重叠。`content` 原样返回，不返回 HTML。
- 只按时间排序，不按相关度：trigram 词组匹配几乎没有有意义的 rank，而且按时间排更方便配合 `LIMIT` 分页。

### 遗留
- trigram 与 Python 高亮的大小写折叠规则可能不完全一致（例如 `İ` 这类小写后长度会变的字符），这种情况下可能命中了但 `highlights` 为空。
- `total` 封顶 1000 只限制计数，翻页本身不限制；超过 1000 条后翻到很深的页，`OFFSET` 会变慢。
- 评论通过 `comment.oid = video.aid` 关联，库里没有对应视频的评论搜不到。

## M3-04 Web 弹幕/评论搜索 UI

### 实现
- 路由 `/search`（`name: search`，不在 `ADMIN_SECTIONS` 中），TopBar 增加「搜索」入口。URL 状态为 `?type=danmaku|comment&q=&page=`，切换类型或重新搜索都会回到第 1 页。关键词为空时不发请求。
- 结果列表：弹幕显示内容、视频标题、`P{n}`、弹幕时间、发送时间；评论显示内容、用户名、视频标题、赞数、时间。`total_capped` 时数字后加 `+`。
- 高亮：`lib/search.highlightSegments` 用 `Array.from(content)` 按码点切分（与 M3-03 的偏移约定一致），重叠或越界的区间会被裁剪。`HighlightText.vue` 只用 `{{ }}` 插值和 `<mark>`，不用 `v-html`。vitest 用 SSR 渲染验证 `<img onerror>` 被转义、按原文显示。
- 跳转：
  - 弹幕 → `/watch/{bvid}?cid={cid}&t={秒}`（`progress_ms` 向下取整到秒）。`VideoPlayer` 第一次 `loadedmetadata` 时 emit `loaded`，并通过 `defineExpose` 暴露 `seekTo`。WatchView 收到 `loaded` 后读 `t`，调用 `seekTo` 一次，再用 `router.replace` 去掉 `t`（保留 hash）。之后切换清晰度时 URL 里已经没有 `t`，不会再跳。
  - 只带 `cid`、不带 `p` 时，`selectPage` 会先找包含该 cid 的分 P（以前固定落到 P1，P2 的弹幕跳过去会打开错误的分 P）。
  - 评论 → `/watch/{bvid}#comments-title`。视频详情加载完成后，WatchView 按 URL hash `scrollIntoView`。
- seed：P2 增加两条弹幕「彩虹桥打卡 到此一游」(42s)、「🌈彩虹桥再见」；已删除视频增加两条评论（其中一条含 XSS）。e2e 覆盖 2 字（LIKE）和 3 字（trigram）两种查询、类型切换、无结果、注入内容按文本显示、弹幕跳转后 `currentTime≈42` 且 URL 已去掉 `t`、评论跳转后评论标题在视口内。

### PRD §5.1 增补
无新增接口。

### 遗留
- 评论跳转只定位到评论区，不定位具体 rpid：评论列表是分页加载的，命中的评论不一定在第一页。
- 弹幕跳转依赖视频可播放：如果分 P 未下载或编码不支持，没有 `loadedmetadata`，`t` 会留在 URL 中，也不会跳转。
- 搜索页暂不支持按 `bvid` 限定范围（API 已支持），也没有从详情页进入「本视频内搜索」的入口。

## M3-05 统计时间序列与曲线

### 实现
- 视频维度：`archive/catalog.stat_series` 按 `captured_at` 升序读取 `stat_snapshot`，null 字段原样返回。时间参数解析从 `api/videos.py` 抽到 `api/params.moment`（Unix 秒或 ISO，无时区按 UTC，非法值 422），列表筛选与两个 series 接口共用。
- 运维维度：迁移 0010 `ops_metric_snapshot(captured_at PK, payload_json)`。`ops_series.record_ops_snapshot` 写一行，并在同一事务中删除早于 180 天的行。payload 的键固定为 `videos, danmaku, comments, media_bytes, disk_free_bytes, queue_by_priority{"0".."4"}, endpoint_success{endpoint: rate}`；`queue_by_priority` 只计 queued + running 的任务。
- 采样：`jobs/system.ops_snapshot_task` 是 `Periodic("ops_snapshot", uses_api=False, jitter=0)`，挂在 JobScheduler 上，不经过 job 队列。间隔由环境变量 `OPS_SNAPSHOT_INTERVAL` 设置（默认 30m，最小 1m），只在启动时读取，不在后台设置里。
- 前端：`components/charts/LineChart.vue` 是原生 SVG 实现，没有新增 npm 依赖。纯逻辑在 `lib/charts/lineChart.ts`。null 处把线断开、不补零，孤立的点画成圆点；悬停显示十字线和 tooltip；2 条及以上序列时显示图例；每张图下有可折叠的「数据表」。系列色 `--series-1..5` 按亮/暗主题分别取值，已用 dataviz 校验脚本检查（亮色模式下 aqua/yellow/magenta 与白底对比度低于 3:1，靠图例、tooltip 和数据表弥补）。
  - WatchView 新增「统计曲线」面板：可选指标（播放/点赞/投币/收藏/弹幕/评论）和范围（全部 / 30 天 / 7 天）。每张图只有一个指标，不用双轴。
  - StatsView 新增「趋势」区（默认近 7 天）：库规模（可选视频/弹幕/评论/媒体占用/磁盘剩余）、队列 P0–P4、接口成功率（可选端点，列表取自采样历史与当前 `/api/stats` 的并集）。原有的瞬时面板都保留。
- seed：主视频 8 天的每日 stat，其中一天点赞为 null（曲线会断开）。另有一周的半小时 ops 样本，其中 2 天前有 2 小时没有端点数据，用来模拟重启造成的断点。e2e `charts.spec.ts` 覆盖了这两处。

### PRD §5.1 增补
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/videos/{bvid}/stats/series?from=&to=` | admin。返回 `{aid, bvid, items:[{captured_at, view, like, coin, fav, danmaku, reply}]}`，按时间升序，区间为闭区间；bvid 格式不对或时间非法时 422，视频未知时 404。 |
| GET | `/api/stats/series?metrics=&from=&to=` | admin。`metrics` 用逗号分隔的点号路径（`videos`、`queue_by_priority.4`、`endpoint_success.<endpoint>`）；只写分组键（如 `endpoint_success`）时返回整个映射。为空或未知时 422。返回 `{metrics, items:[{captured_at, values:{path: value\|null}}]}`，样本里缺的键为 null。 |

### 设计取舍
- endpoint 成功率取自内存里的 `client.stats`，是进程启动以来的累计比例，不是区间比例。重启后计数清零，曲线会有断点或跳变，页面上有说明。
- ops 采样不走队列：它只读本地 DB 和磁盘，不该被 P0–P4 的调度、熔断或静默时段卡住，也不该挤占 worker 的 slot。
- 接口不做降采样：180 天 × 48 次/天 ≈ 8640 行，单次查询和 SVG 渲染都能承受。

### 遗留
- 字节类指标的 y 轴刻度按十进制取整，显示成 745.1 GB 这类不整齐的值。
- `OPS_SNAPSHOT_INTERVAL` 改了要重启才生效。
- 截图见总览（M3-06）。
