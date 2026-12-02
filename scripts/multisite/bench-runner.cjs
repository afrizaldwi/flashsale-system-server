'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, adminHeaders } = require('./stack.cjs');
const { siteShort } = require('./topology.cjs');
const { bootstrapShards, sqlExec, sqlSingle } = require('./bootstrap-shards.cjs');

function parseArgs(argv) {
  const opts = {
    suite: 'c9-diag',
    run: 'baseline',
    vus: 100,
    duration: '20s',
    profile: 'c-standard',
    readPercent: null,
    thinkMs: null,
    reset: true,
    supplyMult: 1,
    buyerCount: 3000,
    rampSeconds: 0,
    baseUrl: 'http://127.0.0.1:8080',
    seed: 20261125,
    arrivalRate: null,
    multiItem: null,
  };
  for (const arg of argv) {
    const [k, v] = arg.split('=');
    if (k === '--suite') opts.suite = v;
    else if (k === '--run') opts.run = v;
    else if (k === '--vus') opts.vus = Number(v);
    else if (k === '--duration') opts.duration = v;
    else if (k === '--profile') opts.profile = v;
    else if (k === '--read-percent') opts.readPercent = Number(v);
    else if (k === '--think-ms') opts.thinkMs = Number(v);
    else if (k === '--reset') opts.reset = v !== 'no' && v !== 'false';
    else if (k === '--supply-mult') opts.supplyMult = Math.max(1, Number(v) || 1);
    else if (k === '--buyer-count') opts.buyerCount = Math.max(1000, Number(v) || 3000);
    else if (k === '--ramp-seconds') opts.rampSeconds = Math.max(0, Number(v) || 0);
    else if (k === '--base-url') opts.baseUrl = v;
    else if (k === '--seed') opts.seed = Number(v);
    else if (k === '--arrival-rate') opts.arrivalRate = Number(v);
    else if (k === '--multi-item') opts.multiItem = v;
  }
  return opts;
}

function capturePgWalSnapshot(ctx, manifest) {
  const out = {};
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    try {
      const raw = sqlSingle(
        ctx,
        pSvc,
        `SELECT d.xact_commit || '|' || d.xact_rollback || '|' || d.blks_read || '|' || d.blks_hit || '|' ||
                round(d.blk_write_time::numeric, 2) || '|' ||
                COALESCE(w.wal_bytes::text, '0') || '|' || COALESCE(w.wal_sync::text, '0') || '|' ||
                COALESCE(round(w.wal_write_time::numeric, 2)::text, '0') || '|' || COALESCE(round(w.wal_sync_time::numeric, 2)::text, '0')
         FROM pg_stat_database d
         LEFT JOIN pg_stat_wal w ON true
         WHERE d.datname = 'flashsale_db'`,
      );
      const [xactCommit, xactRollback, blksRead, blksHit, blkWriteMs, walBytes, walSyncs, walWriteMs, walSyncMs] = raw.split('|').map(Number);
      out[s.id] = { xactCommit, xactRollback, blksRead, blksHit, blkWriteMs, walBytes, walSyncs, walWriteMs, walSyncMs };
    } catch {
      out[s.id] = null;
    }
  }
  return out;
}

function diffWalSnapshots(before, after) {
  const delta = {};
  for (const sid of Object.keys(after)) {
    const b = before[sid];
    const a = after[sid];
    if (!b || !a) continue;
    delta[sid] = {
      xactCommit: Math.max(0, a.xactCommit - b.xactCommit),
      xactRollback: Math.max(0, a.xactRollback - b.xactRollback),
      blksRead: Math.max(0, a.blksRead - b.blksRead),
      walMiB: Math.round(((Math.max(0, a.walBytes - b.walBytes)) / 1048576) * 100) / 100,
      walSyncs: Math.max(0, a.walSyncs - b.walSyncs),
      walWriteMs: Math.round(Math.max(0, a.walWriteMs - b.walWriteMs) * 100) / 100,
      walSyncMs: Math.round(Math.max(0, a.walSyncMs - b.walSyncMs) * 100) / 100,
      avgWalSyncPerCommitMs: Math.max(0, a.walSyncs - b.walSyncs) > 0
        ? Math.round((Math.max(0, a.walSyncMs - b.walSyncMs) / Math.max(1, a.walSyncs - b.walSyncs)) * 1000) / 1000
        : 0,
    };
  }
  return delta;
}

