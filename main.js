// Local Browser Workspace - Electron main process.
// Portable terminal + launcher for a real Chrome debug window + MCP info.

const { app, BrowserWindow, ipcMain, clipboard, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');

const pty = require('node-pty');
const { createConsoleCapture } = require('./console-capture.js');

const DEFAULT_CDP_PORT = Number(process.env.CDP_PORT || 9222);
const IS_SELF_TEST = process.argv.includes('--self-test');

// ---------------------------------------------------------------------------
// Portable data folder
// ---------------------------------------------------------------------------

function portableRoot() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR;
  if (app.isPackaged) return path.dirname(app.getPath('exe'));
  return path.join(__dirname, 'dev-data');
}

const rootDir = portableRoot();
const dataDir = path.join(rootDir, 'data');
const configFile = path.join(dataDir, 'config.json');
const profileDir = path.join(dataDir, 'chrome-profile');

fs.mkdirSync(dataDir, { recursive: true });
app.setPath('userData', path.join(dataDir, 'electron'));

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile, 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveConfig(config) {
  try {
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2), 'utf8');
  } catch {
    // Ignore write errors (read-only folder, etc).
  }
}

const config = loadConfig();
if (!config.workspace || !fs.existsSync(config.workspace)) {
  config.workspace = os.homedir();
}
if (!Number.isInteger(config.cdpPort)) config.cdpPort = DEFAULT_CDP_PORT;

// MCP config targets. Mode: auto (detect), all, both (Claude + Freebuff).
const MCP_MODES = ['auto', 'all', 'both'];
if (!MCP_MODES.includes(config.mcpMode)) config.mcpMode = 'auto';

const MCP_TARGETS = [
  {
    id: 'freebuff',
    agent: 'Freebuff CLI',
    key: 'mcpServers',
    file: (ws) => path.join(ws, '.agents', 'mcp.json'),
    detect: { bin: 'freebuff', hint: '.agents' },
  },
  {
    id: 'claude',
    agent: 'Claude Code',
    key: 'mcpServers',
    file: (ws) => path.join(ws, '.mcp.json'),
    detect: { bin: 'claude', hint: '.mcp.json' },
  },
  {
    id: 'cursor',
    agent: 'Cursor',
    key: 'mcpServers',
    file: (ws) => path.join(ws, '.cursor', 'mcp.json'),
    detect: { bin: 'cursor', hint: '.cursor' },
  },
  {
    id: 'vscode',
    agent: 'VS Code (Copilot)',
    key: 'servers',
    file: (ws) => path.join(ws, '.vscode', 'mcp.json'),
    detect: { bin: 'code', hint: '.vscode' },
    stdioType: true,
  },
  {
    id: 'gemini',
    agent: 'Gemini CLI',
    key: 'mcpServers',
    file: (ws) => path.join(ws, '.gemini', 'settings.json'),
    detect: { bin: 'gemini', hint: '.gemini' },
  },
];

// Saved UI settings (theme, font size, touch mode).
function normalizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    theme: s.theme === 'light' ? 'light' : 'dark',
    fontSize: Number.isInteger(s.fontSize) ? Math.max(9, Math.min(28, s.fontSize)) : 13,
    touchMode: ['auto', 'on', 'off'].includes(s.touchMode) ? s.touchMode : 'auto',
    consoleOpen: s.consoleOpen === true,
    debugOpen: s.debugOpen === true,
  };
}

Object.assign(config, normalizeSettings(config));

function currentSettings() {
  return {
    theme: config.theme,
    fontSize: config.fontSize,
    touchMode: config.touchMode,
    consoleOpen: config.consoleOpen,
    debugOpen: config.debugOpen,
  };
}

// ---------------------------------------------------------------------------
// Chrome launcher
// ---------------------------------------------------------------------------

function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  let candidates = [];
  if (process.platform === 'win32') {
    candidates = [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
    ];
  } else if (process.platform === 'darwin') {
    candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
  } else {
    candidates = [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ];
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Ignore.
    }
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cdpBase() {
  return `http://127.0.0.1:${config.cdpPort}`;
}

async function isBrowserReady() {
  try {
    const res = await fetch(cdpBase() + '/json/version');
    return res.ok;
  } catch {
    return false;
  }
}

let cachedTabs = [];

