# seed-pi-web 使用手册

[项目介绍](../README.zh-CN.md) · [推荐系统提示词](../README.zh-CN.md#推荐系统提示词) · [English guide](guide.md)

`seed-pi-web` 基于未修改的原版 `pi --mode rpc` 运行，提供多会话并行调度、对话树分支导航、内置文件浏览、只读 Git 对比以及持久化网页终端。

---

## 核心特性

- **零侵入兼容原版 `pi`**：严格通过公开的 RPC 协议、会话 JSONL 格式与 CLI 参数通信；树导航能力通过启动时显式加载项目内置扩展（`server/extensions/conversation.js`）接入 `ctx.navigateTree()`，不修改 `pi` 本体，也不安装全局扩展。
- **按需懒启动与进程回收**：打开历史会话时直接解析 JSONL 快照并读取本地模型目录，不启动子进程；仅在发送消息或执行交互式 RPC 操作时按需拉起 `pi` 进程，闲置超时后自动回收。
- **多会话并行与多窗口同步**：同一工作目录或不同目录下可同时运行多个独立会话。多个浏览器标签页或设备可同时接入同一会话，实时同步流式输出与工具状态，并通过「接管」机制维护单一操作权。
- **非线性对话树与分支导航**：支持原地编辑用户消息并重发、逐层切换提问版本（`‹ 2 / 3 ›`）、从指定提问一键 Fork 为独立会话，以及带搜索、命名、切换前预览与历史模型恢复能力的分支树面板。
- **工作区集成**：内置按会话持久化标签页的文件浏览器与语法高亮预览、只读 Git 状态与并排/合并 Diff 视图、目录 ZIP 流式打包下载，以及基于 `node-pty` 的持久化网页终端。
- **富文本与多媒体渲染**：支持代码高亮、Temml 数学公式、交互式 Mermaid 图表（`pele`）、本地相对/绝对路径图片与音视频播放、会话图片灯箱，以及工具返回大图的按需哈希缓存加载。
- **外观与服务端状态同步**：可选浅色、深色或跟随系统，支持独立调节字体、字号与圆角；界面偏好、收藏目录、会话星标与归档状态统一保存在服务端 `~/.seed-pi-web/`，并支持 JSON 备份导出与导入。

---

## 快速开始

### 环境要求

- 网页服务要求 **Node.js** `>= 20`。考虑到当前 Pi 和源码构建工具的版本要求，推荐 Node.js 24 LTS。
- 命令行中可直接运行 **`pi`**（或通过 `piBin` / `SEED_PI_WEB_PI_BIN` 指定路径），且已完成模型或鉴权配置

### 全局命令安装

```bash
npm i -g seed-pi-web
# 或从本地源码目录安装：
# npm install && npm run build && npm link

seed-pi-web start         # 后台启动服务并输出带 token 的访问地址
seed-pi-web open          # 使用默认浏览器打开（自动携带 token）
seed-pi-web stop          # 停止后台服务
```

后台启动时，执行 `seed-pi-web start` 所在的目录将作为网页端的默认工作目录。

### 从源码运行

```bash
npm install
npm run build             # 构建前端产物至 dist/
npm start                 # 前台启动服务，按启动日志中的地址访问
```

本地开发模式（前端热更新，后端修改自动重启）：

```bash
npm run dev
```

启动后访问 `http://localhost:5173/?token=<启动日志中的token>`。

---

## 命令行参考

| 命令 | 说明 |
|---|---|
| `seed-pi-web start [-f] [-o] [-p 端口] [--host 地址] [--token 值]` | 默认后台启动（`-f` 前台运行，`-o` 启动后打开浏览器）；参数仅作用于本次启动，不写入配置文件。 |
| `seed-pi-web stop` | 优雅关闭服务及其托管的 `pi` 与终端子进程；若超时未响应则强制终止进程树。 |
| `seed-pi-web restart [start 参数]` | 停止当前服务并重新启动。 |
| `seed-pi-web status` | 查看运行状态、PID、访问地址、启动时间与日志路径。 |
| `seed-pi-web open` | 使用默认浏览器打开正在运行的服务地址（自动附带 token）。 |
| `seed-pi-web logs [-f] [-n 行数]` | 查看后台日志（`-f` 持续跟踪，`-n` 指定行数）。 |
| `seed-pi-web token [set <值> \| gen \| clear]` | 查看、手动设置、随机生成或清除配置文件中的访问 token。 |
| `seed-pi-web config [get <键> \| set <键> <值> \| unset <键> \| path]` | 查看或修改 `~/.seed-pi-web/config.json` 中的配置项。 |
| `seed-pi-web version` / `-v` / `--version` | 查看当前版本号。 |

---

## 工作流与交互能力

### 会话、目录与状态栏

- **多视图会话列表**：支持按 **当前目录**、**全部**、**收藏** 三种模式浏览历史，各自独立记忆平铺/按目录折叠布局、排序方式、星标/归档筛选及自定义文件夹顺序，支持目录级批量归档与删除。
- **新建会话入口**：侧栏顶部提供 **当前**（`Alt+N`）、**其他**（`Alt+Shift+N`）与 **临时**（`Alt+T`）三种入口。临时会话会在可配置的根目录模板下创建隔离文件夹，并自动清理过期且无关联会话/进程的空目录。
- **实时状态指示**：会话列表展示正在生成、未读新回复、等待扩展弹窗交互、以及正在被其他窗口占用的状态标记。
- **顶栏用量统计**：右侧按优先级展示累计输入/输出/缓存读写 tokens、最近一次请求缓存命中率（`CH`）、总花费及当前路径上下文占用（`%/窗口`），窄屏下自动折叠次要指标；点击可查看全会话与当前分支详细统计或触发压缩。

### 在助手正文中展示 HTML

普通 `html` 代码块默认显示源码，点「预览」才运行。需要直接展示时，请让助手输出下面任一形式（仅在助手正文中生效）：

````markdown
```html-preview
<button onclick="this.textContent='已点击'">试一下</button>
```

```html-preview src="./output/demo/index.html"
```
````

- 内联块相对于会话工作目录，文件块相对于 HTML 所在目录。用 `./assets/photo.png` 这样的相对路径，依赖放在目录内。入口文件限 10 MB；不允许越界、隐藏路径或符号链接。支持常见媒体、字体、CSS、声明过的 JS、`assets/` 下的模块和 JSON、`data.json`。
- 完整的 `html-preview` 围栏接近视口时自动运行。修改磁盘文件后点「重新运行」；临时资源地址闲置一小时后也需要重新运行。
- **正文和文件标签页的 HTML 预览默认联网**：支持任意 HTTPS 来源的脚本、样式、字体、图片和音视频，以及 HTTP(S) 和 WebSocket 请求。浏览器的跨域和混合内容限制仍生效。沙箱隔离父页面，但预览脚本（包括第三方脚本）可以外发预览内容和获准读取的本地资源。只预览可信内容；离线导出前请将外部依赖本地化。
- 下载可选原始 HTML、独立 HTML 或 ZIP。后两者只收集常见 HTML/CSS 静态依赖，不执行 JS 来找资源。动态依赖请另存整个项目目录。双击离线打开时尽量使用普通脚本而非 `fetch` 和模块。下载后打开不再受预览沙箱保护，只运行可信文件。

### 斜杠命令、Shell 与快捷键

- **网页映射命令**：`/new`、`/resume`、`/model`、`/thinking`、`/prompt`、`/name`、`/compact`、`/fork`、`/tree`、`/clone`、`/session`、`/copy`、`/export`、`/reload`、`/cd`、`/terminal`、`/hotkeys`、`/ui`、`/quit`。
- **动态扩展命令**：扩展命令、Prompt 模板与 Skill 通过 `get_commands` 从 `pi` 动态获取并原样下发。
- **终端专属命令回退**：`/settings`、`/login`、`/logout`、`/scoped-models`、`/trust`、`/share`、`/bug`、`/import`、`/changelog` 会在下方网页终端中直接拉起原版 `pi` 供交互；完成后在网页中执行 `/reload` 即可生效。
- **内联 Shell**：`!命令` 执行命令并将输出纳入上下文；`!!命令` 仅执行而不写入上下文。
- **运行中插话与排队**：生成过程中按发送键（`Enter` 或 `Ctrl+Enter`）发送 `steer` 在当前步骤后插话；`Alt+Enter` 发送 `follow-up` 排队至本轮结束后执行；`Esc` 中止当前生成。

<details>
<summary>Prompt 模板（`/prompt`）与快捷键列表</summary>

#### `/prompt` 模板选择与变量说明

- `/prompt`：列出 `pi` 当前已加载的模板，选中后填入输入框以便补充参数，不直接发送也不触发模型调用。
- `/prompt <模板名> [参数…]`：将 `/<模板名> [参数…]` 预填到输入框。
- `/prompt --help`：无需启动 `pi` 进程即可查看模板变量语法（`$1`、`$@` / `$ARGUMENTS`、`${1:-默认值}`、`${@:-默认值}`、`${@:起始}`、`${@:起始:长度}`）。参数替换完全由 `pi` 原生完成。

#### 常用快捷键

| 快捷键 | 功能 |
|---|---|
| `Ctrl+B` | 显示 / 隐藏左侧会话栏 |
| `Ctrl+E` | 显示 / 隐藏右侧文件与 Git 面板 |
| `Ctrl+\`` | 切换终端标签页 / 返回对话 |
| `Ctrl+K` | 搜索对话 |
| `Ctrl+P` | 打开会话快速选择器 |
| `Ctrl+L` | 切换模型 |
| `Ctrl+,` | 打开界面设置抽屉 |
| `Alt+N` | 在当前目录新建会话 |
| `Alt+Shift+N` | 选择目录并新建会话 |
| `Alt+T` | 新建临时会话 |
| `Ctrl+V` | 粘贴图片或文件（本机访问时可直接读取资源管理器复制的文件路径） |
| `Esc` | 停止当前生成 |

</details>

---

## 配置与局域网访问

配置读取优先级：

**命令行参数 > 环境变量 > `~/.seed-pi-web/config.json` > 默认值**

| 配置键 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `host` | `HOST` | `127.0.0.1` | 监听地址 |
| `port` | `PORT` | `8787` | HTTP / WebSocket 监听端口 |
| `token` | `SEED_PI_WEB_TOKEN` | 首次启动自动生成 | 访问令牌（自动生成后保存至配置文件） |
| `piBin` | `SEED_PI_WEB_PI_BIN` | `pi` | `pi` 可执行文件路径或命令名 |
| `piArgs` | `SEED_PI_WEB_PI_ARGS` | 空 | 附加给 `pi` 的 CLI 参数（字符串或 JSON 数组） |
| `shell` | `SEED_PI_WEB_SHELL` | 系统默认 Shell | `node-pty` 终端使用的 Shell |
| `idleMinutes` | `SEED_PI_WEB_IDLE_MINUTES` | `30` | 空闲 `pi` 进程回收超时（分钟）；未发送过消息的新会话为 2 分钟 |

通过环境变量 `SEED_PI_WEB_HOME` 可更改数据目录（默认 `~/.seed-pi-web`），该目录集中存放配置文件、运行状态、日志及服务端同步数据（`prefs.json`、`favorites.json`、`session-archive.json`、`session-stars.json`、`recent-dirs.json`、`temp-dirs.json`）。

### 局域网访问与安全边界

默认仅监听 `127.0.0.1`。若需从局域网内的其他设备访问：

```bash
seed-pi-web config set host 0.0.0.0
seed-pi-web restart
```

也可通过环境变量临时覆盖：

```bash
HOST=0.0.0.0 SEED_PI_WEB_TOKEN='强随机令牌' npm start
```

开放非本机访问前需注意以下安全特性：

- **单一共享令牌**：鉴权基于单一明文 token，无多用户账号体系、权限分级或自动过期机制。首次通过 `?token=...` 访问后，前端会将令牌存入 `localStorage` 并从地址栏移除；脚本调用可通过 `X-Seed-Pi-Web-Token` 请求头传递。
- **默认强制认证**：清除 token 配置后，下次启动会自动生成新随机令牌，不会退回无认证状态。
- **等同主机 Shell 权限**：持有令牌即可通过 Agent 执行工具或直接在网页终端中操作宿主机。
- **明文传输限制**：前端静态资源不校验令牌，`/api/*` 与 `/ws` 严格校验 token 与同源 Origin（剪贴板读取与关机接口额外限制仅限 loopback 本机请求）。跨公网或不信任网络使用时，应配合 HTTPS 反向代理、SSH 隧道或 Tailscale。

---

## 架构概览

```
浏览器 (Vue 3) ──WebSocket──▶ server/index.js ──stdin/stdout JSONL──▶ pi --mode rpc（每会话独立）
                    │                │
                    └──HTTP──────────┴──▶ 文件 / Git / ZIP / Blob / 偏好同步 / node-pty 终端
```

### 后端模块划分（`server/`）

| 模块 | 职责 |
|---|---|
| `index.js` | HTTP 与 WebSocket 网关、按会话管理的进程调度、单操作者锁定与 RPC 透传 |
| `pi-agent.js` | 单个 `pi --mode rpc` 子进程封装、LF 分隔 JSONL 解析、请求/响应匹配及流式断线重连快照缓存 |
| `conversation.js` | 会话树解析、稳定消息 ID 映射、提问版本分组、分支游标及分支/全会话用量统计纯函数 |
| `extensions/conversation.js` | 随 `pi` 启动加载的本地扩展，提供 `ctx.navigateTree()`、分支命名与历史模型设置恢复 |
| `context-usage.js` | 基于 JSONL 活动分支、压缩摘要及最近有效 usage 的离线上下文占用估算 |
| `models.js` | 使用本机 Pi 的公开 SDK 获取模型目录、默认模型与思考档位，无需额外启动查询进程或联网 |
| `resources.js` | 使用 Pi SDK 预览上下文文件、技能和扩展入口，不执行扩展或安装包。欢迎页点名称打开文件，点分类批量打开标签页 |
| `sessions.js` | 扫描 `~/.pi/agent/sessions/**/*.jsonl` 元信息并构建只读会话快照 |
| `git.js` | 只读 Git CLI 封装（`porcelain=v2 -z`）、仓库状态缓存及暂存区/工作区/HEAD 文本 Diff（上限 2 MB，不执行外部 diff/textconv） |
| `downloads.js` | 基于 `yazl` 的目录 ZIP 流式打包，自动排除 `.git` 与符号链接，支持过滤依赖目录（单次上限 1 GB / 20000 条目） |
| `attachments.js` / `blobs.js` | 流式文件上传、本机剪贴板文件读取、`@` 文件检索，以及工具返回大图的 SHA-1 LRU 内存缓存 |
| `terminal.js` | 基于 `node-pty` 的持久化网页终端管理 |
| `prefs.js`、`favorites.js`、`session-archive.js`、`temp-dirs.js`、`config.js` | `SEED_PI_WEB_HOME` 下的原子化 JSON 状态持久化 |

### 为什么 `pi` 升级通常无需修改适配

1. 仅依赖 `pi` 公开文档化的 RPC 协议、会话文件结构与 CLI 参数。
2. 扩展命令、模板与 Skill 通过 `get_commands` 动态发现，未知 RPC 命令原样透传。
3. 未识别的流式事件直接忽略，未识别的消息类型折叠展示原始 JSON，未识别的工具回退至通用卡片渲染。

---

## 测试与注意事项

```bash
npm test          # 运行单元测试（Git 解析与对比、会话树、上下文估算、Markdown/图表、下载、偏好与界面逻辑）
npm run build     # 构建前端生产包
```

使用本机真实 `pi` 运行完整的分支导航与 RPC 集成测试（内部使用本地模拟模型服务，不会产生外部调用费用）：

```bash
# bash / zsh
SEED_PI_WEB_TEST_PI=1 npm test

# PowerShell
$env:SEED_PI_WEB_TEST_PI='1'; npm test; Remove-Item Env:SEED_PI_WEB_TEST_PI
```

### 使用注意

- **避免与终端版 `pi` 同时打开同一会话**：两个进程同时写入同一个 `.jsonl` 会话文件会导致内容冲突。
- **Linux 下编译 `node-pty`**：如需启用网页终端，需预先安装 `build-essential` 与 `python3`，并执行 `npm approve-scripts node-pty && npm rebuild node-pty`。缺少 `node-pty` 时其余全部功能仍可正常使用。
