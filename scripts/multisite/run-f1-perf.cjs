'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, adminHeaders } = require('./stack.cjs');
const { siteShort } = require('./topology.cjs');
const { sqlSingle } = require('./bootstrap-shards.cjs');

const OUT_DIR = path.resolve('results/multisite/f1-perf');
const BASE_URL = 'http://127.0.0.1:8080';

function parseProcStat(raw) {
  const line = raw.split(/\r?\n/).find((l) => l.startsWith('cpu '));
  if (!line) return null;
  const nums = line.trim().split(/\s+/).slice(1).map(Number);
  const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = nums;
  const total = user + nice + system + idle + iowait + irq + softirq + steal;
  return { user: user + nice, system: system + irq + softirq, idle, iowait, total };
}

function parseDiskstats(raw) {
  const devs = {};
  for (const line of raw.split(/\r?\n/).filter(Boolean)) {
    const p = line.trim().split(/\s+/);
    const name = p[2];
    if (!name || /^loop|^ram|^zram/.test(name)) continue;
    const reads = Number(p[3] || 0);
    const readMs = Number(p[6] || 0);
    const writes = Number(p[7] || 0);
    const writeMs = Number(p[10] || 0);
    const ioMs = Number(p[12] || 0);
    const weightedIoMs = Number(p[13] || 0);
    if (reads + writes > 0) {
      devs[name] = { reads, readMs, writes, writeMs, ioMs, weightedIoMs };
    }
  }
  return devs;
}

function captureHostLinuxSnap(ctx) {
  const raw = execFileSync(
    'docker',
    composeArgs(ctx, ['exec', '-T', 'pg-a-j', 'sh', '-c', 'head -n 2 /proc/stat && echo "===DISK===" && cat /proc/diskstats']),
    { env: ctx.env, encoding: 'utf8', timeout: 10000 },
  );
  const [statPart, diskPart] = raw.split('===DISK===');
  return { cpu: parseProcStat(statPart || ''), disk: parseDiskstats(diskPart || '') };
}

function diffHostLinux(a, b) {
  const dc = b.cpu && a.cpu ? {
    totalTicks: Math.max(1, b.cpu.total - a.cpu.total),
    userPct: Math.round(((b.cpu.user - a.cpu.user) / Math.max(1, b.cpu.total - a.cpu.total)) * 10000) / 100,
    sysPct: Math.round(((b.cpu.system - a.cpu.system) / Math.max(1, b.cpu.total - a.cpu.total)) * 10000) / 100,
    iowaitPct: Math.round(((b.cpu.iowait - a.cpu.iowait) / Math.max(1, b.cpu.total - a.cpu.total)) * 10000) / 100,
    idlePct: Math.round(((b.cpu.idle - a.cpu.idle) / Math.max(1, b.cpu.total - a.cpu.total)) * 10000) / 100,
  } : null;

  const disks = {};
  for (const [dev, end] of Object.entries(b.disk || {})) {
    const start = a.disk?.[dev];
    if (!start) continue;
    const dReads = end.reads - start.reads;
    const dWrites = end.writes - start.writes;
    const dReadMs = end.readMs - start.readMs;
    const dWriteMs = end.writeMs - start.writeMs;
    const dIoMs = end.ioMs - start.ioMs;
    const dWeighted = end.weightedIoMs - start.weightedIoMs;
    if (dReads + dWrites > 0) {
      disks[dev] = {
        reads: dReads,
        writes: dWrites,
        readMs: dReadMs,
        writeMs: dWriteMs,
        ioMs: dIoMs,
        weightedIoMs: dWeighted,
        avgWriteAwaitMs: dWrites > 0 ? Math.round((dWriteMs / dWrites) * 1000) / 1000 : 0,
        avgReadAwaitMs: dReads > 0 ? Math.round((dReadMs / dReads) * 1000) / 1000 : 0,
      };
    }
  }
  return { linuxVmCpu: dc, linuxVmDisks: disks };
}

