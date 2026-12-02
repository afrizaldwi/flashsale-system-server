'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { getContext, ensureTopology, adminHeaders } = require('./stack.cjs');
const { siteShort, buyerBucketOf, keyBucketOf } = require('./topology.cjs');
const { bootstrapShards, sqlExec } = require('./bootstrap-shards.cjs');
const { migrateBuckets, resumePendingMigration, rebalanceSkewedStock, runOnShardWriterPool } = require('./live-migration.cjs');
const { failoverSite, recoverSite } = require('./ha-coordinator.cjs');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';

async function loginBuyer(userId) {
  const res = await fetch(`${BASE_URL}/api/session/demo-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId }),
  });
  assert.equal(res.status, 200, `Login failed for user ${userId}: ${res.status}`);
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  assert(cookie, 'Missing flash_demo cookie');
  return cookie;
}

async function postCheckout(cookie, key, body) {
  const res = await fetch(`${BASE_URL}/api/flashsale/checkout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
      Cookie: cookie,
    },
    body: JSON.stringify(body),
  });
  let json = {};
  try { json = await res.json(); } catch {}
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: json };
}

function findBuyerOnShard(manifest, shardId, skipIds = new Set()) {
  for (let id = 1000; id < 4000; id++) {
    if (skipIds.has(id)) continue;
    const b = buyerBucketOf(id);
    if (manifest.buyerBuckets[b]?.[0] === shardId) return id;
  }
  throw new Error('No buyer found on shard ' + shardId);
}

function findKeyOnShard(manifest, shardId) {
  for (let i = 0; i < 5000; i++) {
    const k = randomUUID();
    const b = keyBucketOf(k);
    if (manifest.keyBuckets[b]?.[0] === shardId) return { key: k, bucket: b };
  }
  throw new Error('No UUID found on shard ' + shardId);
}