function sampleTelemetry(ctx, manifest) {
  const shards = {};
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    try {
      const r = sqlSingle(
        ctx,
        pSvc,
        `SELECT (SELECT count(*)::int FROM pg_stat_activity WHERE datname='flashsale_db' AND state='active') || '|' ||
                (SELECT count(*)::int FROM pg_stat_activity WHERE datname='flashsale_db') || '|' ||
                (SELECT count(*)::int FROM pg_stat_activity WHERE wait_event_type='Lock') || '|' ||
                (SELECT count(*)::int FROM pg_stat_activity WHERE wait_event_type='LWLock') || '|' ||
                (SELECT count(*)::int FROM pg_stat_activity WHERE wait_event='SyncRep') || '|' ||
                (SELECT count(*)::bigint FROM orders)`,
      );
      const [active, total, locks, lwLocks, syncRepWaits, orders] = r.split('|').map(Number);
      shards[s.id] = { activeConns: active, totalConns: total, lockWaits: locks, lwLockWaits: lwLocks, syncRepWaits, orders };
    } catch {
      shards[s.id] = { error: true };
    }
  }
  let dockerStats = [];
  try {
    const raw = execFileSync(
      'docker',
      ['stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.MemPerc}}'],
      { env: ctx.env, encoding: 'utf8', timeout: 15000 },
    ).trim();
    for (const line of raw.split(/\r?\n/).filter(Boolean)) {
      const [name, cpu, mem, memPct] = line.split('|');
      if (name.startsWith(ctx.project + '-') && (name.includes('-pg-') || name.includes('-pool-') || name.includes('-backend-') || name.includes('router') || name.includes('ingress') || name.includes('redis-'))) {
        dockerStats.push({ name: name.replace(ctx.project + '-', ''), cpu, mem, memPct });
      }
    }
  } catch {}
  return { ts: new Date().toISOString(), hostFreeRamMb: Math.round(os.freemem() / 1048576), shards, dockerStats };
}

function nginxLogTail(ctx, svc, sinceIso) {
  try {
    return execFileSync('docker', composeArgs(ctx, ['logs', '--since', sinceIso, '--tail', '40', svc]), {
      env: ctx.env,
      encoding: 'utf8',
      timeout: 10000,
    }).trim().split(/\r?\n/).filter((l) => /error|crit|emerg|502|504|timed out|refused|worker_connections/i.test(l)).slice(-15);
  } catch {
    return [];
  }
}

async function fetchCheckoutProfiles(baseUrl) {
  const out = {};
  for (const site of ['site-j', 'site-s']) {
    out[site] = [];
    const seen = new Set();
    for (let i = 0; i < 6; i++) {
      try {
        const res = await fetch(`${baseUrl}/_site/${site}/api/monitor/checkout-profile?reset=1`);
        if (res.ok) {
          const data = await res.json();
          if (!seen.has(data.backend)) {
            seen.add(data.backend);
            out[site].push(data);
          }
        }
      } catch {}
    }
  }
  return out;
}

