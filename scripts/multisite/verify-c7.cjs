'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, adminHeaders } = require('./stack.cjs');
const { siteShort } = require('./topology.cjs');
const { bootstrapShards, sqlExec, sqlSingle } = require('./bootstrap-shards.cjs');
const { failoverSite, recoverSite, showPoolNodes, syncPgpoolAfterTopologyChange } = require('./ha-coordinator.cjs');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';

function execCompose(ctx, args, opts = {}) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: { ...ctx.env, ...(opts.extraEnv || {}) },
    encoding: 'utf8',
    timeout: opts.timeout || 120000,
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

async function loginAll() {
  const out = {};
  for (const uid of [1, 2, 3]) {
    const res = await api('POST', '/api/session/demo-login', { body: { user_id: uid } });
    assert.equal(res.status, 200, `Login user ${uid} failed: ${res.status} ${res.text}`);
    out[uid] = res.cookie;
  }
  return out;
}

async function placeOrder(cookie, uid, skuId, viaSitePrefix = '') {
  const key = randomUUID();
  const res = await api('POST', `${viaSitePrefix}/api/flashsale/checkout`, {
    cookie,
    headers: { 'idempotency-key': key },
    body: { user_id: uid, payment_method: 'QRIS', items: [{ product_id: skuId, quantity: 1 }] },
  });
  return { key, ...res };
}

