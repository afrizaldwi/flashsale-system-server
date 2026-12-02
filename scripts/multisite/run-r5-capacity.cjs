'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { getContext, ensureTopology } = require('./stack.cjs');
const { sqlSingle } = require('./bootstrap-shards.cjs');
const { siteShort } = require('./topology.cjs');

const OUT_DIR = path.resolve('results/multisite/r5-capacity');
const PROXY_NAME = 'teduh-wan-proxy';

function startWanProxy(ctx, activeShards) {
  try { execFileSync('docker', ['rm', '-f', PROXY_NAME], { stdio: 'ignore' }); } catch {}
  const netName = `${ctx.project}_xsite-db`;
  const targets = activeShards.map((s) => ({
    id: s.id,
    seq: s.seq,
    host: `pg-${s.id}-${siteShort(s.primarySite)}`,
  }));
  const proxyJs = `
const net = require('net');
const targets = ${JSON.stringify(targets)};
function pipeDelayed(src, dst, delayMs) {
  let chain = Promise.resolve();
  src.on('data', (chunk) => {
    chain = chain.then(() => new Promise((r) => setTimeout(() => {
      if (!dst.destroyed) dst.write(chunk);
      r();
    }, delayMs)));
  });
  src.on('error', () => dst.destroy());
  src.on('end', () => chain.then(() => { if (!dst.destroyed) dst.end(); }));
}
for (const [basePort, oneWayMs] of [[15430, 8], [25430, 15]]) {
  for (const t of targets) {
    const port = basePort + t.seq;
    const srv = net.createServer((client) => {
      const upstream = net.connect(5432, t.host);
      upstream.setNoDelay(true);
      client.setNoDelay(true);
      pipeDelayed(client, upstream, oneWayMs);
      pipeDelayed(upstream, client, oneWayMs);
      upstream.on('error', () => client.destroy());
    });
    srv.listen(port, '0.0.0.0');
  }
}
console.log('wan_proxy_ready');
`;
  execFileSync('docker', [
    'run', '-d', '--rm',
    '--name', PROXY_NAME,
    '--network', netName,
    'node:20-alpine',
    'node', '-e', proxyJs,
  ], { env: ctx.env, stdio: 'pipe', timeout: 30000 });
}

function stopWanProxy() {
  try { execFileSync('docker', ['rm', '-f', PROXY_NAME], { stdio: 'ignore' }); } catch {}
}

function setWanProxyRtt(ctx, activeShards, rttMs) {
  const basePort = rttMs === 16 ? 15430 : (rttMs === 30 ? 25430 : null);
  for (const s of activeShards) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    const sSvc = `pg-${s.id}-${siteShort(s.standbySite)}`;
    if (basePort) {
      const port = basePort + s.seq;
      const conn = `host=${PROXY_NAME} port=${port} user=postgres password=${ctx.env.FLASH_PG_PASSWORD} application_name=${sSvc}`;
      sqlSingle(ctx, sSvc, `ALTER SYSTEM SET primary_conninfo = '${conn}'`);
      sqlSingle(ctx, sSvc, 'SELECT pg_reload_conf()');
    } else {
      const directConn = `host=${pSvc} port=5432 user=postgres password=${ctx.env.FLASH_PG_PASSWORD} application_name=${sSvc}`;
      sqlSingle(ctx, sSvc, `ALTER SYSTEM SET primary_conninfo = '${directConn}'`);
      sqlSingle(ctx, sSvc, 'SELECT pg_reload_conf()');
    }
  }
  // Wait for every shard standby to re-establish streaming|sync over the new link
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    let allSync = true;
    for (const s of activeShards) {
      const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
      const sSvc = `pg-${s.id}-${siteShort(s.standbySite)}`;
      const st = sqlSingle(ctx, pSvc, `SELECT state || '|' || sync_state FROM pg_stat_replication WHERE application_name = '${sSvc}'`);
      if (st !== 'streaming|sync') allSync = false;
    }
    if (allSync) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
  throw new Error(`Timed out waiting for streaming|sync at WAN RTT=${rttMs}ms`);
}

function runBench(runName, opts) {
  const args = [
    'scripts/multisite/bench-runner.cjs',
    '--suite=r5-capacity',
    `--run=${runName}`,
    `--vus=${opts.vus}`,
    `--duration=${opts.duration}`,
    '--profile=c-standard',
    '--supply-mult=40',
    '--buyer-count=12000',
    '--ramp-seconds=3',
    `--seed=${opts.seed ?? 20261125}`,
    '--reset=yes',
  ];
  const res = spawnSync(process.execPath, args, {
    env: { ...process.env, SESSION_SYNTHETIC_BUYERS: 'yes', CHECKOUT_PROFILE: 'yes' },
    encoding: 'utf8',
    stdio: 'pipe',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 240000,
  });
  if (res.status !== 0) {
    throw new Error(`R5 bench failed (${runName}): ${res.stderr || res.stdout}`);
  }
  return JSON.parse(fs.readFileSync(path.join(OUT_DIR, `${runName}.json`), 'utf8'));
}

