发现 10 处问题，按开发影响从大到小排列。文件未改动。

1. **P1"串行"与"并发上限"矛盾**（F-JOB-3，L50；§6 `DOWNLOAD_CONCURRENCY`，L249）
   既说 P1 串行，又允许把并发上限调大。
   修正：改为"P1 默认串行（`DOWNLOAD_CONCURRENCY` 默认 1，可调大）"。或者删掉并发上限这一项。

2. **`user:` 与 PUID/PGID 降权冲突**（§6 compose L227，L257）
   compose 用 `user:` 直接以非 root 启动，entrypoint 就没有 root 权限可降，PUID/PGID 无法生效。
   修正：二选一。要么只保留 `user:`，删掉 PUID/PGID；要么去掉 `user:`，由 entrypoint 按 PUID/PGID 降权。

3. **小号模式 `target_mid` 必填与"直接填 media_id"冲突，且没有存储字段**（F-AUTH-8 L33；API `PUT /api/bili/mode` L193；`account` 表 L120）
   F-AUTH-8 允许不给 mid、直接填 `media_id`，但 API 写的是"需提供 target_mid"。`account` 表里也没有 `target_mid` 字段。
   修正：API 改为"target_mid 可选"，并在 `account` 表加 `target_mid`。

4. **列表 API 缺少 F-WEB-1 要求的筛选参数**（F-WEB-1 L94；`GET /api/videos` L199）
   F-WEB-1 要求按时间、时长、清晰度/编码筛选，API 没有对应参数，`sort` 的取值也没定义。
   修正：补上 `qn=&codec=&duration_min=&duration_max=&from=&to=` 等参数，并列出 `sort` 的枚举值。

5. **弹幕导出 ASS 没有接口**（F-DM-5 L79；L204）
   修正：把 `format=json|xml` 改为 `format=json|xml|ass`。

6. **后台功能缺少对应 API**（F-WEB-6 L99，L256；§5）
   这些功能都没有接口：任务取消、Token 列表、系统设置读写（"后台设置优先"需要它）、日志查看、存储统计、端点成功率。
   修正：至少补上以下接口，统计类可以并入 `/api/stats` 或 `/api/bili/status`：
   - `POST /api/jobs/{id}/cancel`
   - `GET /api/tokens`
   - `GET/PUT /api/settings`
   - `GET /api/logs`
   - `GET /api/stats`

7. **弹幕归档文件名有两处问题**（§3.2 L147）
   - `{fetched_at}.{seg|xml|history}.pb.zst` 会让 XML 文件也带 `.pb` 后缀。
   - 分段抓取时多个段共用同一个 `fetched_at`，文件名会冲突。

   修正：改为 `{fetched_at}.seg{n}.pb.zst`、`{fetched_at}.history.{date}.pb.zst`、`{fetched_at}.xml.zst`。

8. **`favorite_item.folder_id` 和 `favorite_folder` 的主键名不一致**（L121–122）
   `favorite_folder` 的主键叫 `media_id`，`favorite_item` 里对应的字段却叫 `folder_id`。
   修正：统一改名为 `media_id`，或注明 `folder_id` 是指向 `favorite_folder.media_id` 的外键。

9. **元数据和 `remote_status` 的复查周期没有定义**（`refresh_schedule.target_type` 含 `meta`，L130；F-DL-12、F-FAV-5）
   弹幕和评论都有刷新间隔（F-DM-4、F-CM-4），但元数据刷新和失效检测的周期没写。开发无法实现换源检测和失效检测。
   修正：在 F-FAV-5 或 F-DL-12 里补一句 meta 刷新间隔，例如"同 F-DM-4"。

10. **插件能识别 av 号，但 lookup 只收 bvid**（F-EXT-3 L108；`GET /api/ext/lookup?bvid=` L208）
    修正：要么 lookup 增加 `aid=` 参数，要么在 F-EXT-3 注明由插件在本地把 av 号转成 BV 号。