async function main() {
  const ctx = getContext();
  let manifest = ensureTopology(ctx);

  // Clean reset with standard 940 rights & synthetic buyers
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    sqlExec(ctx, `pg-${s.id}-${siteShort(s.primarySite)}`, 'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers, shard_tx.retired_buckets RESTART IDENTITY CASCADE;');
  }
  const baseSupply = { 1: 200, 2: 50, 3: 300, 4: 120, 5: 90, 6: 40, 7: 80, 8: 60 };
  manifest = await bootstrapShards(ctx, manifest, { openWindow: true, resetRights: true, syntheticBuyers: true, allowResetWithOrders: true, supplyBySku: baseSupply });
  for (const site of ['site-j', 'site-s']) {
    for (let i = 0; i < 4; i++) {
      await fetch(`${BASE_URL}/_site/${site}/api/admin/reload-manifest`, { method: 'POST', headers: adminHeaders(ctx) }).catch(() => {});
    }
  }

  // ---- TEST 1: Demand-Aware Escrow Redistribution under skewed load ----
  // Drain SKU 2 (17 units allocated to shard 'a') via 17 shard-a buyers, verify 18th hits LOCAL_STOCK_UNAVAILABLE, rebalance from b/c -> a, retry SAME key & buyer -> 201 CREATED
  const usedA = new Set();
  for (let i = 0; i < 17; i++) {
    const uid = findBuyerOnShard(manifest, 'a', usedA);
    usedA.add(uid);
    const cookie = await loginBuyer(uid);
    const r = await postCheckout(cookie, randomUUID(), { user_id: uid, payment_method: 'QRIS', items: [{ product_id: 2, quantity: 1 }] });
    assert.equal(r.status, 201, `Expected 201 draining shard a SKU 2 #${i + 1}, got ${r.status} ${JSON.stringify(r.body)}`);
  }
  const uid18 = findBuyerOnShard(manifest, 'a', usedA);
  usedA.add(uid18);
  const cookie18 = await loginBuyer(uid18);
  const starvedKey = randomUUID();
  const payload18 = { user_id: uid18, payment_method: 'QRIS', items: [{ product_id: 2, quantity: 1 }] };
  const rShortage = await postCheckout(cookie18, starvedKey, payload18);
  assert.equal(rShortage.status, 409);
  assert.equal(rShortage.body.code, 'LOCAL_STOCK_UNAVAILABLE', `Expected LOCAL_STOCK_UNAVAILABLE on skewed shard a, got ${JSON.stringify(rShortage.body)}`);

  const rebRes = await rebalanceSkewedStock(ctx, { recipient: 'a', lowWatermark: 2, targetMinUnits: 10, minDonorSurplus: 5, skus: [2] });
  assert(rebRes.transfersCount >= 1, 'Expected at least 1 stock transfer to replenish skewed shard a');
  const rRecovered18 = await postCheckout(cookie18, starvedKey, payload18);
  assert.equal(rRecovered18.status, 201, `Retry after escrow rebalance must succeed (201), got ${rRecovered18.status} ${JSON.stringify(rRecovered18.body)}`);

  // ---- TEST 2A: Crash after keyShard reservation BEFORE buyerShard checkout ----
  const buyerB = findBuyerOnShard(manifest, 'b', usedA);
  const { key: crashKeyA, bucket: kbBucketA } = findKeyOnShard(manifest, 'c'); // cross-shard: key=c, buyer=b
  const crashBodyA = { user_id: buyerB, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] };
  const reqHashA = createHash('sha256').update(JSON.stringify(crashBodyA)).digest('hex');

  // Pre-seed keyShard 'c' directly (simulating crash right after reserveKeyExternal COMMIT before buyerShard TX starts)
  runOnShardWriterPool(ctx, 'c', async (c, args) => {
    await c.query(
      'INSERT INTO shard_tx.key_bindings (idempotency_key, key_bucket, buyer_id, request_hash) VALUES ($1::uuid, $2, $3, $4)',
      [args.key, args.bucket, args.buyer, args.hash],
    );
    return { ok: true };
  }, { key: crashKeyA, bucket: kbBucketA, buyer: buyerB, hash: reqHashA });

  // Conflicting payload or wrong user against pre-reserved key MUST fail 409
  const cookieOther = await loginBuyer(uid18);
  const rConflictUser = await postCheckout(cookieOther, crashKeyA, { user_id: uid18, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] });
  assert.equal(rConflictUser.status, 409);
  assert.equal(rConflictUser.body.code, 'IDEMPOTENCY_CONFLICT');

  const cookieB = await loginBuyer(buyerB);
  const rConflictBody = await postCheckout(cookieB, crashKeyA, { user_id: buyerB, payment_method: 'BANK_TRANSFER', items: [{ product_id: 3, quantity: 1 }] });
  assert.equal(rConflictBody.status, 409);
  assert.equal(rConflictBody.body.code, 'IDEMPOTENCY_CONFLICT');

  // Genuine retry with exact matching buyer + payload MUST NOT be stranded -> completes 201 CREATED
  const rRecoverPreBuyerCrash = await postCheckout(cookieB, crashKeyA, crashBodyA);
  assert.equal(rRecoverPreBuyerCrash.status, 201, `Pre-buyer-TX crash recovery must create order cleanly, got ${rRecoverPreBuyerCrash.status} ${JSON.stringify(rRecoverPreBuyerCrash.body)}`);

  // ---- TEST 2B: Crash after COMMIT before HTTP response -> same-key replay returns 200 DUPLICATE ----
  const rReplayCommitLoss = await postCheckout(cookieB, crashKeyA, crashBodyA);
  assert.equal(rReplayCommitLoss.status, 200);
  assert.equal(rReplayCommitLoss.body.code, 'DUPLICATE');
  assert.equal(rReplayCommitLoss.body.order.id, rRecoverPreBuyerCrash.body.order.id);
  assert.equal(rReplayCommitLoss.body.order.receipt_id, rRecoverPreBuyerCrash.body.order.receipt_id);

  // ---- TEST 2C: Cross-shard idempotency during bucket migration (fenced -> resume -> retry) ----
  const { key: migKey, bucket: migBucket } = findKeyOnShard(manifest, 'c');
  const buyerB2 = findBuyerOnShard(manifest, 'b', new Set([buyerB]));
  const cookieB2 = await loginBuyer(buyerB2);
  const migBody = { user_id: buyerB2, payment_method: 'E_WALLET', items: [{ product_id: 3, quantity: 1 }] };

  try {
    await migrateBuckets(ctx, { kind: 'key', donor: 'c', recipient: 'a', buckets: [migBucket], stopAfterPhase: 'fenced' });
    throw new Error('Expected injected fault at fenced');
  } catch (e) {
    if (!e.injectedFault) throw e;
  }

  const rDuringMig = await postCheckout(cookieB2, migKey, migBody);
  assert.equal(rDuringMig.status, 503);
  assert.equal(rDuringMig.body.code, 'SHARD_MIGRATING');

  const migResumed = await resumePendingMigration(ctx);
  assert.equal(migResumed.resumed, true);
  const rAfterMig = await postCheckout(cookieB2, migKey, migBody);
  assert.equal(rAfterMig.status, 201, `Post-migration retry failed: ${rAfterMig.status} ${JSON.stringify(rAfterMig.body)}`);
  assert.equal(rAfterMig.headers['x-key-shard'], 'a', 'Key bucket must now be served by recipient shard a');

  // ---- TEST 2D: Cross-shard checkout/retry across real site failover (Site J outage -> Site S DEGRADED -> failback) ----
  const failBuyerA = findBuyerOnShard(manifest, 'a', usedA); // owner a (Site J primary -> promotes to Site S)
  const { key: failKeyC } = findKeyOnShard(manifest, 'c'); // key c (Site J primary -> promotes to Site S)
  const failBody = { user_id: failBuyerA, payment_method: 'QRIS', items: [{ product_id: 4, quantity: 1 }] };
  const failRes = await failoverSite(ctx, 'site-j');
  assert.equal(failRes.ok, true);

  const cookieFailA = await loginBuyer(failBuyerA);
  const rDuringFailover = await postCheckout(cookieFailA, failKeyC, failBody);
  assert.equal(rDuringFailover.status, 201, `Cross-shard checkout during Site J outage on Site S failed: ${rDuringFailover.status} ${JSON.stringify(rDuringFailover.body)}`);

  const recRes = await recoverSite(ctx, 'site-j');
  assert.equal(recRes.ok, true);
  const rReplayAfterFailback = await postCheckout(cookieFailA, failKeyC, failBody);
  assert.equal(rReplayAfterFailback.status, 200);
  assert.equal(rReplayAfterFailback.body.code, 'DUPLICATE');
  assert.equal(rReplayAfterFailback.body.order.id, rDuringFailover.body.order.id);

  // Move keyBucket back c <- a cleanly so default manifest distribution stays tidy before R1
  await migrateBuckets(ctx, { kind: 'key', donor: 'a', recipient: 'c', buckets: [migBucket] });

  const finalAudit = await (await fetch(`${BASE_URL}/api/stats`)).json();
  assert.equal(finalAudit.ok, true, 'Final R2 audit must be ok: true');
  assert.equal(finalAudit.negative_stock, 0);
  assert.equal(finalAudit.stock_mismatches, 0);
  assert.equal(finalAudit.duplicate_keys, 0);
  assert.equal(finalAudit.ownership_violations, 0);
  assert.equal(finalAudit.transfer_violations, 0);

  const out = {
    ok: true,
    timestamp: new Date().toISOString(),
    demandAwareEscrowRebalance: {
      starvedShortageCode: rShortage.body.code,
      transfersExecuted: rebRes.transfers,
      retryAfterRebalanceStatus: rRecovered18.status,
      recoveredOrderId: rRecovered18.body.order.id,
    },
    crossShardCrashRecovery: {
      case2A_preBuyerCrash_wrongUserStatus: rConflictUser.status,
      case2A_preBuyerCrash_wrongPayloadStatus: rConflictBody.status,
      case2A_preBuyerCrash_validRetryStatus: rRecoverPreBuyerCrash.status,
      case2A_recoveredOrderId: rRecoverPreBuyerCrash.body.order.id,
      case2B_postCommitReplayStatus: rReplayCommitLoss.status,
      case2B_postCommitReplayIdMatch: rReplayCommitLoss.body.order.id === rRecoverPreBuyerCrash.body.order.id,
      case2C_midMigrationStatus: rDuringMig.status,
      case2C_midMigrationCode: rDuringMig.body.code,
      case2C_afterMigrationResumeStatus: rAfterMig.status,
      case2C_newKeyOwnerShard: rAfterMig.headers['x-key-shard'],
      case2D_degradedFailoverCheckoutStatus: rDuringFailover.status,
      case2D_afterRecoveryReplayStatus: rReplayAfterFailback.status,
      case2D_afterRecoveryIdMatch: rReplayAfterFailback.body.order.id === rDuringFailover.body.order.id,
    },
    finalAudit: {
      ok: finalAudit.ok,
      orders: finalAudit.orders,
      negative_stock: finalAudit.negative_stock,
      stock_mismatches: finalAudit.stock_mismatches,
      duplicate_keys: finalAudit.duplicate_keys,
      ownership_violations: finalAudit.ownership_violations,
      transfer_violations: finalAudit.transfer_violations,
    },
  };
  fs.mkdirSync(path.resolve('results/multisite/r2-opt'), { recursive: true });
  fs.writeFileSync('results/multisite/r2-opt/r2-verification.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
