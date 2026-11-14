# 架构审查报告（只读）

- **审查范围 / HEAD**：`4a2470b`（master，工作区干净）。覆盖 `server/src/bili_archive/`（不含 `migrations/versions/*`，共约 100 个模块、15k 行）、`web/src`（67 个非测试 ts/vue）、`userscript/src`（44 个 ts）、`server/tests`（64 个文件）。
- **方法**：
  1. Python：用 `ast` 写脚本解析全部 `import` / `from … import`，区分顶层导入、函数内懒导入和 `TYPE_CHECKING` 导入；按模块、按包各画一张有向图，用 Tarjan 算法求 SCC（强连通分量，即环）。另外补上「导入子模块会先执行包的 `__init__`」带来的隐式边（`jobs/`、`bili/`、`db/`、`compat/` 的 `__init__` 都会主动导入子模块），再求一次 SCC。
  2. 运行时：用 `server/.venv` 的解释器，每个模块各开一个全新进程 `python -c "import <mod>"`。
  3. 反事实验证：在包图上模拟「把某几个模块移出所在包」，看包级环会不会消失，借此找出造成环的最少几条边。
  4. TS：用正则扫 `import … from` / `import()`，解析相对路径与 `@/`，按目录分层统计并求 SCC。
  5. 注释：用 AST 统计各包的模块 `__doc__`，以及公共类/函数 docstring 的覆盖率；`grep` 统计 `#` 注释和 TS/Vue 注释；核对代码中引用的 F-ID 和 § 章节在 [PRD.md](prd/PRD.md) 里是否存在。
  6. 脚本放在仓库外的 `/tmp/archrev/`；没有修改任何业务代码或测试。

## 1. 总览

**一句话结论**：模块级导入是一张干净的 DAG（无环，运行时导入全部通过）；但包级有一个 9 个包组成的大环。根因是 `jobs/` 和 `archive/` 两个包都把「底层原语」和「高层编排」放在了一起。另外，API 层直接写 SQL、直接读 `app.state`，有越层现象。

**整体健康度：良好偏上（B+）**
- 优点：单个文件都不大（最大的 `comments/service.py` 552 行），没有上帝模块；全仓库零懒导入、零 `TYPE_CHECKING`，说明模块依赖本来就是单向的；userscript 按安全上下文分层，注释清楚。
- 主要债务：包边界和真实分层对不上，而且没有任何工具守护分层；`db/` 中关于并发与事务的不变量没有写成文字；web 前端几乎没有注释。

## 2. 当前分层图

### 2.1 顶层三棵树

```mermaid
flowchart LR
  subgraph web[web/ Vue SPA]
  end
  subgraph us[userscript/ 单文件 .user.js]
  end
  subgraph server[server/ FastAPI 单进程]
  end
  web -- "HTTP /api/* (Cookie 会话)\n类型手写: web/src/api/types.ts" --> server
  us -- "GM_xmlhttpRequest + Bearer us:*\nB 站同构 JSON (PRD §5.2)\n校验: userscript/src/shared/compat.ts" --> server
  server -- "静态托管 web/dist (bili_archive/web.py)\n/api/userscript 下发脚本 (api/userscript.py)" --> web
```

- 三棵树之间**没有共享代码，也没有共享类型**，只通过 HTTP 交互；契约靠各自手写。服务端返回值大多是 `dict[str, Any]`：`api/*.py` 中出现 51 处；只有 `api/bili.py`、`tokens.py`、`auth.py`、`pages.py`、`folders.py` 这 5 个文件用了 `BaseModel`/`response_model`。B 站同构接口由 `server/tests/contract.py` 做键集合对比，管理接口则没有对应的契约测试。

### 2.2 server 包的实际分层（由 import 图得出，箭头 = 依赖）

