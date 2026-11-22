'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  assert,
  assertEqual,
  checkout,
  checkoutAndWaitPending,
  pollOrderUntil,
  reqJson,
  sleep,
  uniqueUser,
  uuidv4,
} = require('../lib/http');
const { withBrowser } = require('../lib/cdp');
const {
  REPO_ROOT,
  auditPageContrast,
  checkA11yAndMediaDom,
  checkFontsAndTabularNums,
  checkResponsiveOverflow,
  runAuditSql,
  runPsql,
  scanAntislopCode,
} = require('../lib/checks');
const {
  applyVoucherCode,
  ensureTheme,
  openCartView,
  openMonitorPage,
  openStorefront,
  setBuyerUserId,
} = require('../lib/ui');

function buildTier1Tests(ctx) {
  const { baseUrl, cdnUrl, runId } = ctx;
  const tests = [];
  const add = (id, feature, name, fn) => tests.push({ id, tier: 1, feature, name, fn });

  // F1: Server Time Sync
  add('T1-F01-01', 'F1', 'GET /api/time returns valid ISO-8601 server_time and numeric epoch_ms', async () => {
    const res = await reqJson(`${baseUrl}/api/time`);
    assertEqual(res.status, 200, 'status');
    assert((res.headers.get('content-type') || '').includes('application/json'), 'content-type JSON');
    assert(res.json && typeof res.json.server_time === 'string', 'server_time must be string');
    assert(typeof res.json.epoch_ms === 'number' && Number.isFinite(res.json.epoch_ms), 'epoch_ms finite');
    const parsed = Date.parse(res.json.server_time);
    assert(Number.isFinite(parsed), 'server_time must parse as ISO-8601');
    assert(Math.abs(parsed - res.json.epoch_ms) <= 1000, 'server_time matches epoch_ms within 1s');
  });

  add('T1-F01-02', 'F1', 'GET /api/time enforces Cache-Control: no-store', async () => {
    const res = await reqJson(`${baseUrl}/api/time`);
    assertEqual(res.status, 200, 'status');
    const cc = (res.headers.get('cache-control') || '').toLowerCase();
    assert(cc.includes('no-store'), `Expected Cache-Control to include no-store, got "${cc}"`);
  });

  add('T1-F01-03', 'F1', 'GET /api/time progresses monotonically across calls', async () => {
    const r1 = await reqJson(`${baseUrl}/api/time`);
    await sleep(60);
    const r2 = await reqJson(`${baseUrl}/api/time`);
    assertEqual(r1.status, 200, 'r1 status');
    assertEqual(r2.status, 200, 'r2 status');
    assert(r2.json.epoch_ms >= r1.json.epoch_ms, 'epoch_ms must not move backward');
  });

  add('T1-F01-04', 'F1', 'GET /api/time clock skew is within 60s of host clock', async () => {
    const res = await reqJson(`${baseUrl}/api/time`);
    assertEqual(res.status, 200, 'status');
    assert(Math.abs(res.json.epoch_ms - Date.now()) < 60000, 'server clock skew exceeds 60s');
  });

  add('T1-F01-05', 'F1', 'GET /api/time ignores cache-busting query params cleanly', async () => {
    const res = await reqJson(`${baseUrl}/api/time?_t=${Date.now()}`);
    assertEqual(res.status, 200, 'status');
    assert(typeof res.json?.epoch_ms === 'number', 'epoch_ms present');
    const cc = (res.headers.get('cache-control') || '').toLowerCase();
    assert(cc.includes('no-store'), `Expected no-store, got "${cc}"`);
  });

  // F2: Cluster Health
  add('T1-F02-01', 'F2', 'GET /api/health reports healthy cluster status', async () => {
    const res = await reqJson(`${baseUrl}/api/health`);
    assertEqual(res.status, 200, 'status');
    assertEqual(res.json?.status, 'ok', 'status');
    assertEqual(res.json?.reconciling, false, 'reconciling');
    assertEqual(res.json?.circuit_breaker, 'closed', 'circuit_breaker');
  });

  add('T1-F02-02', 'F2', 'GET /api/health reports redis, rabbitmq, postgres all up', async () => {
    const res = await reqJson(`${baseUrl}/api/health`);
    assertEqual(res.status, 200, 'status');
    const deps = res.json?.dependencies || {};
    assertEqual(deps.redis, 'up', 'redis');
    assertEqual(deps.rabbitmq, 'up', 'rabbitmq');
    assertEqual(deps.postgres, 'up', 'postgres');
  });

  add('T1-F02-03', 'F2', 'GET /api/health returns valid ISO-8601 timestamp', async () => {
    const res = await reqJson(`${baseUrl}/api/health`);
    assertEqual(res.status, 200, 'status');
    const ts = Date.parse(res.json?.timestamp);
    assert(Number.isFinite(ts) && Math.abs(ts - Date.now()) < 60000, 'invalid health timestamp');
  });

  add('T1-F02-04', 'F2', 'GET /api/health enforces Cache-Control: no-store', async () => {
    const res = await reqJson(`${baseUrl}/api/health`);
    assertEqual(res.status, 200, 'status');
    const cc = (res.headers.get('cache-control') || '').toLowerCase();
    assert(cc.includes('no-store'), `Expected no-store on /api/health, got "${cc}"`);
  });

  add('T1-F02-05', 'F2', 'GET /api/health returns valid CORS Allow-Origin header', async () => {
    const res = await reqJson(`${baseUrl}/api/health`, {
      headers: { Origin: baseUrl },
    });
    assertEqual(res.status, 200, 'status');
    const acao = res.headers.get('access-control-allow-origin');
    assert(acao === '*' || acao === baseUrl, `Unexpected ACAO header: "${acao}"`);
  });

  // F3: Catalog Read
  add('T1-F03-01', 'F3', 'GET /api/products returns >= 8 seeded products', async () => {
    const res = await reqJson(`${baseUrl}/api/products`);
    assertEqual(res.status, 200, 'status');
    assert(Array.isArray(res.json?.products), 'products must be array');
    assert(res.json.products.length >= 8, `Expected >= 8 products, got ${res.json.products.length}`);
  });

  add('T1-F03-02', 'F3', 'GET /api/products enforces full product schema and types', async () => {
    const res = await reqJson(`${baseUrl}/api/products`);
    assertEqual(res.status, 200, 'status');
    for (const p of res.json.products) {
      assert(Number.isInteger(p.id) && p.id > 0, `invalid id on ${p.sku}`);
      assert(typeof p.sku === 'string' && p.sku.length > 0, 'sku non-empty');
      assert(typeof p.name === 'string' && p.name.length > 0, 'name non-empty');
      assert(typeof p.price === 'number' && p.price > 0, `numeric price > 0 on ${p.sku}`);
      assert(Number.isInteger(p.initial_stock) && p.initial_stock >= 0, 'initial_stock');
      assert(Number.isInteger(p.stock) && p.stock >= 0 && p.stock <= p.initial_stock, 'stock range');
      assert(Number.isInteger(p.max_per_user) && p.max_per_user >= 1, 'max_per_user');
      assert(Number.isFinite(Date.parse(p.sale_start_at)), 'sale_start_at ISO');
      assert(Number.isFinite(Date.parse(p.sale_end_at)), 'sale_end_at ISO');
      assert(/^\/assets\/product-images\/.+\.webp$/.test(p.image_path), `bad image_path ${p.image_path}`);
    }
  });

  add('T1-F03-03', 'F3', 'GET /api/products orders items by ascending id', async () => {
    const res = await reqJson(`${baseUrl}/api/products`);
    assertEqual(res.status, 200, 'status');
    const items = res.json.products;
    for (let i = 1; i < items.length; i += 1) {
      assert(items[i - 1].id < items[i].id, 'products not sorted ascending by id');
    }
  });

  add('T1-F03-04', 'F3', 'GET /api/products includes core stress-test SKUs with active windows', async () => {
    const [timeRes, prodRes] = await Promise.all([
      reqJson(`${baseUrl}/api/time`),
      reqJson(`${baseUrl}/api/products`),
    ]);
    assertEqual(prodRes.status, 200, 'products status');
    const nowMs = timeRes.json?.epoch_ms || Date.now();
    for (const sku of ['FS-PHONE-01', 'FS-LAPTOP-02', 'FS-HEADSET-03']) {
      const item = prodRes.json.products.find((p) => p.sku === sku);
      assert(item, `Missing required SKU ${sku}`);
      assert(
        Date.parse(item.sale_start_at) <= nowMs && nowMs < Date.parse(item.sale_end_at),
        `${sku} sale window inactive (start=${item.sale_start_at}, end=${item.sale_end_at})`
      );
    }
  });

  add('T1-F03-05', 'F3', 'GET /api/products returns consistent cached catalog across reads', async () => {
    const r1 = await reqJson(`${baseUrl}/api/products`);
    const r2 = await reqJson(`${baseUrl}/api/products`);
    assertEqual(r1.status, 200, 'r1');
    assertEqual(r2.status, 200, 'r2');
    assertEqual(r1.json.products.length, r2.json.products.length, 'product count');
    assertEqual(
      r1.json.products.map((p) => `${p.id}:${p.sku}:${p.initial_stock}`).join(','),
      r2.json.products.map((p) => `${p.id}:${p.sku}:${p.initial_stock}`).join(','),
      'catalog identity'
    );
  });

  // F4: Atomic Checkout
  let sharedUserF4 = uniqueUser(runId, 'f4_shared');
  let sharedKeyF4 = uuidv4();

  add('T1-F04-01', 'F4', 'Valid single-unit checkout returns 202 QUEUED', async () => {
    const { key, res } = await checkout(baseUrl, {
      idempotencyKey: sharedKeyF4,
      userId: sharedUserF4,
      productId: 3,
      quantity: 1,
    });
    assertEqual(res.status, 202, `checkout status (${res.text})`);
    assertEqual(res.json?.status, 'QUEUED', 'status');
    assertEqual(res.json?.order_ref, key, 'order_ref');
    assert(Number.isInteger(res.json?.remaining_estimate) && res.json.remaining_estimate >= 0, 'remaining_estimate');
  });

  add('T1-F04-02', 'F4', 'Checkout remaining_estimate matches live catalog stock', async () => {
    const beforeRes = await reqJson(`${baseUrl}/api/products`);
    assertEqual(beforeRes.status, 200, 'before products');
    const before = beforeRes.json.products.find((p) => p.id === 3);
    const { res } = await checkout(baseUrl, {
      userId: uniqueUser(runId, 'f4_stock'),
      productId: 3,
      quantity: 1,
    });
    assertEqual(res.status, 202, `checkout status (${res.text})`);
    const afterRes = await reqJson(`${baseUrl}/api/products`);
    const after = afterRes.json.products.find((p) => p.id === 3);
    assert(after.stock <= before.stock - 1, `stock did not decrement (${before.stock} -> ${after.stock})`);
    assertEqual(after.stock, res.json.remaining_estimate, 'live stock equals remaining_estimate');
  });

  add('T1-F04-03', 'F4', 'Multi-unit checkout within max_per_user=2 returns 202 QUEUED', async () => {
    const { key, res } = await checkout(baseUrl, {
      userId: uniqueUser(runId, 'f4_multi'),
      productId: 3,
      quantity: 2,
    });
    assertEqual(res.status, 202, `checkout status (${res.text})`);
    assertEqual(res.json?.status, 'QUEUED', 'status');
    assertEqual(res.json?.order_ref, key, 'order_ref');
  });

  add('T1-F04-04', 'F4', 'Duplicate Idempotency-Key returns 409 DUPLICATE_REQUEST without double deduction', async () => {
    const uid = uniqueUser(runId, 'f4_dup');
    const key = uuidv4();
    const first = await checkout(baseUrl, { idempotencyKey: key, userId: uid, productId: 3, quantity: 1 });
    assertEqual(first.res.status, 202, `first checkout (${first.res.text})`);
    const stockMid = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 3).stock;
    const second = await checkout(baseUrl, { idempotencyKey: key, userId: uid, productId: 3, quantity: 1 });
    assertEqual(second.res.status, 409, `duplicate status (${second.res.text})`);
    assertEqual(second.res.json?.error, 'DUPLICATE_REQUEST', 'error');
    const stockAfter = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 3).stock;
    assertEqual(stockAfter, stockMid, 'stock must not decrement on duplicate');
  });

  add('T1-F04-05', 'F4', 'Same user second order within max_per_user=2 succeeds', async () => {
    const uid = uniqueUser(runId, 'f4_quota2');
    const r1 = await checkout(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    assertEqual(r1.res.status, 202, `first order (${r1.res.text})`);
    const r2 = await checkout(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    assertEqual(r2.res.status, 202, `second order (${r2.res.text})`);
    assertEqual(r2.res.json?.status, 'QUEUED', 'status');
  });

  add('T1-F04-06', 'F4', 'Five concurrent distinct users purchase product_id=3 cleanly', async () => {
    const before = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 3).stock;
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        checkout(baseUrl, {
          userId: uniqueUser(runId, `f4_p_${idx}`),
          productId: 3,
          quantity: 1,
        })
      )
    );
    for (const item of results) {
      assertEqual(item.res.status, 202, `concurrent checkout (${item.res.text})`);
    }
    const refs = new Set(results.map((r) => r.res.json.order_ref));
    assertEqual(refs.size, 5, 'distinct order_refs');
    const after = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 3).stock;
    assertEqual(after, before - 5, 'stock decreased by 5');
  });

  // F5: Order Polling & History
  add('T1-F05-01', 'F5', 'Immediate order poll returns QUEUED or persisted status', async () => {
    const uid = uniqueUser(runId, 'f5_imm');
    const { key, res } = await checkout(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    assertEqual(res.status, 202, `checkout (${res.text})`);
    const poll = await reqJson(`${baseUrl}/api/flashsale/orders/${key}`);
    assertEqual(poll.status, 200, `poll (${poll.text})`);
    assertEqual(poll.json?.order_ref, key, 'order_ref');
    assert(['QUEUED', 'PENDING_PAYMENT', 'CONFIRMED'].includes(poll.json?.status), `unexpected status ${poll.json?.status}`);
  });

  add('T1-F05-02', 'F5', 'Order poll transitions to full PostgreSQL order schema', async () => {
    const prod = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 3);
    const uid = uniqueUser(runId, 'f5_pg');
    const { key, orderRes } = await checkoutAndWaitPending(baseUrl, {
      userId: uid,
      productId: 3,
      quantity: 1,
    });
    const o = orderRes.json;
    assert(Number.isInteger(o.order_id) && o.order_id > 0, 'order_id > 0');
    assertEqual(o.order_ref, key, 'order_ref');
    assertEqual(o.user_id, uid, 'user_id');
    assertEqual(o.product_id, 3, 'product_id');
    assertEqual(o.sku, prod.sku, 'sku');
    assertEqual(o.quantity, 1, 'quantity');
    assertEqual(Number(o.total_price), prod.price, 'total_price');
    assert(Number.isFinite(Date.parse(o.expires_at)), 'valid expires_at');
  });

  add('T1-F05-03', 'F5', 'GET /api/flashsale/orders?user_id= returns user order history', async () => {
    const uid = uniqueUser(runId, 'f5_hist');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const listRes = await reqJson(`${baseUrl}/api/flashsale/orders?user_id=${encodeURIComponent(uid)}`);
    assertEqual(listRes.status, 200, `history (${listRes.text})`);
    assert(Array.isArray(listRes.json?.orders), 'orders array');
    const found = listRes.json.orders.find((o) => o.order_ref === key || o.idempotency_key === key);
    assert(found, 'order missing from ?user_id= history');
    assertEqual(found.user_id, uid, 'history user_id');
  });

  add('T1-F05-04', 'F5', 'GET /api/flashsale/orders?user_id= isolates empty users', async () => {
    const uid = uniqueUser(runId, 'f5_empty');
    const listRes = await reqJson(`${baseUrl}/api/flashsale/orders?user_id=${encodeURIComponent(uid)}`);
    assertEqual(listRes.status, 200, `empty history (${listRes.text})`);
    assert(Array.isArray(listRes.json?.orders), 'orders array');
    assertEqual(listRes.json.orders.length, 0, 'empty orders');
  });

  add('T1-F05-05', 'F5', 'GET /api/flashsale/orders?user_id= returns all user orders', async () => {
    const uid = uniqueUser(runId, 'f5_two');
    const o1 = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const o2 = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const listRes = await reqJson(`${baseUrl}/api/flashsale/orders?user_id=${encodeURIComponent(uid)}`);
    assertEqual(listRes.status, 200, `two history (${listRes.text})`);
    const refs = new Set(listRes.json.orders.map((o) => o.order_ref || o.idempotency_key));
    assert(refs.has(o1.key) && refs.has(o2.key), 'both orders must appear in user history');
  });

  // F6: Payment Simulation
  add('T1-F06-01', 'F6', 'POST /pay transitions PENDING_PAYMENT to CONFIRMED', async () => {
    const uid = uniqueUser(runId, 'f6_pay');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST', body: {} });
    assertEqual(payRes.status, 200, `pay (${payRes.text})`);
    assertEqual(payRes.json?.status, 'CONFIRMED', 'status');
    assertEqual(payRes.json?.order_ref, key, 'order_ref');
  });

  add('T1-F06-02', 'F6', 'Order poll reflects CONFIRMED status after payment', async () => {
    const uid = uniqueUser(runId, 'f6_poll');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST', body: {} });
    assertEqual(payRes.status, 200, 'pay');
    const poll = await reqJson(`${baseUrl}/api/flashsale/orders/${key}`);
    assertEqual(poll.status, 200, 'poll');
    assertEqual(poll.json?.status, 'CONFIRMED', 'persisted status');
  });

  add('T1-F06-03', 'F6', 'Repeat POST /pay on CONFIRMED order is idempotent without changing stock', async () => {
    const uid = uniqueUser(runId, 'f6_idem');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const p1 = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST', body: {} });
    assertEqual(p1.status, 200, 'first pay');
    const stockMid = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 3).stock;
    const p2 = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST', body: {} });
    assertEqual(p2.status, 200, 'second pay');
    assertEqual(p2.json?.status, 'CONFIRMED', 'status');
    const stockAfter = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 3).stock;
    assertEqual(stockAfter, stockMid, 'stock unchanged');
  });

  add('T1-F06-04', 'F6', 'POST /pay succeeds with no request body', async () => {
    const uid = uniqueUser(runId, 'f6_nobody');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });
    assertEqual(payRes.status, 200, `pay no body (${payRes.text})`);
    assertEqual(payRes.json?.status, 'CONFIRMED', 'status');
  });

  add('T1-F06-05', 'F6', 'Confirmed order appears CONFIRMED in ?user_id= history', async () => {
    const uid = uniqueUser(runId, 'f6_hist');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });
    assertEqual(payRes.status, 200, 'pay');
    const hist = await reqJson(`${baseUrl}/api/flashsale/orders?user_id=${encodeURIComponent(uid)}`);
    assertEqual(hist.status, 200, `history (${hist.text})`);
    const entry = hist.json?.orders?.find((o) => o.order_ref === key || o.idempotency_key === key);
    assertEqual(entry?.status, 'CONFIRMED', 'history order status');
  });

  // F7: Ops Telemetry API
  add('T1-F07-01', 'F7', 'GET /api/monitor/summary returns 200 with Cache-Control: no-store', async () => {
    const res = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(res.status, 200, `summary (${res.text})`);
    const cc = (res.headers.get('cache-control') || '').toLowerCase();
    assert(cc.includes('no-store'), `Expected no-store on /api/monitor/summary, got "${cc}"`);
  });

  add('T1-F07-02', 'F7', 'GET /api/monitor/summary reports dependencies, circuit_breaker, and reconciling', async () => {
    const res = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(res.status, 200, `summary (${res.text})`);
    assert(typeof res.json?.reconciling === 'boolean', 'reconciling boolean');
    assert(['open', 'closed'].includes(res.json?.circuit_breaker), 'circuit_breaker');
    for (const dep of ['redis', 'rabbitmq', 'postgres']) {
      assert(['up', 'down'].includes(res.json?.dependencies?.[dep]), `dep ${dep}`);
    }
  });

  add('T1-F07-03', 'F7', 'GET /api/monitor/summary includes valid RabbitMQ queue counters', async () => {
    const res = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(res.status, 200, `summary (${res.text})`);
    const rmq = res.json?.rabbitmq || {};
    for (const k of ['orders_ready', 'orders_unacked', 'dlq_messages']) {
      assert(Number.isInteger(rmq[k]) && rmq[k] >= 0, `rabbitmq.${k} must be non-negative integer`);
    }
  });

  add('T1-F07-04', 'F7', 'GET /api/monitor/summary order aggregates are internally consistent', async () => {
    const res = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(res.status, 200, `summary (${res.text})`);
    const o = res.json?.orders || {};
    for (const k of ['total', 'pending_payment', 'confirmed', 'expired', 'failed']) {
      assert(Number.isInteger(o[k]) && o[k] >= 0, `orders.${k} non-negative integer`);
    }
    assert(
      o.total >= o.pending_payment + o.confirmed + o.expired + o.failed,
      'orders.total must be >= sum of statuses'
    );
  });

  add('T1-F07-05', 'F7', 'GET /api/monitor/summary audit flags confirm healthy balanced invariants', async () => {
    const res = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(res.status, 200, `summary (${res.text})`);
    const a = res.json?.audit || {};
    assertEqual(a.negative_stock_count, 0, 'negative_stock_count');
    assertEqual(a.duplicate_idem_count, 0, 'duplicate_idem_count');
    assertEqual(a.unbalanced_count, 0, 'unbalanced_count');
    assertEqual(a.all_balanced, true, 'all_balanced');
  });

  // F8: Async Worker Persistence & Expiry Reclamation
  add('T1-F08-01', 'F8', 'order-worker persists 202 checkout to PG within 5s SLA', async () => {
    const uid = uniqueUser(runId, 'f8_sla');
    const started = Date.now();
    const { res, key } = await checkout(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    assertEqual(res.status, 202, `checkout (${res.text})`);
    const poll = await pollOrderUntil(baseUrl, key, ['PENDING_PAYMENT', 'CONFIRMED'], {
      timeoutMs: 5000,
      intervalMs: 200,
    });
    assert(Date.now() - started <= 5500, 'order-worker exceeded 5s persistence SLA');
    assert(poll.json?.order_id > 0, 'persisted order_id');
  });

  add('T1-F08-02', 'F8', 'order-worker sets ~10-minute expires_at TTL', async () => {
    const uid = uniqueUser(runId, 'f8_ttl');
    const { orderRes } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const diffMs = Date.parse(orderRes.json.expires_at) - Date.parse(orderRes.json.created_at);
    assert(
      diffMs >= 580000 && diffMs <= 620000,
      `Expected ~600s TTL between created_at and expires_at, got ${diffMs}ms`
    );
  });

  add('T1-F08-03', 'F8', 'order-worker computes total_price = price * quantity accurately', async () => {
    const prod = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 3);
    const uid = uniqueUser(runId, 'f8_price');
    const { orderRes } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 2 });
    assertEqual(Number(orderRes.json.total_price), prod.price * 2, 'total_price for qty=2');
  });

  let reclaimedUserF8 = uniqueUser(runId, 'f8_reclaim');
  let reclaimedKeyF8 = null;

  add('T1-F08-04', 'F8', 'sync-worker reclaims expired scoped PENDING_PAYMENT order and restores stock', async () => {
    const { key } = await checkoutAndWaitPending(baseUrl, {
      userId: reclaimedUserF8,
      productId: 1,
      quantity: 1,
    });
    reclaimedKeyF8 = key;
    const stockBefore = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 1).stock;

    // Backdate only this test user's row so concurrent traffic is untouched.
    runPsql(
      `UPDATE orders SET expires_at = NOW() - INTERVAL '5 seconds' WHERE idempotency_key = '${key}'::uuid;`
    );
    const expiredRes = await pollOrderUntil(baseUrl, key, ['EXPIRED'], {
      timeoutMs: 36000,
      intervalMs: 1000,
    });
    assertEqual(expiredRes.json?.status, 'EXPIRED', 'status after sync-worker sweep');
    const stockAfter = (await reqJson(`${baseUrl}/api/products`)).json.products.find((p) => p.id === 1).stock;
    assert(stockAfter >= stockBefore + 1, `Expected stock >= ${stockBefore + 1}, got ${stockAfter}`);
  });

  add('T1-F08-05', 'F8', 'User quota restored after sync-worker expiry reclamation', async () => {
    assert(reclaimedKeyF8, 'Requires T1-F08-04 order key');
    const { res } = await checkout(baseUrl, {
      userId: reclaimedUserF8,
      productId: 1,
      quantity: 1,
    });
    assertEqual(res.status, 202, `Expected 202 after quota reclamation, got ${res.status}: ${res.text}`);
  });

  // F9: Nginx LB & Edge CDN
  add('T1-F09-01', 'F9', 'Edge CDN :8081/health returns 200 cdn-ok', async () => {
    const res = await reqJson(`${cdnUrl}/health`, { paced: false });
    assertEqual(res.status, 200, 'cdn health status');
    assertEqual(res.text.trim(), 'cdn-ok', 'cdn health body');
  });

  add('T1-F09-02', 'F9', 'All 8 product WebP assets resolve 200 image/webp via :8081', async () => {
    const prodRes = await reqJson(`${baseUrl}/api/products`);
    assertEqual(prodRes.status, 200, 'products');
    for (const p of prodRes.json.products) {
      const res = await fetch(`${cdnUrl}${p.image_path}`, { signal: AbortSignal.timeout(5000) });
      assertEqual(res.status, 200, `CDN fetch ${p.image_path}`);
      assert((res.headers.get('content-type') || '').includes('image/webp'), `content-type for ${p.image_path}`);
      const buf = await res.arrayBuffer();
      assert(buf.byteLength > 1000, `${p.image_path} size too small (${buf.byteLength})`);
    }
  });

  add('T1-F09-03', 'F9', 'Edge CDN query-scoped asset transitions MISS/HIT -> HIT with immutable Cache-Control', async () => {
    const probeUrl1 = `${cdnUrl}/assets/product-images/phone-x.webp?e2e=${runId}_1`;
    const probeUrl2 = `${cdnUrl}/assets/product-images/phone-x.webp?e2e=${runId}_2`;
    const r1 = await reqJson(probeUrl1, { paced: false });
    const r2 = await reqJson(probeUrl2, { paced: false });
    assertEqual(r1.status, 200, 'first CDN status');
    assertEqual(r2.status, 200, 'second CDN status');
    const c1 = (r1.headers.get('x-cache-status') || '').toUpperCase();
    assert(['MISS', 'HIT'].includes(c1), `Unexpected first X-Cache-Status: "${c1}"`);
    assertEqual((r2.headers.get('x-cache-status') || '').toUpperCase(), 'HIT', 'second X-Cache-Status');
    const cc = (r2.headers.get('cache-control') || '').toLowerCase();
    assert(cc.includes('max-age=86400') && cc.includes('immutable'), `Unexpected Cache-Control: "${cc}"`);
  });

  add('T1-F09-04', 'F9', 'Edge CDN emits clean single ACAO and exposes X-Cache-Status header', async () => {
    const res = await reqJson(`${cdnUrl}/assets/product-images/phone-x.webp`, {
      paced: false,
      headers: { Origin: baseUrl },
    });
    assertEqual(res.status, 200, 'cdn status');
    const acao = res.headers.get('access-control-allow-origin') || '';
    assert(
      acao === '*' || acao === baseUrl,
      `Invalid or duplicated Access-Control-Allow-Origin header: "${acao}"`
    );
    const expose = (res.headers.get('access-control-expose-headers') || '').toLowerCase();
    assert(
      expose.includes('x-cache-status') || expose === '*',
      `Access-Control-Expose-Headers missing X-Cache-Status: "${expose}"`
    );
  });

  add('T1-F09-05', 'F9', 'Nginx LB serves /, /monitor.html, and /logo.svg with HTML no-cache', async () => {
    const [home, mon, logo] = await Promise.all([
      reqJson(`${baseUrl}/`, { paced: false }),
      reqJson(`${baseUrl}/monitor.html`, { paced: false }),
      reqJson(`${baseUrl}/logo.svg`, { paced: false }),
    ]);
    assertEqual(home.status, 200, '/ status');
    assertEqual(mon.status, 200, '/monitor.html status');
    assertEqual(logo.status, 200, '/logo.svg status');
    assert((home.headers.get('cache-control') || '').includes('no-cache'), '/ Cache-Control no-cache');
    assert((mon.headers.get('cache-control') || '').includes('no-cache'), '/monitor.html Cache-Control no-cache');
    assert(!/Flash Sale Kurasi Rumah & Gaya Hidup/i.test(mon.text), '/monitor.html served index.html fallback');
  });

  // F10: Live Sale Window & Audit Consistency
  add('T1-F10-01', 'F10', 'All 8 seeded products have active live sale windows', async () => {
    const [tRes, pRes] = await Promise.all([
      reqJson(`${baseUrl}/api/time`),
      reqJson(`${baseUrl}/api/products`),
    ]);
    assertEqual(pRes.status, 200, 'products');
    const nowMs = tRes.json?.epoch_ms || Date.now();
    for (const p of pRes.json.products) {
      assert(
        Date.parse(p.sale_start_at) <= nowMs && nowMs < Date.parse(p.sale_end_at),
        `Product ${p.sku} window inactive (end=${p.sale_end_at})`
      );
    }
  });

  add('T1-F10-02', 'F10', 'audit.sql Proof 1: zero negative stock rows in PostgreSQL', async () => {
    const audit = runAuditSql(REPO_ROOT);
    assertEqual(audit.negativeStockRows.length, 0, `negative stock rows: ${audit.negativeStockRows.join('; ')}`);
  });

  add('T1-F10-03', 'F10', 'audit.sql Proof 2: zero duplicate idempotency_key rows in PostgreSQL', async () => {
    const audit = runAuditSql(REPO_ROOT);
    assertEqual(audit.duplicateIdemRows.length, 0, `duplicate idempotency keys: ${audit.duplicateIdemRows.join('; ')}`);
  });

  add('T1-F10-04', 'F10', 'audit.sql Proof 3: all products satisfy inventory balance equation', async () => {
    const audit = runAuditSql(REPO_ROOT);
    const unbalanced = audit.productBalances.filter((r) => !r.isBalanced);
    assertEqual(unbalanced.length, 0, `unbalanced products: ${JSON.stringify(unbalanced)}`);
  });

  add('T1-F10-05', 'F10', 'Live API stock matches PostgreSQL stock when queue settles', async () => {
    const deadline = Date.now() + 8000;
    let summary = null;
    while (Date.now() <= deadline) {
      const s = await reqJson(`${baseUrl}/api/monitor/summary`);
      if (s.status === 200 && s.json?.rabbitmq?.orders_ready === 0 && s.json?.rabbitmq?.orders_unacked === 0) {
        summary = s.json;
        break;
      }
      await sleep(300);
    }
    assert(summary, '/api/monitor/summary unavailable or RabbitMQ queue did not drain');
    const apiProducts = (await reqJson(`${baseUrl}/api/products`)).json.products;
    const pgRows = runPsql('SELECT id, stock FROM products ORDER BY id;')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [id, stock] = l.split('|');
        return { id: Number(id), stock: Number(stock) };
      });
    for (const pg of pgRows) {
      const api = apiProducts.find((p) => p.id === pg.id);
      assert(api, `Missing product ${pg.id} in API`);
      assertEqual(api.stock, pg.stock, `Redis/API vs PG stock mismatch for id=${pg.id}`);
    }
  });

  // F11: TEDUH Core 19 Screens & Katalog
  add('T1-F11-01', 'F11', 'Screens 01 Splash and 02 Home Flash-Sale load cleanly on Desktop', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      assertEqual(session.consoleErrors.length, 0, `console errors: ${session.consoleErrors.join('; ')}`);
      assertEqual(session.pageErrors.length, 0, `page errors: ${session.pageErrors.join('; ')}`);
      const info = await session.evaluate(() => {
        const cards = document.querySelectorAll('.product-card, [data-product-id]').length;
        const text = document.body.innerText || '';
        const hasCountdown = /\d{2}/.test(text) && Boolean(document.querySelector('#cd-hours, [data-countdown]'));
        const hasVoucher = /KILAT10|RUMAH35|TEDUHGRATIS/i.test(text);
        return {
          cards,
          hasCountdown,
          hasVoucher,
          hasBrand: /TEDUH/i.test(text) && Boolean(document.querySelector('svg, img[alt*="TEDUH" i]')),
        };
      });
      assert(info.hasBrand, 'TEDUH branding missing');
      assert(info.hasCountdown, 'Server-synced countdown missing');
      assert(info.hasVoucher, 'Voucher strip missing');
      assert(info.cards >= 8, `Expected >= 8 product cards, got ${info.cards}`);
    });
  });

  add('T1-F11-02', 'F11', 'Screens 03 Filter/Sort, 15 Search/Categories, and Katalog directory work', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const searchFilled = await session.evaluate(() => {
        const inp = document.querySelector('input[type="search"], input[placeholder*="Cari" i]');
        if (!inp) {
          return false;
        }
        inp.value = 'Headset';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      });
      assert(searchFilled, 'Search input missing');
      await sleep(250);
      const afterSearch = await session.evaluate(() => ({
        visibleCards: document.querySelectorAll('.product-card:not(.hidden)').length,
        hasHeadset: /Headset/i.test(document.body.innerText),
      }));
      assert(afterSearch.hasHeadset && afterSearch.visibleCards >= 1, 'Search did not filter Headset');

      const resetRes = await session.clickByText('button', 'Reset|Atur Ulang|Semua');
      assert(resetRes.clicked, 'Reset/Semua filter button missing');
      await sleep(250);

      const katalogClicked = await session.clickByText('button, a, [role="tab"]', 'Katalog|Kategori');
      assert(katalogClicked.clicked, 'Katalog / Kategori navigation control missing');
    });
  });

  add('T1-F11-03', 'F11', 'Screens 04 PDP, 05 Keranjang, and 06 Keranjang Kosong behave accurately', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await openCartView(session);
      const emptyCartOk = await session.evaluate(() => /Kosong|Jelajahi|Belum ada/i.test(document.body.innerText));
      assert(emptyCartOk, 'Empty cart state (Screen 06) copy missing');
      await session.clickByText('button, a', 'Jelajahi|Katalog|Tutup|Beranda');
      await sleep(200);

      const pdpOpened = await session.clickByText('.product-card button, .card-title-btn, .product-card a', 'Headset|Detail|Lihat');
      assert(pdpOpened.clicked, 'Could not open Product Detail (Screen 04)');
      await sleep(250);
      const added = await session.clickByText('button', '\\+ Keranjang|Tambah ke Keranjang|Keranjang');
      assert(added.clicked, 'Add to cart button missing in PDP');
      await sleep(250);
      await openCartView(session);
      const hasItemInCart = await session.evaluate(() => /Headset/i.test(document.body.innerText) && !/Keranjang.*Kosong/i.test(document.body.innerText));
      assert(hasItemInCart, 'Added product not reflected in active Cart (Screen 05)');
    });
  });

  add('T1-F11-04', 'F11', 'Screens 07-12 Checkout 3-step, Payment, Success, and Official Invoice flow', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await setBuyerUserId(session, uniqueUser(runId, 'ui_flow'));
      await session.clickByText('.product-card button', '\\+ Keranjang|Beli|Keranjang');
      await sleep(250);
      await openCartView(session);

      const startCheckout = await session.clickByText('button', 'Lanjut Checkout|Checkout|Buat Pesanan');
      assert(startCheckout.clicked, 'Checkout CTA missing');
      await sleep(300);

      // Step through multi-step checkout wizard if next-step buttons are present.
      for (let i = 0; i < 3; i += 1) {
        const next = await session.clickByText('button', 'Lanjut Pengiriman|Lanjut Pembayaran|Lanjut|Pilih Pengiriman|Pilih Pembayaran');
        if (!next.clicked) {
          break;
        }
        await sleep(250);
      }

      const submitBtn = await session.clickByText('button', 'Buat Pesanan|Bayar Sekarang|Konfirmasi Pesanan|Proses Checkout');
      assert(submitBtn.clicked, 'Final checkout submit button missing');

      const readyForPay = await session
        .waitFor(
          () => /Simulasikan Pembayaran Berhasil|Bayar Sekarang|Menunggu Pembayaran|QRIS/i.test(document.body.innerText),
          { timeoutMs: 8000, message: 'Checkout did not reach Payment (Screen 10)' }
        )
        .catch((err) => {
          throw new Error(`${err.message}; visible text=${session.evaluate ? 'check sale window' : ''}`);
        });
      assert(readyForPay, 'Payment view not reached');

      const simPay = await session.clickByText('button', 'Simulasikan Pembayaran Berhasil|Bayar Sekarang');
      assert(simPay.clicked, 'Simulate payment success button missing');
      await session.waitFor(
        () => /Berhasil|Lunas|LUNAS|Invoice/i.test(document.body.innerText),
        { timeoutMs: 6000, message: 'Payment confirmation (Screen 11/12) not reached' }
      );
      await session.clickByText('button, a', 'Lihat Invoice|Invoice Resmi|Invoice');
      await sleep(250);
      const invoiceText = await session.evaluate(() => document.body.innerText);
      assert(/LUNAS|INVOICE/i.test(invoiceText), 'Official Invoice (Screen 12) missing LUNAS badge');
    });
  });

  add('T1-F11-05', 'F11', 'Screens 13 Orders, 14 Auth/OTP, 16 Upcoming, 17 Vouchers, 18 Track/Review, 19 Account render real controls', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const screens = [
        { name: 'Screen 13 Orders', nav: 'Pesanan|Riwayat', expect: 'Menunggu|Lunas|Semua|Riwayat' },
        { name: 'Screen 14 Auth/OTP', nav: 'Masuk|OTP|Login', expect: 'OTP|Verifikasi|Tamu|Masuk' },
        { name: 'Screen 16 Upcoming', nav: '18:00|Akan Datang|Sesi Berikutnya', expect: 'Ingatkan Saya|Pengingat Aktif|18:00' },
        { name: 'Screen 17 Vouchers', nav: 'Pusat Voucher|Voucher|Promo', expect: 'KILAT10|RUMAH35|TEDUHGRATIS' },
        { name: 'Screen 18 Track/Review', nav: 'Lacak|Ulasan|Pengiriman', expect: 'Resi|Pengiriman|Ulasan' },
        { name: 'Screen 19 Account', nav: 'Akun|Pengaturan', expect: 'Pengingat|Alamat|Pengaturan|Tema' },
      ];
      const missing = [];
      for (const sc of screens) {
        const clicked = await session.clickByText('button, a, [role="tab"]', sc.nav);
        await sleep(200);
        const matched = await session.evaluate((pat) => new RegExp(pat, 'i').test(document.body.innerText), sc.expect);
        if (!clicked.clicked || !matched) {
          missing.push(`${sc.name} (navClicked=${clicked.clicked}, contentMatched=${matched})`);
        }
      }
      assertEqual(missing.length, 0, `Incomplete screens: ${missing.join('; ')}`);
    });
  });

  add('T1-F11-06', 'F11', 'Desktop (1440x900), Tablet (834x1194), and Mobile (393x852) viewports adapt cleanly', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const d = await checkResponsiveOverflow(session, 1440);
      assert(d.ok, `Desktop overflow: ${JSON.stringify(d)}`);

      await session.setViewport('tablet');
      await sleep(250);
      const t = await checkResponsiveOverflow(session, 834);
      assert(t.ok, `Tablet overflow: ${JSON.stringify(t)}`);

      await session.setViewport('mobile');
      await sleep(250);
      const m = await checkResponsiveOverflow(session, 393);
      assert(m.ok, `Mobile overflow: ${JSON.stringify(m)}`);

      const mobileNavVisible = await session.evaluate(() => {
        const nav = document.querySelector('.mobile-bottom-nav, nav[aria-label*="Mobile" i]');
        if (!nav) {
          return false;
        }
        const st = getComputedStyle(nav);
        return st.display !== 'none' && nav.getBoundingClientRect().height > 0;
      });
      assert(mobileNavVisible, 'Mobile bottom navigation not visible at 393x852');
    });
  });

  // F12: TEDUH 10 State Screens & Print Invoice
  add('T1-F12-01', 'F12', 'State 01 Stok Habis + Notifikasi and State 09 Hasil Filter Kosong render cleanly', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await session.evaluate(() => {
        const inp = document.querySelector('input[type="search"], input[placeholder*="Cari" i]');
        if (inp) {
          inp.value = 'zzzz-nonexistent-sku-999';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      await sleep(250);
      const emptyOk = await session.evaluate(() => /Tidak Ada|Kosong|tidak ditemukan|Atur Ulang/i.test(document.body.innerText));
      assert(emptyOk, 'State 09 empty filter view missing');
      const reset = await session.clickByText('button', 'Atur Ulang|Reset');
      assert(reset.clicked, 'Reset filter CTA missing in State 09');
      await sleep(200);

      // Verify sold-out tab or State 01 notification toggle exists.
      const soldTab = await session.clickByText('button, [role="tab"]', 'Habis|Stok Habis');
      await sleep(200);
      const state01 = await session.evaluate(() => /Stok Habis|Notifikasi Saya|Ingatkan/i.test(document.body.innerText));
      assert(soldTab.clicked && state01, 'State 01 Stok Habis view or reminder toggle missing');
    });
  });

  add('T1-F12-02', 'F12', 'State 02 Sesi Berakhir and State 03 Voucher Tidak Valid behave cleanly', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await session.clickByText('.product-card button', '\\+ Keranjang|Keranjang');
      await sleep(200);
      await openCartView(session);
      await applyVoucherCode(session, 'INVALID99');
      const vErr = await session.evaluate(() => {
        const alert = document.querySelector('[role="alert"], .voucher-error, .error-banner');
        return alert ? alert.innerText : document.body.innerText;
      });
      assert(/tidak valid|kadaluarsa|gagal|invalid/i.test(vErr), `State 03 voucher error missing: ${vErr}`);

      const endedClicked = await session.clickByText('button, [role="tab"]', 'Sesi Berakhir|Harga Normal|Berakhir');
      await sleep(200);
      const state02 = await session.evaluate(() => /Harga Normal|Sesi Berakhir|00:00:00/i.test(document.body.innerText));
      assert(endedClicked.clicked && state02, 'State 02 Sesi Berakhir (Harga Normal) view missing');
    });
  });

  add('T1-F12-03', 'F12', 'State 04 Pembayaran Kedaluwarsa and State 05 Pembayaran Gagal/Pending exist', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const hasSimControls = await session.evaluate(() =>
        /Simulasi Gagal|Simulasi Pending|Pembayaran Kedaluwarsa|Kedaluwarsa/i.test(document.body.innerHTML)
      );
      assert(hasSimControls, 'State 04/05 payment failure, pending, or expiry state controls missing');
    });
  });

  add('T1-F12-04', 'F12', 'State 06 Loading Skeleton and State 07 Error Koneksi (Offline) trigger and recover', async () => {
    await withBrowser(async (session) => {
      await session.interceptRequests([{ urlPattern: '*/api/products*' }], async (params, cdp) => {
        await sleep(800);
        await cdp.send('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {});
      });
      const navPromise = session.navigate(`${baseUrl}/`, { waitUntil: 'domcontentloaded', settleMs: 150 });
      await sleep(250);
      const hasSkeleton = await session.evaluate(
        () => document.querySelectorAll('.skeleton, .skeleton-card, [aria-busy="true"]').length > 0
      );
      await navPromise;
      await session.clearInterceptions();
      assert(hasSkeleton, 'State 06 loading skeleton not rendered while /api/products was delayed');

      // Intercept /api/products with network abort to verify State 07 offline banner + retry.
      await session.interceptRequests([{ urlPattern: '*/api/products*' }], async (params, cdp) => {
        await cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'InternetDisconnected' }).catch(() => {});
      });
      await session.navigate(`${baseUrl}/`, { settleMs: 700 });
      const offlineShown = await session.evaluate(() =>
        /Offline|Koneksi|Tidak Stabil|Gagal Memuat|Coba Lagi/i.test(document.body.innerText)
      );
      await session.clearInterceptions();
      assert(offlineShown, 'State 07 offline error state not rendered when /api/products fails');
    });
  });

  add('T1-F12-05', 'F12', 'State 08 Dark Conservatory and State 10 @media print Invoice work cleanly', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop', dark: true });
      const theme = await session.evaluate(() => document.documentElement.getAttribute('data-theme'));
      assertEqual(theme, 'dark', 'data-theme dark');

      await session.setEmulatedMedia({ media: 'print' });
      await sleep(150);
      const printState = await session.evaluate(() => {
        const nav = document.querySelector('header, nav, .mobile-bottom-nav');
        const navHidden = !nav || getComputedStyle(nav).display === 'none';
        return {
          isPrintMedia: window.matchMedia('print').matches,
          navHidden,
        };
      });
      await session.setEmulatedMedia({ media: '' });
      assert(printState.isPrintMedia && printState.navHidden, 'State 10 print CSS did not hide chrome');
    });
  });

  // F13: Storefront Fonts, Contrast, A11y, Tap Targets & Security
  add('T1-F13-01', 'F13', 'Poppins headings, Inter body, and tabular-nums metrics are loaded', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const fonts = await checkFontsAndTabularNums(session);
      assert(fonts.ok, `Font check failed: ${JSON.stringify(fonts)}`);
    });
  });

  add('T1-F13-02', 'F13', 'WCAG AA contrast passes via contrast-check.py in Light and Dark themes', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop', dark: false });
      const lightAudit = await auditPageContrast(session);
      assertEqual(
        lightAudit.failures.length,
        0,
        `Light contrast failures: ${JSON.stringify(lightAudit.failures.slice(0, 6))}`
      );

      await ensureTheme(session, 'dark');
      await sleep(200);
      const darkAudit = await auditPageContrast(session);
      assertEqual(
        darkAudit.failures.length,
        0,
        `Dark contrast failures: ${JSON.stringify(darkAudit.failures.slice(0, 6))}`
      );
    });
  });

  add('T1-F13-03', 'F13', 'Keyboard Tab focus ring, modal focus trap, and Escape dismissal work', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await session.pressKey('Tab', 'Tab', 9);
      const focusStyle = await session.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) {
          return { moved: false };
        }
        const st = getComputedStyle(el);
        return {
          moved: true,
          outlineOk: st.outlineStyle !== 'none' && parseFloat(st.outlineWidth) >= 1,
          shadowOk: st.boxShadow !== 'none',
        };
      });
      assert(focusStyle.moved && (focusStyle.outlineOk || focusStyle.shadowOk), `Focus ring invalid: ${JSON.stringify(focusStyle)}`);

      await session.clickByText('.product-card button, .card-title-btn', 'Detail|Lihat|Phone|Headset');
      await sleep(250);
      const dialogOpen = await session.evaluate(() => Boolean(document.querySelector('[role="dialog"][aria-modal="true"]:not(.hidden)')));
      if (dialogOpen) {
        for (let i = 0; i < 6; i += 1) {
          await session.pressKey('Tab', 'Tab', 9);
          const inside = await session.evaluate(() => {
            const dlg = document.querySelector('[role="dialog"][aria-modal="true"]:not(.hidden)');
            return dlg ? dlg.contains(document.activeElement) : false;
          });
          assert(inside, `Tab escaped modal focus trap at step ${i + 1}`);
        }
        await session.pressKey('Escape', 'Escape', 27);
        await sleep(200);
        const closed = await session.evaluate(() => !document.querySelector('[role="dialog"][aria-modal="true"]:not(.hidden)'));
        assert(closed, 'Escape did not close open dialog');
      }
    });
  });

  add('T1-F13-04', 'F13', 'Interactive semantics, cursor:pointer, form labels, and image dimensions hold', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const domAudit = await checkA11yAndMediaDom(session);
      assert(domAudit.ok, `DOM a11y/media audit failed: ${JSON.stringify(domAudit)}`);
    });
  });

  add('T1-F13-05', 'F13', 'Zero em-dash copy slop and XSS payloads are safely escaped', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const emCount = await session.evaluate(() => (document.body.innerText.match(/\u2014/g) || []).length);
      assertEqual(emCount, 0, 'Em-dash characters found in storefront UI copy');

      const payload = '<img src=x onerror="window.__xssPwned=1">';
      await setBuyerUserId(session, payload);
      await sleep(200);
      const xssState = await session.evaluate(() => ({
        pwned: window.__xssPwned,
        injectedImg: Boolean(document.querySelector('img[src="x"]')),
      }));
      assertEqual(xssState.pwned, undefined, 'XSS payload executed');
      assertEqual(xssState.injectedImg, false, 'Injected <img> element found in DOM');
    });
  });

  // F14: Standalone Ops Monitor (/monitor.html) & k6 JSON Replay
  add('T1-F14-01', 'F14', '/monitor.html loads as standalone page with zero console errors or em-dashes', async () => {
    await withBrowser(async (session) => {
      const { meta } = await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      assertEqual(session.consoleErrors.length, 0, `console errors: ${session.consoleErrors.join('; ')}`);
      assertEqual(session.pageErrors.length, 0, `page errors: ${session.pageErrors.join('; ')}`);
      assert(!meta.bodyText.includes('\u2014'), 'Em dash found in /monitor.html');
      const fonts = await checkFontsAndTabularNums(session);
      assert(fonts.hasPoppins || fonts.hasInter, `Expected TEDUH fonts on /monitor.html: ${JSON.stringify(fonts)}`);
    });
  });

  add('T1-F14-02', 'F14', '/monitor.html displays interactive 3-lane architecture diagram', async () => {
    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      const hasLanes = await session.evaluate(() => {
        const t = document.body.innerText;
        return /8081|CDN/i.test(t) && /8080|Checkout|Redis/i.test(t) && /Sync|DRP|Reconcil/i.test(t);
      });
      assert(hasLanes, '3-lane architecture diagram missing expected lanes');
    });
  });

  add('T1-F14-03', 'F14', '/monitor.html renders live :8080/api/monitor/summary and :8081 telemetry', async () => {
    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      await session.waitFor(
        () => /redis/i.test(document.body.innerText) && /rabbitmq/i.test(document.body.innerText) && /postgres/i.test(document.body.innerText),
        { timeoutMs: 6000, message: 'Live dependency status did not render on /monitor.html' }
      );
      const telemetryText = await session.evaluate(() => document.body.innerText);
      assert(/closed/i.test(telemetryText), 'Circuit breaker state missing');
      assert(/HIT|MISS/i.test(telemetryText), 'Cross-origin :8081 X-Cache-Status telemetry missing');
    });
  });

  add('T1-F14-04', 'F14', '/monitor.html shows honest empty k6 replay state before file upload', async () => {
    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      const emptyState = await session.evaluate(() => {
        const text = document.body.innerText;
        const hasPrompt = /upload|unggah|k6|--summary-export|belum ada/i.test(text);
        const hasFakeDefaults = /1\.?000\s*VU.*12\s*ms/i.test(text);
        return { hasPrompt, hasFakeDefaults };
      });
      assert(emptyState.hasPrompt, 'Missing explicit k6 JSON upload prompt');
      assert(!emptyState.hasFakeDefaults, 'Fake default stress-test numbers rendered before upload');
    });
  });

  add('T1-F14-05', 'F14', '/monitor.html parses and replays uploaded sample-k6-summary.json', async () => {
    const fixturePath = path.join(REPO_ROOT, 'tests', 'e2e', 'fixtures', 'sample-k6-summary.json');
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      await session.uploadFile('input[type="file"]', fixturePath);
      await session.waitFor(
        () => document.body.innerText.includes('1420') || document.body.innerText.includes('1,420') || document.body.innerText.includes('1.420'),
        { timeoutMs: 5000, message: 'Uploaded k6 orders_accepted_202 (1420) not rendered' }
      );
      const text = await session.evaluate(() => document.body.innerText);
      assert(text.includes('64.2') || text.includes('64,2'), `Expected p95 64.2 from fixture ${fixture.metrics.http_req_duration.values['p(95)']}`);
    });
  });

  add('T1-F14-06', 'F14', '/monitor.html interactive pipeline probe executes live HTTP request', async () => {
    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      const clicked = await session.clickByText('button', 'Uji|Probe|Test|Jalankan|Cek');
      assert(clicked.clicked, 'Interactive probe button missing on /monitor.html');
      await session.waitFor(
        () => /\b200\b|\b202\b/.test(document.body.innerText) && /\bms\b/i.test(document.body.innerText),
        { timeoutMs: 5000, message: 'Probe execution did not display HTTP status + latency' }
      );
    });
  });

  // F15: Repository antislop-code Hygiene
  add('T1-F15-01', 'F15', 'Zero decorative separator banners (ASC-01) across repository', async () => {
    const res = scanAntislopCode(REPO_ROOT, { includeE2E: true });
    const hits = res.violations.filter((v) => v.rule === 'ASC-01');
    assertEqual(hits.length, 0, `ASC-01 violations: ${JSON.stringify(hits.slice(0, 8))}`);
  });

  add('T1-F15-02', 'F15', 'Zero step narration or empty labels (ASC-03, ASC-04) across repository', async () => {
    const res = scanAntislopCode(REPO_ROOT, { includeE2E: true });
    const hits = res.violations.filter((v) => v.rule === 'ASC-03' || v.rule === 'ASC-04');
    assertEqual(hits.length, 0, `ASC-03/04 violations: ${JSON.stringify(hits.slice(0, 8))}`);
  });

  add('T1-F15-03', 'F15', 'Zero ALL CAPS shouting, decorative emoji, or end markers (ASC-02, ASC-06, ASC-07)', async () => {
    const res = scanAntislopCode(REPO_ROOT, { includeE2E: true });
    const hits = res.violations.filter((v) => ['ASC-02', 'ASC-06', 'ASC-07'].includes(v.rule));
    assertEqual(hits.length, 0, `ASC-02/06/07 violations: ${JSON.stringify(hits.slice(0, 8))}`);
  });

  add('T1-F15-04', 'F15', 'Zero vague TODOs, signature-echo JSDoc, or stiff phrasing (ASC-05, ASC-09, ASC-11)', async () => {
    const res = scanAntislopCode(REPO_ROOT, { includeE2E: true });
    const hits = res.violations.filter((v) => ['ASC-05', 'ASC-09', 'ASC-11'].includes(v.rule));
    assertEqual(hits.length, 0, `ASC-05/09/11 violations: ${JSON.stringify(hits.slice(0, 8))}`);
  });

  add('T1-F15-05', 'F15', 'Zero obvious restatements or >2-line prose comment blocks (ASC-08, ASC-10)', async () => {
    const res = scanAntislopCode(REPO_ROOT, { includeE2E: true });
    const hits = res.violations.filter((v) => v.rule === 'ASC-08' || v.rule === 'ASC-10');
    assertEqual(hits.length, 0, `ASC-08/10 violations: ${JSON.stringify(hits.slice(0, 8))}`);
  });

  return tests;
}

module.exports = { buildTier1Tests };
