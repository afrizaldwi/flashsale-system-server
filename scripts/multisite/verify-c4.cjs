'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { getContext, ensureTopology, adminHeaders } = require('./stack.cjs');
const { buyerBucketOf, keyBucketOf, siteShort } = require('./topology.cjs');
const { bootstrapShards, sqlExec, sqlSingle } = require('./bootstrap-shards.cjs');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';

function findKeyForShard(manifest, targetShard) {
  while (true) {
    const k = randomUUID();
    const b = keyBucketOf(k);
    if (manifest.keyBuckets[b][0] === targetShard) return { key: k, bucket: b };
  }
}

async function api(method, urlPath, { body, cookie, headers = {} } = {}) {
  const opts = {
    method,
    headers: { ...headers },
  };
  if (cookie) opts.headers.cookie = cookie;
  if (urlPath.includes('/api/admin/')) Object.assign(opts.headers, adminHeaders(null));
  if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${urlPath}`, opts);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  const setCookie = res.headers.get('set-cookie');
  const nextCookie = setCookie ? setCookie.split(';')[0] : cookie;
  return {
    status: res.status,
    headers: Object.fromEntries(res.headers.entries()),
    body: json,
    text,
    cookie: nextCookie,
  };
}

async function loginAs(userId) {
  const res = await api('POST', '/api/session/demo-login', { body: { user_id: userId } });
  assert.equal(res.status, 200, `Login user ${userId} failed: ${res.status} ${res.text}`);
  assert.ok(res.cookie, `Missing flash_demo cookie for user ${userId}`);
  return { user: res.body, cookie: res.cookie };
}

async function cleanTransactions(ctx, manifest, options = {}) {
  const active = Object.values(manifest.shards).filter((s) => s.state === 'active');
  for (const s of active) {
    const pService = `pg-${s.id}-${siteShort(s.primarySite)}`;
    sqlExec(
      ctx,
      pService,
      'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers RESTART IDENTITY CASCADE;',
    );
  }
  return bootstrapShards(ctx, manifest, { openWindow: true, resetRights: true, ...options });
}

async function main() {
  const ctx = getContext();
  let manifest = ensureTopology(ctx);
  const outDir = path.resolve('results/multisite/c4-checkout');
  fs.mkdirSync(outDir, { recursive: true });

  // Clean start with open flashsale window
  manifest = await cleanTransactions(ctx, manifest);

  // Force manifest reload across ingress -> backend pools
  for (const site of ['site-j', 'site-s']) {
    const r = await api('POST', `/_site/${site}/api/admin/reload-manifest`);
    assert.equal(r.status, 200);
  }

  // 1. Catalog, /api/users, /api/session/me routing parity
  const usersRes = await api('GET', '/api/users');
  assert.equal(usersRes.status, 200);
  assert.deepEqual(usersRes.body.map((u) => u.id), [1, 2, 3]);

  const productsRes = await api('GET', '/api/products');
  assert.equal(productsRes.status, 200);
  assert.equal(productsRes.body.length, 8);
  const prodById = new Map(productsRes.body.map((p) => [p.id, p]));

  const sessions = {};
  for (const uid of [1, 2, 3]) {
    const s = await loginAs(uid);
    const me = await api('GET', '/api/session/me', { cookie: s.cookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.id, uid);
    assert.ok(me.body.default_address);
    sessions[uid] = { ...s, me: me.body, ownerShard: manifest.buyerBuckets[buyerBucketOf(uid)][0] };
  }

  // Verify initial /api/stats conservation
  const initialStats = await api('GET', '/api/stats');
  assert.equal(initialStats.status, 200);
  assert.equal(initialStats.body.ok, true);
  assert.equal(initialStats.body.orders, 0);

  // 2. Concurrent equivalent retries (cross-shard: user 1 on shard b, key on shard a)
  const crossKeyForUser1 = findKeyForShard(manifest, 'a');
  const validCart1 = { user_id: 1, payment_method: 'QRIS', items: [{ product_id: 1, quantity: 1 }, { product_id: 3, quantity: 1 }] };
  const retryResponses = await Promise.all(
    Array.from({ length: 10 }, () =>
      api('POST', '/api/flashsale/checkout', {
        cookie: sessions[1].cookie,
        headers: { 'idempotency-key': crossKeyForUser1.key },
        body: validCart1,
      }),
    ),
  );
  const createdCount = retryResponses.filter((r) => r.status === 201 && r.body?.code === 'CREATED').length;
  const dupCount = retryResponses.filter((r) => r.status === 200 && r.body?.code === 'DUPLICATE').length;
  assert.equal(createdCount, 1, `Expected 1 CREATED, got ${JSON.stringify(retryResponses.map((r) => r.status))}`);
  assert.equal(dupCount, 9, `Expected 9 DUPLICATE, got ${dupCount}`);
  const canonicalOrder = retryResponses.find((r) => r.status === 201).body.order;
  assert.equal(canonicalOrder.payment_simulation, 'SIMULATED_PAID');
  assert.equal(canonicalOrder.status, 'CONFIRMED');
  assert.equal(canonicalOrder.delivery_address, sessions[1].me.default_address);
  assert.match(canonicalOrder.receipt_id, /^[a-f0-9-]{36}$/);
  assert.ok(BigInt(canonicalOrder.id) >= BigInt(manifest.shards[sessions[1].ownerShard].orderIdMin));
  assert.ok(BigInt(canonicalOrder.id) <= BigInt(manifest.shards[sessions[1].ownerShard].orderIdMax));
  for (const r of retryResponses) {
    assert.deepEqual(r.body.order, canonicalOrder);
    assert.equal(r.headers['x-shard-owner'], sessions[1].ownerShard);
    assert.equal(r.headers['x-key-shard'], 'a');
  }

  // Order history retrieval & isolation across buyers
  const lookupOwner = await api('GET', `/api/flashsale/orders/${crossKeyForUser1.key}`, { cookie: sessions[1].cookie });
  assert.equal(lookupOwner.status, 200);
  assert.deepEqual(lookupOwner.body.order, canonicalOrder);
  const historyOwner = await api('GET', '/api/flashsale/orders?user_id=1', { cookie: sessions[1].cookie });
  assert.equal(historyOwner.status, 200);
  assert.equal(historyOwner.body.filter((o) => o.id === canonicalOrder.id).length, 1);

  const lookupOther = await api('GET', `/api/flashsale/orders/${crossKeyForUser1.key}`, { cookie: sessions[2].cookie });
  assert.equal(lookupOther.status, 404);
  assert.equal(lookupOther.body.code, 'ORDER_NOT_FOUND');

  // 3. Same-buyer payload conflict & Global Cross-Buyer Raw UUID Conflict (409 IDEMPOTENCY_CONFLICT)
  const diffPayloadRes = await api('POST', '/api/flashsale/checkout', {
    cookie: sessions[1].cookie,
    headers: { 'idempotency-key': crossKeyForUser1.key },
    body: { user_id: 1, payment_method: 'QRIS', items: [{ product_id: 4, quantity: 1 }] },
  });
  assert.equal(diffPayloadRes.status, 409);
  assert.equal(diffPayloadRes.body.code, 'IDEMPOTENCY_CONFLICT');

  const crossBuyerReuse = await api('POST', '/api/flashsale/checkout', {
    cookie: sessions[2].cookie,
    headers: { 'idempotency-key': crossKeyForUser1.key },
    body: { user_id: 2, payment_method: 'QRIS', items: [{ product_id: 1, quantity: 1 }] },
  });
  assert.equal(crossBuyerReuse.status, 409);
  assert.equal(crossBuyerReuse.body.code, 'IDEMPOTENCY_CONFLICT');

  // Same-shard fast path: User 3 (shard a) + key on shard a -> single-tx + cross-buyer conflict check
  const sameKeyUser3 = findKeyForShard(manifest, sessions[3].ownerShard);
  const sameShardOrderRes = await api('POST', '/api/flashsale/checkout', {
    cookie: sessions[3].cookie,
    headers: { 'idempotency-key': sameKeyUser3.key },
    body: { user_id: 3, payment_method: 'BANK_TRANSFER', items: [{ product_id: 8, quantity: 1 }, { product_id: 5, quantity: 1 }] },
  });
  assert.equal(sameShardOrderRes.status, 201);
  assert.equal(sameShardOrderRes.headers['x-shard-owner'], 'a');
  assert.equal(sameShardOrderRes.headers['x-key-shard'], 'a');

  const crossBuyerSameKeyReuse = await api('POST', '/api/flashsale/checkout', {
    cookie: sessions[1].cookie,
    headers: { 'idempotency-key': sameKeyUser3.key },
    body: { user_id: 1, payment_method: 'BANK_TRANSFER', items: [{ product_id: 5, quantity: 1 }] },
  });
  assert.equal(crossBuyerSameKeyReuse.status, 409);
  assert.equal(crossBuyerSameKeyReuse.body.code, 'IDEMPOTENCY_CONFLICT');

  // 4. Validation & Quota enforcement (409 USER_LIMIT)
  const limitedSku = [...prodById.values()].sort((a, b) => a.max_per_user - b.max_per_user)[0];
  const quotaFillRes = await api('POST', '/api/flashsale/checkout', {
    cookie: sessions[2].cookie,
    headers: { 'idempotency-key': randomUUID() },
    body: { user_id: 2, payment_method: 'E_WALLET', items: [{ product_id: limitedSku.id, quantity: limitedSku.max_per_user }] },
  });
  assert.equal(quotaFillRes.status, 201);

  const overQuotaRes = await api('POST', '/api/flashsale/checkout', {
    cookie: sessions[2].cookie,
    headers: { 'idempotency-key': randomUUID() },
    body: { user_id: 2, payment_method: 'E_WALLET', items: [{ product_id: 4, quantity: 1 }, { product_id: limitedSku.id, quantity: 1 }] },
  });
  assert.equal(overQuotaRes.status, 409);
  assert.equal(overQuotaRes.body.code, 'USER_LIMIT');

  const badProductRes = await api('POST', '/api/flashsale/checkout', {
    cookie: sessions[2].cookie,
    headers: { 'idempotency-key': randomUUID() },
    body: { user_id: 2, payment_method: 'QRIS', items: [{ product_id: 999, quantity: 1 }] },
  });
  assert.equal(badProductRes.status, 400);
  assert.equal(badProductRes.body.code, 'INVALID_PRODUCT');

  const postBusinessStats = await api('GET', '/api/stats');
  assert.equal(postBusinessStats.body.ok, true);
  assert.equal(postBusinessStats.body.orders, 3);

  // 5. LOCAL_STOCK_UNAVAILABLE vs SOLD_OUT + Last-Unit Stock Race Concurrency (1 unit left vs 10 parallel requests)
  // Conservation-safe transfer simulation: move shard a's remaining stock for SKU 2 to shard b so global stock still exists (>0), shard a = 0!
  const moveUnits = Number(sqlSingle(ctx, 'pg-a-j', 'SELECT stock FROM products WHERE id = 2'));
  if (moveUnits > 0) {
    const xferId = randomUUID();
    sqlExec(ctx, 'pg-a-j', `
      BEGIN;
      INSERT INTO shard_tx.transfers (direction, id, donor, recipient, donor_epoch, recipient_epoch, sku, units, complete)
      VALUES ('out', '${xferId}', 'a', 'b', 1, 1, 2, ${moveUnits}, true);
      UPDATE products SET stock = stock - ${moveUnits} WHERE id = 2;
      COMMIT;
    `);
    sqlExec(ctx, 'pg-b-s', `
      BEGIN;
      INSERT INTO shard_tx.transfers (direction, id, donor, recipient, donor_epoch, recipient_epoch, sku, units, complete)
      VALUES ('in', '${xferId}', 'a', 'b', 1, 1, 2, ${moveUnits}, true);
      UPDATE products SET stock = stock + ${moveUnits} WHERE id = 2;
      COMMIT;
    `);
  }

  const localShortageRes = await api('POST', '/api/flashsale/checkout', {
    cookie: sessions[3].cookie, // owner shard a (stock=0 for SKU 2 while shard b+c > 0)
    headers: { 'idempotency-key': randomUUID() },
    body: { user_id: 3, payment_method: 'QRIS', items: [{ product_id: 2, quantity: 1 }] },
  });
  assert.equal(localShortageRes.status, 409);
  assert.equal(localShortageRes.body.code, 'LOCAL_STOCK_UNAVAILABLE');

  // Multi-item cart atomicity: SKU 4 has stock on a, SKU 2 is depleted on a -> neither decrements!
  const sku4Before = Number(sqlSingle(ctx, 'pg-a-j', 'SELECT stock FROM products WHERE id = 4'));
  const atomicCartFail = await api('POST', '/api/flashsale/checkout', {
    cookie: sessions[3].cookie,
    headers: { 'idempotency-key': randomUUID() },
    body: { user_id: 3, payment_method: 'QRIS', items: [{ product_id: 4, quantity: 1 }, { product_id: 2, quantity: 1 }] },
  });
  assert.equal(atomicCartFail.status, 409);
  assert.equal(atomicCartFail.body.code, 'LOCAL_STOCK_UNAVAILABLE');
  const sku4After = Number(sqlSingle(ctx, 'pg-a-j', 'SELECT stock FROM products WHERE id = 4'));
  assert.equal(sku4After, sku4Before, 'Multi-item cart failure must not partially decrement SKU 4');

  // 1-unit global race on SKU 6 (1 unit left on sessions[2].ownerShard, 0 on all other shards) across 10 parallel requests
  const raceShard = sessions[2].ownerShard;
  for (const sid of ['a', 'b', 'c']) {
    const sInfo = manifest.shards[sid];
    const pSvc = `pg-${sid}-${sInfo.primarySite === 'site-j' ? 'j' : 's'}`;
    sqlExec(ctx, pSvc, `UPDATE products SET stock = ${sid === raceShard ? 1 : 0} WHERE id = 6;`);
  }
  const curM = JSON.parse(fs.readFileSync(ctx.manifestPath, 'utf8'));
  const savedSupply6 = curM.catalogSupply['6'];
  const totalSold6 = Number(sqlSingle(ctx, 'pg-a-j', 'SELECT COALESCE(sum(quantity),0) FROM order_items WHERE product_id = 6'))
    + Number(sqlSingle(ctx, 'pg-b-s', 'SELECT COALESCE(sum(quantity),0) FROM order_items WHERE product_id = 6'))
    + Number(sqlSingle(ctx, 'pg-c-j', 'SELECT COALESCE(sum(quantity),0) FROM order_items WHERE product_id = 6'));
  curM.catalogSupply['6'] = totalSold6 + 1;
  curM.generation += 1;
  fs.writeFileSync(ctx.manifestPath, JSON.stringify(curM, null, 2));
  await api('POST', '/_site/site-j/api/admin/reload-manifest');
  await api('POST', '/_site/site-s/api/admin/reload-manifest');

  const raceResponses = await Promise.all(
    Array.from({ length: 10 }, (_, idx) => {
      // Mix of buyers on shard c (user 2) + shard b (user 1) + shard a (user 3)
      const uid = idx < 6 ? 2 : idx < 8 ? 1 : 3;
      return api('POST', '/api/flashsale/checkout', {
        cookie: sessions[uid].cookie,
        headers: { 'idempotency-key': randomUUID() },
        body: { user_id: uid, payment_method: 'QRIS', items: [{ product_id: 6, quantity: 1 }] },
      });
    }),
  );
  const raceWinners = raceResponses.filter((r) => r.status === 201);
  const raceSoldOut = raceResponses.filter((r) => r.status === 409 && r.body?.code === 'SOLD_OUT');
  const raceLocalUnavail = raceResponses.filter((r) => r.status === 409 && r.body?.code === 'LOCAL_STOCK_UNAVAILABLE');
  assert.equal(raceWinners.length, 1, `Expected 1 race winner, got ${JSON.stringify(raceResponses.map((r) => [r.status, r.body]))}`);
  assert.equal(raceSoldOut.length + raceLocalUnavail.length, 9);
  assert.ok(raceSoldOut.length >= 5, 'Contenders after sole global unit sold must receive SOLD_OUT');

  // Verify audit invariants AFTER chaos/race tests
  const raceAudit = await api('GET', '/api/stats');
  assert.equal(raceAudit.status, 200);
  assert.equal(raceAudit.body.ok, true, `Audit failed after race: ${JSON.stringify(raceAudit.body)}`);
  assert.equal(raceAudit.body.negative_stock, 0);
  assert.equal(raceAudit.body.stock_mismatches, 0);
  assert.equal(raceAudit.body.duplicate_keys, 0);
  assert.equal(raceAudit.body.duplicate_order_ids, 0);
  assert.equal(raceAudit.body.duplicate_receipt_ids, 0);
  assert.equal(raceAudit.body.invalid_orders, 0);
  assert.equal(raceAudit.body.quota_violations, 0);
  assert.equal(raceAudit.body.ownership_violations, 0);
  assert.equal(raceAudit.body.transfer_violations, 0);

  // Restore clean canonical catalogSupply & reset flashsale seed cleanly for C5/C6
  manifest.catalogSupply['6'] = savedSupply6;
  manifest.generation += 1;
  fs.writeFileSync(ctx.manifestPath, JSON.stringify(manifest, null, 2));
  await cleanTransactions(ctx, manifest);
  for (const site of ['site-j', 'site-s']) {
    await api('POST', `/_site/${site}/api/admin/reload-manifest`);
  }
  const cleanAudit = await api('GET', '/api/stats');
  assert.equal(cleanAudit.body.ok, true);
  assert.equal(cleanAudit.body.orders, 0);

  const summary = {
    ok: true,
    timestamp: new Date().toISOString(),
    project: ctx.project,
    usersLoggedIn: Object.keys(sessions).length,
    retryConcurrency: { created: createdCount, duplicates: dupCount, orderId: canonicalOrder.id, receiptId: canonicalOrder.receipt_id },
    crossBuyerIdempotencyConflict: { diffPayloadStatus: diffPayloadRes.status, crossBuyerCrossShardStatus: crossBuyerReuse.status, crossBuyerSameShardStatus: crossBuyerSameKeyReuse.status },
    quotaCheck: { limitedSkuId: limitedSku.id, maxPerUser: limitedSku.max_per_user, overQuotaStatus: overQuotaRes.status, code: overQuotaRes.body.code },
    localStockUnavailable: { movedUnits: moveUnits, status: localShortageRes.status, code: localShortageRes.body.code, atomicCartPreservedSku4: sku4Before === sku4After },
    lastUnitRace: { totalAttempts: 10, winners: raceWinners.length, soldOut: raceSoldOut.length, localUnavailBeforeCommit: raceLocalUnavail.length },
    postRaceAudit: raceAudit.body,
    postResetAudit: cleanAudit.body,
  };

  fs.writeFileSync(path.join(outDir, 'c4-verification.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
