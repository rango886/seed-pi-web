# seed-pi-web

English · [简体中文](README.zh-CN.md) | [Installation](#installation) · [Screenshots](#screenshots) · [User guide](docs/guide.md) · [npm](https://www.npmjs.com/package/seed-pi-web)

A self-hosted web interface for the [Pi coding agent](https://pi.dev). It runs the installed Pi CLI in RPC mode and uses its existing sessions, models, skills, and extensions. The browser adds a conversation tree, file previews, Git diffs, a terminal, and interactive HTML in replies.

## Design

**Keep the source easy to change.** A feature such as sending a generated image back to the composer touches the image viewer, message history, and input field. A plugin can do that only if the host exposes all three. In seed-pi-web, Pi can open the repository and edit the relevant [Vue components](web/src/components/) and [server code](server/) directly. Local changes may need merging after an upstream update.

**Keep task state with the project.** For a batch of 500 paid image requests, a script can record provider job IDs, check downloaded files, and flag missing receipts before retrying. A short project note can explain why a model was changed or which images need review. Those records remain useful outside the chat. Reusable scripts and instructions can become a [Pi skill](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md).

Closing a browser tab leaves the server and active Pi processes running. Reopening a conversation after a server restart does **not** resume an interrupted command.

## Installation

With `pi` configured and available on `PATH`, installation and startup take two commands. The startup directory becomes the default workspace.

```sh
npm install -g seed-pi-web
seed-pi-web start -o
```

The service listens on `127.0.0.1:8787` by default. `seed-pi-web open` reopens the browser. `seed-pi-web stop` stops the service and its managed processes. The CLI and web client should not write to the same session file concurrently.

<details>
<summary>Installing Pi first</summary>

[Node.js 24 LTS](https://nodejs.org/) is recommended. Pi is available through the [official installer](https://pi.dev/) or npm:

```sh
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
pi
```

The `/login` command in Pi configures provider access. After a successful test message, Pi can be closed before starting the web service.

</details>

> [!WARNING]
> The access token grants shell access on the host. The tokenized URL is private. For remote access, see the [security guide](docs/guide.md#lan-access--security-model).

### Recommended system prompt

The following optional instructions go in `~/.pi/agent/APPEND_SYSTEM.md` (`%USERPROFILE%\.pi\agent\APPEND_SYSTEM.md` on Windows). A trusted project’s `.pi/APPEND_SYSTEM.md` takes precedence over the global file. Pi does not merge the two.

````markdown
Use workspace-relative paths. Embed local media directly in replies:
![Image](./output/result.png), ![Video](./output/demo.mp4), ![Audio](./output/music.mp3).

Use Markdown for explanations. When interaction helps, put a small working
example in an html-preview block:

```html-preview
<button id="count">Clicks: 0</button>
<script>
  const button = document.querySelector('#count');
  let n = 0;
  button.onclick = () => { button.textContent = `Clicks: ${++n}`; };
</script>
```

For a larger example, create the page and its assets in a workspace subdirectory.
Reference the existing entry file in an empty block:

```html-preview src="./output/demo/index.html"
```

Inline paths resolve from the workspace; file previews resolve from the HTML file.
Keep assets under ./assets/ and prefer self-contained pages that work offline.
Do not include secrets or private data. Use a plain html fence for source code
or untrusted content so it does not run automatically.
````

`html-preview` blocks run automatically near the viewport. Plain `html` blocks require a click. The sandbox allows network access by default. [Preview and export limits](docs/guide.md#html-previews-in-assistant-replies)

## Screenshots

These screenshots use a sample project and synthetic conversations. The interface labels were translated into English for this guide; the application currently ships with a Chinese interface.

### Interactive HTML

A slider in the reply traces a cubic Bézier curve. The diagram and controls are ordinary HTML, SVG, and JavaScript generated for the conversation.

![An inline Bézier curve demo with a slider and intermediate control points](docs/screenshots/en/html-preview.png)

### Conversation branches

Editing an earlier prompt preserves previous replies. `/tree` shows the alternatives. Switching branches changes the conversation, not the files on disk.

![Three color schemes explored in separate conversation branches](docs/screenshots/en/branches.png)

### Git diff

`Ctrl+E` opens the file panel. Modified files have side-by-side and unified diff views. The web terminal runs in the same workspace.

![Side-by-side Git diff for the curve interpolation function in dark mode](docs/screenshots/en/git-diff.png)

## Companion tools

Both tools run independently of seed-pi-web.

- [seed-browser](https://github.com/rango886/seed-browser) reads pages and extracts data through an existing browser session or a separate browser profile.
- [seed-image](https://github.com/rango886/seed-image) generates and edits images through local ComfyUI workflows or hosted APIs. Output files can appear directly in replies.

## Development

```sh
git clone https://github.com/rango886/seed-pi-web.git
cd seed-pi-web
npm install
npm run build
npm start
```

`npm run dev` enables frontend hot reload and restarts the server on backend changes. For a production checkout, frontend changes require `npm run build` and a page refresh. Backend changes require a server restart, which interrupts active sessions.

[CLI reference](docs/guide.md#cli-reference) · [Configuration](docs/guide.md#configuration) · [Architecture](docs/guide.md#architecture) · [Testing](docs/guide.md#testing--notes)
