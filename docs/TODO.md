# TODO

当前实现见 [DESIGN](DESIGN.md)。以下条目包含代码可确认的问题、后续设计取舍、迁移验收及真实环境验证。待实测项需要补充复现证据，完成后应同步设计文档。

## 迁移验收

- [x] **T13：完成 Node 镜像验收并清理旧 Python 实现。**

  结果：CLI、Dockerfile 和测试工具已切换到 Node.js，旧 Python 源码、配置及已替代测试已移除，JSON、SQL、protobuf 等兼容样本保留。本机 `linux/arm64` 镜像构建与隔离容器验收通过。

  依据：[Dockerfile](../Dockerfile)、[cli.ts](../server/src/app/cli.ts)、[seed-demo.ts](../server/scripts/seed-demo.ts)、[e2e-server.ts](../server/scripts/e2e-server.ts)、[fixtures/legacy](../server/tests/fixtures/legacy)。

  已验证：容器使用临时数据卷并关闭外网，覆盖健康检查、API 与静态资源、PUID/PGID 与卷属主、ffmpeg/ffprobe、正常退出、旧库 `0011` → `0012` 升级、迁移前备份、WAL 在线备份与恢复启动、旧归档重建及媒体 Range。清理前已用 Python 验证 Node 更新后的数据库、密文和 Zstandard 归档可读，原归档文件字节未改写。

  范围：未操作真实数据，未验证 `linux/amd64` 镜像；真实 NAS、B 站和浏览器环境仍按 T09～T11 验收。

## 已确认的问题与缺口

- [ ] **T01：让后台任务运行状态可检查。**

  现状：`/api/health` 只执行数据库查询。默认 `createApp()` 不启动后台任务，此时 API 和健康检查可以正常响应，但队列不会被消费；生产 CLI 显式启用后台运行时。

  依据：[create-app.ts](../server/src/app/create-app.ts)、[cli.ts](../server/src/app/cli.ts)、[operations/health.ts](../server/src/modules/operations/health.ts)、[runtime/system.ts](../server/src/runtime/system.ts)。

  验收：能区分 API 存活、后台未启用和后台异常；通过生产入口启动后，可确认收藏夹轮询和任务消费在运行。

- [ ] **T02：消除首次弹幕抓取的重复工作，明确 P0 的职责。**

  现状：P0 弹幕任务与 P2 使用同一个全分段抓取方法；P0 不更新首次抓取完成时间，随后 P2 会再次抓取。P0 同时包含收藏夹同步、元数据和快照任务，界面统一显示「抢救」。

  依据：[runtime/handlers.ts](../server/src/runtime/handlers.ts)、[danmaku/service.ts](../server/src/modules/danmaku/service.ts)、[web/src/features/admin/model/jobs.ts](../web/src/features/admin/model/jobs.ts)。

  验收：明确快照与完整抓取的内容边界，一次初始归档不重复执行等价的完整弹幕请求；界面能说明任务内容、优先级和完成状态。视频下载完成、评论覆盖和历史回填完成应分别表达。

- [ ] **T03：使删除结果与实际文件、任务状态一致。**

  现状：视频目录清理失败会记录警告，但删除 API 的 `files_deleted` 仍直接返回请求参数，不能证明文件实际删除。视频删除只更新活跃任务的数据库状态，正在执行的任务依赖后续租约心跳停止。

  依据：[library/service.ts](../server/src/modules/library/service.ts) 的 `remove`、[library/repository.ts](../server/src/modules/library/repository.ts)、[runtime/worker.ts](../server/src/runtime/worker.ts)。

  验收：目录删除失败会返回可识别的结果；删除与正在运行的下载并发时，不会在删除完成后重新留下归档文件；默认保留文件、手动排除和解除排除的语义保持明确。

- [ ] **T04：明确默认评论的楼中楼覆盖范围。**

  现状：热门路径抓取主楼，不主动调用 `reply/reply`；原始响应中的预览内容不能替代完整的子回复查询。主动展开楼中楼只存在于 P4 全量路径，且限于回复最多的 50 个主楼、每个 10 条。

  依据：[comments/service.ts](../server/src/modules/comments/service.ts)、[comments/records.ts](../server/src/modules/comments/records.ts)、[compat/replies.ts](../server/src/modules/compat/replies.ts)。

  验收：确定默认策略是否展开子回复，并使抓取、Web 展示和兼容接口采用同一覆盖定义；未登录缺口、分页上限和已完成状态分别可见。

- [ ] **T05：补齐前后端响应契约。**

  现状：后端部分响应使用 `JsonObject`，Web 类型手工维护。视频详情的后端轨道 `codecid` 可返回 `null`，前端 `MediaTrack.codecid` 声明为 `number`；现有枚举契约与冻结响应测试不能代替完整字段契约。

  依据：[library/catalog-repository.ts](../server/src/modules/library/catalog-repository.ts)、[web/src/api/types.ts](../web/src/api/types.ts)、[web-contracts.test.ts](../server/tests/architecture/web-contracts.test.ts)。

  验收：公开响应的字段、空值和大整数表示有一致契约，先覆盖库页、播放页、任务及兼容接口实际使用的字段；选择类型生成方式前补齐服务端响应定义。

