# M2 油猴脚本：家庭网络真机验收清单

M2 的脚本只在模拟页（`userscript/e2e/sim`）和 Playwright 自带 Chromium 里验证过。下面这些需要在**家用网络、真实 bilibili.com、真实浏览器**里逐项确认（PRD §9 的 A1/A2/TM 复测）。勾选结果，并把每一节标了“回传”的内容发回来。

准备：NAS 上的 Bili-Archive 已运行，至少有 1 个**已归档且有媒体**的视频（记为 `BV_A`，最好是多 P、有字幕、有评论）、1 个**未收录**的视频 `BV_B`，以及 1 个 B 站上**已失效但 NAS 已归档**的视频 `BV_D`（没有的话这一节先跳过）。

诊断信息：脚本菜单 →“复制诊断信息”。弹出 JSON（不含 Token），全选复制即可。下文的“回传诊断”都指这个。

## 1. 安装

- [ ] Chrome（或 Edge）安装 Tampermonkey；在“扩展程序 → Tampermonkey → 详情”中打开**允许用户脚本**（Chrome 138 起必需；旧版本需在 `chrome://extensions` 打开开发者模式）。
- [ ] 浏览器打开 `http://<NAS>:8686/userscript/bili-archive.user.js`，Tampermonkey 弹出安装页，点“安装”。
- [ ] 脚本详情里的 `@updateURL` 是你的 NAS 地址（不对的话：在后台“设置”或 `PUBLIC_BASE_URL` 中改成浏览器能访问的地址，再重新安装）。
- [ ] 打开任意 B 站视频页：右上角出现“Bili-Archive 已安装”提示，左下角出现灰色角标“未配置”。
- [ ] 第一次请求 NAS 时，Tampermonkey 会弹出跨域访问确认（`@connect *`）：选择**总是允许此域名**。记下是否弹出、弹出几次。

## 2. 配置

- [ ] NAS 后台 →“脚本 Token”→ 创建 Token，勾选 `us:read`（要测“加入下载”再勾 `us:enqueue`），复制明文（只显示一次）。
- [ ] 脚本菜单 →“设置”：填写 NAS 服务地址（如 `http://192.168.1.10:8686`）和 Token，媒体模式先选 **proxy**，接管选“自动”，Worker hook 勾选，保存后刷新页面。
- [ ] 再次打开设置面板：Token 输入框是空的，提示“已设置”（Token 不会回填到页面）。

## 3. A1：`__playinfo__` 抑制与注入时机

打开 `https://www.bilibili.com/video/BV_A`，打开开发者工具 Network 面板（过滤 `playurl`）。

- [ ] 角标变蓝显示 “NAS”；鼠标悬停可看到 `注入时 document.scripts.length = N`。记下 N。
- [ ] Network 中**没有**发往 `api.bilibili.com/x/player/wbi/playurl` 的请求被真正发出（被脚本接管的请求不会到达网络；如果出现了，说明走了透传）。
- [ ] 视频能起播、拖动、切换清晰度。
- [ ] 角标是否带黄色“接管可能不完整”（= 晚注入兜底触发）。
- [ ] **关闭整个浏览器再打开**，重新访问 `BV_A`：角标是否还在、是否还是 NAS。（自动化环境里重启后脚本不再注入，需要真机确认。）
- [ ] 刷新 3 次，每次记下 N 和是否“接管可能不完整”。

回传：诊断 JSON 中的 `injection`（`sandboxScriptsInDom`、`pageScriptsInDom`、`lateInjection`、`lateVars`）和 `play`；以及播放器是否在没有 `__playinfo__` 时仍然正常起播。

## 4. A2：分段请求方式

仍在 `BV_A` 播放中：

- [ ] Network 中**没有**发往 `*.bilivideo.com` / `*.mcdn.bilivideo.cn` / `*.szbdyd.com` 的媒体分段请求（proxy 模式下分段走 `bili-archive.invalid` 占位地址，由脚本拦截，不会到达网络）。
- [ ] 诊断 JSON 的 `rules.track.hit` 随播放增长；`observed.worker` / `sharedWorker` / `serviceWorker` 列出了页面创建的 Worker/SW 地址；`observed.rtc` > 0 表示页面创建了 WebRTC 连接（可能是 PCDN）。
- [ ] 若视频不播放、`rules.track` 为 0 而 `observed.worker` 非空：说明分段在 Worker 里发出。设置里**关闭 Worker hook**、刷新，对比是否能播、Network 中是否出现 `bili-archive.invalid` 请求失败。

