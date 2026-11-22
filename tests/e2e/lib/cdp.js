'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sleep } = require('./http');

const BRAVE_BIN = process.env.BRAVE_BIN || '/usr/bin/brave-browser';
const activeSessions = new Set();
let exitHookRegistered = false;

const VIEWPORTS = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false, touch: false },
  tablet: { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false, touch: true },
  mobile: {
    width: 393,
    height: 852,
    deviceScaleFactor: 3,
    mobile: true,
    screenWidth: 393,
    screenHeight: 852,
    touch: true,
  },
  printA4: { width: 794, height: 1123, deviceScaleFactor: 1, mobile: false, touch: false },
};

function registerCleanupHooks() {
  if (exitHookRegistered) {
    return;
  }
  exitHookRegistered = true;
  const forceCleanup = () => {
    for (const session of activeSessions) {
      session.forceKillSync();
    }
  };
  process.on('exit', forceCleanup);
  process.on('SIGINT', () => {
    forceCleanup();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    forceCleanup();
    process.exit(143);
  });
}

class CdpSession {
  constructor(proc, ws, userDataDir) {
    this.proc = proc;
    this.ws = ws;
    this.userDataDir = userDataDir;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];
    this.httpFailures = [];
    this.mainDocumentStatus = null;
    this.closed = false;
    this._fetchHandler = null;

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method} failed: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result || {});
          }
        }
        return;
      }
      if (msg.method) {
        this._handleEvent(msg.method, msg.params || {});
      }
    });

    ws.addEventListener('close', () => {
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`CDP WebSocket closed while waiting for ${entry.method}`));
      }
      this.pending.clear();
    });
  }

  _handleEvent(method, params) {
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      const text = (params.args || [])
        .map((a) => a.value ?? a.description ?? a.type)
        .join(' ');
      this.consoleErrors.push(text);
    } else if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails || {};
      const desc = details.exception?.description || details.text || 'Uncaught exception';
      this.pageErrors.push(desc);
    } else if (method === 'Network.responseReceived') {
      if (params.type === 'Document' && params.response) {
        this.mainDocumentStatus = params.response.status;
      }
      if (params.response && params.response.status >= 500) {
        this.httpFailures.push(`${params.response.status} ${params.response.url}`);
      }
    } else if (method === 'Fetch.requestPaused' && this._fetchHandler) {
      Promise.resolve(this._fetchHandler(params, this)).catch(() => {});
    }

    const set = this.listeners.get(method);
    if (set) {
      for (const cb of [...set]) {
        cb(params);
      }
    }
  }

  on(method, cb) {
    if (!this.listeners.has(method)) {
      this.listeners.set(method, new Set());
    }
    this.listeners.get(method).add(cb);
    return () => this.listeners.get(method)?.delete(cb);
  }

  once(method, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeoutMs);
      const off = this.on(method, (params) => {
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }

  send(method, params = {}, timeoutMs = 12000) {
    if (this.closed) {
      return Promise.reject(new Error(`CDP session closed before ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout (${timeoutMs}ms) on ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async initDomains() {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('DOM.enable');
    await this.send('Network.enable');
  }

  clearErrors() {
    this.consoleErrors = [];
    this.pageErrors = [];
    this.httpFailures = [];
  }

  async setViewport(presetOrOpts) {
    const vp = typeof presetOrOpts === 'string' ? VIEWPORTS[presetOrOpts] : presetOrOpts;
    if (!vp) {
      throw new Error(`Unknown viewport preset: ${presetOrOpts}`);
    }
    const metrics = {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: vp.deviceScaleFactor || 1,
      mobile: Boolean(vp.mobile),
    };
    if (vp.screenWidth) {
      metrics.screenWidth = vp.screenWidth;
    }
    if (vp.screenHeight) {
      metrics.screenHeight = vp.screenHeight;
    }
    await this.send('Emulation.setDeviceMetricsOverride', metrics);
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: Boolean(vp.touch) });
    return vp;
  }

  async setEmulatedMedia({ media = '', colorScheme = null, reducedMotion = null } = {}) {
    const features = [];
    if (colorScheme) {
      features.push({ name: 'prefers-color-scheme', value: colorScheme });
    }
    if (reducedMotion) {
      features.push({ name: 'prefers-reduced-motion', value: reducedMotion });
    }
    await this.send('Emulation.setEmulatedMedia', { media, features });
  }

  async setOffline(enabled) {
    await this.send('Network.emulateNetworkConditions', {
      offline: Boolean(enabled),
      latency: 0,
      downloadThroughput: enabled ? 0 : -1,
      uploadThroughput: enabled ? 0 : -1,
    });
  }

  async interceptRequests(patterns, handler) {
    this._fetchHandler = handler;
    await this.send('Fetch.enable', { patterns });
  }

  async clearInterceptions() {
    this._fetchHandler = null;
    try {
      await this.send('Fetch.disable');
    } catch {
      // Ignore if session already tearing down.
    }
  }

  async navigate(url, { waitUntil = 'load', settleMs = 450, timeoutMs = 15000 } = {}) {
    this.clearErrors();
    this.mainDocumentStatus = null;
    const eventName = waitUntil === 'domcontentloaded' ? 'Page.domContentEventFired' : 'Page.loadEventFired';
    const loaded = this.once(eventName, timeoutMs);
    await this.send('Page.navigate', { url });
    await loaded;
    if (settleMs > 0) {
      await sleep(settleMs);
    }
    return { status: this.mainDocumentStatus };
  }

  async reload({ waitUntil = 'load', settleMs = 500, timeoutMs = 15000 } = {}) {
    this.clearErrors();
    const eventName = waitUntil === 'domcontentloaded' ? 'Page.domContentEventFired' : 'Page.loadEventFired';
    const loaded = this.once(eventName, timeoutMs);
    await this.send('Page.reload', { ignoreCache: false });
    await loaded;
    if (settleMs > 0) {
      await sleep(settleMs);
    }
  }

  async evaluate(fnOrExpr, ...args) {
    const expression =
      typeof fnOrExpr === 'function'
        ? `(${fnOrExpr.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`
        : fnOrExpr;
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Browser evaluation threw an exception';
      throw new Error(msg);
    }
    return res.result ? res.result.value : undefined;
  }

  async pressKey(key, code, windowsVirtualKeyCode) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
    });
  }

  async uploadFile(selector, filePath) {
    const { root } = await this.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await this.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector,
    });
    if (!nodeId) {
      throw new Error(`File input not found for selector: ${selector}`);
    }
    await this.send('DOM.setFileInputFiles', {
      nodeId,
      files: [path.resolve(filePath)],
    });
  }

  async waitFor(fn, { timeoutMs = 8000, intervalMs = 150, message = 'Condition timed out' } = {}, ...args) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      const value = await this.evaluate(fn, ...args);
      if (value) {
        return value;
      }
      await sleep(intervalMs);
    }
    throw new Error(message);
  }

  async clickByText(selector, patternSource, flags = 'i') {
    return this.evaluate(
      (sel, src, fl) => {
        const re = new RegExp(src, fl);
        const candidates = [...document.querySelectorAll(sel)].filter((el) => {
          if (el.closest('[inert], [aria-hidden="true"]')) {
            return false;
          }
          const style = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return (
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            rect.width > 0 &&
            rect.height > 0 &&
            !el.disabled
          );
        });
        const match = candidates.find((el) => {
          const label = [el.innerText, el.textContent, el.getAttribute('aria-label'), el.getAttribute('title')]
            .filter(Boolean)
            .join(' ')
            .trim();
          return re.test(label);
        });
        if (!match) {
          return { clicked: false, count: candidates.length };
        }
        match.scrollIntoView({ block: 'center', inline: 'center' });
        match.click();
        return { clicked: true, label: (match.innerText || match.getAttribute('aria-label') || '').trim() };
      },
      selector,
      patternSource,
      flags
    );
  }

  async fillInput(selector, value) {
    return this.evaluate(
      (sel, val) => {
        const el = document.querySelector(sel);
        if (!el) {
          return false;
        }
        el.focus();
        const proto =
          el.tagName === 'TEXTAREA'
            ? HTMLTextAreaElement.prototype
            : el.tagName === 'SELECT'
              ? HTMLSelectElement.prototype
              : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) {
          setter.call(el, val);
        } else {
          el.value = val;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      },
      selector,
      value
    );
  }

  forceKillSync() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    try {
      this.ws?.close();
    } catch {
      // Ignore socket close error during shutdown.
    }
    try {
      if (this.proc?.pid) {
        if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(this.proc.pid), '/T', '/F'], { stdio: 'ignore' });
        else process.kill(-this.proc.pid, 'SIGKILL');
      }
    } catch {
      // Process group already exited.
    }
    try {
      fs.rmSync(this.userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      // Best-effort sync removal on abrupt exit.
    }
  }

  async close() {
    if (this.closed) {
      return;
    }
    try {
      await Promise.race([this.send('Browser.close', {}, 1200), sleep(1000)]);
    } catch {
      // Fall through to process-group SIGKILL.
    }
    try {
      this.ws.close();
    } catch {
      // Ignore closed WebSocket.
    }
    // Kill entire detached process group so helper processes cannot recreate profile files.
    try {
      if (this.proc?.pid) {
        if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(this.proc.pid), '/T', '/F'], { stdio: 'ignore' });
        else process.kill(-this.proc.pid, 'SIGKILL');
      }
    } catch {
      // Process group already dead.
    }
    // Chromium helpers can briefly retain Windows profile handles after the process exits.
    await fs.promises.rm(this.userDataDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 125 });
    this.closed = true;
    activeSessions.delete(this);
  }
}

async function launchBrowser({ viewport = 'desktop', timeoutMs = 15000 } = {}) {
  registerCleanupHooks();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teduh-e2e-cdp-'));
  const args = [
    '--headless',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];

  const proc = spawn(BRAVE_BIN, args, {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let port;
  try {
    port = await new Promise((resolve, reject) => {
      let stderrBuf = '';
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for Brave CDP port; stderr=${stderrBuf}`));
      }, timeoutMs);

      proc.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString();
        const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });

      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Brave exited early (${code}); stderr=${stderrBuf}`));
      });
    });

    let pageTarget = null;
    let lastTargets = [];
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const targetsRes = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(5000),
      });
      lastTargets = await targetsRes.json();
      pageTarget = lastTargets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (pageTarget) {
        break;
      }
      await sleep(100);
    }
    if (!pageTarget) {
      throw new Error(`No page CDP target found in ${JSON.stringify(lastTargets)}`);
    }

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket connect timeout')), 5000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${err.message || err}`));
      });
    });

    const session = new CdpSession(proc, ws, userDataDir);
    activeSessions.add(session);
    await session.initDomains();
    if (viewport) {
      await session.setViewport(viewport);
    }
    return session;
  } catch (err) {
    try {
      if (proc?.pid) {
        if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
        else process.kill(-proc.pid, 'SIGKILL');
      }
    } catch {
      // Ignore cleanup error on failed launch.
    }
    await sleep(150);
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw err;
  }
}

async function withBrowser(fn, opts = {}) {
  const session = await launchBrowser(opts);
  try {
    return await fn(session);
  } finally {
    await session.close();
  }
}

module.exports = {
  VIEWPORTS,
  CdpSession,
  launchBrowser,
  withBrowser,
};
