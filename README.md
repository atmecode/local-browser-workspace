# Local Browser Workspace

<img width="1873" height="1079" alt="image" src="https://github.com/user-attachments/assets/396f8243-9b83-4756-9045-738ff97fbc0f" />


A portable Windows app (Electron) that combines a terminal with a button to open a **real Google Chrome** window. Run Claude Code, Freebuff, or any AI agent in the terminal, then let the agent **read and control** the current Chrome tab through MCP (Chrome DevTools Protocol).

The browser is **not embedded**. The app launches real Chrome with a debug port and a separate portable profile, so websites (including Google login) see a normal Chrome. No extension, no Chrome flag to remember.

> **Status:** v0.3.19. The browser MCP can start the debug Chrome window, read pages, take screenshots, navigate, manage tabs, click, type, press keys, select options, scroll, wait, and run page JavaScript. The terminal UI has touch mode, dark/light themes, font zoom, fullscreen, and right-side browser console and debug panels.

## Features

- Terminal panel (`xterm.js` + `node-pty`) with any shell command (`claude`, `freebuff`, ...).
- Pick a workspace folder with a built-in folder picker (folders only, sorted A-Z, drives list, Up button, hidden folders off by default); the terminal starts there and remembers it.
- **Open Browser** button: starts Chrome with `--remote-debugging-port=9222` and a profile in `data/chrome-profile/` next to the app.
- **Automatic MCP setup** with a mode in **MCP Setup**:
  - `Auto-detect agents` (default): writes config only for agents found on PATH or for agents that already have a config folder in the workspace. No agent detected means no file is written.
  - `All agents`: writes config for all 5 agents.
  - `Claude Code + Freebuff CLI only`: writes only `.mcp.json` and `.agents/mcp.json`.

  Supported workspace files: `.agents/mcp.json` (Freebuff CLI), `.mcp.json` (Claude Code), `.cursor/mcp.json` (Cursor), `.vscode/mcp.json` (VS Code Copilot, `servers` key with `type: stdio`), and `.gemini/settings.json` (Gemini CLI). Existing config is merged and the `local-browser-cdp` entry is updated in place. Unselected files are never deleted. The MCP server is copied to `data/mcp/browser-mcp.mjs` so the path stays stable for the portable app.
- **18 browser tools** through the bundled MCP server (`mcp/browser-mcp.mjs`): open the debug browser, read, screenshot, navigate, tabs, click, type, keys, select, hover, scroll, wait, and evaluate JavaScript. The agent can call `browser_open` to start Chrome itself, the same as clicking **Open Browser**.
- **Browser console panel**: click the `>_` button in the toolbar (to the right of the settings gear) to toggle a right-side panel with console logs from every open tab in the debug Chrome window. It shows `console.*` calls, uncaught errors, and browser log entries (network/CSP messages) with time and level. It keeps the last 500 entries in memory, with **Copy** and **Clear** buttons. Hover a line to see its source file and page URL.
- **Debug panel**: click the bug button to the right of `>_` to toggle an API call panel next to the console panel. It lists `fetch` and `XHR` requests from every open tab (method, URL, status code, duration, time), keeps the last 500 entries in memory, and has **Refresh** (reloads the active Chrome tab) and **Clear** buttons. Each URL stays on one line with an ellipsis; click the small three-dot button on the line to expand or collapse the full URL and its details. The details show **Req** (request line, request headers, and request body if any) and **Res** (status line, response headers, and response body); JSON request and response bodies are pretty-printed automatically. Each section has a line, a down arrow, and can be collapsed. Hover a line to see its type and page URL. The **Intercept: OFF/ON** toggle pauses new `fetch` and `XHR` calls before they are sent; paused calls show as `PAUSED` (click the three-dot button to inspect them). The next paused call to continue is highlighted with a colored first line and left bar, like the current line in a debugger; expanded details stay unhighlighted so the payload is easy to read; each click on the `>|` button continues the oldest paused call (one call per click). Editing paused calls is not available yet.
- Portable data folder: settings, Chrome profile, MCP copy, and Electron data stay in `data/` next to the exe. Move the folder and the setup follows.
- **Restart** button next to **Change** (starts a clean terminal shell). Copy/paste follows Windows cmd QuickEdit: select text then press `Enter` or right-click to copy; right-click with no selection pastes. `Ctrl+C` with a selection also copies, and `Ctrl+Shift+C` / `Ctrl+Shift+V` work too.
- **Touch mode** (auto, on, off): bigger buttons and quick keys bar (Esc, Tab, Ctrl+C, Ctrl+L, Ctrl+D, arrows, PgUp/PgDn, Enter, Copy, Paste, Select all). Swipe up/down on the terminal to scroll. Pinch with two fingers to change the font size. Long-press the terminal to open a copy/paste menu. Tap the terminal to show the on-screen keyboard.
- **View modes**: dark/light theme, font size `A-` / `A+` (or `Ctrl+-` / `Ctrl++` / `Ctrl+0`), and a Fullscreen button. All settings are saved in `data/config.json`.

