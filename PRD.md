# Bili-Archive PRD v1.3

> 状态：定稿 · 日期：2026-10-24 · 负责人：Jmeow Neko · 协议：MIT
> 本文档是需求唯一真源，需求编号（F-xxx）稳定，供开发引用。上一版备份：`PRD.v1.2.md`。

**v1.3 变更摘要**（拍板 M1–M3 待决）
- 手动删除 → 进入「不再同步」列表；远端失效只提示，不因失效自动等同删除。
- 列表时间 = 收藏时间（浏览器本地整天→UTC）；清晰度/编码筛选 = 任一分 P 命中。
- 弹幕/评论分档间隔写死只读；历史弹幕允许按月合并归档（库内 dmid 去重）；评论全量 = 主楼翻到底 + 楼中楼仍前 50×10。
- F-US：晚注入为常规路径；失效 bvid 优先 URL/GM，referrer 兜底；字幕双模式均占位代拉；Token 面板可接受。
- 磁盘告警阈值可配（默认 10%/50GB）；重试 = 首次+5；folder_sync=P0；F-DL-11 仅在 accept_quality 有更高未下档时探测；运维曲线 30min/180 天/进程累计成功率。
- §3.1/§5/§6 补录已实现接口与字段；尚未对齐代码的项见 `docs/PRD-v1.3-CODE-GAPS.md`。

## 1. 目标与范围

**目标**：自动归档 B 站收藏夹（视频、弹幕、评论、元数据），在 NAS 上用 Docker 部署，提供 Web 播放器和油猴脚本（在 B 站原播放页用原生播放器播放 NAS 数据）两种播放方式。

**范围内**
- 监控收藏夹，下载**全部**视频，不预设收藏夹规模。
- 弹幕、评论首次抓取并定期增量刷新。
- 失效视频：优先抢救元数据，已下载内容永久可回看。
- Web 播放器 + 管理后台；油猴脚本（Tampermonkey/Violentmonkey）。
- Docker 镜像（amd64/arm64）+ docker-compose。

**范围外**
- 网络接入（HTTPS、反代、证书、域名、内网穿透）：由用户自行部署，本项目只提供可配置的服务地址。
- 多用户/分享；PGC（番剧、影视）、课程、直播；音频（只登记条目）；绕过付费或大会员限制；移动 App；armv7。

## 2. 功能需求

### 2.1 账号（F-AUTH）
| 编号 | 需求 |
|---|---|
| F-AUTH-1 | 扫码登录：为 NAS 生成独立会话，保存 Cookie（`SESSDATA`、`bili_jct`、`DedeUserID` 等）和 `refresh_token`。 |
| F-AUTH-2 | 手动导入 Cookie 字符串或 `cookies.txt`，可附带 `refresh_token`；没有 `refresh_token` 时禁用自动刷新并提示。 |
| F-AUTH-3 | 定时检查登录状态；失效时后台告警并发送 Webhook。 |
| F-AUTH-4 | 按 Web 端流程自动刷新 Cookie；失败时提示重新扫码。 |
| F-AUTH-5 | 凭证加密存储（密钥由 `APP_SECRET_KEY` 派生）；日志脱敏；API 不返回明文；Cookie 不通过命令行参数传递。 |
| F-AUTH-6 | WBI：`img_key`/`sub_key` 按天缓存，签名类错误时强制刷新并重试一次。 |
| F-AUTH-7 | 设备指纹：生成、激活并持久化 `buvid3`/`buvid4`/`b_nut`/`_uuid`；**任何 B 站请求之前必须先完成 spi 激活**（未激活会被 412）；`bili_ticket` 按 ttl（3 天）到期前刷新；每个账号绑定固定 UA。 |
| F-AUTH-8 | **两种账号模式**（系统内只有一个生效账号，可切换）：<br>• **主号模式**：主号扫码；可监控自己的全部收藏夹（含私密），清晰度按主号权限。<br>• **小号模式**：小号登录；输入主号 `mid` 列出其**公开**收藏夹，或直接填 `media_id`；只能拉取公开收藏夹，清晰度按小号权限。后台提示：需要主号把目标收藏夹设为公开。<br>两种模式下载都必须处于登录态（见 F-DL-3）。 |