async function main() {
  process.env.SESSION_SYNTHETIC_BUYERS = 'yes';
  const opts = parseArgs(process.argv.slice(2));
  const ctx = getContext();
  let manifest = ensureTopology(ctx);
  const activeShards = Object.values(manifest.shards).filter((x) => x.state === 'active');

  const outDir = path.resolve('results/multisite', opts.suite);
  fs.mkdirSync(outDir, { recursive: true });
  const k6SummaryPath = path.join(outDir, `${opts.run}.k6.json`);
  const reportPath = path.join(outDir, `${opts.run}.json`);

  if (opts.reset) {
    const baseSupply = { 1: 200, 2: 50, 3: 300, 4: 120, 5: 90, 6: 40, 7: 80, 8: 60 };
    const supplyBySku = Object.fromEntries(Object.entries(baseSupply).map(([k, v]) => [k, v * opts.supplyMult]));
    for (const s of activeShards) {
      sqlExec(
        ctx,
        `pg-${s.id}-${siteShort(s.primarySite)}`,
        'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers, shard_tx.retired_buckets RESTART IDENTITY CASCADE;',
      );
    }
    manifest = await bootstrapShards(ctx, manifest, {
      openWindow: true,
      resetRights: true,
      syntheticBuyers: true,
      syntheticBuyerCount: opts.buyerCount,
      allowResetWithOrders: true,
      supplyBySku,
    });
    for (const site of ['site-j', 'site-s']) {
      for (let i = 0; i < 6; i++) {
        await fetch(`${opts.baseUrl}/_site/${site}/api/admin/reload-manifest`, { method: 'POST', headers: adminHeaders(ctx) }).catch(() => {});
        await fetch(`${opts.baseUrl}/_site/${site}/api/admin/invalidate-catalog`, { method: 'POST', headers: adminHeaders(ctx) }).catch(() => {});
        await fetch(`${opts.baseUrl}/_site/${site}/api/monitor/checkout-profile?reset=1`).catch(() => {});
      }
    }
  }

  const walBefore = capturePgWalSnapshot(ctx, manifest);
  const telemetrySamples = [];
  let sampling = true;
  const sampler = (async () => {
    await new Promise((r) => setTimeout(r, 6000));
    while (sampling) {
      telemetrySamples.push(sampleTelemetry(ctx, manifest));
      await new Promise((r) => setTimeout(r, 7000));
    }
  })();

  const k6Env = {
    ...process.env,
    BASE_URL: opts.baseUrl,
    PROFILE: opts.profile,
    VUS: String(opts.vus),
    DURATION: opts.duration,
    RAMP_SECONDS: String(opts.rampSeconds),
    BUYER_COUNT: String(opts.buyerCount),
    SHARD_COUNT: String(activeShards.length),
    WORKLOAD_SEED: String(opts.seed),
    ...(opts.thinkMs !== null && { THINK_MS: String(opts.thinkMs) }),
    ...(opts.readPercent !== null && { READ_PERCENT: String(opts.readPercent) }),
    ...(opts.arrivalRate !== null && { ARRIVAL_RATE: String(opts.arrivalRate) }),
    ...(opts.multiItem !== null && { MULTI_ITEM: String(opts.multiItem) }),
  };

  const runStartIso = new Date().toISOString();
  const t0 = Date.now();
  const k6ExitCode = await new Promise((resolve) => {
    const child = spawn('k6', ['run', '--summary-export', k6SummaryPath, 'tests/multisite/multisite-bench.js'], {
      env: k6Env,
      stdio: 'inherit',
    });
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, 300000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
  });
  const elapsedMs = Date.now() - t0;
  sampling = false;
  await sampler.catch(() => {});

  const walAfter = capturePgWalSnapshot(ctx, manifest);
  const walDelta = diffWalSnapshots(walBefore, walAfter);

  const k6Raw = fs.existsSync(k6SummaryPath) ? JSON.parse(fs.readFileSync(k6SummaryPath, 'utf8')) : { metrics: {} };
  const m = k6Raw.metrics || {};
  const cnt = (name) => Number(m[name]?.values?.count ?? m[name]?.count ?? 0);
  const rate = (name) => Number(m[name]?.values?.rate ?? m[name]?.value ?? m[name]?.rate ?? 0);
  const vals = (name) => m[name]?.values || m[name] || {};
  const trendSummary = (name) => {
    const v = vals(name);
    return {
      med: Math.round((v.med || 0) * 100) / 100,
      p95: Math.round((v['p(95)'] || 0) * 100) / 100,
      p99: Math.round((v['p(99)'] || 0) * 100) / 100,
      max: Math.round((v.max || 0) * 100) / 100,
    };
  };

  await new Promise((r) => setTimeout(r, 400));
  const auditRes = await fetch(`${opts.baseUrl}/api/stats`).then((r) => r.json()).catch(() => ({ ok: false }));
  const checkoutProfileSnap = await fetchCheckoutProfiles(opts.baseUrl).catch(() => ({}));

  const totalReqs = cnt('ms_requests');
  const durationSec = elapsedMs / 1000;
  const createdOrders = cnt('ms_checkout_created');
  const offeredValid = cnt('ms_offered_valid_checkouts');
  const k6ConfRate = Math.round(rate('ms_checkout_created') * 100) / 100;
  const nginxErrors = {
    globalRouter: nginxLogTail(ctx, 'global-router', runStartIso),
    ingressJ: nginxLogTail(ctx, 'ingress-j', runStartIso),
    ingressS: nginxLogTail(ctx, 'ingress-s', runStartIso),
  };

  const summary = {
    ok: auditRes.ok === true,
    timestamp: new Date().toISOString(),
    config: { ...opts, activeShardCount: activeShards.length },
    elapsedMs,
    k6ExitCode,
    observedGenerator: {
      observedActiveVUs: vals('ms_observed_vus').value ?? vals('vus_max').max ?? opts.vus,
      droppedIterations: cnt('dropped_iterations'),
    },
    throughput: {
      totalRequests: totalReqs,
      rps: Math.round((totalReqs / Math.max(0.1, durationSec)) * 100) / 100,
      k6Rps: Math.round(rate('ms_requests') * 100) / 100,
      catalogRequests: cnt('ms_catalog_requests'),
      checkoutAttempts: cnt('ms_checkout_attempts'),
      offeredValidCheckouts: offeredValid,
      createdOrders,
      confirmedPerSec: Math.round((createdOrders / Math.max(0.1, durationSec)) * 100) / 100,
      k6ConfirmedPerSec: k6ConfRate,
      validConfirmRatioPct: offeredValid > 0 ? Math.round((createdOrders / offeredValid) * 10000) / 100 : null,
      replays: cnt('ms_checkout_replay'),
      loginRequests: cnt('ms_login_requests'),
    },
    businessRejections: {
      soldOut: cnt('ms_biz_sold_out'),
      localStockUnavailable: cnt('ms_biz_local_stock'),
      userLimit: cnt('ms_biz_user_limit'),
      conflict409: cnt('ms_biz_conflict'),
      saleClosed: cnt('ms_biz_sale_closed'),
    },
    technicalErrors: {
      rate: Math.round(rate('ms_technical_error') * 100000) / 100000,
      pct: Math.round(rate('ms_technical_error') * 10000) / 100,
      err502: cnt('ms_err_502'),
      err504: cnt('ms_err_504'),
      err503Db: cnt('ms_err_503_db'),
      err503Session: cnt('ms_err_503_session'),
      err503Migrating: cnt('ms_err_503_migrating'),
      err503Other: cnt('ms_err_503_other'),
      err5xxOther: cnt('ms_err_5xx_other'),
      errRefused: cnt('ms_err_refused'),
      errTimeout: cnt('ms_err_timeout'),
      errTransportOther: cnt('ms_err_transport_other'),
      err4xxUnexpected: cnt('ms_err_4xx_unexpected'),
    },
    latencyMs: {
      catalog: trendSummary('ms_catalog_ms'),
      checkout: trendSummary('ms_checkout_ms'),
      checkoutSuccess: trendSummary('ms_checkout_success_ms'),
      checkoutReject: trendSummary('ms_checkout_reject_ms'),
      checkoutReplay: trendSummary('ms_checkout_replay_ms'),
      login: trendSummary('ms_login_ms'),
    },
    audit: {
      ok: auditRes.ok,
      orders: auditRes.orders,
      items: auditRes.items,
      perShard: auditRes.perShard,
      negative_stock: auditRes.negative_stock,
      stock_mismatches: auditRes.stock_mismatches,
      duplicate_keys: auditRes.duplicate_keys,
      duplicate_order_ids: auditRes.duplicate_order_ids,
      duplicate_receipt_ids: auditRes.duplicate_receipt_ids,
      quota_violations: auditRes.quota_violations,
      ownership_violations: auditRes.ownership_violations,
      transfer_violations: auditRes.transfer_violations,
    },
    walDelta,
    checkoutProfileSnap,
    telemetrySamples,
    nginxErrors,
  };

  fs.writeFileSync(reportPath, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({
    run: opts.run,
    shards: activeShards.length,
    rps: summary.throughput.rps,
    offered: offeredValid,
    created: createdOrders,
    confPerSec: summary.throughput.confirmedPerSec,
    k6ConfPerSec: summary.throughput.k6ConfirmedPerSec,
    validConfirmPct: summary.throughput.validConfirmRatioPct,
    techErrPct: summary.technicalErrors.pct,
    p95Cat: summary.latencyMs.catalog.p95,
    p95CoAll: summary.latencyMs.checkout.p95,
    p95CoSuccess: summary.latencyMs.checkoutSuccess.p95,
    p95CoReject: summary.latencyMs.checkoutReject.p95,
    auditOk: summary.audit.ok,
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
