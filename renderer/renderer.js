const api = window.workspace;

const els = {
  workspacePath: document.getElementById('workspacePath'),
  changeWorkspace: document.getElementById('changeWorkspace'),
  openBrowser: document.getElementById('openBrowser'),
  browserPill: document.getElementById('browserPill'),
  restartTerminal: document.getElementById('restartTerminal'),
  mcpButton: document.getElementById('mcpButton'),
  gearToggle: document.getElementById('gearToggle'),
  gearMenu: document.getElementById('gearMenu'),
  consoleToggle: document.getElementById('consoleToggle'),
  consolePanel: document.getElementById('consolePanel'),
  consoleList: document.getElementById('consoleList'),
  consoleStatus: document.getElementById('consoleStatus'),
  consoleDot: document.getElementById('consoleDot'),
  consoleClear: document.getElementById('consoleClear'),
  consoleCopy: document.getElementById('consoleCopy'),
  debugToggle: document.getElementById('debugToggle'),
  debugPanel: document.getElementById('debugPanel'),
  debugList: document.getElementById('debugList'),
  debugStatus: document.getElementById('debugStatus'),
  debugDot: document.getElementById('debugDot'),
  debugRefresh: document.getElementById('debugRefresh'),
  debugClear: document.getElementById('debugClear'),
  debugIntercept: document.getElementById('debugIntercept'),
  debugContinue: document.getElementById('debugContinue'),
  fontMinus: document.getElementById('fontMinus'),
  fontPlus: document.getElementById('fontPlus'),
  themeToggle: document.getElementById('themeToggle'),
  touchToggle: document.getElementById('touchToggle'),
  fullscreenToggle: document.getElementById('fullscreenToggle'),
  touchBar: document.getElementById('touchBar'),
  touchMenu: document.getElementById('touchMenu'),
  terminalWrap: document.getElementById('terminalWrap'),
  terminal: document.getElementById('terminal'),
  modal: document.getElementById('modal'),
  modalClose: document.getElementById('modalClose'),
  claudeCommand: document.getElementById('claudeCommand'),
  jsonConfig: document.getElementById('jsonConfig'),
  autoSetupStatus: document.getElementById('autoSetupStatus'),
  mcpMode: document.getElementById('mcpMode'),
  picker: document.getElementById('picker'),
  pickerClose: document.getElementById('pickerClose'),
  pickerUp: document.getElementById('pickerUp'),
  pickerPath: document.getElementById('pickerPath'),
  pickerDrives: document.getElementById('pickerDrives'),
  pickerList: document.getElementById('pickerList'),
  pickerShowHidden: document.getElementById('pickerShowHidden'),
  pickerSelect: document.getElementById('pickerSelect'),
};

let term = null;
let fitAddon = null;
let resizeObserver = null;

const MIN_FONT = 9;
const MAX_FONT = 28;
let settings = { theme: 'dark', fontSize: 13, touchMode: 'auto', consoleOpen: false, debugOpen: false };
let touchActive = false;

// Touch gesture state.
let touchState = null;
let pinchState = null;
let scrollAcc = 0;

function FitAddonCtor() {
  if (!window.FitAddon) return null;
  return window.FitAddon.FitAddon || window.FitAddon;
}

function fit() {
  if (!fitAddon) return;
  try {
    fitAddon.fit();
  } catch {
    // Terminal may not be visible yet.
  }
}

function updateStatus(text, kind) {
  els.browserPill.textContent = text;
  els.browserPill.className = 'pill' + (kind ? ' ' + kind : '');
}

// ---------------------------------------------------------------------------
// Settings: theme, font size, touch mode
// ---------------------------------------------------------------------------

function detectTouchDevice() {
  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  return navigator.maxTouchPoints > 0 || coarse;
}

function applyTheme() {
  document.body.dataset.theme = settings.theme;
  els.themeToggle.textContent = settings.theme === 'dark' ? 'Theme: Dark' : 'Theme: Light';
}

function applyFont() {
  if (term) {
    term.options.fontSize = settings.fontSize;
    fit();
  }
}

function applyTouchMode() {
  touchActive =
    settings.touchMode === 'on' || (settings.touchMode === 'auto' && detectTouchDevice());
  document.body.classList.toggle('touch', touchActive);
  const label =
    settings.touchMode === 'auto' ? 'Touch: Auto' : touchActive ? 'Touch: ON' : 'Touch: OFF';
  els.touchToggle.textContent = label;
  els.touchToggle.title =
    'Touch mode: ' +
    (touchActive ? 'ON' : 'OFF') +
    ' (' +
    settings.touchMode +
    '). Click to switch: auto, on, off.';
  if (!touchActive) hideTouchMenu();
}

function applyConsoleOpen() {
  const open = !!settings.consoleOpen;
  els.consolePanel.classList.toggle('hidden', !open);
  els.consoleToggle.classList.toggle('active', open);
  els.consoleToggle.setAttribute('aria-pressed', open ? 'true' : 'false');
  fit();
  setTimeout(fit, 0);
}

function applyDebugOpen() {
  const open = !!settings.debugOpen;
  els.debugPanel.classList.toggle('hidden', !open);
  els.debugToggle.classList.toggle('active', open);
  els.debugToggle.setAttribute('aria-pressed', open ? 'true' : 'false');
  fit();
  setTimeout(fit, 0);
}

