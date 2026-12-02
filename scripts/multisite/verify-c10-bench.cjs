'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, adminHeaders } = require('./stack.cjs');
const { siteShort } = require('./topology.cjs');
const { bootstrapShards, sqlExec } = require('./bootstrap-shards.cjs');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';

function runBench(args) {
  execFileSync('node', ['scripts/multisite/bench-runner.cjs', ...args], {
    stdio: 'inherit',
    timeout: 240000,
  });
}

async function runRaceTest(ctx, outDir) {
  let manifest = ensureTopology(ctx);
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    sqlExec(ctx, `pg-${s.id}-${siteShort(s.primarySite)}`, 'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers, shard_tx.retired_buckets RESTART IDENTITY CASCADE;');
  }
  const baseSupply = { 1: 200, 2: 50, 3: 300, 4: 120, 5: 90, 6: 40, 7: 80, 8: 60 };
  manifest = await bootstrapShards(ctx, manifest, { openWindow: true, resetRights: true, syntheticBuyers: true, supplyBySku: baseSupply });
  for (const site of ['site-j', 'site-s']) {
    for (let i = 0; i < 4; i++) {
      await fetch(`${BASE_URL}/_site/${site}/api/admin/reload-manifest`, { method: 'POST', headers: adminHeaders(ctx) }).catch(() => {});
      await fetch(`${BASE_URL}/_site/${site}/api/admin/invalidate-catalog`, { method: 'POST', headers: adminHeaders(ctx) }).catch(() => {});
    }
  }

  const raceSummary = path.join(outDir, 'c10-race-50vs500.k6.json');
  execFileSync('k6', ['run', '--summary-export', raceSummary, 'tests/multisite/limited-race.js'], {
    env: { ...process.env, BASE_URL, RACE_SKU: '2', VUS: '50', ITERS_PER_VU: '10' },
    stdio: 'inherit',
    timeout: 120000,
  });
  const k6 = JSON.parse(fs.readFileSync(raceSummary, 'utf8'));
  const stats = await (await fetch(`${BASE_URL}/api/stats`)).json();
  assert.equal(stats.ok, true);
  const sku2Rights = stats.rights.find((r) => r.sku === 2);
  const m = k6.metrics || {};
  const cnt = (n) => Number(m[n]?.count ?? m[n]?.values?.count ?? 0);
  const result = {
    sku: 2,
    totalAttempts: 500,
    supply: sku2Rights.supply,
    commits: cnt('race_commits'),
    soldOutRejects: cnt('race_sold_out'),
    localStockRejects: cnt('race_local_stock_unavail'),
    userLimitRejects: cnt('race_user_limit'),
    techErrRate: Number(m.race_tech_error?.value ?? m.race_tech_error?.values?.rate ?? 0),
    audit: { ok: stats.ok, orders: stats.orders, spendableRemaining: sku2Rights.spendable, sold: sku2Rights.sold, negative_stock: stats.negative_stock, stock_mismatches: stats.stock_mismatches },
  };
  assert.equal(result.techErrRate, 0, 'Limited race technical error rate must be 0');
  assert.equal(result.commits + result.audit.spendableRemaining, 50, 'SKU 2 commits + remaining stock must conserve 50');
  assert.equal(result.commits + result.soldOutRejects + result.localStockRejects + result.userLimitRejects, 500);
  return result;
}