```mermaid
flowchart TD
  L0["L0 组合根\n__main__ · app · scheduler.py · services.py(AppServices) · web.py"]
  L1["L1 HTTP\napi/* (18 模块)"]
  L2a["L2 作业编排\njobs.{system,handlers,worker,scheduler,history,full_comments,manual}"]
  L2b["L2 领域服务（根目录散落）\naccounts · alerts · metrics · ops_series · search · admin · tokens · backup"]
  L3["L3 领域\narchive.* · download.* · comments.* · danmaku.* · compat.*"]
  L4["L4 作业原语\njobs.{clock,types,queue,registry,policy,schedules,ordering,gates,outcomes}"]
  L5["L5 外部适配\nbili.*  (client/ratelimit/circuit/wbi/...)"]
  L6["L6 持久化/基础设施\ndb.* · settings_store · config · crypto · logredact · logs · migrate"]
  L0-->L1-->L2a-->L3-->L4-->L6
  L1-->L3
  L1-->L4
  L1-.->|"api.* 直接导入 db.models (7 模块)"|L6
  L2a-->L2b
  L2b-->L4
  L3-->L5-->L6
  L5-.->|"bili.* → db.enums.Priority (7 模块)"|L6
  L3-.->|"archive.rebuild → comments/danmaku/download\narchive.covers → download.tools"|L3
  L2b-.->|"metrics/alerts/services → jobs.gates / jobs.outcomes"|L4
```

按模块看分层是自洽的。问题在于**包**的划分：`jobs/` 横跨 L2a 和 L4，`archive/` 同时包含 L3 的底层（`storage`）和 L3 的编排（`rebuild`）。所以按包画图就会出现环（见 §3）。

### 2.3 web/src

```
main.ts → router.ts → views/* → components/* → lib/* → api/*
                         views/AdminLayout.vue → router.ts (ADMIN_SECTIONS)   ← 唯一的环
```
- 实测依赖计数：`views→components` 36、`views→lib` 38、`views→api` 13、`components→api` 18、`components→lib` 36、`lib→api` 9。
- `lib→api` 的 9 处里有 8 处是 `import type`；唯一的运行时依赖是 `lib/resource.ts:2` 导入的 `ApiError`，可以接受。
- `components` 会直接调 API（如 `components/watch/VideoActions.vue:4`、`components/player/DanmakuLayer.vue:3`），说明不是严格的「容器组件 / 展示组件」分离。对这个体量的项目可以接受，只是需要知道它存在。
- 类型分散在两处：大多数在 `api/types.ts`，但 `OpsSeries`、`DiskStat`、`JobStatus` 定义在 `api/admin.ts`（被 `lib/opsCharts.ts:1`、`lib/admin.ts:1` 引用）。

### 2.4 userscript/src

```
sandbox (GM 特权, 持 Token) ──内联注入字符串──▶ page (页面上下文, 无 GM) ──嵌入字符串──▶ worker
    └──────────▶ shared ◀──────────┘                                  │
                                           worker/index.ts:6 → page/net ┘
```
- 构建（`userscript/build.mjs:53-62`）把 worker 和 page 分别打包成字符串，嵌入 sandbox，**物理上是三个隔离的 bundle**。
- 实测依赖计数：`page→shared` 21、`sandbox→shared` 16、`worker→shared` 2、`page→sandbox` 6、`worker→page` 1。
- `page→sandbox` 的 6 处**全是 `import type`**（`page/index.ts:5-6`、`page/archive.ts:9-10`、`page/playurl.ts:8-9`），编译后会被擦除，不会把特权代码带进页面 bundle；但方向反了，这些类型应该放在 `shared/`。
- `worker→page/net` 是运行时导入。这是刻意的设计：`page/net.ts:4` 写着「Written against `globalThis` so the worker hook can reuse it」。

## 3. 循环依赖