function applySettings() {
  applyTheme();
  applyTouchMode();
  applyConsoleOpen();
  applyDebugOpen();
  applyFont();
}

async function saveSettings(patch) {
  try {
    settings = await api.setSettings(patch);
  } catch {
    // Keep local values if saving fails.
    settings = { ...settings, ...patch };
  }
  applySettings();
}

function changeFontSize(delta) {
  const next = Math.max(MIN_FONT, Math.min(MAX_FONT, settings.fontSize + delta));
  if (next === settings.fontSize) return;
  settings.fontSize = next;
  applyFont();
  saveSettings({ fontSize: next });
}

function setFontSizeLocal(size) {
  const next = Math.max(MIN_FONT, Math.min(MAX_FONT, size));
  if (next === settings.fontSize) return;
  settings.fontSize = next;
  applyFont();
}

// ---------------------------------------------------------------------------
// Touch menu (long press)
// ---------------------------------------------------------------------------

function hideTouchMenu() {
  els.touchMenu.classList.add('hidden');
}

function showTouchMenu(clientX, clientY) {
  els.touchMenu.classList.remove('hidden');
  const rect = els.touchMenu.getBoundingClientRect();
  const maxLeft = Math.max(4, window.innerWidth - rect.width - 4);
  const maxTop = Math.max(4, window.innerHeight - rect.height - 4);
  els.touchMenu.style.left = Math.min(Math.max(4, clientX), maxLeft) + 'px';
  els.touchMenu.style.top = Math.min(Math.max(4, clientY), maxTop) + 'px';
  const copyBtn = els.touchMenu.querySelector('[data-action="copy"]');
  if (copyBtn) copyBtn.disabled = !(term && term.getSelection());
}

async function copySelection() {
  if (!term) return false;
  const selection = term.getSelection();
  if (!selection) return false;
  await api.copyText(selection);
  term.clearSelection();
  return true;
}

async function pasteClipboard() {
  const text = await api.readClipboard();
  if (!text) return;
  if (term && typeof term.paste === 'function') term.paste(text);
  else api.terminalWrite(text);
}

async function runTouchAction(action) {
  if (!term) return;
  if (action === 'copy') {
    await copySelection();
  } else if (action === 'paste') {
    await pasteClipboard();
  } else if (action === 'selectall') {
    term.selectAll();
  } else if (action === 'keyboard') {
    term.focus();
  }
  hideTouchMenu();
}

// ---------------------------------------------------------------------------
// Browser console log panel
// ---------------------------------------------------------------------------

const MAX_CONSOLE_ENTRIES = 500;
let consoleEntries = [];
const CONSOLE_LEVELS = ['log', 'info', 'warn', 'error', 'debug'];

