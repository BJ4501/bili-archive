# Bili-Archive PRD v0.1 审查报告

> 审查对象：`/workspace/bili-archive/PRD.md`（共 439 行，已全部读完）
> 审查角度：架构可行性、产品完整性、风险、文档内部一致性
> 说明：凡写明"需 M0 实测"的，是我对 B 站或 Chrome 当前行为的判断，还没有实测过，请在技术验证阶段确认。

---

## 0. 总体评价

这份 PRD 的结构完整，方向判断大多正确：插件用覆盖层方案做 MVP、强制 HTTPS、媒体用签名 URL、按 bvid 落盘、以 DB 队列起步。但还有四类问题需要在 M0 之前解决：

1. **B 站风控的前置条件写少了**：buvid 激活、bili_ticket、dm_img 参数等。只靠"限流 + UA + Referer"，大概率很快会触发 -352。
2. **Chrome 插件少考虑了一个新限制：本地网络访问（Local Network Access / PNA）**。另外，局域网 HTTPS 证书怎么拿还没想清楚。这两点会直接决定插件能否在家用局域网下工作。
3. **数据模型没有考虑"版本"**：清晰度升级、UP 主换源（cid 变化）、元数据修改历史、任务租约。现在的表结构撑不住 G6"失效回看 + 快照"这个核心卖点。
4. **文档内部有多处矛盾**：S1 的"半小时内"、静默时间窗、Token 作用域、删除检测语义等，详见第 4 节。

---

## 1. 高优先级（M0 前必须修改或补充）

### H1. 风控前置条件缺失（F-AUTH、F-DL-9）

- **问题**：PRD 只写了 Referer、UA、`buvid3` 和限流。目前 B 站 Web 端风控还依赖以下几项，缺了就容易被拦（-352 / -412）：
  - `buvid3`/`buvid4`/`b_nut`/`_uuid` 的获取与**激活**。获取走 `x/frontend/finger/spi`，激活需要上报一次指纹（社区称 ExClimbWuzhi）。**扫码登录本身不会下发 buvid3**，PRD 里"登录成功后保存 buvid3"的说法不准确。
  - `bili_ticket`：通过 GenWebTicket 用 HMAC 生成，有效期约 3 天，需要定期刷新。
  - 部分 WBI 接口还要求带 `dm_img_list` / `dm_img_str` / `dm_cover_img_str` 等参数（例如空间相关接口），以后扩展时会遇到。
  - 同一账号的 UA 和指纹要**保持固定**。每次随机 UA 反而更像机器人。
- **建议**：
  - 新增 **F-AUTH-7 设备指纹管理**：buvid 的生成、激活、持久化，按账号绑定一个固定 UA，并定时刷新 bili_ticket。
  - F-AUTH-6 改为"WBI key 按天缓存；遇到 -403/-352 时立即强制刷新 key 并重试一次"。
  - M0 增加一项：用一个全新容器 IP、跑完整流程 24 小时，统计 -352/-412 的出现率。

### H2. 凭证模型与"建议用小号"互相矛盾（F-AUTH-2/4、第 9 节）

- **问题**：
  - 小号看不到主号的**私密收藏夹**，也没有主号的大会员清晰度。"建议用小号"和"监控我自己的收藏夹"这个核心场景冲突。
  - F-AUTH-2 手动导入 Cookie 时没有 `refresh_token`（它在浏览器 localStorage 的 `ac_time_value` 里），所以 F-AUTH-4 无法刷新。
  - 如果导入的是浏览器正在用的 Cookie，NAS 一刷新，浏览器端就会被踢下线（刷新后旧 Cookie 失效）。
  - NAS 和手机/电脑使用不同出口 IP，可能触发异地登录风控。
- **建议**：
  - 明确推荐路径：**主号扫码登录，生成一个 NAS 专属会话**，与浏览器会话互不影响。
  - 手动导入 Cookie 时允许同时粘贴 `refresh_token`；不提供时禁用自动刷新，并在界面提示。
  - 风险表里"建议用小号"改写为"用小号只能监控公开收藏夹"，并把这一点列进开放问题。

### H3. 插件：本地网络访问限制和局域网 HTTPS 证书（5.4）

