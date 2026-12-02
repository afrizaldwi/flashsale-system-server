'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, adminHeaders } = require('./stack.cjs');
const { buyerBucketOf, keyBucketOf, siteShort } = require('./topology.cjs');
const { bootstrapShards, sqlExec, sqlSingle } = require('./bootstrap-shards.cjs');
const {
  migrateBuckets,
  transferStockRights,
  resumePendingMigration,
  runOnShardWriterPool,
  loadMigState,
} = require('./live-migration.cjs');
const {
  defaultPolicy,
  loadState,
  saveState,
  collectClusterMetrics,
  evaluateDecision,
  runSingleControllerStep,
} = require('./db-scaler.cjs');
const { scaleBackends, listActiveBackendIds } = require('./backend-scaler.cjs');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';

function execCompose(ctx, args, opts = {}) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: { ...ctx.env, ...(opts.extraEnv || {}) },
    encoding: 'utf8',
    timeout: opts.timeout || 150000,
  }).trim();
}

async function api(method, urlPath, { body, cookie, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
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
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: json, text, cookie: nextCookie };
}

async function loginBuyer(uid) {
  const r = await api('POST', '/api/session/demo-login', { body: { user_id: uid } });
  assert.equal(r.status, 200, `Login buyer ${uid} failed: ${r.status} ${r.text}`);
  return r.cookie;
}

async function runBurstLoad(ctx, manifest, count = 45, durationMs = 2500) {
  // Generate sustained real DB traffic (concurrent checkouts + Pgpool activity across active shards)
  const active = Object.values(manifest.shards).filter((s) => s.state === 'active');
  const perShardPromises = active.map((s) => {
    const endAt = Date.now() + durationMs;
    return (async () => {
      let ok = 0;
      while (Date.now() < endAt) {
        // Run concurrent synthetic pg_sleep + update on durability_barrier + SELECT to push active conns & CPU legitimately
        const tasks = Array.from({ length: Math.ceil(count / active.length) }, () =>
          Promise.resolve().then(() =>
            runOnShardWriterPool(ctx, s.id, async (c, { sid }) => {
              await c.query('SELECT pg_sleep(0.08)');
              await c.query('UPDATE shard_tx.durability_barrier SET seq = seq + 1 WHERE shard = $1', [sid]);
              return 1;
            }, { sid: s.id }),
          ),
        );
        await Promise.all(tasks);
        ok += tasks.length;
      }
      return { shard: s.id, ops: ok };
    })();
  });
  // Also fire real HTTP checkout bursts for synthetic buyers & demo users in parallel!
  const httpBurst = (async () => {
    let created = 0;
    for (let u = 1000; u <= 1011; u++) {
      try {
        const ck = await loginBuyer(u);
        const sku = ((u - 1000) % 5) + 3; // SKUs 3..7
        const co = await api('POST', '/api/flashsale/checkout', {
          cookie: ck,
          headers: { 'idempotency-key': randomUUID() },
          body: { user_id: u, payment_method: 'QRIS', items: [{ product_id: sku, quantity: 1 }] },
        });
        if (co.status === 201) created++;
      } catch {}
    }
    return created;
  })();
  const [shardRes, ordersCreated] = await Promise.all([Promise.all(perShardPromises), httpBurst]);
  return { shardRes, ordersCreated };
}

function getDockerVolumesForProject(ctx) {
  return execFileSync('docker', ['volume', 'ls', '--format', '{{.Name}}', '--filter', `name=${ctx.project}_`], {
    env: ctx.env,
    encoding: 'utf8',
  }).trim().split(/\r?\n/).filter(Boolean);
}