### 2.2 收藏夹监控（F-FAV）
| 编号 | 需求 |
|---|---|
| F-FAV-1 | 列出可监控的收藏夹（主号模式：自己创建的；小号模式：目标 mid 的公开收藏夹或指定的 `media_id`），勾选后开始监控。 |
| F-FAV-2 | 轮询：默认每 30 分钟（最小 10 分钟），±20% 抖动。先比对 `media_count`/`mtime`，没变化就跳过；有变化时按收藏时间倒序至少扫描前 2 页，再翻到出现已知条目为止。每日按“收藏夹全部内容 id”做一次全量对账（识别新增、取消收藏、移动、失效）。 |
| F-FAV-3 | `favorite_item` 记录 `resource_type`；只处理视频（type=2），其他类型只登记。 |
| F-FAV-4 | 取消收藏：只标记 `unfavorited_at`，不删除文件；可选“N 天后删除”（默认关闭）。 |
| F-FAV-5 | 远端状态 `remote_status`：`normal`/`reviewing`/`invisible`/`deleted`/`region_locked`/`charge_only`/`paid`/`converted_pgc`。由错误码映射表判定（可配置；初始条目：view `-404` → `deleted`），非 `normal` 状态连续 2 次一致才确认；`reviewing` 按退避复查。元数据/状态复查间隔同 F-DM-4（失效后低频复查：每 30 天）。本地归档状态 `archive_status`：`pending`/`partial`/`complete`/`unsalvageable`。<br>**远端已失效**只更新 `remote_status` 并在 UI 提示「远端已失效」；**不因**失效自动进入「不再同步」列表。仍在监控且未排除的条目，抢救按 F-JOB-2 不变。 |
| F-FAV-6 | 手动触发：同步某收藏夹、抢救/下载某个 BV 号。 |
| F-FAV-7 | **手动删除归档**（`DELETE /api/videos/{bvid}`）：写入 `sync_exclusion`（保存 aid/bvid/title 快照），取消该 aid 活动任务；之后收藏夹同步、启动 sweep、自动下载/刷新/回填**均跳过**该 aid。默认从视频库列表隐藏（可筛「已排除」查看）。可选 `files=true` 删除 `/data` 下该 bvid 目录。本次 DELETE **本身**不得入队 rescue/download。手动 `rescue`/`download`/`compat/enqueue` 若命中已排除 → **409**，须先移出列表。从列表移除后，若仍在监控收藏夹中，才可重新按普通流程归档。`rebuild-index` 也须跳过 `sync_exclusion` 中的 aid。与 F-FAV-4、F-FAV-5 区分。 |

### 2.3 调度与限流（F-JOB）
| 编号 | 需求 |
|---|---|
| F-JOB-1 | 优先级：**P0 抢救**（元数据、封面、弹幕、评论快照；含 `folder_sync`）> **P1 视频下载** > P2 首次完整弹幕/评论 > P3 周期刷新 > P4 回填（历史弹幕、评论全量）。 |
| F-JOB-2 | **新收藏**先入 P0，P0 完成后再入 P1。**已失效或疑似失效**（非 `normal`）的条目在 P0 内排最前，尽量抢救失效列表里还能拿到的元数据。 |
| F-JOB-3 | **视频下载节奏**：P1 默认串行（`DOWNLOAD_CONCURRENCY` 默认 1，可调大）；两个视频开始下载的最小间隔 `DOWNLOAD_INTERVAL` 可配置（默认 **10 分钟**，可设为 0）；另有带宽上限、静默时间窗（只作用于 P1）。 |
| F-JOB-4 | **API 令牌桶**：所有 B 站 API 请求共用（默认 0.5 req/s），可按优先级设置配额；CDN 文件下载不占用令牌桶。 |
| F-JOB-5 | 熔断：遇到 -412/-352/验证码时全局暂停 30–60 分钟并指数退避；后台提示“请在浏览器中手动完成验证”；恢复时先发少量探测请求。 |
| F-JOB-6 | 任务表支持去重键（每个目标同时只有一个活动任务）、租约（崩溃后可回收）、优先级、payload、重试次数。 |
| F-JOB-7 | 首次导入：全部条目先入 P0，然后按收藏时间倒序入 P1，所有视频都下载。 |

### 2.4 视频下载（F-DL）
| 编号 | 需求 |
|---|---|
| F-DL-1 | 元数据：aid/bvid、标题、简介、UP 主、发布时间、时长、分 P（cid、标题、时长）、封面、标签、统计。内容有变化时写入新的 `video_revision`。 |
| F-DL-2 | 取流：playurl 优先 DASH（`fnval` 含 DASH/HDR/4K/AV1 位，`fourk=1`），不可用时回退 FLV/MP4；优先 upos/`backup_url`，避开 MCDN/PCDN；取流 URL 有效期约 2 小时（`deadline`），剩余不足 10 分钟或已过期时重新取流；新流的总长和 `segment_base` 必须与原记录一致才续传，否则从头重下。 |
| F-DL-3 | 清晰度：全局策略加收藏夹级覆盖，`max:<清晰度>`（**默认 `max:1080p`**）或 `best`。先满足清晰度，再按编码偏好选择（默认 `avc > hevc > av1`）。默认音轨始终为 AAC；Hi-Res/杜比可选作为附加音轨。HDR/杜比视界默认关闭。未登录 playurl 最高 480P：账号未登录或登录失效时暂停 P1，不降级下载。 |
| F-DL-4 | **主存储为 DASH 分轨**：按 CDN 原始字节保存视频轨、音频轨（fMP4/m4s，不合并），并保存下载时 playurl 中该轨的描述（`id`、`codecid`、`codecs`、`bandwidth`、宽高、帧率、`segment_base.initialization`/`index_range`）；ffprobe 校验时长。非 DASH 回退源先按 `durl` 顺序拼接，再用 ffmpeg `-c copy` 拆分转封装为带 sidx 的 fMP4 分轨；`segment_base` 由 NAS 计算，`codecs`/`bandwidth`/`frame_rate` 由 ffprobe 推导，`id` 取 durl 的 quality，`codecid` 按编码映射。合并 MP4 只按需导出，不持久保存。 |
| F-DL-5 | 多 P：每个分 P 单独成文件，以 cid 标识，全部下载。 |
| F-DL-6 | UGC 合集里的单个视频按普通视频处理；互动视频只下载首个节点，标记为“不完整”（`incomplete_reason`）。 |
| F-DL-7 | 附属资源：封面、UP 主头像、CC 字幕（保存原始 BCC JSON，另转一份 WebVTT）。 |
| F-DL-8 | Range 断点续传；退避 1m/5m/30m/2h/12h：**首次运行 + 最多 5 次重试 = 至多 6 次运行**，之后进入失败队列，可手动重试。 |
| F-DL-9 | 请求头带 `Referer: https://www.bilibili.com` 和账号绑定的固定 UA。 |
| F-DL-10 | 所有 API 调用走自有适配层（受令牌桶和熔断约束）；“CDN 下载 + ffmpeg 合并”实现为可替换执行器（内置 httpx）。不以库的方式引入 GPL 代码。 |
| F-DL-11 | 清晰度补下：发布不足 48 小时，且 playurl 的 `accept_quality` 中存在**策略允许且尚未下载**的更高档位时，在 6/24/48 小时后重新探测；更高清晰度作为新版本下载。不得仅因「当前清晰度低于策略上限」就探测（例如 `best` 时若已无更高可下档位则跳过）。（实现注：当前仍按 below_cap 探测，见 CODE-GAPS。） |
| F-DL-12 | 换源：刷新元数据时比对 cid 列表，新 cid 下载为新版本；**旧版本始终保留**（标记 `removed_at`）。 |