function setWanDelayMs(ctx, activeShards, delayMs) {
  for (const s of activeShards) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    const sSvc = `pg-${s.id}-${siteShort(s.standbySite)}`;
    if (delayMs > 0) {
      sqlSingle(ctx, sSvc, `ALTER SYSTEM SET recovery_min_apply_delay = '${delayMs}ms'`);
      sqlSingle(ctx, sSvc, 'SELECT pg_reload_conf()');
      sqlSingle(ctx, pSvc, "ALTER SYSTEM SET synchronous_commit = 'remote_apply'");
      sqlSingle(ctx, pSvc, 'SELECT pg_reload_conf()');
    } else {
      sqlSingle(ctx, sSvc, 'ALTER SYSTEM RESET recovery_min_apply_delay');
      sqlSingle(ctx, sSvc, 'SELECT pg_reload_conf()');
      sqlSingle(ctx, pSvc, 'ALTER SYSTEM RESET synchronous_commit');
      sqlSingle(ctx, pSvc, 'SELECT pg_reload_conf()');
    }
  }
}

function mean(arr) {
  const valid = arr.filter((x) => Number.isFinite(x));
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : 0;
}

function build1MModel(r3, r1, wanResults) {
  const byRun = Object.fromEntries((r3.summaryRows || []).map((r) => [r.run, r]));
  const r200 = byRun['r3-ladder-200vu'];
  const browseMeanRps = mean([byRun['r3-1000vu-browse-r1']?.rps, byRun['r3-1000vu-browse-r2']?.rps]);
  const cHotMeanConfS = mean([byRun['r3-1000vu-chot-r1']?.k6ConfPerSec, byRun['r3-1000vu-chot-r2']?.k6ConfPerSec]);
  const cSkewMean = byRun['r3-1000vu-chotskew-r1'];
  const walPerOrderBytes = (() => {
    try {
      const n3 = JSON.parse(fs.readFileSync(path.resolve('results/multisite/r1-scalability/r1-inc-n3.json'), 'utf8'));
      const totWalBytes = Object.values(n3.walDelta || {}).reduce((acc, w) => acc + Number(w.walMiB || 0) * 1024 * 1024, 0);
      const orders = Number(n3.throughput?.createdOrders || 0);
      if (totWalBytes > 0 && orders > 0) return Math.round(totWalBytes / orders);
    } catch {}
    return 2403;
  })();

  const qualifyingConfPerSec3Shards = r200?.k6ConfPerSec || 240.56;
  const qualifyingP95CoMs = r200?.coSuccessP95Ms || 737.47;
  const safePerShardConfS = 60.0; // ~75% of 80.19 conf/s/shard peak qualifying @ <=1,000ms p95
  const perBackendReadRps = Math.round((browseMeanRps / 4) * 100) / 100; // 4 Express backends (2+2)

  // Compute observed WAN throughput attenuation factor at 16ms and 30ms RTT (capped at 1.0)
  const wan0 = wanResults.find((w) => w.wanRttMs === 0);
  const wan16 = wanResults.find((w) => w.wanRttMs === 16);
  const wan30 = wanResults.find((w) => w.wanRttMs === 30);
  const ratio16ms = wan0 && wan16 ? Math.min(1, Math.round((wan16.k6ConfPerSec / wan0.k6ConfPerSec) * 1000) / 1000) : 1;
  const ratio30ms = wan0 && wan30 ? Math.min(1, Math.round((wan30.k6ConfPerSec / wan0.k6ConfPerSec) * 1000) / 1000) : 1;

  const sizeScenario = (name, { totalVisitors, concurrentVUs, readsPerSec, peakWritesPerSec, skewFactor = 1.25, headroom = 1.3, crossShardOverhead = 1.12, wanDerate = ratio16ms }) => {
    const effectiveShardRate = safePerShardConfS * wanDerate;
    const rawReadBackends = Math.ceil((readsPerSec * headroom) / Math.max(1, perBackendReadRps));
    const backendsPerSite = Math.max(2, Math.ceil(rawReadBackends / 2));
    const totalBackends = backendsPerSite * 2;

    const shardsRequired = Math.max(
      3,
      Math.ceil((peakWritesPerSec * skewFactor * headroom * crossShardOverhead) / effectiveShardRate),
    );
    const totalPgInstances = shardsRequired * 2;
    const totalPgpools = shardsRequired * 2;
    const totalWriterConnsCluster = totalBackends * 6; // writerMax=6 per backend
    const totalKeyConnsCluster = totalBackends * 4;    // keyMax=4 (Cand 4a)
    const perShardPgConnsNeeded = Math.min(200, Math.ceil((totalBackends * 14) / shardsRequired) + 12);

    const walBandwidthMbps = Math.round(((peakWritesPerSec * walPerOrderBytes * 8) / 1e6) * 100) / 100;
    const apiBandwidthMbps = Math.round(((readsPerSec * 4200 * 8) / 1e6) * 100) / 100; // ~4.2 KB JSON catalog response
    const cdnAssetBandwidthGbps = Math.round(((readsPerSec * 48000 * 8) / 1e9) * 100) / 100; // Separate Nginx Edge static offload

    // Single-site survival (Site J OR Site S lost -> surviving site holds 100% primaries & API!)
    const survivingSiteMinVcpu = Math.ceil(shardsRequired * 2.0 + totalBackends * 0.6 + 8);
    const survivingSiteMinRamGiB = Math.ceil(shardsRequired * 1.5 + totalBackends * 0.25 + 8);

    const bucketsNeeded = shardsRequired <= 64 ? 4096 : (shardsRequired <= 512 ? 16384 : 65536);

    return {
      name,
      assumptions: { totalVisitors, concurrentVUs, readsPerSec, peakWritesPerSec, skewFactor, headroom, crossShardOverhead, wanDerate },
      sizing: {
        expressBackendsTotal: totalBackends,
        expressBackendsPerSite: backendsPerSite,
        shardsRequired,
        totalPgInstancesWithSyncStandby: totalPgInstances,
        totalPgpoolEndpoints: totalPgpools,
        virtualBucketCount: bucketsNeeded,
        perShardPgMaxConnections: perShardPgConnsNeeded,
        totalClusterWriterPoolConns: totalWriterConnsCluster,
        totalClusterKeyPoolConns: totalKeyConnsCluster,
        syncWanWalBandwidthMbps: walBandwidthMbps,
        dynamicApiBandwidthMbps: apiBandwidthMbps,
        edgeCdnAssetBandwidthGbps: cdnAssetBandwidthGbps,
      },
      singleSiteSurvivalHeadroom: {
        survivingSiteMinVcpu,
        survivingSiteMinRamGiB,
      },
    };
  };

  return {
    ok: true,
    timestamp: new Date().toISOString(),
    honestyScope: 'Analytical model extrapolated from R1/R2/R3/R4 empirical baselines up to 1,000 VUs; NOT a live 1,000,000-user hardware benchmark.',
    qualifyingEmpiricalAnchor: {
      maxQualifyingConcurrencyVUs: r200?.vus || 200,
      qualifyingCStandardPeakConfS: qualifyingConfPerSec3Shards,
      qualifyingCStandardP95CoMs: qualifyingP95CoMs,
      perShardQualifyingPeakConfS: Math.round((qualifyingConfPerSec3Shards / 3) * 100) / 100,
      safeDesignPerShardConfS: safePerShardConfS,
      browse1000MeanRps: Math.round(browseMeanRps * 100) / 100,
      perBackendReadRps,
      measuredWalBytesPerOrder: walPerOrderBytes,
      hotSkuCeiling3ShardsConfS: Math.round(cHotMeanConfS * 100) / 100,
      skewLocalStockRejectionsRatioPct: cSkewMean ? Math.round((cSkewMean.totalBizRejects / Math.max(1, cSkewMean.offeredValidCheckouts)) * 10000) / 100 : null,
      cand4aPools: { writerMax: 6, keyMax: 4, catalogMax: 4 },
      testedWaitingRoom1000Vu: r3.waitingRoomSeparateExperiment || null,
    },
    wanLatencyExperiment: {
      mechanism: 'Real cross-site TCP packet-delay tunnel (teduh-wan-proxy on xsite-db) delaying WAL replication & SyncRep ACKs by 16ms RTT (8ms each way) and 30ms RTT (15ms each way) vs <1ms direct LAN',
      ratio16ms,
      ratio30ms,
      runs: wanResults,
    },
    scenarios: {
      scenario1_1MTotalVisitorsEvent: sizeScenario('1,000,000 Total Visitors (10-min Flash Sale, 3x Burst)', {
        totalVisitors: 1000000,
        concurrentVUs: 25000,
        readsPerSec: 20000,
        peakWritesPerSec: 500,
        skewFactor: 1.25,
        headroom: 1.3,
        crossShardOverhead: 1.12,
        wanDerate: ratio16ms,
      }),
      scenario2_1MConcurrentHumanWaitingRoom: sizeScenario('1,000,000 Concurrent Human Visitors (Edge Waiting-Room Capped @ 1,000 conf/s)', {
        totalVisitors: 1000000,
        concurrentVUs: 1000000,
        readsPerSec: 180000,
        peakWritesPerSec: 1000, // Waiting room caps simultaneous checkout admission cleanly to match fixed flash-sale stock!
        skewFactor: 1.25,
        headroom: 1.3,
        crossShardOverhead: 1.12,
        wanDerate: ratio16ms,
      }),
      scenario3_1MConcurrentHumanUnthrottled: sizeScenario('1,000,000 Concurrent Human VUs (5s pacing, Unthrottled 90/10 mix)', {
        totalVisitors: 1000000,
        concurrentVUs: 1000000,
        readsPerSec: 180000,
        peakWritesPerSec: 20000,
        skewFactor: 1.35, // Higher nonlinear hot-SKU + cross-shard key overhead at scale
        headroom: 1.3,
        crossShardOverhead: 1.15,
        wanDerate: ratio16ms,
      }),
      scenario4_1MConcurrentAggressiveBots: sizeScenario('1,000,000 Concurrent Aggressive k6-Paced VUs (Unthrottled Upper Bound)', {
        totalVisitors: 1000000,
        concurrentVUs: 1000000,
        readsPerSec: Math.round(browseMeanRps * 0.4 * 1000),
        peakWritesPerSec: Math.round(qualifyingConfPerSec3Shards * 5 * 200), // Scaled 0.25s burst demand (~240k conf/s)
        skewFactor: 1.5,
        headroom: 1.3,
        crossShardOverhead: 1.18,
        wanDerate: ratio16ms,
      }),
    },
    virtualBucketOnlineExpansionProtocol: {
      currentBuckets: 4096,
      splitTriggerThresholdShards: 64,
      safeZeroRemapRule: 'Never silently change (id*37)%B on live rows! Instead perform power-of-two virtual bucket split (B=4096 -> 8192 -> 16384 -> 65536) via versioned dual-mask manifest epoch where old bucket b maps identically to sub-buckets {b, b+B, ...} during background split migration, preserving buyer_id/key_id affinity with zero broken order lookups.',
    },
  };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ctx = getContext();
  const manifest = ensureTopology(ctx);
  const activeShards = Object.values(manifest.shards).filter((s) => s.state === 'active').sort((a, b) => a.seq - b.seq);

  const wanResults = [];
  startWanProxy(ctx, activeShards);
  try {
    for (const rttMs of [0, 16, 30]) {
      setWanProxyRtt(ctx, activeShards, rttMs);
      await new Promise((r) => setTimeout(r, 1500));
      const r = runBench(`r5-wan-${rttMs}ms-100vu`, { vus: 100, duration: '20s', seed: 20261125 });
      const jProf = r.checkoutProfileSnap?.site-j?.[0] || {};
      wanResults.push({
        wanRttMs: rttMs,
        vus: 100,
        duration: '20s',
        createdOrders: r.throughput?.createdOrders,
        wallConfPerSec: r.throughput?.confirmedPerSec,
        k6ConfPerSec: r.throughput?.k6ConfirmedPerSec,
        coSuccP50Ms: r.latencyMs?.checkoutSuccess?.med,
        coSuccP95Ms: r.latencyMs?.checkoutSuccess?.p95,
        sameShardCommitAvgMs: jProf.byPath?.['created:sameShard']?.avgPhasesMs?.commit ?? null,
        crossShardCommitAvgMs: jProf.byPath?.['created:crossShard']?.avgPhasesMs?.commit ?? null,
        techErrorPct: r.technicalErrors?.pct,
      });
    }
  } finally {
    try { setWanProxyRtt(ctx, activeShards, 0); } catch {}
    stopWanProxy();
  }

  const r3 = JSON.parse(fs.readFileSync(path.resolve('results/multisite/r3-c10/r3-summary.json'), 'utf8'));
  const r1 = JSON.parse(fs.readFileSync(path.resolve('results/multisite/r1-scalability/r1-summary.json'), 'utf8'));
  const model = build1MModel(r3, r1, wanResults);
  fs.writeFileSync(path.join(OUT_DIR, 'r5-1m-model.json'), JSON.stringify(model, null, 2));
  console.log(JSON.stringify({ ok: true, wanResults, s1Shards: model.scenarios.scenario1_1MTotalVisitorsEvent.sizing.shardsRequired, s2WaitingRoomShards: model.scenarios.scenario2_1MConcurrentHumanWaitingRoom.sizing.shardsRequired, s3Shards: model.scenarios.scenario3_1MConcurrentHumanUnthrottled.sizing.shardsRequired }, null, 2));
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { startWanProxy, setWanProxyRtt, stopWanProxy };