- [ ] **T06：补齐搜索结果的定位和视频范围筛选。**

  现状：搜索 API 支持 `bvid`，Web 搜索状态只有关键词、类型和页码；评论结果链接只跳到评论区标题，没有定位具体 `rpid`。

  依据：[search/routes.ts](../server/src/modules/search/routes.ts)、[web/src/features/search/SearchPage.tsx](../web/src/features/search/SearchPage.tsx)、[web/src/features/search/model/search.ts](../web/src/features/search/model/search.ts)。

  验收：可以限定当前视频搜索；评论结果能找到命中评论，即使它不在评论第一页。

- [ ] **T12：更新受影响的 lint 开发依赖链。**

  现状：`npm audit` 报告 `minimatch` 的 glob 匹配资源放大风险，涉及 ESLint、typescript-eslint 链上的 8 项中等级别告警。`npm audit --omit=dev` 未报告生产依赖漏洞；不能只升级 ESLint 就消除整条链的告警。

  依据：[web/package.json](../web/package.json)、[web/package-lock.json](../web/package-lock.json)、[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)。

  验收：使用兼容当前 Node.js、TypeScript 和 ESLint 的上游修复版本，审计不再报告该公告；重新运行 lint、单元测试、类型检查和构建。不用强制降级或跨主版本覆盖代替兼容性验证。

## 设计边界

- [ ] **T07：继续整理油猴脚本运行环境之间的依赖边界。**

  现状：Node 后端已分离路由、服务、仓储及跨模块任务编排，并有架构测试约束。油猴脚本的 `page` 仍从 `sandbox` 引入协议类型，`worker` 从 `page/net` 复用网络 hook。

  依据：[dependencies.test.ts](../server/tests/architecture/dependencies.test.ts)、[runtime/handlers.ts](../server/src/runtime/handlers.ts)、[page/index.ts](../userscript/src/page/index.ts)、[worker/index.ts](../userscript/src/worker/index.ts)。

  验收：共享脚本协议有稳定位置，跨环境消息不传递 NAS Token；现有导入边界和兼容接口测试继续成立。

- [x] **T08：确定部署并发模型与数据迁移方案。**

  决定：继续单实例、单服务进程，保留旧表结构、12 个迁移版本、归档布局与凭证格式。Worker 启动时回收所有 `running` 任务，API 限流和执行名额按进程维护。`/data` 能重建内容索引，但控制状态依赖 SQLite，凭证还依赖原密钥。

  依据：[runtime/worker.ts](../server/src/runtime/worker.ts)、[jobs/queue.ts](../server/src/jobs/queue.ts)、[rebuild/service.ts](../server/src/modules/rebuild/service.ts)、[crypto/credentials.ts](../server/src/infrastructure/crypto/credentials.ts)、[tests/integration](../server/tests/integration)。

  后续若改变并发模型，任务租约、去重和请求限流需统一协调。隔离兼容样本已纳入自动化测试，容器切换与清理仍按 T13 验收。

## 待实测

- [ ] **T09：建立真实 NAS 上的运行问题复现记录。**

  现状：仓库包含 HTTP fixtures、种子数据和隔离后端测试。React 前端的浏览器交互及真实 NAS 运行仍需实测；lint、API 测试和编译检查不覆盖实际媒体播放。当前待解决的实际运行问题还需要落实到具体环境、操作和日志，才能判断属于部署、B 站接口、任务调度还是播放问题。

  依据：[server/tests](../server/tests)、[web/playwright.config.ts](../web/playwright.config.ts)、[docker-compose.yml](../docker-compose.yml)。

  验收：记录部署架构、Node.js 或镜像版本、有效配置、失败步骤和脱敏日志；在家用网络完成登录、收藏夹同步、归档、NAS 播放和服务重启后的任务恢复。Cookie 刷新、权限受限内容及风控后的恢复分别留下可复现记录。

- [ ] **T10：验证油猴脚本在真实页面与默认浏览器策略下的行为。**

  现状：常规 E2E 使用模拟页面，direct 项目关闭了 `LocalNetworkAccessChecks`；独立 Tampermonkey 测试需要扩展和图形环境。规则文件仍将失效页跳转标记为未做真实页面验证。

  依据：[userscript/playwright.config.ts](../userscript/playwright.config.ts)、[userscript/playwright.tm.config.ts](../userscript/playwright.tm.config.ts)、[userscript/src/shared/rules.ts](../userscript/src/shared/rules.ts)、[userscript/e2e-tm](../userscript/e2e-tm)。

  验收：在真实 B 站视频页、列表页和失效页，检查注入时机、浏览器重启、CSP、XHR/fetch/Worker 媒体请求、评论和字幕。分别记录 proxy 和 direct 模式在默认浏览器安全策略下的结果，并验证 NAS 不可达、未归档及接管关闭时的原站行为。

- [ ] **T11：用真实媒体和接口样本确认下载策略。**

  现状：高清补档只有在当前 `accept_quality` 已出现更高未下载档位时才安排后续探测；如果高清档位稍后才出现，现有触发条件可能无法覆盖。原始编码、非 DASH 拆轨和局域网代拉的效果也需要实际媒体验证。

  依据：[download/service.ts](../server/src/modules/download/service.ts)、[download/selection.ts](../server/src/modules/download/selection.ts)、[jobs/policy.ts](../server/src/jobs/policy.ts)、[library/repository.ts](../server/src/modules/library/repository.ts)、[userscript/src/sandbox/media.ts](../userscript/src/sandbox/media.ts)。

  验收：采集新投稿从低清到高清的接口变化，确定是否需要调整补档触发条件；验证多 P、非 DASH、HEVC/AV1 和高码率媒体的归档、拖动及 proxy 播放。异常状态映射应有真实响应样本支持，无法识别的错误不能直接当作视频已删除。