### 2.5 弹幕（F-DM）
| 编号 | 需求 |
|---|---|
| F-DM-1 | 来源：protobuf 分段（每段 6 分钟，段数 = ceil(时长/360s)）为主，XML 作回退；历史弹幕（需登录，先查月日期索引再按天拉取）只在 P4 执行。`seg.so` 超出段数时返回 HTTP 304 空响应，按该段为空处理。可由 `history_danmaku_enabled` 关闭历史回填。 |
| F-DM-2 | **seg/XML 增量源**：原始响应只追加归档到文件。**历史源**（每日整池）：允许**按月合并**为同月单个归档（新文件须为同月已归档内容的超集，写入 tmp 后原子替换）；库内一律按 dmid 去重入库（已有 dmid 只更新 `last_seen_at`，`source` 保持首次来源）。 |
| F-DM-3 | 增量合并：插入新增弹幕，更新 `last_seen_at`；不推断“已删除”。 |
| F-DM-4 | 刷新间隔（基准时间 = max(发布时间, 收藏时间)）：<7 天每天；7–30 天每 3 天；30–365 天每 14 天；>365 天每 60 天；`deleted`/`invisible` 停止刷新。**间隔写死在 PRD**，后台只读展示，不可配置。 |
| F-DM-5 | 导出 XML / ASS。 |
| F-DM-6 | mode 7 / BAS 弹幕原样保存；渲染只支持滚动、顶部、底部。 |

### 2.6 评论（F-CM）
| 编号 | 需求 |
|---|---|
| F-CM-1 | 抓取对象：type=1、oid=aid；一级评论、楼中楼、置顶、UP 主点赞/回复标记、表情。需要登录态（未登录只返回少量一级评论）。 |
| F-CM-2 | 默认策略：热门前 200 条一级评论；楼中楼只对回复数最多的前 50 条展开，每条取 10 条（条数可配置）。**全量模式**（收藏夹级开启，走 P4）：主楼按时间翻到底；楼中楼仍按「回复最多前 50 × 各 10」。适配 WBI 游标接口（`pagination_str`）。（实现注：M3 已完成主楼全量；楼中楼在全量路径中尚未展开，属应对齐缺口。） |
| F-CM-3 | 按 `rpid` upsert 点赞数、回复数和 `last_seen_at`；不推断“已删除”；评论快照只追加归档，快照中保留接口的页级字段。 |
| F-CM-4 | 刷新间隔：<7 天每天；7–30 天每周；30–365 天每月；>365 天每季度。**间隔写死**，后台只读，不可配置。 |
| F-CM-5 | 评论和 midHash 属于第三方个人信息：只做个人存档，导出默认关闭，导出时可选脱敏。 |

### 2.7 Web 播放器与管理后台（F-WEB）
| 编号 | 需求 |
|---|---|
| F-WEB-1 | 列表：卡片（封面、标题、UP 主、时长、分 P 数、收藏时间、状态徽标）；按收藏夹、UP 主、`remote_status`、`archive_status`、**收藏时间**、时长、清晰度/编码筛选；排序；FTS5 trigram 搜索（标题、简介、UP 主、标签；少于 3 字时用 LIKE）；封面缩略图懒加载（`/media/covers/{bvid}?w=`，`w∈{160,320,640}`）。时间筛选：浏览器本地时区的整天边界转换为 UTC 闭区间（`fav_from`/`fav_to`）。清晰度/编码筛选：**任一分 P** 存在匹配轨道即命中。另提供弹幕/评论全文搜索页（`/search`，见 §5.1）。 |
| F-WEB-2 | 播放：MSE 播放 NAS DASH 分轨（NAS 生成 MPD，前端用 dash.js 或 shaka-player）；分 P 切换；版本切换（换源/清晰度，支持 `?cid=`）；倍速、画中画、全屏、快捷键；显示编码，浏览器不支持时提示。`/watch/{bvid}` 需管理会话。 |
| F-WEB-3 | 弹幕：滚动/顶部/底部、颜色、字号；开关、透明度、显示区域、密度、屏蔽词/正则；按时间窗分批加载。 |
| F-WEB-4 | 详情：基础信息、统计、元数据历史时间线、原链接、失效标识；评论（热门/时间排序、楼中楼、表情）；WebVTT 字幕（`/api/pages/{cid}/subtitles`）。 |
| F-WEB-5 | 所有 UGC（评论、弹幕、简介）转义或白名单渲染。 |
| F-WEB-6 | 后台：账号模式与登录状态、收藏夹监控、清晰度策略、下载节奏/限流/时间窗；刷新策略中**分档间隔只读**，可配项限于轮询间隔等运行参数（§6）；按优先级查看任务队列，可重试/取消，查看日志；按端点统计接口成功率；存储统计；磁盘告警（剩余低于可配置阈值时暂停 P1，**默认** &lt;10% 或 &lt;50 GiB；实现待对齐可配置）；「不再同步」列表管理；脚本 Token 管理。运维指标历史：默认每 **30 分钟**采样、保留 **180 天**；端点成功率为**进程累计**比例（重启归零，曲线可断点）。视频统计曲线读 `stat_snapshot`。 |

