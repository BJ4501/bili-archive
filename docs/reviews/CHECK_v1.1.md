# PRD.md v1.1 油猴脚本方案审查

共 10 条问题，按严重程度排序。

---

**1. F-US-4：同步 setter 依赖异步 lookup 的结果，做不到**（`PRD.md:114`）
- **问题**：`window.__playinfo__` 由 HTML 里的内联脚本同步赋值。setter 运行时 lookup 通常还没返回，所以无法判断"需要接管"。除非是同一个 bvid 第二次访问、命中了缓存。另外，正文说要拦截 `__INITIAL_STATE__`，却没写拦截后怎么处理。
- **最小修正**：改为"setter 暂存原值，并始终让 `__playinfo__` 保持为空。playurl hook 等 lookup 返回后再决定：已收录就返回 `/compat/playurl`；未收录就直接用暂存的原 `__playinfo__.data` 应答，或者透传。`__INITIAL_STATE__` 只做读取（取 bvid、cid、错误状态），不修改。"

**2. F-US-1 与 F-US-14：hook 运行在哪个上下文，两处写法冲突**（`PRD.md:111`、`PRD.md:124`）
- **问题**：
  - F-US-1 写的是在沙箱里通过 `unsafeWindow` 直接装 hook。
  - F-US-14 写的是页面上下文和沙箱之间用事件通信。这其实是另一种做法：往页面注入独立代码。
  - 两种做法开发方式不同。用 `unsafeWindow` 的话，Firefox 下要用 `exportFunction`/`cloneInto` 处理，否则页面访问沙箱对象会报 Permission denied。用事件通信的话，要能跨上下文传 ArrayBuffer。
  - 另外，`@grant` 列表里缺了 `unsafeWindow`。
- **最小修正**：二选一，并写清楚。建议选"页面上下文注入一段独立的 hook 代码，不依赖 GM；沙箱只负责调用 `GM_xmlhttpRequest`"。`@grant` 补上 `unsafeWindow`。第 9 节增加一项：「事件跨上下文传 ArrayBuffer（Chrome TM MV3 / Firefox）」。

**3. F-US-11：失效页不在 `@match` 范围内，也没法"跳转前记录"**（`PRD.md:111`、`PRD.md:121`）
- **问题**：跳转后的 404 页面不匹配 `/video/*`，脚本根本不会在那里运行。如果跳转是服务端 302，脚本在原视频页也没有执行机会，"跳转前记到 GM 存储"就无从做起。
- **最小修正**：`@match` 补上 404 落地页。说明在服务端跳转的情况下，改用 `document.referrer` 或 URL 参数取 bvid。第 9 节现有的"失效视频页的 URL/DOM 行为"一项里，补上"跳转是客户端还是服务端"。

**4. F-US-10：字幕在 proxy 模式下走不通，而且 BCC 原文没有存**（`PRD.md:120`、`PRD.md:65`、`PRD.md:157`）
- **问题**：
  - 改写后的 `subtitle_url` 由播放器自己去请求。proxy 模式下页面不能直连 NAS，正文却没有给字幕定义占位地址。
  - F-DL-7 和 3.2 节只保存 `.vtt`，而 compat 要返回 BCC JSON。只能从 VTT 反向转换，会丢失位置等字段。
- **最小修正**：proxy 模式下 `subtitle_url` 用 `https://bili-archive.invalid/subtitle/{cid}/{lang}.json`，由 F-US-6 的拦截逻辑一起代拉。F-DL-7 和 3.2 节增加保存原始 BCC：`subtitles/{cid}.{lang}.bcc.json`。

**5. F-US-9：只靠 `comment.raw_json` 拼不出 reply/main 的完整响应，字段名也对不上**（`PRD.md:119`、`PRD.md:138`）
- **问题**：
  - 单条评论的 raw_json 只能拼出 `replies[]`。`cursor`（含 `all_count`）、`top_replies`、`upper`、`control`、`config` 这些页级字段都不在里面。
  - 表里的字段名是 `raw_json_zst`，正文写的是 `raw_json`。
  - 默认只抓热门前 200 条，`mode` 选时间排序时没有对应的数据来源。
- **最小修正**：写明"页级字段取自最近一次快照 `comments/*.json.zst`；`replies` 由 `raw_json_zst` 解压后拼装；没有时间序数据时，时间排序退化为按 ctime 对已存评论排序"。统一字段名。

**6. F-US-5：playurl 的字段改写不完整**（`PRD.md:115`）
- **问题**：B 站 playurl 的 DASH 轨同时有驼峰和下划线两套字段：`baseUrl`/`base_url`、`backupUrl`/`backup_url`、`segment_base`/`SegmentBase`。只改驼峰那一套，播放器读到另一套就会回到 B 站 CDN 或 PCDN。另外，`dash.dolby`、`dash.flac`、`durl` 如果原样保留，可能引出本地没有的轨道。
- **最小修正**：改为"两套命名都改写；`dolby`/`flac` 没有本地轨时置 null；删除 `durl`；`quality` 设为实际返回的清晰度"。

**7. F-DL-4：非 DASH 回退源的轨道描述没有来源**（`PRD.md:62`、`PRD.md:136`）
- **问题**：
  - FLV/MP4 回退源没有 DASH 那样的轨道描述，`id`、`codecid`、`codecs`、`bandwidth`、`frame_rate` 都不知道从哪来。compat playurl 又必须给出这些字段。
  - FLV 回退经常有多段 `durl`，但文档只写了"拆分"，没有写"先拼接"。
- **最小修正**：补一句："回退源先按 durl 顺序 concat，再拆分；`codecs`/`bandwidth`/`frame_rate` 由 ffprobe 推导，`id` 取 durl 的 quality，`codecid` 按编码映射。"

**8. F-DL-2 + F-DL-8：重新取流后续传，可能把两份不同的文件拼在一起**（`PRD.md:60`、`PRD.md:67`）
- **问题**：取流 URL 过期后重新取到的文件，可能和原来的不是同一份字节（重新转码，或者换了不同的 backup）。直接按偏移续传，会破坏"字节与 segment_base 完全一致"这个硬约束（`PRD.md:106`）。
- **最小修正**：续传前做校验："新 URL 的 `Content-Range` 总长和 `segment_base` 必须与原记录一致，不一致就从头重下。"

**9. F-US-7：视频信息接口的拦截范围不明确**（`PRD.md:117`）
- **问题**：正则 `/x/web-interface/(wbi/)?view` 如果不锚定结尾，也会命中 `/view/detail`，把 view 的数据塞给 detail，结构就错了。"等视频信息接口"范围不清，开发没法照着实现。
- **最小修正**：列出确切的端点，正则锚定到 `?` 或字符串结尾。其他接口一律透传。

**10. 3.2 节"数据库可从 /data 完整重建"与实际存储内容矛盾**（`PRD.md:150`）
- **问题**：下面这些数据都只存在数据库里，`/data` 下没有对应的归档文件，`rebuild-index` 后会丢失：
  - `favorite_folder`/`favorite_item`（包括 `fav_time`、`unfavorited_at`）
  - `remote_status`
  - `page.removed_at`
  - `stat_snapshot`
  - `account`、`api_token`

  F-DM-4 的刷新基准时间依赖收藏时间，也会受影响。
- **最小修正**：二选一。一是把这句改成"可重建视频、轨道、弹幕、评论索引；收藏关系、状态和账号依赖 `/config/backups`"。二是增加 `/data/favorites/{media_id}/{fetched_at}.json.zst` 快照。

---

你要求只审查、不改文件，所以 PRD.md 没有改动。
