# seed-pi-web user guide

[Project overview](../README.md) · [Recommended system prompt](../README.md#recommended-system-prompt) · [中文使用手册](guide.zh-CN.md)

`seed-pi-web` runs unmodified `pi` instances over `pi --mode rpc` and exposes them through a multi-session browser interface with conversation tree navigation, an integrated file browser, read-only Git diffing, and a persistent web terminal.

---

## Highlights

- **Unmodified `pi` Compatibility** — Communicates strictly through `pi`'s documented RPC protocol, session JSONL format, and CLI flags, loading a bundled local extension (`server/extensions/conversation.js`) via CLI arguments for tree navigation without patching `pi` or installing global extensions.
- **Lazy Process Lifecycle** — Opening historical sessions reads JSONL snapshots and `pi`'s local model catalog directly without spawning a subprocess. A `pi` process starts only when a message is sent or an interactive RPC action is triggered, and idles out automatically after a configurable timeout.
- **Concurrent Sessions & Multi-Window Sync** — Multiple sessions in the same or different directories run independently in parallel. Multiple browser tabs or devices can view the same live session with real-time streaming sync and single-owner control handoff (`Take Over`).
- **Conversation Tree & Branching** — Supports in-place user message editing with resend, per-message branch version cycling (`‹ 2 / 3 ›`), one-click session forking, and a dedicated branch tree panel with search, branch naming, preview-before-switch, and optional model/thinking-level restoration.
- **Workspace Integration** — Includes a floating project file tree (persisting open editor tabs per session), read-only Git status and side-by-side/unified diffs, directory ZIP downloads, and a persistent `node-pty` shell terminal.
- **Rich Output & Media** — Streams Markdown with syntax highlighting, Temml math rendering, interactive Mermaid diagrams (`pele`), inline local image/audio/video playback, a session image lightbox, and on-demand blob offloading for large tool-result images.
- **Customizable UI & Server-Synced State** — Supports light/dark/system modes, independent font and size controls, and server-side persistence (`~/.seed-pi-web/`) for preferences, favorite directories, session stars/archives, and JSON backup import/export.

---

## Quick Start

### Prerequisites

- **Node.js** `>= 20` for the web server. Node.js 24 LTS is recommended for current Pi and source builds.
- **`pi`** available in `PATH` (or configured via `piBin` / `SEED_PI_WEB_PI_BIN`) with at least one model/provider configured

### Global CLI

```bash
npm i -g seed-pi-web
# Or from a local clone:
# npm install && npm run build && npm link

seed-pi-web start         # Start daemon in background and print access URL
seed-pi-web open          # Open browser with token attached
seed-pi-web stop          # Stop daemon cleanly
```

When started in the background, the working directory where `seed-pi-web start` is invoked becomes the default workspace directory in the web UI.

### From Source

```bash
npm install
npm run build             # Build frontend assets into dist/
npm start                 # Start server in foreground; open the printed URL with token
```

For local development with frontend hot reload and backend auto-restart:

```bash
npm run dev
```

Then open `http://localhost:5173/?token=<token-from-startup-log>`.

---

## CLI Reference

| Command | Description |
|---|---|
| `seed-pi-web start [-f] [-o] [-p port] [--host addr] [--token val]` | Start the server in the background (`-f` foreground, `-o` open browser). CLI flags apply to the current run only. |
| `seed-pi-web stop` | Gracefully shut down the server and its managed `pi`/terminal processes; kills the process tree if unresponsive. |
| `seed-pi-web restart [start flags]` | Stop the running server and start it again. |
| `seed-pi-web status` | Print running status, PID, URL, start time, and log file path. |
| `seed-pi-web open` | Open the active server URL with token in the default browser. |
| `seed-pi-web logs [-f] [-n lines]` | Print daemon logs (`-f` follow, `-n` line count). |
| `seed-pi-web token [set <val> \| gen \| clear]` | Show, set, randomly generate, or clear the configured access token. |
| `seed-pi-web config [get <key> \| set <key> <val> \| unset <key> \| path]` | Inspect or update configuration keys stored in `~/.seed-pi-web/config.json`. |
| `seed-pi-web version` / `-v` / `--version` | Print the installed version number. |

---

## Workspace & Interaction

### Sessions, Directories & Sidebar

- **Session Modes**: Filter history by **Current** directory, **All** directories, or **Favorites**, each remembering its own layout (flat vs. grouped by directory), sorting, archive/star filters, and custom folder order.
- **Session Creation**: Top sidebar actions provide **Current** (`Alt+N`), **Other** (`Alt+Shift+N`), and **Temp** (`Alt+T`) sessions. Temporary sessions create isolated directories under a configurable root template and automatically prune stale empty directories that have no associated sessions or active processes.
- **Status Indicators**: Session items display live state indicators for active generation, unread completions, pending extension UI prompts, and sessions currently owned by another window.
- **Top Status Bar**: Displays cumulative session tokens (`↑`/`↓`/`R`/`W`), latest cache hit rate (`CH`), total cost, and active-path context usage (`%/window`), collapsing lower-priority items on narrow viewports. Clicking opens session statistics or triggers compaction.

### HTML previews in assistant replies

A regular `html` fence shows code until you click Preview. For an embedded, runnable preview, ask the assistant to emit either form:

````markdown
```html-preview
<button onclick="this.textContent='Clicked!'">Try me</button>
```

```html-preview src="./output/demo/index.html"
```
````

- Inline paths resolve from the session directory; file previews resolve from the HTML file's directory. Keep dependencies beneath that directory, e.g. `./assets/photo.png`. Entry files are limited to 10 MB. No traversal, hidden paths or symlinks. Supported resources include common media, fonts, CSS, declared scripts, modules and JSON under `assets/`, and `data.json`.
- Completed `html-preview` blocks run automatically near the viewport. Rerun to reload disk changes or renew a resource URL after an hour of inactivity.
- **HTML previews in replies and file tabs have network access by default.** They allow scripts, styles, fonts, images and media from any HTTPS origin, plus HTTP(S) and WebSocket requests. Browser CORS and mixed-content rules still apply. The sandbox isolates the parent page, but preview scripts (including third-party scripts) can send preview content and accessible local resources off-device. Only preview trusted content and store external dependencies locally before offline export.
- Download raw HTML, a self-contained HTML file or a ZIP. Only common static HTML/CSS references are collected; save the project directory for dynamic dependencies. Prefer classic scripts over modules and `fetch` for `file://` use. Files opened outside the preview are no longer sandboxed; only open trusted code.

### Slash Commands, Shell & Shortcuts

- **Web-Mapped Builtins**: `/new`, `/resume`, `/model`, `/thinking`, `/prompt`, `/name`, `/compact`, `/fork`, `/tree`, `/clone`, `/session`, `/copy`, `/export`, `/reload`, `/cd`, `/terminal`, `/hotkeys`, `/ui`, `/quit`.
- **Dynamic `pi` Commands**: Extension commands, prompt templates, and skills are fetched dynamically via `get_commands` and forwarded to `pi`.
- **TUI-Only Fallbacks**: `/settings`, `/login`, `/logout`, `/scoped-models`, `/trust`, `/share`, `/bug`, `/import`, and `/changelog` open a real `pi` TUI inside the integrated web terminal; `/reload` applies changes back in the web session.
- **Inline Shell**: `!command` runs a shell command and appends output to the conversation context; `!!command` runs without entering context.
- **Steer & Queue**: While a turn is running, `Enter` (or `Ctrl+Enter` depending on send-key setting) queues a `steer` interruption after the current tool/step, `Alt+Enter` queues a `follow-up` after completion, and `Esc` aborts.

<details>
<summary>Prompt Templates (`/prompt`) & Keyboard Shortcuts</summary>

#### `/prompt` Template Picker

- `/prompt` lists loaded prompt templates from `pi` and inserts the selected template into the composer without sending or invoking the model.
- `/prompt <name> [args...]` populates `/<name> [args...]` in the composer for further editing.
- `/prompt --help` displays positional variable syntax (`$1`, `$@` / `$ARGUMENTS`, `${1:-default}`, `${@:-default}`, `${@:offset}`, `${@:offset:length}`) without starting a `pi` process. Argument expansion is performed natively by `pi`.

#### Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+B` | Toggle session sidebar |
| `Ctrl+E` | Toggle right file / Git panel |
| `Ctrl+\`` | Toggle terminal tab / return to chat |
| `Ctrl+K` | Search conversations |
| `Ctrl+P` | Open session switcher |
| `Ctrl+L` | Switch model |
| `Ctrl+,` | Open appearance settings |
| `Alt+N` | New session in current directory |
| `Alt+Shift+N` | Choose directory and start new session |
| `Alt+T` | Start temporary session |
| `Ctrl+V` | Paste images or files (reads local OS clipboard file paths when accessed locally) |
| `Esc` | Stop active generation |

</details>

---

## Configuration

Configuration values are resolved in the following order of precedence:

**CLI flags > Environment variables > `~/.seed-pi-web/config.json` > Defaults**

| Key | Env Variable | Default | Description |
|---|---|---|---|
| `host` | `HOST` | `127.0.0.1` | Bind address |
| `port` | `PORT` | `8787` | HTTP / WebSocket listen port |
| `token` | `SEED_PI_WEB_TOKEN` | Auto-generated | Shared access token (auto-generated and saved on first startup if unset) |
| `piBin` | `SEED_PI_WEB_PI_BIN` | `pi` | Path or executable name for `pi` |
| `piArgs` | `SEED_PI_WEB_PI_ARGS` | `""` | Extra arguments passed to `pi` (string or JSON array) |
| `shell` | `SEED_PI_WEB_SHELL` | System shell | Shell executable used by `node-pty` terminals |
| `idleMinutes` | `SEED_PI_WEB_IDLE_MINUTES` | `30` | Idle timeout in minutes before stopping inactive `pi` processes (unsaved sessions time out in 2 minutes) |

`SEED_PI_WEB_HOME` overrides the data directory (`~/.seed-pi-web` by default), which stores `config.json`, `server.json`, `server.log`, `prefs.json`, `favorites.json`, `session-archive.json`, `session-stars.json`, `recent-dirs.json`, and `temp-dirs.json`.

### LAN Access & Security Model

By default, `seed-pi-web` listens only on `127.0.0.1`. To expose it on a local network:

```bash
seed-pi-web config set host 0.0.0.0
seed-pi-web restart
```

Or launch transiently with environment variables:

```bash
HOST=0.0.0.0 SEED_PI_WEB_TOKEN='strong-random-token' npm start
```

Security properties to account for before exposing the service beyond localhost:

- **Single Shared Token**: Authentication uses one shared token without multi-user accounts, role separation, or automatic expiration. On first visit, `?token=...` is persisted to browser `localStorage` and stripped from the URL; programmatic callers can pass `X-Seed-Pi-Web-Token`.
- **Always-On Auth**: Clearing the configured token causes the next startup to generate a new random token rather than disabling authentication.
- **Full Host Shell Access**: Anyone holding the token can invoke the coding agent and open interactive terminals on the host machine.
- **Plaintext HTTP Transport**: Static frontend assets do not require auth, while `/api/*` and `/ws` enforce token and same-origin checks (clipboard and shutdown endpoints additionally require a loopback client address). When accessing over a non-local network, wrap `seed-pi-web` behind an HTTPS reverse proxy, SSH tunnel, or Tailscale.

---

## Architecture

```
Browser (Vue 3) ──WebSocket──▶ server/index.js ──stdin/stdout JSONL──▶ pi --mode rpc (1 per session)
                     │                │
                     └──HTTP──────────┴──▶ Files / Git / ZIP / Blobs / Prefs / node-pty Terminal
```

### Server Modules (`server/`)

| Module | Responsibility |
|---|---|
| `index.js` | Express HTTP endpoints, WebSocket multiplexing, per-session process lifecycle, single-owner locking, and RPC forwarding |
| `pi-agent.js` | Manages a single `pi --mode rpc` subprocess, LF-delimited JSONL framing, request/response correlation, and live event/UI state caching for mid-stream tab attachment |
| `conversation.js` | Pure functions for session tree parsing, stable entry IDs, prompt version grouping, branch cursors, and path/session statistics |
| `extensions/conversation.js` | Loaded via `pi` CLI flags to expose `ctx.navigateTree()`, branch labeling, and model/thinking restoration over RPC |
| `context-usage.js` | Offline context window estimation from JSONL branches, compaction summaries, and latest valid usage records |
| `models.js` | Uses the installed Pi SDK to read the model catalog, defaults and thinking levels without spawning extra subprocesses or network requests |
| `resources.js` | Previews context files, skills and extension entries via the Pi SDK without running extensions or installing packages. Click a file or category on the welcome screen to open one or multiple tabs |
| `sessions.js` | Scans `~/.pi/agent/sessions/**/*.jsonl` for metadata and builds lazy session snapshots |
| `git.js` | Read-only Git CLI wrapper (`porcelain=v2 -z`), repository status caching, and staged/unstaged/HEAD text diffs (up to 2 MB; no external diff/textconv execution) |
| `downloads.js` | Streams temporary directory ZIP archives (`yazl`) excluding `.git` and symlinks, with optional dependency exclusion and 1 GB / 20,000-entry limits |
| `attachments.js` & `blobs.js` | Streaming multipart-free file uploads, local OS clipboard file reading, `@` file indexing, and SHA-1 in-memory LRU caching for large tool-result images |
| `terminal.js` | Persistent `node-pty` terminal sessions surviving browser refreshes |
| `prefs.js`, `favorites.js`, `session-archive.js`, `temp-dirs.js`, `config.js` | Atomic JSON persistence in `SEED_PI_WEB_HOME` |

### Why `pi` Upgrades Require Minimal Changes

1. Relies exclusively on documented `pi` RPC messages, session JSONL formats, and CLI flags.
2. Dynamically queries extensions, prompt templates, and skills via `get_commands` and forwards unknown RPC commands transparently.
3. Ignores unrecognized events, renders unknown message entries as collapsible raw JSON, and falls back to generic cards for unknown tools.

---

## Testing & Notes

```bash
npm test          # Run unit tests (Git parsing/diffs, conversation trees, context usage, markdown/diagrams, downloads, prefs, UI logic)
npm run build     # Build production frontend bundle
```

Optional integration tests against a locally installed `pi` binary (using a local mock LLM endpoint, incurring no external API cost):

```bash
# bash / zsh
SEED_PI_WEB_TEST_PI=1 npm test

# PowerShell
$env:SEED_PI_WEB_TEST_PI='1'; npm test; Remove-Item Env:SEED_PI_WEB_TEST_PI
```

### Operational Notes

- **Avoid concurrent TUI + Web edits on the same session file**: Opening the identical `.jsonl` session simultaneously in terminal `pi` and `seed-pi-web` will cause competing writes.
- **Linux `node-pty` builds**: Native terminal support requires `build-essential` and `python3` (`npm approve-scripts node-pty && npm rebuild node-pty`). If `node-pty` is unavailable, all non-terminal features continue working normally.
