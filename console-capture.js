// Capture console logs from the debug Chrome window via Chrome DevTools Protocol.
// Polls /json/list for page targets and attaches a WebSocket to each one.
// Pure Node (fetch + global WebSocket); no Electron imports so it can be tested alone.

const MAX_ENTRIES = 500;
const POLL_MS = 1500;
const API_TYPES = new Set(['XHR', 'Fetch']);
// Fetch domain patterns: pause only API calls at the request stage.
const FETCH_PATTERNS = [
  { urlPattern: '*', resourceType: 'XHR', requestStage: 'Request' },
  { urlPattern: '*', resourceType: 'Fetch', requestStage: 'Request' },
];

function fetchEnableParams() {
  return { patterns: FETCH_PATTERNS.map((p) => ({ ...p })) };
}

function remoteArgText(arg) {
  if (!arg || typeof arg !== 'object') return String(arg);
  if (arg.type === 'undefined') return 'undefined';
  if (Object.prototype.hasOwnProperty.call(arg, 'value')) {
    if (typeof arg.value === 'string') return arg.value;
    try {
      return JSON.stringify(arg.value);
    } catch {
      return String(arg.value);
    }
  }
  if (arg.unserializableValue !== undefined) return String(arg.unserializableValue);
  if (arg.type === 'function') return 'function';
  if (arg.description !== undefined) return String(arg.description);
  return arg.type || '';
}

function runtimeLevel(type) {
  switch (type) {
    case 'warning':
      return 'warn';
    case 'error':
    case 'assert':
      return 'error';
    case 'info':
      return 'info';
    case 'debug':
    case 'trace':
      return 'debug';
    default:
      return 'log';
  }
}

function logLevel(level) {
  switch (level) {
    case 'warning':
      return 'warn';
    case 'error':
      return 'error';
    case 'info':
      return 'info';
    case 'verbose':
      return 'debug';
    default:
      return 'log';
  }
}

function sourceFromFrame(frame) {
  if (!frame) return '';
  const url = frame.url || '';
  if (!url) return '';
  const line = typeof frame.lineNumber === 'number' ? frame.lineNumber + 1 : '';
  return line ? `${url}:${line}` : url;
}