| 维度 | 结果 | 说明 |
|---|---|---|
| Python 模块级（仅顶层导入） | **无环** | Tarjan SCC 结果为空 |
| Python 模块级（含 `__init__` 隐式边） | **无环** | `jobs/__init__` 依赖 clock/queue/registry/types，`bili/__init__` 依赖 client/credential/errors/fingerprint，这些都不会反向导入领域包 |
| Python 懒导入 / `TYPE_CHECKING` | **0 处** | 全仓库没有函数内 import，也没有 `TYPE_CHECKING` 块 |
| 运行时 | **全部通过** | 每个模块单独进程导入；唯一失败的是 `migrations/env.py`（必须在 Alembic 环境下运行，属于预期） |
| **Python 包级** | **有 1 个 SCC，9 个节点** | `{jobs, archive, download, comments, danmaku, services, alerts, metrics, ops_series}` |
| web | **1 个环** | `views/AdminLayout.vue:2 → router.ts`，而 `router.ts:26` 通过 `import('./views/AdminLayout.vue')` 动态导入回来 |
| userscript | **无环** | — |

### 3.1 包级环的具体边（全部是顶层导入）

**环 A：jobs ⇄ 领域**（根因：`jobs/` 混放了原语和编排）
- 向下：`jobs.handlers → archive.{exclusions,folders,metadata,storage}`、`comments.service`、`danmaku.service`、`download.{fetcher,service}`；`jobs.system → archive.storage`、`download.export`；`jobs.full_comments → comments.service`；`jobs.history → archive.exclusions`
- 向上（反向）：`archive.folders:21-24 → jobs.{clock,ordering,queue,types}`；`archive.exclusions:15-17 → jobs.{ordering,queue,types}`；`archive.metadata:31-33 → jobs.{clock,policy,schedules}`；`archive.rebuild:35 → jobs.policy`；`archive.removal:23 → jobs.types`；`download.service:28-29 → jobs.{clock,schedules}`；`comments.service:29 → jobs.clock`；`danmaku.service:31 → jobs.clock`

**环 B：jobs ⇄ 根目录服务**
- `jobs.system:12,17,18 → alerts`、`ops_series`、`services`
- `services:12-13 → jobs.{gates,outcomes}`；`alerts:19 → jobs.gates`；`metrics:16-17 → jobs.{gates,outcomes}`；`ops_series:17 → metrics`

**环 C：archive ⇄ download / comments / danmaku**（根因：`archive/` 混放了存储原语和重建编排）
- `archive.rebuild:21-34 → comments.service`、`danmaku.{service,records}`、`download.streams`；`archive.covers:10 → download.tools`
- 反向：`download.{service,export,subtitles} → archive.{storage,metadata}`；`comments.{service,query} → archive.storage`；`danmaku.{service,history_archive} → archive.storage`
- 附带一条：`comments.service:25 → danmaku.service.Budget`（只为复用一个 dataclass，单向边，不构成环）

**反事实验证**：只要把 `jobs.{handlers,system,worker,scheduler,full_comments,history,manual}`、`archive.rebuild`、`archive.covers` 这 9 个模块移出原包，包级图就**完全无环**。只拆 `jobs`，会剩下 `{archive, comments, danmaku, download}` 这个环。

### 3.2 严重度
- **运行时炸：无。** 模块级是 DAG，导入顺序无关。
- **静态 / 维护性：中。** 包边界不再能代表分层，所以无法给包加 import-linter 的 layers 约束；以后新增一条看似合理的边（例如 `jobs.clock` 反过来导入某个领域模块）就可能变成真正的运行时环，而现在没有任何机制能发现。
- **web 的环：低。** 一边是动态 `import()`，另一边只取一个常量，运行时没问题。

## 4. 注释覆盖

### 4.1 量化（server，公共 = 名称不以 `_` 开头）

| 包 | 模块数 | 有模块 doc | 公共定义 | 有 docstring |
|---|---|---|---|---|
| 根目录 | 20 | 8 | 140 | 20% |
| api | 18 | 13 | 92 | 31% |
| archive | 9 | 9 | 95 | 12% |
| bili | 16 | 6 | 129 | 21% |
| comments | 2 | 2 | 30 | 30% |
| compat | 8 | 8 | 35 | 22% |
| danmaku | 5 | 5 | 37 | 24% |
| **db** | 6 | **1** | 44 | **6%** |
| download | 9 | 9 | 115 | 20% |
| jobs | 17 | 14 | 147 | 30% |

