#!/usr/bin/env node
// MCP stdio server for Local Browser (Option B: Chrome DevTools Protocol).
// No extension and no local bridge. It talks to Chrome directly on 127.0.0.1.
// Needs Node.js 22+ (built-in fetch and WebSocket).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) process.env[key] = value;
  }
}

loadEnv(path.join(__dirname, '.env'));

const CDP_HOST = process.env.CDP_HOST || '127.0.0.1';
const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const CDP_BASE = `http://${CDP_HOST}:${CDP_PORT}`;
// Same profile folder the app uses: <root>/data/chrome-profile (this file lives in <root>/data/mcp).
const PROFILE_DIR = process.env.CHROME_PROFILE_DIR || path.resolve(__dirname, '..', 'chrome-profile');
const FIXED_TAB_INDEX = (() => {
  const raw = process.env.CDP_TAB_INDEX;
  if (raw === undefined || String(raw).trim() === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
})();
const MAX_PAGE_CHARS = Math.max(1000, Number(process.env.MAX_PAGE_CHARS || 100000));
const DEFAULT_MAX_CHARS = Math.min(50000, MAX_PAGE_CHARS);

if (typeof fetch !== 'function' || typeof WebSocket !== 'function') {
  console.error('This server needs Node.js 22 or newer (built-in fetch and WebSocket).');
  process.exit(1);
}

const TAB_PROP = {
  type: 'integer',
  minimum: 0,
  description: 'Tab index from browser_status. Default: the active (focused) tab, or CDP_TAB_INDEX if set.',
};

const TOOLS = [
  {
    name: 'browser_open',
    description:
      'Open (start) the debug Chrome browser window. Same as the "Open Browser" button in Local Browser Workspace. If the debug browser is already running, it reuses it. Optionally open a URL in a new tab.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Optional URL to open in a new tab after starting Chrome.' },
      },
    },
  },
  {
    name: 'browser_status',
    description:
      'Check the connection to Chrome DevTools Protocol and list open http/https tabs with index, title, URL, and active flag. Use the listed index for the "tab" argument of other tools.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'browser_read_page',
    description:
      'Read an open Chrome tab through Chrome DevTools Protocol and return its visible content as clean Markdown or plain text.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['markdown', 'text'],
          description: 'Output format. Default: markdown.',
        },
        max_chars: {
          type: 'integer',
          minimum: 1000,
          maximum: MAX_PAGE_CHARS,
          description: `Maximum characters to return. Default: ${DEFAULT_MAX_CHARS}.`,
        },
        tab: TAB_PROP,
      },
    },
  },
  {
    name: 'browser_get_selection',
    description: 'Return the text the user has selected in an open Chrome tab.',
    inputSchema: {
      type: 'object',
      properties: { tab: TAB_PROP },
    },
  },
  {
    name: 'browser_screenshot',
    description: 'Capture a PNG screenshot of a Chrome tab and return it as an image. Use full_page=true to capture the whole scrollable page.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: TAB_PROP,
        full_page: {
          type: 'boolean',
          description: 'Capture the full page instead of the visible viewport. Default: false.',
        },
      },
    },
  },
  {
    name: 'browser_navigate',
    description: 'Navigate a tab to a URL. If the scheme is missing, https:// is added.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Destination URL.' },
        tab: TAB_PROP,
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_history',
    description: 'Go back, go forward, or reload a Chrome tab.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['back', 'forward', 'reload'] },
        tab: TAB_PROP,
      },
      required: ['action'],
    },
  },
  {
    name: 'browser_new_tab',
    description: 'Open a new Chrome tab, optionally at a URL, and return its tab index.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Optional URL to open.' },
      },
    },
  },
  {
    name: 'browser_close_tab',
    description: 'Close a Chrome tab. Default: the active tab.',
    inputSchema: {
      type: 'object',
      properties: { tab: TAB_PROP },
    },
  },
  {
    name: 'browser_activate_tab',
    description: 'Bring a Chrome tab to the front and focus it.',
    inputSchema: {
      type: 'object',
      properties: { tab: TAB_PROP },
      required: ['tab'],
    },
  },
  {
    name: 'browser_click',
    description:
      'Click an element in a tab by CSS selector, by visible text, or by viewport coordinates (x, y). Uses real Chrome mouse input.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: TAB_PROP,
        selector: { type: 'string', description: 'CSS selector of the element to click.' },
        text: { type: 'string', description: 'Visible text of a link or button to click.' },
        x: { type: 'number', description: 'Viewport X coordinate (use with y).' },
        y: { type: 'number', description: 'Viewport Y coordinate (use with x).' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button. Default: left.' },
        click_count: { type: 'integer', minimum: 1, maximum: 3, description: 'Number of clicks. Default: 1.' },
      },
    },
  },
  {
    name: 'browser_hover',
    description: 'Move the mouse over an element (CSS selector).',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector of the element to hover.' },
        tab: TAB_PROP,
      },
      required: ['selector'],
    },
  },
  {
    name: 'browser_type',
    description:
      'Type text into an input, textarea, or contenteditable element (or the currently focused element). Optionally clear it first and press Enter after typing.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to type.' },
        selector: { type: 'string', description: 'CSS selector of the element to focus first.' },
        clear: { type: 'boolean', description: 'Clear the existing value before typing. Default: false.' },
        submit: { type: 'boolean', description: 'Press Enter after typing. Default: false.' },
        tab: TAB_PROP,
      },
      required: ['text'],
    },
  },
  {
    name: 'browser_press_key',
    description:
      'Press a keyboard key in a tab: Enter, Tab, Escape, Backspace, Delete, Insert, ArrowUp/Down/Left/Right, Home, End, PageUp/PageDown, Space, F1-F12, or a single character.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Key name or single character.' },
        modifiers: {
          type: 'array',
          items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] },
          description: 'Optional modifier keys held while pressing.',
        },
        tab: TAB_PROP,
      },
      required: ['key'],
    },
  },
  {
    name: 'browser_scroll',
    description: 'Scroll the page in a direction, or scroll a specific element into view.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Scroll direction. Default: down.' },
        amount: { type: 'integer', description: 'Pixels to scroll. Default: 600.' },
        selector: { type: 'string', description: 'Optional CSS selector to scroll into view instead.' },
        tab: TAB_PROP,
      },
    },
  },
  {
    name: 'browser_select_option',
    description: 'Choose an option in a <select> element by value or visible label.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector of the <select> element.' },
        value: { type: 'string', description: 'Option value to select.' },
        label: { type: 'string', description: 'Visible option label to select.' },
        tab: TAB_PROP,
      },
      required: ['selector'],
    },
  },
  {
    name: 'browser_wait',
    description:
      'Wait for a number of milliseconds, for a CSS selector to exist, or for text to appear in the page body. Polls until timeout_ms.',
    inputSchema: {
      type: 'object',
      properties: {
        ms: { type: 'integer', minimum: 0, maximum: 30000, description: 'Fixed wait in milliseconds.' },
        selector: { type: 'string', description: 'Wait until this CSS selector exists.' },
        text: { type: 'string', description: 'Wait until the page body contains this text.' },
        timeout_ms: { type: 'integer', minimum: 1000, maximum: 30000, description: 'Maximum wait. Default: 10000.' },
        tab: TAB_PROP,
      },
    },
  },
  {
    name: 'browser_evaluate',
    description:
      'Run JavaScript in the page and return the result (JSON-serialized). Gives full page scripting access; use with care on pages with sensitive data.',
    inputSchema: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'JavaScript expression or code to run in the page.' },
        await_promise: { type: 'boolean', description: 'Wait for a returned Promise to resolve. Default: true.' },
        tab: TAB_PROP,
      },
      required: ['expression'],
    },
  },
];