### 2.8 油猴脚本（F-US）
**方案**：脚本在 `document-start` 注入，hook 页面的初始化数据和 fetch/XHR，把视频信息、playurl、弹幕、评论、字幕的响应替换为 NAS 兼容接口（§5.2）返回的 B 站同结构数据，由 B 站原生播放器和评论组件渲染。NAS 未收录的视频完全透传。

**硬约束**
- 混合内容、CORS、Chrome 本地网络访问限制：页面直接请求 NAS，要求 NAS 是 HTTPS 地址，且 CORS 允许 bilibili 源和 `Range` 头。网络部署不在本项目范围内，所以默认使用 **proxy 模式**：所有 NAS 请求都由 `GM_xmlhttpRequest` 发出，不受这些页面级限制。
- 播放器通过 MSE 自己发 Range 请求拉取 DASH 分轨，NAS 返回的字节必须与 playurl 里的 `segment_base` 完全一致（见 F-DL-4）。
- B 站前端更新（接口路径、响应字段、初始化变量）会让 hook 失效。响应结构校验失败时自动透传并提示。

| 编号 | 需求 |
|---|---|
| F-US-1 | 元数据：`@match https://www.bilibili.com/video/*`、`https://www.bilibili.com/list/*`，以及失效视频的落地页（路径见第 9 节）；`@run-at document-start`；允许 `@noframes`；`@grant unsafeWindow, GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_registerMenuCommand`（诊断复制可用 `GM_setClipboard`，不可用时降级 `navigator.clipboard.writeText`）；`@connect *`（由脚本管理器确认 NAS 主机）；`@updateURL` 指向 `GET /userscript/bili-archive.user.js`。**hook 代码作为独立脚本注入页面上下文**（不依赖 GM API）；注入时记录 `document.scripts.length` 并上报；**晚注入是常规路径**（见 F-US-4），不是例外兜底；沙箱只负责调用 GM API；两边通过 `postMessage`（带随机通道 id）通信，二进制数据以 ArrayBuffer 传递。Chrome（MV3）需在扩展详情页打开“允许用户脚本”，安装后提示用户检查。 |
| F-US-2 | 配置（菜单命令 + 设置面板 + GM 存储）：**NAS 服务地址**（base URL）、API Token、媒体模式 `proxy`（默认，推荐）/`direct`、接管开关（自动/关闭）、代拉分块大小（见 F-US-6）。Token 可在设置面板输入：**不回填明文**，保存后输入框清空，仅显示“已设置”。 |
| F-US-3 | 识别：从 `/video/BV…`、`/video/av…`（本地转 BV）、`/list/…?bvid=` 解析 bvid，cid 取 playurl 请求参数。调用 `/compat/lookup` 决定是否接管，结果按 bvid 缓存。SPA 路由变化时重新识别。 |
| F-US-4 | 初始化数据：用 setter 暂存 `window.__playinfo__` 的原值，并让它始终保持为空，迫使播放器发起 playurl 请求。playurl 的 hook 挂起应答等待 lookup（超时 2 s，超时透传）：已收录就返回 `/compat/playurl`，未收录就用**暂存的原值应答**（透传的一种）或网络透传。**晚注入判定**：注入时 `__playinfo__` 或 `__INITIAL_STATE__` 已存在即视为晚注入——取当前 `__playinfo__` 作为暂存原值，再用 getter 覆盖为空。晚注入为**常规路径**；仅当暂存原值缺失且需透传时角标提示“接管可能不完整”。`__INITIAL_STATE__` 只读取（bvid、cid、错误状态），不修改。 |
| F-US-5 | playurl：拦截 `/x/player/(wbi/)?playurl`，返回 `/compat/playurl` 的结果。`dash.video`/`dash.audio` 的 URL 字段指向 NAS 轨道，驼峰和下划线两套命名都要改写（`baseUrl`/`base_url`、`backupUrl`/`backup_url`、`segment_base`/`SegmentBase`）；本地没有 `dolby`/`flac` 轨时置为 **null**；删除 `durl`；`quality`、`accept_quality`、`support_formats` 只反映本地已有的清晰度。 |
| F-US-6 | 媒体分段：`direct` 模式下 `baseUrl` 是 NAS 签名 URL，播放器直接请求。`proxy` 模式下 `baseUrl` 是占位地址 `https://bili-archive.invalid/track/{track_id}`；hook 拦截播放器发往该地址的 XHR/fetch，用 `GM_xmlhttpRequest`（arraybuffer，转发 Range）代拉，再构造 206 响应返回给播放器；代拉 Range 分块**默认 2 MB、上限 16 MB、可配置**（不小于 1 MB），播放器请求的 Range 不再切小。hook `Worker` 构造函数，用 blob 向 worker 注入同一套拦截（默认开启，可关闭）；记录 SharedWorker/ServiceWorker/RTCPeerConnection 的出现情况用于诊断。 |
| F-US-7 | 视频信息：只拦截 `/x/web-interface/(wbi/)?view`（正则锚定到 `?` 或字符串结尾，不匹配 `/view/detail` 等），返回 `/compat/view`；其他接口透传；页面首屏服务端渲染的标题、简介和 `document.title` 在 lookup 完成后用 DOM 替换为 NAS 最新 revision。 |
| F-US-8 | 弹幕：拦截 `/x/v2/dm/(wbi/)?web/seg.so`，返回 `/compat/dm/seg.so`（protobuf `DmSegMobileReply`，由数据库中的全部弹幕生成，每段条数可配置上限，默认 3000）。超上限时**按 weight 优先（同权取更新 dmid）截断，再按播放进度排序**；应记日志。发弹幕等写操作透传。 |
| F-US-9 | 评论：拦截 `/x/v2/reply/wbi/main`、`/x/v2/reply/reply`，返回 `/compat/reply/*`（B 站同结构 JSON）：`replies` 由 `comment.raw_json_zst` 解压后拼装；页级字段（`cursor`、`top_replies`、`upper`、`config` 等）取自最近一次的 `comments/*.json.zst` 快照；游标由 NAS 生成；时间排序时按 ctime 对已存评论排序。点赞、回复等写操作透传。 |
| F-US-10 | 字幕：改写播放器信息接口（`/x/player/wbi/v2`）中的 `subtitle.subtitles[].subtitle_url`。**proxy 与 direct 均**使用占位地址 `https://bili-archive.invalid/subtitle/{cid}/{lang}.json`，由 F-US-6 同类拦截逻辑代拉 `/compat/subtitle`（需 Bearer；B 站 BCC JSON）。 |
| F-US-11 | 失效视频页：识别失效状态（`__INITIAL_STATE__` 错误或落地页）后，在页面顶部显示提示条，提供“在 NAS 播放器中打开”（新标签页打开 `/watch/{bvid}`）。取 bvid 优先级：**URL 参数 → GM 存储标记（客户端跳转前写入）→ `document.referrer` 兜底**。 |
| F-US-12 | 状态：页面角标显示当前来源（NAS / B 站）；菜单“本页使用 B 站源”按 **bvid** 写入 `sessionStorage`，可在同标签恢复/关闭接管并刷新。lookup 结果为未收录时，菜单提供“加入下载”（需要 `us:enqueue` 权限）。 |
| F-US-13 | 规则集中：所有 URL 匹配规则和响应字段映射集中放在一个规则对象里，带版本号。 |
| F-US-14 | 安全：Token 只存在 GM 存储里，只在 `GM_xmlhttpRequest` 中使用，不暴露给页面上下文；桥接消息要校验通道 id 和格式，只提供只读数据。设置面板行为见 F-US-2。 |

