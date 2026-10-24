# 架构重构报告（Arch）

依据 [ARCHITECTURE-REVIEW.md](ARCHITECTURE-REVIEW.md) 的问题清单做的纯重构：只移动模块、改 import、补 docstring/注释和守护测试，不改行为、DB schema、HTTP 路径或响应结构。提交前缀都是 `Arch:`，范围是 `a1576a1..HEAD`。

## 做了什么

| 模块 | 对应审查项 | 内容 |
|---|---|---|
| arch-01 文档 | P1-3、§4.3 | `Database` 的 `BEGIN IMMEDIATE`、`JobQueue` 领取/租约不变量、`Job` 活跃去重唯一索引写进 docstring；`db` 包与组合根模块 doc；审查点名的长查询/导出函数、指标、账号状态、收藏夹轮询补 docstring；新增并发领取不重复租约的测试 |
| arch-02 拆 jobs | P1-1、P2-3 | `Budget` 下沉到 `jobs.budget`（`comments` 不再为它依赖 `danmaku`）；7 个编排模块（worker、handlers、scheduler、manual、system、history、full_comments）移到顶层包 `bili_archive.runtime`；`jobs/__init__` 清空 re-export，`jobs` 只剩原语（queue、types、gates、policy、schedules……） |
| arch-03 拆 archive | P1-2 | `archive.covers` → `download.covers`；`IndexRebuilder` → `usecases.rebuild`。至此包级 import 图无环 |
| arch-04 守护 | P2-7 | `test_import_layers.py`：Tarjan 求包级 SCC（必须为空）、领域包禁止导入上层、`jobs`/`bili` 出边白名单、函数内 import 也计入；ruff 对 `db`、`jobs` 开启 `D100/D101/D103/D104` |
| arch-05 API 收敛 | P1-4、P1-5（部分） | `api.deps` 提供强类型 provider，`Scheduler` Protocol 补全；`api.videos`、`api.pages`、`api.media` 的查询下沉到 `archive.catalog`、`danmaku`/`download` 的 query 模块；视频列表/详情声明 `response_model`；`test_ts_enum_contract.py` 校验服务端枚举与 web 客户端字面量联合类型一致 |
| arch-06 前端与收尾 | P2-4、P2-6 | `ADMIN_SECTIONS` 移到 `web/src/lib/adminSections.ts`，消除 `AdminLayout ↔ router` 环；`VideoPlayer.vue`、`DanmakuLayer.vue`、`lib/settingsForm.ts`、`api/client.ts` 加文件头注释（生命周期/协议）；本文档 |

约束：移动类提交只做 `git mv` + 改 import；不留兼容 shim 或旧路径 re-export；不用懒导入或 `TYPE_CHECKING` 绕环。模块移动后 logger 名随 `__name__` 变化（如 `bili_archive.runtime.worker`），`tests/seed_demo.py` 已同步。

## 新分层（server 包级，自下而上，箭头 = 依赖）

```mermaid
flowchart BT
  db["db（模型、枚举含 Priority）"]
  bili["bili（B 站适配）"]
  jobs["jobs（队列/类型/闸门/预算原语）"]
  archive["archive"]
  dl["download"]
  dm["danmaku"]
  cm["comments"]
  compat["compat"]
  svc["services · alerts · metrics · ops_series"]
  rt["runtime（worker/handlers/scheduler…）"]
  uc["usecases（rebuild）"]
  api["api"]
  top["scheduler · app · __main__（组合根）"]

  bili --> db
  jobs --> bili
  jobs --> db
  archive --> jobs
  dl --> archive
  dm --> archive
  cm --> archive
  compat --> cm
  compat --> dm
  compat --> dl
  svc --> jobs
  rt --> cm
  rt --> dm
  rt --> dl
  rt --> svc
  uc --> cm
  uc --> dm
  uc --> dl
  api --> rt
  api --> compat
  top --> api
  top --> rt
```

图里省略了 `config`、`settings_store`、`crypto` 等叶子模块和部分传递边。机器可校验的规则以 `server/tests/test_import_layers.py` 为准：

- 包级图无 SCC（每个子包、每个根目录模块各算一个节点；`import bili_archive.x.y` 记作依赖 `x`，函数内 import 也算）。
- `{db, bili, jobs, archive, download, comments, danmaku, compat}` 不得导入 `{runtime, usecases, api, app, services, scheduler}`。
- `jobs` 只能依赖 `db / bili / config`；`bili` 只能依赖 `db`。
- 规则表里的名字必须是真实节点，防止改名后规则空转。

web：`router.ts` 与 `views/AdminLayout.vue` 都从 `lib/adminSections.ts` 取后台分区，不再互相导入。

## 如何跑环检测

```bash
cd server
.venv/bin/pytest -q tests/test_import_layers.py   # 包级环 + 分层规则
.venv/bin/ruff check .                            # 含 db/jobs 的 D1 docstring 规则
```

新增模块时如果测试报环或越层，按上面的依赖方向调整放置位置，不要用懒导入或 shim 绕过。前端目前没有自动环检测（未接入 eslint `import/no-cycle`）。

## 门禁（HEAD 时）

- server：`pytest -q` 632 passed；`ruff check .` 通过
- web：`npm test` 136 passed；`npm run build` 通过；`npm run e2e` 32 passed
- userscript：`npm test` 279 passed；`npm run build` 通过；`npm run e2e` 43 passed

## 遗留

- **`Priority` 位置（P2-2）**：仍在 `db.enums`。挪进 `jobs` 会形成 `bili ⇄ jobs` 环（`jobs.gates` 依赖 `bili.circuit`，`bili` 多处用 `Priority`）。语义上是 `bili` 依赖持久化层的枚举，如要处理，可新建无依赖的叶子模块。
- **compat 越层**：`api.compat` 仍直接开 session 写 `select()` 并读 `app.state`；它是 B 站同构接口的热路径，由 `contract.py` 守护，这次没动，适合单独一轮下沉到 `compat.*` 查询模块。`api.videos`、`api.folders` 也还有部分内联查询。领域包 `compat` 本身依赖 `archive/comments/danmaku/download`，处在领域层顶端，方向合规。
- **根目录扁平（P2-1）**：约 20 个根目录模块跨多层（`services`、`alerts`、`metrics`、`accounts`……）；根目录 `scheduler` 与 `runtime.scheduler` 同名。未做。
- **OpenAPI 生成（P1-5 剩余）**：只补了部分 `response_model` 和枚举契约测试，web 的 `api/types.ts` 仍是手写，尚未从 OpenAPI 生成。
- **userscript 方向（P2-5）**：`page/*` 从 `sandbox/*` 导入类型、`worker` 运行时导入 `page/net`，未调整。
- **`runtime.handlers` 不拆子包（P2-9）**：测试按模块对象 monkeypatch `FULL_COMMENT_BUDGET`/`HISTORY_BUDGET`，拆包 re-export 会让补丁静默失效。
- **docstring 覆盖**：ruff D1 只对 `db`、`jobs` 强制，其余包按需补。