function consoleTime(at) {
  const d = new Date(at || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function consoleLineText(entry) {
  return '[' + consoleTime(entry.at) + '] ' + String(entry.level || 'log').toUpperCase() + ' ' + (entry.text || '');
}

function renderConsoleEmpty() {
  if (consoleEntries.length) return;
  const empty = document.createElement('div');
  empty.className = 'console-empty';
  empty.id = 'consoleEmpty';
  empty.textContent = 'Open Browser, then use the page. Console logs from Chrome appear here.';
  els.consoleList.appendChild(empty);
}

function appendConsoleEntry(entry) {
  const placeholder = document.getElementById('consoleEmpty');
  if (placeholder) placeholder.remove();
  const level = CONSOLE_LEVELS.includes(entry.level) ? entry.level : 'log';
  const line = document.createElement('div');
  line.className = 'console-line level-' + level;

  const time = document.createElement('span');
  time.className = 'console-time';
  time.textContent = consoleTime(entry.at);
  const levelEl = document.createElement('span');
  levelEl.className = 'console-level';
  levelEl.textContent = level.toUpperCase();
  const text = document.createElement('span');
  text.className = 'console-text';
  text.textContent = entry.text || '';

  line.appendChild(time);
  line.appendChild(levelEl);
  line.appendChild(text);
  const tip = [entry.source, entry.pageUrl].filter(Boolean).join('  ');
  if (tip) line.title = tip;
  els.consoleList.appendChild(line);
  while (els.consoleList.children.length > MAX_CONSOLE_ENTRIES) {
    els.consoleList.removeChild(els.consoleList.firstChild);
  }
}

function addConsoleEntry(entry) {
  if (!entry) return;
  const list = els.consoleList;
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  consoleEntries.push(entry);
  if (consoleEntries.length > MAX_CONSOLE_ENTRIES) consoleEntries.shift();
  appendConsoleEntry(entry);
  if (nearBottom) list.scrollTop = list.scrollHeight;
}

function updateConsoleStatus(status) {
  const connected = !!(status && status.connected);
  const tabs = status && status.tabs ? status.tabs : 0;
  els.consoleDot.classList.toggle('on', connected);
  els.consoleStatus.textContent = connected
    ? tabs + ' tab' + (tabs === 1 ? '' : 's') + ' connected'
    : 'Chrome not open';
}

async function initConsole() {
  try {
    const snap = await api.getConsoleSnapshot();
    consoleEntries = snap && Array.isArray(snap.entries) ? snap.entries.slice(-MAX_CONSOLE_ENTRIES) : [];
    els.consoleList.innerHTML = '';
    for (const entry of consoleEntries) appendConsoleEntry(entry);
    renderConsoleEmpty();
    els.consoleList.scrollTop = els.consoleList.scrollHeight;
    updateConsoleStatus(snap || {});
  } catch {
    // Keep the panel usable if the snapshot fails.
  }
}

api.onConsoleEntry((entry) => addConsoleEntry(entry));
api.onConsoleStatus((status) => updateConsoleStatus(status));

els.consoleToggle.addEventListener('click', () => {
  saveSettings({ consoleOpen: !settings.consoleOpen });
});

els.consoleClear.addEventListener('click', async () => {
  consoleEntries = [];
  els.consoleList.innerHTML = '';
  renderConsoleEmpty();
  try {
    await api.clearConsoleLogs();
  } catch {
    // Ignore.
  }
});

els.consoleCopy.addEventListener('click', async () => {
  if (!consoleEntries.length) return;
  await api.copyText(consoleEntries.map(consoleLineText).join('\n'));
  const old = els.consoleCopy.textContent;
  els.consoleCopy.textContent = 'Copied';
  setTimeout(() => {
    els.consoleCopy.textContent = old;
  }, 1200);
});

// ---------------------------------------------------------------------------
// Debug panel: API calls (fetch / XHR) made by the browser
// ---------------------------------------------------------------------------

const MAX_NETWORK_ENTRIES = 500;
let networkEntries = [];
let interceptEnabled = false;
const networkRows = new Map();
const expandedNetworkIds = new Set();
const openDetailKeys = new Set();

function headerText(headers) {
  if (!headers || typeof headers !== 'object') return '(no headers)';
  const keys = Object.keys(headers);
  if (!keys.length) return '(no headers)';
  return keys.map((key) => key + ': ' + String(headers[key])).join('\n');
}

function prettyContent(text) {
  const raw = String(text == null ? '' : text);
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const first = trimmed[0];
  if (first !== '{' && first !== '[') return raw;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return raw;
  }
}

function requestText(entry) {
  const lines = [((entry.method || 'GET') + ' ' + (entry.url || '')).trim(), '', headerText(entry.requestHeaders)];
  if (entry.postData) lines.push('', 'Body:', prettyContent(entry.postData));
  return lines.join('\n');
}

function responseText(entry) {
  if (entry.failed) return 'Request failed' + (entry.errorText ? ': ' + entry.errorText : '');
  if (entry.status == null) return 'Waiting for response…';
  const proto = entry.protocol ? ' ' + entry.protocol : '';
  const head = ('HTTP' + proto + ' ' + entry.status + ' ' + (entry.statusText || '')).trim();
  const lines = [head, '', headerText(entry.responseHeaders)];
  if (entry.responseBody) lines.push('', 'Body:', prettyContent(entry.responseBody));
  return lines.join('\n');
}

function detailSection(entry, key, label, text) {
  const wrap = document.createElement('div');
  wrap.className = 'network-section';
  const fullKey = entry.id + ':' + key;
  const open = openDetailKeys.has(fullKey);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'network-section-head' + (open ? ' open' : '');
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');

  const name = document.createElement('span');
  name.className = 'network-section-label';
  name.textContent = label;

  const rule = document.createElement('span');
  rule.className = 'network-section-rule';

  const arrow = document.createElement('span');
  arrow.className = 'network-section-arrow';
  arrow.innerHTML =
    '<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" focusable="false">' +
    '<path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg>';

  btn.appendChild(name);
  btn.appendChild(rule);
  btn.appendChild(arrow);

  const body = document.createElement('pre');
  body.className = 'network-section-body';
  body.textContent = text;
  body.hidden = !open;

  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    const nowOpen = body.hidden;
    body.hidden = !nowOpen;
    btn.classList.toggle('open', nowOpen);
    btn.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
    if (nowOpen) openDetailKeys.add(fullKey);
    else openDetailKeys.delete(fullKey);
  });

  wrap.appendChild(btn);
  wrap.appendChild(body);
  return wrap;
}

function networkDetails(entry) {
  const box = document.createElement('div');
  box.className = 'network-details';
  box.appendChild(detailSection(entry, 'req', 'Req', requestText(entry)));
  box.appendChild(detailSection(entry, 'res', 'Res', responseText(entry)));
  return box;
}