## Requirements

- Windows 10/11 with Google Chrome installed (Edge is not used for the browser).
- For running from source: Node.js 22+.
- For the MCP server: `node` must be on PATH (the same machine, so normally yes).

## Run from source

```bash
npm install
npm run start
```

Dev data is stored in `dev-data/` (ignored by git).

## Build the portable exe

```bash
npm run dist
```

The output is `dist/LocalBrowserWorkspace-<version>-portable.exe`. Copy it anywhere and run it. On first launch Windows SmartScreen may warn because the exe is not code-signed; choose "More info" then "Run anyway".

The app extracts itself on each start (standard Electron portable behavior), so startup takes a few seconds. Data is kept next to the exe in a `data/` folder (via `PORTABLE_EXECUTABLE_DIR`).

## Daily flow

1. Open `LocalBrowserWorkspace.exe` (or `npm run start`).
2. Click **Open Browser**. A real Chrome window opens with the portable profile. Log in to sites there once; the profile is saved in `data/chrome-profile/`.
3. Open the page you want the AI to work with.
4. MCP config is written automatically in the workspace folder. The default mode is `Auto-detect agents`. Open **MCP Setup** to pick `All agents` or `Claude Code + Freebuff CLI only`. Existing config is merged. If the agent asks to trust the project MCP config on first run, accept it once. **MCP Setup** shows the status, detected agents, and manual fallback config.
5. In the app terminal, go to your project folder and run your AI CLI, for example `claude` or `freebuff`.
6. Ask: "Open Chrome and read the current tab", "Read the current Chrome tab", or "Click the login button and fill the form." If Chrome is not open, the agent can call `browser_open` to start it (same as the **Open Browser** button).

If the browser is not open, the agent can call `browser_open` first. The MCP server launches Chrome with the same portable profile folder (`data/chrome-profile/`), so logins from **Open Browser** are reused.

Other agents can use the manual config shown in **MCP Setup**: an MCP stdio server with command `node` and the script path shown. The auto-written config files and folders are added to your project folder; add them to `.gitignore` if you do not want to commit them. Changing the mode does not remove files that were written before.

The MCP server connects to `http://127.0.0.1:9222` (Chrome DevTools Protocol). If you change `CDP_PORT` for the app, the auto-written config includes the matching `CDP_PORT` env.

## Browser tools

All tools that work on a tab accept an optional `tab` index from `browser_status`. Without `tab`, the tool uses the active (focused) tab, or `CDP_TAB_INDEX` if set.

| Tool | What it does |
| --- | --- |
| `browser_open` | Start the debug Chrome window, the same as the **Open Browser** button (uses the same portable profile). Reuses the window if it is already open. Option: `url` to open a page in a new tab. |
| `browser_status` | Show Chrome version and list open http/https tabs with index, title, URL, and active flag. |
| `browser_read_page` | Read a tab as clean Markdown or plain text. Options: `mode` (`markdown`/`text`), `max_chars`, `tab`. |
| `browser_get_selection` | Return the text selected in a tab. |
| `browser_screenshot` | Capture a PNG screenshot. Option: `full_page` (default viewport only). |
| `browser_navigate` | Navigate a tab to a URL (adds `https://` if the scheme is missing). |
| `browser_history` | `back`, `forward`, or `reload` a tab. |
| `browser_new_tab` | Open a new tab, optionally at a URL. |
| `browser_close_tab` | Close a tab (default: active tab). |
| `browser_activate_tab` | Bring a tab to the front and focus it. |
| `browser_click` | Click by CSS `selector`, visible `text`, or viewport `x`/`y`. Options: `button` (`left`/`right`/`middle`), `click_count`. Uses real Chrome mouse input. |
| `browser_hover` | Move the mouse over an element by CSS selector. |
| `browser_type` | Type into an input, textarea, or contenteditable element (or the focused element). Options: `selector`, `clear`, `submit` (press Enter). |
| `browser_press_key` | Press a key: Enter, Tab, Escape, Backspace, Delete, Insert, arrows, Home, End, PageUp/PageDown, Space, F1-F12, or a single character. Options: `modifiers` (`Alt`/`Control`/`Meta`/`Shift`). |
| `browser_select_option` | Choose an option in a `<select>` by `value` or `label`. |
| `browser_scroll` | Scroll the page (`direction`, `amount`) or scroll an element into view (`selector`). |
| `browser_wait` | Wait for `ms`, for a `selector` to appear, or for `text` to appear in the page body, up to `timeout_ms`. |
| `browser_evaluate` | Run JavaScript in the page and return the result as JSON. Option: `await_promise` (default true). |

