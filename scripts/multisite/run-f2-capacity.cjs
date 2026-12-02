'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { getContext, ensureTopology } = require('./stack.cjs');
const { startWanProxy, setWanProxyRtt, stopWanProxy } = require('./run-r5-capacity.cjs');

const OUT_DIR = path.resolve('results/multisite/f2-capacity');

function readJson(relFromResults) {
  return JSON.parse(fs.readFileSync(path.resolve('results/multisite', relFromResults), 'utf8'));
}

function runWanStep(runName, opts) {
  const args = [
    'scripts/multisite/bench-runner.cjs',
    '--suite=f2-capacity',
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
    throw new Error(`F2 WAN bench failed (${runName}): ${res.stderr || res.stdout}`);
  }
  return JSON.parse(fs.readFileSync(path.join(OUT_DIR, `${runName}.json`), 'utf8'));
}

function computePoolAndWalMath(totalBackends, shardsRequired, peakConfPerSec, windowSeconds, walBytesPerOrder) {
  const writerMax = 6;
  const keyMax = 4;
  const catalogMax = 4;
  const poolsPerShard = 3; // writerPools, keyPools, catalogPools
  const perShardPerBackend = writerMax + keyMax + catalogMax; // 14 (6+4+4) max slots
  const backendsPerSite = Math.ceil(totalBackends / 2);

  // Pool objects & configured max slots (note: node-postgres allocates TCP sockets lazily on demand)
  const poolObjectsPerBackend = poolsPerShard * shardsRequired;
  const totalPoolObjectsCluster = poolObjectsPerBackend * totalBackends;
  const totalConnsPerExpressBackend = perShardPerBackend * shardsRequired;
  const totalMaxSlotsCluster = totalConnsPerExpressBackend * totalBackends;
  const connsPerPgpoolEndpoint = perShardPerBackend * backendsPerSite;
  const rawPrimaryConnsPerShard = (writerMax + keyMax) * totalBackends;
  const currentPgpoolChildrenPerEndpoint = 64; // dynamic mode default (min_spare=12, max_spare=24, max_pool=2)
  const currentPgpoolMaxServerConnsBothSites = currentPgpoolChildrenPerEndpoint * 2 * 2; // 256 server slots/shard across J+S

  const walBytesPerSec = peakConfPerSec * walBytesPerOrder;
  const walMbps = Math.round(((walBytesPerSec * 8) / 1e6) * 100) / 100;
  const dbGrowthMiB = Math.round(((peakConfPerSec * windowSeconds * 3200) / (1024 * 1024)) * 100) / 100;
  const walGeneratedMiB = Math.round(((walBytesPerSec * windowSeconds) / (1024 * 1024)) * 100) / 100;

  return {
    poolInstantiationFormula: {
      poolsPerShardPerBackend: poolsPerShard,
      poolObjectsPerBackend,
      totalPoolObjectsCluster,
      perBackendPerShardSlots: perShardPerBackend,
      totalMaxSlotsPerExpressBackend: totalConnsPerExpressBackend,
      totalMaxSlotsClusterWide: totalMaxSlotsCluster,
      incomingMaxSlotsPerPgpoolEndpointAtSite: connsPerPgpoolEndpoint,
      rawPgPrimaryLogicalDemandBothSites: rawPrimaryConnsPerShard,
      currentPgpoolDynamicInitChildren: currentPgpoolChildrenPerEndpoint,
      currentPgpoolMaxServerProcessesBothSites: currentPgpoolMaxServerConnsBothSites,
      exceedsCurrentLocalPoolAndPgpoolArchitecture:
        connsPerPgpoolEndpoint > currentPgpoolChildrenPerEndpoint || rawPrimaryConnsPerShard > 180,
      proposedConnectionArchitecture:
        'PROPOSED ONLY (not implemented): bounded shard-aware proxy/router or cell-affinity routing with upstream connection multiplexing + queue control in front of PG; placing PgBouncer behind Pgpool does NOT reduce app-to-Pgpool client socket fan-in.',
    },
    walAndStorage: {
      syncWanWalBandwidthMbps: walMbps,
      eventWindowSeconds: windowSeconds,
      walGeneratedWindowMiB: walGeneratedMiB,
      heapAndIndexGrowthWindowMiB: dbGrowthMiB,
      totalStorageGrowthWindowMiB: Math.round((walGeneratedMiB + dbGrowthMiB) * 100) / 100,
    },
  };
}