// ---------------------------------------------------------------------------
// CDP client
// ---------------------------------------------------------------------------

function chromeHint() {
  return `Cannot reach Chrome DevTools Protocol at ${CDP_BASE}. Call browser_open to start the debug Chrome window, or click "Open Browser" in the app.`;
}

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

async function canReachCdp(timeoutMs = 2000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(CDP_BASE + '/json/version', { signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Same behavior as the app's Open Browser button.
async function openDebugBrowser() {
  if (await canReachCdp()) return { ok: true, alreadyOpen: true };

  const chromePath = findChrome();
  if (!chromePath) {
    return { ok: false, error: 'Google Chrome was not found. Install Chrome or set CHROME_PATH.' };
  }

  try {
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
  } catch (err) {
    return { ok: false, error: 'Cannot create profile folder: ' + (err && err.message ? err.message : String(err)) };
  }

  const args = [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE_DIR}`,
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
    if (await canReachCdp()) return { ok: true, alreadyOpen: false };
  }
  return { ok: false, error: `Chrome did not open the debug port ${CDP_PORT} in time.` };
}

async function fetchJson(pathname, timeoutMs = 3000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(CDP_BASE + pathname, { signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`Timed out after ${timeoutMs} ms while calling Chrome DevTools Protocol at ${CDP_BASE}.`);
    }
    throw new Error(chromeHint());
  } finally {
    clearTimeout(timer);
  }
}

async function listPageTabs() {
  const targets = await fetchJson('/json/list');
  if (!Array.isArray(targets)) return [];
  return targets
    .filter((t) => t && t.type === 'page' && typeof t.url === 'string' && /^https?:\/\//i.test(t.url))
    .map((t, index) => ({
      index,
      id: t.id,
      title: t.title || '',
      url: t.url,
      webSocketDebuggerUrl: t.webSocketDebuggerUrl,
    }));
}

async function tabState(tab) {
  try {
    const value = await cdpEvaluate(
      tab.webSocketDebuggerUrl,
      "({ focused: document.hasFocus(), visible: document.visibilityState === 'visible' })",
      1500
    );
    return {
      focused: !!(value && value.focused),
      visible: !!(value && value.visible),
    };
  } catch {
    return { focused: false, visible: false };
  }
}

async function withActiveFlags(tabs) {
  const states = await Promise.all(tabs.map((tab) => tabState(tab)));
  let activeIndex = states.findIndex((s) => s.focused);
  if (activeIndex < 0) activeIndex = states.findIndex((s) => s.visible);
  if (activeIndex < 0 && tabs.length > 0) activeIndex = 0;
  return tabs.map((tab, i) => ({ ...tab, active: i === activeIndex, focused: states[i].focused }));
}

async function pickTab(args) {
  const tabs = await listPageTabs();
  if (tabs.length === 0) {
    throw new Error('Chrome has no open http/https tabs. Open a page in the debug Chrome window first.');
  }

  let index;
  if (args && args.tab !== undefined && args.tab !== null) {
    index = Number(args.tab);
    if (!Number.isInteger(index) || index < 0) {
      throw new Error('The "tab" argument must be a non-negative integer.');
    }
  } else if (FIXED_TAB_INDEX !== null) {
    index = FIXED_TAB_INDEX;
  } else {
    const flagged = await withActiveFlags(tabs);
    index = flagged.findIndex((t) => t.active);
    if (index < 0) index = 0;
  }

  if (index >= tabs.length) {
    const list = tabs.map((t) => `[${t.index}] ${t.title || '(no title)'} - ${t.url}`).join('\n');
    throw new Error(`Tab index ${index} is out of range. Open tabs:\n${list}`);
  }
  if (!tabs[index].webSocketDebuggerUrl) {
    throw new Error('Chrome tab has no WebSocket debugger URL.');
  }
  return tabs[index];
}

function cdpSend(wsUrl, method, params = {}, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let ws;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws) ws.close();
      } catch {
        // Ignore.
      }
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('CDP request timed out.')), timeoutMs);

    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      finish(reject, new Error('Cannot open CDP WebSocket: ' + (err && err.message ? err.message : String(err))));
      return;
    }

    ws.addEventListener('open', () => {
      try {
        ws.send(JSON.stringify({ id: 1, method, params }));
      } catch (err) {
        finish(reject, err);
      }
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id !== 1) return;
      if (msg.error) {
        finish(reject, new Error(msg.error.message || 'CDP error'));
        return;
      }
      finish(resolve, msg.result);
    });

    ws.addEventListener('error', () => {
      finish(
        reject,
        new Error(
          'CDP WebSocket error. If Chrome rejected the connection origin, start Chrome with --remote-allow-origins=* (localhost only).'
        )
      );
    });

    ws.addEventListener('close', () => {
      if (!settled) finish(reject, new Error('CDP WebSocket closed before a response arrived.'));
    });
  });
}

async function cdpEvaluate(wsUrl, expression, timeoutMs = 10000) {
  const r = await cdpSend(
    wsUrl,
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    timeoutMs
  );
  if (r && r.exceptionDetails) {
    const desc =
      (r.exceptionDetails.exception && r.exceptionDetails.exception.description) ||
      r.exceptionDetails.text ||
      'Page script error';
    throw new Error(desc);
  }
  return r && r.result ? r.result.value : undefined;
}

async function fetchBrowserWs() {
  const version = await fetchJson('/json/version');
  if (!version || !version.webSocketDebuggerUrl) {
    throw new Error('Chrome browser WebSocket debugger URL was not found.');
  }
  return version.webSocketDebuggerUrl;
}

async function browserCdp(method, params = {}, timeoutMs = 15000) {
  const wsUrl = await fetchBrowserWs();
  return cdpSend(wsUrl, method, params, timeoutMs);
}

function makeExpression(fn, args) {
  return `(${fn.toString()})(${JSON.stringify(args)})`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeUrl(raw) {
  let url = String(raw || '').trim();
  if (!url) throw new Error('url is required.');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) url = 'https://' + url;
  return url;
}

const MODIFIER_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

function modifierMask(modifiers) {
  if (!Array.isArray(modifiers)) return 0;
  return modifiers.reduce((mask, name) => mask | (MODIFIER_BITS[name] || 0), 0);
}

function describeKey(rawKey) {
  const key = String(rawKey === undefined || rawKey === null ? '' : rawKey);
  if (!key) throw new Error('key is required.');
  const named = {
    Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
    Tab: { key: 'Tab', code: 'Tab', vk: 9 },
    Escape: { key: 'Escape', code: 'Escape', vk: 27 },
    Esc: { key: 'Escape', code: 'Escape', vk: 27 },
    Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
    Delete: { key: 'Delete', code: 'Delete', vk: 46 },
    Insert: { key: 'Insert', code: 'Insert', vk: 45 },
    ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
    ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
    ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
    ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
    Home: { key: 'Home', code: 'Home', vk: 36 },
    End: { key: 'End', code: 'End', vk: 35 },
    PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
    PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
    Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
    ' ': { key: ' ', code: 'Space', vk: 32, text: ' ' },
  };
  if (named[key]) return named[key];
  if (/^F([1-9]|1[0-2])$/.test(key)) {
    const n = Number(key.slice(1));
    return { key, code: key, vk: 111 + n };
  }
  if (key.length === 1) {
    const upper = key.toUpperCase();
    const code = /[A-Z]/.test(upper) ? 'Key' + upper : /[0-9]/.test(upper) ? 'Digit' + upper : '';
    const vk = upper.charCodeAt(0);
    return { key, code, vk, text: key };
  }
  throw new Error('Unsupported key: ' + key);
}

async function sendKey(wsUrl, rawKey, modifiers) {
  const def = describeKey(rawKey);
  const mask = modifierMask(modifiers);
  const hasCommand = (mask & 7) !== 0;
  const withText = !hasCommand && def.text ? def : null;
  const down = {
    type: withText ? 'keyDown' : 'rawKeyDown',
    modifiers: mask,
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.vk,
    nativeVirtualKeyCode: def.vk,
  };
  if (withText) {
    down.text = def.text;
    down.unmodifiedText = def.text;
  }
  await cdpSend(wsUrl, 'Input.dispatchKeyEvent', down, 10000);
  await cdpSend(
    wsUrl,
    'Input.dispatchKeyEvent',
    {
      type: 'keyUp',
      modifiers: mask,
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.vk,
      nativeVirtualKeyCode: def.vk,
    },
    10000
  );
}

// Serialized into the page. Must be self-contained (no outer variables).
function pageFindTarget(args) {
  let el = null;
  if (args.selector) {
    try {
      el = document.querySelector(args.selector);
    } catch (err) {
      return { error: 'Invalid selector: ' + err.message };
    }
  }
  if (!el && args.text) {
    const needle = String(args.text).trim().toLowerCase();
    const candidates = Array.from(
      document.querySelectorAll(
        'a,button,input[type=button],input[type=submit],[role=button],[role=link],summary,label,[onclick],[tabindex]'
      )
    );
    const labelOf = (c) =>
      String(c.innerText || c.value || c.getAttribute('aria-label') || '')
        .trim()
        .toLowerCase();
    el = candidates.find((c) => labelOf(c) === needle) || candidates.find((c) => labelOf(c).includes(needle));
  }
  if (!el) {
    return {
      error: args.selector
        ? 'No element matches selector: ' + args.selector
        : 'No clickable element matches text: ' + (args.text || ''),
    };
  }
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) {
    return { error: 'Element has zero size and may be hidden: ' + (args.selector || args.text) };
  }
  return {
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
    tag: el.tagName.toLowerCase(),
    text: String(el.innerText || el.value || el.getAttribute('aria-label') || '')
      .trim()
      .slice(0, 120),
  };
}

// Serialized into the page. Must be self-contained (no outer variables).
function pageFocusTarget(args) {
  let el;
  if (args.selector) {
    try {
      el = document.querySelector(args.selector);
    } catch (err) {
      return { error: 'Invalid selector: ' + err.message };
    }
  } else {
    el = document.activeElement;
  }
  if (!el || el === document.body) {
    return { error: args.selector ? 'No element matches selector: ' + args.selector : 'No focused element.' };
  }
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (typeof el.focus === 'function') el.focus();
  const tag = el.tagName.toLowerCase();
  const editable = el.isContentEditable || tag === 'input' || tag === 'textarea' || tag === 'select';
  if (!editable) return { error: 'Element is not editable (' + tag + ').' };
  if (args.clear) {
    if (tag === 'input' || tag === 'textarea') {
      el.value = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (el.isContentEditable) {
      el.textContent = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  return { tag, id: el.id || '', name: el.getAttribute('name') || '' };
}

// Serialized into the page. Must be self-contained (no outer variables).
function pageScroll(args) {
  const dir = args.direction || 'down';
  const amount = Number.isFinite(Number(args.amount)) ? Number(args.amount) : 600;
  if (args.selector) {
    let el;
    try {
      el = document.querySelector(args.selector);
    } catch (err) {
      return { error: 'Invalid selector: ' + err.message };
    }
    if (!el) return { error: 'No element matches selector: ' + args.selector };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    return { scrolled: 'element', tag: el.tagName.toLowerCase() };
  }
  const dx = dir === 'left' ? -amount : dir === 'right' ? amount : 0;
  const dy = dir === 'up' ? -amount : dir === 'down' ? amount : 0;
  window.scrollBy({ left: dx, top: dy, behavior: 'auto' });
  return {
    x: window.scrollX,
    y: window.scrollY,
    docHeight: document.documentElement.scrollHeight,
    viewportHeight: window.innerHeight,
  };
}

// Serialized into the page. Must be self-contained (no outer variables).
function pageSelectOption(args) {
  let el;
  try {
    el = document.querySelector(args.selector);
  } catch (err) {
    return { error: 'Invalid selector: ' + err.message };
  }
  if (!el || el.tagName !== 'SELECT') {
    return { error: 'No <select> element matches selector: ' + args.selector };
  }
  const opts = Array.from(el.options);
  let idx = -1;
  if (args.value !== undefined && args.value !== null) {
    idx = opts.findIndex((o) => o.value === String(args.value));
  }
  if (idx < 0 && args.label !== undefined && args.label !== null) {
    const needle = String(args.label).trim().toLowerCase();
    idx = opts.findIndex((o) => o.textContent.trim().toLowerCase() === needle);
    if (idx < 0) idx = opts.findIndex((o) => o.textContent.trim().toLowerCase().includes(needle));
  }
  if (idx < 0) {
    return {
      error:
        'Option not found. Available: ' +
        opts.map((o) => o.value + ' (' + o.textContent.trim() + ')').join(', '),
    };
  }
  el.selectedIndex = idx;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { value: el.value, label: opts[idx].textContent.trim(), index: idx };
}

// Serialized into the page. Must be self-contained (no outer variables).
function pageWaitCheck(args) {
  const out = {};
  if (args.selector) {
    try {
      out.selector = !!document.querySelector(args.selector);
    } catch (err) {
      out.error = 'Invalid selector: ' + err.message;
    }
  }
  if (args.text) {
    out.text = (document.body ? document.body.innerText : '').includes(args.text);
  }
  return out;
}

// Serialized into the page and run with Runtime.evaluate.
function extractPageInTab(opts) {
  const mode = opts && opts.mode === 'text' ? 'text' : 'markdown';
  const url = location.href;
  const title = document.title || '';
  const selection = window.getSelection ? window.getSelection().toString() : '';

  const skipTags = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'SVG',
    'CANVAS',
    'IFRAME',
    'OBJECT',
    'EMBED',
    'VIDEO',
    'AUDIO',
    'HEAD',
    'META',
    'LINK',
    'NAV',
    'ASIDE',
  ]);

  const mainEl = document.querySelector('main') || document.querySelector('[role="main"]');
  const articleEl = document.querySelector('article');
  const root = mainEl || articleEl || document.body || document.documentElement;
  if (!root) return { title, url, content: '', mode, charCount: 0, selection };

  function collapse(s) {
    return String(s || '')
      .replace(/\r/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function isHidden(el) {
    if (el.hasAttribute && el.hasAttribute('hidden')) return true;
    const style = el.getAttribute ? el.getAttribute('style') || '' : '';
    return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(style);
  }

  function resolveUrl(href) {
    try {
      return new URL(href, location.href).href;
    } catch {
      return href;
    }
  }

  function inlineText(node) {
    if (node.nodeType === 3) return node.nodeValue.replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const tag = node.tagName;
    if (skipTags.has(tag) || isHidden(node)) return '';
    if (tag === 'BR') return '\n';
    if (tag === 'IMG') {
      const alt = (node.getAttribute('alt') || '').trim();
      return alt ? '![' + alt + ']' : '';
    }

    const inner = Array.from(node.childNodes).map(inlineText).join('');

    if (tag === 'A') {
      const href = node.getAttribute('href');
      const text = inner.trim();
      if (!text) return '';
      if (!href || /^javascript:/i.test(href) || href.startsWith('#')) return text;
      return '[' + text + '](' + resolveUrl(href) + ')';
    }
    if (tag === 'STRONG' || tag === 'B') {
      const t = inner.trim();
      return t ? '**' + t + '**' : '';
    }
    if (tag === 'EM' || tag === 'I') {
      const t = inner.trim();
      return t ? '*' + t + '*' : '';
    }
    if (tag === 'CODE') {
      const t = node.textContent.trim();
      return t ? '`' + t + '`' : '';
    }
    return inner;
  }

  function toMarkdown(rootEl) {
    const lines = [];
    function add(text) {
      if (text !== undefined && text !== null && text !== '') lines.push(text);
    }

    const blockTags =
      /^(DIV|SECTION|ARTICLE|MAIN|HEADER|FOOTER|FORM|P|PRE|BLOCKQUOTE|TABLE|UL|OL|H[1-6]|HR)$/;

    function walk(node, depth) {
      if (node.nodeType === 3) {
        const t = collapse(node.nodeValue);
        if (t) add(t);
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;
      if (skipTags.has(tag) || isHidden(node)) return;

      if (/^H[1-6]$/.test(tag)) {
        const t = collapse(inlineText(node));
        if (t) {
          add('');
          add('#'.repeat(Number(tag[1])) + ' ' + t);
          add('');
        }
        return;
      }
      if (tag === 'P') {
        const t = collapse(inlineText(node));
        if (t) {
          add('');
          add(t);
          add('');
        }
        return;
      }
      if (tag === 'BR') {
        add('');
        return;
      }
      if (tag === 'HR') {
        add('');
        add('---');
        add('');
        return;
      }
      if (tag === 'PRE') {
        const t = node.textContent.replace(/\r/g, '').replace(/\n+$/, '');
        if (t.trim()) {
          add('');
          add('```');
          add(t);
          add('```');
          add('');
        }
        return;
      }
      if (tag === 'BLOCKQUOTE') {
        const inner = collapse(Array.from(node.childNodes).map(inlineText).join(''));
        if (inner) {
          add('');
          inner.split('\n').forEach((line) => add('> ' + line));
          add('');
        }
        return;
      }
      if (tag === 'UL' || tag === 'OL') {
        const ordered = tag === 'OL';
        let index = 0;
        const indent = '  '.repeat(Math.max(0, depth - 1));
        for (const child of Array.from(node.children)) {
          if (child.tagName !== 'LI') continue;
          index += 1;
          const marker = ordered ? index + '. ' : '- ';
          const inlineParts = [];
          const nested = [];
          for (const part of Array.from(child.childNodes)) {
            if (
              part.nodeType === 1 &&
              (part.tagName === 'UL' || part.tagName === 'OL' || part.tagName === 'PRE')
            ) {
              nested.push(part);
              if (part.tagName === 'PRE') {
                const preText = part.textContent.trim();
                if (preText) inlineParts.push(' ' + preText.replace(/\s+/g, ' '));
              }
            } else {
              inlineParts.push(inlineText(part));
            }
          }
          const text = collapse(inlineParts.join(' '));
          add(indent + marker + text);
          for (const nestedPart of nested) {
            if (nestedPart.tagName === 'PRE') continue;
            walk(nestedPart, depth + 1);
          }
        }
        add('');
        return;
      }
      if (tag === 'TABLE') {
        for (const row of Array.from(node.querySelectorAll('tr'))) {
          const cells = Array.from(row.children)
            .filter((c) => c.tagName === 'TH' || c.tagName === 'TD')
            .map((c) => collapse(c.textContent));
          if (cells.length) add('| ' + cells.join(' | ') + ' |');
        }
        add('');
        return;
      }
      if (tag === 'CODE') {
        const t = inlineText(node).trim();
        if (t) add(t);
        return;
      }

      const hasBlockChild = Array.from(node.childNodes).some(
        (c) => c.nodeType === 1 && blockTags.test(c.tagName)
      );
      if (hasBlockChild) {
        for (const c of Array.from(node.childNodes)) walk(c, depth);
        return;
      }

      const t = collapse(inlineText(node));
      if (t) {
        add('');
        add(t);
        add('');
      }
    }

    walk(rootEl, 0);
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  let content;
  if (mode === 'text') {
    const raw = root.innerText || root.textContent || '';
    content = raw
      .replace(/\r/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } else {
    content = toMarkdown(root);
  }

  content = content.slice(0, 400000);
  return { title, url, content, mode, charCount: content.length, selection };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

function textResult(text, isError = false) {
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

function clampMaxChars(value) {
  let maxChars = Number.isFinite(Number(value)) ? Math.floor(Number(value)) : DEFAULT_MAX_CHARS;
  maxChars = Math.max(1000, Math.min(MAX_PAGE_CHARS, maxChars));
  return maxChars;
}

async function callTool(name, input) {
  const args = input && typeof input === 'object' ? input : {};

  if (name === 'browser_open') {
    const opened = await openDebugBrowser();
    if (!opened.ok) throw new Error(opened.error);

    const lines = [
      opened.alreadyOpen
        ? `Chrome debug browser is already open at ${CDP_BASE}.`
        : `Opened the Chrome debug browser at ${CDP_BASE} (same as the Open Browser button in Local Browser Workspace).`,
      `Profile: ${PROFILE_DIR}`,
    ];

    if (args.url) {
      const url = normalizeUrl(args.url);
      const created = await browserCdp('Target.createTarget', { url }, 15000);
      await sleep(400);
      const tabs = await listPageTabs();
      const targetId = created && created.targetId;
      const index = targetId ? tabs.findIndex((t) => t.id === targetId) : -1;
      lines.push(`Opened tab [${index >= 0 ? index : '?'}] ${url}.`);
    } else {
      const tabs = await listPageTabs();
      lines.push(`Open http/https tabs: ${tabs.length}`);
      if (tabs.length === 0) {
        lines.push('No page is open yet. Use browser_new_tab or browser_navigate to open one, or call browser_open again with a url.');
      } else {
        lines.push('Use browser_status to list tabs.');
      }
    }
    return textResult(lines.join('\n'));
  }

  if (name === 'browser_status') {
    const tabs = await listPageTabs();
    let browser = 'unknown';
    try {
      const version = await fetchJson('/json/version');
      browser = version.Browser || 'unknown';
    } catch {
      // Keep unknown.
    }
    const marked = tabs.length ? await withActiveFlags(tabs) : [];
    const lines = [
      `CDP endpoint: ${CDP_BASE}`,
      `Chrome: ${browser}`,
      `Open http/https tabs: ${tabs.length}`,
      ...marked.map((t) => `  [${t.index}]${t.active ? ' (active)' : ''} ${t.title || '(no title)'} - ${t.url}`),
    ];
    if (tabs.length === 0) {
      lines.push('Open a page in the debug Chrome window first.');
    } else if (FIXED_TAB_INDEX !== null) {
      lines.push(`Default tab: fixed index ${FIXED_TAB_INDEX} (CDP_TAB_INDEX).`);
    } else {
      lines.push('Default tab: the active (focused) tab. Pass "tab" to read another one.');
    }
    return textResult(lines.join('\n'));
  }

  if (name === 'browser_read_page') {
    const mode = args.mode === 'text' ? 'text' : 'markdown';
    const maxChars = clampMaxChars(args.max_chars);
    const tab = await pickTab(args);

    const expression = `(${extractPageInTab.toString()})(${JSON.stringify({ mode })})`;
    const page = await cdpEvaluate(tab.webSocketDebuggerUrl, expression);
    if (!page) throw new Error('Could not read the page.');

    let content = String(page.content || '');
    const truncated = content.length > maxChars;
    if (truncated) content = content.slice(0, maxChars);

    const parts = [
      `Title: ${page.title || '(no title)'}`,
      `URL: ${page.url || tab.url || ''}`,
      `Format: ${mode}${truncated ? ' (truncated)' : ''}`,
      '',
      content || '(The page has no readable text.)',
    ];
    return textResult(parts.join('\n'));
  }

  if (name === 'browser_get_selection') {
    const tab = await pickTab(args);
    const expression = `(() => {
      const sel = window.getSelection();
      return { text: sel ? sel.toString() : '', title: document.title, url: location.href };
    })()`;
    const sel = await cdpEvaluate(tab.webSocketDebuggerUrl, expression);
    if (!sel || !sel.text) return textResult('No text is selected in the selected tab.');
    const parts = [sel.title ? `Title: ${sel.title}` : '', sel.url ? `URL: ${sel.url}` : '', '', sel.text].filter(Boolean);
    return textResult(parts.join('\n'));
  }

  if (name === 'browser_screenshot') {
    const tab = await pickTab(args);
    const params = { format: 'png', fromSurface: true };
    if (args.full_page) {
      const metrics = await cdpSend(tab.webSocketDebuggerUrl, 'Page.getLayoutMetrics', {}, 10000);
      const size = (metrics && (metrics.cssContentSize || metrics.contentSize)) || null;
      if (!size) throw new Error('Could not read page size for the full-page screenshot.');
      params.captureBeyondViewport = true;
      params.clip = {
        x: 0,
        y: 0,
        width: Math.max(1, Math.ceil(size.width)),
        height: Math.max(1, Math.ceil(size.height)),
        scale: 1,
      };
    }
    const shot = await cdpSend(tab.webSocketDebuggerUrl, 'Page.captureScreenshot', params, 20000);
    if (!shot || !shot.data) throw new Error('Chrome did not return screenshot data.');
    return {
      content: [
        { type: 'image', data: shot.data, mimeType: 'image/png' },
        {
          type: 'text',
          text: `Screenshot of "${tab.title || 'tab'}" (${args.full_page ? 'full page' : 'viewport'}): ${tab.url}`,
        },
      ],
    };
  }

  if (name === 'browser_navigate') {
    const tab = await pickTab(args);
    const url = normalizeUrl(args.url);
    const result = await cdpSend(tab.webSocketDebuggerUrl, 'Page.navigate', { url }, 20000);
    if (result && result.errorText) throw new Error('Navigation failed: ' + result.errorText);
    await sleep(250);
    return textResult(`Navigating tab to ${url}. Use browser_wait or browser_read_page to check the result.`);
  }

  if (name === 'browser_history') {
    const tab = await pickTab(args);
    const action = args.action;
    if (action === 'reload') {
      await cdpSend(tab.webSocketDebuggerUrl, 'Page.reload', {}, 15000);
      return textResult('Reloaded the page.');
    }
    if (action !== 'back' && action !== 'forward') {
      throw new Error('action must be back, forward, or reload.');
    }
    const history = await cdpSend(tab.webSocketDebuggerUrl, 'Page.getNavigationHistory', {}, 10000);
    const entries = (history && history.entries) || [];
    const current = history ? history.currentIndex : -1;
    const next = action === 'back' ? current - 1 : current + 1;
    if (next < 0 || next >= entries.length) {
      throw new Error(`No ${action} history entry is available.`);
    }
    await cdpSend(tab.webSocketDebuggerUrl, 'Page.navigateToHistoryEntry', { entryId: entries[next].id }, 15000);
    await sleep(250);
    return textResult(`${action === 'back' ? 'Went back' : 'Went forward'} to ${entries[next].url || '(unknown URL)'}.`);
  }

  if (name === 'browser_new_tab') {
    const url = args.url ? normalizeUrl(args.url) : 'about:blank';
    const created = await browserCdp('Target.createTarget', { url }, 15000);
    const targetId = created && created.targetId;
    if (!targetId) throw new Error('Chrome did not return a target id for the new tab.');
    await sleep(250);
    const tabs = await listPageTabs();
    const index = tabs.findIndex((t) => t.id === targetId);
    return textResult(
      `Opened new tab [${index >= 0 ? index : '?'}] ${url} (target ${targetId}). Use browser_status to list tabs.`
    );
  }

  if (name === 'browser_close_tab') {
    const tab = await pickTab(args);
    await browserCdp('Target.closeTarget', { targetId: tab.id }, 15000);
    return textResult(`Closed tab: ${tab.title || '(no title)'} - ${tab.url}`);
  }

  if (name === 'browser_activate_tab') {
    if (args.tab === undefined || args.tab === null) throw new Error('tab index is required.');
    const tab = await pickTab(args);
    await cdpSend(tab.webSocketDebuggerUrl, 'Page.bringToFront', {}, 10000);
    return textResult(`Activated tab [${args.tab}]: ${tab.title || '(no title)'} - ${tab.url}`);
  }

  if (name === 'browser_click') {
    const tab = await pickTab(args);
    const ws = tab.webSocketDebuggerUrl;
    let target;
    if (Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y))) {
      target = { x: Number(args.x), y: Number(args.y), tag: 'coordinates', text: '' };
    } else if (args.selector || args.text) {
      target = await cdpEvaluate(ws, makeExpression(pageFindTarget, { selector: args.selector, text: args.text }), 10000);
    } else {
      throw new Error('Provide selector, text, or both x and y.');
    }
    if (!target || target.error) throw new Error(target ? target.error : 'Click target not found.');

    const button = ['left', 'right', 'middle'].includes(args.button) ? args.button : 'left';
    const clickCount =
      Number.isInteger(args.click_count) && args.click_count >= 1 && args.click_count <= 3
        ? args.click_count
        : 1;
    const buttonsDown = button === 'left' ? 1 : button === 'right' ? 2 : 4;
    await cdpSend(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y, button: 'none' }, 10000);
    for (let i = 1; i <= clickCount; i++) {
      await cdpSend(
        ws,
        'Input.dispatchMouseEvent',
        { type: 'mousePressed', x: target.x, y: target.y, button, clickCount: i, buttons: buttonsDown },
        10000
      );
      await cdpSend(
        ws,
        'Input.dispatchMouseEvent',
        { type: 'mouseReleased', x: target.x, y: target.y, button, clickCount: i, buttons: 0 },
        10000
      );
    }
    return textResult(
      `Clicked ${button} (${clickCount}x) at (${Math.round(target.x)}, ${Math.round(target.y)}) on <${target.tag}>${
        target.text ? ` "${target.text}"` : ''
      }.`
    );
  }

  if (name === 'browser_hover') {
    const tab = await pickTab(args);
    if (!args.selector) throw new Error('selector is required.');
    const ws = tab.webSocketDebuggerUrl;
    const target = await cdpEvaluate(ws, makeExpression(pageFindTarget, { selector: args.selector }), 10000);
    if (!target || target.error) throw new Error(target ? target.error : 'Hover target not found.');
    await cdpSend(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y, button: 'none' }, 10000);
    return textResult(`Hovered over <${target.tag}> at (${Math.round(target.x)}, ${Math.round(target.y)}).`);
  }

  if (name === 'browser_type') {
    const tab = await pickTab(args);
    if (typeof args.text !== 'string') throw new Error('text is required.');
    const ws = tab.webSocketDebuggerUrl;
    if (args.selector || args.clear) {
      const focus = await cdpEvaluate(
        ws,
        makeExpression(pageFocusTarget, { selector: args.selector || null, clear: !!args.clear }),
        10000
      );
      if (!focus || focus.error) throw new Error(focus ? focus.error : 'Could not focus the element.');
    }
    if (args.text.length > 0) {
      await cdpSend(ws, 'Input.insertText', { text: args.text }, 15000);
    }
    if (args.submit) await sendKey(ws, 'Enter', []);
    return textResult(
      `Typed ${args.text.length} character(s)${args.selector ? ' into ' + args.selector : ''}${
        args.clear ? ' (cleared first)' : ''
      }${args.submit ? ' and pressed Enter' : ''}.`
    );
  }

  if (name === 'browser_press_key') {
    const tab = await pickTab(args);
    if (!args.key) throw new Error('key is required.');
    await sendKey(tab.webSocketDebuggerUrl, args.key, args.modifiers);
    const mods = Array.isArray(args.modifiers) && args.modifiers.length ? args.modifiers.join('+') + '+' : '';
    return textResult(`Pressed ${mods}${args.key}.`);
  }

  if (name === 'browser_scroll') {
    const tab = await pickTab(args);
    const result = await cdpEvaluate(
      tab.webSocketDebuggerUrl,
      makeExpression(pageScroll, {
        direction: args.direction || 'down',
        amount: args.amount,
        selector: args.selector || null,
      }),
      10000
    );
    if (!result || result.error) throw new Error(result ? result.error : 'Scroll failed.');
    if (result.scrolled === 'element') {
      return textResult(`Scrolled <${result.tag}> into view.`);
    }
    return textResult(
      `Scrolled to (${Math.round(result.x)}, ${Math.round(result.y)}). Page height ${result.docHeight}, viewport ${result.viewportHeight}.`
    );
  }

  if (name === 'browser_select_option') {
    const tab = await pickTab(args);
    if (!args.selector) throw new Error('selector is required.');
    if (args.value === undefined && args.label === undefined) {
      throw new Error('Provide value or label.');
    }
    const result = await cdpEvaluate(
      tab.webSocketDebuggerUrl,
      makeExpression(pageSelectOption, { selector: args.selector, value: args.value, label: args.label }),
      10000
    );
    if (!result || result.error) throw new Error(result ? result.error : 'Select failed.');
    return textResult(`Selected option "${result.label}" (value: ${result.value}).`);
  }

  if (name === 'browser_wait') {
    const tab = await pickTab(args);
    if (args.ms !== undefined && args.ms !== null) {
      const ms = Math.max(0, Math.min(30000, Math.floor(Number(args.ms) || 0)));
      await sleep(ms);
      return textResult(`Waited ${ms} ms.`);
    }
    if (!args.selector && !args.text) throw new Error('Provide ms, selector, or text.');
    const timeoutMs = Math.max(1000, Math.min(30000, Math.floor(Number(args.timeout_ms) || 10000)));
    const started = Date.now();
    let lastError = null;
    while (Date.now() - started <= timeoutMs) {
      try {
        const last = await cdpEvaluate(
          tab.webSocketDebuggerUrl,
          makeExpression(pageWaitCheck, { selector: args.selector, text: args.text }),
          5000
        );
        if (last && last.error) throw new Error(last.error);
        const checks = [];
        if (args.selector) checks.push(last && last.selector === true);
        if (args.text) checks.push(last && last.text === true);
        if (checks.length && checks.every(Boolean)) {
          return textResult(`Condition met after ${Date.now() - started} ms.`);
        }
      } catch (err) {
        if (err && /Invalid selector/.test(err.message || '')) throw err;
        lastError = err;
      }
      await sleep(250);
    }
    throw new Error(
      `Timed out after ${timeoutMs} ms waiting for ${args.selector ? 'selector "' + args.selector + '"' : ''}${
        args.selector && args.text ? ' and ' : ''
      }${args.text ? 'text "' + args.text + '"' : ''}.${lastError ? ' Last error: ' + lastError.message : ''}`
    );
  }

  if (name === 'browser_evaluate') {
    const tab = await pickTab(args);
    if (typeof args.expression !== 'string' || !args.expression.trim()) {
      throw new Error('expression is required.');
    }
    const r = await cdpSend(
      tab.webSocketDebuggerUrl,
      'Runtime.evaluate',
      {
        expression: args.expression,
        returnByValue: true,
        awaitPromise: args.await_promise !== false,
        userGesture: true,
      },
      20000
    );
    if (r && r.exceptionDetails) {
      const desc =
        (r.exceptionDetails.exception && r.exceptionDetails.exception.description) ||
        r.exceptionDetails.text ||
        'Page script error';
      throw new Error(desc);
    }
    const remote = r && r.result;
    let text;
    if (!remote) {
      text = 'undefined';
    } else if ('value' in remote) {
      if (remote.type === 'undefined') {
        text = 'undefined';
      } else {
        const json = JSON.stringify(remote.value, null, 2);
        text = json === undefined ? String(remote.value) : json;
      }
    } else if (remote.unserializableValue !== undefined) {
      text = remote.unserializableValue;
    } else {
      text = remote.description || remote.type || 'undefined';
    }
    if (text.length > MAX_PAGE_CHARS) text = text.slice(0, MAX_PAGE_CHARS) + '\n... (truncated)';
    return textResult(text);
  }

  throw new Error(`Unknown tool: ${name}`);
}

