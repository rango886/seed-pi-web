# seed-pi-web

[English](README.md) · 简体中文 | [安装](#安装) · [界面截图](#界面截图) · [使用手册](docs/guide.zh-CN.md) · [npm](https://www.npmjs.com/package/seed-pi-web)

seed-pi-web 是 [Pi Coding Agent](https://pi.dev) 的自托管网页客户端。它通过 RPC 调用本机安装的 Pi CLI，沿用已有的会话、模型配置、Skill 和扩展。网页端提供对话树、文件预览、Git 差异对比、终端和交互式 HTML 预览。

## 设计原则

**让源码易于修改。** 例如，将一张生成的图片送回输入框继续编辑，涉及图片预览、消息记录和输入框。要通过插件完成这项修改，宿主需要为三处都提供接口。seed-pi-web 允许 Pi 直接在项目目录中修改相关的 [Vue 组件](web/src/components/) 和[服务端代码](server/)。这种方式减少了需要维护的扩展接口，代价是升级时可能需要合并本地改动。

**让项目管理自己的执行进度。** 以批量生成 500 张付费图片为例，脚本可以记录服务商的任务 ID、检查下载结果，将回执不明的请求单独列出，核实后再决定是否重试。更换模型的原因、需要复查的图片则适合写进项目文档。这些记录脱离对话仍可使用。可复用的脚本和操作说明可以整理成 [Pi Skill](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md)。

关闭网页后，服务端和正在执行任务的 Pi 进程仍会运行。服务端重启后，重新打开会话**不会自动续跑中断的命令**。

## 安装

已完成模型配置且 `pi` 在 `PATH` 中时，在项目目录执行以下命令。启动目录将作为默认工作目录。

```sh
npm install -g seed-pi-web
seed-pi-web start -o
```

服务默认监听 `127.0.0.1:8787`。`seed-pi-web open` 重新打开网页，`seed-pi-web stop` 停止服务及其管理的进程。终端和网页中的 Pi 进程不应同时写入同一个会话文件。

<details>
<summary>首次安装 Pi</summary>

推荐使用 [Node.js 24 LTS](https://nodejs.org/)。Pi 可通过[官方安装程序](https://pi.dev/) 或 npm 安装：

```sh
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
pi
```

在 Pi 中执行 `/login` 配置模型服务。确认对话正常后，退出 Pi，再启动网页服务。

</details>

> [!WARNING]
> 持有访问令牌即可在主机上执行命令。带令牌的访问地址不应公开。远程访问方式见[安全说明](docs/guide.zh-CN.md#局域网访问与安全边界)。

### 推荐系统提示词

以下内容可追加到 `~/.pi/agent/APPEND_SYSTEM.md`，Windows 路径为 `%USERPROFILE%\.pi\agent\APPEND_SYSTEM.md`。受信任项目中的 `.pi/APPEND_SYSTEM.md` 优先于全局文件，两份内容不会自动合并。

````markdown
文件使用相对当前工作目录的路径。本地图片、视频和音频直接嵌入正文，例如：
![效果图](./output/result.png)、![演示](./output/demo.mp4)、![试听](./output/music.mp3)。

普通说明使用 Markdown。算法演示、调色和数据对比等适合交互的内容，
可以在正文中插入 html-preview 围栏。小型示例直接写在围栏内：

```html-preview
<button id="count">点击次数：0</button>
<script>
  const button = document.querySelector('#count');
  let n = 0;
  button.onclick = () => { button.textContent = `点击次数：${++n}`; };
</script>
```

较复杂的页面先在工作目录的独立子目录中创建 HTML 和依赖文件，
再引用实际存在的入口文件，围栏内留空：

```html-preview src="./output/demo/index.html"
```

内联示例的相对路径以工作目录为准，文件预览以 HTML 所在目录为准。
资源放在 ./assets/ 下，优先使用能离线运行的独立页面。
页面中不得包含密钥或私人数据。展示源码或不可信内容时使用普通 html 围栏，避免自动运行。
````

`html-preview` 在接近可视区域时自动运行，普通 `html` 代码块需点击预览。沙箱默认允许联网。详见 [HTML 预览与导出限制](docs/guide.zh-CN.md#在助手正文中展示-html)。

## 界面截图

以下截图来自独立的示例项目，使用模拟会话数据。

### 交互式 HTML

拖动回复中的滑块可以观察三次贝塞尔曲线的插值过程。图形和控件均由本次对话中的 HTML、SVG 和 JavaScript 实现。

![在对话中拖动滑块，查看三次贝塞尔曲线和各轮插值点](docs/screenshots/html-preview.png)

### 对话分支

编辑历史提问后，原有回复仍会保留。`/tree` 展示不同分支。切换分支只改变对话上下文，不会回滚磁盘文件。

![对话树中保留了曲线编辑器的三种配色方案](docs/screenshots/branches.png)

### Git 差异对比

`Ctrl+E` 打开文件面板。已修改的文件支持并排和合并两种差异视图。网页终端使用同一工作目录。

![深色模式下并排查看曲线插值函数的 Git 差异](docs/screenshots/git-diff.png)

## 配套工具

以下命令行工具均可独立使用，按需安装。

- [seed-browser](https://github.com/rango886/seed-browser)：通过已有登录状态的浏览器读取网页、提取数据，也支持独立的浏览器配置。
- [seed-image](https://github.com/rango886/seed-image)：通过本地 ComfyUI 或在线图片接口生成、编辑图片。输出文件可直接在对话中预览。

## 源码运行

```sh
git clone https://github.com/rango886/seed-pi-web.git
cd seed-pi-web
npm install
npm run build
npm start
```

开发模式 `npm run dev` 支持前端热更新，后端改动会触发服务重启。使用生产构建时，前端修改后需执行 `npm run build` 并刷新页面。后端修改需要重启服务，会中断正在执行的会话。

[命令行参考](docs/guide.zh-CN.md#命令行参考) · [配置与局域网访问](docs/guide.zh-CN.md#配置与局域网访问) · [架构概览](docs/guide.zh-CN.md#架构概览) · [测试与注意事项](docs/guide.zh-CN.md#测试与注意事项)
