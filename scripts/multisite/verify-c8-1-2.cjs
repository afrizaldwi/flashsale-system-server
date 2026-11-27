'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { getContext, ensureTopology } = require('./stack.cjs');
const { buildInitialManifest, renderShardsCompose } = require('./topology.cjs');
const { collectClusterMetrics, evaluateDecision, defaultPolicy, runSingleControllerStep } = require('./db-scaler.cjs');

async function main() {
  const ctx = getContext();
  ensureTopology(ctx);
  const out1 = path.resolve('results/multisite/c8-1-manifest');
  const out2 = path.resolve('results/multisite/c8-2-policy');
  fs.mkdirSync(out1, { recursive: true });
  fs.mkdirSync(out2, { recursive: true });

  // C8.1: Configurable N-shard deterministic manifest & bounds tests (min=2, default=3, max configurable)
  assert.throws(() => buildInitialManifest({ initialShards: 1, minShards: 2, maxShards: 4 }), /Invalid initial shard count/);
  assert.throws(() => buildInitialManifest({ initialShards: 5, minShards: 2, maxShards: 4 }), /Invalid initial shard count/);

  const configs = {};
  for (const [n, maxN] of [[2, 4], [3, 4], [4, 4], [6, 8]]) {
    const m = buildInitialManifest({ project: ctx.project, initialShards: n, minShards: 2, maxShards: maxN });
    const yaml = renderShardsCompose(m);
    const ids = Object.keys(m.shards);
    assert.equal(ids.length, n);
    // Disjoint 10^12 sequence blocks and alternating site placement
    const mins = new Set();
    for (const s of Object.values(m.shards)) {
      assert.equal(Number.isInteger(s.orderIdMin) && s.orderIdMax > s.orderIdMin, true);
      assert.equal(mins.has(s.orderIdMin), false);
      mins.add(s.orderIdMin);
      assert.notEqual(s.primarySite, s.standbySite);
    }
    // 4096 bucket coverage across all shards
    const ownerSet = new Set(m.buyerBuckets.map((e) => e[0]));
    assert.equal(ownerSet.size, n);
    assert.ok(yaml.includes(`pg-${ids[n - 1]}-`), `Expected compose definition for shard ${ids[n - 1]}`);
    configs[`n_${n}`] = { shards: ids, maxShards: maxN, yamlLines: yaml.split(/\r?\n/).length };
  }

  // Live cluster metric observation (C8.1 observed + C8.2 dry-run)
  const liveMetrics = collectClusterMetrics(ctx);
  assert.equal(liveMetrics.activeShardCount, 3);
  assert.equal(liveMetrics.drActive, false);
  const dryStep = await runSingleControllerStep(ctx, { dryRun: true });
  assert.equal(dryStep.decision.action, 'NONE');

  fs.writeFileSync(path.join(out1, 'c8-1-verification.json'), JSON.stringify({ ok: true, timestamp: new Date().toISOString(), configs, liveObservedShards: liveMetrics.perShard }, null, 2));

  // C8.2: Decision Policy, Bottleneck Attribution, Hysteresis, Cooldown, Budget & Negative Gates
  const policy = defaultPolicy({ cooldownMs: 10000, scaleOutSustainTicks: 2, scaleInSustainTicks: 3, ramBudgetMb: 5200 });
  const now = liveMetrics.timestamp;
  const baseState = { highStreak: 0, lowStreak: 0, lastScaleOutAt: 0, lastScaleInAt: 0 };

  const mkMetrics = (ovr = {}) => ({
    ...liveMetrics,
    timestamp: now,
    activeShardCount: ovr.activeShardCount ?? 3,
    minShards: 2,
    maxShards: ovr.maxShards ?? 4,
    drActive: ovr.drActive ?? false,
    perShard: Array.from({ length: ovr.activeShardCount ?? 3 }, (_, i) => ({ id: String.fromCharCode(97 + i), seq: i + 1 })),
    aggregates: {
      totalOrdersPerSec: 0,
      maxCpuPct: 2,
      avgCpuPct: 2,
      maxConnRatio: 0.02,
      avgConnRatio: 0.02,
      maxLockWaits: 0,
      maxProbeMs: 2,
      skewRatio: 1,
      backendCpuMax: 2,
      totalProjectRamMb: 1800,
      hostFreeRamMb: 8000,
      ...(ovr.aggregates || {}),
    },
  });

  // 1. CPU-only must NOT trigger DB scale-out
  const cpuOnly = evaluateDecision(mkMetrics({ aggregates: { maxCpuPct: 85, avgCpuPct: 60 } }), { ...baseState, highStreak: 2 }, policy);
  assert.equal(cpuOnly.action, 'NONE');
  assert.equal(cpuOnly.bottleneckType, 'CPU_ONLY_NOT_DB_SCALE');

  // 2. Backend CPU saturation must NOT trigger DB scale-out
  const backendSat = evaluateDecision(mkMetrics({ aggregates: { backendCpuMax: 88, maxCpuPct: 12, maxConnRatio: 0.05 } }), { ...baseState, highStreak: 2 }, policy);
  assert.equal(backendSat.action, 'NONE');
  assert.equal(backendSat.bottleneckType, 'BACKEND_SATURATION');

  // 3. Multi-signal high tick 1/2 waits (hysteresis)
  const tick1 = evaluateDecision(mkMetrics({ aggregates: { maxCpuPct: 45, maxConnRatio: 0.25, totalOrdersPerSec: 12 } }), baseState, policy);
  assert.equal(tick1.action, 'NONE');
  assert.equal(tick1.nextHighStreak, 1);

  // 4. Multi-signal sustained tick 2/2 -> triggers SCALE_OUT!
  const tick2 = evaluateDecision(mkMetrics({ aggregates: { maxCpuPct: 45, maxConnRatio: 0.25, totalOrdersPerSec: 12 } }), { ...baseState, highStreak: 1 }, policy);
  assert.equal(tick2.action, 'SCALE_OUT');
  assert.equal(tick2.bottleneckType, 'DB_SATURATION');

  // 5. Negative gates: cooldown, DR exclusion, max cap, RAM budget, min floor
  const cooldownGate = evaluateDecision(mkMetrics({ aggregates: { maxCpuPct: 45, maxConnRatio: 0.25 } }), { ...baseState, highStreak: 1, lastScaleOutAt: now - 2000 }, policy);
  assert.equal(cooldownGate.action, 'NONE');
  assert.equal(cooldownGate.reason, 'COOLDOWN_ACTIVE');

  const drGate = evaluateDecision(mkMetrics({ drActive: true, aggregates: { maxCpuPct: 45, maxConnRatio: 0.25 } }), { ...baseState, highStreak: 1 }, policy);
  assert.equal(drGate.action, 'NONE');
  assert.equal(drGate.reason, 'DR_ACTIVE_OR_UNPROTECTED');

  const capGate = evaluateDecision(mkMetrics({ activeShardCount: 4, aggregates: { maxCpuPct: 45, maxConnRatio: 0.25 } }), { ...baseState, highStreak: 1 }, policy);
  assert.equal(capGate.action, 'NONE');
  assert.equal(capGate.reason, 'MAX_SHARDS_CAP_REACHED');

  const ramGate = evaluateDecision(mkMetrics({ aggregates: { maxCpuPct: 45, maxConnRatio: 0.25, totalProjectRamMb: 4900 } }), { ...baseState, highStreak: 1 }, policy);
  assert.equal(ramGate.action, 'NONE');
  assert.equal(ramGate.reason, 'RESOURCE_BUDGET_EXCEEDED');

  const minFloorGate = evaluateDecision(mkMetrics({ activeShardCount: 2 }), { ...baseState, lowStreak: 2 }, policy);
  assert.equal(minFloorGate.action, 'NONE');
  assert.equal(minFloorGate.reason, 'MIN_SHARDS_FLOOR_REACHED');

  const validScaleIn = evaluateDecision(mkMetrics({ activeShardCount: 4 }), { ...baseState, lowStreak: 2 }, policy);
  assert.equal(validScaleIn.action, 'SCALE_IN');
  assert.equal(validScaleIn.targetShard, 'd');

  const out2Summary = {
    ok: true,
    timestamp: new Date().toISOString(),
    liveDryRunDecision: dryStep.decision,
    policyMatrix: { cpuOnly, backendSat, tick1, tick2, cooldownGate, drGate, capGate, ramGate, minFloorGate, validScaleIn },
  };
  fs.writeFileSync(path.join(out2, 'c8-2-verification.json'), JSON.stringify(out2Summary, null, 2));
  console.log(JSON.stringify({ c8_1: 'PASS', c8_2: 'PASS', configs: Object.keys(configs), liveDryRun: dryStep.decision }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