function networkTime(at) {
  const d = new Date(at || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function updateInterceptUi() {
  els.debugIntercept.textContent = interceptEnabled ? 'Intercept: ON' : 'Intercept: OFF';
  els.debugIntercept.classList.toggle('active', interceptEnabled);
  els.debugIntercept.setAttribute('aria-pressed', interceptEnabled ? 'true' : 'false');
}

function updateDebugStatus() {
  const count = networkEntries.length;
  const pausedCount = networkEntries.filter((entry) => entry.paused).length;
  els.debugDot.classList.toggle('on', count > 0);
  els.debugStatus.textContent =
    count + ' API call' + (count === 1 ? '' : 's') + (pausedCount ? ' · ' + pausedCount + ' paused' : '');
  els.debugContinue.disabled = pausedCount === 0;
}

function renderNetworkEmpty() {
  if (networkEntries.length) return;
  const empty = document.createElement('div');
  empty.className = 'console-empty';
  empty.id = 'networkEmpty';
  empty.textContent = 'Open Browser, then use the page. API calls (fetch / XHR) appear here.';
  els.debugList.appendChild(empty);
}

function networkRowContent(entry) {
  const item = document.createElement('div');
  item.className = 'network-item';
  const line = document.createElement('div');
  line.className = 'console-line network-line';

  const time = document.createElement('span');
  time.className = 'console-time';
  time.textContent = networkTime(entry.at);

  const method = document.createElement('span');
  method.className = 'network-method';
  method.textContent = entry.method || 'GET';

  const status = document.createElement('span');
  status.className = 'console-level network-status';
  if (entry.paused) {
    status.classList.add('paused');
    status.textContent = 'PAUSED';
    status.title = 'Paused. Click the >| button to continue (one call per click).';
  } else {
    if (entry.failed || (typeof entry.status === 'number' && entry.status >= 400)) status.classList.add('err');
    else if (typeof entry.status === 'number' && entry.status >= 200 && entry.status < 400) status.classList.add('ok');
    status.textContent = entry.failed ? 'ERR' : typeof entry.status === 'number' ? String(entry.status) : '...';
  }

  const expanded = expandedNetworkIds.has(entry.id);
  const url = document.createElement('span');
  url.className = 'console-text network-url' + (expanded ? ' expanded' : '');
  url.textContent = entry.url || '';
  url.title = entry.url || '';

  const expand = document.createElement('button');
  expand.type = 'button';
  expand.className = 'network-expand' + (expanded ? ' active' : '');
  expand.innerHTML =
    '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">' +
    '<circle cx="3" cy="8" r="1.5" fill="currentColor"/>' +
    '<circle cx="8" cy="8" r="1.5" fill="currentColor"/>' +
    '<circle cx="13" cy="8" r="1.5" fill="currentColor"/>' +
    '</svg>';
  expand.title = expanded ? 'Show less' : 'Show full URL';
  expand.setAttribute('aria-label', expanded ? 'Collapse URL' : 'Expand URL');
  expand.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  expand.addEventListener('click', (event) => {
    event.stopPropagation();
    const nowExpanded = !expandedNetworkIds.has(entry.id);
    if (nowExpanded) {
      expandedNetworkIds.add(entry.id);
      item.appendChild(networkDetails(entry));
    } else {
      expandedNetworkIds.delete(entry.id);
      const oldDetails = item.querySelector('.network-details');
      if (oldDetails) oldDetails.remove();
    }
    line.classList.toggle('expanded', nowExpanded);
    url.classList.toggle('expanded', nowExpanded);
    expand.classList.toggle('active', nowExpanded);
    expand.title = nowExpanded ? 'Show less' : 'Show full URL';
    expand.setAttribute('aria-label', nowExpanded ? 'Collapse URL' : 'Expand URL');
    expand.setAttribute('aria-expanded', nowExpanded ? 'true' : 'false');
  });

  const tip = [entry.resourceType, entry.pageUrl].filter(Boolean).join('\n');
  if (tip) line.title = tip;
  if (expanded) line.classList.add('expanded');

  line.appendChild(time);
  line.appendChild(method);
  line.appendChild(status);
  line.appendChild(url);
  line.appendChild(expand);
  if (typeof entry.durationMs === 'number') {
    const dur = document.createElement('span');
    dur.className = 'network-dur';
    dur.textContent = entry.durationMs + 'ms';
    line.appendChild(dur);
  }
  item.appendChild(line);
  if (expanded) item.appendChild(networkDetails(entry));
  return item;
}

// Highlight the paused call that the >| button will continue next (oldest first).
function updateDebugCurrentRow() {
  const next = networkEntries.find((entry) => entry.paused);
  for (const [id, row] of networkRows) {
    row.classList.toggle('current', !!next && id === next.id);
  }
}

function upsertNetworkRow(entry, nearBottom) {
  const placeholder = document.getElementById('networkEmpty');
  if (placeholder) placeholder.remove();
  const old = networkRows.get(entry.id);
  const line = networkRowContent(entry);
  if (old) old.replaceWith(line);
  else els.debugList.appendChild(line);
  networkRows.set(entry.id, line);
  updateDebugCurrentRow();
  if (nearBottom) els.debugList.scrollTop = els.debugList.scrollHeight;
}

function addNetworkEntry(entry) {
  if (!entry) return;
  const list = els.debugList;
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  const index = networkEntries.findIndex((item) => item.id === entry.id);
  if (index >= 0) {
    networkEntries[index] = entry;
    upsertNetworkRow(entry, nearBottom);
    updateDebugStatus();
    return;
  }
  networkEntries.push(entry);
  if (networkEntries.length > MAX_NETWORK_ENTRIES) {
    const removed = networkEntries.shift();
    const oldRow = networkRows.get(removed.id);
    if (oldRow) oldRow.remove();
    networkRows.delete(removed.id);
    expandedNetworkIds.delete(removed.id);
    openDetailKeys.delete(removed.id + ':req');
    openDetailKeys.delete(removed.id + ':res');
  }
  upsertNetworkRow(entry, nearBottom);
  updateDebugStatus();
}

async function initDebug() {
  try {
    const state = await api.getInterceptState();
    interceptEnabled = !!(state && state.enabled);
  } catch {
    // Keep interception off when the state is not available.
  }
  updateInterceptUi();
  try {
    const list = await api.getNetworkSnapshot();
    networkEntries = Array.isArray(list) ? list.slice(-MAX_NETWORK_ENTRIES) : [];
    els.debugList.innerHTML = '';
    networkRows.clear();
    expandedNetworkIds.clear();
    openDetailKeys.clear();
    for (const entry of networkEntries) upsertNetworkRow(entry, false);
    renderNetworkEmpty();
    els.debugList.scrollTop = els.debugList.scrollHeight;
    updateDebugStatus();
  } catch {
    // Keep the panel usable if the snapshot fails.
  }
}

api.onNetworkEntry((entry) => addNetworkEntry(entry));

els.debugToggle.addEventListener('click', async () => {
  await saveSettings({ debugOpen: !settings.debugOpen });
});

els.debugRefresh.addEventListener('click', async () => {
  els.debugRefresh.disabled = true;
  try {
    const res = await api.reloadActiveBrowserPage();
    if (!res || !res.ok) {
      els.debugStatus.textContent = (res && res.message) || 'Reload failed';
      setTimeout(updateDebugStatus, 2500);
    }
  } catch {
    els.debugStatus.textContent = 'Reload failed';
    setTimeout(updateDebugStatus, 2500);
  } finally {
    els.debugRefresh.disabled = false;
  }
});

els.debugIntercept.addEventListener('click', async () => {
  els.debugIntercept.disabled = true;
  try {
    const res = await api.setIntercept(!interceptEnabled);
    interceptEnabled = !!(res && res.enabled);
    updateInterceptUi();
  } catch {
    els.debugStatus.textContent = 'Intercept failed';
    setTimeout(updateDebugStatus, 2500);
  } finally {
    els.debugIntercept.disabled = false;
  }
});

els.debugContinue.addEventListener('click', async () => {
  els.debugContinue.disabled = true;
  try {
    const res = await api.continueInterceptPaused();
    if (!res || !res.ok) throw new Error('Continue failed');
    updateDebugStatus();
  } catch {
    els.debugStatus.textContent = 'Continue failed';
    setTimeout(updateDebugStatus, 2500);
  }
});

els.debugClear.addEventListener('click', async () => {
  networkEntries = [];
  networkRows.clear();
  expandedNetworkIds.clear();
  openDetailKeys.clear();
  els.debugList.innerHTML = '';
  renderNetworkEmpty();
  updateDebugStatus();
  try {
    await api.clearNetworkRequests();
  } catch {
    // Ignore.
  }
});

els.touchMenu.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  event.preventDefault();
  runTouchAction(button.getAttribute('data-action'));
});