- **问题**：
  1. Chrome 近期上线了 **Local Network Access** 权限：公网页面（bilibili.com）请求私有 IP 或 `.local` 时，会弹出"允许访问本地网络"的授权提示，或者直接被拦截。覆盖层里的 `<video>` 是注入到 bilibili.com 页面上的，请求发起方算作 bilibili.com，会受这个限制。PRD 完全没有提到。具体哪些请求类型受限、受限的地址范围（比如 Tailscale 的 100.64/10 段算不算），需要 M0 实测。
  2. "优先局域网地址" + "必须 HTTPS" 这个组合本身有难度：直接用 IP 拿不到受信任证书。只能用**自有域名 + DNS-01 签证书 + 内网 DNS 解析到内网 IP**，而不少路由器开启了 DNS rebinding 保护，会拦截"公网域名解析到私网 IP"。
  3. `<track>` 字幕跨域加载**需要 CORS 和 `crossorigin` 属性**。5.4 里写的"媒体请求本身不需要 CORS"对字幕不成立。
- **建议**：
  - 5.4 增加一节"局域网 HTTPS 推荐方案"，排序如下：
    1. Tailscale `*.ts.net`，配置最简单；
    2. 自有域名 + DNS-01 + 内网 DNS 覆盖；
    3. 群晖、威联通厂商自带的 DDNS 证书。
  - M0 的 PoC 必须覆盖：Chrome 当前稳定版、LAN IP 和 ts.net 两种地址、视频和字幕都能正常加载、有没有弹出 LNA 授权提示。
  - 准备一个降级方案，在 M0 一并验证：覆盖层改成**扩展自身页面的 iframe**（放进 `web_accessible_resources`），由扩展页面去加载 NAS 资源，看能否避开 LNA 和混合内容限制。
  - 字幕和弹幕都改为由 service worker 拉取，然后以 blob URL 或数据形式交给页面。不要让页面直接跨域请求。

### H4. 插件 URL 匹配覆盖不全（5.1、5.2）

- **问题**：
  - 从收藏夹点开视频时，实际页面是 **`/list/ml{media_id}?bvid=...`**（"稍后再看"是 `/list/watchlater`）。这恰好是本产品用户最常用的入口，但匹配规则只写了 `/video/*`。
  - 还漏了 `/video/av{aid}`、`b23.tv` 短链跳转，以及 `?p=` 和 `__INITIAL_STATE__` 不一致的情况。
  - 失效视频可能被**重定向到 404 页**，URL 里不再有 BV 号，插件就无法匹配（具体表现需 M0 实测）。
  - `host_permissions` 里的路径部分会被忽略，只按 origin 匹配。需要改用 content script 的 `matches` 来限定页面。
- **建议**：
  - 匹配规则扩充为 `/video/*` 和 `/list/*`，并支持解析 av 号。
  - 失效页面的兜底方案：用 `webNavigation` 或 `tabs.onUpdated` 在跳转前记录 BV 号；或者在 popup 里提供"输入或选择 BV 号播放"。
  - MAIN world 和 isolated world 之间用 postMessage 通信，**消息来源不可信**（页面可以伪造），需要校验。

### H5. 删除检测语义不成立（F-DM-3、F-CM-4）

- **问题**：
  - 分段弹幕接口返回的只是**弹幕池上限内的结果**，不是全量。某条弹幕这次没拉到，不能说明它被删了。
  - 评论只抓热门前 N 条，一条评论跌出前 N 也不等于被删。
  - 所以 `deleted_detected_at` 会产生大量误判。
- **建议**：
  - 改为记录 `first_seen_at` / `last_seen_at`，**不推断"已删除"**。
  - 确实需要删除检测时，只对单条评论做定向复查（按 rpid 请求单条或楼中楼），并且只在全量模式下启用。

### H6. 缺少请求预算和容量估算（F-CM-2、F-DM-4、F-FAV）

- **问题**：全局限速是 1 req/s，也就是每天约 8.6 万次请求。按默认参数估算：
  - 评论：500 条一级评论约 25 页，再加每条一级评论的楼中楼请求，最多约 500 次。单个视频一次刷新就可能要 **500+ 次请求，约 9 分钟**。
  - 历史弹幕："从发布日全量回溯"的请求量是 天数 × 分 P 数，一个发布 3 年的视频就要 1000+ 次。
  - 如果首次同步几千个历史收藏，评论加弹幕的初始化可能**要排几周**，还会挤占新收藏视频的抢救时间。
