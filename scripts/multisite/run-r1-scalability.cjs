'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, adminHeaders } = require('./stack.cjs');
const { siteShort, writeTopologyFiles } = require('./topology.cjs');
const { bootstrapShards, sqlSingle, sqlExec } = require('./bootstrap-shards.cjs');
const { provisionShard, rebalanceOnScaleOut, scaleInRetireShard, runOnShardWriterPool } = require('./live-migration.cjs');
const { syncPgpoolAfterTopologyChange, recoverSite } = require('./ha-coordinator.cjs');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';
const OUT_DIR = path.resolve('results/multisite/r1-scalability');

function runCompose(ctx, args, extraEnv = {}, timeout = 180000) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: { ...ctx.env, ...extraEnv },
    encoding: 'utf8',
    timeout,
  });
}

function enableWalTiming(ctx, shards) {
  for (const s of shards) {
    for (const site of [s.primarySite, s.standbySite]) {
      const svc = `pg-${s.id}-${siteShort(site)}`;
      try {
        sqlSingle(ctx, svc, 'ALTER SYSTEM SET track_io_timing = on');
        sqlSingle(ctx, svc, 'ALTER SYSTEM SET track_wal_io_timing = on');
        sqlSingle(ctx, svc, 'SELECT pg_reload_conf()');
      } catch {}
    }
  }
}

function ensureBackendsConfigured(ctx) {
  const extra = { SESSION_SYNTHETIC_BUYERS: 'yes', CHECKOUT_PROFILE: 'yes' };
  runCompose(ctx, ['up', '-d', '--no-build', '--wait', '--force-recreate', 'backend-j', 'backend-s'], extra, 180000);
}

function applyResourceProfile(ctx, { pgMemLimit, pgCpus }) {
  const manifest = ensureTopology(ctx);
  manifest.pgMemLimit = pgMemLimit || '448m';
  manifest.pgCpus = pgCpus || null;
  manifest.updatedAt = new Date().toISOString();
  writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);

  const active = Object.values(manifest.shards).filter((s) => s.state === 'active').sort((a, b) => a.seq - b.seq);
  const svcs = [];
  for (const s of active) {
    const pShort = siteShort(s.primarySite);
    const sShort = siteShort(s.standbySite);
    svcs.push(`pg-${s.id}-${pShort}`, `pg-${s.id}-${sShort}`, `pool-${s.id}-${pShort}`, `pool-${s.id}-${sShort}`);
  }
  runCompose(ctx, ['up', '-d', '--no-build', '--wait', '--force-recreate', ...svcs], {
    SESSION_SYNTHETIC_BUYERS: 'yes',
    CHECKOUT_PROFILE: 'yes',
  }, 240000);

  enableWalTiming(ctx, active);
  return manifest;
}

function runBenchSync(runName, opts = {}) {
  const args = [
    'scripts/multisite/bench-runner.cjs',
    '--suite=r1-scalability',
    `--run=${runName}`,
    `--vus=${opts.vus ?? 500}`,
    `--duration=${opts.duration ?? '30s'}`,
    `--profile=${opts.profile ?? 'c-standard'}`,
    `--supply-mult=${opts.supplyMult ?? 40}`,
    `--buyer-count=${opts.buyerCount ?? 12000}`,
    `--seed=${opts.seed ?? 20261125}`,
    `--reset=${opts.reset ?? 'yes'}`,
  ];
  const res = spawnSync(process.execPath, args, {
    env: { ...process.env, SESSION_SYNTHETIC_BUYERS: 'yes', CHECKOUT_PROFILE: 'yes' },
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 300000,
  });
  if (res.status !== 0) {
    throw new Error(`bench-runner failed (${runName}): ${res.stderr || res.stdout}`);
  }
  return JSON.parse(fs.readFileSync(path.join(OUT_DIR, `${runName}.json`), 'utf8'));
}

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Backend health wait timeout');
}