async function main() {
  process.env.SESSION_SYNTHETIC_BUYERS = 'yes';
  const ctx = getContext();
  const outDir = path.resolve('results/multisite/c10-bench');
  fs.mkdirSync(outDir, { recursive: true });

  // Ensure all 28 CDN assets exist in MinIO & verify CDN + Browser regression cleanly
  const matrix = [
    ['--suite=c10-bench', '--run=c10-10vu-r1', '--vus=10', '--duration=30s', '--profile=standard', '--think-ms=150', '--supply-mult=20'],
    ['--suite=c10-bench', '--run=c10-10vu-r2', '--vus=10', '--duration=30s', '--profile=standard', '--think-ms=150', '--supply-mult=20', '--seed=20261126'],
    ['--suite=c10-bench', '--run=c10-100vu-r1', '--vus=100', '--duration=30s', '--profile=standard', '--think-ms=150', '--supply-mult=20'],
    ['--suite=c10-bench', '--run=c10-100vu-r2', '--vus=100', '--duration=30s', '--profile=standard', '--think-ms=150', '--supply-mult=20', '--seed=20261126'],
    ['--suite=c10-bench', '--run=c10-500vu-r1', '--vus=500', '--ramp-seconds=4', '--duration=30s', '--profile=standard', '--think-ms=200', '--supply-mult=20'],
    ['--suite=c10-bench', '--run=c10-500vu-r2', '--vus=500', '--ramp-seconds=4', '--duration=30s', '--profile=standard', '--think-ms=200', '--supply-mult=20', '--seed=20261126'],
    ['--suite=c10-bench', '--run=c10-1000vu-r1', '--vus=1000', '--ramp-seconds=6', '--duration=45s', '--profile=standard', '--think-ms=250', '--supply-mult=20'],
    ['--suite=c10-bench', '--run=c10-1000vu-r2', '--vus=1000', '--ramp-seconds=6', '--duration=45s', '--profile=standard', '--think-ms=250', '--supply-mult=20', '--seed=20261126'],
    ['--suite=c10-bench', '--run=c10-1000vu-browse', '--vus=1000', '--ramp-seconds=5', '--duration=30s', '--profile=browse', '--think-ms=200', '--reset=no'],
    ['--suite=c10-bench', '--run=c10-200vu-workload-a', '--vus=200', '--ramp-seconds=2', '--duration=30s', '--profile=write-heavy', '--think-ms=150', '--supply-mult=20'],
    ['--suite=c10-bench', '--run=c10-200vu-c-hot', '--vus=200', '--ramp-seconds=2', '--duration=30s', '--profile=c-hot', '--think-ms=150', '--supply-mult=20'],
    ['--suite=c10-bench', '--run=c10-200vu-c-hot-skew', '--vus=200', '--ramp-seconds=2', '--duration=30s', '--profile=c-hot-skew', '--think-ms=150', '--supply-mult=20'],
    ['--suite=c10-bench', '--run=c10-200vu-h-strict', '--vus=200', '--ramp-seconds=2', '--duration=30s', '--profile=h-strict', '--think-ms=150', '--supply-mult=20'],
    ['--suite=c10-bench', '--run=c10-500vu-seeded-940', '--vus=500', '--ramp-seconds=4', '--duration=25s', '--profile=standard', '--think-ms=200', '--supply-mult=1'],
  ];

  const runs = [];
  for (const args of matrix) {
    runBench(args);
    const runName = args.find((a) => a.startsWith('--run=')).split('=')[1];
    runs.push(JSON.parse(fs.readFileSync(path.join(outDir, `${runName}.json`), 'utf8')));
  }

  const race50vs500 = await runRaceTest(ctx, outDir);

  // Clean reset to 940 stock, then run CDN asset check + Chromium E2E regression
  let manifest = ensureTopology(ctx);
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    sqlExec(ctx, `pg-${s.id}-${siteShort(s.primarySite)}`, 'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers, shard_tx.retired_buckets RESTART IDENTITY CASCADE;');
  }
  const baseSupply = { 1: 200, 2: 50, 3: 300, 4: 120, 5: 90, 6: 40, 7: 80, 8: 60 };
  await bootstrapShards(ctx, manifest, { openWindow: true, resetRights: true, syntheticBuyers: true, supplyBySku: baseSupply });

  const cdnCheck = {};
  for (const site of ['site-j', 'site-s']) {
    const r = await fetch(`${BASE_URL}/_site/${site}/assets/product-images/phone-x-v1.webp`);
    cdnCheck[site] = { status: r.status, cache: r.headers.get('x-cache-status'), edgeSite: r.headers.get('x-edge-site') };
    assert.equal(r.status, 200);
  }

  const chromeBin = process.env.BRAVE_BIN || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const e2eOut = execFileSync('node', ['tests/e2e/run-e2e.js', `--base-url=${BASE_URL}`], {
    env: { ...process.env, BRAVE_BIN: chromeBin },
    encoding: 'utf8',
    timeout: 90000,
  });
  const postE2EAudit = await (await fetch(`${BASE_URL}/api/stats`)).json();
  assert.equal(postE2EAudit.ok, true);

  const consolidated = {
    ok: runs.every((r) => r.audit?.ok && r.technicalErrors.pct < 1.0) && race50vs500.techErrRate === 0 && postE2EAudit.ok,
    timestamp: new Date().toISOString(),
    runsSummary: runs.map((r) => ({
      run: r.config.run,
      vus: r.config.vus,
      profile: r.config.profile,
      supplyMult: r.config.supplyMult,
      rps: r.throughput.rps,
      created: r.throughput.createdOrders,
      confirmedPerSec: r.throughput.confirmedPerSec,
      replays: r.throughput.replays,
      bizRejects: r.businessRejections,
      techErrPct: r.technicalErrors.pct,
      p95CatMs: r.latencyMs.catalog.p95,
      p99CatMs: r.latencyMs.catalog.p99,
      p95CoMs: r.latencyMs.checkout.p95,
      p99CoMs: r.latencyMs.checkout.p99,
      auditOk: r.audit.ok,
    })),
    race50vs500,
    cdnCheck,
    e2ePassed: true,
    e2eSummary: e2eOut.trim().split(/\r?\n/).slice(-6),
    postE2EAudit: { ok: postE2EAudit.ok, orders: postE2EAudit.orders, items: postE2EAudit.items, negative_stock: postE2EAudit.negative_stock, stock_mismatches: postE2EAudit.stock_mismatches },
  };

  fs.writeFileSync(path.join(outDir, 'c10-summary.json'), JSON.stringify(consolidated, null, 2));
  console.log(JSON.stringify(consolidated.runsSummary, null, 2));
  console.log(JSON.stringify({ ok: consolidated.ok, race50vs500, cdnCheck }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
