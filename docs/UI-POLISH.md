# UI 视觉优化报告

这一轮只改了 `web/` 的样式：继续手写 CSS，没有引入 UI 框架，也没有动业务逻辑、API、server 和 userscript。e2e 依赖的 class、role、aria、`data-bvid`、`data-testid` 都保留了。

## 目标气质

- 参考现在 bilibili.com 的风格：亮色、干净、留白多。但这仍是一个 NAS 工具，不是完整的 B 站皮肤。
- 管理页要清爽、好用；播放页要沉浸，但不做成深色黑站。
- 渐变、霓虹色和厚阴影都尽量少用。不用 2018 年那种粉蓝大撞色横幅，也不大面积用粉色。
- 库、播放、搜索、管理四个面共用同一套色板。亮色是主要交付，暗色（`prefers-color-scheme: dark`）同步换成了新 token。

## Token

所有 token 都定义在 `web/src/styles/tokens.css` 的 `:root` 里，组件只引用 token。

### 色板

| Token | 亮色 | 暗色 | 用途 |
| --- | --- | --- | --- |
| `--accent` | `#00A1D6` | `#1FB0E0` | 主按钮、链接、进度条、选中态 |
| `--accent-soft` | 主色 10% | 主色 16% | 侧栏选中底色、搜索 tab、高亮 |
| `--pink` | `#FB7299` | `#FB7299` | 只用于角标（如 `2P`）和强调标签 |
| `--bg` | `#F4F5F7` | `#17181A` | 页面底色 |
| `--surface` | `#FFFFFF` | `#222326` | 卡片、顶栏、弹层 |
| `--text` | `#18191C` | `#E7E9EB` | 主文字 |
| `--muted` | `#61666D` | `#A2A7AE` | 次要文字 |
| `--weak` | `#9499A0` | `#757A81` | 弱化文字、元信息 |
| `--border` | `#E3E5E7` | `#34363A` | 描边、分隔线 |
| `--ok` / `--warn` / `--danger` | `#2AC864` / `#FF7F24` / `#F85A54` | 提亮后的同色系 | 状态徽章，配套 `*-soft` 浅底色 |
| `--series-1..5` | 蓝 / 橙 / 绿 / 黄 / 粉 | 暗色专用一套 | 统计图表的系列色 |

### 圆角、间距、阴影、字体

| Token | 值 |
| --- | --- |
| `--radius-control` / `--radius-cover` | 6px |
| `--radius` | 8px |
| `--radius-card` | 10px |
| `--radius-modal` | 14px |
| `--space-1..8` | 4 / 8 / 12 / 16 / 24 / 32px（步进 4） |
| `--shadow-card` | `0 1px 2px rgb(0 0 0 / 4%)`，很轻；暗色下为 `none` |
| `--shadow-pop` | `0 4px 16px rgb(0 0 0 / 8%)`，只用于弹层 |
| `--focus-ring` | 3px 主色 20% 外环 |
| `--font-sans` | 系统中文字体栈（PingFang SC / Microsoft YaHei 等） |
| 字号 | 正文 14px，行高 1.6；`h1` 20px，`h2` 16px，字重 medium |

## 改了哪些地方

| 提交 | 改动 |
| --- | --- |
| `bb9234f` | 加入 `tokens.css`：亮色和暗色两套色板，以及圆角、间距、阴影、字体 |
| `b424745` | 全局按钮（主按钮实心蓝，次按钮白底细边）、输入框、卡片、徽章 |
| `600a6c8` | 顶栏改为白底加细底边，选中项是主色下划线，品牌名前加粉点；调整页面外框和登录卡片 |
| `4a3f707` | 库页：筛选区收进卡片，视频卡片白底加浅边，封面加圆角，悬停时上浮；状态改为浅底徽章 |
| `78d0396` | 搜索：类型切换改成浅蓝 tab，结果放进卡片列表，命中词加浅蓝底高亮 |
| `feb8805` | 播放页：调整标题区、元信息、统计行和侧边面板 |
| `c3ee760` | 播放器控件：半透明玻璃感底栏，进度条和音量条改细并加小圆角 |
| `3b68df0` | 管理页：侧栏选中项用主色浅底；统计卡片、表格、任务、设置、账号等页面统一样式 |

## 前后对比

截图都是 1440×900，用 `seed_demo` 和本地 `e2e_server` 生成，没有访问真实 B 站。

| 页面 | 改前 | 改后 |
| --- | --- | --- |
| 库 | ![](ui-assets/before-library.png) | ![](ui-assets/after-library.png) |
| 播放 | ![](ui-assets/before-watch.png) | ![](ui-assets/after-watch.png) |
| 管理 · 统计 | ![](ui-assets/before-admin-stats.png) | ![](ui-assets/after-admin-stats.png) |
| 搜索 | — | ![](ui-assets/after-search.png) |

过程中各阶段的截图：

- ui-02：[`after-ui02-library.png`](ui-assets/after-ui02-library.png)、[`after-ui02-login.png`](ui-assets/after-ui02-login.png)、[`after-ui02-search.png`](ui-assets/after-ui02-search.png)
- ui-03：[`after-ui03-watch.png`](ui-assets/after-ui03-watch.png)、[`after-ui03-player.png`](ui-assets/after-ui03-player.png)、[`after-ui03-dialog.png`](ui-assets/after-ui03-dialog.png)、[`after-ui03-admin-stats.png`](ui-assets/after-ui03-admin-stats.png)、[`after-ui03-admin-jobs.png`](ui-assets/after-ui03-admin-jobs.png)、[`after-ui03-admin-settings.png`](ui-assets/after-ui03-admin-settings.png)、[`after-ui03-admin-account.png`](ui-assets/after-ui03-admin-account.png)

重新生成截图的方法：

```bash
cd server && .venv/bin/python -m tests.seed_demo /tmp/ui/config /tmp/ui/data
.venv/bin/python -m tests.e2e_server --port 18790 --config /tmp/ui/config --data /tmp/ui/data --web-dist ../web/dist &
cd ../web && npx tsx e2e/screenshots.ts http://127.0.0.1:18790 demo-admin-pass /tmp/ui-shots BV17x411w7KC
```

## 已知遗留

- **移动端没有单独调整**：只保证在窄屏下不坏，卡片网格、播放控件和管理侧栏都没有针对小屏重新排版。
- **暗色优先级较低**：暗色已经换成新 token，但没有逐页截图核对，图表和徽章的对比度可能还需要微调。
- **库页筛选区**：在 1440 宽度下，「清除筛选」会单独换到第二行。原因是字段比较多，后续可以考虑改成可折叠的「更多筛选」。
- **原生控件**：`<select>` 和日期输入框只改了边框和圆角，下拉面板和日期选择器仍然是浏览器默认样式。
- **播放器控件栏**：清晰度、版本、字幕三个下拉框在窄宽度下会挤在一起，长文字会用省略号截断。
- 封面和视频截图里的彩色测试图来自种子数据，不代表真实封面的效果。
