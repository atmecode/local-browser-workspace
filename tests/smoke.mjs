#!/usr/bin/env node
// Integration test: real headless Chrome + CDP MCP server over stdio.
// Skips when Chrome is not found.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

let failures = 0;
function check(name, condition, extra = '') {
  if (condition) {
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL ${name}${extra ? ' - ' + extra : ''}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/c/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      // Git Bash paths like /c/... need conversion for Windows spawn.
      let normalized = candidate;
      if (process.platform === 'win32' && /^\/c\//i.test(candidate)) {
        normalized = 'C:/' + candidate.slice(3);
      }
      if (fs.existsSync(normalized)) return normalized;
    } catch {
      // Ignore.
    }
  }
  return null;
}

const chromePath = findChrome();
if (!chromePath) {
  console.log('SKIP: Chrome not found. Set CHROME_PATH to run this test.');
  process.exit(0);
}

const CDP_PORT = 19000 + Math.floor(Math.random() * 800);
const CDP_BASE = `http://127.0.0.1:${CDP_PORT}`;
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-smoke-'));
let chrome = null;
let pageServer = null;
let mcpChild = null;

const PAGE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>CDP Test Page</title></head>
<body>
<main>
  <h1>Heading One</h1>
  <p>Hello from <strong>CDP</strong> page. <a href="/next">Next page</a></p>
  <ul><li>Alpha</li><li>Beta</li></ul>
  <pre>const x = 1;</pre>
  <button id="clickBtn" onclick="document.getElementById('clickResult').textContent='Clicked 1'">Click me</button>
  <p id="clickResult">Not clicked</p>
  <input id="nameInput" type="text" />
  <select id="colorSelect"><option value="red">Red</option><option value="green">Green</option><option value="blue">Blue</option></select>
  <div style="height: 2000px">Spacer</div>
</main>
</body>
</html>`;

const NEXT_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Next Page</title></head>
<body><main><h1>Next Heading</h1><p>Second Page Body</p></main></body>
</html>`;

function startPageServer() {
  return new Promise((resolve) => {
    pageServer = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if ((req.url || '').startsWith('/next')) {
        res.end(NEXT_HTML);
        return;
      }
      res.end(PAGE_HTML);
    });
    pageServer.listen(0, '127.0.0.1', () => {
      const addr = pageServer.address();
      resolve(`http://127.0.0.1:${addr.port}/`);
    });
  });
}

async function waitForTabs(expectUrl) {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(CDP_BASE + '/json/list');
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find(
          (t) => t.type === 'page' && typeof t.url === 'string' && t.url.startsWith(expectUrl)
        );
        if (page) return true;
      }
    } catch {
      // Chrome not ready yet.
    }
    await sleep(150);
  }
  return false;
}

function startMcp() {
  const child = spawn(process.execPath, [path.join(rootDir, 'mcp', 'browser-mcp.mjs')], {
    env: { ...process.env, CDP_HOST: '127.0.0.1', CDP_PORT: String(CDP_PORT) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  mcpChild = child;

  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d.toString()));

  let buffer = '';
  const pending = new Map();
  let nextId = 1;

  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id != null && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });

  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('MCP timeout: ' + method + (stderr ? ' | stderr: ' + stderr.trim() : '')));
      }, 8000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  function notify(method) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  }

  return { rpc, notify };
}

function toolText(response) {
  return (
    (response &&
      response.result &&
      response.result.content &&
      response.result.content.map((c) => c.text || '').join('\n')) ||
    ''
  );
}