## 3. 数据

### 3.1 数据模型（SQLite，WAL）
```text
account(id, mode[main|alt], mid, target_mid, cookie_enc, refresh_token_enc, ua, fingerprint_enc, status, is_current, updated_at)
favorite_folder(media_id PK, title, owner_mid, monitored, quality_policy, full_comment_mode, media_count, mtime, last_synced_at)
favorite_item(media_id FK, resource_type, resource_id, fav_time, unfavorited_at, PK(media_id, resource_type, resource_id))
video(aid PK, bvid UNIQUE, owner_mid, pubdate, duration, remote_status, remote_status_candidate, remote_status_hits, archive_status, incomplete_reason, comment_fetched_at, comment_partial, comment_total, comment_full_fetched_at, first_seen_at, last_checked_at)
video_revision(id, aid, title, desc, cover_path, tags_json, raw_json, captured_at)
page(aid, cid, page_no, part_title, duration, first_seen_at, removed_at, history_backfill_to, history_done_at)
media_track(id, cid, kind[video|audio], bili_id, codecid, codecs, bandwidth, width, height, frame_rate, init_range, index_range, path, size, created_at, is_primary)
danmaku(dmid PK, cid, progress_ms, mode, fontsize, color, ctime, mid_hash, content, pool, weight, attr, source[seg|xml|history], first_seen_at, last_seen_at)
comment(rpid PK, type, oid, root, parent, dialog, mid, content, like, ctime, reply_count, flags, first_seen_at, last_seen_at, raw_json_zst)
bili_user(mid PK, uname, face_url, face_path, updated_at)
refresh_schedule(target_type[danmaku|comment|meta|quality], target_id, next_run_at, interval_policy, last_ok_at)
job(id, type, target, dedup_key, priority, sort_key, payload_json, status, attempts, next_run_at, lease_owner, lease_expires_at, error, created_at)
stat_snapshot(aid, view, like, coin, fav, danmaku, reply, captured_at)
ops_metric_snapshot(captured_at PK, payload_json)
api_token(id, name, scopes, hash, created_at, revoked_at)
setting(key PK, value_json, updated_at)
sync_exclusion(aid PK, bvid, title, reason[manual], created_at)  # F-FAV-7；实现待对齐，见 docs/PRD-v1.3-CODE-GAPS.md
```
- 只支持 SQLite（≥ 3.34，FTS5 trigram）；写事务使用 `BEGIN IMMEDIATE` + `busy_timeout`；`/config` 必须放在本地卷。另有 `video_fts` / `danmaku_fts` / `comment_fts` 外部内容表。
- 使用 Alembic 做迁移，迁移前自动备份。
- 管理/播放 JSON API 中 aid、cid、dmid、rpid 以字符串输出；**§5.2 `/compat/*` 不受此约束**（跟 B 站同结构，字段类型随上游）。