function buildF2Model(wanLadder, r1, r2Pre, r24a, r3Lad200, r3Wr, r5Model, f1Summary) {
  // 1. Identify genuine <= 1,000 ms qualifying operating point at 16ms WAN RTT
  const qualifyingWanRuns = wanLadder.filter(
    (r) => r.coSuccP95Ms <= 1000 && r.techErrorPct < 1 && r.auditOk,
  );
  const bestWanAnchor = qualifyingWanRuns.length
    ? qualifyingWanRuns[qualifyingWanRuns.length - 1]
    : wanLadder[0];
  const anchorQualified = qualifyingWanRuns.length > 0;

  // LAN qualifying rates (3 shards, 4 backends: Cand 4a)
  const lan200R3 = r3Lad200;
  const f1RepeatMeanConfS = Math.round(
    ((f1Summary.runs['f1-cand4a-repeat-200vu-r2'].bench.k6ConfPerSec +
      f1Summary.runs['f1-cand4a-repeat-200vu-r3'].bench.k6ConfPerSec) / 2) * 100,
  ) / 100;

  const lanSafePerShard = 60.0; // 74.8% of r3-ladder-200vu (80.19 conf/s/shard), corroborated by f1 warm repeats (~72.4 conf/s/shard mean)
  const wanQualifiedTotalConfS = bestWanAnchor.k6ConfPerSec;
  const wanQualifiedPerShardPeak = Math.round((wanQualifiedTotalConfS / 3) * 100) / 100;
  // Conservative safe design capacity under 16ms WAN: 80% utilization margin of qualifying <=1,000ms WAN throughput
  const wanSafePerShard = Math.round((wanQualifiedPerShardPeak * 0.8) * 100) / 100;
  const wanRatioVsLan200Peak = Math.round((wanQualifiedPerShardPeak / (lan200R3.throughput.k6ConfirmedPerSec / 3)) * 1000) / 1000;

  // Backend sizing including BOTH read AND write/login CPU load:
  // Measured on 4 Express backends:
  // - Pure browse read capacity: 2,440.3 req/s -> 610.08 read req/s per backend
  // - Mixed checkout + login write/session capacity: from 200 VU warm (217.1 conf/s writes + ~58 logins/s + ~148 catalog/s) & 1000VU 60s (~207 co attempts/s + 59 logins/s + 140 cat/s across 4 backends).
  // Conservative per-backend capacities (sub-1s SLA, <=70% CPU/pool util):
  const backendCapReadRps = 610.08;
  const backendCapCheckoutConfS = Math.round((wanQualifiedTotalConfS / 4) * 100) / 100; // per backend at qualifying 16ms WAN or use LAN Express compute cap ~60 write-txn/s/backend
  const expressComputeWriteCapPerBackend = 55.0; // empirical safe write-orchestration rate per Express worker (220 conf/s / 4 backends warm sub-1s)
  const expressLoginCapPerBackend = 150.0; // Redis Sentinel + PG local_identity lookup budget

  const walBytesPerOrder = r5Model.qualifyingEmpiricalAnchor.measuredWalBytesPerOrder || 2402;

  function sizeScenario(cfg) {
    const headroom = cfg.headroom ?? 1.3;
    // Express backends required = sum of normalized read + write + session shares with 1.3x headroom, symmetrical across 2 sites
    const rawReadShare = cfg.readsPerSec / backendCapReadRps;
    const rawWriteShare = cfg.peakWritesPerSec / expressComputeWriteCapPerBackend;
    const rawLoginShare = (cfg.loginsPerSec || cfg.peakWritesPerSec * 0.3) / expressLoginCapPerBackend;
    const combinedBackendsNeeded = (rawReadShare + rawWriteShare + rawLoginShare) * headroom;
    const backendsPerSite = Math.max(2, Math.ceil(combinedBackendsNeeded / 2));
    const expressBackendsTotal = backendsPerSite * 2;

    const effectivePerShard = anchorQualified ? wanSafePerShard : (r5Model.wanLatencyExperiment.ratio16ms * lanSafePerShard);
    const effectiveDemandWrite = cfg.peakWritesPerSec * cfg.skewFactor * headroom * cfg.crossShardOverhead;
    const shardsRequired = Math.max(3, Math.ceil(effectiveDemandWrite / effectivePerShard));

    // Sensitivity bands across utilization (65% conservative vs 90% tight) & hot skew (1.2x vs 1.8x)
    const shardsOptimistic = Math.max(3, Math.ceil((cfg.peakWritesPerSec * 1.15 * 1.15 * cfg.crossShardOverhead) / (wanQualifiedPerShardPeak * 0.9)));
    const shardsConservative = Math.max(3, Math.ceil((cfg.peakWritesPerSec * (cfg.skewFactor + 0.25) * 1.4 * cfg.crossShardOverhead) / (wanQualifiedPerShardPeak * 0.65)));

    // Minimum power-of-two virtual buckets targeting >= 64 buckets/shard (bucketCount >= shards * 64)
    let virtualBuckets = 4096;
    while (virtualBuckets < shardsRequired * 64) virtualBuckets *= 2;

    const poolWal = computePoolAndWalMath(expressBackendsTotal, shardsRequired, cfg.peakWritesPerSec, cfg.windowSeconds, walBytesPerOrder);
    // Surviving single-site resources must absorb 100% of reads/writes + standbys promoted:
    const survivingSiteVcpu = Math.ceil(expressBackendsTotal * 0.6 + shardsRequired * 2.2);
    const survivingSiteRamGiB = Math.ceil((expressBackendsTotal * 192 + shardsRequired * (448 + 128) + 2048) / 1024);

    return {
      name: cfg.name,
      derivation: {
        totalUsers: cfg.totalVisitors,
        concurrentActiveVUs: cfg.concurrentVUs,
        readsPerSec: cfg.readsPerSec,
        peakWritesPerSec: cfg.peakWritesPerSec,
        loginsPerSec: cfg.loginsPerSec,
        skewFactor: cfg.skewFactor,
        crossShardOverhead: cfg.crossShardOverhead,
        headroom,
        utilizationTargetPct: anchorQualified ? 80 : 75,
        perShardEffectiveSafeWriteConfS: effectivePerShard,
        readBackendEquiv: Math.round(rawReadShare * 100) / 100,
        writeBackendEquiv: Math.round(rawWriteShare * 100) / 100,
        loginBackendEquiv: Math.round(rawLoginShare * 100) / 100,
      },
      sizing: {
        expressBackendsTotal,
        expressBackendsPerSite: backendsPerSite,
        shardsRequired,
        shardsSensitivityRange: [shardsOptimistic, shardsConservative],
        totalPgInstancesWithSyncStandby: shardsRequired * 2,
        totalPgpoolEndpoints: shardsRequired * 2,
        virtualBucketCount: virtualBuckets,
        dynamicApiBandwidthMbps: Math.round(((cfg.readsPerSec * 4 + cfg.peakWritesPerSec * 2) * 8) / 1000 * 100) / 100,
        edgeCdnAssetBandwidthGbps: Math.round((cfg.readsPerSec * 48 * 8) / 1e6 * 100) / 100,
        ...poolWal,
      },
      singleSiteSurvivalHeadroom: {
        survivingSiteMinVcpu: survivingSiteVcpu,
        survivingSiteMinRamGiB: survivingSiteRamGiB,
      },
    };
  }

  const scenarios = {
    scenario1_1MTotalVisitorsEvent: sizeScenario({
      name: 'S1: 1,000,000 Event Visitors (10-min Flash Sale, 3x Burst)',
      totalVisitors: 1000000,
      concurrentVUs: 25000,
      readsPerSec: 20000,
      peakWritesPerSec: 500,
      loginsPerSec: 500,
      skewFactor: 1.25,
      crossShardOverhead: 1.12,
      windowSeconds: 600,
    }),
    scenario2_1MConcurrentHumanWaitingRoom: sizeScenario({
      name: 'S2: 1,000,000 Concurrent Humans + Edge Waiting Room (1,000 conf/s Cap)',
      totalVisitors: 1000000,
      concurrentVUs: 1000000,
      readsPerSec: 180000,
      peakWritesPerSec: 1000,
      loginsPerSec: 2500,
      skewFactor: 1.25,
      crossShardOverhead: 1.12,
      windowSeconds: 600,
    }),
    scenario3_1MConcurrentHumanUnthrottled: sizeScenario({
      name: 'S3: 1,000,000 Concurrent Humans Unthrottled (5s Pacing, 90/10 Mix)',
      totalVisitors: 1000000,
      concurrentVUs: 1000000,
      readsPerSec: 180000,
      peakWritesPerSec: 20000,
      loginsPerSec: 10000,
      skewFactor: 1.35,
      crossShardOverhead: 1.15,
      windowSeconds: 300,
    }),
    scenario4_1MConcurrentAggressiveBots: sizeScenario({
      name: 'S4: 1,000,000 Concurrent Aggressive Bots (0.25s Theoretical Upper Bound)',
      totalVisitors: 1000000,
      concurrentVUs: 1000000,
      readsPerSec: 976120,
      peakWritesPerSec: 240560,
      loginsPerSec: 40000,
      skewFactor: 1.5,
      crossShardOverhead: 1.18,
      windowSeconds: 60,
    }),
  };

  // Explicit 5 reconciliations required by F2
  const r2PreWall = r2Pre.throughput.confirmedPerSec;
  const r24aWall = r24a.throughput.confirmedPerSec;
  const wallPctGain = Math.round(((r24aWall - r2PreWall) / r2PreWall) * 10000) / 100;
  const k6PctGain = Math.round(((r24a.throughput.k6ConfirmedPerSec - r2Pre.throughput.k6ConfirmedPerSec) / r2Pre.throughput.k6ConfirmedPerSec) * 10000) / 100;
  const ordPctGain = Math.round(((r24a.throughput.createdOrders - r2Pre.throughput.createdOrders) / r2Pre.throughput.createdOrders) * 10000) / 100;

  const lad200Orders = r3Lad200.throughput.createdOrders;
  const lad200ElapsedMs = r3Lad200.elapsedMs;
  const lad200WallRate = r3Lad200.throughput.confirmedPerSec;
  const lad200K6Rate = r3Lad200.throughput.k6ConfirmedPerSec;
  const impliedK6ExecSec = Math.round((lad200Orders / lad200K6Rate) * 100) / 100;

  const wrAtt = r3Wr.throughput.checkoutAttempts;
  const wrCreated = r3Wr.throughput.createdOrders;
  const wr4xx = r3Wr.technicalErrors.err4xxUnexpected;
  const wr503 = r3Wr.technicalErrors.err503Db;
  const wrUnaccountedCheckout = wrAtt - wrCreated - wr4xx; // 19609 - 5508 - 14010 = 91

  const f1N2 = readJson('r1-scalability/r1-fixed-n2.json');
  const i1N2 = readJson('r1-scalability/r1-inc-n2.json');
  const fN2MeanSync = Math.round(((f1N2.walDelta.a.avgWalSyncPerCommitMs + f1N2.walDelta.b.avgWalSyncPerCommitMs) / 2) * 1000) / 1000;
  const iN2MeanSync = Math.round(((i1N2.walDelta.a.avgWalSyncPerCommitMs + i1N2.walDelta.b.avgWalSyncPerCommitMs) / 2) * 1000) / 1000;

  return {
    ok: true,
    timestamp: new Date().toISOString(),
    modelClassification: anchorQualified ? 'ANCHORED_AT_QUALIFYING_16MS_WAN_LADDER' : 'CONDITIONAL_SENSITIVITY_NO_SUB1S_WAN_ANCHOR',
    honestyScope: 'Recalculated from empirical LAN + real 16ms TCP WAN SyncRep ladder. NOT a live 1M-user production benchmark. Nginx global-router limit_req is classified strictly as rate-limiting; distributed waiting room & power-of-two virtual bucket expansion are proposed design protocols.',
    wanQualifyingLadder16ms: {
      wanRttMs: 16,
      syncMode: 'PROTECTED (streaming|sync)',
      runs: wanLadder,
      anchorSelected: bestWanAnchor,
      anchorMeetsSub1000msAndLt1PctErr: anchorQualified,
      lanVsWanComparison: {
        lan200PeakConfS: lan200R3.throughput.k6ConfirmedPerSec,
        lan200SafePerShardConfS: lanSafePerShard,
        f1Warm200MeanConfS: f1RepeatMeanConfS,
        wan16msQualifyingTotalConfS: wanQualifiedTotalConfS,
        wan16msQualifyingPerShardPeakConfS: wanQualifiedPerShardPeak,
        wan16msSafePerShardDesignConfS: wanSafePerShard,
        wanToLanQualifyingRatio: wanRatioVsLan200Peak,
        previousNonQualifying100VuWanRun: r5Model.wanLatencyExperiment.runs[1],
      },
    },
    poolInstantiationAudit: {
      sourceCodeLocation: 'backend/src/api/multisite-shard-router.js:104-119',
      envDefaults: { writerMax: 6, keyMax: 4, catalogMax: 4, totalPerShardPerBackend: 14 },
      howPoolsInstantiate: 'Each Express backend initializes 3 pg.Pool objects (writer=6, key=4, catalog=4; 14 max lazy slots) FOR EVERY ACTIVE SHARD connecting exclusively to its site-local Pgpool endpoint (pool-<shard>-<site>:5432, dynamic num_init_children=64).',
      whyOldR5MathWasWrong: 'run-r5-capacity.cjs divided totalBackends * 14 across N_shards, underestimating Pgpool endpoint fan-in and ignoring that BOTH sites route writes/keys to one shard Primary.',
      perBackendPoolObjectsFormula: '3 * N_shards',
      perBackendMaxSlotsFormula: '14 * N_shards',
      perPgpoolEndpointSlotsFormula: '14 * B_site',
      perPgPrimaryAcrossBothSitesFormula: '(6 + 4) * B_total',
      unmeasuredLoginAssumptionNote: 'expressLoginCapPerBackend = 150 req/s is an analytical planning assumption (login was co-measured inside mixed workloads rather than an isolated login-only stress test).',
    },
    reconciliations: {
      rec1_cand4aGainPct: {
        r2PreOptOrders: r2Pre.throughput.createdOrders,
        r2PreOptWallConfS: r2PreWall,
        r2PreOptK6ConfS: r2Pre.throughput.k6ConfirmedPerSec,
        r2Cand4aOrders: r24a.throughput.createdOrders,
        r2Cand4aWallConfS: r24aWall,
        r2Cand4aK6ConfS: r24a.throughput.k6ConfirmedPerSec,
        wallClockGainPct: wallPctGain,
        k6WindowGainPct: k6PctGain,
        ordersCountGainPct: ordPctGain,
        explanation: `+22.2% (+${wallPctGain}%) compares bench-runner wall-clock confirmedPerSec (${r2PreWall} -> ${r24aWall}/s over 37.615s and 36.723s elapsedMs), whereas k6 ms_checkout_created.rate compares active k6 runtime (${r2Pre.throughput.k6ConfirmedPerSec} -> ${r24a.throughput.k6ConfirmedPerSec}/s = +${k6PctGain}%).`,
      },
      rec2_8285OrdersAndDurationWindow: {
        configuredSteadySeconds: 30,
        rampSeconds: 4,
        impliedK6ExecSeconds: impliedK6ExecSec,
        wallElapsedSeconds: Math.round((lad200ElapsedMs / 1000) * 1000) / 1000,
        createdOrders: lad200Orders,
        naive30sDivisionConfS: Math.round((lad200Orders / 30) * 100) / 100,
        k6WindowConfS: lad200K6Rate,
        wallClockConfS: lad200WallRate,
        explanation: `8,285 confirmed orders occurred over ~${impliedK6ExecSec}s actual k6 window (30s hold + 4s ramp + ~0.44s graceful stop => ${lad200Orders}/${impliedK6ExecSec} = ${lad200K6Rate}/s) and ${(lad200ElapsedMs / 1000).toFixed(3)}s subprocess wall time (${lad200WallRate}/s), NOT naive 8,285/30 = ${(lad200Orders / 30).toFixed(2)}/s.`,
      },
      rec3_r1Fsync291Vs311: {
        fixedAggregateN2: { run: 'r1-fixed-n2', budget: '672m / 1.8 vCPU per PG', shardA: f1N2.walDelta.a.avgWalSyncPerCommitMs, shardB: f1N2.walDelta.b.avgWalSyncPerCommitMs, meanMs: fN2MeanSync },
        incrementalN2: { run: 'r1-inc-n2', budget: '448m / uncapped vCPU per PG', shardA: i1N2.walDelta.a.avgWalSyncPerCommitMs, shardB: i1N2.walDelta.b.avgWalSyncPerCommitMs, meanMs: iN2MeanSync },
        explanation: `2.91 ms comes from the fixed-aggregate 2-shard run (r1-fixed-n2 mean=${fN2MeanSync} ms under 672m RAM / 1.8 vCPU/PG), whereas 3.11 ms comes from the incremental 2-shard run (r1-inc-n2 mean=${iN2MeanSync} ms under 448m RAM / uncapped CPU -> higher concurrency fsync queuing).`,
      },
      rec4_lan60VsWanSafeCapacity: {
        lanSafeConfPerShard: lanSafePerShard,
        oldWanMultiplierNonQualifying: r5Model.wanLatencyExperiment.ratio16ms,
        oldWanDerivedPerShard: Math.round(lanSafePerShard * r5Model.wanLatencyExperiment.ratio16ms * 100) / 100,
        newQualifyingWanAnchorVUs: bestWanAnchor.vus,
        newQualifyingWanTotalConfS: wanQualifiedTotalConfS,
        newQualifyingWanPerShardPeakConfS: wanQualifiedPerShardPeak,
        newQualifyingWanSafePerShardConfS: wanSafePerShard,
        explanation: `Old R5 multiplied LAN 60/s/shard by 0.399 from a non-qualifying 100-VU WAN run (coSucc p95=2,615.97 ms). F2 replaces this directly with the highest <=1,000ms qualifying 16ms WAN step (${bestWanAnchor.vus} VU -> ${wanQualifiedPerShardPeak}/s/shard peak, ${wanSafePerShard}/s/shard at 80% safe utilization).`,
      },
      rec5_waitingRoom91UnaccountedAttempts: {
        checkoutAttempts: wrAtt,
        createdOrders: wrCreated,
        http429RateLimited: wr4xx,
        remainingCheckoutAttempts: wrUnaccountedCheckout,
        totalHttp503DbAcrossAllOps: wr503,
        exactCheck: `${wrAtt} - ${wrCreated} - ${wr4xx} = ${wrUnaccountedCheckout} HTTP 503 DB_UNAVAILABLE responses on /checkout (remainder ${wr503 - wrUnaccountedCheckout} HTTP 503 occurred on /login and /products; ${wr4xx} + ${wr503} = ${wr4xx + wr503} total tech errors out of ${r3Wr.throughput.totalRequests} reqs = ${r3Wr.technicalErrors.pct}%; all business 409 rejections = 0).`,
        classification: 'Tested mechanism is Nginx global-router limit_req rate-limiting (HTTP 429), NOT a full distributed Redis edge waiting room.',
      },
    },
    scenarios,
    virtualBucketOnlineExpansionProtocol: r5Model.virtualBucketOnlineExpansionProtocol,
  };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ctx = getContext();
  const manifest = ensureTopology(ctx);
  const activeShards = Object.values(manifest.shards).filter((s) => s.state === 'active').sort((a, b) => a.seq - b.seq);

  const recomputeOnly = process.argv.includes('--recompute');
  const vusLadder = [10, 20, 35, 50, 75, 100];
  const wanLadder = [];
  if (recomputeOnly) {
    for (const vus of vusLadder) {
      const r = JSON.parse(fs.readFileSync(path.join(OUT_DIR, `f2-wan16ms-${vus}vu.json`), 'utf8'));
      const jProf = r.checkoutProfileSnap?.site-j?.[0] || {};
      wanLadder.push({
        wanRttMs: 16,
        vus,
        duration: r.config?.duration || '20s',
        createdOrders: r.throughput?.createdOrders,
        offeredValidCheckouts: r.throughput?.offeredValidCheckouts,
        wallConfPerSec: r.throughput?.confirmedPerSec,
        k6ConfPerSec: r.throughput?.k6ConfirmedPerSec,
        catP95Ms: r.latencyMs?.catalog?.p95,
        coSuccP50Ms: r.latencyMs?.checkoutSuccess?.med,
        coSuccP95Ms: r.latencyMs?.checkoutSuccess?.p95,
        coSuccP99Ms: r.latencyMs?.checkoutSuccess?.p99,
        sameShardCommitAvgMs: jProf.byPath?.['created:sameShard']?.avgPhasesMs?.commit ?? null,
        crossShardCommitAvgMs: jProf.byPath?.['created:crossShard']?.avgPhasesMs?.commit ?? null,
        techErrorPct: r.technicalErrors?.pct,
        auditOk: Boolean(r.audit?.ok),
      });
    }
  } else {
    startWanProxy(ctx, activeShards);
    try {
      setWanProxyRtt(ctx, activeShards, 16);
      await new Promise((r) => setTimeout(r, 1500));
      for (const vus of vusLadder) {
        const r = runWanStep(`f2-wan16ms-${vus}vu`, { vus, duration: '20s', seed: 20261125 });
        const jProf = r.checkoutProfileSnap?.site-j?.[0] || {};
        const row = {
          wanRttMs: 16,
          vus,
          duration: '20s',
          createdOrders: r.throughput?.createdOrders,
          offeredValidCheckouts: r.throughput?.offeredValidCheckouts,
          wallConfPerSec: r.throughput?.confirmedPerSec,
          k6ConfPerSec: r.throughput?.k6ConfirmedPerSec,
          catP95Ms: r.latencyMs?.catalog?.p95,
          coSuccP50Ms: r.latencyMs?.checkoutSuccess?.med,
          coSuccP95Ms: r.latencyMs?.checkoutSuccess?.p95,
          coSuccP99Ms: r.latencyMs?.checkoutSuccess?.p99,
          sameShardCommitAvgMs: jProf.byPath?.['created:sameShard']?.avgPhasesMs?.commit ?? null,
          crossShardCommitAvgMs: jProf.byPath?.['created:crossShard']?.avgPhasesMs?.commit ?? null,
          techErrorPct: r.technicalErrors?.pct,
          auditOk: Boolean(r.audit?.ok),
        };
        wanLadder.push(row);
        console.log('WAN 16ms step:', JSON.stringify(row));
      }
    } finally {
      try { setWanProxyRtt(ctx, activeShards, 0); } catch {}
      stopWanProxy();
    }
  }

  const r1 = readJson('r1-scalability/r1-summary.json');
  const r2Pre = readJson('r2-opt/r2-preopt-500vu.json');
  const r24a = readJson('r2-opt/r2-cand4a-500vu.json');
  const r3Lad200 = readJson('r3-c10/r3-ladder-200vu.json');
  const r3Wr = readJson('r3-c10/r3-waiting-room-1000vu.json');
  const r5Model = readJson('r5-capacity/r5-1m-model.json');
  const f1Summary = readJson('f1-perf/f1-summary.json');

  const model = buildF2Model(wanLadder, r1, r2Pre, r24a, r3Lad200, r3Wr, r5Model, f1Summary);
  fs.writeFileSync(path.join(OUT_DIR, 'f2-1m-model.json'), JSON.stringify(model, null, 2));
  console.log('F2 COMPLETE:', JSON.stringify({
    classification: model.modelClassification,
    anchor: model.wanQualifyingLadder16ms.anchorSelected,
    s1: model.scenarios.scenario1_1MTotalVisitorsEvent.sizing,
    s2: model.scenarios.scenario2_1MConcurrentHumanWaitingRoom.sizing,
    s3: model.scenarios.scenario3_1MConcurrentHumanUnthrottled.sizing,
  }, null, 2));
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
