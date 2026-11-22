'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  signBuyerToken,
  MONITOR_OPERATOR_TOKEN,
  isValidUserId,
  computePaymentSignature,
} = require('../../../backend/src/config/auth');

const DEFAULT_BASE_URL = 'http://localhost:8080';
const DEFAULT_CDN_URL = 'http://localhost:8081';

const orderOwnerMap = new Map();

function createRunId() {
  return Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
}

function uuidv4() {
  return crypto.randomUUID();
}

function uniqueUser(runId, tag) {
  const raw = `e2e_u_${runId}_${tag}`;
  return raw.slice(0, 100);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || 'Assertion failed');
  }
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(
      `${label || 'Value mismatch'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

let lastApiCallAt = 0;

// Keep normal sequential API traffic below Nginx LB 20r/s token bucket.
async function pace(minGapMs = 75) {
  const elapsed = Date.now() - lastApiCallAt;
  if (elapsed < minGapMs) {
    await sleep(minGapMs - elapsed);
  }
  lastApiCallAt = Date.now();
}

async function refillRateLimitBucket(ms = 2500) {
  await sleep(ms);
  lastApiCallAt = Date.now();
}

async function reqJson(url, opts = {}) {
  if (opts.paced !== false) {
    await pace(opts.minGapMs || 75);
  }
  const timeoutMs = opts.timeoutMs || 5000;
  const headers = { ...(opts.headers || {}) };

  if (!opts.unauthenticated) {
    if (
      url.includes('/api/monitor/') &&
      !headers['X-Monitor-Token'] &&
      !headers['x-monitor-token'] &&
      !headers.Authorization &&
      !headers.authorization
    ) {
      headers['X-Monitor-Token'] = MONITOR_OPERATOR_TOKEN;
    }

    if (
      url.includes('/api/flashsale/orders') &&
      !headers.Authorization &&
      !headers.authorization &&
      !headers['X-Buyer-Token'] &&
      !headers['x-buyer-token'] &&
      !headers['X-Payment-Signature'] &&
      !headers['x-payment-signature']
    ) {
      try {
        const uObj = new URL(url);
        const queryUser = uObj.searchParams.get('user_id');
        if (queryUser && isValidUserId(queryUser)) {
          headers.Authorization = `Bearer ${signBuyerToken(queryUser.trim())}`;
        } else {
          const m = uObj.pathname.match(/\/api\/flashsale\/orders\/([^/?#]+)/i);
          if (m && m[1]) {
            const normKey = decodeURIComponent(m[1]).trim().toLowerCase();
            const owner = opts.userId || orderOwnerMap.get(normKey) || 'e2e-default-buyer';
            if (isValidUserId(owner)) {
              headers.Authorization = `Bearer ${signBuyerToken(owner.trim())}`;
            }
          }
        }
      } catch {
        // Ignore URL parsing error for non-standard test URLs
      }
    }
  }

  let body = opts.body;
  if (body !== undefined && body !== null && typeof body === 'object' && !(body instanceof Buffer)) {
    body = JSON.stringify(body);
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json';
    }
  }
  const started = Date.now();
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers,
    body,
    redirect: opts.redirect || 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const durationMs = Date.now() - started;
  const text = opts.method === 'HEAD' ? '' : await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return {
    ok: res.ok,
    status: res.status,
    headers: res.headers,
    text,
    json,
    durationMs,
  };
}

async function checkout(
  baseUrl,
  { idempotencyKey, userId, productId = 3, quantity = 1, headers = {}, unauthenticated = false } = {}
) {
  const key = idempotencyKey === undefined ? uuidv4() : idempotencyKey;
  const reqHeaders = { ...headers };
  if (key !== null) {
    reqHeaders['Idempotency-Key'] = key;
  }
  if (
    !unauthenticated &&
    !reqHeaders.Authorization &&
    !reqHeaders.authorization &&
    !reqHeaders['X-Buyer-Token'] &&
    !reqHeaders['x-buyer-token'] &&
    isValidUserId(userId)
  ) {
    reqHeaders.Authorization = `Bearer ${signBuyerToken(userId.trim())}`;
  }
  if (key !== null && key !== undefined && isValidUserId(userId)) {
    orderOwnerMap.set(String(key).trim().toLowerCase(), userId.trim());
  }
  const res = await reqJson(`${baseUrl}/api/flashsale/checkout`, {
    method: 'POST',
    headers: reqHeaders,
    body: { user_id: userId, product_id: productId, quantity },
    unauthenticated,
  });
  return { key, res };
}

async function pollOrderUntil(baseUrl, key, targetStatuses = ['PENDING_PAYMENT', 'CONFIRMED'], opts = {}) {
  const timeoutMs = opts.timeoutMs || 10000;
  const intervalMs = opts.intervalMs || 250;
  const deadline = Date.now() + timeoutMs;
  let lastRes = null;

  while (Date.now() <= deadline) {
    lastRes = await reqJson(`${baseUrl}/api/flashsale/orders/${encodeURIComponent(key)}`, {
      paced: false,
      timeoutMs: 4000,
      userId: opts.userId,
    });
    if (lastRes.status === 200 && lastRes.json && targetStatuses.includes(lastRes.json.status)) {
      return lastRes;
    }
    if (lastRes.status >= 400 && lastRes.status !== 404) {
      throw new Error(`Order poll failed (${lastRes.status}): ${lastRes.text}`);
    }
    await sleep(intervalMs);
  }

  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for order ${key} in [${targetStatuses.join(', ')}]; last=${lastRes ? `${lastRes.status} ${lastRes.text}` : 'none'}`
  );
}

async function checkoutAndWaitPending(baseUrl, { userId, productId = 3, quantity = 1, idempotencyKey } = {}) {
  const { key, res } = await checkout(baseUrl, { idempotencyKey, userId, productId, quantity });
  assert(
    res.status === 202,
    `Expected checkout 202 QUEUED for product ${productId}, got ${res.status}: ${res.text}`
  );
  const pollRes = await pollOrderUntil(baseUrl, key, ['PENDING_PAYMENT', 'CONFIRMED'], {
    timeoutMs: 10000,
    intervalMs: 250,
    userId,
  });
  return { key, checkoutRes: res, orderRes: pollRes };
}

async function withTempFile(filename, content, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teduh-e2e-tmp-'));
  const filePath = path.join(dir, filename);
  try {
    fs.writeFileSync(filePath, content, 'utf8');
    return await fn(filePath, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

module.exports = {
  DEFAULT_BASE_URL,
  DEFAULT_CDN_URL,
  createRunId,
  uuidv4,
  uniqueUser,
  sleep,
  assert,
  assertEqual,
  pace,
  refillRateLimitBucket,
  reqJson,
  checkout,
  pollOrderUntil,
  checkoutAndWaitPending,
  withTempFile,
  signBuyerToken,
  MONITOR_OPERATOR_TOKEN,
  computePaymentSignature,
  orderOwnerMap,
};