### 3.2 存储目录
`/data` 下的归档文件是媒体、元数据、弹幕、评论的权威来源（seg/XML 只追加；历史弹幕见 F-DM-2），`rebuild-index` 可从中重建视频、轨道、弹幕和评论索引。收藏关系、状态、账号、Token、不再同步列表以数据库为准，依赖 `/config/backups` 恢复。
```
/data/videos/{bvid末两位}/{bvid}/
  revisions/{captured_at}.json
  cover_{captured_at}.jpg
  media/p{page_no:04d}_{cid}/{kind}_{bili_id}_{codecid}.m4s
  media/p{page_no:04d}_{cid}/tracks.json
  subtitles/{cid}.{lang}.bcc.json | {cid}.{lang}.vtt
  danmaku/{cid}/{fetched_at}.seg{n}.pb.zst | {fetched_at}.history.{date}.pb.zst | {fetched_at}.history.{YYYY-MM}.pb.zst | {fetched_at}.xml.zst
  # history 按日或按月（F-DM-2）；rebuild-index 两种命名都识别
  comments/{fetched_at}.json.zst
/data/avatars/{mid}.jpg
/data/emotes/
/data/tmp/
/config/app.db  config.yaml  backups/  logs/
```
- 文件与记录的映射以 `media_track` 表为准。

## 4. 架构

```mermaid
flowchart LR
  subgraph Docker[bili-archive 容器]
    API[API + 静态前端]
    SCH[调度器]
    WK[异步 worker]
    AD[B 站 API 适配层<br/>令牌桶 + 熔断]
    DL[下载执行器<br/>httpx + ffmpeg]
  end
  DB[(SQLite /config)]
  FS[(/data)]
  BILI[(B 站 API)]
  CDN[(B 站 CDN)]
  WEB[Web 播放器/后台] --> API
  US[油猴脚本<br/>hook + GM_xmlhttpRequest] --> API
  US -. 未收录/写操作透传 .-> BILI
  SCH --> DB
  WK --> AD --> BILI
  WK --> DL --> CDN
  API --> DB
  API --> FS
  WK --> DB
  DL --> FS
```
- 单容器、单进程（API、调度器、worker 在同一事件循环）。
- 技术栈：Python 3.12、FastAPI、SQLAlchemy、Alembic、httpx、ffmpeg；前端 Vue 3 或 React + Vite + dash.js/shaka-player；油猴脚本 TypeScript 打包为单文件 `.user.js`。
- 任务队列基于数据库实现（见 F-JOB-6）。

## 5. API
### 5.1 管理与播放接口
```
POST   /api/auth/login
POST   /api/auth/logout
GET    /api/tokens
POST   /api/tokens                       # scopes: us:read, us:enqueue
DELETE /api/tokens/{id}
POST   /api/bili/qrcode
GET    /api/bili/qrcode/{key}/status
POST   /api/bili/cookie                  # 可附 refresh_token
PUT    /api/bili/mode                    # main | alt；alt 模式 target_mid 可选
GET    /api/bili/status
GET    /api/folders
POST   /api/folders
PATCH  /api/folders/{media_id}           # 可含 full_comment_mode；响应可含 full_comment_jobs
POST   /api/folders/{media_id}/sync
GET    /api/videos?q=&folder=&up=&remote_status=&archive_status=&qn=&codec=&dur_min=&dur_max=&fav_from=&fav_to=&sort=fav_time|pubdate|view|duration&order=asc|desc&page=
GET    /api/videos/{bvid}
POST   /api/videos/{bvid}/rescue
POST   /api/videos/{bvid}/download
DELETE /api/videos/{bvid}?files=true     # F-FAV-7：进入不再同步列表；files 删本地文件（实现待对齐）
GET    /api/sync-exclusions
DELETE /api/sync-exclusions/{aid}        # 移出不再同步列表
POST   /api/videos/{bvid}/danmaku/history
POST   /api/videos/{bvid}/comments/full
GET    /api/videos/{bvid}/stats/series?from=&to=
GET    /api/pages/{cid}/danmaku?from=&to=&format=json|xml|ass
GET    /api/pages/{cid}/subtitles
GET    /api/pages/{cid}/subtitles/{lang}.vtt
GET    /api/videos/{bvid}/comments?sort=hot|time&cursor=&root=
GET    /api/pages/{cid}/manifest.mpd?qn=
GET    /api/search?q=&type=danmaku|comment&bvid=&page=&page_size=
GET    /media/track/{track_id}           # Range；会话 / Bearer(us:read) / 签名 URL
GET    /media/export/{cid}.mp4?qn=
GET    /media/covers/{bvid}?w=           # w∈{160,320,640}
GET    /api/jobs?status=&priority=
POST   /api/jobs/{id}/retry
POST   /api/jobs/{id}/cancel
GET    /api/settings                     # 仅 RuntimeSettings 可覆盖键
PUT    /api/settings                     # 含 history_danmaku_enabled；磁盘阈值键待实现纳入 RuntimeSettings
GET    /api/logs?level=&since=
GET    /api/stats
GET    /api/stats/series?metrics=&from=&to=
GET    /api/health
GET    /metrics                          # 不鉴权（本机 Prometheus）
GET    /watch/{bvid}                     # 需管理会话；?cid= 选版本
GET    /userscript/bili-archive.user.js
```
- 静态前端目录由 `WEB_DIST_DIR`（环境变量）指定，缺省用镜像内建构建产物。