async function restorePristineThreeShards(ctx, savedN3Manifest) {
  const m = JSON.parse(JSON.stringify(savedN3Manifest));
  delete m.pgCpus;
  m.pgMemLimit = '448m';
  m.updatedAt = new Date().toISOString();
  writeTopologyFiles(m, ctx.runtimeRoot, ctx.shardsCompose);

  for (const svc of ['pool-d-j', 'pool-d-s', 'pg-d-j', 'pg-d-s']) {
    try { runCompose(ctx, ['rm', '-s', '-f', '-v', svc], {}, 30000); } catch {}
  }
  try { execFileSync('docker', ['volume', 'rm', `${ctx.project}_pg-d-j-data`, `${ctx.project}_pg-d-s-data`], { stdio: 'ignore' }); } catch {}

  const pgSvcs = ['pg-a-j', 'pg-a-s', 'pg-b-s', 'pg-b-j', 'pg-c-j', 'pg-c-s'];
  const poolSvcs = ['pool-a-j', 'pool-a-s', 'pool-b-s', 'pool-b-j', 'pool-c-j', 'pool-c-s'];
  runCompose(ctx, ['up', '-d', '--no-build', '--wait', ...pgSvcs], {
    SESSION_SYNTHETIC_BUYERS: 'yes',
    CHECKOUT_PROFILE: 'yes',
  }, 240000);
  runCompose(ctx, ['up', '-d', '--no-build', '--force-recreate', '--no-deps', '--wait', ...poolSvcs], {
    SESSION_SYNTHETIC_BUYERS: 'yes',
    CHECKOUT_PROFILE: 'yes',
  }, 180000);
  for (const s of Object.values(m.shards).filter((x) => x.state === 'active')) {
    const pHost = `pg-${s.id}-${siteShort(s.primarySite)}`;
    const sHost = `pg-${s.id}-${siteShort(s.standbySite)}`;
    await syncPgpoolAfterTopologyChange(ctx, `pool-${s.id}-j`, pHost, sHost, { allowStandbyDown: false });
    await syncPgpoolAfterTopologyChange(ctx, `pool-${s.id}-s`, pHost, sHost, { allowStandbyDown: false });
  }
  ensureBackendsConfigured(ctx);
  await waitForHealth();

  const active = Object.values(m.shards).filter((s) => s.state === 'active');
  for (const s of active) {
    sqlExec(ctx, `pg-${s.id}-${siteShort(s.primarySite)}`, 'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers, shard_tx.retired_buckets RESTART IDENTITY CASCADE;');
  }
  enableWalTiming(ctx, active);
  await bootstrapShards(ctx, m, { openWindow: true, resetRights: true, syntheticBuyers: true, allowResetWithOrders: true, supplyMult: 40, buyerCount: 12000 });
  for (const site of ['site-j', 'site-s']) {
    for (let i = 0; i < 4; i++) {
      await fetch(`${BASE_URL}/_site/${site}/api/admin/reload-manifest`, { method: 'POST', headers: adminHeaders(ctx) }).catch(() => {});
    }
  }
  return ensureTopology(ctx);
}

function summarizeRun(name, mode, shards, res) {
  const perShardSummary = {};
  for (const [sid, s] of Object.entries(res.audit?.perShard || {})) {
    const remStock = Array.isArray(s.available) ? s.available.reduce((a, x) => a + Number(x.available || 0), 0) : null;
    perShardSummary[sid] = {
      state: s.state,
      orders: s.orders,
      remainingStock: remStock,
      walSyncMs: res.walDelta?.[sid]?.walSyncMs ?? null,
      walWriteMs: res.walDelta?.[sid]?.walWriteMs ?? null,
      avgWalSyncPerCommitMs: res.walDelta?.[sid]?.avgWalSyncPerCommitMs ?? null,
    };
  }
  const jProf = res.checkoutProfileSnap?.site-j?.[0] || {};
  const b = res.businessRejections || {};
  return {
    run: name,
    mode,
    shards,
    pgMemLimit: mode === 'fixed_budget' ? ({ 2: '672m', 3: '448m', 4: '336m' }[shards]) : '448m',
    pgCpusPerContainer: mode === 'fixed_budget' ? ({ 2: 1.8, 3: 1.2, 4: 0.9 }[shards]) : null,
    elapsedMs: res.elapsedMs,
    createdOrders: res.throughput?.createdOrders,
    offeredValidCheckouts: res.throughput?.offeredValidCheckouts,
    validConfirmRatioPct: res.throughput?.validConfirmRatioPct,
    wallConfPerSec: res.throughput?.confirmedPerSec,
    k6ConfPerSec: res.throughput?.k6ConfirmedPerSec,
    p50CoSuccMs: res.latencyMs?.checkoutSuccess?.med,
    p95CoSuccMs: res.latencyMs?.checkoutSuccess?.p95,
    p99CoSuccMs: res.latencyMs?.checkoutSuccess?.p99,
    p95CoRejectMs: res.latencyMs?.checkoutReject?.p95,
    p95CatMs: res.latencyMs?.catalog?.p95,
    techErrorRatePct: res.technicalErrors?.pct,
    totalBizRejects: Number(b.soldOut || 0) + Number(b.localStockUnavailable || 0) + Number(b.userLimit || 0) + Number(b.conflict409 || 0),
    perShard: perShardSummary,
    sameShardAvgTotalMs: jProf.byPath?.['created:sameShard']?.avgTotalMs ?? null,
    crossShardAvgTotalMs: jProf.byPath?.['created:crossShard']?.avgTotalMs ?? null,
  };
}