回传：两种 Worker hook 设置下的诊断 JSON（`rules`、`observed`、`errors`）。

## 5. 各替换项（`BV_A`）

- [ ] 标题、简介、浏览器标签页标题显示 NAS 里的最新版本。
- [ ] 弹幕：Network 中 `seg.so` 请求没有到达网络，显示的是 NAS 归档弹幕；发送一条弹幕仍然发到 B 站。
- [ ] 评论：评论区显示 NAS 归档的评论，“热门/最新”切换、翻页、展开楼中楼都可用；点赞、回复仍然发到 B 站。**评论组件是否能正常渲染**（真实评论组件的必需字段未验证）。
- [ ] 字幕：字幕列表出现 NAS 中的语言，选择后显示 NAS 字幕。
- [ ] 多 P：切换分 P（不刷新页面），角标和播放来源随之更新。
- [ ] 菜单“本页使用 B 站源”：刷新后角标变灰 “B 站”，全部内容来自 B 站；“本页恢复 NAS 接管”可恢复。
- [ ] `BV_B`（未收录）：角标灰色 “B 站”，页面完全是 B 站原样；菜单出现“加入下载”，点击后提示已加入（只有 `us:read` 的 Token 会提示缺少权限）。

## 6. 失效页（F-US-11，`BV_D`）

落地页路径和跳转方式**未经 live 验证**：脚本假设 `__INITIAL_STATE__.error.code` 非 0，可能再跳到 `https://www.bilibili.com/404`（`RULES.dead`）。

- [ ] 打开 `https://www.bilibili.com/video/BV_D`，记录：最终地址栏 URL、是否发生跳转（地址是否变化）、`document.referrer`、控制台执行 `JSON.stringify(__INITIAL_STATE__?.error)` 的结果。
- [ ] 页面顶部出现黄色提示条“此视频在 B 站已失效，NAS 已收录：…”，“在 NAS 播放器中打开”在新标签页打开 `http://<NAS>/watch/BV_D`。
- [ ] 一个 NAS 未收录的失效视频：提示条显示“NAS 未收录”。
- [ ] 没有提示条时：回传上面记录的 URL/referrer/error 和诊断 JSON（`dead` 字段）。

## 7. direct 模式（可选）

需要 NAS 有 HTTPS 地址，且后台 CORS 允许 `https://www.bilibili.com`（默认允许）。

- [ ] 设置里媒体模式改为 direct，地址填 HTTPS 地址，刷新。
- [ ] Network 中分段请求直接发往 NAS 的 `/media/track/...?exp=&tid=&sig=`，视频能播。
- [ ] Chrome 是否弹出“允许访问本地网络设备”提示；拒绝后是否回退或报错（回传诊断）。

## 8. CSP 与注入失败

- [ ] 角标是否出现“页面脚本注入失败（可能被 CSP 拦截）”。出现时：回传诊断（`injection.pageInjected=false`、`errors`），并在控制台查找 `Content Security Policy` 报错。

## 9. Violentmonkey / Firefox

- [ ] Firefox + Violentmonkey 安装同一个地址，重复第 2、3、5 节的核心项（角标 NAS、起播、弹幕、评论）。
- [ ] Chrome + Violentmonkey（如可用）同上。
- [ ] 记录 `@connect` 授权方式的差异。

## 10. 非 DASH 回退

- [ ] 找一个 NAS 中只有非 DASH 源（FLV/MP4 合并流，归档时转为 fMP4 分轨）的视频，确认能起播、能拖动。不能播放时回传诊断和 Network 中 `bili-archive.invalid` 请求的状态码。

## 11. 出问题时回传什么

1. 诊断 JSON（菜单“复制诊断信息”，已去掉 Token）。
2. 浏览器和脚本管理器版本、操作系统。
3. 出问题页面的 URL，以及 Network 面板中 `playurl`、`seg.so`、`reply`、`bili-archive.invalid`、`bilivideo` 相关请求的截图。
4. 控制台中带 `bili-archive` 或 `Content Security Policy` 的报错。
5. B 站页面结构变化（接口路径、字段名、初始化变量）时，只需更新 `userscript/src/shared/rules.ts` 的 `RULES` 并提升 `version`。