function createConsoleCapture(options = {}) {
  const port = Number(options.port || 9222);
  const onEntry = typeof options.onEntry === 'function' ? options.onEntry : () => {};
  const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};
  const onNetwork = typeof options.onNetwork === 'function' ? options.onNetwork : () => {};
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0 ? options.maxEntries : MAX_ENTRIES;

  const entries = [];
  const requests = [];
  const requestMap = new Map();
  const targets = new Map();
  const paused = new Map();
  let interceptEnabled = false;
  let seq = 0;
  let netSeq = 0;
  let timer = null;
  let stopped = true;
  let lastStatusKey = '';

  function status() {
    return { connected: targets.size > 0, tabs: targets.size };
  }

  function emitStatus() {
    const s = status();
    const key = (s.connected ? '1' : '0') + ':' + s.tabs;
    if (key === lastStatusKey) return;
    lastStatusKey = key;
    try {
      onStatus(s);
    } catch {
      // Ignore listener errors.
    }
  }

  function push(entry) {
    const item = {
      id: ++seq,
      at: Date.now(),
      level: entry.level || 'log',
      text: String(entry.text == null ? '' : entry.text),
      source: entry.source || '',
      pageUrl: entry.pageUrl || '',
    };
    entries.push(item);
    if (entries.length > maxEntries) entries.splice(0, entries.length - maxEntries);
    try {
      onEntry(item);
    } catch {
      // Ignore listener errors.
    }
  }

  function emitNetwork(entry) {
    try {
      onNetwork({ ...entry });
    } catch {
      // Ignore listener errors.
    }
  }

  function pushRequest(entry) {
    requests.push(entry);
    if (requests.length > maxEntries) requests.splice(0, requests.length - maxEntries);
  }

  function makeRequestEntry(state, req, type) {
    return {
      id: ++netSeq,
      at: Date.now(),
      method: String(req.method || 'GET').toUpperCase(),
      url: String(req.url || ''),
      status: null,
      resourceType: type,
      durationMs: null,
      failed: false,
      paused: false,
      pageUrl: state.url,
      requestHeaders: req.headers && typeof req.headers === 'object' ? { ...req.headers } : {},
      postData: req.postData ? String(req.postData).slice(0, 4000) : '',
      responseHeaders: {},
      statusText: '',
      protocol: '',
      errorText: '',
      responseBody: '',
    };
  }

  function failPausedForTarget(targetId) {
    for (const [key, rec] of paused) {
      if (rec.targetId !== targetId) continue;
      paused.delete(key);
      if (!rec.entry) continue;
      rec.entry.paused = false;
      rec.entry.failed = true;
      rec.entry.errorText = 'Browser target closed';
      if (requests.includes(rec.entry)) emitNetwork(rec.entry);
    }
  }

  async function continueOne(rec) {
    const res = await command(rec.state, 'Fetch.continueRequest', { requestId: rec.fetchId });
    const entry = rec.entry;
    if (entry) {
      entry.paused = false;
      if (res && res.error) {
        entry.failed = true;
        entry.errorText = res.error.message || 'Continue failed';
      }
      if (requests.includes(entry)) emitNetwork(entry);
    }
  }

  // Continue only the oldest paused call. One call per press.
  async function continuePaused() {
    const first = paused.entries().next();
    if (first.done) return { ok: true, continued: 0, paused: 0 };
    const [key, rec] = first.value;
    paused.delete(key);
    await continueOne(rec);
    return { ok: true, continued: 1, paused: paused.size };
  }

  async function continueAllPaused() {
    const records = [...paused.values()];
    paused.clear();
    for (const rec of records) await continueOne(rec);
    return { ok: true, continued: records.length, paused: 0 };
  }

  async function setIntercept(enabled) {
    const next = !!enabled;
    if (next === interceptEnabled) return { ok: true, enabled: interceptEnabled, paused: paused.size };
    interceptEnabled = next;
    const live = [...targets.values()].filter((s) => s.ws && s.ws.readyState === 1);
    if (next) {
      for (const state of live) {
        await command(state, 'Fetch.enable', fetchEnableParams());
      }
    } else {
      await continueAllPaused();
      for (const state of live) {
        await command(state, 'Fetch.disable');
      }
    }
    return { ok: true, enabled: interceptEnabled, paused: paused.size };
  }

  function interceptState() {
    return { enabled: interceptEnabled, paused: paused.size };
  }

  function handleMessage(targetId, state, raw) {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!msg) return;
    if (!msg.method) {
      if (typeof msg.id === 'number' && state.pending && state.pending.has(msg.id)) {
        const done = state.pending.get(msg.id);
        state.pending.delete(msg.id);
        done(msg);
      }
      return;
    }

    if (msg.method === 'Fetch.requestPaused') {
      const p = msg.params || {};
      const fetchId = String(p.requestId || '');
      if (!fetchId) return;
      if (!API_TYPES.has(p.resourceType)) {
        // Not an API call: let it continue at once.
        command(state, 'Fetch.continueRequest', { requestId: fetchId });
        return;
      }
      const req = p.request || {};
      const netKey = targetId + ':' + String(p.networkId || fetchId);
      let entry = requestMap.get(netKey);
      if (entry) {
        if (req.method) entry.method = String(req.method).toUpperCase();
        if (req.url) entry.url = String(req.url);
        if (req.headers && typeof req.headers === 'object') entry.requestHeaders = { ...req.headers };
        if (req.postData) entry.postData = String(req.postData).slice(0, 4000);
        entry.resourceType = p.resourceType;
      } else {
        entry = makeRequestEntry(state, req, p.resourceType);
        requestMap.set(netKey, entry);
        pushRequest(entry);
      }
      entry.paused = true;
      paused.set(targetId + ':' + fetchId, { targetId, fetchId, state, entry });
      emitNetwork(entry);
      return;
    }

    if (msg.method === 'Network.requestWillBeSent') {
      const p = msg.params || {};
      if (!API_TYPES.has(p.type)) return;
      const req = p.request || {};
      const key = targetId + ':' + String(p.requestId);
      const existing = requestMap.get(key);
      if (existing && existing.paused && !p.redirectResponse) {
        // The Fetch domain reported this request first; keep the same row.
        emitNetwork(existing);
        return;
      }
      const entry = makeRequestEntry(state, req, p.type);
      requestMap.set(key, entry);
      pushRequest(entry);
      emitNetwork(entry);
      return;
    }

    if (msg.method === 'Network.responseReceived') {
      const p = msg.params || {};
      const entry = requestMap.get(targetId + ':' + p.requestId);
      if (!entry) return;
      const res = p.response || {};
      if (typeof res.status === 'number') entry.status = res.status;
      entry.statusText = String(res.statusText || '');
      entry.protocol = String(res.protocol || '');
      entry.responseHeaders = res.headers && typeof res.headers === 'object' ? { ...res.headers } : {};
      entry.durationMs = Date.now() - entry.at;
      emitNetwork(entry);
      return;
    }

    if (msg.method === 'Network.loadingFinished') {
      const p = msg.params || {};
      const key = targetId + ':' + p.requestId;
      const entry = requestMap.get(key);
      if (!entry) return;
      entry.durationMs = Date.now() - entry.at;
      requestMap.delete(key);
      emitNetwork(entry);
      if (state.ws && state.pending) {
        const cmdId = state.nextId++;
        state.pending.set(cmdId, (res) => {
          const result = res && res.result;
          if (!result || typeof result.body !== 'string') return;
          let text = result.body;
          if (result.base64Encoded) {
            try {
              text = Buffer.from(text, 'base64').toString('utf8');
            } catch {
              // Keep the raw text when decoding fails.
            }
          }
          entry.responseBody = String(text).slice(0, 20000);
          emitNetwork(entry);
        });
        try {
          state.ws.send(
            JSON.stringify({ id: cmdId, method: 'Network.getResponseBody', params: { requestId: p.requestId } })
          );
        } catch {
          state.pending.delete(cmdId);
        }
      }
      return;
    }

    if (msg.method === 'Network.loadingFailed') {
      const p = msg.params || {};
      const key = targetId + ':' + p.requestId;
      const entry = requestMap.get(key);
      if (!entry) return;
      entry.failed = true;
      entry.errorText = String(p.errorText || '');
      entry.durationMs = Date.now() - entry.at;
      requestMap.delete(key);
      emitNetwork(entry);
      return;
    }

    if (msg.method === 'Runtime.consoleAPICalled') {
      const p = msg.params || {};
      const args = Array.isArray(p.args) ? p.args : [];
      const frame = p.stackTrace && p.stackTrace.callFrames && p.stackTrace.callFrames[0];
      push({
        level: runtimeLevel(p.type),
        text: args.map(remoteArgText).join(' '),
        source: sourceFromFrame(frame),
        pageUrl: state.url,
      });
      return;
    }

    if (msg.method === 'Runtime.exceptionThrown') {
      const d = (msg.params && msg.params.exceptionDetails) || {};
      const text =
        (d.exception && d.exception.description) ||
        d.text ||
        'Uncaught error';
      const line = typeof d.lineNumber === 'number' ? `:${d.lineNumber + 1}` : '';
      push({
        level: 'error',
        text,
        source: d.url ? d.url + line : '',
        pageUrl: state.url,
      });
      return;
    }

    if (msg.method === 'Log.entryAdded') {
      const e = (msg.params && msg.params.entry) || {};
      const line = typeof e.lineNumber === 'number' ? `:${e.lineNumber + 1}` : '';
      push({
        level: logLevel(e.level),
        text: e.text || '',
        source: e.url ? e.url + line : '',
        pageUrl: state.url,
      });
    }
  }

  function attach(target) {
    if (!target || !target.webSocketDebuggerUrl) return;
    if (typeof WebSocket !== 'function') return;
    let ws;
    try {
      ws = new WebSocket(target.webSocketDebuggerUrl);
    } catch {
      return;
    }
    const state = {
      ws,
      url: target.url || '',
      title: target.title || '',
      pending: new Map(),
      nextId: 4,
    };
    targets.set(target.id, state);

    ws.addEventListener('open', () => {
      if (targets.get(target.id) !== state) return;
      try {
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.enable' }));
        ws.send(JSON.stringify({ id: 2, method: 'Log.enable' }));
        ws.send(JSON.stringify({ id: 3, method: 'Network.enable' }));
        if (interceptEnabled) {
          ws.send(JSON.stringify({ id: state.nextId++, method: 'Fetch.enable', params: fetchEnableParams() }));
        }
      } catch {
        // Ignore send errors; close handler will clean up.
      }
      emitStatus();
    });

    ws.addEventListener('message', (event) => {
      if (targets.get(target.id) !== state) return;
      handleMessage(target.id, state, event.data);
    });

    ws.addEventListener('close', () => {
      if (state.pending) state.pending.clear();
      failPausedForTarget(target.id);
      if (targets.get(target.id) === state) {
        targets.delete(target.id);
        emitStatus();
      }
    });

    ws.addEventListener('error', () => {
      try {
        ws.close();
      } catch {
        // Ignore.
      }
    });
  }

  function command(state, method, params) {
    return new Promise((resolve) => {
      if (!state || !state.ws || !state.pending) return resolve(null);
      const id = state.nextId++;
      const timer = setTimeout(() => {
        if (state.pending.delete(id)) resolve(null);
      }, 1500);
      state.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      try {
        state.ws.send(JSON.stringify({ id, method, params: params || {} }));
      } catch {
        clearTimeout(timer);
        state.pending.delete(id);
        resolve(null);
      }
    });
  }

  async function reloadActivePage() {
    const pages = [...targets.values()].filter((s) => s.ws && s.ws.readyState === 1);
    if (!pages.length) return { ok: false, message: 'Chrome is not open' };
    let chosen = null;
    for (const state of pages) {
      const res = await command(state, 'Runtime.evaluate', {
        expression: 'document.visibilityState',
        returnByValue: true,
      });
      const value = res && res.result && res.result.result && res.result.result.value;
      if (value === 'visible') {
        chosen = state;
        break;
      }
    }
    if (!chosen) chosen = pages.find((s) => /^https?:/i.test(s.url || '')) || pages[0];
    const res = await command(chosen, 'Page.reload', { ignoreCache: false });
    if (res && res.error) return { ok: false, message: res.error.message || 'Reload failed' };
    return { ok: true, url: chosen.url };
  }

  function closeAll() {
    for (const [id, state] of targets) {
      targets.delete(id);
      if (state.pending) state.pending.clear();
      try {
        state.ws.close();
      } catch {
        // Ignore.
      }
    }
    emitStatus();
  }

  async function poll() {
    if (stopped) return;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (!res.ok) throw new Error('CDP list failed');
      const list = await res.json();
      const pages = (Array.isArray(list) ? list : []).filter(
        (t) => t && t.type === 'page' && t.webSocketDebuggerUrl
      );
      const seen = new Set();
      for (const page of pages) {
        seen.add(page.id);
        const existing = targets.get(page.id);
        if (!existing) {
          attach(page);
        } else {
          existing.url = page.url || existing.url;
          existing.title = page.title || existing.title;
        }
      }
      for (const [id, state] of targets) {
        if (!seen.has(id)) {
          targets.delete(id);
          try {
            state.ws.close();
          } catch {
            // Ignore.
          }
        }
      }
      emitStatus();
    } catch {
      // Chrome is not running (or the list call failed): close stale connections.
      closeAll();
    }
    if (!stopped) timer = setTimeout(poll, POLL_MS);
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      poll();
    },
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      closeAll();
    },
    clear() {
      entries.length = 0;
    },
    snapshot() {
      return entries.slice();
    },
    clearNetwork() {
      const pendingPaused = [...paused.values()];
      paused.clear();
      for (const rec of pendingPaused) {
        command(rec.state, 'Fetch.continueRequest', { requestId: rec.fetchId });
        if (rec.entry) rec.entry.paused = false;
      }
      requests.length = 0;
      requestMap.clear();
    },
    networkSnapshot() {
      return requests.map((entry) => ({ ...entry }));
    },
    setIntercept,
    continuePaused,
    interceptState,
    reloadActivePage,
    status,
  };
}

module.exports = { createConsoleCapture };