### 5.2 油猴脚本兼容接口（返回 B 站同结构，鉴权 `us:read`）
```
GET    /compat/lookup?bvid=
GET    /compat/playurl?bvid=&cid=&qn=&mode=proxy|direct
GET    /compat/view?bvid=
GET    /compat/dm/seg.so?oid=&segment_index=
GET    /compat/reply/main?oid=&mode=&pagination_str=
GET    /compat/reply/reply?oid=&root=&pn=&ps=
GET    /compat/subtitle/{cid}/{lang}.json
POST   /compat/enqueue?bvid=             # us:enqueue
```
- JSON 外层统一为 `{code, message, ttl, data}`；未收录时返回 404，脚本收到后透传。
- `oid` 语义随接口不同（`dm/seg.so` 为 cid、另带 `pid=aid`；`reply/*` 为 aid），兼容接口按 oid 同时匹配 aid 和 cid 解析视频。
- `baseUrl`：proxy 模式为占位地址（见 F-US-6），direct 模式为 `/media/track/{id}` 签名 URL。
- 字段类型跟 B 站，**不受**「aid/cid/dmid/rpid 一律字符串」约束。
- 无凭证 → HTTP **401**；有凭证但缺 scope → HTTP **403**。
- 本地无 `dolby`/`flac` 轨时对应字段为 `null`。

### 5.3 鉴权与 CORS
- 鉴权：后台使用会话；脚本使用 Bearer Token。
- 签名 URL：`/media/track/{track_id}?exp=&tid=&sig=HMAC(path|exp|token_id)`，默认有效期 6 小时；签发与校验均要求对应 Token 含 **`us:read`**；Token 撤销后对应签名 URL 一并失效。
- CORS：环境变量 `CORS_ORIGINS`（可配置，默认 `https://www.bilibili.com`），允许 `Range`、`Authorization` 请求头，暴露 `Content-Range`、`Accept-Ranges`、`Content-Length` 响应头；仅 direct 模式需要。
- `/metrics` **不鉴权**。

## 6. 部署
- 镜像：`ghcr.io/<owner>/bili-archive`，`linux/amd64` + `linux/arm64`，内置 ffmpeg/ffprobe；语义化版本标签 + `latest`；启动时自动迁移数据库；内置 healthcheck。

```yaml
services:
  bili-archive:
    image: ghcr.io/<owner>/bili-archive:1.0.0
    restart: unless-stopped
    ports:
      - "8686:8686"
    environment:
      - TZ=Asia/Shanghai
      - PUID=1000
      - PGID=1000
      - APP_SECRET_KEY=${APP_SECRET_KEY}
      - ADMIN_PASSWORD=${ADMIN_PASSWORD:-}
    volumes:
      - ./config:/config
      - ./data:/data
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://localhost:8686/api/health"]
      interval: 60s
```

| 环境变量 | 说明 | 默认 | 后台可覆盖 |
|---|---|---|---|
| `APP_SECRET_KEY` | 加密/签名主密钥；必填，缺失或为示例值时拒绝启动 | — | 否 |
| `ADMIN_PASSWORD` | 首次启动的管理员密码 | 随机生成并打印到日志 | 否 |
| `TZ` | 时区 | Asia/Shanghai | 否 |
| `PUID`/`PGID` | 运行用户/组 | 1000/1000 | 否 |
| `POLL_INTERVAL` | 收藏夹轮询间隔 | 30m | 是 |
| `DOWNLOAD_INTERVAL` | 两个视频开始下载的最小间隔 | 10m | 是 |
| `DOWNLOAD_CONCURRENCY` | 并发下载数 | 1 | 是 |
| `BANDWIDTH_LIMIT` | 下载带宽上限（**字节/秒**；支持 K/M/G 后缀，1024 进制） | 0（不限） | 是 |
| `QUIET_HOURS` | P1 静默时间窗 | 空 | 是 |
| `RATE_LIMIT_RPS` | API 令牌桶速率 | 0.5 | 是 |
| `PUBLIC_BASE_URL` | 生成签名 URL 用的外部地址 | 空 | 是 |
| `WEBHOOK_URL` | 告警 Webhook | 空 | 是 |
| `QUALITY_POLICY` / `CODEC_PREFERENCE` / `HDR` / `EXTRA_AUDIO` | 清晰度与编码策略 | 见 F-DL-3 | 是 |
| `HISTORY_DANMAKU_ENABLED` | 是否入队历史弹幕 P4 | true | 是 |
| `DISK_MIN_FREE_RATIO` / `DISK_MIN_FREE_BYTES` | 磁盘告警/暂停 P1 阈值（实现待对齐：当前代码为常量） | 0.10 / 50 GiB | 是 |
| `CORS_ORIGINS` | CORS 白名单 | `https://www.bilibili.com` | 否 |
| `COMPAT_DM_SEG_LIMIT` | compat 每段弹幕上限 | 3000 | 否 |
| `OPS_SNAPSHOT_INTERVAL` | 运维指标采样间隔 | 30m | 否（改后需重启） |
| `WEB_DIST_DIR` | 前端静态资源目录 | 镜像内建 | 否 |