async function runAutonomousLifecycleTest(ctx, savedN3Manifest) {
  try { fs.unlinkSync(path.join(ctx.runtimeRoot, 'topology.lock')); } catch {}
  try { fs.unlinkSync(path.join(ctx.runtimeRoot, 'migration-state.json')); } catch {}
  await restorePristineThreeShards(ctx, savedN3Manifest);
  const daemonLogPath = path.join(OUT_DIR, 'daemon-events.jsonl');
  try { fs.unlinkSync(daemonLogPath); } catch {}
  try { fs.unlinkSync(path.join(ctx.runtimeRoot, 'db-scaler-state.json')); } catch {}
  try { fs.unlinkSync(path.join(ctx.runtimeRoot, 'topology.lock')); } catch {}

  const daemonEnv = {
    ...ctx.env,
    SESSION_SYNTHETIC_BUYERS: 'yes',
    CHECKOUT_PROFILE: 'yes',
    SCALER_DB_CPU_HIGH_PCT: '15',
    SCALER_DB_CONN_HIGH_RATIO: '0.08',
    SCALER_ORDERS_PER_SEC_HIGH: '8',
    SCALER_TX_LAT_HIGH_MS: '15',
    SCALER_LOCK_WAIT_HIGH: '1',
    SCALER_OUT_TICKS: '2',
    SCALER_IN_TICKS: '3',
    SCALER_COOLDOWN_MS: '4000',
    SCALER_DB_CPU_LOW_PCT: '20',
    SCALER_DB_CONN_LOW_RATIO: '0.08',
    SCALER_ORDERS_PER_SEC_LOW: '1',
    SCALER_RAM_BUDGET_MB: '8000',
  };

  const daemonProc = spawn(
    process.execPath,
    ['scripts/multisite/db-scaler.cjs', 'daemon', '--interval-ms=3000', '--max-ms=240000', '--exit-after-scale-in', `--log=${daemonLogPath}`],
    { env: daemonEnv, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let scaleOutTime = null;
  let preTrafficOnDOrders = 0;
  let postTrafficOnDOrders = 0;
  let postBurstResult = null;
  let loadRes = null;

  await new Promise((r) => setTimeout(r, 3500));

  // Drive live 250-VU pressure in background while autonomous daemon watches & scales out
  const k6Child = spawn(
    process.execPath,
    ['scripts/multisite/bench-runner.cjs', '--suite=r1-scalability', '--run=r1-daemon-load', '--vus=250', '--duration=50s', '--profile=c-standard', '--supply-mult=40', '--buyer-count=12000', '--seed=20261126', '--reset=no'],
    { env: daemonEnv, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const k6Done = new Promise((resolve, reject) => {
    k6Child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('Daemon k6 exited ' + code))));
  });

  // Poll read-only until autonomous daemon reaches activeShardCount === 4
  const scaleOutDeadline = Date.now() + 140000;
  while (Date.now() < scaleOutDeadline) {
    try {
      const m = JSON.parse(fs.readFileSync(ctx.manifestPath, 'utf8'));
      const active = Object.values(m.shards || {}).filter((s) => s.state === 'active');
      if (active.length >= 4) {
        scaleOutTime = new Date().toISOString();
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  assert(scaleOutTime, 'Autonomous daemon did not trigger SCALE_OUT to 4 shards within timeout');
  // Allow background rebalanceOnScaleOut to finish transferring buckets/stock before checking shard d
  await new Promise((r) => setTimeout(r, 3000));
  while (fs.existsSync(path.join(ctx.runtimeRoot, 'topology.lock'))) {
    await new Promise((r) => setTimeout(r, 1000));
  }

  preTrafficOnDOrders = Number(sqlSingle(ctx, 'pg-d-s', 'SELECT count(*) FROM orders'));

  // Wait for initial load k6 to complete, then drive dedicated post-scale-out traffic to prove shard d processes live checkouts!
  await k6Done;
  loadRes = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'r1-daemon-load.json'), 'utf8'));

  postBurstResult = runBenchSync('r1-daemon-post-scaleout-15s', {
    vus: 150,
    duration: '15s',
    profile: 'c-standard',
    reset: 'no',
    seed: 20261127,
  });

  postTrafficOnDOrders = Number(sqlSingle(ctx, 'pg-d-s', 'SELECT count(*) FROM orders'));
  assert(postTrafficOnDOrders > preTrafficOnDOrders, `Expected live checkouts on newly scaled shard d (${postTrafficOnDOrders} > ${preTrafficOnDOrders})`);

  // Zero load now -> wait for daemon to autonomously detect low load and scale back in to N=3 and exit cleanly
  const daemonExitCode = await new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      daemonProc.kill('SIGTERM');
      reject(new Error('Autonomous daemon did not finish scale-in within timeout'));
    }, 150000);
    daemonProc.on('exit', (code) => {
      clearTimeout(t);
      resolve(code);
    });
  });

  assert.equal(daemonExitCode, 0, 'Daemon exited cleanly after autonomous scale-in');
  const postScaleInManifest = ensureTopology(ctx);
  const remainingActive = Object.values(postScaleInManifest.shards).filter((s) => s.state === 'active').map((s) => s.id);
  assert.deepEqual(remainingActive, ['a', 'b', 'c'], 'Cluster must cleanly scale back to 3 active shards (a,b,c)');

  const events = fs.readFileSync(daemonLogPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const auditStats = await (await fetch(`${BASE_URL}/api/stats`)).json();
  assert.equal(auditStats.ok, true, 'Post-scale-in audit must pass cleanly');

  const lifecycleSummary = {
    ok: true,
    timestamp: new Date().toISOString(),
    daemonExitCode,
    scaleOutDetectedAt: scaleOutTime,
    shardDOrdersBeforePostBurst: preTrafficOnDOrders,
    shardDOrdersAfterPostBurst: postTrafficOnDOrders,
    shardDProcessedOrdersDelta: postTrafficOnDOrders - preTrafficOnDOrders,
    loadPhaseConfirmedOrders: loadRes.throughput?.createdOrders,
    postBurstConfirmedOrders: postBurstResult.throughput?.createdOrders,
    remainingActiveShardsAfterScaleIn: remainingActive,
    auditOk: auditStats.ok,
    scalerStateHistory: JSON.parse(fs.readFileSync(path.join(ctx.runtimeRoot, 'db-scaler-state.json'), 'utf8')).history,
    daemonEventsCount: events.length,
    daemonEvents: events,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'r1-autonomous-lifecycle.json'), JSON.stringify(lifecycleSummary, null, 2));
  return lifecycleSummary;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ctx = getContext();
  ensureBackendsConfigured(ctx);
  await waitForHealth();

  const reuseMatrix = process.argv.includes('--reuse-matrix');
  let savedN3Copy = null;
  if (reuseMatrix) {
    const m = ensureTopology(ctx);
    const baseShards = { a: m.shards.a, b: m.shards.b, c: m.shards.c };
    baseShards.a.state = 'active';
    baseShards.b.state = 'active';
    baseShards.c.state = 'active';
    savedN3Copy = {
      ...m,
      shards: baseShards,
      nextShardSeq: 4,
      pgMemLimit: '448m',
      pgCpus: null,
    };
    delete savedN3Copy.retiredShards;
    // Rebuild clean equal buckets across a, b, c via buildInitialManifest fallback
    const { buildInitialManifest } = require('./topology.cjs');
    const freshN3 = buildInitialManifest({ project: ctx.project, initialShards: 3, minShards: 2, maxShards: 4 });
    savedN3Copy.buyerBuckets = freshN3.buyerBuckets;
    savedN3Copy.keyBuckets = freshN3.keyBuckets;
  } else {
    const savedN3Manifest = ensureTopology(ctx);
    if (Object.values(savedN3Manifest.shards).filter((s) => s.state === 'active').length !== 3) {
      throw new Error('Expected 3 active shards at R1 start');
    }
    savedN3Copy = JSON.parse(JSON.stringify(savedN3Manifest));
    enableWalTiming(ctx, Object.values(savedN3Copy.shards).filter((s) => s.state === 'active'));
  }

  const matrix = [];
  const loadSaved = (n) => JSON.parse(fs.readFileSync(path.join(OUT_DIR, `${n}.json`), 'utf8'));

  if (reuseMatrix) {
    matrix.push(summarizeRun('r1-inc-n3', 'incremental_budget', 3, loadSaved('r1-inc-n3')));
    matrix.push(summarizeRun('r1-fixed-n3', 'fixed_budget', 3, loadSaved('r1-fixed-n3')));
    matrix.push(summarizeRun('r1-inc-n4', 'incremental_budget', 4, loadSaved('r1-inc-n4')));
    matrix.push(summarizeRun('r1-fixed-n4', 'fixed_budget', 4, loadSaved('r1-fixed-n4')));
    matrix.push(summarizeRun('r1-inc-n2', 'incremental_budget', 2, loadSaved('r1-inc-n2')));
    matrix.push(summarizeRun('r1-fixed-n2', 'fixed_budget', 2, loadSaved('r1-fixed-n2')));
  } else {
    // 1. N=3 Incremental & Fixed Aggregate Budget
    applyResourceProfile(ctx, { pgMemLimit: '448m', pgCpus: null });
    matrix.push(summarizeRun('r1-inc-n3', 'incremental_budget', 3, runBenchSync('r1-inc-n3')));

    applyResourceProfile(ctx, { pgMemLimit: '448m', pgCpus: 1.2 });
    matrix.push(summarizeRun('r1-fixed-n3', 'fixed_budget', 3, runBenchSync('r1-fixed-n3')));

    // 2. Scale Out 3 -> 4 (provisionShard d + rebalanceOnScaleOut)
    applyResourceProfile(ctx, { pgMemLimit: '448m', pgCpus: null });
    const prov = await provisionShard(ctx);
    await rebalanceOnScaleOut(ctx, prov.shard.id);
    enableWalTiming(ctx, Object.values(ensureTopology(ctx).shards).filter((s) => s.state === 'active'));

    matrix.push(summarizeRun('r1-inc-n4', 'incremental_budget', 4, runBenchSync('r1-inc-n4')));

    applyResourceProfile(ctx, { pgMemLimit: '336m', pgCpus: 0.9 });
    matrix.push(summarizeRun('r1-fixed-n4', 'fixed_budget', 4, runBenchSync('r1-fixed-n4')));

    // 3. Scale In 4 -> 3 -> 2 (scaleInRetireShard d, scaleInRetireShard c)
    await scaleInRetireShard(ctx, 'd');
    await scaleInRetireShard(ctx, 'c');

    applyResourceProfile(ctx, { pgMemLimit: '448m', pgCpus: null });
    matrix.push(summarizeRun('r1-inc-n2', 'incremental_budget', 2, runBenchSync('r1-inc-n2')));

    applyResourceProfile(ctx, { pgMemLimit: '672m', pgCpus: 1.8 });
    matrix.push(summarizeRun('r1-fixed-n2', 'fixed_budget', 2, runBenchSync('r1-fixed-n2')));
  }

  // 4. Autonomous Continuous Scaling Daemon Lifecycle (3 -> 4 -> live traffic on d -> 3)
  const lifecycle = await runAutonomousLifecycleTest(ctx, savedN3Copy);

  // Restore clean N=3 state for R3
  await restorePristineThreeShards(ctx, savedN3Copy);

  const summary = {
    ok: true,
    timestamp: new Date().toISOString(),
    matchedParams: {
      vus: 500,
      duration: '30s',
      profile: 'c-standard (40/60 multi-item)',
      supplyMult: 40,
      initialTotalStockUnits: 37600,
      buyerCount: 12000,
      seed: 20261125,
      durability: 'PROTECTED (sync_standby_names)',
      backendReplicas: '2 Site J + 2 Site S',
    },
    matrix,
    autonomousLifecycle: {
      ok: lifecycle.ok,
      scaleOutDetectedAt: lifecycle.scaleOutDetectedAt,
      shardDProcessedOrdersDelta: lifecycle.shardDProcessedOrdersDelta,
      remainingActiveShardsAfterScaleIn: lifecycle.remainingActiveShardsAfterScaleIn,
      auditOk: lifecycle.auditOk,
    },
  };
  fs.writeFileSync(path.join(OUT_DIR, 'r1-summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