document.addEventListener('pointerdown', (event) => {
  if (!els.touchMenu.classList.contains('hidden') && !els.touchMenu.contains(event.target)) {
    hideTouchMenu();
  }
});

// Quick keys bar shown in touch mode.
const KEY_SEQUENCES = {
  esc: '\x1b',
  tab: '\t',
  'ctrl-c': '\x03',
  'ctrl-l': '\x0c',
  'ctrl-d': '\x04',
  enter: '\r',
  up: '\x1b[A',
  down: '\x1b[B',
  left: '\x1b[D',
  right: '\x1b[C',
  pgup: '\x1b[5~',
  pgdn: '\x1b[6~',
};

els.touchBar.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  event.preventDefault();
  const key = button.getAttribute('data-key');
  if (key) {
    const seq = KEY_SEQUENCES[key];
    if (seq && term) {
      api.terminalWrite(seq);
      term.focus();
    }
    return;
  }
  const action = button.getAttribute('data-action');
  if (action) await runTouchAction(action);
});

// ---------------------------------------------------------------------------
// Touch gestures on the terminal: swipe scroll, pinch zoom, long-press menu, tap focus
// ---------------------------------------------------------------------------

function touchDistance(a, b) {
  const dx = a.clientX - b.clientX;
  const dy = a.clientY - b.clientY;
  return Math.sqrt(dx * dx + dy * dy);
}

function clearLongPress() {
  if (touchState && touchState.timer) {
    clearTimeout(touchState.timer);
    touchState.timer = null;
  }
}

els.terminal.addEventListener(
  'touchstart',
  (event) => {
    if (!touchActive || !term) return;
    if (event.touches.length === 2) {
      clearLongPress();
      touchState = null;
      pinchState = {
        startDistance: touchDistance(event.touches[0], event.touches[1]),
        startSize: settings.fontSize,
      };
      return;
    }
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    hideTouchMenu();
    const state = {
      startX: touch.clientX,
      startY: touch.clientY,
      lastY: touch.clientY,
      startTime: Date.now(),
      moved: false,
      scrolling: false,
      longPressed: false,
      timer: null,
    };
    scrollAcc = 0;
    state.timer = setTimeout(() => {
      if (state.moved) return;
      state.longPressed = true;
      state.timer = null;
      showTouchMenu(state.startX, state.startY);
    }, 550);
    touchState = state;
  },
  { passive: false }
);