function capturePgDeepStats(ctx, activeShards) {
  const out = {};
  for (const s of activeShards) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    const q = `
      SELECT json_build_object(
        'wal', (SELECT json_build_object(
          'records', wal_records, 'fpi', wal_fpi, 'bytes', wal_bytes,
          'buffers_full', wal_buffers_full, 'write', wal_write, 'sync', wal_sync,
          'write_time', wal_write_time, 'sync_time', wal_sync_time
        ) FROM pg_stat_wal),
        'db', (SELECT json_build_object(
          'xact_commit', xact_commit, 'xact_rollback', xact_rollback,
          'blks_read', blks_read, 'blks_hit', blks_hit,
          'blk_read_time', blk_read_time, 'blk_write_time', blk_write_time,
          'tup_inserted', tup_inserted, 'tup_updated', tup_updated
        ) FROM pg_stat_database WHERE datname = 'flashsale_db'),
        'io', (SELECT COALESCE(json_agg(json_build_object(
          'bt', backend_type, 'obj', object, 'ctx', context,
          'writes', writes, 'write_time', write_time,
          'fsyncs', fsyncs, 'fsync_time', fsync_time,
          'reads', reads, 'read_time', read_time
        )), '[]'::json) FROM pg_stat_io WHERE writes > 0 OR fsyncs > 0 OR reads > 0)
      )::text`;
    out[s.id] = JSON.parse(sqlSingle(ctx, pSvc, q));
  }
  return out;
}

function diffPgDeepStats(before, after, createdOrdersPerShard) {
  const res = {};
  for (const sid of Object.keys(after)) {
    const b = before[sid];
    const a = after[sid];
    if (!b || !a) continue;
    const commits = Math.max(1, Number(a.db.xact_commit) - Number(b.db.xact_commit));
    const orders = Math.max(1, Number(createdOrdersPerShard[sid] || commits));
    const walSyncs = Math.max(0, Number(a.wal.sync) - Number(b.wal.sync));
    const walWrites = Math.max(0, Number(a.wal.write) - Number(b.wal.write));
    const walWriteMs = Math.max(0, Number(a.wal.write_time) - Number(b.wal.write_time));
    const walSyncMs = Math.max(0, Number(a.wal.sync_time) - Number(b.wal.sync_time));

    const ioMap = {};
    for (const row of a.io || []) {
      const k = `${row.bt}:${row.obj}:${row.ctx}`;
      const prev = (b.io || []).find((x) => `${x.bt}:${x.obj}:${x.ctx}` === k) || {};
      const dw = Number(row.writes) - Number(prev.writes || 0);
      const df = Number(row.fsyncs) - Number(prev.fsyncs || 0);
      const dr = Number(row.reads) - Number(prev.reads || 0);
      if (dw > 0 || df > 0 || dr > 0) {
        ioMap[k] = {
          writes: dw,
          writeTimeMs: Math.round((Number(row.write_time) - Number(prev.write_time || 0)) * 100) / 100,
          fsyncs: df,
          fsyncTimeMs: Math.round((Number(row.fsync_time) - Number(prev.fsync_time || 0)) * 100) / 100,
          reads: dr,
          readTimeMs: Math.round((Number(row.read_time) - Number(prev.read_time || 0)) * 100) / 100,
        };
      }
    }

    res[sid] = {
      commits,
      rollbacks: Number(a.db.xact_rollback) - Number(b.db.xact_rollback),
      walRecords: Number(a.wal.records) - Number(b.wal.records),
      walFpi: Number(a.wal.fpi) - Number(b.wal.fpi),
      walMiB: Math.round(((Number(a.wal.bytes) - Number(b.wal.bytes)) / 1048576) * 100) / 100,
      walBuffersFull: Number(a.wal.buffers_full) - Number(b.wal.buffers_full),
      walWrites,
      walSyncs,
      walWriteTimeMs: Math.round(walWriteMs * 100) / 100,
      walSyncTimeMs: Math.round(walSyncMs * 100) / 100,
      avgWalWritePerSyncMs: walWrites > 0 ? Math.round((walWriteMs / walWrites) * 1000) / 1000 : 0,
      avgWalSyncPerSyncMs: walSyncs > 0 ? Math.round((walSyncMs / walSyncs) * 1000) / 1000 : 0,
      walSyncPerOrderMs: Math.round((walSyncMs / orders) * 1000) / 1000,
      walWritePerOrderMs: Math.round((walWriteMs / orders) * 1000) / 1000,
      blkReadTimeMs: Math.round((Number(a.db.blk_read_time) - Number(b.db.blk_read_time)) * 100) / 100,
      blkWriteTimeMs: Math.round((Number(a.db.blk_write_time) - Number(b.db.blk_write_time)) * 100) / 100,
      pgStatIo: ioMap,
    };
  }
  return res;
}

