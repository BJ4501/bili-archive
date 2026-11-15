# TODO

当前实现见 [DESIGN](DESIGN.md)。以下条目包含代码可确认的问题、重构前需要明确的取舍，以及需要真实环境验证的行为。待实测项需要补充复现证据，完成后应同步设计文档。

## 已确认的问题与缺口

- [ ] **T01：让后台任务运行状态可检查。**

  现状：`/api/health` 只执行数据库查询。默认 `create_app()` 使用 `NullScheduler`，此时 API 和健康检查可以正常响应，但队列不会被消费；生产 CLI 会显式启用完整调度器。

  依据：[app.py](../server/src/bili_archive/app.py)、[__main__.py](../server/src/bili_archive/__main__.py)、[api/health.py](../server/src/bili_archive/api/health.py)、[runtime/system.py](../server/src/bili_archive/runtime/system.py)。

  验收：能区分 API 存活、后台未启用和后台异常；通过生产入口启动后，可确认收藏夹轮询和任务消费在运行。

- [ ] **T02：消除首次弹幕抓取的重复工作，明确 P0 的职责。**

  现状：P0 弹幕任务与 P2 使用同一个全分段抓取方法；P0 不更新首次抓取完成时间，随后 P2 会再次抓取。P0 同时包含收藏夹同步、元数据和快照任务，界面统一显示「抢救」。

  依据：[runtime/handlers.py](../server/src/bili_archive/runtime/handlers.py) 的 `snapshot_requests`、`danmaku`、`_mark_refreshed`，[danmaku/service.py](../server/src/bili_archive/danmaku/service.py)、[web/src/features/admin/model/jobs.ts](../web/src/features/admin/model/jobs.ts)。

  验收：明确快照与完整抓取的内容边界，一次初始归档不重复执行等价的完整弹幕请求；界面能说明任务内容、优先级和完成状态。视频下载完成、评论覆盖和历史回填完成应分别表达。

- [ ] **T03：使删除结果与实际文件、任务状态一致。**

  现状：`delete_video_files()` 使用 `shutil.rmtree(..., ignore_errors=True)`；删除 API 的 `files_deleted` 直接返回请求参数，不能证明文件实际删除。视频删除只更新活跃任务的数据库状态，正在执行的任务依赖后续租约心跳停止。

  依据：[archive/removal.py](../server/src/bili_archive/archive/removal.py)、[api/videos.py](../server/src/bili_archive/api/videos.py) 的 `remove`、[runtime/worker.py](../server/src/bili_archive/runtime/worker.py) 的 `_heartbeat`。

  验收：目录删除失败会返回可识别的结果；删除与正在运行的下载并发时，不会在删除完成后重新留下归档文件；默认保留文件、手动排除和解除排除的语义保持明确。

- [ ] **T04：明确默认评论的楼中楼覆盖范围。**

  现状：热门路径抓取主楼，不主动调用 `reply/reply`；原始响应中的预览内容不能替代完整的子回复查询。主动展开楼中楼只存在于 P4 全量路径，且限于回复最多的 50 个主楼、每个 10 条。

  依据：[comments/service.py](../server/src/bili_archive/comments/service.py) 的 `fetch`、`collect_replies`、`fetch_full`、`_nested_slice`，[compat/replies.py](../server/src/bili_archive/compat/replies.py)。

  验收：确定默认策略是否展开子回复，并使抓取、Web 展示和兼容接口采用同一覆盖定义；未登录缺口、分页上限和已完成状态分别可见。

- [ ] **T05：补齐前后端响应契约。**

  现状：后端部分响应是 `dict[str, Any]`，Web 类型手工维护。视频详情的后端 `Track.codecid` 允许 `null`，前端 `MediaTrack.codecid` 声明为 `number`；现有枚举契约测试不覆盖这类字段差异。

  依据：[api/videos.py](../server/src/bili_archive/api/videos.py)、[web/src/api/types.ts](../web/src/api/types.ts)、[test_ts_enum_contract.py](../server/tests/test_ts_enum_contract.py)。

  验收：公开响应的字段、空值和大整数表示有一致契约，先覆盖库页、播放页、任务及兼容接口实际使用的字段；选择类型生成方式前补齐服务端响应定义。

- [ ] **T06：补齐搜索结果的定位和视频范围筛选。**

  现状：搜索 API 支持 `bvid`，Web 搜索状态只有关键词、类型和页码；评论结果链接只跳到评论区标题，没有定位具体 `rpid`。

  依据：[api/search.py](../server/src/bili_archive/api/search.py)、[web/src/features/search/SearchPage.tsx](../web/src/features/search/SearchPage.tsx)、[web/src/features/search/model/search.ts](../web/src/features/search/model/search.ts)。

  验收：可以限定当前视频搜索；评论结果能找到命中评论，即使它不在评论第一页。