els.terminal.addEventListener(
  'touchmove',
  (event) => {
    if (!touchActive || !term) return;

    if (pinchState && event.touches.length === 2) {
      event.preventDefault();
      const distance = touchDistance(event.touches[0], event.touches[1]);
      const ratio = distance / Math.max(1, pinchState.startDistance);
      setFontSizeLocal(Math.round(pinchState.startSize * ratio));
      return;
    }

    if (!touchState || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const totalDx = Math.abs(touch.clientX - touchState.startX);
    const totalDy = Math.abs(touch.clientY - touchState.startY);
    if (!touchState.moved && Math.max(totalDx, totalDy) > 12) {
      touchState.moved = true;
      touchState.scrolling = totalDy >= totalDx;
      clearLongPress();
    }
    if (touchState.scrolling) {
      event.preventDefault();
      const dy = touch.clientY - touchState.lastY;
      touchState.lastY = touch.clientY;
      const lineHeight = Math.max(12, settings.fontSize + 4);
      scrollAcc += dy;
      const lines = Math.trunc(scrollAcc / lineHeight);
      if (lines !== 0) {
        term.scrollLines(lines);
        scrollAcc -= lines * lineHeight;
      }
    }
  },
  { passive: false }
);

els.terminal.addEventListener('touchend', (event) => {
  if (pinchState) {
    if (event.touches.length < 2) {
      pinchState = null;
      saveSettings({ fontSize: settings.fontSize });
    }
    return;
  }
  if (!touchState) return;
  const state = touchState;
  clearLongPress();
  if (event.touches.length === 0) {
    touchState = null;
    if (!state.moved && !state.longPressed && term) {
      term.focus();
    }
  }
});

els.terminal.addEventListener('touchcancel', () => {
  clearLongPress();
  touchState = null;
  if (pinchState) {
    pinchState = null;
    saveSettings({ fontSize: settings.fontSize });
  }
});

// ---------------------------------------------------------------------------
// Workspace, terminal, browser
// ---------------------------------------------------------------------------

async function refreshWorkspace() {
  const info = await api.getWorkspace();
  els.workspacePath.textContent = info.cwd;
  els.workspacePath.title = info.cwd;
}

async function refreshBrowserStatus() {
  try {
    const status = await api.browserStatus();
    if (status.ready) {
      const tabs = status.tabs ? status.tabs.length : 0;
      updateStatus(`Chrome debug :${status.port} (${tabs} tab${tabs === 1 ? '' : 's'})`, 'ok');
      els.browserPill.title = status.profileDir || '';
    } else {
      updateStatus('Chrome: not open', '');
      els.browserPill.title = '';
    }
  } catch {
    updateStatus('Chrome: status error', 'err');
  }
}

async function initTerminal() {
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (term) {
    try {
      term.dispose();
    } catch {
      // Ignore.
    }
    term = null;
    fitAddon = null;
  }

  els.terminal.innerHTML = '';

  const TerminalCtor = window.Terminal;
  if (!TerminalCtor) {
    els.terminal.textContent = 'Terminal library failed to load.';
    return;
  }

  const isLight = settings.theme === 'light';
  term = new TerminalCtor({
    fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
    fontSize: settings.fontSize,
    cursorBlink: !touchActive,
    scrollback: 5000,
    theme: isLight
      ? {
          background: '#ffffff',
          foreground: '#1f2328',
          cursor: '#0969da',
          selectionBackground: '#b6d7ff',
        }
      : {
          background: '#0f1115',
          foreground: '#e6edf3',
          cursor: '#58a6ff',
          selectionBackground: '#264f78',
        },
  });

  const Fit = FitAddonCtor();
  if (Fit) {
    fitAddon = new Fit();
    term.loadAddon(fitAddon);
  }

  term.open(els.terminal);
  fit();
  term.focus();

  term.onData((data) => api.terminalWrite(data));
  term.onResize(({ cols, rows }) => api.terminalResize({ cols, rows }));

  // Right-click: copy the selection, or paste when nothing is selected.
  const termElement = term.element || els.terminal;
  termElement.addEventListener('contextmenu', async (event) => {
    event.preventDefault();
    const selection = term.getSelection();
    if (selection) {
      await api.copyText(selection);
      term.clearSelection();
    } else {
      const text = await api.readClipboard();
      if (text) {
        if (typeof term.paste === 'function') term.paste(text);
        else api.terminalWrite(text);
      }
    }
    term.focus();
  });

  const res = await api.terminalStart({ cols: term.cols, rows: term.rows });
  if (!res.ok) {
    term.write(`\r\n[Failed to start terminal: ${res.error}]\r\n`);
  }
  term.focus();
  setTimeout(() => {
    if (term) term.focus();
  }, 30);

  if (window.ResizeObserver) {
    resizeObserver = new ResizeObserver(() => fit());
    resizeObserver.observe(els.terminalWrap);
  }
}

api.onTerminalData((data) => {
  if (term) term.write(data);
});

api.onTerminalExit(({ exitCode }) => {
  if (term) term.write(`\r\n[Terminal exited with code ${exitCode}]\r\n`);
});

// ---------------------------------------------------------------------------
// Folder picker
// ---------------------------------------------------------------------------

let pickerDir = '';
let pickerParent = '';
let pickerEntries = [];

function closePicker() {
  els.picker.classList.add('hidden');
  if (term) term.focus();
}

function renderPickerList() {
  els.pickerPath.textContent = pickerDir;
  els.pickerPath.title = pickerDir;
  els.pickerUp.disabled = !pickerParent;
  els.pickerList.innerHTML = '';

  const showHidden = els.pickerShowHidden.checked;
  const entries = pickerEntries.filter((entry) => showHidden || !entry.hidden);

  if (!entries.length) {
    const empty = document.createElement('li');
    empty.className = 'picker-empty';
    empty.textContent = showHidden ? 'This folder has no subfolders.' : 'No subfolders here. Use "Select this folder".';
    els.pickerList.appendChild(empty);
    return;
  }

  for (const entry of entries) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'picker-item' + (entry.hidden ? ' hidden-folder' : '');
    button.title = entry.path;
    button.dataset.path = entry.path;

    const icon = document.createElement('span');
    icon.className = 'picker-icon';
    icon.textContent = '\u{1F4C1}';
    icon.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'picker-name';
    name.textContent = entry.name;
    button.appendChild(icon);
    button.appendChild(name);

    button.addEventListener('click', () => loadPickerDir(entry.path));
    item.appendChild(button);
    els.pickerList.appendChild(item);
  }
}