async function runInstrumentedBench(ctx, manifest, runName, benchOpts = {}) {
  const activeShards = Object.values(manifest.shards).filter((s) => s.state === 'active');
  const waitHist = Object.fromEntries(activeShards.map((s) => [s.id, { samples: 0, waitEvents: {}, activeTxAgesMs: [], lockWaitAgesMs: [] }]));
  let sampling = false;

  const args = [
    'scripts/multisite/bench-runner.cjs',
    '--suite=f1-perf',
    `--run=${runName}`,
    `--vus=${benchOpts.vus ?? 1000}`,
    `--duration=${benchOpts.duration ?? '30s'}`,
    `--profile=${benchOpts.profile ?? 'c-standard'}`,
    `--supply-mult=${benchOpts.supplyMult ?? 60}`,
    `--buyer-count=${benchOpts.buyerCount ?? 15000}`,
    `--ramp-seconds=${benchOpts.rampSeconds ?? 4}`,
    `--seed=${benchOpts.seed ?? 20261125}`,
    `--reset=${benchOpts.reset ?? 'yes'}`,
    ...(benchOpts.arrivalRate ? [`--arrival-rate=${benchOpts.arrivalRate}`] : []),
  ];

  // Do reset manually first only if we want exact clean before/after PG stats across measured window;
  // or let bench-runner reset first, wait: bench-runner does reset BEFORE starting WAL snapshot!
  // Wait: capturePgDeepStats & captureHostLinuxSnap inside runInstrumentedBench cover reset too if we don't separate them.
  // So do reset separately here, then run bench-runner with --reset=no!
  const resetRes = spawnSync(process.execPath, [
    'scripts/multisite/bench-runner.cjs',
    '--suite=f1-perf',
    `--run=${runName}-warmup-noop`,
    '--vus=1', '--duration=1s',
    `--supply-mult=${benchOpts.supplyMult ?? 60}`,
    `--buyer-count=${benchOpts.buyerCount ?? 15000}`,
    '--reset=yes',
  ], {
    env: { ...process.env, SESSION_SYNTHETIC_BUYERS: 'yes', CHECKOUT_PROFILE: 'yes' },
    encoding: 'utf8',
    timeout: 180000,
  });
  if (resetRes.status !== 0) {
    throw new Error(`Pre-reset failed: ${resetRes.stderr || resetRes.stdout}`);
  }
  // Truncate that 1s noop cleanly
  const { execFileSync: efs } = require('node:child_process');
  for (const s of activeShards) {
    efs('docker', composeArgs(ctx, ['exec', '-T', `pg-${s.id}-${siteShort(s.primarySite)}`, 'psql', '-U', 'postgres', '-d', 'flashsale_db', '-c',
      'TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers RESTART IDENTITY CASCADE;']),
    { env: ctx.env, stdio: 'ignore' });
  }
  const { bootstrapShards } = require('./bootstrap-shards.cjs');
  const baseSupply = { 1: 200, 2: 50, 3: 300, 4: 120, 5: 90, 6: 40, 7: 80, 8: 60 };
  const mult = benchOpts.supplyMult ?? 60;
  await bootstrapShards(ctx, manifest, {
    openWindow: true, resetRights: true, syntheticBuyers: true,
    syntheticBuyerCount: benchOpts.buyerCount ?? 15000, allowResetWithOrders: true,
    supplyBySku: Object.fromEntries(Object.entries(baseSupply).map(([k, v]) => [k, v * mult])),
  });
  for (const site of ['site-j', 'site-s']) {
    for (let i = 0; i < 6; i++) {
      await fetch(`${BASE_URL}/_site/${site}/api/admin/reload-manifest`, { method: 'POST', headers: adminHeaders(ctx) }).catch(() => {});
      await fetch(`${BASE_URL}/_site/${site}/api/admin/invalidate-catalog`, { method: 'POST', headers: adminHeaders(ctx) }).catch(() => {});
      await fetch(`${BASE_URL}/_site/${site}/api/monitor/checkout-profile?reset=1`).catch(() => {});
    }
  }

  const deepBefore = capturePgDeepStats(ctx, activeShards);
  const hostBefore = captureHostLinuxSnap(ctx);

  // Sample pg_stat_activity wait events & Windows CPU during the actual k6 benchmark
  sampling = true;
  const winCpuSamples = [];
  const pollLoop = (async () => {
    await new Promise((r) => setTimeout(r, 4500));
    while (sampling) {
      await Promise.all([
        ...activeShards.map(async (s) => {
          const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
          try {
            const raw = sqlSingle(ctx, pSvc, `
              SELECT COALESCE(json_agg(json_build_object(
                'state', state,
                'wet', COALESCE(wait_event_type, 'CPU'),
                'we', COALESCE(wait_event, 'Running'),
                'xact_ms', COALESCE(ROUND((EXTRACT(EPOCH FROM (clock_timestamp() - xact_start)) * 1000)::numeric, 1), 0)
              )), '[]'::json)::text
              FROM pg_stat_activity
              WHERE datname = 'flashsale_db' AND pid <> pg_backend_pid() AND backend_type = 'client backend' AND state <> 'idle'`);
            const rows = JSON.parse(raw || '[]');
            const h = waitHist[s.id];
            h.samples += 1;
            for (const row of rows) {
              const key = `${row.state}:${row.wet}:${row.we}`;
              h.waitEvents[key] = (h.waitEvents[key] || 0) + 1;
              if (row.xact_ms > 0) h.activeTxAgesMs.push(row.xact_ms);
              if (row.wet === 'Lock' && row.xact_ms > 0) h.lockWaitAgesMs.push(row.xact_ms);
            }
          } catch {}
        }),
        (async () => {
          try {
            const cp = execFileSync('powershell', ['-NoProfile', '-Command', "(Get-Counter '\\Processor(_Total)\\% Processor Time').CounterSamples[0].CookedValue"], { encoding: 'utf8', timeout: 3000 }).trim();
            const val = Number(cp);
            if (Number.isFinite(val)) winCpuSamples.push(Math.round(val * 10) / 10);
          } catch {}
        })(),
      ]);
      await new Promise((r) => setTimeout(r, 750));
    }
  })();

  const runArgs = args.filter((a) => !a.startsWith('--reset=')).concat(['--reset=no']);
  const exitCode = await new Promise((resolve) => {
    const child = spawn(process.execPath, runArgs, {
      env: { ...process.env, SESSION_SYNTHETIC_BUYERS: 'yes', CHECKOUT_PROFILE: 'yes' },
      stdio: 'inherit',
    });
    const t = setTimeout(() => { try { child.kill(); } catch {} }, 300000);
    child.on('exit', (code) => {
      clearTimeout(t);
      resolve(code ?? 1);
    });
  });
  sampling = false;
  await pollLoop.catch(() => {});

  const deepAfter = capturePgDeepStats(ctx, activeShards);
  const hostAfter = captureHostLinuxSnap(ctx);

  if (exitCode !== 0) {
    throw new Error(`F1 run failed (${runName}) with code ${exitCode}`);
  }
  const summary = JSON.parse(fs.readFileSync(path.join(OUT_DIR, `${runName}.json`), 'utf8'));
  const perShardOrders = Object.fromEntries(
    Object.entries(summary.audit?.perShard || {}).map(([sid, s]) => [sid, Number(s.orders || 0)]),
  );
  const deepDelta = diffPgDeepStats(deepBefore, deepAfter, perShardOrders);
  const hostDelta = diffHostLinux(hostBefore, hostAfter);

  const summarizeAges = (arr) => {
    if (!arr.length) return { count: 0, meanMs: 0, maxMs: 0 };
    const sum = arr.reduce((a, b) => a + b, 0);
    return { count: arr.length, meanMs: Math.round((sum / arr.length) * 100) / 100, maxMs: Math.max(...arr) };
  };
  const pgWaitBreakdown = {};
  for (const [sid, h] of Object.entries(waitHist)) {
    pgWaitBreakdown[sid] = {
      pollTicks: h.samples,
      waitEventCounts: h.waitEvents,
      activeTxAges: summarizeAges(h.activeTxAgesMs),
      lockWaitAges: summarizeAges(h.lockWaitAgesMs),
    };
  }

  const report = {
    runName,
    benchSummary: {
      vus: summary.config?.vus,
      duration: summary.config?.duration,
      elapsedMs: summary.elapsedMs,
      observedActiveVUs: summary.observedGenerator?.observedActiveVUs,
      droppedIterations: summary.observedGenerator?.droppedIterations,
      createdOrders: summary.throughput?.createdOrders,
      offeredValidCheckouts: summary.throughput?.offeredValidCheckouts,
      validConfirmRatioPct: summary.throughput?.validConfirmRatioPct,
      wallConfPerSec: summary.throughput?.confirmedPerSec,
      k6ConfPerSec: summary.throughput?.k6ConfirmedPerSec,
      techErrorPct: summary.technicalErrors?.pct,
      catP95Ms: summary.latencyMs?.catalog?.p95,
      coSuccMedMs: summary.latencyMs?.checkoutSuccess?.med,
      coSuccP95Ms: summary.latencyMs?.checkoutSuccess?.p95,
      coSuccP99Ms: summary.latencyMs?.checkoutSuccess?.p99,
      coRejP95Ms: summary.latencyMs?.checkoutReject?.p95,
      loginP95Ms: summary.latencyMs?.login?.p95,
      auditOk: summary.audit?.ok,
    },
    deepPgTelemetry: deepDelta,
    pgWaitEventSampling: pgWaitBreakdown,
    hostAndVmTelemetry: {
      ...hostDelta,
      windowsHostTotalCpuSamplesPct: winCpuSamples,
      windowsHostMeanCpuPct: winCpuSamples.length ? Math.round((winCpuSamples.reduce((a, b) => a + b, 0) / winCpuSamples.length) * 10) / 10 : null,
      containerSnapshots: summary.telemetrySamples,
    },
    nodeApplicationProfiling: summary.checkoutProfileSnap,
  };
  fs.writeFileSync(path.join(OUT_DIR, `${runName}-deep.json`), JSON.stringify(report, null, 2));
  try { fs.unlinkSync(path.join(OUT_DIR, `${runName}-warmup-noop.json`)); fs.unlinkSync(path.join(OUT_DIR, `${runName}-warmup-noop.k6.json`)); } catch {}
  return report;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const cmd = process.argv[2] || 'diagnose';
  const runName = process.argv[3] || 'f1-baseline-cand4a-1000vu';
  const vus = Number(process.argv[4] || 1000);
  const duration = process.argv[5] || '30s';
  const profile = process.argv[6] || 'c-standard';
  const arrivalRate = process.argv[7] ? Number(process.argv[7]) : null;

  const ctx = getContext();
  const manifest = ensureTopology(ctx);

  if (cmd === 'run') {
    const rep = await runInstrumentedBench(ctx, manifest, runName, { vus, duration, profile, arrivalRate });
    console.log(JSON.stringify({ runName, benchSummary: rep.benchSummary, hostAndVmTelemetry: { linuxVmCpu: rep.hostAndVmTelemetry.linuxVmCpu, linuxVmDisks: rep.hostAndVmTelemetry.linuxVmDisks, windowsHostMeanCpuPct: rep.hostAndVmTelemetry.windowsHostMeanCpuPct } }, null, 2));
  } else {
    throw new Error('Usage: node scripts/multisite/run-f1-perf.cjs run <runName> [vus] [duration] [profile]');
  }
}

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exit(1); });
}

module.exports = { runInstrumentedBench };