- **建议**：
  - 在 PRD 里加一张"请求预算表"：每视频各类任务的请求数 × 视频规模 ÷ 速率，并据此调整默认参数。我的建议是 N=200，M=10；楼中楼只对回复数最多的前 50 条展开。
  - 任务按优先级分队列：**新收藏抢救 > 视频下载 > 首次弹幕/评论 > 周期刷新 > 历史回填**，共享一个 token 桶，并支持按类别设配额。
  - 先做抢救：一收藏就**立即抓元数据、弹幕和评论快照**，赶在视频下载之前，因为视频随时可能失效。

### H7. 下载引擎与全局限流、熔断冲突（F-DL-9、F-DL-10）

- **问题**：yutto 作为子进程会自己调用 playurl、弹幕等接口，绕开系统的全局 token 桶和熔断。Cookie 通过命令行参数传入，在进程列表里就能看到。另外 yutto 和 bilibili-api 都是 **GPL-3.0** 协议，如果以库的方式引入，项目协议要跟着评估。
- **建议**：
  - 只把 yutto 用在 M0 验证。
  - M1 起自己调用 API（playurl、弹幕、评论都走自有适配层），只把 CDN 下载和 ffmpeg 合并做成可替换的执行器。
  - 明确规定 CDN 下载**不占用** API 令牌桶，由带宽上限单独控制。
  - 在 PRD 里写明项目采用的开源协议。

### H8. 数据模型缺少"版本"和"任务租约"（3.6）

主要问题：

| 问题 | 后果 |
|---|---|
| UP 主更换视频源后 cid 会变，分 P 也可能增减 | `page` 只有一个 `file_path`，旧版本被覆盖或丢失 |
| B 站新投稿的高清晰度通常要**过一段时间才转码完成** | 刚收藏就下载，可能只拿到 480P/720P，之后也不会升级 |
| `meta_snapshot_json` 只存一份 | G6 要求"保留下载时的快照"，但标题、封面、简介改了以后没有历史 |
| `video.status` 混合了远端状态和本地状态，"未能抢救"不在枚举里 | 状态机含糊 |
| `job` 缺少租约和锁、去重键、优先级、payload | 进程崩溃后任务卡死，同一目标重复入队 |
| 热度衰减需要每个目标独立的"下次刷新时间" | 现在没有存放这个状态的地方 |
| `favorite_item` 没有 `type` 字段 | 收藏夹里还可能有音频（type=12）和合集（type=21） |

建议的最小修订（示意）：

```text
video(aid PK, bvid UNIQUE, remote_status[normal|reviewing|invisible|deleted|region_locked|charge_only|converted_pgc],
      archive_status[pending|partial|complete|unsalvageable], first_seen_at, last_checked_at)
video_revision(id, aid, title, desc, cover_path, tags_json, raw_json, captured_at)        -- 元数据历史
page(aid, cid, page_no, part_title, duration, first_seen_at, removed_at)                  -- cid 可随换源新增
media_file(id, cid, quality_qn, codec, audio_codec, path, size, sha256?, created_at, is_primary)  -- 多版本/升级
favorite_item(folder_id, resource_type, resource_id, fav_time, unfavorited_at, PK(folder_id,resource_type,resource_id))
refresh_schedule(target_type[danmaku|comment|stat], target_id, next_run_at, interval_policy, last_ok_at)
job(id, type, target, dedup_key UNIQUE-when-active, priority, payload_json, status,
    attempts, next_run_at, lease_owner, lease_expires_at, error, created_at)
danmaku(dmid PK, id_str, cid, progress_ms, mode, fontsize, color, ctime, mid_hash, content,
        pool, weight, attr, source[seg|history|xml], first_seen_at, last_seen_at)
comment(rpid PK, type, oid, root, parent, dialog, mid, content, like, ctime, reply_count,
        flags, first_seen_at, last_seen_at, raw_json_zst)
bili_user(mid PK, uname, face_path, updated_at)                                           -- 去冗余
```

同时新增两条功能需求：

- **F-DL-11 清晰度未达标时延迟补下**：下载到的清晰度低于策略上限、且视频发布不足 48 小时，就在 6、24、48 小时后重新探测，有更高清晰度就下载为新版本。
- **F-DL-12 换源检测**：刷新元数据时比对 cid 列表，发现新 cid 就下载新版本，**旧版本保留**。