function renderPickerDrives(drives) {
  els.pickerDrives.innerHTML = '';
  for (const drive of drives || []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn small picker-drive';
    button.textContent = drive.label;
    button.title = drive.path;
    button.addEventListener('click', () => loadPickerDir(drive.path));
    els.pickerDrives.appendChild(button);
  }
}

async function loadPickerDir(dir) {
  const res = await api.listDirectories(dir);
  pickerDir = res.dir;
  pickerParent = res.parent;
  pickerEntries = Array.isArray(res.entries) ? res.entries : [];
  renderPickerDrives(res.drives);
  renderPickerList();
  if (res.error) {
    const item = document.createElement('li');
    item.className = 'picker-empty';
    item.textContent = 'Cannot read this folder: ' + res.error;
    els.pickerList.prepend(item);
  }
}

async function openPicker() {
  const ws = await api.getWorkspace();
  els.pickerShowHidden.checked = false;
  els.picker.classList.remove('hidden');
  await loadPickerDir(ws.cwd || '');
  els.pickerSelect.focus();
}

async function choosePickerDir() {
  if (!pickerDir) return;
  const result = await api.setWorkspace(pickerDir);
  if (!result || !result.ok) {
    await loadPickerDir(pickerDir);
    return;
  }
  closePicker();
  await refreshWorkspace();
  await initTerminal();
}

els.changeWorkspace.addEventListener('click', () => openPicker());
els.pickerClose.addEventListener('click', closePicker);
els.pickerUp.addEventListener('click', () => {
  if (pickerParent) loadPickerDir(pickerParent);
});
els.pickerSelect.addEventListener('click', () => choosePickerDir());
els.pickerShowHidden.addEventListener('change', renderPickerList);
els.picker.addEventListener('click', (event) => {
  if (event.target === els.picker) closePicker();
});

els.restartTerminal.addEventListener('click', async () => {
  await initTerminal();
});

els.fontMinus.addEventListener('click', () => changeFontSize(-1));
els.fontPlus.addEventListener('click', () => changeFontSize(1));

els.themeToggle.addEventListener('click', () => {
  saveSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' });
});

els.touchToggle.addEventListener('click', () => {
  const order = ['auto', 'on', 'off'];
  const next = order[(order.indexOf(settings.touchMode) + 1) % order.length];
  saveSettings({ touchMode: next });
});

els.fullscreenToggle.addEventListener('click', async () => {
  try {
    const full = await api.toggleFullscreen();
    els.fullscreenToggle.textContent = full ? '[x]' : '[ ]';
  } catch {
    // Ignore.
  }
});

els.openBrowser.addEventListener('click', async () => {
  els.openBrowser.disabled = true;
  const oldText = els.openBrowser.textContent;
  els.openBrowser.textContent = 'Opening...';
  updateStatus('Chrome: starting...', '');
  try {
    const result = await api.openBrowser();
    if (!result.ok) {
      updateStatus('Chrome: failed', 'err');
      els.browserPill.title = result.error || '';
      if (term) term.write(`\r\n[Open Browser failed: ${result.error}]\r\n`);
    }
  } catch (err) {
    updateStatus('Chrome: failed', 'err');
    if (term) term.write(`\r\n[Open Browser failed: ${err && err.message ? err.message : String(err)}]\r\n`);
  } finally {
    els.openBrowser.disabled = false;
    els.openBrowser.textContent = oldText;
    await refreshBrowserStatus();
  }
});