- **仅上表标「是」的键**可由 `PUT /api/settings` 覆盖，后台设置优先于环境变量。分档刷新间隔（F-DM-4 / F-CM-4）不在可覆盖集合中。
- 容器以 root 启动，entrypoint 按 `PUID`/`PGID`（默认 1000）修正 `/config`、`/data` 属主后降权运行。
- 建议部署在家用网络：数据中心/VPS 出口 IP 可能被直接 412 拦截。首次启动先发少量探测请求，失败时在后台明确提示。

## 7. 非功能需求
| 类别 | 要求 |
|---|---|
| 安全 | 后台登录；Token 可撤销、带作用域；凭证加密；日志脱敏；非 root 运行；UGC 防 XSS |
| 性能 | 列表 P95 < 300 ms；弹幕 6 分钟窗口查询 < 200 ms；常驻内存 < 300 MB |
| 可观测 | 结构化日志按天滚动；指标：任务成功/失败、各优先级队列长度、按端点接口成功率、熔断次数、存储占用；Webhook 告警：凭证失效、熔断/需要验证、磁盘不足、连续失败、端点成功率骤降；运维曲线口径见 F-WEB-6 |
| 备份 | SQLite 每日在线备份，保留 7 份到 `/config/backups`；`rebuild-index` |
| 测试 | 接口契约测试（录制响应）；油猴脚本 Playwright 端到端测试，基线为本地 sim-page + mock-nas + `add_init_script` 注入（不依赖 B 站可达，GM API 用 shim）；compat 接口与 B 站真实响应的结构比对；需要真实网络的每日线上探针单独分组，结果分开报告 |
| 合规 | 仅限个人备份与学习，README 和首次启动时提示；不提供分享功能 |

## 8. 里程碑
| 阶段 | 范围 |
|---|---|
| M0 验证 | 已完成，报告见 `docs/M0-REPORT.md`；遗留项见第 9 节 |
| M1 MVP | 账号两种模式 + 指纹；收藏夹监控；F-JOB 全部；视频下载（含 F-DL-11/12）；弹幕分段抓取与刷新；一级评论快照；Web 列表/详情/播放/弹幕；后台；多架构镜像 |
| M1.5 | 楼中楼、元数据历史时间线、告警完善 |
| M2 油猴脚本 | F-US 全部；§5.2 兼容接口。开工前须在家用网络复测 A1/A2 和 Tampermonkey 注入时机（§9；按 M0 结论已开工，真机验收见 `docs/M2-ACCEPTANCE.md`） |
| M3 | 已完成主路径：历史弹幕回溯、评论全量（主楼）、弹幕/评论全文搜索、统计曲线；报告 `docs/M3-REPORT.md`。楼中楼全量展开等见 `docs/PRD-v1.3-CODE-GAPS.md` |

## 9. 待验证清单（M0 遗留）
- [ ] A1：真实播放器在 `__playinfo__` 为空时改走 playurl，且可异步等待 — 复测：家用网络
- [ ] A2：真实播放器拉分段的方式（XHR/fetch/Worker/PCDN/SW）能被 hook 拦截；能否关闭 Worker hook；CSP — 复测：家用网络
- [ ] Tampermonkey（Chrome MV3）/Violentmonkey（Firefox）真实注入时机、重启浏览器后是否仍注入、`postMessage` 传 ArrayBuffer 的稳定性 — 复测：家用网络 + 真实浏览器
- [ ] 真实播放器对改写后 playurl 的必需字段；非 DASH 回退 fMP4 能否播放；评论组件能否渲染组装出的 JSON — 复测：家用网络
- [ ] proxy 模式在真实局域网 NAS、高码率（HEVC/AV1/4K）下的吞吐 — 复测：家用网络
- [ ] 风控：`_uuid`、`dm_img_*` 的实际要求；24 小时全流程 -352/-412 出现率 — 复测：家用网络（M1 线上探针）
- [ ] MCDN/PCDN 域名特征 — 复测：家用网络，多视频多时段
- [ ] 错误码 → `remote_status` 映射全集；失效视频页的落地页路径与跳转方式（客户端/服务端） — 复测：家用网络 + 登录
- [ ] `/list/ml…` 页面结构与分 P 状态读取 — 复测：家用网络 + 登录
- [ ] 刷新 Cookie 时 NAS 独立会话不影响浏览器会话 — 复测：登录（小号）
- [ ] 登录后各档清晰度/编码/杜比/Hi-Res；新投稿高清晰度的出现时间（校准 F-DL-11） — 复测：登录

## 参考
- https://github.com/yutto-dev/yutto
- https://github.com/SocialSisterYi/bilibili-API-collect
- https://ffmpeg.org
- https://www.tampermonkey.net/documentation.php
- https://www.sqlite.org/fts5.html