- [ ] **T12：更新受影响的 lint 开发依赖链。**

  现状：`npm audit` 报告 `minimatch` 的 glob 匹配资源放大风险，涉及 ESLint、typescript-eslint 链上的 8 项中等级别告警。`npm audit --omit=dev` 未报告生产依赖漏洞；不能只升级 ESLint 就消除整条链的告警。

  依据：[web/package.json](../web/package.json)、[web/package-lock.json](../web/package-lock.json)、[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)。

  验收：使用兼容当前 Node.js、TypeScript 和 ESLint 的上游修复版本，审计不再报告该公告；重新运行 lint、单元测试、类型检查和构建。不用强制降级或跨主版本覆盖代替兼容性验证。

## 重构前需要确定的边界

- [ ] **T07：确定后端业务入口和脚本运行环境之间的依赖边界。**

  现状：`api/compat.py`、`api/folders.py` 等路由仍直接查询数据库，部分业务编排集中在 `runtime/handlers.py`；油猴脚本的 `page` 从 `sandbox` 引入协议类型，`worker` 从 `page/net` 复用网络 hook。

  依据：[api/compat.py](../server/src/bili_archive/api/compat.py)、[api/folders.py](../server/src/bili_archive/api/folders.py)、[runtime/handlers.py](../server/src/bili_archive/runtime/handlers.py)、[page/index.ts](../userscript/src/page/index.ts)、[worker/index.ts](../userscript/src/worker/index.ts)。

  验收：明确查询、业务流程、任务编排和 HTTP 协议的归属；共享脚本协议有稳定位置，跨环境消息不传递 NAS Token；现有导入边界和兼容接口测试继续成立。

- [ ] **T08：确定部署并发模型与数据迁移方案。**

  现状：Worker 启动时回收所有 `running` 任务，API 限流和执行名额按进程维护。`/data` 能重建内容索引，但账号、收藏关系、排除列表等控制状态依赖 SQLite；凭证还依赖原密钥。

  依据：[runtime/worker.py](../server/src/bili_archive/runtime/worker.py) 的 `start`、[jobs/queue.py](../server/src/bili_archive/jobs/queue.py) 的 `reclaim_expired`、[usecases/rebuild.py](../server/src/bili_archive/usecases/rebuild.py)、[crypto.py](../server/src/bili_archive/crypto.py)。

  验收：明确是否继续保持单实例、单进程；若改变并发模型，任务租约、去重和请求限流仍有统一约束。修改数据模型或文件布局前，在隔离副本中验证旧数据库迁移、备份恢复和内容重建，保留排除列表及权限状态。

## 待实测

- [ ] **T09：建立真实 NAS 上的运行问题复现记录。**

  现状：仓库包含 HTTP fixtures、种子数据和隔离后端测试。React 前端的浏览器交互及真实 NAS 运行仍需实测；lint、API 测试和编译检查不覆盖实际媒体播放。当前待解决的实际运行问题还需要落实到具体环境、操作和日志，才能判断属于部署、B 站接口、任务调度还是播放问题。

  依据：[server/tests](../server/tests)、[web/playwright.config.ts](../web/playwright.config.ts)、[docker-compose.yml](../docker-compose.yml)。

  验收：记录部署架构、Python/Node 或镜像版本、有效配置、失败步骤和脱敏日志；在家用网络完成登录、收藏夹同步、归档、NAS 播放和服务重启后的任务恢复。Cookie 刷新、权限受限内容及风控后的恢复分别留下可复现记录。

- [ ] **T10：验证油猴脚本在真实页面与默认浏览器策略下的行为。**

  现状：常规 E2E 使用模拟页面，direct 项目关闭了 `LocalNetworkAccessChecks`；独立 Tampermonkey 测试需要扩展和图形环境。规则文件仍将失效页跳转标记为未做真实页面验证。

  依据：[userscript/playwright.config.ts](../userscript/playwright.config.ts)、[userscript/playwright.tm.config.ts](../userscript/playwright.tm.config.ts)、[userscript/src/shared/rules.ts](../userscript/src/shared/rules.ts)、[userscript/e2e-tm](../userscript/e2e-tm)。

  验收：在真实 B 站视频页、列表页和失效页，检查注入时机、浏览器重启、CSP、XHR/fetch/Worker 媒体请求、评论和字幕。分别记录 proxy 和 direct 模式在默认浏览器安全策略下的结果，并验证 NAS 不可达、未归档及接管关闭时的原站行为。

- [ ] **T11：用真实媒体和接口样本确认下载策略。**

  现状：高清补档只有在当前 `accept_quality` 已出现更高未下载档位时才安排后续探测；如果高清档位稍后才出现，现有触发条件可能无法覆盖。原始编码、非 DASH 拆轨和局域网代拉的效果也需要实际媒体验证。

  依据：[download/service.py](../server/src/bili_archive/download/service.py)、[download/select.py](../server/src/bili_archive/download/select.py)、[jobs/policy.py](../server/src/bili_archive/jobs/policy.py)、[archive/status.py](../server/src/bili_archive/archive/status.py)、[userscript/src/sandbox/media.ts](../userscript/src/sandbox/media.ts)。

  验收：采集新投稿从低清到高清的接口变化，确定是否需要调整补档触发条件；验证多 P、非 DASH、HEVC/AV1 和高码率媒体的归档、拖动及 proxy 播放。异常状态映射应有真实响应样本支持，无法识别的错误不能直接当作视频已删除。