function renderMcpInfo(info) {
  els.claudeCommand.textContent = info.claudeCommand;
  els.jsonConfig.textContent = info.jsonConfig;
  if (info.mcpMode) els.mcpMode.value = info.mcpMode;
  const setup = info.autoSetup || { files: [] };
  const files = Array.isArray(setup.files) ? setup.files : [];
  const head =
    'Mode: ' +
    (setup.mode || info.mcpMode || 'auto') +
    ' | Detected: ' +
    (setup.detected && setup.detected.length ? setup.detected.join(', ') : 'none');
  if (!files.length) {
    els.autoSetupStatus.textContent =
      head +
      '\nNo agent detected. Pick another mode above to write config files, or use the manual config below.';
    return;
  }
  const lines = files.map((file) => {
    const status = file.ok ? 'OK' : 'FAILED';
    const note = file.error ? ' - ' + file.error : file.created ? ' (created)' : file.updated ? ' (updated)' : '';
    return `${status} ${file.agent}: ${file.path}${note}`;
  });
  els.autoSetupStatus.textContent = head + '\n' + lines.join('\n');
}

els.mcpMode.addEventListener('change', async () => {
  const info = await api.setMcpMode(els.mcpMode.value);
  renderMcpInfo(info);
});

function hideGearMenu() {
  els.gearMenu.classList.add('hidden');
  els.gearToggle.setAttribute('aria-expanded', 'false');
}

els.gearToggle.addEventListener('click', () => {
  const open = els.gearMenu.classList.contains('hidden');
  els.gearMenu.classList.toggle('hidden', !open);
  els.gearToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
});

document.addEventListener('pointerdown', (event) => {
  if (!els.gearMenu.classList.contains('hidden') && !els.gearToggle.parentElement.contains(event.target)) {
    hideGearMenu();
  }
});

els.mcpButton.addEventListener('click', async () => {
  hideGearMenu();
  const info = await api.mcpInfo();
  renderMcpInfo(info);
  els.modal.classList.remove('hidden');
  els.modalClose.focus();
});

els.modalClose.addEventListener('click', () => {
  els.modal.classList.add('hidden');
  if (term) term.focus();
});

els.modal.addEventListener('click', (event) => {
  if (event.target === els.modal) {
    els.modal.classList.add('hidden');
    if (term) term.focus();
  }
});

document.querySelectorAll('.copy').forEach((button) => {
  button.addEventListener('click', async () => {
    const targetId = button.getAttribute('data-copy');
    const target = document.getElementById(targetId);
    if (!target) return;
    await api.copyText(target.textContent);
    const old = button.textContent;
    button.textContent = 'Copied';
    setTimeout(() => {
      button.textContent = old;
    }, 1200);
  });
});

// Terminal copy / paste shortcuts.
// CMD / QuickEdit style:
// - Select text, then Enter (or right-click) to copy.
// - Right-click with no selection pastes.
// - Ctrl+C with a selection also copies; without a selection it interrupts the shell.
// - Ctrl+Shift+C copies, Ctrl+Shift+V pastes.
// - Ctrl+Plus / Ctrl+Minus / Ctrl+0 change the font size.
document.addEventListener(
  'keydown',
  async (event) => {
    if (!term) return;
    const key = (event.key || '').toLowerCase();

    if (event.ctrlKey && !event.altKey && (event.key === '+' || event.key === '=')) {
      event.preventDefault();
      changeFontSize(1);
      return;
    }
    if (event.ctrlKey && !event.altKey && event.key === '-') {
      event.preventDefault();
      changeFontSize(-1);
      return;
    }
    if (event.ctrlKey && !event.altKey && event.key === '0') {
      event.preventDefault();
      setFontSizeLocal(13);
      saveSettings({ fontSize: settings.fontSize });
      return;
    }

    if (event.ctrlKey && event.shiftKey && key === 'c') {
      const selection = term.getSelection();
      if (selection) {
        event.preventDefault();
        event.stopPropagation();
        await api.copyText(selection);
        term.clearSelection();
      }
      return;
    }

    if (event.ctrlKey && event.shiftKey && key === 'v') {
      event.preventDefault();
      event.stopPropagation();
      const text = await api.readClipboard();
      if (text) {
        if (typeof term.paste === 'function') term.paste(text);
        else api.terminalWrite(text);
      }
      return;
    }

    if (event.ctrlKey && !event.shiftKey && key === 'c') {
      const selection = term.getSelection();
      if (selection) {
        event.preventDefault();
        event.stopPropagation();
        await api.copyText(selection);
        term.clearSelection();
      }
      return;
    }

    // CMD / QuickEdit style: select text, then press Enter to copy.
    if (key === 'enter' && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey) {
      const selection = term.getSelection();
      if (selection) {
        event.preventDefault();
        event.stopPropagation();
        await api.copyText(selection);
        term.clearSelection();
        term.focus();
      }
      return;
    }

    if (event.key === 'Escape') {
      if (!els.picker.classList.contains('hidden')) {
        closePicker();
      } else if (!els.modal.classList.contains('hidden')) {
        els.modal.classList.add('hidden');
        term.focus();
      } else if (!els.gearMenu.classList.contains('hidden')) {
        hideGearMenu();
      } else if (!els.touchMenu.classList.contains('hidden')) {
        hideTouchMenu();
      }
    }
  },
  true
);

(async function init() {
  try {
    settings = await api.getSettings();
  } catch {
    // Use defaults.
  }
  applySettings();
  await refreshWorkspace();
  await initTerminal();
  await refreshBrowserStatus();
  await initConsole();
  await initDebug();
  setInterval(refreshBrowserStatus, 4000);
})();
