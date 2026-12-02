'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, runDocker, adminHeaders } = require('./stack.cjs');
const { siteShort } = require('./topology.cjs');
const { bootstrapShards, sqlExec, sqlSingle } = require('./bootstrap-shards.cjs');

async function resetQ1Fixture(ctx, manifest, supplyBySku, maxPerUser = 50) {
  const activeShards = Object.values(manifest.shards).filter((x) => x.state === 'active');
  for (const s of activeShards) {
    sqlExec(
      ctx,
      `pg-${s.id}-${siteShort(s.primarySite)}`,
      'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers, shard_tx.retired_buckets RESTART IDENTITY CASCADE;',
    );
  }
  const updated = await bootstrapShards(ctx, manifest, {
    syntheticBuyers: true,
    syntheticBuyerCount: 15000,
    openWindow: true,
    resetRights: true,
    allowResetWithOrders: true,
    maxPerUser,
    supplyBySku,
  });
  for (const s of ['site-j', 'site-s']) {
    for (let i = 0; i < 4; i++) {
      await fetch(`${BASE_URL}/_site/${s}/api/admin/reload-manifest`, { method: 'POST', headers: adminHeaders(ctx) }).catch(() => {});
      await fetch(`${BASE_URL}/_site/${s}/api/admin/invalidate-catalog`, { method: 'POST', headers: adminHeaders(ctx) }).catch(() => {});
    }
    await fetch(`${BASE_URL}/_site/${s}/assets/product-images/phone-x-v1.webp`).catch(() => {});
    await fetch(`${BASE_URL}/_site/${s}/api/products`).catch(() => {});
  }
  return updated;
}

const Q1_PROJECT = 'teduh-ms-q1';
const Q1_PORT = 18080;
const BASE_URL = `http://127.0.0.1:${Q1_PORT}`;
const OUT_DIR = path.resolve('results/multisite/q1-million');

function getQ1Ctx() {
  return getContext({
    project: Q1_PROJECT,
    runtimeRoot: `./.multisite-runtime/${Q1_PROJECT}`,
    recoveryRoot: `./.multisite-recovery/${Q1_PROJECT}`,
  });
}

function getWalDbSnap(ctx, manifest) {
  const out = {};
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    try {
      const raw = sqlSingle(
        ctx,
        pSvc,
        `SELECT d.xact_commit || '|' || COALESCE(w.wal_bytes::text, '0') || '|' || (SELECT count(*)::bigint FROM orders)
         FROM pg_stat_database d LEFT JOIN pg_stat_wal w ON true WHERE d.datname = 'flashsale_db'`,
      );
      const [commits, walBytes, orders] = raw.split('|').map(Number);
      out[s.id] = { commits, walBytes, orders };
    } catch {
      out[s.id] = null;
    }
  }
  return out;
}

function sampleHostAndDocker(ctx) {
  const hostFreeRamMb = Math.round(os.freemem() / 1048576);
  let dockerLines = [];
  try {
    const raw = execFileSync('docker', ['stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.MemPerc}}'], {
      env: ctx.env,
      encoding: 'utf8',
      timeout: 15000,
    }).trim();
    dockerLines = raw.split(/\r?\n/).filter((l) => l.startsWith(Q1_PROJECT + '-'));
  } catch {}
  return { ts: new Date().toISOString(), hostFreeRamMb, containers: dockerLines.length, sampleStats: dockerLines.slice(0, 12) };
}