- 行内 `#` 注释在整个 server 只有 3 处（`jobs/policy.py:30`、`archive/status.py:17`、`bili/dm.py:25`）。项目风格是只写 docstring、不写行内注释，这个选择本身没问题，但这样一来 docstring 就成了说明不变量的唯一位置。
- userscript 有 37/44 个文件带注释；**web 只有 3/67**（`TopBar.vue:15`、`lib/settingsForm.ts:144`、`lib/danmaku/settings.ts:67`）。

### 4.2 写得好的地方（可作为范例）
- `jobs/queue.py`：模块 doc 写明「dedup, priority, leases, retry backoff」；`enqueue` 写清了相同去重键时如何合并优先级、运行时间和 payload；`defer` 写明「不消耗重试次数」；`reclaim_expired` 写明崩溃恢复时的计数语义。
- `bili/ratelimit.py:41` 的 `RateLimiter`：写明按优先级服务等待者，以及 quota 不会阻塞其他优先级；`bili/circuit.py:33` 写明风控退避公式；`bili/client.py:97` 写明哪些请求走令牌桶、哪些（CDN）绕过。
- `archive/rebuild.py:1-3`：写明幂等 upsert，以及哪些数据不在 `/data` 中。`comments/service.py:1-5` 写清了热门、全量和分片预算策略。
- userscript 入口和安全边界写得清楚：`sandbox/index.ts:1`（持有 GM 与 Token）、`page/index.ts:1`（无 GM）、`shared/bridge.ts:1-3`（命名空间、随机 channel、只读白名单）、`sandbox/nas.ts:1-2`（Token 只在这里附加）、`page/net.ts:1-4`（三种结果的语义）。
- 引用都能对上：代码中出现的 62 个 F-ID **全部**存在于 [PRD.md](prd/PRD.md) v1.3；所有 § 引用都对应 PRD 的章节标题（`download/select.py:127` 的 `M0 §3.4` 已注明出自 M0 报告）。全仓库没有 TODO、FIXME 或 HACK。

### 4.3 缺口（按重要度）
1. **`db/engine.py` 的并发模型完全没有文字说明。** `Database.write()` 用 `BEGIN IMMEDIATE`（`db/engine.py:65`）做全局写串行化，而 `JobQueue.claim`（`jobs/queue.py:91`，**没有 docstring**）先 SELECT 再 UPDATE 来抢任务，它的排他性**完全靠**这个 IMMEDIATE 事务。去重的最终保证是部分唯一索引 `uq_job_active_dedup_key`（`db/models.py:276-280`），`enqueue_in` 里的查询只是快速路径。这三点是这个系统最关键的不变量，代码里一处都没写。
2. **`db/` 包整体：** `models.py`（355 行）、`enums.py`、`types.py`、`engine.py` 都没有模块 doc。`Priority` 的 0–4 各自代表什么、谁消费它，只能去读 `bili/ratelimit` 和 `jobs` 的代码才知道。
3. **组合根和容器没有文档：** `services.py`（`AppServices` 里哪些是单例、生命周期由谁管）、`scheduler.py`（和 `jobs/scheduler.py` 重名，没有说明两者区别）、`app.py` 的 `create_app`（77 行）和 `lifespan`（32 行）都没有 docstring。
4. **`bili/` 有 10 个模块没有模块 doc**，包括 `client.py`、`circuit.py`、`ratelimit.py`、`wbi.py`、`fingerprint.py`、`credential.py`、`auth.py`；类上的 doc 写得不错，但模块层面的定位要靠读者自己推断。另外 `RateLimiter.acquire(priority: int = 3)`（`bili/ratelimit.py:88`）用了魔法数字，没有说明 3 就是 `Priority.REFRESH`。
5. **较长的公共函数没有 docstring：** `archive/catalog.py:246 video_detail`（103 行）、`metrics.py:97 metric_families`（47 行）、`compat/playurl.py:123 playurl_data`（47 行）、`comments/query.py:84 list_comments`（37 行）、`jobs/scheduler.py:95 poll_folders`（35 行）、`danmaku/export.py:126 to_ass`（34 行）、`accounts.py:265 status`（32 行）。
6. **web：** `components/player/VideoPlayer.vue`（323 行，dash.js 的创建、销毁、事件和 watch）、`components/player/DanmakuLayer.vue`（212 行）、`lib/settingsForm.ts`（266 行，表单与 RuntimeSettings 的映射）、`lib/danmaku/feed.ts`（`WINDOW_SECONDS`/`RETRY_MS` 的窗口语义）、`api/client.ts`（401 跳转的 handler 协议）都**零注释**，入口 `main.ts` 和 `router.ts` 也没有。

