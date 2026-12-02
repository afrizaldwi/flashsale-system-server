'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs } = require('./stack.cjs');
const { siteShort } = require('./topology.cjs');
const { sqlSingle } = require('./bootstrap-shards.cjs');
const { showPoolNodes } = require('./ha-coordinator.cjs');
const { loadState } = require('./db-scaler.cjs');
const { scaleBackends, listActiveBackendIds } = require('./backend-scaler.cjs');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';

function execCompose(ctx, args, opts = {}) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: { ...ctx.env, ...(opts.extraEnv || {}) },
    encoding: 'utf8',
    timeout: opts.timeout || 150000,
    input: opts.input,
  }).trim();
}

async function api(method, urlPath, { body, cookie, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
  if (cookie) opts.headers.cookie = cookie;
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

async function main() {
  process.env.SESSION_SYNTHETIC_BUYERS = 'yes';
  const ctx = getContext();
  const manifest = ensureTopology(ctx);
  const out6 = path.resolve('results/multisite/c8-6-backend');
  fs.mkdirSync(out6, { recursive: true });

  const activeShards = Object.values(manifest.shards).filter((s) => s.state === 'active').map((s) => s.id);
  const dynamicShard = activeShards.find((id) => id !== 'a' && id !== 'b') || activeShards[activeShards.length - 1];

  const poolJNodes = showPoolNodes(ctx, `pool-${dynamicShard}-j`);
  const poolSNodes = showPoolNodes(ctx, `pool-${dynamicShard}-s`);
  const readerRoutingScript = `
    const { Client } = require('pg');
    (async () => {
      const q = async (app) => {
        const c = new Client({ host: ${JSON.stringify(`pool-${dynamicShard}-j`)}, port: 5432, user: 'postgres', password: process.env.PG_PASS, database: 'flashsale_db', application_name: app });
        await c.connect();
        try {
          const ips = new Set();
          for (let i = 0; i < 6; i++) {
            const r = await c.query('SELECT id, inet_server_addr()::text AS ip FROM products ORDER BY id LIMIT 1');
            ips.add(r.rows[0].ip);
          }
          return [...ips];
        } finally { await c.end(); }
      };
      console.log(JSON.stringify({ writerIps: await q('teduh-writer'), catalogIps: await q('teduh-catalog') }));
    })().catch((e) => { console.error(e); process.exit(1); });
  `;
  const readerRouting = JSON.parse(execCompose(ctx, ['exec', '-T', '-e', 'PG_PASS', 'backend-j', 'node', '-'], {
    extraEnv: { PG_PASS: ctx.env.FLASH_PG_PASSWORD },
    input: readerRoutingScript,
  }));
  assert.ok(poolJNodes.every((n) => n.status === 'up'), `Expected all nodes up on pool-${dynamicShard}-j`);
  assert.ok(poolSNodes.every((n) => n.status === 'up'), `Expected all nodes up on pool-${dynamicShard}-s`);
  assert.ok(readerRouting.catalogIps.length >= 1 && readerRouting.writerIps.length >= 1);
  assert.notEqual(readerRouting.catalogIps[0], readerRouting.writerIps[0], `Expected reader routing to standby IP on dynamic shard ${dynamicShard}`);

  const runMatchedSample = async (label, startUid) => {
    const lats = [];
    let ok = 0;
    let err = 0;
    const t0 = Date.now();
    await Promise.all(Array.from({ length: 8 }, (_, w) => (async () => {
      for (let k = 0; k < 5; k++) {
        const uid = startUid + w * 5 + k;
        const sku = k % 2 === 0 ? 4 : 7;
        const req0 = performance.now();
        const ck = await loginBuyer(uid);
        const cat = await api('GET', '/api/products');
        const co = await api('POST', '/api/flashsale/checkout', {
          cookie: ck,
          headers: { 'idempotency-key': randomUUID() },
          body: { user_id: uid, payment_method: 'QRIS', items: [{ product_id: sku, quantity: 1 }] },
        });
        lats.push(performance.now() - req0);
        if (cat.status === 200 && co.status === 201) ok++;
        else err++;
      }
    })()));
    const elapsedMs = Date.now() - t0;
    lats.sort((a, b) => a - b);
    return {
      label,
      requests: lats.length,
      ok,
      err,
      elapsedMs,
      rps: Math.round((lats.length / (elapsedMs / 1000)) * 100) / 100,
      p95Ms: Math.round(lats[Math.floor(lats.length * 0.95)] * 100) / 100,
    };
  };

  const baselineRun2x2 = await runMatchedSample('backend-2x2', 1400);
  assert.equal(baselineRun2x2.ok, 40, `Expected 40/40 matched baseline requests ok: ${JSON.stringify(baselineRun2x2)}`);

  await scaleBackends(ctx, 3, 3);
  const activeJ3 = await listActiveBackendIds(ctx, 'site-j');
  const activeS3 = await listActiveBackendIds(ctx, 'site-s');
  assert.equal(activeJ3.length, 3, `Expected 3 Site J backends active, got ${activeJ3.length}`);
  assert.equal(activeS3.length, 3, `Expected 3 Site S backends active, got ${activeS3.length}`);

  const expandedRun3x3 = await runMatchedSample('backend-3x3', 1460);
  assert.equal(expandedRun3x3.ok, 40, `Expected 40/40 matched expanded requests ok: ${JSON.stringify(expandedRun3x3)}`);

  await scaleBackends(ctx, 2, 2);
  const activeJ2 = await listActiveBackendIds(ctx, 'site-j');
  const activeS2 = await listActiveBackendIds(ctx, 'site-s');
  assert.equal(activeJ2.length, 2);
  assert.equal(activeS2.length, 2);

  const finalManifest = ensureTopology(ctx);
  let sqlOrdersTotal = 0;
  const stockBySku = new Map();
  const soldBySku = new Map();
  for (const s of Object.values(finalManifest.shards).filter((x) => x.state === 'active')) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    const oCnt = Number(sqlSingle(ctx, pSvc, 'SELECT count(*)::bigint FROM orders'));
    sqlOrdersTotal += oCnt;
    for (const r of sqlSingle(ctx, pSvc, "SELECT id || '|' || stock FROM products ORDER BY id").split(/\r?\n/).filter(Boolean)) {
      const [idStr, stStr] = r.split('|');
      stockBySku.set(Number(idStr), (stockBySku.get(Number(idStr)) || 0) + Number(stStr));
    }
    for (const r of sqlSingle(ctx, pSvc, "SELECT product_id || '|' || COALESCE(sum(quantity),0) FROM order_items GROUP BY product_id ORDER BY product_id").split(/\r?\n/).filter(Boolean)) {
      const [idStr, qStr] = r.split('|');
      soldBySku.set(Number(idStr), (soldBySku.get(Number(idStr)) || 0) + Number(qStr));
    }
  }
  const independentSqlAudit = {};
  let sqlMismatch = 0;
  for (const [sku, sup] of Object.entries(finalManifest.catalogSupply || {})) {
    const rem = stockBySku.get(Number(sku)) || 0;
    const sold = soldBySku.get(Number(sku)) || 0;
    if (rem + sold !== Number(sup)) sqlMismatch++;
    independentSqlAudit[sku] = { supply: Number(sup), remaining: rem, sold };
  }
  assert.equal(sqlMismatch, 0, `Independent SQL audit stock mismatch: ${JSON.stringify(independentSqlAudit)}`);
  const finalApiAudit = await api('GET', '/api/stats');
  assert.equal(finalApiAudit.body.ok, true);

  const out = {
    ok: true,
    timestamp: new Date().toISOString(),
    dynamicShardReaderCheck: { shard: dynamicShard, poolJNodes, poolSNodes, readerRouting },
    matchedComparison: { baselineRun2x2, expandedRun3x3 },
    expandedBackends: { 'site-j': activeJ3, 'site-s': activeS3 },
    restoredBackends: { 'site-j': activeJ2, 'site-s': activeS2 },
    independentSqlAudit: { ok: sqlMismatch === 0, sqlOrdersTotal, skus: independentSqlAudit },
    finalApiAudit: finalApiAudit.body,
    controllerHistory: loadState(ctx).history,
  };
  fs.writeFileSync(path.join(out6, 'c8-6-verification.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ ok: true, c8_6: 'PASS', matchedComparison: out.matchedComparison, sqlOrdersTotal }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