function runK6(ctx, runName, envMap, manifest) {
  const k6Path = path.join(OUT_DIR, `${runName}.k6.json`);
  const walBefore = getWalDbSnap(ctx, manifest);
  const samples = [sampleHostAndDocker(ctx)];
  const startedAt = Date.now();

  const args = [
    'run', '--quiet', '--summary-export', k6Path,
    '-e', `BASE_URL=${BASE_URL}`,
    '-e', `SHARD_COUNT=${Object.values(manifest.shards).filter((x) => x.state === 'active').length}`,
  ];
  for (const [k, v] of Object.entries(envMap)) {
    args.push('-e', `${k}=${v}`);
  }
  args.push('tests/multisite/q1-million-bench.js');

  return new Promise((resolve) => {
    const child = spawn('k6', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    const timer = setInterval(() => {
      if (samples.length < 30) samples.push(sampleHostAndDocker(ctx));
    }, 15000);

    child.on('close', async (code) => {
      clearInterval(timer);
      samples.push(sampleHostAndDocker(ctx));
      const elapsedMs = Date.now() - startedAt;
      const walAfter = getWalDbSnap(ctx, manifest);
      let k6Json = null;
      if (fs.existsSync(k6Path)) {
        k6Json = JSON.parse(fs.readFileSync(k6Path, 'utf8'));
      }
      let statsAfter = null;
      try { statsAfter = await (await fetch(`${BASE_URL}/api/stats`)).json(); } catch {}

      let totalWalDeltaMiB = 0;
      let totalOrderDelta = 0;
      for (const sid of Object.keys(walAfter)) {
        if (walBefore[sid] && walAfter[sid]) {
          totalWalDeltaMiB += Math.max(0, walAfter[sid].walBytes - walBefore[sid].walBytes) / 1048576;
          totalOrderDelta += Math.max(0, walAfter[sid].orders - walBefore[sid].orders);
        }
      }

      const m = k6Json?.metrics || {};
      const cnt = (n) => Number(m[n]?.count ?? m[n]?.values?.count ?? 0);
      const rate = (n) => Number(m[n]?.rate ?? m[n]?.values?.rate ?? 0);
      const val = (n) => Number(m[n]?.value ?? m[n]?.values?.rate ?? m[n]?.rate ?? 0);
      const pct = (n, p) => Math.round((Number(m[n]?.[p] ?? m[n]?.values?.[p] ?? 0)) * 100) / 100;

      const offered = cnt('q1_offered_valid_checkouts');
      const created = cnt('q1_checkout_created');
      const out = {
        run: runName,
        exitCode: code,
        elapsedMs,
        elapsedSec: Math.round(elapsedMs / 10) / 100,
        k6HttpReqs: cnt('http_reqs'),
        q1HttpReqs: cnt('q1_http_requests'),
        k6Rps: Math.round(rate('http_reqs') * 100) / 100,
        iterationsCompleted: cnt('iterations'),
        droppedIterations: cnt('dropped_iterations'),
        observedMaxVUs: Number(m.vus_max?.max ?? m.vus_max?.value ?? m.q1_observed_vus?.max ?? 0),
        visitorsStarted: cnt('q1_visitors_started'),
        visitorsCompleted: cnt('q1_visitors_completed'),
        visitorsFailed: cnt('q1_visitors_failed'),
        catalogRequests: cnt('q1_catalog_requests'),
        assetRequests: cnt('q1_asset_requests'),
        loginRequests: cnt('q1_login_requests'),
        loginOk: cnt('q1_login_ok'),
        checkoutAttempts: cnt('q1_checkout_attempts'),
        offeredValidCheckouts: offered,
        checkoutCreated: created,
        validConfirmRatioPct: offered > 0 ? Math.round((created / offered) * 10000) / 100 : 100,
        bizRejects: cnt('q1_biz_rejects'),
        bizSoldOut: cnt('q1_biz_sold_out'),
        bizLocalStock: cnt('q1_biz_local_stock'),
        bizUserLimit: cnt('q1_biz_user_limit'),
        techErrorPct: Math.round(val('q1_technical_error') * 10000) / 100,
        err5xx: cnt('q1_err_5xx'),
        errTransport: cnt('q1_err_transport'),
        errUnexpected: cnt('q1_err_unexpected'),
        recoveryDrainErrPct: Math.round(val('q1_recovery_drain_error') * 10000) / 100,
        latencyMs: {
          catalog: { med: pct('q1_catalog_ms', 'med'), p95: pct('q1_catalog_ms', 'p(95)'), p99: pct('q1_catalog_ms', 'p(99)') },
          asset: { med: pct('q1_asset_ms', 'med'), p95: pct('q1_asset_ms', 'p(95)'), p99: pct('q1_asset_ms', 'p(99)') },
          login: { med: pct('q1_login_ms', 'med'), p95: pct('q1_login_ms', 'p(95)') },
          checkoutSuccess: { med: pct('q1_checkout_success_ms', 'med'), p95: pct('q1_checkout_success_ms', 'p(95)'), p99: pct('q1_checkout_success_ms', 'p(99)') },
          journey: { med: pct('q1_visitor_journey_ms', 'med'), p95: pct('q1_visitor_journey_ms', 'p(95)'), p99: pct('q1_visitor_journey_ms', 'p(99)') },
        },
        walGrowthMiB: Math.round(totalWalDeltaMiB * 100) / 100,
        dbOrderDelta: totalOrderDelta,
        auditAfter: statsAfter ? {
          ok: statsAfter.ok,
          orders: statsAfter.orders,
          negative_stock: statsAfter.negative_stock,
          stock_mismatches: statsAfter.stock_mismatches,
          duplicate_keys: statsAfter.duplicate_keys,
          quota_violations: statsAfter.quota_violations,
        } : null,
        minHostFreeRamMb: Math.min(...samples.map((s) => s.hostFreeRamMb)),
        resourceSamples: samples,
        tailErr: stderr.slice(-400),
      };
      fs.writeFileSync(path.join(OUT_DIR, `${runName}.json`), JSON.stringify(out, null, 2));
      console.log(JSON.stringify({ run: out.run, sec: out.elapsedSec, httpReqs: out.k6HttpReqs, rps: out.k6Rps, visDone: out.visitorsCompleted, dropped: out.droppedIterations, co: out.checkoutCreated, techErrPct: out.techErrorPct, catP95: out.latencyMs.catalog.p95, coP95: out.latencyMs.checkoutSuccess.p95, auditOk: out.auditAfter?.ok }));
      resolve(out);
    });
  });
}

async function main() {
  const step = process.argv[2] || 'all';
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ctx = getQ1Ctx();
  ctx.env.TEDUH_GLOBAL_PORT = String(Q1_PORT);
  ctx.env.SESSION_SYNTHETIC_BUYERS = 'yes';
  ctx.env.SYNTHETIC_BUYER_MAX = '15999';
  ctx.env.TEDUH_INITIAL_SHARDS = '3';
  ctx.env.FLASH_BACKUP_ENABLED = 'no'; // avoid noisy dumps colliding during 1M load inside disposable Q1 fixture

  let manifest = ensureTopology(ctx, 3);
  const LARGE_SUPPLY = { 1: 200000, 2: 50000, 3: 300000, 4: 120000, 5: 90000, 6: 40000, 7: 80000, 8: 60000 };
  const CANONICAL_940 = { 1: 200, 2: 50, 3: 300, 4: 120, 5: 90, 6: 40, 7: 80, 8: 60 };

  if (step === 'up' || step === 'up_probe' || step === 'all') {
    // Pause primary teduh-multisite cleanly WITHOUT -v (preserves volumes!) so full 15.48 GiB VM RAM serves teduh-ms-q1 cleanly
    const prodCtx = getContext();
    try { runDocker(prodCtx, composeArgs(prodCtx, ['down']), { inherit: true }); } catch {}
    runDocker(ctx, composeArgs(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '180']), { inherit: true, timeout: 300000 });
    runDocker(ctx, composeArgs(ctx, ['--profile', 'asset-ops', 'run', '--rm', 'asset-admin', 'upload']), { inherit: true, timeout: 120000 });
    manifest = await resetQ1Fixture(ctx, manifest, LARGE_SUPPLY, 50);
  }

  const results = {};
  if (step === 'probe' || step === 'up_probe' || step === 'all') {
    results.probe = await runK6(ctx, 'q1-preflight-probe-10k', { Q1_MODE: 'probe', TARGET_COUNT: '10000', VUS: '160', MAX_DURATION: '2m' }, manifest);
  }
  if (step === 't1' || step === 'all') {
    manifest = await resetQ1Fixture(ctx, manifest, LARGE_SUPPLY, 50);
    results.t1 = await runK6(ctx, 'q1-t1-million-requests', { Q1_MODE: 't1_requests', TARGET_COUNT: '1000000', VUS: '160', MAX_DURATION: '18m' }, manifest);
  }
  if (step === 't2' || step === 'all') {
    manifest = await resetQ1Fixture(ctx, manifest, LARGE_SUPPLY, 50);
    results.t2 = await runK6(ctx, 'q1-t2-million-visitors', { Q1_MODE: 't2_visitors', TARGET_COUNT: '1000000', VUS: '200', MAX_DURATION: '20m' }, manifest);
  }
  if (step === 't3' || step === 'all') {
    manifest = await resetQ1Fixture(ctx, manifest, LARGE_SUPPLY, 50);
    const ladder = [];
    let safeMaxRate = 0;
    for (const r of [200, 400, 800, 1200, 1667]) {
      const stepRes = await runK6(ctx, `q1-t3-ladder-${r}`, { Q1_MODE: 't3_arrival', ARRIVAL_RATE: String(r), DURATION: '15s', VUS: '300', MAX_VUS: '750' }, manifest);
      ladder.push(stepRes);
      const dropPct = stepRes.visitorsStarted > 0 ? (stepRes.droppedIterations / (stepRes.visitorsStarted + stepRes.droppedIterations)) * 100 : 100;
      if (stepRes.exitCode === 0 && dropPct < 5 && stepRes.techErrorPct < 5) safeMaxRate = r;
    }
    const target10mRate = safeMaxRate >= 1667 ? 1667 : Math.max(200, safeMaxRate);
    manifest = await resetQ1Fixture(ctx, manifest, LARGE_SUPPLY, 50);
    const event600s = await runK6(ctx, 'q1-t3-10min-event', { Q1_MODE: 't3_arrival', ARRIVAL_RATE: String(target10mRate), DURATION: '600s', VUS: '350', MAX_VUS: '800' }, manifest);
    results.t3 = { ladder, selectedSafeRate: target10mRate, nominalS1TargetRate: 1667, event600s };
  }
  if (step === 't4' || step === 'all') {
    manifest = await resetQ1Fixture(ctx, manifest, LARGE_SUPPLY, 50);
    const overload = await runK6(ctx, 'q1-t4-overload-1500vu', { Q1_MODE: 't4_overload' }, manifest);
    manifest = await resetQ1Fixture(ctx, manifest, CANONICAL_940, 1);
    const scarce940 = await runK6(ctx, 'q1-t4-scarce-940', { Q1_MODE: 'scarce_940', VUS: '200', DURATION: '15s' }, manifest);
    results.t4 = { overload, scarce940 };
  }

  if (step !== 'down' && step !== 'up' && Object.keys(results).length > 0) {
    fs.writeFileSync(path.join(OUT_DIR, 'q1-summary.json'), JSON.stringify(results, null, 2));
  }

  if (step === 'down' || step === 'all') {
    try { runDocker(ctx, composeArgs(ctx, ['down', '-v']), { inherit: true }); } catch {}
    const prodCtx = getContext();
    runDocker(prodCtx, composeArgs(prodCtx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '180']), { inherit: true, timeout: 300000 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