async function browserStatus() {
  if (!(await isBrowserReady())) {
    return {
      ready: false,
      port: config.cdpPort,
      profileDir,
      tabs: [],
      message: 'Chrome debug is not running.',
    };
  }
  let browser = 'Chrome';
  let tabs = [];
  try {
    const version = await fetch(cdpBase() + '/json/version').then((r) => r.json());
    browser = version.Browser || browser;
    const targets = await fetch(cdpBase() + '/json/list').then((r) => r.json());
    tabs = (Array.isArray(targets) ? targets : [])
      .filter((t) => t && t.type === 'page' && typeof t.url === 'string' && /^https?:\/\//i.test(t.url))
      .map((t) => ({ title: t.title || '', url: t.url }));
    cachedTabs = tabs;
  } catch {
    // Keep partial data.
  }
  return {
    ready: true,
    port: config.cdpPort,
    profileDir,
    browser,
    tabs,
    message: 'Chrome debug is running.',
  };
}

async function openBrowser() {
  if (await isBrowserReady()) {
    return { ok: true, alreadyOpen: true, port: config.cdpPort };
  }

  const chromePath = findChrome();
  if (!chromePath) {
    return {
      ok: false,
      error: 'Google Chrome was not found. Install Chrome or set CHROME_PATH.',
    };
  }

  fs.mkdirSync(profileDir, { recursive: true });

  const args = [
    `--remote-debugging-port=${config.cdpPort}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
  ];

  try {
    const child = spawn(chromePath, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch (err) {
    return { ok: false, error: 'Failed to start Chrome: ' + (err && err.message ? err.message : String(err)) };
  }

  for (let i = 0; i < 100; i++) {
    await sleep(150);
    if (await isBrowserReady()) {
      return { ok: true, alreadyOpen: false, port: config.cdpPort };
    }
  }
  return {
    ok: false,
    error: `Chrome did not open the debug port ${config.cdpPort} in time.`,
  };
}

// ---------------------------------------------------------------------------
// Terminal (PTY)
// ---------------------------------------------------------------------------

let ptyProcess = null;
let ptySize = { cols: 100, rows: 30 };
let mainWindow = null;

function shellCommand() {
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return { file: comspec, args: [] };
  }
  return { file: process.env.SHELL || '/bin/bash', args: ['-l'] };
}

function cleanEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  return env;
}

function killTerminal() {
  if (ptyProcess) {
    const proc = ptyProcess;
    ptyProcess = null;
    try {
      proc.kill();
    } catch {
      // Ignore.
    }
  }
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

const consoleCapture = createConsoleCapture({
  port: config.cdpPort,
  onEntry: (entry) => sendToRenderer('console:entry', entry),
  onStatus: (status) => sendToRenderer('console:status', status),
  onNetwork: (entry) => sendToRenderer('network:entry', entry),
});

function startTerminal(size) {
  killTerminal();
  if (size && Number.isInteger(size.cols) && Number.isInteger(size.rows)) {
    ptySize = {
      cols: Math.max(20, Math.min(500, size.cols)),
      rows: Math.max(5, Math.min(200, size.rows)),
    };
  }

  const workspace = config.workspace;
  const { file, args } = shellCommand();

  const proc = pty.spawn(file, args, {
    name: 'xterm-256color',
    cols: ptySize.cols,
    rows: ptySize.rows,
    cwd: workspace,
    env: cleanEnv(),
  });
  ptyProcess = proc;

  proc.onData((data) => {
    // Ignore late output from a terminal that was replaced by Restart.
    if (ptyProcess === proc) sendToRenderer('terminal:data', data);
  });
  proc.onExit((event) => {
    // Silent exit when the user restarted or changed workspace.
    if (ptyProcess !== proc) return;
    ptyProcess = null;
    sendToRenderer('terminal:exit', { exitCode: event ? event.exitCode : null });
  });

  return { cwd: workspace, shell: path.basename(file) };
}

let cachedMcpServerPath = null;

// Copy the bundled MCP server into the portable data folder so the config
// points to a stable path (the packaged resources path changes on each run).
function mcpServerPath() {
  if (cachedMcpServerPath) return cachedMcpServerPath;
  const source = app.isPackaged
    ? path.join(process.resourcesPath, 'mcp', 'browser-mcp.mjs')
    : path.join(__dirname, 'mcp', 'browser-mcp.mjs');
  const dest = path.join(dataDir, 'mcp', 'browser-mcp.mjs');
  try {
    if (path.resolve(source) !== path.resolve(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const src = fs.readFileSync(source);
      let same = false;
      try {
        same = fs.readFileSync(dest).equals(src);
      } catch {
        same = false;
      }
      if (!same) fs.writeFileSync(dest, src);
    }
    cachedMcpServerPath = dest;
  } catch {
    cachedMcpServerPath = source;
  }
  return cachedMcpServerPath;
}

function mcpEntry() {
  const entry = { command: 'node', args: [mcpServerPath()] };
  if (config.cdpPort !== DEFAULT_CDP_PORT) {
    entry.env = { CDP_PORT: String(config.cdpPort) };
  }
  return entry;
}

let autoSetupResult = { ok: false, workspace: null, mode: 'auto', detected: [], files: [] };

// Find an executable on PATH without spawning a shell.
function binaryOnPath(name) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      try {
        if (fs.statSync(path.join(dir, name + ext)).isFile()) return true;
      } catch {
        // Ignore missing entries.
      }
    }
  }
  return false;
}

// An agent is detected when its CLI is on PATH or the workspace has its config folder/file.
function detectedMcpTargets(workspace) {
  return MCP_TARGETS.filter((target) => {
    if (binaryOnPath(target.detect.bin)) return true;
    try {
      return fs.existsSync(path.join(workspace, target.detect.hint));
    } catch {
      return false;
    }
  }).map((target) => target.id);
}

function writeMcpConfig(file, key, entry) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let doc = {};
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file, 'utf8').trim();
      if (raw) {
        doc = JSON.parse(raw);
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
          return { ok: false, created: false, updated: false, error: 'Existing file is not a JSON object.' };
        }
      }
    }
    if (!doc[key] || typeof doc[key] !== 'object' || Array.isArray(doc[key])) {
      doc[key] = {};
    }
    const before = JSON.stringify(doc[key]['local-browser-cdp']);
    if (before !== JSON.stringify(entry)) {
      doc[key]['local-browser-cdp'] = entry;
      fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n', 'utf8');
      return { ok: true, created: before === undefined, updated: before !== undefined };
    }
    return { ok: true, created: false, updated: false };
  } catch (err) {
    return {
      ok: false,
      created: false,
      updated: false,
      error: err && err.message ? err.message : String(err),
    };
  }
}

// Write MCP config into the workspace for the selected agents.
// Existing files are merged; the local-browser-cdp entry is updated in place.
// Files of agents that are not selected are left alone (never deleted).
function autoSetupMcp(workspace, mode) {
  const mcpMode = MCP_MODES.includes(mode) ? mode : config.mcpMode;
  const detected = detectedMcpTargets(workspace);
  let selected;
  if (mcpMode === 'all') selected = MCP_TARGETS.map((target) => target.id);
  else if (mcpMode === 'both') selected = ['freebuff', 'claude'];
  else selected = detected;

  const baseEntry = mcpEntry();
  const files = MCP_TARGETS.filter((target) => selected.includes(target.id)).map((target) => {
    const entry = target.stdioType ? { type: 'stdio', ...baseEntry } : baseEntry;
    const file = target.file(workspace);
    const result = writeMcpConfig(file, target.key, entry);
    return { id: target.id, agent: target.agent, path: file, ...result };
  });
  autoSetupResult = { ok: files.every((f) => f.ok), workspace, mode: mcpMode, detected, files };
  return autoSetupResult;
}

function mcpInfo() {
  const serverPath = mcpServerPath();
  const entry = mcpEntry();

  const jsonConfig = JSON.stringify({ mcpServers: { 'local-browser-cdp': entry } }, null, 2);

  const claudeCommand = `claude mcp add local-browser-cdp -- node "${serverPath}"`;

  return { serverPath, jsonConfig, claudeCommand, mcpMode: config.mcpMode, autoSetup: autoSetupResult };
}

// ---------------------------------------------------------------------------
// Folder picker (in-app, folders only)
// ---------------------------------------------------------------------------

const HIDDEN_FOLDER_NAMES = new Set(['System Volume Information', '$RECYCLE.BIN', 'Recovery']);

function isHiddenFolder(name) {
  return name.startsWith('.') || name.startsWith('$') || HIDDEN_FOLDER_NAMES.has(name);
}

function listDrives() {
  if (process.platform !== 'win32') return [{ label: '/', path: '/' }];
  const drives = [];
  for (let code = 65; code <= 90; code++) {
    const letter = String.fromCharCode(code);
    const drive = `${letter}:\\`;
    try {
      if (fs.existsSync(drive)) drives.push({ label: `${letter}:`, path: drive });
    } catch {
      // Skip drives that cannot be read.
    }
  }
  return drives;
}

function isDirectoryPath(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function listFolders(dir) {
  let target = typeof dir === 'string' && dir.trim() ? path.resolve(dir.trim()) : os.homedir();
  if (!isDirectoryPath(target)) target = os.homedir();

  const entries = [];
  let error = '';
  try {
    for (const dirent of fs.readdirSync(target, { withFileTypes: true })) {
      let isDir = dirent.isDirectory();
      if (!isDir && dirent.isSymbolicLink()) isDir = isDirectoryPath(path.join(target, dirent.name));
      if (!isDir) continue;
      entries.push({ name: dirent.name, path: path.join(target, dirent.name), hidden: isHiddenFolder(dirent.name) });
    }
  } catch (err) {
    error = err && err.message ? err.message : String(err);
  }

  entries.sort((a, b) => {
    if (a.hidden !== b.hidden) return a.hidden ? 1 : -1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  const parent = path.dirname(target);
  return {
    dir: target,
    parent: parent && parent !== target ? parent : '',
    drives: listDrives(),
    entries,
    error,
  };
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function registerIpc() {
  ipcMain.handle('workspace:get', () => ({ cwd: config.workspace }));

  ipcMain.handle('workspace:list', (_event, dir) => listFolders(dir));

  ipcMain.handle('workspace:set', (_event, dir) => {
    const target = typeof dir === 'string' && dir.trim() ? path.resolve(dir.trim()) : '';
    if (!target || !isDirectoryPath(target)) {
      return { ok: false, cwd: config.workspace, error: 'Folder not found' };
    }
    config.workspace = target;
    saveConfig(config);
    autoSetupMcp(config.workspace);
    killTerminal();
    return { ok: true, cwd: config.workspace, autoSetup: autoSetupResult };
  });

  ipcMain.handle('terminal:start', (_event, size) => {
    try {
      return { ok: true, ...startTerminal(size) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.on('terminal:write', (_event, data) => {
    if (ptyProcess && typeof data === 'string') ptyProcess.write(data);
  });

  ipcMain.on('terminal:resize', (_event, size) => {
    if (!size || !Number.isInteger(size.cols) || !Number.isInteger(size.rows)) return;
    const cols = Math.max(20, Math.min(500, size.cols));
    const rows = Math.max(5, Math.min(200, size.rows));
    ptySize = { cols, rows };
    try {
      if (ptyProcess) ptyProcess.resize(cols, rows);
    } catch {
      // Ignore.
    }
  });

  ipcMain.handle('browser:open', async () => {
    try {
      return await openBrowser();
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('browser:status', async () => {
    try {
      return await browserStatus();
    } catch (err) {
      return { ready: false, error: err && err.message ? err.message : String(err), tabs: [] };
    }
  });

  ipcMain.handle('console:snapshot', () => ({
    ...consoleCapture.status(),
    entries: consoleCapture.snapshot(),
  }));

  ipcMain.handle('console:clear', () => {
    consoleCapture.clear();
    return true;
  });

  ipcMain.handle('network:snapshot', () => consoleCapture.networkSnapshot());

  ipcMain.handle('network:clear', () => {
    consoleCapture.clearNetwork();
    return true;
  });

  ipcMain.handle('intercept:state', () => consoleCapture.interceptState());

  ipcMain.handle('intercept:set', (_event, enabled) => consoleCapture.setIntercept(enabled === true));

  ipcMain.handle('intercept:continue', () => consoleCapture.continuePaused());

  ipcMain.handle('browser:reloadActive', () => consoleCapture.reloadActivePage());

  ipcMain.handle('mcp:info', () => mcpInfo());

  ipcMain.handle('mcp:setMode', (_event, mode) => {
    if (!MCP_MODES.includes(mode)) return { ...mcpInfo(), ok: false };
    config.mcpMode = mode;
    saveConfig(config);
    autoSetupMcp(config.workspace);
    return { ...mcpInfo(), ok: true };
  });

  ipcMain.handle('settings:get', () => currentSettings());

  ipcMain.handle('settings:set', (_event, patch) => {
    const next = normalizeSettings({ ...currentSettings(), ...(patch && typeof patch === 'object' ? patch : {}) });
    config.theme = next.theme;
    config.fontSize = next.fontSize;
    config.touchMode = next.touchMode;
    config.consoleOpen = next.consoleOpen;
    config.debugOpen = next.debugOpen;
    saveConfig(config);
    return currentSettings();
  });

  ipcMain.handle('window:toggleFullscreen', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const next = !mainWindow.isFullScreen();
    mainWindow.setFullScreen(next);
    return next;
  });

  ipcMain.handle('clipboard:write', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('clipboard:read', () => clipboard.readText());
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 720,
    minWidth: 420,
    minHeight: 360,
    show: !IS_SELF_TEST,
    backgroundColor: '#0f1115',
    title: 'Local Browser Workspace',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.on('closed', () => {
    killTerminal();
    mainWindow = null;
  });
}

async function runSelfTest(win) {
  let failed = 0;
  const check = (name, ok, extra = '') => {
    if (ok) console.log(`PASS ${name}`);
    else {
      failed += 1;
      console.log(`FAIL ${name}${extra ? ' - ' + extra : ''}`);
    }
  };

  try {
    await new Promise((resolve) => {
      if (win.webContents.isLoading()) win.webContents.once('did-finish-load', resolve);
      else resolve();
    });
    await sleep(1800);

    const result = await win.webContents.executeJavaScript(`(async () => {
      const termEl = document.querySelector('.xterm');
      const info = await window.workspace.mcpInfo();
      const ws = await window.workspace.getWorkspace();
      const browser = await window.workspace.browserStatus();
      const settings = await window.workspace.getSettings();
      return {
        hasApi: typeof window.workspace === 'object',
        hasTerminalLib: typeof window.Terminal === 'function',
        hasFitLib: typeof window.FitAddon === 'object' && !!window.FitAddon.FitAddon,
        hasTerminalDom: !!termEl,
        workspaceText: document.getElementById('workspacePath').textContent,
        workspaceCwd: ws && ws.cwd,
        mcpServerPath: info && info.serverPath,
        jsonConfigValid: (() => { try { return !!JSON.parse(info.jsonConfig).mcpServers; } catch { return false; } })(),
        autoSetup: info && info.autoSetup,
        browserReady: !!(browser && browser.ready),
        settings,
        hasTouchBar: !!document.getElementById('touchBar'),
        hasThemeToggle: !!document.getElementById('themeToggle'),
        hasTouchMenu: !!document.getElementById('touchMenu'),
        hasMcpMode: !!document.getElementById('mcpMode'),
        hasGearMenu:
          !!document.getElementById('gearToggle') &&
          !!document.querySelector('#gearToggle svg') &&
          !!document.getElementById('gearMenu'),
        gearToggleWorks: (() => {
          const toggle = document.getElementById('gearToggle');
          const menu = document.getElementById('gearMenu');
          if (!toggle || !menu) return false;
          toggle.click();
          const opened = !menu.classList.contains('hidden');
          toggle.click();
          const closed = menu.classList.contains('hidden');
          return opened && closed;
        })(),
        hasPicker: !!document.getElementById('picker') && !!document.getElementById('pickerList'),
        hasConsoleToggle: !!document.getElementById('consoleToggle') && !!document.querySelector('#consoleToggle svg'),
        hasConsolePanel: !!document.getElementById('consolePanel') && !!document.getElementById('consoleList'),
        hasDebugToggle: !!document.getElementById('debugToggle') && !!document.querySelector('#debugToggle svg'),
        hasDebugPanel: !!document.getElementById('debugPanel') && !!document.getElementById('debugList'),
        hasInterceptToggle: !!document.getElementById('debugIntercept'),
        hasContinueButton: !!document.getElementById('debugContinue') && !!document.querySelector('#debugContinue svg'),
        interceptStateOk: await window.workspace.getInterceptState()
          .then((s) => !!s && typeof s.enabled === 'boolean' && typeof s.paused === 'number')
          .catch(() => false),
        continueApiOk: await window.workspace.continueInterceptPaused()
          .then((res) => !!res && res.ok === true && typeof res.paused === 'number' && res.continued <= 1)
          .catch(() => false),
        networkSnapshotOk: await window.workspace.getNetworkSnapshot()
          .then((list) => Array.isArray(list))
          .catch(() => false),
        reloadActiveApiOk: await window.workspace.reloadActiveBrowserPage()
          .then((res) => !!res && typeof res.ok === 'boolean')
          .catch(() => false),
        debugRightOfConsole: (() => {
          const c = document.getElementById('consoleToggle');
          const d = document.getElementById('debugToggle');
          return !!c && !!d && !!(c.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING);
        })(),
        restartAfterChange: (() => {
          const c = document.getElementById('changeWorkspace');
          const r = document.getElementById('restartTerminal');
          return !!c && !!r && c.parentElement === r.parentElement && !!(c.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING);
        })(),
        currentRowCss: (() => {
          const sheet = [...document.styleSheets].find((s) => (s.href || '').endsWith('styles.css'));
          if (!sheet) return false;
          try {
            return [...sheet.cssRules].some((rule) => rule.selectorText === '.network-item.current .network-line');
          } catch {
            return false;
          }
        })(),
        fullscreenLabel: (document.getElementById('fullscreenToggle') || {}).textContent || '',
        consoleSnapshotOk: await window.workspace.getConsoleSnapshot()
          .then((snap) => !!snap && Array.isArray(snap.entries))
          .catch(() => false),
        consoleToggleWorks: await (async () => {
          const before = await window.workspace.getSettings();
          const saved = await window.workspace.setSettings({ consoleOpen: true });
          const after = await window.workspace.getSettings();
          await window.workspace.setSettings({ consoleOpen: before.consoleOpen === true });
          return !!(saved && saved.consoleOpen === true && after && after.consoleOpen === true);
        })().catch(() => false),
        debugToggleWorks: await (async () => {
          const before = await window.workspace.getSettings();
          const saved = await window.workspace.setSettings({ debugOpen: true });
          const after = await window.workspace.getSettings();
          await window.workspace.setSettings({ debugOpen: before.debugOpen === true });
          return !!(saved && saved.debugOpen === true && after && after.debugOpen === true);
        })().catch(() => false),
        themeApplied: document.body.dataset.theme,
      };
    })()`);

    const fsExists = (p) => {
      try {
        return !!p && fs.existsSync(p);
      } catch {
        return false;
      }
    };

    check('renderer exposes preload API', result.hasApi);
    check('xterm library loaded', result.hasTerminalLib);
    check('xterm fit addon loaded', result.hasFitLib);
    check('terminal opened in DOM', result.hasTerminalDom);
    check('workspace path shown', !!result.workspaceText && result.workspaceText === result.workspaceCwd, result.workspaceText);
    check('mcp server file exists', fsExists(result.mcpServerPath), result.mcpServerPath || '');
    check('mcp config JSON is valid', result.jsonConfigValid);
    const autoSetup = result.autoSetup || { files: [] };
    const setupRan =
      autoSetup.workspace === result.workspaceCwd &&
      typeof autoSetup.ok === 'boolean' &&
      MCP_MODES.includes(autoSetup.mode) &&
      Array.isArray(autoSetup.detected) &&
      Array.isArray(autoSetup.files);
    check('mcp auto-setup ran for the workspace', setupRan, JSON.stringify(autoSetup));

    const readEntry = (file, key) => {
      try {
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        const entry = doc[key] && doc[key]['local-browser-cdp'];
        if (!entry || !Array.isArray(entry.args) || entry.args[0] !== result.mcpServerPath) return null;
        return entry;
      } catch {
        return null;
      }
    };

    const tmpAll = fs.mkdtempSync(path.join(dataDir, 'selftest-all-'));
    const tmpAuto = fs.mkdtempSync(path.join(dataDir, 'selftest-auto-'));
    try {
      const all = autoSetupMcp(tmpAll, 'all');
      let allValid = all.ok === true && all.files.length === 5;
      for (const file of all.files) {
        const vscode = file.id === 'vscode';
        const entry = readEntry(file.path, vscode ? 'servers' : 'mcpServers');
        if (!file.ok || !entry) allValid = false;
        if (vscode && entry && entry.type !== 'stdio') allValid = false;
      }
      check('mcp all mode writes configs for 5 agents', allValid, JSON.stringify(all.files));

      fs.mkdirSync(path.join(tmpAuto, '.cursor'));
      const auto = autoSetupMcp(tmpAuto, 'auto');
      const autoValid =
        auto.detected.includes('cursor') &&
        auto.files.some((f) => f.id === 'cursor' && f.ok) &&
        !!readEntry(path.join(tmpAuto, '.cursor', 'mcp.json'), 'mcpServers');
      check('mcp auto mode writes config only for detected agent', autoValid, JSON.stringify(auto));

      const both = autoSetupMcp(tmpAuto, 'both');
      const bothValid =
        both.ok === true &&
        both.files.length === 2 &&
        both.files.map((f) => f.id).sort().join(',') === 'claude,freebuff';
      check('mcp both mode writes Freebuff and Claude configs', bothValid, JSON.stringify(both.files));

      // Folder picker: only folders, sorted, hidden folders flagged (not dropped).
      const tmpList = fs.mkdtempSync(path.join(dataDir, 'selftest-list-'));
      try {
        fs.mkdirSync(path.join(tmpList, 'zeta'));
        fs.mkdirSync(path.join(tmpList, 'Alpha'));
        fs.mkdirSync(path.join(tmpList, '.hidden'));
        fs.writeFileSync(path.join(tmpList, 'file.txt'), 'x');
        const listed = listFolders(tmpList);
        const names = listed.entries.map((e) => e.name);
        const listValid =
          listed.dir === tmpList &&
          names.join(',') === 'Alpha,zeta,.hidden' &&
          listed.entries.find((e) => e.name === '.hidden').hidden === true &&
          listed.entries.some((e) => e.name === 'Alpha' && e.hidden === false) &&
          Array.isArray(listed.drives) &&
          listed.error === '';
        check('folder picker lists only folders, sorted, flags hidden', listValid, JSON.stringify(listed));
      } finally {
        try {
          fs.rmSync(tmpList, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors.
        }
      }
    } finally {
      try {
        fs.rmSync(tmpAll, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors.
      }
      try {
        fs.rmSync(tmpAuto, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors.
      }
      autoSetupMcp(config.workspace);
    }
    const settings = result.settings || {};
    const settingsValid =
      ['dark', 'light'].includes(settings.theme) &&
      Number.isInteger(settings.fontSize) &&
      ['auto', 'on', 'off'].includes(settings.touchMode);
    check('ui settings load', settingsValid, JSON.stringify(settings));
    check('theme applied to body', result.themeApplied === settings.theme, String(result.themeApplied));
        check('touch controls present',
      result.hasTouchBar && result.hasThemeToggle && result.hasTouchMenu && result.hasMcpMode
    );
    check('settings gear menu present and toggles', result.hasGearMenu && result.gearToggleWorks);
    check('folder picker present', result.hasPicker);
    check('console panel and toggle present', result.hasConsoleToggle && result.hasConsolePanel);
    check('console log buffer is reachable', result.consoleSnapshotOk);
    check('console toggle setting persists', result.consoleToggleWorks);
    check('debug toggle and panel present', result.hasDebugToggle && result.hasDebugPanel);
    check('debug intercept toggle present', result.hasInterceptToggle);
    check('debug continue button present', result.hasContinueButton);
    check('intercept state API is reachable', result.interceptStateOk);
    check('continue API is reachable', result.continueApiOk);
    check('network request buffer is reachable', result.networkSnapshotOk);
    check('reload active browser API is reachable', result.reloadActiveApiOk);
    check('debug toggle sits right of console toggle', result.debugRightOfConsole);
    check('debug toggle setting persists', result.debugToggleWorks);
    check('restart button sits next to change button', result.restartAfterChange);
    check('paused next row highlight style present on first line only', result.currentRowCss);
    check('fullscreen button label is [ ]', result.fullscreenLabel.trim() === '[ ]', result.fullscreenLabel);
    check('pty process started', !!ptyProcess);
    check('browser status is reachable', typeof result.browserReady === 'boolean');
  } catch (err) {
    failed += 1;
    console.log('FAIL self-test error: ' + (err && err.stack ? err.stack : String(err)));
  }

  console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILURE(S)`);
  return failed === 0 ? 0 : 1;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    mcpServerPath();
    autoSetupMcp(config.workspace);
    registerIpc();
    createWindow();
    consoleCapture.start();
    if (IS_SELF_TEST) {
      const code = await runSelfTest(mainWindow);
      app.exit(code);
    }
  });

  app.on('window-all-closed', () => {
    killTerminal();
    app.quit();
  });

  app.on('before-quit', () => {
    consoleCapture.stop();
    killTerminal();
  });
}