### 4.4 过度或过时
- 没有发现过度注释，也没有发现过时注释。
- 有一处可能造成误读：`P4` 在 docstring 中指优先级 `Priority.BACKFILL = 4`（`jobs/history.py:1`、`api/folders.py:93`、`comments/service.py:3`），而 PRD §8 用 M0–M3 表示里程碑。两者没有字面冲突，但新读者可能把 P4 当成阶段编号。建议统一写成 `Priority.BACKFILL`。

## 5. 问题清单（按优先级）

### P0
**无。** 模块级无环，所有模块都能单独导入，也没有发现会导致运行时错误的结构问题。

### P1

**P1-1 `jobs/` 包同时装着原语和编排，形成包级大环**
- 现象：领域包反向依赖 `jobs.clock/types/queue/policy/schedules/ordering`；编排模块 `jobs.handlers/system` 又依赖全部领域包，以及根目录的 `services`、`alerts`、`ops_series`。
- 依据：见 §3.1 环 A 和环 B；`jobs/__init__.py` 会主动导入 `queue` 和 `registry`，所以 `danmaku/service.py:31` 仅仅为了 `Clock` 也会加载整个队列。
- 影响：包边界不等于分层，无法用工具守护；新加一条边就可能变成真正的运行时环。
- 建议方向：拆成 `jobs/core`（clock、types、queue、registry、policy、schedules、ordering、gates、outcomes）和 `jobs/runtime`（system、handlers、worker、scheduler、history、full_comments、manual），或者把 `Clock` 下沉到根目录的 `clock.py`；`jobs/__init__` 不再主动导入 queue 和 registry。

**P1-2 `archive/` 同时装着存储原语和重建编排**
- 现象：`archive.rebuild` 依赖 comments、danmaku、download 三个领域服务；`archive.covers` 依赖 `download.tools`；而这三个包又都依赖 `archive.storage`。
- 依据：`archive/rebuild.py:21-34`、`archive/covers.py:10`，见 §3.1 环 C。
- 影响：同 P1-1；`IndexRebuilder`（268 行的类）事实上是一个跨领域用例，却放在底层包里。
- 建议方向：把 `rebuild` 上移到独立的用例层（例如 `bili_archive/usecases/rebuild.py`，或与 `jobs/runtime` 同级）；把 `covers` 挪到 `download/`，或者把 `MediaTools` 下沉到 `archive/` 之下的基础模块。

**P1-3 数据库并发、去重、租约的不变量没有文字说明**
- 依据：`db/engine.py:65`（IMMEDIATE）、`jobs/queue.py:91`（`claim` 没有 doc）、`db/models.py:276`（部分唯一索引），见 §4.3 第 1 条。
- 影响：以后若有人把 `claim` 改用 `db.read()`、换数据库方言，或者增加第二个进程，会悄悄破坏排他性和去重，而测试未必能发现。
- 建议方向：在 `Database` 类、`JobQueue.claim` 和 `Job.__table_args__` 旁各写一段不变量说明，写清楚「单写者、IMMEDIATE、部分唯一索引兜底」。

