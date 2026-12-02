'use strict';

const fs = require('node:fs');
const path = require('node:path');

function main() {
  const c10 = JSON.parse(fs.readFileSync(path.resolve('results/multisite/c10-bench/c10-summary.json'), 'utf8'));
  const cand3a1000 = JSON.parse(fs.readFileSync(path.resolve('results/multisite/c9-cand3/cand3a-1000vu-std-ramped.json'), 'utf8'));

  const findRun = (name) => c10.runsSummary.find((r) => r.run === name);
  const r1000_1 = findRun('c10-1000vu-r1');
  const r1000_2 = findRun('c10-1000vu-r2');
  const rBrowse = findRun('c10-1000vu-browse');
  const rHot = findRun('c10-200vu-c-hot');
  const rSkew = findRun('c10-200vu-c-hot-skew');

  // Calibrated per-unit empirical capacities (observed on 3 shards, 2+2 Express, 12 vCPU / 15.48 GiB Docker host)
  const measured = {
    baselineShards: 3,
    baselineBackendsTotal: 4, // 2 Site J + 2 Site S
    browse1000RpsTotal: rBrowse.rps, // 3158.17 req/s
    perBackendReadRps: Math.round((rBrowse.rps / 4) * 100) / 100, // ~789.5 req/s
    peak3ShardConfirmedPerSec: cand3a1000.throughput.confirmedPerSec, // 214.92 conf/s
    sustained1000VuConfirmedPerSecMean: Math.round(((r1000_1.confirmedPerSec + r1000_2.confirmedPerSec) / 2) * 100) / 100,
    sustained1000VuTotalRpsMean: Math.round(((r1000_1.rps + r1000_2.rps) / 2) * 100) / 100,
    perShardPeakConfirmedPerSec: Math.round((cand3a1000.throughput.confirmedPerSec / 3) * 100) / 100, // ~71.64/s
    safeDesignPerShardConfirmedPerSec: 60, // Keeps primary CPU <=75% instead of 96% tail saturation
    hotSku3ShardConfirmedPerSec: rHot.confirmedPerSec,
    skew3ShardConfirmedPerSec: rSkew.confirmedPerSec,
    walBytesPerOrderEstimate: 1536, // order + order_items + buyer_quota + key_bindings + indexes WAL footprint
    assetPayloadBytesAvg: 48000, // ~48 KB avg storefront HTML/JS/CSS/WebP bundle hit per visitor
  };

  const scenario = (name, { totalVisitors, concurrentVUs, readsPerSec, peakWritesPerSec, skewFactor = 1.25, headroom = 1.3 }) => {
    const rawReadBackends = Math.ceil((readsPerSec * headroom) / measured.perBackendReadRps);
    const backendsPerSite = Math.max(2, Math.ceil(rawReadBackends / 2));
    const totalBackends = backendsPerSite * 2;

    const rawShards = Math.ceil((peakWritesPerSec * skewFactor) / measured.safeDesignPerShardConfirmedPerSec);
    const recommendedShards = Math.max(3, rawShards);
    const totalPgNodes = recommendedShards * 2; // 1 primary + 1 sync cross-site standby
    const totalPgpools = recommendedShards * 2; // 1 per site per shard
    const bucketsRecommendation = recommendedShards > 64 ? 65536 : 4096;

    const syncWalMbps = Math.round(((peakWritesPerSec * measured.walBytesPerOrderEstimate * 8) / 1e6) * 100) / 100;
    const cdnEdgeGbps = Math.round(((readsPerSec * measured.assetPayloadBytesAvg * 8) / 1e9) * 100) / 100;

    // Single-site survival (DR-S04 / DR-S05): surviving site holds 100% of shard primaries + backends
    const survivingSiteVcpuEstimate = Math.ceil(recommendedShards * 1.5 + totalBackends * 0.5 + 8);
    const survivingSiteRamGbEstimate = Math.ceil(recommendedShards * 1.5 + totalBackends * 0.25 + 8);

    return {
      name,
      assumptions: { totalVisitors, concurrentVUs, readsPerSec, peakWritesPerSec, skewFactor, headroom },
      sizing: {
        expressBackendsTotal: totalBackends,
        expressBackendsPerSite: backendsPerSite,
        shardsRequired: recommendedShards,
        totalPgInstancesWithSyncStandby: totalPgNodes,
        totalPgpoolEndpoints: totalPgpools,
        virtualBucketCount: bucketsRecommendation,
        syncWanWalBandwidthMbps: syncWalMbps,
        edgeCdnBandwidthGbps: cdnEdgeGbps,
      },
      singleSiteSurvivalHeadroom: {
        survivingSiteMinVcpu: survivingSiteVcpuEstimate,
        survivingSiteMinRamGiB: survivingSiteRamGbEstimate,
        degradedBehavior: 'Standby remote flush paused; primaries run single-site DEGRADED with higher local commit headroom until peer rejoins via pg_rewind.',
      },
    };
  };

  // Model 1: 1,000,000 Total Flash Sale Visitors across a 10-minute (600s) burst window, 3x peak factor, 10% buyer conversion, 4 reads/visitor
  const model1MTotalVisitors = scenario('1,000,000 Total Visitors (10-min Flash Sale Event, 3x Peak)', {
    totalVisitors: 1000000,
    concurrentVUs: 25000,
    readsPerSec: 20000, // 1M * 4 reads / 600s * 3x peak = 20,000 read/s
    peakWritesPerSec: 500, // 1M * 10% buyers / 600s * 3x peak = 500 checkouts/s (bounded to ~500-1500/s burst)
    skewFactor: 1.25,
    headroom: 1.3,
  });

  // Model 2A: 1,000,000 Concurrent Active Human VUs (5s human think cadence -> 200,000 req/s, 10% write / 90% browse)
  const model1MConcurrentHuman = scenario('1,000,000 Concurrent Active VUs (5s human think cadence, 90/10 mix)', {
    totalVisitors: 1000000,
    concurrentVUs: 1000000,
    readsPerSec: 180000,
    peakWritesPerSec: 20000,
    skewFactor: 1.25,
    headroom: 1.3,
  });

  // Model 2B: 1,000,000 Concurrent Aggressive k6-Paced VUs (linear extrapolation of measured 1000-VU k6 standard rate)
  const model1MConcurrentAggressive = scenario('1,000,000 Concurrent Synthetic VUs (0.25s k6 pacing, linear extrapolation)', {
    totalVisitors: 1000000,
    concurrentVUs: 1000000,
    readsPerSec: Math.round(measured.sustained1000VuTotalRpsMean * 0.8 * 1000),
    peakWritesPerSec: Math.round(measured.sustained1000VuConfirmedPerSecMean * 1000),
    skewFactor: 1.25,
    headroom: 1.3,
  });

  const outDir = path.resolve('results/multisite/c12-capacity');
  fs.mkdirSync(outDir, { recursive: true });
  const report = {
    ok: true,
    timestamp: new Date().toISOString(),
    measuredBaseline: measured,
    models: [model1MTotalVisitors, model1MConcurrentHuman, model1MConcurrentAggressive],
    admissionControlGuidance: {
      note: 'For limited inventory (e.g. 940 total units across 8 SKUs), edge waiting-room/token admission caps active checkout queue to N_shards * 60 conf/s, absorbing 1M browser VUs at Nginx/CDN + Redis cache without saturating PostgreSQL.',
      uncertaintyBands: [
        'Measured single-host container saturation underestimates cross-datacenter WAN latency (Site J<->Site S real RTT ~12-18ms adds ~1 sync WAL RTT to commit latency unless batch-pipelined or async standby chosen).',
        'Single-SKU extreme hot contention serializes per-shard row locks (~35-45/s/shard); buyer-affinity escrow splits hot SKUs linearly across N shards.',
      ],
    },
  };

  fs.writeFileSync(path.join(outDir, 'c12-1m-model.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main();