### H9. 中文全文搜索不可用（3.6）

- **问题**：FTS5 默认的 `unicode61` 分词器不会切分中文，按词搜索基本搜不到。同时 PostgreSQL 版的全文搜索要另外实现（zhparser / pg_trgm），双数据库会让工作量翻倍。
- **建议**：
  - 使用 FTS5 的 `trigram` 分词器（需要 SQLite ≥ 3.34；少于 3 个字的查询用 LIKE 兜底），或者集成 jieba 分词扩展。
  - **MVP 只支持 SQLite**，PostgreSQL 移到 M3 以后。

---

## 2. 中优先级（M1 期间解决）

### B 站接口细节

1. **F-FAV-4 失效识别要区分临时和永久状态**：
   - 62004（审核中）可能只是暂时的。
   - 62002 稿件不可见、62012 仅 UP 主可见、-404、地区限制、充电专属、付费、"转为番剧"（`redirect_url`），需要分别对待。
   - 建议维护一张错误码 → `remote_status` 映射表，状态连续两次一致才确认，并保留重新检查的机制。
2. **失效后很多信息就拿不到了**：失效条目在收藏列表里通常会丢掉 cid、时长、标题。"未能抢救"的记录要尽量在失效前留存元数据，这又回到 H6 的"先抢救"。
3. **轮询优化**：先比对收藏夹的 `media_count` 和 `mtime`，没变化就跳过分页拉取。增量判断"遇到已知条目就停"存在缺陷：重新收藏、在收藏夹之间移动都会改变 fav_time。建议每次至少扫完前 2 页，并以每日对账为准（对账可用收藏夹全部 id 接口）。
4. **playurl 细节**：
   - `fnval` 要包含 DASH/HDR/4K/AV1 等位，并带上 `fourk=1`。
   - 未登录时清晰度很低。
   - 优先使用 upos 主域名或 `backup_url`；**MCDN/PCDN 节点（`*.mcdn.bilivideo.cn`）不稳定**，要避开或换成别的域名。
   - 取流 URL 的有效期大约 2 小时，大文件下载中途过期要能自动重新取流。
5. **清晰度和编码策略冲突**：B 站的 4K、1080P60、高码率等档位常常**只有 HEVC/AV1**，`best` + 默认 `avc` 会互相矛盾。要写清楚回退顺序："先满足清晰度，再选编码"还是"先满足编码，再选清晰度"。
6. **音频兼容性**：杜比音频是 E-AC-3，Chrome 基本放不了；FLAC 放进 MP4 需要较新的 ffmpeg，Safari 支持也有限。建议**始终保留一条 AAC 音轨作为默认轨**，Hi-Res 和杜比作为可选的附加音轨或附加文件。
7. **JS 大整数精度**：dmid 大约是 1e18，超出 2^53。API 输出时 dmid、rpid、aid **一律用字符串**，B 站本身也提供 `idStr`、`rpid_str`。
8. **评论接口**：现在以 WBI 游标式接口为主，翻页靠 `pagination_str`。未登录时能看到的评论有限，所以评论抓取默认要登录态，这一点要写明。
9. **验证码**：极验类验证无法自动化处理。熔断之后要在后台提示"请在浏览器里手动完成验证"，熔断恢复时先用少量探测请求试水。

### 插件

10. **覆盖层的副作用**：
    - 原播放器可能自动连播、跳到下一个视频，也可能被 SPA 路由重建。
    - 页面快捷键会冲突。
    - 原播放器的广告、自动恢复播放需要持续压制。
    - 建议持续监听原 `<video>` 并强制暂停，同时拦截键盘事件的冒泡。
11. **Token 作用域矛盾**：只有 `ext:read`，却要支持"一键加入下载"，需要增加 `ext:enqueue` 作用域。
12. **签名 URL 过期**：6 小时的签名 URL 在长时间暂停后，后续 Range 请求会失败。需要一个续签流程：捕获播放错误 → 重新请求 lookup → 换 src，并保持原来的播放进度。签名内容应包含 path、exp、token_id，这样撤销 Token 时签名 URL 也能一起失效。
13. **分发方式没写**：Chrome 商店审核（B 站相关工具、宽泛的可选主机权限）和非商店 crx 的安装限制都是问题。建议 MVP 只支持"开发者模式加载已解压的扩展"，在 Edge 上同样可用，并写进文档。
14. **XSS**：评论、弹幕、简介会被注入到 bilibili.com 的 DOM 和自己的 Web 播放器里，必须做转义或白名单渲染。推荐用 Shadow DOM 隔离样式和脚本。