**P1-4 API 层越层：直接写 SQL，依赖注入不统一**
- 现象：
  - 路由函数自己开 session 并写 `select()`。按 `session`/`select(` 出现次数：`api/videos.py` 20、`compat.py` 18、`folders.py` 16、`media.py` 12、`pages.py` 10。
  - 7 个 api 模块直接导入 `db.models`。
  - `api/deps.py` 已经提供了 `database()`、`job_queue()`，但仍有 10 个 api 文件直接读 `request.app.state.*`（`pages.py` 4 处、`media.py` 5 处、`compat.py` 5 处……）。
  - 鸭子类型：`deps.py:72` 用 `getattr(scheduler, "wake")`，`api/ops.py:62` 用 `getattr(scheduler, "worker")`，`app.py:88` 用 `getattr(scheduler, "queue")`；而 `scheduler.py:9` 的 `Scheduler` Protocol 只声明了 `start`/`stop`。
- 影响：业务规则散落在 HTTP 层，难以单测；`app.state` 是 `Any`，类型检查形同虚设；`NullScheduler` 和 `JobSystem` 的接口差异只能在运行时暴露。
- 建议方向：查询下沉到 `archive.catalog`、`compat.*` 这类查询模块（已有先例）；所有状态访问都走 `api/deps.py` 的强类型 provider；把 `wake`、`worker`、`queue` 补进 `Scheduler` Protocol，或者单独定义 `JobControl` 协议。

**P1-5 跨树契约靠手写，没有单一来源**
- 现象：`web/src/api/types.ts` 手写了 `RemoteStatus` 等枚举，与 `db/enums.py` 重复；服务端大量返回 `dict[str, Any]`（51 处），OpenAPI 无法生成准确的类型；userscript 的 B 站同构格式有 `contract.py` 守护，管理 API 没有。
- 影响：字段改名或枚举新增时，只有 e2e 能发现。
- 建议方向：给管理 API 的响应补 `response_model`，再从 `/openapi.json` 生成 web 类型；或者至少加一个测试，比对 `db/enums.py` 与 `types.ts` 中的字面量。

### P2

**P2-1 根目录扁平，20 个模块跨了 4 层**
- 现象：基础设施（`config`、`crypto`、`logredact`、`logs`、`migrate`）、持久化（`settings_store`、`tokens`）、领域服务（`accounts`、`alerts`、`metrics`、`ops_series`、`search`、`admin`、`backup`）和组合根（`app`、`__main__`、`services`、`scheduler`、`web`）全部平铺在一起。
- 另有命名冲突：根目录 `scheduler.py` 是 Protocol 加工厂，`jobs/scheduler.py` 是 `JobScheduler`；`services.py` 是 DI 容器，但 `*/service.py` 指的是领域服务。
- 建议：按 `core/`（基础设施）、`app/`（组合根）分组，并把 `scheduler.py` 改名为类似 `lifecycle.py` 的名字。

**P2-2 `bili` 适配层依赖持久化包里的 `Priority`**
- 依据：`bili/{client,auth,video,fav,reply,dm,playurl}.py` 都有 `from ..db.enums import Priority`。`db.enums` 是纯枚举，不会带来 ORM 依赖，所以不构成环，但语义上是倒置的：外部适配层依赖了调度概念。
- 建议：把 `Priority` 移到 `jobs/core` 或独立的 `enums` 模块。

**P2-3 `comments.service` 为复用 `Budget` 依赖 `danmaku.service`**
- 依据：`comments/service.py:25`、`danmaku/service.py:72`。
- 建议：把 `Budget`/`BudgetSpent`/`_Meter` 下沉到 `jobs/core` 或 `bili` 的共享预算模块。

**P2-4 web 的 `AdminLayout ↔ router` 环**
- 依据：`views/AdminLayout.vue:2`、`router.ts:3-12,26`。
- 建议：把 `ADMIN_SECTIONS` 挪到 `lib/adminSections.ts`。