async function main() {
  const pageUrl = await startPageServer();

  chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--remote-debugging-port=' + CDP_PORT,
      '--user-data-dir=' + profileDir,
      '--window-size=1280,900',
      pageUrl,
    ],
    { stdio: 'ignore' }
  );

  const ready = await waitForTabs(pageUrl);
  check('headless Chrome exposes the page via CDP', ready);
  if (!ready) return;

  const mcp = startMcp();

  const init = await mcp.rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'smoke', version: '1.0.0' },
  });
  check(
    'MCP initialize returns server info',
    init.result && init.result.serverInfo && init.result.serverInfo.name === 'local-browser-cdp',
    JSON.stringify(init)
  );
  mcp.notify('notifications/initialized');

  const list = await mcp.rpc('tools/list', {});
  const names = ((list.result && list.result.tools) || []).map((t) => t.name).sort();
  const expectedTools = [
    'browser_activate_tab',
    'browser_click',
    'browser_close_tab',
    'browser_evaluate',
    'browser_get_selection',
    'browser_history',
    'browser_hover',
    'browser_navigate',
    'browser_new_tab',
    'browser_open',
    'browser_press_key',
    'browser_read_page',
    'browser_screenshot',
    'browser_scroll',
    'browser_select_option',
    'browser_status',
    'browser_type',
    'browser_wait',
  ];
  check(
    'MCP tools/list exposes 18 browser tools',
    JSON.stringify(names) === JSON.stringify(expectedTools),
    JSON.stringify(names)
  );

  const opened = await mcp.rpc('tools/call', { name: 'browser_open', arguments: {} });
  const openedText = toolText(opened);
  check(
    'browser_open reuses an already running debug browser',
    !opened.result.isError && /already open/i.test(openedText),
    openedText
  );

  const status = await mcp.rpc('tools/call', { name: 'browser_status', arguments: {} });
  const statusText = toolText(status);
  check(
    'browser_status lists the open page tab',
    !status.result.isError && /CDP Test Page/.test(statusText) && /Open http\/https tabs: 1/.test(statusText),
    statusText
  );

  const readMd = await mcp.rpc('tools/call', { name: 'browser_read_page', arguments: {} });
  const mdText = toolText(readMd);
  check(
    'browser_read_page (markdown) returns heading, bold text, link, list, code',
    !readMd.result.isError &&
      /# Heading One/.test(mdText) &&
      /\*\*CDP\*\*/.test(mdText) &&
      /\[Next page\]\(http:\/\/127\.0\.0\.1:\d+\/next\)/.test(mdText) &&
      /- Alpha/.test(mdText) &&
      /const x = 1;/.test(mdText),
    mdText
  );

  const readText = await mcp.rpc('tools/call', { name: 'browser_read_page', arguments: { mode: 'text' } });
  const textText = toolText(readText);
  check(
    'browser_read_page (text) returns plain text',
    !readText.result.isError && /Hello from CDP page/.test(textText) && !/# Heading One/.test(textText),
    textText
  );

  const readSmall = await mcp.rpc('tools/call', {
    name: 'browser_read_page',
    arguments: { max_chars: 1000 },
  });
  check(
    'browser_read_page supports max_chars',
    !readSmall.result.isError && /Format: markdown/.test(toolText(readSmall)),
    toolText(readSmall)
  );

  const selection = await mcp.rpc('tools/call', { name: 'browser_get_selection', arguments: {} });
  check(
    'browser_get_selection returns no-selection message',
    !selection.result.isError && /No text is selected/.test(toolText(selection)),
    toolText(selection)
  );

  const badTab = await mcp.rpc('tools/call', { name: 'browser_read_page', arguments: { tab: 99 } });
  check(
    'out-of-range tab index returns isError',
    badTab.result && badTab.result.isError === true && /out of range/i.test(toolText(badTab)),
    toolText(badTab)
  );

  const unknown = await mcp.rpc('tools/call', { name: 'not_a_tool', arguments: {} });
  check(
    'unknown tool returns isError',
    unknown.result && unknown.result.isError === true,
    toolText(unknown)
  );

  const selectText = await mcp.rpc('tools/call', {
    name: 'browser_evaluate',
    arguments: {
      expression:
        "(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('h1')); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); return 'ok'; })()",
    },
  });
  check('browser_evaluate runs page JavaScript', !selectText.result.isError && /ok/.test(toolText(selectText)), toolText(selectText));

  const selected = await mcp.rpc('tools/call', { name: 'browser_get_selection', arguments: {} });
  check(
    'browser_get_selection returns selected text',
    !selected.result.isError && /Heading One/.test(toolText(selected)),
    toolText(selected)
  );

  const click = await mcp.rpc('tools/call', {
    name: 'browser_click',
    arguments: { selector: '#clickBtn' },
  });
  const clickState = await mcp.rpc('tools/call', {
    name: 'browser_evaluate',
    arguments: { expression: "document.getElementById('clickResult').textContent" },
  });
  check(
    'browser_click triggers the button handler',
    !click.result.isError && /Clicked 1/.test(toolText(clickState)),
    toolText(click) + ' | ' + toolText(clickState)
  );

  const type = await mcp.rpc('tools/call', {
    name: 'browser_type',
    arguments: { selector: '#nameInput', text: 'Hello Agent', clear: true },
  });
  const typedValue = await mcp.rpc('tools/call', {
    name: 'browser_evaluate',
    arguments: { expression: "document.getElementById('nameInput').value" },
  });
  check(
    'browser_type fills an input',
    !type.result.isError && /Hello Agent/.test(toolText(typedValue)),
    toolText(type) + ' | ' + toolText(typedValue)
  );

  const tabKey = await mcp.rpc('tools/call', {
    name: 'browser_press_key',
    arguments: { key: 'Tab' },
  });
  const activeAfterTab = await mcp.rpc('tools/call', {
    name: 'browser_evaluate',
    arguments: { expression: 'document.activeElement && document.activeElement.id' },
  });
  check(
    'browser_press_key Tab moves focus',
    !tabKey.result.isError && /colorSelect/.test(toolText(activeAfterTab)),
    toolText(tabKey) + ' | ' + toolText(activeAfterTab)
  );

  const selectOption = await mcp.rpc('tools/call', {
    name: 'browser_select_option',
    arguments: { selector: '#colorSelect', label: 'Blue' },
  });
  const selectValue = await mcp.rpc('tools/call', {
    name: 'browser_evaluate',
    arguments: { expression: "document.getElementById('colorSelect').value" },
  });
  check(
    'browser_select_option selects by label',
    !selectOption.result.isError && /blue/.test(toolText(selectValue)),
    toolText(selectOption) + ' | ' + toolText(selectValue)
  );

  const hover = await mcp.rpc('tools/call', { name: 'browser_hover', arguments: { selector: '#clickBtn' } });
  check('browser_hover moves the mouse', !hover.result.isError && /Hovered/.test(toolText(hover)), toolText(hover));

  const scroll = await mcp.rpc('tools/call', {
    name: 'browser_scroll',
    arguments: { direction: 'down', amount: 500 },
  });
  const scrollY = await mcp.rpc('tools/call', {
    name: 'browser_evaluate',
    arguments: { expression: 'window.scrollY' },
  });
  check(
    'browser_scroll scrolls the page',
    !scroll.result.isError && Number(toolText(scrollY)) > 0,
    toolText(scroll) + ' | ' + toolText(scrollY)
  );

  const wait = await mcp.rpc('tools/call', {
    name: 'browser_wait',
    arguments: { selector: '#clickResult', timeout_ms: 3000 },
  });
  check('browser_wait finds a selector', !wait.result.isError && /Condition met/.test(toolText(wait)), toolText(wait));

  const shot = await mcp.rpc('tools/call', { name: 'browser_screenshot', arguments: {} });
  const shotImage = ((shot.result && shot.result.content) || []).find((c) => c.type === 'image');
  check(
    'browser_screenshot returns a PNG image',
    !shot.result.isError && !!shotImage && shotImage.mimeType === 'image/png' && shotImage.data.length > 1000,
    shotImage ? 'image bytes base64 length ' + shotImage.data.length : toolText(shot)
  );

  const newTab = await mcp.rpc('tools/call', {
    name: 'browser_new_tab',
    arguments: { url: pageUrl + 'next' },
  });
  const statusAfterNewTab = await mcp.rpc('tools/call', { name: 'browser_status', arguments: {} });
  check(
    'browser_new_tab opens a second tab',
    !newTab.result.isError && /Open http\/https tabs: 2/.test(toolText(statusAfterNewTab)),
    toolText(newTab) + ' | ' + toolText(statusAfterNewTab)
  );

  const nextTabLine = (toolText(statusAfterNewTab).match(/\[(\d+)\][^\n]*\/next/) || [])[1];
  const closeTab = await mcp.rpc('tools/call', {
    name: 'browser_close_tab',
    arguments: { tab: Number(nextTabLine || 1) },
  });
  const statusAfterClose = await mcp.rpc('tools/call', { name: 'browser_status', arguments: {} });
  check(
    'browser_close_tab closes a tab',
    !closeTab.result.isError && /Open http\/https tabs: 1/.test(toolText(statusAfterClose)),
    toolText(closeTab) + ' | ' + toolText(statusAfterClose)
  );

  const activate = await mcp.rpc('tools/call', { name: 'browser_activate_tab', arguments: { tab: 0 } });
  check('browser_activate_tab focuses a tab', !activate.result.isError && /Activated/.test(toolText(activate)), toolText(activate));

  const navigate = await mcp.rpc('tools/call', {
    name: 'browser_navigate',
    arguments: { url: pageUrl + 'next' },
  });
  const waitedNext = await mcp.rpc('tools/call', {
    name: 'browser_wait',
    arguments: { text: 'Second Page Body', timeout_ms: 5000 },
  });
  const nextPage = await mcp.rpc('tools/call', { name: 'browser_read_page', arguments: {} });
  check(
    'browser_navigate opens the new URL',
    !navigate.result.isError && !waitedNext.result.isError && /Second Page Body/.test(toolText(nextPage)),
    toolText(navigate) + ' | ' + toolText(waitedNext) + ' | ' + toolText(nextPage)
  );

  const back = await mcp.rpc('tools/call', { name: 'browser_history', arguments: { action: 'back' } });
  const waitedBack = await mcp.rpc('tools/call', {
    name: 'browser_wait',
    arguments: { text: 'Hello from CDP page', timeout_ms: 5000 },
  });
  check(
    'browser_history back returns to the first page',
    !back.result.isError && !waitedBack.result.isError,
    toolText(back) + ' | ' + toolText(waitedBack)
  );

  const reload = await mcp.rpc('tools/call', { name: 'browser_history', arguments: { action: 'reload' } });
  check('browser_history reload works', !reload.result.isError && /Reloaded/.test(toolText(reload)), toolText(reload));
}

function cleanup() {
  if (mcpChild) {
    try {
      mcpChild.kill();
    } catch {
      // Ignore.
    }
  }
  if (chrome) {
    try {
      chrome.kill();
    } catch {
      // Ignore.
    }
  }
  if (pageServer) {
    try {
      pageServer.close();
    } catch {
      // Ignore.
    }
  }
  setTimeout(() => {
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // Chrome may still hold files.
    }
  }, 500).unref();
}

main()
  .catch((err) => {
    failures += 1;
    console.log('FAIL uncaught error: ' + (err && err.stack ? err.stack : String(err)));
  })
  .finally(async () => {
    cleanup();
    await sleep(700);
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // Ignore.
    }
    console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
    process.exit(failures === 0 ? 0 : 1);
  });