### 部署和平台

15. **SQLite 存放位置**：`/config` **不能放在 SMB/NFS 等网络共享上**，WAL 会损坏。单容器多进程写同一个 SQLite 时要用 `BEGIN IMMEDIATE` 并设置 busy_timeout。建议 MVP 用"单进程 + 异步任务"，从结构上避免锁竞争。
16. **PUID/PGID 和非 root**：PUID/PGID 通常需要 entrypoint 以 root 启动再降权（gosu/s6），和"以非 root 运行"的表述不一致。要么支持 compose 里的 `user:`，要么把实现方式写清楚。
17. **默认密钥**：compose 示例里写的 `change-me`，和"随机生成"的说法矛盾。建议检测到默认值时**拒绝启动**；`APP_SECRET_KEY` 丢失后的影响（要重新登录 B 站、签名 URL 全部失效）和密钥轮换流程都要写进文档。
18. **"默认只监听局域网"做不到**：Docker 的 `ports` 默认绑定 0.0.0.0，而且会绕过宿主机的防火墙规则。要么在示例里写 `127.0.0.1:8686:8686` 或局域网 IP，要么在文档里说明。
19. **升级和迁移**：缺少数据库迁移（Alembic）、迁移前自动备份、镜像版本标签策略（不要只给 `latest`）、compose 里的 `healthcheck`。
20. **媒体输出性能**：Python 自己处理 Range 输出的效率一般。可以考虑由 Caddy 或 Nginx 直接出文件（X-Accel-Redirect / `file_server`），api 只负责鉴权。

### 数据和存储

21. **数据库和归档文件的关系**：`/data` 下的归档文件和数据库要明确谁是权威来源。`rebuild-index` 声称能重建评论，可评论快照是"可选"的，两处矛盾。建议：
    - 归档文件采用**只追加**的方式：`danmaku/{cid}/{fetched_at}.pb.zst`、`comments/{fetched_at}.json.zst`；
    - 数据库只作为索引和缓存；
    - 评论快照默认开启。
22. **文件命名**：`p01` 只有两位，超过 99 个分 P 就不够；分 P 序号也会变。改为只用 `{cid}`（或 `p{page_no:04d}_{cid}`），并由 `media_file` 表映射。目录可以按 bvid 前缀分桶，避免 SMB 浏览单个大目录时卡顿。
23. **软链接视图在 NAS 上不可靠**：Jellyfin 等跑在其他容器里时，路径映射不同，软链接会失效，Windows SMB 也不支持。建议用硬链接（同一个卷内）或者 NFO + 相对路径。
24. **热度衰减的基准没定义**：表头写的是"发布/收藏时长"。老视频刚被收藏时到底按哪个算？建议取 `max(发布时间, 收藏时间)`，也就是按较近的那个算。
25. **磁盘告警阈值**：只按 10% 判断，对大容量卷不合理。改为"百分比 + 绝对值（如 50 GB）"，取先达到的那个。

---

## 3. 低优先级（文档质量和后续优化）

26. 文档日期写的是 2026-10-21，比今天（2026-10-20）晚一天。"作者：Grok Bot"建议改成实际负责人。
27. F-DL-4 里"`+faststart` 方便边下边播"的说法不准确：faststart 是把 moov 放到文件头，让下载完成的文件可以渐进播放，和边下载边播放无关。
28. `midHash` 是 mid 的 CRC32，可以反推出 mid。隐私章节应提示：midHash 也算个人信息，导出时要处理。
29. 插件方案 C 的实现前提：从合并后的 MP4 可以用 `-c copy` 无损重新封装成 fMP4 + SegmentBase，所以**不必保留原始 m4s**。在 PRD 里写明这一点，避免存储翻倍的顾虑。
30. Web 播放器要考虑 iOS/Safari 对 AV1 和 FLAC 的兼容性。在详情页显示当前文件的编码，不兼容时提示。
31. 补充测试策略：B 站接口的契约测试（录制真实响应作为测试数据）、每天定时跑一次线上探针检测接口变化、插件端到端测试（用 Playwright 加载扩展）。
32. 补充可观测性：加一个"接口成功率按端点统计"的面板，接口变更时能快速定位是哪个端点。
33. 家庭成员只读访问需要角色模型（admin / viewer），目前 API 设计里没有体现。不做的话就明确写进非目标。
34. 架构上明确不支持 armv7，部分老款 ARM NAS 用不了。
35. 互动视频的每个节点有独立的 cid，弹幕要按节点归属。MVP 只抓首个节点时要标注清楚。