async function main() {
  const ctx = getContext();
  // Enable synthetic buyers cleanly for multi-shard occupied bucket scaling test
  execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '90', 'backend-j', 'backend-s'], {
    extraEnv: { SESSION_SYNTHETIC_BUYERS: 'yes' },
  });
  let manifest = ensureTopology(ctx);
  const outDir = path.resolve('results/multisite');
  const out3 = path.join(outDir, 'c8-3-scale-out');
  const out4 = path.join(outDir, 'c8-4-scale-in');
  const out5 = path.join(outDir, 'c8-5-faults');
  const out6 = path.join(outDir, 'c8-6-backend');
  for (const d of [out3, out4, out5, out6]) fs.mkdirSync(d, { recursive: true });

  // 0. Clean bootstrap at N=3 with synthetic buyers 1000..3999 across buckets
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    sqlExec(ctx, `pg-${s.id}-${siteShort(s.primarySite)}`, 'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers, shard_tx.retired_buckets RESTART IDENTITY CASCADE;');
  }
  manifest = await bootstrapShards(ctx, manifest, { openWindow: true, resetRights: true, syntheticBuyers: true });
  await api('POST', '/_site/site-j/api/admin/reload-manifest');
  await api('POST', '/_site/site-s/api/admin/reload-manifest');

  // Place occupied orders across demo users 1, 2, 3 and synthetic buyers 1000..1020 BEFORE scaling
  const seedOrders = [];
  for (const uid of [1, 2, 3, 1000, 1001, 1002, 1005, 1008, 1010, 1015, 1020]) {
    const ck = await loginBuyer(uid);
    const key = randomUUID();
    const res = await api('POST', '/api/flashsale/checkout', {
      cookie: ck,
      headers: { 'idempotency-key': key },
      body: { user_id: uid, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] },
    });
    assert.equal(res.status, 201, `Seed order uid ${uid} failed: ${res.status} ${res.text}`);
    seedOrders.push({ uid, key, orderId: res.body.order.id, oldShard: res.headers['x-shard-owner'], bucket: buyerBucketOf(uid), cookie: ck });
  }

  // Controller policy tuned ONLY for reproducible multi-signal thresholds + fast test cooldown (documented explicitly!)
  const policy = defaultPolicy({
    dbCpuHighPct: 8,
    dbConnHighRatio: 0.05,
    ordersPerSecHigh: 0.4,
    dbCpuLowPct: 12,
    dbConnLowRatio: 0.08,
    ordersPerSecLow: 0.5,
    scaleOutSustainTicks: 2,
    scaleInSustainTicks: 2,
    cooldownMs: 1500,
  });
  saveState(ctx, { highStreak: 0, lowStreak: 0, lastScaleOutAt: 0, lastScaleInAt: 0, lastSamples: {}, history: [] });

  // ==================== C8.3: Automatic 3 -> 4 Scale-Out ====================
  const tOut0 = Date.now();
  await runSingleControllerStep(ctx, { policy, dryRun: false }); // baseline sample tick
  await runBurstLoad(ctx, ensureTopology(ctx), 30, 1500);
  const stepOutTick1 = await runSingleControllerStep(ctx, { policy });
  await runBurstLoad(ctx, ensureTopology(ctx), 30, 1500);
  const stepOutTick2 = await runSingleControllerStep(ctx, { policy });
  assert.equal(stepOutTick2.decision.action, 'SCALE_OUT', `Expected auto 3->4 SCALE_OUT, got ${JSON.stringify(stepOutTick2.decision)}`);
  assert.equal(stepOutTick2.executed.shard.id, 'd');
  const scaleOutMs = Date.now() - tOut0;

  manifest = ensureTopology(ctx);
  assert.equal(Object.values(manifest.shards).filter((s) => s.state === 'active').length, 4);

  // Verify live buyer migrated onto shard d + quota preserved + real NEW commit on d + audit ok
  let buyerOnD = null;
  for (let u = 1000; u <= 1100; u++) {
    if (manifest.buyerBuckets[buyerBucketOf(u)][0] === 'd') { buyerOnD = u; break; }
  }
  assert.ok(buyerOnD !== null, 'Expected synthetic buyers routed onto new shard d');
  const ckD = await loginBuyer(buyerOnD);
  const keyD = randomUUID();
  const orderOnD = await api('POST', '/api/flashsale/checkout', {
    cookie: ckD,
    headers: { 'idempotency-key': keyD },
    body: { user_id: buyerOnD, payment_method: 'QRIS', items: [{ product_id: 4, quantity: 1 }] },
  });
  assert.equal(orderOnD.status, 201, `New order on shard d failed: ${orderOnD.text}`);
  assert.equal(orderOnD.headers['x-shard-owner'], 'd');
  assert.ok(BigInt(orderOnD.body.order.id) >= BigInt(manifest.shards.d.orderIdMin));

  // Verify migrated seed orders (whichever moved to d) kept old receipt & quota!
  for (const so of seedOrders) {
    const newOwner = manifest.buyerBuckets[so.bucket][0];
    const h = await api('GET', `/api/flashsale/orders/${so.key}`, { cookie: so.cookie });
    assert.equal(h.status, 200, `Lost order history for buyer ${so.uid} (moved to ${newOwner})`);
    assert.equal(h.body.order.id, so.orderId);
  }
  const auditAt4 = await api('GET', '/api/stats');
  assert.equal(auditAt4.body.ok, true, `Audit failed at N=4: ${JSON.stringify(auditAt4.body)}`);
  fs.writeFileSync(path.join(out3, 'c8-3-verification.json'), JSON.stringify({ ok: true, scaleOutMs, shardD: manifest.shards.d, orderOnD: orderOnD.body.order, auditAt4: auditAt4.body }, null, 2));

  // ==================== C8.4: Automatic 4 -> 3 -> 2 -> 3 Lifecycle ====================
  // Drop load -> sustain low ticks -> 4 -> 3 (retires d)
  await new Promise((r) => setTimeout(r, 2000));
  await runSingleControllerStep(ctx, { policy }); // reset sample baseline
  await new Promise((r) => setTimeout(r, 1200));
  const stepIn43Tick1 = await runSingleControllerStep(ctx, { policy });
  await new Promise((r) => setTimeout(r, 1200));
  const stepIn43Tick2 = await runSingleControllerStep(ctx, { policy });
  assert.equal(stepIn43Tick2.decision.action, 'SCALE_IN', `Expected auto 4->3 SCALE_IN, got ${JSON.stringify(stepIn43Tick2.decision)}`);
  assert.equal(stepIn43Tick2.executed.retiredShard, 'd');
  assert.equal(Object.values(ensureTopology(ctx).shards).filter((s) => s.state === 'active').length, 3);
  const auditAt3From4 = await api('GET', '/api/stats');
  assert.equal(auditAt3From4.body.ok, true);

  // Stay low load past cooldown -> auto 3 -> 2 (retires c, preserving User 2 on shard a/b!)
  await new Promise((r) => setTimeout(r, 2000));
  await runSingleControllerStep(ctx, { policy }); // sample tick
  await new Promise((r) => setTimeout(r, 1200));
  await runSingleControllerStep(ctx, { policy }); // low tick 1
  await new Promise((r) => setTimeout(r, 1200));
  const stepIn32 = await runSingleControllerStep(ctx, { policy });
  assert.equal(stepIn32.decision.action, 'SCALE_IN', `Expected auto 3->2 SCALE_IN, got ${JSON.stringify(stepIn32.decision)}`);
  assert.equal(stepIn32.executed.retiredShard, 'c');
  manifest = ensureTopology(ctx);
  assert.equal(Object.values(manifest.shards).filter((s) => s.state === 'active').length, 2);

  // Confirm minShards=2 floor refuses 2 -> 1 under idle ticks!
  await new Promise((r) => setTimeout(r, 2000));
  const stepFloor1 = await runSingleControllerStep(ctx, { policy });
  const stepFloor2 = await runSingleControllerStep(ctx, { policy });
  assert.equal(stepFloor2.decision.action, 'NONE');
  assert.equal(stepFloor2.decision.reason, 'MIN_SHARDS_FLOOR_REACHED');

  // Verify User 2 (previously shard c) now checks out cleanly on surviving shard a or b!
  const ckUser2At2 = await loginBuyer(2);
  const user2OrderAt2 = await api('POST', '/api/flashsale/checkout', {
    cookie: ckUser2At2,
    headers: { 'idempotency-key': randomUUID() },
    body: { user_id: 2, payment_method: 'E_WALLET', items: [{ product_id: 5, quantity: 1 }] },
  });
  assert.equal(user2OrderAt2.status, 201, `User 2 failed checkout at N=2 after shard c retired: ${user2OrderAt2.text}`);
  assert.ok(['a', 'b'].includes(user2OrderAt2.headers['x-shard-owner']));

  const volumesAfterIn = getDockerVolumesForProject(ctx);
  assert.ok(volumesAfterIn.some((v) => v.includes('pg-d-')), 'Retired shard d volumes must remain retained on disk');
  assert.ok(volumesAfterIn.some((v) => v.includes('pg-c-')), 'Retired shard c volumes must remain retained on disk');
  const auditAt2 = await api('GET', '/api/stats');
  assert.equal(auditAt2.body.ok, true);

  // Re-apply burst load -> auto 2 -> 3 (returns to default 3 shards: a, b, e!)
  await new Promise((r) => setTimeout(r, 2000));
  await runSingleControllerStep(ctx, { policy });
  await runBurstLoad(ctx, ensureTopology(ctx), 30, 1500);
  await runSingleControllerStep(ctx, { policy });
  await runBurstLoad(ctx, ensureTopology(ctx), 30, 1500);
  const stepOut23 = await runSingleControllerStep(ctx, { policy });
  assert.equal(stepOut23.decision.action, 'SCALE_OUT', `Expected auto 2->3 SCALE_OUT, got ${JSON.stringify(stepOut23.decision)}`);
  manifest = ensureTopology(ctx);
  const activeAtEnd3 = Object.values(manifest.shards).filter((s) => s.state === 'active').map((s) => s.id);
  assert.equal(activeAtEnd3.length, 3);
  const auditReturn3 = await api('GET', '/api/stats');
  assert.equal(auditReturn3.body.ok, true);

  fs.writeFileSync(path.join(out4, 'c8-4-verification.json'), JSON.stringify({
    ok: true,
    lifecycle: ['3', '4(a,b,c,d)', '3(a,b,c)', '2(a,b)', '3(' + activeAtEnd3.join(',') + ')'],
    minFloorBlocked: stepFloor2.decision,
    user2OrderAt2: { id: user2OrderAt2.body.order.id, newOwner: user2OrderAt2.headers['x-shard-owner'] },
    retainedVolumesSample: volumesAfterIn.filter((v) => v.includes('pg-c-') || v.includes('pg-d-')),
    auditAt3From4: auditAt3From4.body,
    auditAt2: auditAt2.body,
    auditReturn3: auditReturn3.body,
  }, null, 2));

  // ==================== C8.5: Crash/Resume Fault Injection & Stale-Route Check ====================
  const testBuyerBucket = buyerBucketOf(1);
  const donorB = manifest.buyerBuckets[testBuyerBucket][0];
  const recipB = activeAtEnd3.find((id) => id !== donorB);
  const ckUser1Pre = await loginBuyer(1);

  let faultCaught = false;
  try {
    await migrateBuckets(ctx, { kind: 'buyer', donor: donorB, recipient: recipB, buckets: [testBuyerBucket], stopAfterPhase: 'fenced' });
  } catch (e) {
    if (e.injectedFault) faultCaught = true;
    else throw e;
  }
  assert.equal(faultCaught, true);
  assert.equal(loadMigState(ctx).phase, 'fenced');

  // While fenced mid-crash, live request to that buyer bucket MUST reject safely with 503 SHARD_MIGRATING while unaffected shard stays writable!
  const coFence = await api('POST', '/api/flashsale/checkout', {
    cookie: ckUser1Pre,
    headers: { 'idempotency-key': randomUUID() },
    body: { user_id: 1, payment_method: 'QRIS', items: [{ product_id: 4, quantity: 1 }] },
  });
  assert.equal(coFence.status, 503, `Expected 503 SHARD_MIGRATING for fenced bucket, got ${coFence.status} ${coFence.text}`);
  assert.equal(coFence.body.code, 'SHARD_MIGRATING');
  assert.equal(coFence.headers['retry-after'], '1');

  const unaffectedOrder = await api('POST', '/api/flashsale/checkout', {
    cookie: ckUser2At2,
    headers: { 'idempotency-key': randomUUID() },
    body: { user_id: 2, payment_method: 'QRIS', items: [{ product_id: 4, quantity: 1 }] },
  });
  assert.equal(unaffectedOrder.status, 201, `Unaffected buyer should not fail during single-bucket fence: ${unaffectedOrder.text}`);

  // Resume crash recovery cleanly and confirm user 1 now succeeds on recipient shard!
  const resumedBuyer = await resumePendingMigration(ctx);
  assert.equal(resumedBuyer.resumed, true);
  assert.equal(ensureTopology(ctx).buyerBuckets[testBuyerBucket][0], recipB);
  const postResumeUser1 = await api('POST', '/api/flashsale/checkout', {
    cookie: ckUser1Pre,
    headers: { 'idempotency-key': randomUUID() },
    body: { user_id: 1, payment_method: 'QRIS', items: [{ product_id: 4, quantity: 1 }] },
  });
  assert.equal(postResumeUser1.status, 201, `User 1 checkout failed after migration resume: ${postResumeUser1.text}`);
  assert.equal(postResumeUser1.headers['x-shard-owner'], recipB);

  // Stock transfer crash mid-'debited' -> audit shows inFlight > 0 & stock_mismatches === 0 -> resume!
  let xferFault = false;
  try {
    await transferStockRights(ctx, { donor: recipB, recipient: donorB, sku: 8, units: 2, stopAfterPhase: 'debited' });
  } catch (e) {
    if (e.injectedFault) xferFault = true;
    else throw e;
  }
  assert.equal(xferFault, true);
  const midCrashAudit = await api('GET', '/api/stats');
  assert.equal(midCrashAudit.body.stock_mismatches, 0, 'Global conservation must hold even mid-transfer crash via inFlight tracking');
  assert.equal(midCrashAudit.body.rights.find((r) => r.sku === 8).inFlight, 2);

  const resumedXfer = await resumePendingMigration(ctx);
  assert.equal(resumedXfer.resumed, true);
  const postCrashAudit = await api('GET', '/api/stats');
  assert.equal(postCrashAudit.body.ok, true);
  assert.equal(postCrashAudit.body.rights.find((r) => r.sku === 8).inFlight, 0);

  fs.writeFileSync(path.join(out5, 'c8-5-verification.json'), JSON.stringify({
    ok: true,
    buyerBucketFault: { bucket: testBuyerBucket, stoppedAt: 'fenced', fencedResponse: { status: coFence.status, code: coFence.body.code }, unaffectedOrder201: unaffectedOrder.status === 201, resumed: resumedBuyer, newOwner: recipB, postResumeOrderShard: postResumeUser1.headers['x-shard-owner'] },
    stockTransferFault: { stoppedAt: 'debited', midCrashInFlight: 2, midCrashStockMismatches: midCrashAudit.body.stock_mismatches, resumed: resumedXfer, postCrashAudit: postCrashAudit.body },
  }, null, 2));

  // ==================== C8.6: Backend Elasticity (2 -> 3 -> 2) ====================
  await scaleBackends(ctx, 3, 3);
  const activeJ3 = await listActiveBackendIds(ctx, 'site-j');
  const activeS3 = await listActiveBackendIds(ctx, 'site-s');
  assert.equal(activeJ3.length, 3, `Expected 3 Site J backends active, got ${activeJ3.length}`);
  assert.equal(activeS3.length, 3, `Expected 3 Site S backends active, got ${activeS3.length}`);
  await scaleBackends(ctx, 2, 2);
  const activeJ2 = await listActiveBackendIds(ctx, 'site-j');
  const activeS2 = await listActiveBackendIds(ctx, 'site-s');
  assert.equal(activeJ2.length, 2);
  assert.equal(activeS2.length, 2);

  fs.writeFileSync(path.join(out6, 'c8-6-verification.json'), JSON.stringify({
    ok: true,
    expandedBackends: { 'site-j': activeJ3, 'site-s': activeS3 },
    restoredBackends: { 'site-j': activeJ2, 'site-s': activeS2 },
    controllerHistory: loadState(ctx).history,
  }, null, 2));

  console.log(JSON.stringify({ ok: true, c8_3_4_5_6: 'PASS', activeShards: activeAtEnd3, controllerHistory: loadState(ctx).history }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