async function main() {
  const ctx = getContext();
  let manifest = ensureTopology(ctx);
  const outDir = path.resolve('results/multisite/c7-ha');
  fs.mkdirSync(outDir, { recursive: true });

  // 0. Ensure clean open baseline in PROTECTED mode
  execCompose(ctx, ['up', '-d', '--no-build']);
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    await syncPgpoolAfterTopologyChange(ctx, `pool-${s.id}-j`, `pg-${s.id}-${siteShort(s.primarySite)}`, `pg-${s.id}-${siteShort(s.standbySite)}`);
    await syncPgpoolAfterTopologyChange(ctx, `pool-${s.id}-s`, `pg-${s.id}-${siteShort(s.primarySite)}`, `pg-${s.id}-${siteShort(s.standbySite)}`);
  }
  execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '90']);
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    sqlExec(ctx, `pg-${s.id}-${siteShort(s.primarySite)}`, 'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers RESTART IDENTITY CASCADE;');
  }
  manifest = await bootstrapShards(ctx, manifest, { openWindow: true, resetRights: true });
  await api('POST', '/_site/site-j/api/admin/reload-manifest');
  await api('POST', '/_site/site-s/api/admin/reload-manifest');

  const cookies = await loginAll();
  const preJOrders = [
    await placeOrder(cookies[1], 1, 3), // shard b
    await placeOrder(cookies[2], 2, 3), // shard c
    await placeOrder(cookies[3], 3, 3), // shard a
  ];
  for (const o of preJOrders) assert.equal(o.status, 201);

  // 1. Simulate full Site J site outage & execute fencing + failover to Site S
  const tJFail0 = Date.now();
  const jFailover = await failoverSite(ctx, 'site-j');
  const jFailoverMs = Date.now() - tJFail0;

  // Verify stale fenced primary REFUSES to start writable (.fenced -> exit 78)
  let fencedRefusalExit = null;
  let fencedRefusalMsg = '';
  try {
    execCompose(ctx, ['run', '--rm', '--no-deps', 'pg-a-j']);
  } catch (err) {
    fencedRefusalExit = err.status;
    fencedRefusalMsg = String(err.stderr || err.stdout || err.message);
  }
  assert.equal(fencedRefusalExit, 78, `Expected exit 78 fencing refusal on pg-a-j, got ${fencedRefusalExit}: ${fencedRefusalMsg}`);
  assert.match(fencedRefusalMsg, /FENCING REFUSAL/);

  // Verify Sentinel failover in Site S + all 3 shards writable in DEGRADED mode via Site S & global router!
  await new Promise((r) => setTimeout(r, 4500)); // allow 3-Sentinel (2/3: s+r) quorum election if just stopped
  const survRdyS = await api('GET', '/_site/site-s/api/session/ready');
  assert.equal(survRdyS.status, 200, `Session not ready on Site S during Site J outage: ${survRdyS.text}`);

  const degradedCookies = await loginAll();
  const duringJOrders = [
    await placeOrder(degradedCookies[1], 1, 4, '/_site/site-s'), // healthy shard b in DEGRADED mode
    await placeOrder(degradedCookies[2], 2, 4, '/_site/site-s'), // promoted shard c on pg-c-s
    await placeOrder(degradedCookies[3], 3, 4),                    // promoted shard a via global router `/`
  ];
  for (const o of duringJOrders) {
    assert.equal(o.status, 201, `Checkout failed during Site J outage: ${o.status} ${o.text}`);
    assert.equal(o.headers['x-durability-mode'], 'DEGRADED');
    assert.equal(o.headers['x-site-id'], 'site-s');
  }

  // Verify Site J cannot accept traffic while down
  const deadJProbe = await api('GET', '/_site/site-j/api/health');
  assert.ok(deadJProbe.status >= 500, `Expected dead Site J ingress failure, got ${deadJProbe.status}`);

  // 2. Recover Site J (rejoin via pg_rewind -> REPROTECTING -> PROTECTED -> home switchover)
  const tJRec0 = Date.now();
  const jRecover = await recoverSite(ctx, 'site-j', { restoreHome: true });
  const jRecoverMs = Date.now() - tJRec0;

  // Allow Sentinels & Nginx fail_timeout=3s to notice recovered Site J & check post-failback PROTECTED orders
  await new Promise((r) => setTimeout(r, 4000));
  const postJCookies = await loginAll();
  const postJOrders = [
    await placeOrder(postJCookies[1], 1, 5, '/_site/site-j'),
    await placeOrder(postJCookies[3], 3, 5, '/_site/site-j'),
  ];
  for (const o of postJOrders) {
    assert.equal(o.status, 201, `Post-recovery checkout failed: ${o.status} ${o.text}`);
    assert.equal(o.headers['x-durability-mode'], 'PROTECTED');
  }

  // Verify pre-outage + during-outage orders are still durably visible in Site S & Site J!
  const histUser3 = await api('GET', '/api/flashsale/orders', { cookie: postJCookies[3] });
  assert.equal(histUser3.status, 200);
  const histIds3 = new Set(histUser3.body.map((o) => o.id));
  assert.ok(histIds3.has(preJOrders[2].body.order.id), 'Pre-failover order missing on shard a');
  assert.ok(histIds3.has(duringJOrders[2].body.order.id), 'Mid-failover order missing on shard a');
  assert.ok(histIds3.has(postJOrders[1].body.order.id), 'Post-failback order missing on shard a');

  // 3. Simulate full Site S site outage & failover to Site J
  const tSFail0 = Date.now();
  const sFailover = await failoverSite(ctx, 'site-s');
  const sFailoverMs = Date.now() - tSFail0;

  const survRdyJ = await api('GET', '/_site/site-j/api/session/ready');
  assert.equal(survRdyJ.status, 200);
  const degradedJCookies = await loginAll();
  const duringSOrders = [
    await placeOrder(degradedJCookies[1], 1, 7, '/_site/site-j'), // promoted shard b on pg-b-j
    await placeOrder(degradedJCookies[2], 2, 7, '/_site/site-j'), // degraded shard c on pg-c-j
    await placeOrder(degradedJCookies[3], 3, 7),                   // global `/` routed to site-j
  ];
  for (const o of duringSOrders) {
    assert.equal(o.status, 201, `Checkout failed during Site S outage: ${o.status} ${o.text}`);
    assert.equal(o.headers['x-durability-mode'], 'DEGRADED');
    assert.equal(o.headers['x-site-id'], 'site-j');
  }

  // 4. Recover Site S & restore full PROTECTED symmetric cluster
  const tSRec0 = Date.now();
  const sRecover = await recoverSite(ctx, 'site-s', { restoreHome: true });
  const sRecoverMs = Date.now() - tSRec0;

  // Verify all 6 Pgpools UP & sync replication restored on A/B/C
  const poolSummary = {};
  for (const shard of ['a', 'b', 'c']) {
    for (const s of ['j', 's']) {
      const nodes = showPoolNodes(ctx, `pool-${shard}-${s}`);
      assert.equal(nodes.filter((n) => n.status === 'up').length, 2, `Pool pool-${shard}-${s} not 2/2 UP: ${JSON.stringify(nodes)}`);
      poolSummary[`pool-${shard}-${s}`] = nodes.map((n) => `${n.hostname}:${n.role}:${n.status}`);
    }
  }

  const finalStats = await api('GET', '/api/stats');
  assert.equal(finalStats.status, 200);
  assert.equal(finalStats.body.ok, true, `Final audit failed: ${JSON.stringify(finalStats.body)}`);
  assert.equal(finalStats.body.orders, 11);

  const journalPath = path.join(ctx.runtimeRoot, 'ha-journal.jsonl');
  const journalLines = fs.existsSync(journalPath) ? fs.readFileSync(journalPath, 'utf8').trim().split(/\r?\n/).length : 0;

  // Cleanly reset seed orders so stack remains crisp for C8
  for (const s of Object.values(ensureTopology(ctx).shards).filter((x) => x.state === 'active')) {
    sqlExec(ctx, `pg-${s.id}-${siteShort(s.primarySite)}`, 'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers RESTART IDENTITY CASCADE;');
  }
  await bootstrapShards(ctx, ensureTopology(ctx), { openWindow: true, resetRights: true });

  const summary = {
    ok: true,
    timestamp: new Date().toISOString(),
    project: ctx.project,
    siteJOutage: { failoverMs: jFailoverMs, fencedExitCode: fencedRefusalExit, failover: jFailover, ordersPlacedDegraded: duringJOrders.length },
    siteJRecovery: { recoverMs: jRecoverMs, recover: jRecover, ordersPlacedProtected: postJOrders.length, zeroOrderLossVerifiedOnShardA: true },
    siteSOutage: { failoverMs: sFailoverMs, failover: sFailover, ordersPlacedDegraded: duringSOrders.length },
    siteSRecovery: { recoverMs: sRecoverMs, recover: sRecover },
    pgpoolsPostRecovery: poolSummary,
    auditBeforeReset: finalStats.body,
    journalEntries: journalLines,
  };

  fs.writeFileSync(path.join(outDir, 'c7-verification.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