// ---------------------------------------------------------------------------
// JSON-RPC over stdio (newline-delimited)
// ---------------------------------------------------------------------------

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

async function handleMessage(message) {
  const { id, method, params } = message;
  const isNotification = id === undefined || id === null;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
  if (isNotification) return;

  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: (params && params.protocolVersion) || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'local-browser-cdp', version: '0.2.0' },
          instructions:
            'Use browser_open to start the debug Chrome window if it is not open (same as the Open Browser button in Local Browser Workspace). Use browser_status to list Chrome tabs. Tools cover reading pages and selections, screenshots, navigation and history, tab management, clicking, hovering, typing, keys, selecting options, scrolling, waiting, and browser_evaluate for page JavaScript. Default tab is the active tab; pass "tab" to target another tab.',
        },
      });
      return;
    }

    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const name = params && params.name;
      const toolArgs = (params && params.arguments) || {};
      try {
        const result = await callTool(name, toolArgs);
        send({ jsonrpc: '2.0', id, result });
      } catch (err) {
        send({
          jsonrpc: '2.0',
          id,
          result: textResult(err && err.message ? err.message : String(err), true),
        });
      }
      return;
    }

    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err && err.message ? err.message : 'Internal error' },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  handleMessage(message).catch((err) => {
    if (message && message.id != null) {
      send({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32603, message: err && err.message ? err.message : 'Internal error' },
      });
    }
  });
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