---

## 4. 文档内部不一致汇总

| # | 位置 A | 位置 B | 矛盾 |
|---|---|---|---|
| 1 | S1"半小时内下载好" | F-FAV-2 30 分钟 ±20% 轮询，F-DL-9 静默时间窗 | 最坏情况约 36 分钟加下载耗时，开启静默时间窗后要等几个小时。建议改为"一个轮询周期内**开始抢救**元数据"，并说明静默窗不影响元数据抓取 |
| 2 | G1"可下载视频成功率 ≥ 95%" | 没有定义 | 要定义分母：排除充电、付费、地区限制、收藏前已失效的视频 |
| 3 | F-DM-4"历史弹幕入库时执行" | M3"历史弹幕补全" | 归属哪个里程碑没定 |
| 4 | F-AUTH-3 通知"后续扩展" | 8.3 告警写的是 Webhook 通知 | 范围不一致，建议 M1 只做 Webhook |
| 5 | `ext:read` 作用域 | 5.2 一键加入下载 | 需要写权限（见第 11 条） |
| 6 | 3.6"PostgreSQL 可选" | FTS5 全文搜索 | 无法移植（见 H9） |
| 7 | API 令牌桶"全局" | yutto 子进程、Redis 拆分放在 M3 | MVP 阶段"全局"的边界不清（见 H7） |
| 8 | 7.2 `ADMIN_PASSWORD` 默认随机 | 7.1 示例写的 `change-me` | 见第 17 条 |
| 9 | 8.4 可以从 `/data` 重建评论 | 3.7 评论快照是"可选" | 见第 21 条 |
| 10 | 第 9 节建议用小号 | 核心场景是监控自己的私密收藏夹 | 见 H2 |
| 11 | 8.1"默认只监听局域网" | 7.1 `ports: 8686:8686` | 见第 18 条 |

---

## 5. 建议补充到 M0 的验证清单

M0 原计划 1 周，加上以下各项后建议延长到约 1.5 周：

- [ ] 用新 IP、新指纹跑全流程 24 小时（扫码、收藏夹、view、playurl、seg.so、评论 WBI 接口），统计风控出现率（H1）
- [ ] Cookie 刷新流程端到端跑通，确认刷新后浏览器会话不受影响（H2）
- [ ] Chrome 稳定版下的 Local Network Access 表现：分别用 LAN IP、ts.net、内网解析的自有域名三种地址，测视频和字幕（H3）
- [ ] `/list/ml...` 收藏夹播放页和失效视频页的 URL 及 DOM 行为（H4）
- [ ] 新投稿视频在不同时间点能拿到的清晰度变化（H8 / F-DL-11）
- [ ] 评论 500 条加楼中楼、历史弹幕回溯 30 天，分别需要多少请求、多少时间（H6）
- [ ] FTS5 trigram 中文搜索效果（H9）
- [ ] SQLite 放在群晖本地卷时，多进程并发写的情况（第 15 条）

---

## 6. 里程碑调整建议

- **M1 范围偏大**：3–4 周内要做下载、弹幕、评论、Web 播放器、管理后台和多架构镜像，时间偏紧。建议把评论楼中楼、弹幕搜索、统计快照放到 M1.5，M1 只做"抢救链路 + 能播能看弹幕"。
- **清晰度补下（F-DL-11）和换源检测（F-DL-12）放进 M1**：它们直接影响 G6 能不能兑现，而且数据模型要在一开始就支持版本。
- **插件 M2 依赖 M0 的 H3 结论**：如果 Local Network Access 下没有可行方案，插件应先只支持 ts.net 或公网 HTTPS 地址，并在 PRD 里明确写出来。