**P2-5 userscript 中类型和共享代码的方向**
- 依据：`page/*` 有 6 处从 `sandbox/compat`、`sandbox/lookup` 导入类型；`worker/index.ts:6` 运行时导入 `page/net`。
- 建议：类型挪到 `shared/`；`page/net.ts` 如果要长期给 page 和 worker 共用，可以单独放进 `hook/`（不能放 `shared/`，因为 sandbox 不应该加载 hook 代码）。

**P2-6 web 注释几乎为零**
- 依据：见 §4.3 第 6 条。
- 建议：至少给 `VideoPlayer.vue`、`DanmakuLayer.vue`、`settingsForm.ts`、`api/client.ts` 加文件头注释，说明生命周期和协议，风格可参照 userscript。

**P2-7 没有守护分层和 docstring 的工具**
- 依据：`server/pyproject.toml:51` 中 ruff 的 `select` 不含 `D`；仓库里没有 import-linter 或 grimp 配置；前端没有 eslint-plugin-import 的 `no-cycle` 规则。
- 建议：完成 P1-1 和 P1-2 之后，加上 import-linter 的 `layers` 与 `independence` 契约；对 `db/`、`jobs/core` 开启 `D1xx`。

**P2-8 测试目录结构与生产分层不一致（可接受）**
- 现象：`server/tests` 下 50 多个测试文件平铺，按功能用前缀命名（`test_api_*`、`test_compat_*`、`test_job_*`、`test_danmaku*`），不对应包结构。`api.*` 和 `compat.*` 没有被任何测试直接导入，只通过 HTTP 测试覆盖，这是合理的；`metrics`、`archive.catalog`、`archive.covers`、`danmaku.query`、`jobs.manual` 也没有单元级导入。
- 最大的测试文件：`tests/test_download.py` 791 行，`tests/seed_demo.py` 732 行（测试数据构造器放在 tests 根目录）。
- 建议：可以按 `tests/{api,jobs,archive,...}/` 分组，把 fixture 和 seed 移到 `tests/support/`。优先级低。

**P2-9 较大的模块（不算上帝模块）**
- `download/service.py` 的 `DownloadService` 类有 337 行；`comments/service.py` 的 `CommentService` 有 259 行；`jobs/handlers.py`（341 行）依赖 6 个领域包，实际上是任务类型的组合根。
- 这些目前都还可以接受。等拆分 `jobs/runtime` 时，可以顺便让 `handlers` 按任务类型拆成多个文件。

## 6. 建议的下一步

> **本次未改代码**，只新增了本报告文件；没有执行 commit 或 push。

1. **先补文档，零风险**：处理 P1-3，以及 `db/`、`services.py`、`scheduler.py` 的模块 doc 和 §4.3 第 5 条列出的长函数 docstring。
2. **拆包，机械重构，功能不变**：
   - 处理 P1-1，把 `jobs` 拆成 core 和 runtime。
   - 处理 P1-2，把 `archive.rebuild` 上移、`archive.covers` 移走。
   - 这两步做完后，§3.1 的反事实验证预期包级图会完全无环；可以用 `/tmp/archrev/graph.py` 的同一套方法复核。
3. **加守护**：处理 P2-7，加 import-linter 的 layers 契约和 ruff 的 `D` 子集，把第 2 步的成果固定下来。
4. **收敛 API 层**：处理 P1-4，统一 deps provider、补全 `Scheduler` Protocol、把 SQL 下沉到查询模块。
5. **契约单一来源**：处理 P1-5，补 `response_model`，再从 OpenAPI 生成 web 类型。
6. **前端零碎项**：P2-4、P2-5、P2-6。

ARCH_REVIEW_DONE

## 实施状态

本报告的 P1-1、P1-2、P1-3、P2-3、P2-4、P2-6、P2-7 已实施，P1-4、P1-5 部分实施；P2-1、P2-2、P2-5、P2-9 按计划未做。过程、新分层、环检测方法和遗留见 [ARCHITECTURE-REFACTOR.md](ARCHITECTURE-REFACTOR.md)。实施范围为 `a1576a1..HEAD`（提交前缀 `Arch:`），以该文档所在提交为准。