### MCP environment variables

- `CDP_HOST` (default `127.0.0.1`) and `CDP_PORT` (default `9222`).
- `CHROME_PROFILE_DIR` (optional): Chrome profile folder used by `browser_open`. Default: `data/chrome-profile/` next to the app (when the server runs from `data/mcp/browser-mcp.mjs`).
- `CHROME_PATH` (optional): full path to Chrome if it is not in a standard location.
- `CDP_TAB_INDEX` (optional): force a fixed default tab index.
- `MAX_PAGE_CHARS` (default `100000`): upper limit for page/evaluate output.

## Security notes

The browser tools can now **change things** in Chrome, not only read. Use them only on pages and accounts you trust.

- `browser_click`, `browser_type`, `browser_press_key`, `browser_evaluate`, and the other action tools act with your logged-in browser session. An agent can submit forms, send messages, change settings, or make purchases if you ask it to or if it is tricked by page content.
- Page content is untrusted (prompt injection). A web page can contain text that tries to make the agent click or type something harmful. Review what the agent is doing and keep the write tools for tasks you intend.
- `browser_evaluate` gives full JavaScript access in the page context, including data the page can read.
- The Chrome debug port (`127.0.0.1:9222`) has no authentication. Keep it on localhost and close the debug Chrome window when not needed.
- The portable `data/chrome-profile/` folder holds your browser sessions and cookies for the debug Chrome. Treat the app folder like private data and do not share it. Never commit `data/`.
- The Electron window loads only local files; it does not embed websites, so no site sees an "unknown browser".
- The terminal runs a normal shell on your machine with your user rights. Run only AI agents you trust.

## Limitations

- The console panel keeps logs only while the app is running (last 500 entries, in memory). It captures logs after the app attaches to a tab; logs from before the app started are not available.
- API interception pauses requests in the browser while debug Chrome stays open. Close the debug Chrome window or click **Intercept: OFF** to release all paused calls. The `>|` button resumes one paused call per click (oldest first).
- Needs `node` on PATH for the MCP server.
- Does not handle native file chooser dialogs or browser-level permission prompts automatically. Downloads use Chrome's normal download UI.
- `browser_evaluate` runs in the page, not in Chrome's own settings pages or the browser UI.
- Very large full-page screenshots can exceed the image size your AI client accepts.
- One terminal tab in v1.
- Touch swipe scroll works on normal terminal output. Full-screen terminal apps (like `vim` or `less`) may handle touch input differently; use the quick keys bar there.
- Swipe scroll, pinch zoom, and long-press menu are tested with code checks only; test them on a real touch screen.
- Builds are unsigned; SmartScreen warns on first run.
- Tested on Windows with headless Chrome for the MCP part; the Electron UI self-test checks preload, xterm, workspace, PTY startup, and all three MCP setup modes. Real Chrome login, the MCP Setup dropdown in the UI, and the portable exe should be checked manually once.

## Project structure

```
main.js                Electron main: window, portable data, PTY, Chrome launcher, IPC, auto MCP setup
preload.js             Safe bridge between main and renderer
renderer/              Terminal UI (xterm.js assets in renderer/vendor/)
mcp/browser-mcp.mjs    Bundled MCP stdio server (copied to data/mcp/ at startup)
tests/electron-smoke.cjs  Checks node-pty inside Electron
tests/smoke.mjs        Checks all MCP tools with real headless Chrome
```

## Test

```bash
npm run smoke          # node-pty inside Electron
node tests/smoke.mjs   # MCP server + real headless Chrome
npx electron . --self-test  # hidden window: preload, xterm, workspace, PTY, auto MCP setup
```

## License

[MIT](LICENSE) © 2026 Atmecode.
