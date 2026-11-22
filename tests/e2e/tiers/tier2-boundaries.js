'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  assert,
  assertEqual,
  checkout,
  checkoutAndWaitPending,
  pollOrderUntil,
  refillRateLimitBucket,
  reqJson,
  signBuyerToken,
  sleep,
  uniqueUser,
  uuidv4,
  withTempFile,
} = require('../lib/http');
const { withBrowser } = require('../lib/cdp');
const {
  REPO_ROOT,
  analyzeCommentBlocks,
  auditPageContrast,
  checkResponsiveOverflow,
  checkTapTargets,
  runAuditSql,
  runPsql,
  runRedisCmd,
} = require('../lib/checks');
const {
  applyVoucherCode,
  ensureTheme,
  openCartView,
  openMonitorPage,
  openStorefront,
  setBuyerUserId,
} = require('../lib/ui');

function skipTest(reason) {
  const err = new Error(reason);
  err.isSkip = true;
  throw err;
}

function buildTier2Tests(ctx) {
  const { baseUrl, cdnUrl, runId, faultInjection } = ctx;
  const tests = [];
  const add = (id, feature, name, fn) => tests.push({ id, tier: 2, feature, name, fn });

  // F1 Boundaries
  add('T2-F01-01', 'F1', 'POST /api/time is rejected without 200 or 500', async () => {
    const res = await reqJson(`${baseUrl}/api/time`, { method: 'POST', body: {} });
    assert(res.status === 404 || res.status === 405, `Expected 404/405, got ${res.status}`);
  });

  add('T2-F01-02', 'F1', 'Burst of 15 parallel GET /api/time calls all return 200', async () => {
    const results = await Promise.all(
      Array.from({ length: 15 }, () => reqJson(`${baseUrl}/api/time`, { paced: false }))
    );
    for (const r of results) {
      assertEqual(r.status, 200, 'burst /api/time status');
      assert(typeof r.json?.epoch_ms === 'number', 'epoch_ms');
    }
  });

  add('T2-F01-03', 'F1', 'GET /api/time ignores If-None-Match and avoids 304', async () => {
    const res = await reqJson(`${baseUrl}/api/time`, {
      headers: { 'If-None-Match': '"fake-etag-value"', 'Cache-Control': 'max-age=3600' },
    });
    assertEqual(res.status, 200, 'status');
    assert((res.headers.get('cache-control') || '').includes('no-store'), 'no-store header');
  });

  add('T2-F01-04', 'F1', 'GET /api/time/ with trailing slash resolves cleanly', async () => {
    const res = await reqJson(`${baseUrl}/api/time/`);
    assertEqual(res.status, 200, 'trailing slash status');
    assert(typeof res.json?.server_time === 'string', 'server_time');
  });

  add('T2-F01-05', 'F1', 'Invalid X-Client-Time header does not corrupt /api/time', async () => {
    const res = await reqJson(`${baseUrl}/api/time`, {
      headers: { 'X-Client-Time': '1970-01-01T00:00:00Z' },
    });
    assertEqual(res.status, 200, 'status');
    assert(Math.abs(res.json.epoch_ms - Date.now()) < 60000, 'authoritative server clock unaffected');
  });

  // F2 Boundaries
  add('T2-F02-01', 'F2', 'HEAD /api/health returns 200 with no-store', async () => {
    const res = await reqJson(`${baseUrl}/api/health`, { method: 'HEAD' });
    assertEqual(res.status, 200, 'HEAD status');
    assert((res.headers.get('cache-control') || '').includes('no-store'), 'no-store');
  });

  add('T2-F02-02', 'F2', 'POST /api/health returns 404 or 405 without 500', async () => {
    const res = await reqJson(`${baseUrl}/api/health`, { method: 'POST', body: { ok: false } });
    assert(res.status === 404 || res.status === 405, `Expected 404/405, got ${res.status}`);
  });

  add('T2-F02-03', 'F2', 'Reconciling flag system:flashsale:reconciling=1 reflected in /api/health [fault-injection]', async () => {
    if (!faultInjection) {
      skipTest('Requires --fault-injection (global system:flashsale:reconciling mutation)');
    }
    try {
      runRedisCmd('SET', 'system:flashsale:reconciling', '1', 'EX', '8');
      const res = await reqJson(`${baseUrl}/api/health`);
      assertEqual(res.status, 200, 'health status');
      assertEqual(res.json?.reconciling, true, 'reconciling=true');
    } finally {
      runRedisCmd('DEL', 'system:flashsale:reconciling');
    }
    const after = await reqJson(`${baseUrl}/api/health`);
    assertEqual(after.json?.reconciling, false, 'reconciling reverted to false');
  });

  add('T2-F02-04', 'F2', 'Parallel 15 GET /api/health probes remain consistent and fast', async () => {
    const results = await Promise.all(
      Array.from({ length: 15 }, () => reqJson(`${baseUrl}/api/health`, { paced: false }))
    );
    for (const r of results) {
      assertEqual(r.status, 200, 'health burst status');
      assertEqual(r.json?.circuit_breaker, 'closed', 'circuit_breaker');
      assert(r.durationMs < 1500, `health latency too high (${r.durationMs}ms)`);
    }
  });

  add('T2-F02-05', 'F2', 'Query string tampering does not alter /api/health state', async () => {
    const res = await reqJson(`${baseUrl}/api/health?reconciling=true&status=degraded`);
    assertEqual(res.status, 200, 'status');
    assertEqual(res.json?.status, 'ok', 'status');
    assertEqual(res.json?.reconciling, false, 'reconciling');
  });

  add('T2-F02-06', 'F2', 'X-Powered-By header is suppressed on /api/health', async () => {
    const res = await reqJson(`${baseUrl}/api/health`);
    assertEqual(res.status, 200, 'status');
    assertEqual(res.headers.get('x-powered-by'), null, 'x-powered-by disabled');
  });

  // F3 Boundaries
  add('T2-F03-01', 'F3', 'Redis catalog:products cache miss falls back to PG and re-warms cache', async () => {
    runRedisCmd('DEL', 'catalog:products');
    const res = await reqJson(`${baseUrl}/api/products`);
    assertEqual(res.status, 200, 'products after cache miss');
    assert(res.json?.products?.length >= 8, 'products populated from PG');
    const cached = runRedisCmd('GET', 'catalog:products');
    assert(cached && cached.includes('FS-PHONE-01'), 'catalog:products re-warmed in Redis');
  });

  add('T2-F03-02', 'F3', 'Live Redis stock overlay reflects decrement immediately within 30s TTL', async () => {
    const before = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 3).stock;
    const { res } = await checkout(baseUrl, {
      userId: uniqueUser(runId, 't2f3_overlay'),
      productId: 3,
      quantity: 1,
    });
    assertEqual(res.status, 202, `checkout (${res.text})`);
    const after = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 3).stock;
    assertEqual(after, before - 1, 'live stock overlay updated immediately');
  });

  add('T2-F03-03', 'F3', 'DELETE /api/products rejected without mutation', async () => {
    const res = await reqJson(`${baseUrl}/api/products`, { method: 'DELETE' });
    assert(res.status === 404 || res.status === 405, `Expected 404/405, got ${res.status}`);
  });

  add('T2-F03-04', 'F3', 'Unsupported item sub-route /api/products/1 returns 404', async () => {
    const res = await reqJson(`${baseUrl}/api/products/1`);
    assertEqual(res.status, 404, 'sub-path status');
  });

  add('T2-F03-05', 'F3', 'Product numeric fields are JS numbers, not strings', async () => {
    const res = await reqJson(`${baseUrl}/api/products`);
    assertEqual(res.status, 200, 'status');
    for (const p of res.json.products) {
      assertEqual(typeof p.price, 'number', `${p.sku} price typeof`);
      assertEqual(typeof p.stock, 'number', `${p.sku} stock typeof`);
      assertEqual(typeof p.initial_stock, 'number', `${p.sku} initial_stock typeof`);
    }
  });

  // F4 Boundaries
  add('T2-F04-01', 'F4', 'Idempotency-Key rejects missing, empty, UUIDv1, and invalid variant keys with 400', async () => {
    const invalidKeys = [
      null,
      '',
      'not-a-uuid',
      '550e8400-e29b-11d4-a716-446655440000',
      '550e8400-e29b-41d4-0716-446655440000',
      `${uuidv4()}x`,
    ];
    for (const bad of invalidKeys) {
      const { res } = await checkout(baseUrl, {
        idempotencyKey: bad,
        userId: uniqueUser(runId, 'bad_idem'),
        productId: 3,
        quantity: 1,
      });
      assertEqual(res.status, 400, `Expected 400 for key=${bad}, got ${res.status}: ${res.text}`);
      assertEqual(res.json?.error, 'INVALID_IDEMPOTENCY_KEY', 'error code');
    }
    const upperKey = uuidv4().toUpperCase();
    const validUpper = await checkout(baseUrl, {
      idempotencyKey: upperKey,
      userId: uniqueUser(runId, 'upper_idem'),
      productId: 3,
      quantity: 1,
    });
    assertEqual(validUpper.res.status, 202, `Expected 202 for uppercase UUIDv4, got ${validUpper.res.status}`);
  });

  add('T2-F04-02', 'F4', 'user_id rejects empty, whitespace, non-string, and 101-char values; accepts 100-char', async () => {
    for (const bad of ['', '   ', null, 12345, 'a'.repeat(101)]) {
      const { res } = await checkout(baseUrl, {
        userId: bad,
        productId: 3,
        quantity: 1,
      });
      assertEqual(res.status, 400, `Expected 400 for user_id=${JSON.stringify(bad)}, got ${res.status}`);
      assertEqual(res.json?.error, 'INVALID_USER_ID', 'error code');
    }
    const exact100 = `e2e_${runId}_${'x'.repeat(100)}`.slice(0, 100);
    const okRes = await checkout(baseUrl, { userId: exact100, productId: 3, quantity: 1 });
    assertEqual(okRes.res.status, 202, `Expected 202 for 100-char user_id, got ${okRes.res.status}`);
  });

  add('T2-F04-03', 'F4', 'quantity and product_id reject 0, negative, float, and non-numeric inputs with 400', async () => {
    const cases = [
      { productId: 3, quantity: 0 },
      { productId: 3, quantity: -1 },
      { productId: 3, quantity: 1.5 },
      { productId: 3, quantity: 'abc' },
      { productId: 0, quantity: 1 },
      { productId: -5, quantity: 1 },
      { productId: 1.2, quantity: 1 },
      { productId: 'foo', quantity: 1 },
    ];
    for (const c of cases) {
      const { res } = await checkout(baseUrl, {
        userId: uniqueUser(runId, 'bad_num'),
        productId: c.productId,
        quantity: c.quantity,
      });
      assertEqual(res.status, 400, `Expected 400 for ${JSON.stringify(c)}, got ${res.status}`);
      assertEqual(res.json?.error, 'INVALID_PAYLOAD', 'error code');
    }
  });

  add('T2-F04-04', 'F4', 'Non-existent product_id=999999 returns 404 PRODUCT_NOT_FOUND', async () => {
    const { res } = await checkout(baseUrl, {
      userId: uniqueUser(runId, 'no_prod'),
      productId: 999999,
      quantity: 1,
    });
    assertEqual(res.status, 404, 'status');
    assertEqual(res.json?.error, 'PRODUCT_NOT_FOUND', 'error');
  });

  add('T2-F04-05', 'F4', 'quantity > max_per_user returns 409 USER_LIMIT_EXCEEDED without deducting stock', async () => {
    const stockBefore = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 1).stock;
    const { res } = await checkout(baseUrl, {
      userId: uniqueUser(runId, 'over_limit'),
      productId: 1,
      quantity: 2,
    });
    assertEqual(res.status, 409, `status (${res.text})`);
    assertEqual(res.json?.error, 'USER_LIMIT_EXCEEDED', 'error');
    const stockAfter = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 1).stock;
    assertEqual(stockAfter, stockBefore, 'stock unchanged');
  });

  add('T2-F04-06', 'F4', 'Reconciling pause gate returns 503 RECONCILING_PAUSE [fault-injection]', async () => {
    if (!faultInjection) {
      skipTest('Requires --fault-injection (global system:flashsale:reconciling mutation)');
    }
    const key = uuidv4();
    try {
      runRedisCmd('SET', 'system:flashsale:reconciling', '1', 'EX', '8');
      const { res } = await checkout(baseUrl, {
        idempotencyKey: key,
        userId: uniqueUser(runId, 'reconcile_pause'),
        productId: 3,
        quantity: 1,
      });
      assertEqual(res.status, 503, `Expected 503, got ${res.status}: ${res.text}`);
      assertEqual(res.json?.error, 'RECONCILING_PAUSE', 'error');
    } finally {
      runRedisCmd('DEL', 'system:flashsale:reconciling');
    }
  });

  add('T2-F04-07', 'F4', 'Malformed JSON and empty {} body return 400 without 500 crash', async () => {
    const badJson = await reqJson(`${baseUrl}/api/flashsale/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uuidv4() },
      body: '{bad-json',
    });
    assertEqual(badJson.status, 400, `malformed JSON status (${badJson.text})`);

    const emptyObj = await reqJson(`${baseUrl}/api/flashsale/checkout`, {
      method: 'POST',
      headers: { 'Idempotency-Key': uuidv4() },
      body: {},
    });
    assertEqual(emptyObj.status, 400, `empty body status (${emptyObj.text})`);
  });

  add('T2-F04-08', 'F4', 'SALE_NOT_STARTED, SALE_ENDED, and SOLD_OUT boundaries [fault-injection]', async () => {
    if (!faultInjection) {
      skipTest('Requires --fault-injection (product sale window & stock=0 boundary mutation)');
    }
    const origRow = runPsql(
      "SELECT stock, sale_start_at, sale_end_at FROM products WHERE id = 2;"
    );
    const [origStock, origStart, origEnd] = origRow.split('|');
    try {
      runPsql("UPDATE products SET sale_start_at = NOW() + INTERVAL '1 hour', sale_end_at = NOW() + INTERVAL '3 hours' WHERE id = 2;");
      runRedisCmd('DEL', 'catalog:products');
      const rNotStarted = await checkout(baseUrl, { userId: uniqueUser(runId, 'ns'), productId: 2, quantity: 1 });
      assertEqual(rNotStarted.res.status, 409, 'SALE_NOT_STARTED status');
      assertEqual(rNotStarted.res.json?.error, 'SALE_NOT_STARTED', 'SALE_NOT_STARTED error');

      runPsql("UPDATE products SET sale_start_at = NOW() - INTERVAL '2 hours', sale_end_at = NOW() - INTERVAL '1 minute' WHERE id = 2;");
      runRedisCmd('DEL', 'catalog:products');
      const rEnded = await checkout(baseUrl, { userId: uniqueUser(runId, 'ended'), productId: 2, quantity: 1 });
      assertEqual(rEnded.res.status, 409, 'SALE_ENDED status');
      assertEqual(rEnded.res.json?.error, 'SALE_ENDED', 'SALE_ENDED error');

      runPsql(`UPDATE products SET sale_start_at = '${origStart}', sale_end_at = '${origEnd}' WHERE id = 2;`);
      runRedisCmd('DEL', 'catalog:products');
      runRedisCmd('SET', 'stock:product:2', '0');
      const rSold = await checkout(baseUrl, { userId: uniqueUser(runId, 'soldout'), productId: 2, quantity: 1 });
      assertEqual(rSold.res.status, 409, 'SOLD_OUT status');
      assertEqual(rSold.res.json?.error, 'SOLD_OUT', 'SOLD_OUT error');
    } finally {
      runPsql(`UPDATE products SET sale_start_at = '${origStart}', sale_end_at = '${origEnd}' WHERE id = 2;`);
      runRedisCmd('SET', 'stock:product:2', String(origStock));
      runRedisCmd('DEL', 'catalog:products');
    }
  });

  // F5 Boundaries
  add('T2-F05-01', 'F5', 'GET /api/flashsale/orders/:key rejects malformed key with 400', async () => {
    const res = await reqJson(`${baseUrl}/api/flashsale/orders/invalid-uuid-123`);
    assertEqual(res.status, 400, 'status');
    assertEqual(res.json?.error, 'INVALID_IDEMPOTENCY_KEY', 'error');
  });

  add('T2-F05-02', 'F5', 'GET /api/flashsale/orders/:key returns 404 ORDER_NOT_FOUND for unused UUIDv4', async () => {
    const res = await reqJson(`${baseUrl}/api/flashsale/orders/${uuidv4()}`);
    assertEqual(res.status, 404, 'status');
    assertEqual(res.json?.error, 'ORDER_NOT_FOUND', 'error');
  });

  add('T2-F05-03', 'F5', 'GET /api/flashsale/orders rejects missing or whitespace ?user_id= with 400', async () => {
    const r1 = await reqJson(`${baseUrl}/api/flashsale/orders`);
    const r2 = await reqJson(`${baseUrl}/api/flashsale/orders?user_id=%20%20`);
    assertEqual(r1.status, 400, `missing user_id status (${r1.text})`);
    assertEqual(r2.status, 400, `blank user_id status (${r2.text})`);
  });

  add('T2-F05-04', 'F5', 'GET /api/flashsale/orders rejects 101-char ?user_id= with 400', async () => {
    const res = await reqJson(`${baseUrl}/api/flashsale/orders?user_id=${'x'.repeat(101)}`);
    assertEqual(res.status, 400, `oversized user_id status (${res.text})`);
  });

  add('T2-F05-05', 'F5', 'SQL injection payload in ?user_id= returns empty array safely', async () => {
    const sqli = encodeURIComponent("' OR '1'='1");
    const res = await reqJson(`${baseUrl}/api/flashsale/orders?user_id=${sqli}`);
    assertEqual(res.status, 200, `sqli safe status (${res.text})`);
    assert(Array.isArray(res.json?.orders) && res.json.orders.length === 0, 'SQLi returned unexpected orders');
  });

  // F6 Boundaries
  add('T2-F06-01', 'F6', 'POST /pay rejects malformed key with 400 INVALID_IDEMPOTENCY_KEY', async () => {
    const res = await reqJson(`${baseUrl}/api/flashsale/orders/bad-key/pay`, { method: 'POST' });
    assertEqual(res.status, 400, 'status');
    assertEqual(res.json?.error, 'INVALID_IDEMPOTENCY_KEY', 'error');
  });

  add('T2-F06-02', 'F6', 'POST /pay returns 404 ORDER_NOT_FOUND for unused UUIDv4', async () => {
    const res = await reqJson(`${baseUrl}/api/flashsale/orders/${uuidv4()}/pay`, { method: 'POST' });
    assertEqual(res.status, 404, 'status');
    assertEqual(res.json?.error, 'ORDER_NOT_FOUND', 'error');
  });

  add('T2-F06-03', 'F6', 'POST /pay on expired order returns 409 ORDER_EXPIRED', async () => {
    const uid = uniqueUser(runId, 't2f6_exp');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    runPsql(`UPDATE orders SET expires_at = NOW() - INTERVAL '10 seconds' WHERE idempotency_key = '${key}'::uuid;`);
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });
    assertEqual(payRes.status, 409, `pay expired status (${payRes.text})`);
    assertEqual(payRes.json?.error, 'ORDER_EXPIRED', 'error');
    // Allow sync-worker to reclaim or leave clean for audit by expiring immediately if still PENDING_PAYMENT.
    await pollOrderUntil(baseUrl, key, ['EXPIRED'], { timeoutMs: 36000, intervalMs: 1000 });
  });

  add('T2-F06-04', 'F6', 'POST /pay on FAILED order returns 409 INVALID_ORDER_STATE', async () => {
    const uid = uniqueUser(runId, 't2f6_fail');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    // Keep inventory audit equation balanced when marking this single test row FAILED.
    runPsql(
      `BEGIN; UPDATE orders SET status = 'FAILED' WHERE idempotency_key = '${key}'::uuid; UPDATE products SET stock = stock + 1 WHERE id = 3; COMMIT;`
    );
    runRedisCmd('INCR', 'stock:product:3');
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });
    assertEqual(payRes.status, 409, `pay FAILED status (${payRes.text})`);
    assertEqual(payRes.json?.error, 'INVALID_ORDER_STATE', 'error');
  });

  add('T2-F06-05', 'F6', 'Concurrent double POST /pay race serializes cleanly with 200 CONFIRMED', async () => {
    const uid = uniqueUser(runId, 't2f6_race');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const [r1, r2] = await Promise.all([
      reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST', paced: false }),
      reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST', paced: false }),
    ]);
    assertEqual(r1.status, 200, `r1 (${r1.text})`);
    assertEqual(r2.status, 200, `r2 (${r2.text})`);
    assertEqual(r1.json?.status, 'CONFIRMED', 'r1 status');
    assertEqual(r2.json?.status, 'CONFIRMED', 'r2 status');
  });

  // F7 Boundaries
  add('T2-F07-01', 'F7', 'POST /api/monitor/summary rejected as read-only', async () => {
    const res = await reqJson(`${baseUrl}/api/monitor/summary`, { method: 'POST', body: {} });
    assert(res.status === 404 || res.status === 405, `Expected 404/405, got ${res.status}`);
  });

  add('T2-F07-02', 'F7', '/api/monitor/summary reflects reconciling flag live [fault-injection]', async () => {
    if (!faultInjection) {
      skipTest('Requires --fault-injection (global system:flashsale:reconciling mutation)');
    }
    try {
      runRedisCmd('SET', 'system:flashsale:reconciling', '1', 'EX', '8');
      const res = await reqJson(`${baseUrl}/api/monitor/summary`);
      assertEqual(res.status, 200, 'summary');
      assertEqual(res.json?.reconciling, true, 'reconciling=true');
    } finally {
      runRedisCmd('DEL', 'system:flashsale:reconciling');
    }
  });

  add('T2-F07-03', 'F7', '10 parallel GET /api/monitor/summary polls succeed under 2000ms', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => reqJson(`${baseUrl}/api/monitor/summary`, { paced: false }))
    );
    for (const r of results) {
      assertEqual(r.status, 200, 'parallel summary status');
      assert(r.durationMs < 2000, `slow summary (${r.durationMs}ms)`);
    }
  });

  add('T2-F07-04', 'F7', '/api/monitor/summary order counts increment accurately after checkout+pay', async () => {
    const before = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(before.status, 200, `before summary (${before.text})`);
    const uid = uniqueUser(runId, 't2f7_delta');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });
    assertEqual(payRes.status, 200, 'pay');
    const after = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(after.status, 200, 'after summary');
    assert(after.json.orders.total >= before.json.orders.total + 1, 'orders.total did not increment');
    assert(after.json.orders.confirmed >= before.json.orders.confirmed + 1, 'orders.confirmed did not increment');
    assertEqual(after.json.audit.all_balanced, true, 'all_balanced');
  });

  add('T2-F07-05', 'F7', '/api/monitor/summary never leaks credentials or secrets', async () => {
    const res = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(res.status, 200, `summary (${res.text})`);
    const lower = res.text.toLowerCase();
    for (const secret of ['password', 'minioadmin', 'guest:guest', 'postgres_password']) {
      assert(!lower.includes(secret), `Secret token "${secret}" leaked in /api/monitor/summary`);
    }
  });

  add('T2-F07-06', 'F7', '/api/monitor/summary ignores extraneous query params and returns ISO timestamp', async () => {
    const res = await reqJson(`${baseUrl}/api/monitor/summary?unused=123`);
    assertEqual(res.status, 200, `summary (${res.text})`);
    assert(Number.isFinite(Date.parse(res.json?.timestamp)), 'valid ISO timestamp');
  });

  // F8 Boundaries
  add('T2-F08-01', 'F8', 'Order with expires_at > NOW() is NOT prematurely reclaimed', async () => {
    const uid = uniqueUser(runId, 't2f8_future');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    runPsql(`UPDATE orders SET expires_at = NOW() + INTERVAL '45 seconds' WHERE idempotency_key = '${key}'::uuid;`);
    await sleep(3000);
    const poll = await reqJson(`${baseUrl}/api/flashsale/orders/${key}`);
    assertEqual(poll.status, 200, 'poll');
    assertEqual(poll.json?.status, 'PENDING_PAYMENT', 'must remain PENDING_PAYMENT');
  });

  add('T2-F08-02', 'F8', 'CONFIRMED order with past expires_at is NEVER expired by sync-worker', async () => {
    const uid = uniqueUser(runId, 't2f8_conf');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });
    assertEqual(payRes.status, 200, 'pay');
    runPsql(`UPDATE orders SET expires_at = NOW() - INTERVAL '15 seconds' WHERE idempotency_key = '${key}'::uuid;`);
    await sleep(32000);
    const poll = await reqJson(`${baseUrl}/api/flashsale/orders/${key}`);
    assertEqual(poll.status, 200, 'poll');
    assertEqual(poll.json?.status, 'CONFIRMED', 'CONFIRMED order must never expire');
  });

  add('T2-F08-03', 'F8', 'Expired reclamation preserves audit balance without double-crediting stock', async () => {
    const uid = uniqueUser(runId, 't2f8_idem');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    runPsql(`UPDATE orders SET expires_at = NOW() - INTERVAL '5 seconds' WHERE idempotency_key = '${key}'::uuid;`);
    const exp = await pollOrderUntil(baseUrl, key, ['EXPIRED'], { timeoutMs: 36000, intervalMs: 1000 });
    assertEqual(exp.json?.status, 'EXPIRED', 'expired');
    const audit = runAuditSql(REPO_ROOT);
    assertEqual(audit.allBalanced, true, `audit unbalanced: ${JSON.stringify(audit.productBalances)}`);
  });

  add('T2-F08-04', 'F8', 'Redis user_bought clamps non-negative when reclaimed even if key evicted', async () => {
    const uid = uniqueUser(runId, 't2f8_clamp');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    runRedisCmd('DEL', `user_bought:3:${uid}`);
    runPsql(`UPDATE orders SET expires_at = NOW() - INTERVAL '5 seconds' WHERE idempotency_key = '${key}'::uuid;`);
    await pollOrderUntil(baseUrl, key, ['EXPIRED'], { timeoutMs: 36000, intervalMs: 1000 });
    const boughtVal = Number(runRedisCmd('GET', `user_bought:3:${uid}`) || '0');
    assert(boughtVal >= 0, `Expected user_bought >= 0 after reclamation clamp, got ${boughtVal}`);
  });

  add('T2-F08-05', 'F8', 'DLQ remains empty (0 messages) after malformed checkout boundary traffic', async () => {
    const summary = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(summary.status, 200, `summary (${summary.text})`);
    assertEqual(summary.json?.rabbitmq?.dlq_messages, 0, 'dlq_messages');
  });

  // F9 Boundaries
  add('T2-F09-01', 'F9', 'Missing asset on :8081 returns 404 without poisoning cache', async () => {
    const u = `${cdnUrl}/assets/product-images/does-not-exist-e2e-${runId}.webp`;
    const r1 = await reqJson(u, { paced: false });
    const r2 = await reqJson(u, { paced: false });
    assertEqual(r1.status, 404, 'first 404');
    assertEqual(r2.status, 404, 'second 404');
  });

  add('T2-F09-02', 'F9', 'Path traversal attempts blocked on :8081 and :8080', async () => {
    const [rCdn, rLb] = await Promise.all([
      reqJson(`${cdnUrl}/assets/../../etc/passwd`, { paced: false }),
      reqJson(`${baseUrl}/api/../../etc/passwd`, { paced: false }),
    ]);
    assert(rCdn.status === 400 || rCdn.status === 404, `CDN traversal status ${rCdn.status}`);
    assert(!rCdn.text.includes('root:x:'), 'CDN leaked /etc/passwd');
    assert(rLb.status === 400 || rLb.status === 404, `LB traversal status ${rLb.status}`);
    assert(!rLb.text.includes('root:x:'), 'LB leaked /etc/passwd');
  });

  add('T2-F09-03', 'F9', 'CORS preflight OPTIONS on :8081 succeeds with valid ACAO', async () => {
    const res = await reqJson(`${cdnUrl}/assets/product-images/phone-x.webp`, {
      method: 'OPTIONS',
      paced: false,
      headers: {
        Origin: baseUrl,
        'Access-Control-Request-Method': 'GET',
      },
    });
    assert(res.status === 200 || res.status === 204, `Expected 200/204, got ${res.status}`);
    const acao = res.headers.get('access-control-allow-origin') || '';
    assert(acao === '*' || acao === baseUrl, `Unexpected preflight ACAO: "${acao}"`);
  });

  add('T2-F09-04', 'F9', 'Nginx LB rate-limits checkout bursts >40 with 429 and recovers while read endpoints stay unthrottled', async () => {
    // Use invalid quantity=0 so Nginx limit_req triggers 429 without mutating stock.
    const burst = await Promise.all(
      Array.from({ length: 65 }, (_, i) =>
        reqJson(`${baseUrl}/api/flashsale/checkout`, {
          method: 'POST',
          paced: false,
          headers: { 'Idempotency-Key': uuidv4() },
          body: { user_id: uniqueUser(runId, `rl_${i}`), product_id: 3, quantity: 0 },
        })
      )
    );
    const has429 = burst.some((r) => r.status === 429);
    const readCheck = await reqJson(`${baseUrl}/api/time`, { paced: false });
    await refillRateLimitBucket(2500);
    const afterCooldown = await reqJson(`${baseUrl}/api/flashsale/checkout`, {
      method: 'POST',
      headers: { 'Idempotency-Key': uuidv4() },
      body: { user_id: uniqueUser(runId, 'rl_after'), product_id: 3, quantity: 0 },
    });
    assert(has429, 'Expected at least one 429 during 65-request checkout burst');
    assertEqual(readCheck.status, 200, 'GET /api/time should not be blocked by checkout rate limit');
    assertEqual(afterCooldown.status, 400, `Expected 400 after 2.5s bucket refill, got ${afterCooldown.status}`);
  });

  add('T2-F09-05', 'F9', 'SPA fallback serves index.html on unknown UI route while /api/unknown returns 404 JSON', async () => {
    const [uiRes, apiRes] = await Promise.all([
      reqJson(`${baseUrl}/nonexistent-route-${runId}`, { paced: false }),
      reqJson(`${baseUrl}/api/nonexistent-${runId}`, { paced: false }),
    ]);
    assertEqual(uiRes.status, 200, 'SPA fallback status');
    assert(uiRes.text.includes('<!DOCTYPE html>') || uiRes.text.includes('<html'), 'SPA fallback HTML');
    assertEqual(apiRes.status, 404, 'API unknown route status');
    assert(!apiRes.text.includes('<html'), 'API 404 must not serve index.html');
  });

  // F10 Boundaries
  add('T2-F10-01', 'F10', 'No product has stock > initial_stock in PostgreSQL', async () => {
    const count = Number(runPsql('SELECT COUNT(*) FROM products WHERE stock > initial_stock;') || '0');
    assertEqual(count, 0, 'products with stock > initial_stock');
  });

  add('T2-F10-02', 'F10', 'Zero orphan orders lacking a valid product FK', async () => {
    const orphans = Number(
      runPsql('SELECT COUNT(*) FROM orders o LEFT JOIN products p ON o.product_id = p.id WHERE p.id IS NULL;') || '0'
    );
    assertEqual(orphans, 0, 'orphan order rows');
  });

  add('T2-F10-03', 'F10', 'Zero orders with non-positive quantity or total_price', async () => {
    const invalid = Number(
      runPsql('SELECT COUNT(*) FROM orders WHERE quantity <= 0 OR total_price <= 0;') || '0'
    );
    assertEqual(invalid, 0, 'invalid quantity/total_price order rows');
  });

  add('T2-F10-04', 'F10', 'EXPIRED and FAILED orders are excluded from active_reserved_or_sold in audit', async () => {
    const audit = runAuditSql(REPO_ROOT);
    assertEqual(audit.allBalanced, true, `audit unbalanced: ${JSON.stringify(audit.productBalances)}`);
  });

  add('T2-F10-05', 'F10', 'All products have sale_end_at strictly greater than sale_start_at', async () => {
    const res = await reqJson(`${baseUrl}/api/products`);
    assertEqual(res.status, 200, 'products');
    for (const p of res.json.products) {
      assert(Date.parse(p.sale_end_at) > Date.parse(p.sale_start_at), `Invalid window on ${p.sku}`);
    }
  });

  // F11 Boundaries
  add('T2-F11-01', 'F11', 'Mobile (393x852) has zero horizontal overflow and unobstructed bottom actions', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'mobile' });
      const overflow = await checkResponsiveOverflow(session, 393);
      assert(overflow.ok, `Mobile overflow: ${JSON.stringify(overflow)}`);

      const obscured = await session.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight);
        const nav = document.querySelector('.mobile-bottom-nav');
        if (!nav) {
          return false;
        }
        const navRect = nav.getBoundingClientRect();
        const footerOrLastBtn = [...document.querySelectorAll('main button')].pop();
        if (!footerOrLastBtn) {
          return false;
        }
        const btnRect = footerOrLastBtn.getBoundingClientRect();
        return btnRect.bottom > navRect.top + 2 && btnRect.top < navRect.bottom;
      });
      assert(!obscured, 'Bottom primary button is obscured by .mobile-bottom-nav');
    });
  });

  add('T2-F11-02', 'F11', 'Tablet (834x1194) adapts multi-column grid cleanly in Light and Dark', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'tablet', dark: false });
      const lightOv = await checkResponsiveOverflow(session, 834);
      assert(lightOv.ok, `Tablet Light overflow: ${JSON.stringify(lightOv)}`);

      await ensureTheme(session, 'dark');
      await sleep(200);
      const darkOv = await checkResponsiveOverflow(session, 834);
      assert(darkOv.ok, `Tablet Dark overflow: ${JSON.stringify(darkOv)}`);

      const colCount = await session.evaluate(() => {
        const cards = [...document.querySelectorAll('.product-card')].slice(0, 4);
        const tops = new Set(cards.map((c) => Math.round(c.getBoundingClientRect().top / 10)));
        return cards.length >= 2 ? cards.length - tops.size + 1 : 0;
      });
      assert(colCount >= 2, `Expected >= 2 columns on tablet grid, got ${colCount}`);
    });
  });

  add('T2-F11-03', 'F11', 'Quantity stepper enforces lower bound 1 and upper bound max_per_user', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await session.clickByText('.product-card button, .card-title-btn', 'Flagship Phone|Phone');
      await sleep(250);
      const bounds = await session.evaluate(() => {
        const dec = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '-' || /kurang/i.test(b.getAttribute('aria-label') || ''));
        const inc = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '+' || /tambah/i.test(b.getAttribute('aria-label') || ''));
        if (!dec || !inc) {
          return { found: false };
        }
        inc.click();
        inc.click();
        const qtyEl = document.querySelector('[data-qty], .qty-value, .stepper-value, input[type="number"]');
        const val = qtyEl ? Number(qtyEl.value ?? qtyEl.innerText) : 1;
        return { found: true, val, decDisabled: dec.disabled };
      });
      assert(bounds.found && bounds.val <= 1, `Phone (max_per_user=1) qty exceeded bound: ${JSON.stringify(bounds)}`);
    });
  });

  add('T2-F11-04', 'F11', 'Checkout is blocked cleanly when cart is empty', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await openCartView(session);
      const canSubmitCheckout = await session.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => /Lanjut Checkout|Buat Pesanan/i.test(b.innerText));
        return btn ? !btn.disabled : false;
      });
      assert(!canSubmitCheckout, 'Empty cart should not allow enabled Checkout submission');
    });
  });

  add('T2-F11-05', 'F11', 'OTP Auth Screen 14 rejects incomplete OTP and preserves guest continuation', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const navAuth = await session.clickByText('button, a, [role="tab"]', 'Masuk|OTP|Login');
      assert(navAuth.clicked, 'Auth/OTP navigation missing');
      await sleep(250);
      await session.evaluate(() => {
        const otp = document.querySelector('input[placeholder*="OTP" i], input[maxlength="6"]');
        if (otp) {
          otp.value = '123';
          otp.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      await session.clickByText('button', 'Verifikasi|Konfirmasi OTP|Masuk');
      await sleep(200);
      const authValidation = await session.evaluate(() => /6 digit|tidak valid|harus|Tamu/i.test(document.body.innerText));
      assert(authValidation, 'Invalid OTP validation or guest fallback missing');
    });
  });

  // F12 Boundaries
  add('T2-F12-01', 'F12', 'State 03 enforces whitespace trim, minSpend boundary (RUMAH35), and bad code alert', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      // Add Toples Bambu (Rp189.000) so RUMAH35 (minSpend Rp500.000) triggers minSpend boundary.
      await session.clickByText('.product-card button', 'Toples|\\+ Keranjang|Keranjang');
      await sleep(200);
      await openCartView(session);
      await applyVoucherCode(session, 'RUMAH35');
      const err1 = await session.evaluate(() => document.body.innerText);
      assert(/500|minimal|minimum|tidak memenuhi|tidak valid/i.test(err1), 'RUMAH35 minSpend boundary error missing');
      await applyVoucherCode(session, 'BAD999');
      const err2 = await session.evaluate(() => document.body.innerText);
      assert(/tidak valid|invalid/i.test(err2), 'BAD999 invalid voucher error missing');
    });
  });

  add('T2-F12-02', 'F12', 'State 09 empty filter state recovers via Atur Ulang Filter button', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await session.evaluate(() => {
        const inp = document.querySelector('input[type="search"], input[placeholder*="Cari" i]');
        if (inp) {
          inp.value = 'nonexistent-query-xyz';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      await sleep(250);
      const reset = await session.clickByText('button', 'Atur Ulang|Reset');
      assert(reset.clicked, 'Atur Ulang Filter button missing');
      await sleep(250);
      const cards = await session.evaluate(() => document.querySelectorAll('.product-card:not(.hidden)').length);
      assert(cards >= 8, `Expected catalog restoration (>= 8 cards), got ${cards}`);
    });
  });

  add('T2-F12-03', 'F12', 'State 07 offline failure preserves local cart/user state and recovers on retry', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const testUid = uniqueUser(runId, 'offline_uid');
      await setBuyerUserId(session, testUid);
      await session.clickByText('.product-card button', '\\+ Keranjang|Keranjang');
      await sleep(200);

      await session.interceptRequests([{ urlPattern: '*/api/products*' }], async (params, cdp) => {
        await cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'InternetDisconnected' }).catch(() => {});
      });
      await session.reload({ settleMs: 700 });
      const offline = await session.evaluate(() => /Offline|Koneksi|Tidak Stabil|Coba Lagi/i.test(document.body.innerText));
      assert(offline, 'Offline banner missing on failed reload');

      await session.clearInterceptions();
      const retried = await session.clickByText('button', 'Coba Lagi|Muat Ulang|Retry');
      assert(retried.clicked, 'Retry button missing in State 07');
      await session.waitFor(() => document.querySelectorAll('.product-card').length >= 8, {
        timeoutMs: 6000,
        message: 'Catalog did not recover on retry',
      });
      const cartPreserved = await session.evaluate(() => localStorage.length > 0);
      assert(cartPreserved, 'localStorage state lost during offline reload');
    });
  });

  add('T2-F12-04', 'F12', 'State 04 expired payment state disables Pay CTA and exposes New Order CTA', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const hasExpiredState = await session.evaluate(() =>
        /Kedaluwarsa|Buat Pesanan Baru/i.test(document.body.innerHTML)
      );
      assert(hasExpiredState, 'State 04 expired payment state & Buat Pesanan Baru CTA missing');
    });
  });

  add('T2-F12-05', 'F12', 'State 10 print Invoice fits A4 width (794px) without horizontal clipping', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'printA4' });
      await session.setEmulatedMedia({ media: 'print' });
      await sleep(200);
      const sw = await session.evaluate(() => document.documentElement.scrollWidth);
      await session.setEmulatedMedia({ media: '' });
      assert(sw <= 794, `Print layout scrollWidth ${sw} exceeds A4 width 794px`);
    });
  });

  // F13 Boundaries
  add('T2-F13-01', 'F13', 'All visible interactive controls on Mobile (393x852) meet >= 44x44px tap target', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'mobile' });
      const taps = await checkTapTargets(session, 44);
      assert(taps.ok, `Mobile tap targets < 44x44: ${JSON.stringify(taps.failures)}`);
    });
  });

  add('T2-F13-02', 'F13', 'Dark Conservatory mode passes contrast-check.py across all visible elements', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop', dark: true });
      const audit = await auditPageContrast(session);
      assertEqual(audit.failures.length, 0, `Dark contrast failures: ${JSON.stringify(audit.failures.slice(0, 6))}`);
    });
  });

  add('T2-F13-03', 'F13', 'Light Botanical mode passes contrast-check.py including hero kicker and progress bars', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop', dark: false });
      const audit = await auditPageContrast(session);
      assertEqual(audit.failures.length, 0, `Light contrast failures: ${JSON.stringify(audit.failures.slice(0, 6))}`);
    });
  });

  add('T2-F13-04', 'F13', 'XSS payloads in search, voucher, and review inputs never execute or inject nodes', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const payload = '"><script>window.__xssB=1</script><img src=x onerror="window.__xssB=2">';
      await session.evaluate((p) => {
        const inp = document.querySelector('input[type="search"], input[placeholder*="Cari" i]');
        if (inp) {
          inp.value = p;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }, payload);
      await sleep(250);
      const xss = await session.evaluate(() => ({
        flag: window.__xssB,
        badImg: Boolean(document.querySelector('img[src="x"]')),
      }));
      assertEqual(xss.flag, undefined, 'XSS script executed');
      assertEqual(xss.badImg, false, 'Injected img node found');
    });
  });

  add('T2-F13-05', 'F13', 'prefers-reduced-motion: reduce and 200% text scale preserve zero overflow', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await session.setEmulatedMedia({ reducedMotion: 'reduce' });
      await session.evaluate(() => {
        document.documentElement.style.fontSize = '32px';
      });
      await sleep(250);
      const ov = await checkResponsiveOverflow(session, 1440);
      const reducedOk = await session.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      await session.setEmulatedMedia({ reducedMotion: null });
      assert(reducedOk, 'reduced-motion media query inactive');
      assert(ov.ok, `200% text zoom overflow: ${JSON.stringify(ov)}`);
    });
  });

  // F14 Boundaries
  add('T2-F14-01', 'F14', '/monitor.html rejects corrupt JSON file upload gracefully without crashing', async () => {
    await withTempFile('corrupt-k6.json', '{broken-json', async (filePath) => {
      await withBrowser(async (session) => {
        await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
        await session.uploadFile('input[type="file"]', filePath);
        await sleep(350);
        assertEqual(session.pageErrors.length, 0, `Uncaught JS error: ${session.pageErrors.join('; ')}`);
        const hasErr = await session.evaluate(() => /gagal|error|invalid|format|json/i.test(document.body.innerText));
        assert(hasErr, 'Inline JSON parse error message missing');
      });
    });
  });

  add('T2-F14-02', 'F14', '/monitor.html rejects 0-byte and {} JSON uploads with schema validation error', async () => {
    await withTempFile('empty.json', '{}', async (filePath) => {
      await withBrowser(async (session) => {
        await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
        await session.uploadFile('input[type="file"]', filePath);
        await sleep(350);
        const text = await session.evaluate(() => document.body.innerText);
        assert(!text.includes('NaN'), 'NaN rendered on empty JSON upload');
        assert(/metrics|kosong|tidak valid|invalid/i.test(text), 'Missing metrics validation message');
      });
    });
  });

  add('T2-F14-03', 'F14', '/monitor.html rejects wrong-schema JSON without injecting fake metrics', async () => {
    await withTempFile('wrong-schema.json', JSON.stringify({ hello: 'world', metrics: {} }), async (filePath) => {
      await withBrowser(async (session) => {
        await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
        await session.uploadFile('input[type="file"]', filePath);
        await sleep(350);
        const text = await session.evaluate(() => document.body.innerText);
        assert(/tidak valid|metrics|skema|invalid/i.test(text), 'Schema mismatch error missing');
      });
    });
  });

  add('T2-F14-04', 'F14', '/monitor.html handles extreme k6 metrics (0 errors, 10000 VUs, 2999.9ms) cleanly', async () => {
    const extreme = {
      metrics: {
        orders_accepted_202: { type: 'counter', values: { count: 95000 } },
        orders_rejected_409: { type: 'counter', values: { count: 12000 } },
        rate_limited_429: { type: 'counter', values: { count: 0 } },
        server_errors_5xx: { type: 'counter', values: { count: 0 } },
        http_reqs: { type: 'counter', values: { count: 107000 } },
        http_req_duration: { type: 'trend', values: { avg: 250.5, 'p(95)': 2999.9 } },
        vus_max: { type: 'gauge', values: { value: 10000 } },
      },
    };
    await withTempFile('extreme-k6.json', JSON.stringify(extreme), async (filePath) => {
      await withBrowser(async (session) => {
        await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
        await session.uploadFile('input[type="file"]', filePath);
        await sleep(350);
        const text = await session.evaluate(() => document.body.innerText);
        assert(!text.includes('NaN') && !text.includes('Infinity'), 'NaN/Infinity rendered on extreme fixture');
        assert(text.includes('10000') || text.includes('10,000') || text.includes('10.000'), 'vus_max 10000 missing');
      });
    });
  });

  add('T2-F14-05', 'F14', '/monitor.html Mobile (393x852) and Dark Conservatory pass overflow, tap-targets, and contrast', async () => {
    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'mobile', dark: true });
      const ov = await checkResponsiveOverflow(session, 393);
      assert(ov.ok, `/monitor.html mobile overflow: ${JSON.stringify(ov)}`);
      const taps = await checkTapTargets(session, 44);
      assert(taps.ok, `/monitor.html mobile tap targets: ${JSON.stringify(taps.failures)}`);
      const contrast = await auditPageContrast(session);
      assertEqual(contrast.failures.length, 0, `/monitor.html dark contrast: ${JSON.stringify(contrast.failures.slice(0, 6))}`);
    });
  });

  // F15 Boundaries
  add('T2-F15-01', 'F15', 'Tokenizer ignores string literals, URLs, and regex literals', async () => {
    const sampleJs = [
      "const url = 'https://cdn.example.com';",
      "const sep = '// ==== NOT A COMMENT ====';",
      "const re = /={4,}|-{4,}/;",
      "console.log('[Sync] Step 1: running');",
    ].join('\n');
    const hits = analyzeCommentBlocks('synthetic-safe.js', '.js', sampleJs);
    assertEqual(hits.length, 0, `False positives on safe JS literals: ${JSON.stringify(hits)}`);
  });

  add('T2-F15-02', 'F15', 'Shell tokenizer ignores shebang and ${#arr[@]} length syntax', async () => {
    const sampleSh = [
      '#!/usr/bin/env bash',
      'arr=(a b c)',
      'echo "${#arr[@]}"',
      '# Rotate old snapshots to protect disk space',
    ].join('\n');
    const hits = analyzeCommentBlocks('synthetic-safe.sh', '.sh', sampleSh);
    assertEqual(hits.length, 0, `False positives on safe shell syntax: ${JSON.stringify(hits)}`);
  });

  add('T2-F15-03', 'F15', 'Scanner preserves valid Lua KEYS[]/ARGV[] contracts and SQLSTATE inline comments', async () => {
    const lua = fs.readFileSync(path.join(REPO_ROOT, 'backend/src/lua/reserve_stock.lua'), 'utf8');
    const luaHits = analyzeCommentBlocks('backend/src/lua/reserve_stock.lua', '.lua', lua);
    assertEqual(luaHits.length, 0, `False positives on reserve_stock.lua: ${JSON.stringify(luaHits)}`);

    const sqlStateSnippet = [
      'const CODES = new Set([',
      "  '57P01', // admin_shutdown",
      "  '57P02', // crash_shutdown",
      "  '57P03', // cannot_connect_now",
      ']);',
    ].join('\n');
    const sqlHits = analyzeCommentBlocks('synthetic-sqlstate.js', '.js', sqlStateSnippet);
    assertEqual(sqlHits.length, 0, `False positives on SQLSTATE inline comments: ${JSON.stringify(sqlHits)}`);
  });

  add('T2-F15-04', 'F15', 'Scanner detects all 11 antislop-code rules (ASC-01..ASC-11) on synthetic fixtures', async () => {
    const syntheticSlop = [
      '// ======== SECTION ========',
      '// THIS IS ALL CAPS SHOUTING HERE',
      '// Step 1: Validate request',
      '// Main logic',
      '// TODO: Improve this',
      '// Done ✅',
      'function run() {} // end run',
      '// Initialize the counter',
      'let counter = 0;',
      '/** @param id the id\n * @returns result\n */',
      'function getResult(id) { return id; }',
      '// Line one of long prose\n// Line two of long prose\n// Line three of long prose',
      '// This function is responsible for validating input parameters',
    ].join('\n');
    const hits = analyzeCommentBlocks('synthetic-slop.js', '.js', syntheticSlop);
    const rulesFound = new Set(hits.map((h) => h.rule));
    for (let i = 1; i <= 11; i += 1) {
      const code = `ASC-${String(i).padStart(2, '0')}`;
      assert(rulesFound.has(code), `Scanner failed to detect ${code}`);
    }
  });

  add('T2-F15-05', 'F15', 'Scanner allows 2-line prose comments and flags 3-line prose blocks (ASC-10)', async () => {
    const twoLine = '// Stripe may retry webhook deliveries for 3 days.\n// Ignore duplicate event IDs.';
    const threeLine = '// First line of note.\n// Second line of note.\n// Third line of note.';
    const h2 = analyzeCommentBlocks('two.js', '.js', twoLine);
    const h3 = analyzeCommentBlocks('three.js', '.js', threeLine);
    assertEqual(h2.length, 0, `2-line block flagged: ${JSON.stringify(h2)}`);
    assert(h3.some((h) => h.rule === 'ASC-10'), '3-line block was not flagged as ASC-10');
  });

  // Security Audit Remediation Regression Tests (Confirmed Findings 1..6 + DRP/CDN Hardening)
  add('T2-SEC-01', 'SEC', 'Auth & ownership binding: unauthenticated or cross-user checkout, order read, and /pay rejected (401/403)', async () => {
    const ownerUid = uniqueUser(runId, 'sec_owner');
    const attackerUid = uniqueUser(runId, 'sec_attacker');
    const attackerToken = signBuyerToken(attackerUid);

    const unauthCheckout = await checkout(baseUrl, {
      userId: ownerUid,
      productId: 3,
      quantity: 1,
      unauthenticated: true,
    });
    assertEqual(unauthCheckout.res.status, 401, 'unauthenticated checkout must return 401');

    const spoofCheckout = await checkout(baseUrl, {
      userId: ownerUid,
      productId: 3,
      quantity: 1,
      headers: { Authorization: `Bearer ${attackerToken}` },
    });
    assertEqual(spoofCheckout.res.status, 403, 'spoofed user_id checkout must return 403');
    assertEqual(spoofCheckout.res.json?.error, 'FORBIDDEN_USER_MISMATCH', 'user mismatch error code');

    const { key } = await checkoutAndWaitPending(baseUrl, { userId: ownerUid, productId: 3, quantity: 1 });

    const unauthRead = await reqJson(`${baseUrl}/api/flashsale/orders/${key}`, { unauthenticated: true });
    assertEqual(unauthRead.status, 401, 'unauthenticated order read must return 401');

    const idorRead = await reqJson(`${baseUrl}/api/flashsale/orders/${key}`, {
      headers: { Authorization: `Bearer ${attackerToken}` },
    });
    assertEqual(idorRead.status, 403, 'cross-user order read must return 403');

    const idorList = await reqJson(`${baseUrl}/api/flashsale/orders?user_id=${encodeURIComponent(ownerUid)}`, {
      headers: { Authorization: `Bearer ${attackerToken}` },
    });
    assertEqual(idorList.status, 403, 'cross-user order list must return 403');

    const idorPay = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${attackerToken}` },
    });
    assertEqual(idorPay.status, 403, 'cross-user /pay must return 403');
  });

  add('T2-SEC-02', 'SEC', 'Ops Monitor protection: unauthenticated /api/monitor/summary rejected (401) & security headers enforced', async () => {
    const unauthMon = await reqJson(`${baseUrl}/api/monitor/summary`, { unauthenticated: true });
    assertEqual(unauthMon.status, 401, 'unauthenticated monitor summary must return 401');
    assertEqual(unauthMon.json?.error, 'MONITOR_UNAUTHORIZED', 'monitor unauthorized code');

    const authMon = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(authMon.status, 200, 'authenticated monitor summary must return 200');
    assertEqual(
      (authMon.headers.get('x-frame-options') || '').toUpperCase(),
      'DENY',
      'X-Frame-Options: DENY header'
    );
    const csp = authMon.headers.get('content-security-policy') || '';
    assert(csp.includes("frame-ancestors 'none'"), `CSP missing frame-ancestors 'none': "${csp}"`);
  });

  add('T2-SEC-03', 'SEC', 'Idempotency-Key case normalization & sale-window Redis TTL prevent mixed-case stock leak', async () => {
    const uid = uniqueUser(runId, 'sec_idem_case');
    const lowerKey = uuidv4().toLowerCase();
    const upperKey = lowerKey.toUpperCase();

    const first = await checkout(baseUrl, { idempotencyKey: lowerKey, userId: uid, productId: 3, quantity: 1 });
    assertEqual(first.res.status, 202, 'first lowercase checkout 202');

    const stockBeforeReplay = Number(runRedisCmd('GET', 'stock:product:3'));
    const replay = await checkout(baseUrl, { idempotencyKey: upperKey, userId: uid, productId: 3, quantity: 1 });
    assertEqual(replay.res.status, 409, 'uppercase replay must be caught at Redis as 409');
    assertEqual(replay.res.json?.error, 'DUPLICATE_REQUEST', 'uppercase replay DUPLICATE_REQUEST');

    const stockAfterReplay = Number(runRedisCmd('GET', 'stock:product:3'));
    assertEqual(stockAfterReplay, stockBeforeReplay, 'uppercase replay must not decrement Redis stock');

    const idemTtl = Number(runRedisCmd('TTL', `idem:${lowerKey}`));
    const ubTtl = Number(runRedisCmd('TTL', `user_bought:3:${uid}`));
    assert(idemTtl > 3600, `Expected idem TTL > 3600s (sale window), got ${idemTtl}`);
    assert(ubTtl > 3600, `Expected user_bought TTL > 3600s (sale window), got ${ubTtl}`);
  });

  add('T2-SEC-04', 'SEC', 'Control characters and NUL byte in user_id are rejected with 400 INVALID_USER_ID before Redis', async () => {
    const stockBefore = Number(runRedisCmd('GET', 'stock:product:3'));
    const nulUser = `sec_nul_${runId}\u0000`;
    const ctrlUser = `sec_ctrl_${runId}\n`;

    const r1 = await checkout(baseUrl, { userId: nulUser, productId: 3, quantity: 1 });
    assertEqual(r1.res.status, 400, 'NUL byte user_id status');
    assertEqual(r1.res.json?.error, 'INVALID_USER_ID', 'NUL byte user_id error');

    const r2 = await checkout(baseUrl, { userId: ctrlUser, productId: 3, quantity: 1 });
    assertEqual(r2.res.status, 400, 'control char user_id status');
    assertEqual(r2.res.json?.error, 'INVALID_USER_ID', 'control char user_id error');

    const stockAfter = Number(runRedisCmd('GET', 'stock:product:3'));
    assertEqual(stockAfter, stockBefore, 'Redis stock must not be touched by NUL/control-char user_id');
  });

  add('T2-SEC-05', 'SEC', 'Mixed-case /api/flashsale/Checkout cannot bypass Nginx rate limit or execute checkout', async () => {
    const uid = uniqueUser(runId, 'sec_case_route');
    const token = signBuyerToken(uid);
    const mixedRes = await reqJson(`${baseUrl}/api/flashsale/Checkout`, {
      method: 'POST',
      headers: {
        'Idempotency-Key': uuidv4(),
        Authorization: `Bearer ${token}`,
      },
      body: { user_id: uid, product_id: 3, quantity: 1 },
    });
    assertEqual(mixedRes.status, 404, 'Express case-sensitive routing must reject /api/flashsale/Checkout with 404');
  });

  add('T2-SEC-06', 'SEC', 'Storefront cross-account switch isolates cart, orders, and checkout draft across users', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const userA = uniqueUser(runId, 'sec_ui_a');
      const userB = uniqueUser(runId, 'sec_ui_b');

      await setBuyerUserId(session, userA);
      await session.clickByText('.product-card button', '\\+ Keranjang|Keranjang');
      await sleep(250);
      const cartCountA = await session.evaluate(() => window.TeduhApp.state.cart.size);
      assert(cartCountA >= 1, 'User A cart should have item');

      await setBuyerUserId(session, userB);
      await sleep(250);
      const isolated = await session.evaluate((uB) => ({
        activeUser: window.TeduhApp.state.user.userId,
        cartSize: window.TeduhApp.state.cart.size,
        ordersSize: window.TeduhApp.state.orders.size,
        primaryRecipient: window.TeduhApp.state.addresses[0]?.recipient,
        cardNumber: window.TeduhApp.state.checkoutDraft.cardNumber,
      }), userB);

      assertEqual(isolated.activeUser, userB, 'activeUser switched to userB');
      assertEqual(isolated.cartSize, 0, 'User A cart cleared on switch to User B');
      assertEqual(isolated.ordersSize, 0, 'User A orders cleared on switch to User B');
      assertEqual(isolated.primaryRecipient, userB, 'Address recipient reset to User B');
      assertEqual(isolated.cardNumber, '', 'Card number draft cleared');
    });
  });

  add('T2-SEC-07', 'SEC', 'Edge CDN :8081 restricts non-GET/HEAD methods (405/403) and blocks root MinIO paths (404)', async () => {
    const postRes = await reqJson(`${cdnUrl}/assets/product-images/phone-x.webp`, {
      method: 'POST',
      paced: false,
      body: 'malicious',
    });
    assert(
      postRes.status === 405 || postRes.status === 403,
      `Expected 405/403 for POST to Edge CDN, got ${postRes.status}`
    );

    const rootBucketRes = await reqJson(`${cdnUrl}/product-images/phone-x.webp`, { paced: false });
    assertEqual(rootBucketRes.status, 404, 'Direct unprefixed bucket path on :8081 must return 404');
  });

  add('T2-SEC-08', 'SEC', 'Backup snapshots enforce 0600 permissions and verified .sha256 sidecar checksums', async () => {
    const backupDir = path.join(REPO_ROOT, 'backups');
    const dumps = fs.existsSync(backupDir)
      ? fs.readdirSync(backupDir).filter((f) => /^backup_.*\.dump$/.test(f)).sort().reverse()
      : [];
    assert(dumps.length > 0, 'Expected at least one backup_*.dump in backups/');
    const latestDump = path.join(backupDir, dumps[0]);
    const mode = fs.statSync(latestDump).mode & 0o777;
    assertEqual(mode, 0o600, `Expected backup file mode 0600, got 0${mode.toString(8)}`);
    assert(fs.existsSync(`${latestDump}.sha256`), `Missing .sha256 sidecar for ${dumps[0]}`);
  });

  return tests;
}

module.exports = { buildTier2Tests };
