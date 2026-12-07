'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs } = require('./stack.cjs');
const { siteShort } = require('./topology.cjs');
const { sqlSingle } = require('./bootstrap-shards.cjs');
const { appendJournal, showPoolNodes } = require('./ha-coordinator.cjs');
const { provisionShard, rebalanceOnScaleOut, scaleInRetireShard, loadMigState, resumePendingMigration } = require('./live-migration.cjs');
const { scaleBackends } = require('./backend-scaler.cjs');

function defaultPolicy(overrides = {}) {
  return {
    dbCpuHighPct: Number(process.env.SCALER_DB_CPU_HIGH_PCT || 25),
    dbCpuLowPct: Number(process.env.SCALER_DB_CPU_LOW_PCT || 8),
    dbConnHighRatio: Number(process.env.SCALER_DB_CONN_HIGH_RATIO || 0.12),
    dbConnLowRatio: Number(process.env.SCALER_DB_CONN_LOW_RATIO || 0.04),
    ordersPerSecHigh: Number(process.env.SCALER_ORDERS_PER_SEC_HIGH || 6),
    ordersPerSecLow: Number(process.env.SCALER_ORDERS_PER_SEC_LOW || 0.5),
    txLatencyHighMs: Number(process.env.SCALER_TX_LAT_HIGH_MS || 25),
    lockWaitHigh: Number(process.env.SCALER_LOCK_WAIT_HIGH || 2),
    skewHighRatio: Number(process.env.SCALER_SKEW_HIGH_RATIO || 1.65),
    backendAutoEnabled: process.env.SCALER_BACKEND_AUTO !== 'no',
    backendCpuHighPct: Number(process.env.SCALER_BACKEND_CPU_HIGH_PCT || 75),
    backendCpuLowPct: Number(process.env.SCALER_BACKEND_CPU_LOW_PCT || 20),
    backendMinPerSite: Number(process.env.SCALER_BACKEND_MIN || 2),
    backendMaxPerSite: Number(process.env.SCALER_BACKEND_MAX || 6),
    backendOutSustainTicks: Number(process.env.SCALER_BACKEND_OUT_TICKS || 2),
    backendInSustainTicks: Number(process.env.SCALER_BACKEND_IN_TICKS || 3),
    scaleOutSustainTicks: Number(process.env.SCALER_OUT_TICKS || 2),
    scaleInSustainTicks: Number(process.env.SCALER_IN_TICKS || 3),
    cooldownMs: Number(process.env.SCALER_COOLDOWN_MS || 6000),
    ramBudgetMb: Number(process.env.SCALER_RAM_BUDGET_MB || 14336),
    scaleInFloorShards: Number(process.env.SCALER_SCALE_IN_FLOOR || 0),
    ...overrides,
  };
}

function statePath(ctx) {
  return path.join(ctx.runtimeRoot, 'db-scaler-state.json');
}

function loadState(ctx) {
  const defaults = {
    highStreak: 0,
    lowStreak: 0,
    lastScaleOutAt: 0,
    lastScaleInAt: 0,
    backendHighStreak: 0,
    backendLowStreak: 0,
    lastBackendScaleAt: 0,
    lastSamples: {},
    history: [],
  };
  const p = statePath(ctx);
  if (!fs.existsSync(p)) return defaults;
  return { ...defaults, ...JSON.parse(fs.readFileSync(p, 'utf8')) };
}

function saveState(ctx, st) {
  fs.mkdirSync(ctx.runtimeRoot, { recursive: true });
  const p = statePath(ctx);
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2));
  fs.renameSync(tmp, p);
}

function parseMemMb(str) {
  const m = String(str || '').trim().match(/^([\d.]+)\s*([KMG]i?B)/i);
  if (!m) return 0;
  const val = Number(m[1]);
  const unit = m[2].toUpperCase();
  if (unit.startsWith('G')) return val * 1024;
  if (unit.startsWith('K')) return val / 1024;
  return val;
}

function readDockerStats(ctx) {
  const raw = execFileSync('docker', ['stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.MemPerc}}'], {
    env: ctx.env,
    encoding: 'utf8',
    timeout: 20000,
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
  const map = new Map();
  for (const line of raw.split(/\r?\n/).filter(Boolean)) {
    const [name, cpuStr, memStr, memPctStr] = line.split('|');
    if (!name.startsWith(ctx.project + '-')) continue;
    const [usedStr, limitStr] = String(memStr || '').split('/').map((s) => s.trim());
    map.set(name, {
      cpuPct: Number(String(cpuStr || '0').replace('%', '')) || 0,
      memUsedMb: Math.round(parseMemMb(usedStr) * 10) / 10,
      memLimitMb: Math.round(parseMemMb(limitStr) * 10) / 10,
      memPct: Number(String(memPctStr || '0').replace('%', '')) || 0,
    });
  }
  return map;
}

function collectClusterMetrics(ctx, prevState = loadState(ctx)) {
  const manifest = ensureTopology(ctx);
  const activeShards = Object.values(manifest.shards).filter((s) => s.state === 'active').sort((a, b) => a.seq - b.seq);
  const drainingShards = Object.values(manifest.shards).filter((s) => s.state === 'draining' || s.state === 'provisioning');
  const statsMap = readDockerStats(ctx);
  const now = Date.now();

  let lockHeld = fs.existsSync(path.join(ctx.runtimeRoot, 'topology.lock'));
  let pendingMig = Boolean(loadMigState(ctx));
  const perShard = [];
  const nextSamples = {};

  for (const shard of activeShards) {
    const pSvc = `pg-${shard.id}-${siteShort(shard.primarySite)}`;
    const sSvc = `pg-${shard.id}-${siteShort(shard.standbySite)}`;
    const pCtn = `${ctx.project}-${pSvc}-1`;
    const pStats = statsMap.get(pCtn) || { cpuPct: 0, memUsedMb: 0, memLimitMb: 384, memPct: 0 };

    const row = sqlSingle(
      ctx,
      pSvc,
      `WITH probe AS (SELECT COALESCE(sum(stock),0)::bigint AS stock_sum FROM products)
       SELECT (SELECT count(*)::int FROM pg_stat_activity WHERE datname='flashsale_db' AND state='active' AND pid <> pg_backend_pid()) || '|' ||
              (SELECT count(*)::int FROM pg_stat_activity WHERE datname='flashsale_db' AND pid <> pg_backend_pid()) || '|' ||
              current_setting('max_connections')::int || '|' ||
              (SELECT count(*)::int FROM pg_stat_activity WHERE wait_event_type='Lock') || '|' ||
              (SELECT count(*)::bigint FROM orders) || '|' ||
              probe.stock_sum || '|' ||
              COALESCE((SELECT pg_wal_lsn_diff(sent_lsn, replay_lsn)::bigint FROM pg_stat_replication WHERE application_name='${sSvc}' LIMIT 1), -1) || '|' ||
              (SELECT durability_mode FROM shard_tx.local_identity WHERE id=1) || '|' ||
              round((extract(epoch FROM (clock_timestamp() - statement_timestamp())) * 1000)::numeric, 2)
       FROM probe`,
    );
    const [activeConns, totalConns, maxConns, lockWaits, ordersCnt, totalStock, replLag, dbDurability, sqlLatMs] = row.split('|');
    const probeLatencyMs = Number(sqlLatMs) || 0;

    const prev = prevState.lastSamples?.[shard.id];
    const dtSec = prev ? Math.max(0.5, (now - prev.ts) / 1000) : 0;
    const ordersPerSec = prev && dtSec > 0 ? Math.max(0, (Number(ordersCnt) - Number(prev.orders)) / dtSec) : 0;
    nextSamples[shard.id] = { ts: now, orders: Number(ordersCnt), conns: Number(totalConns) };
    const poolSlots = 32; // Two Pgpool-II endpoints per shard (J+S) x 16 child slots
    const activeConnRatio = Math.min(1, Math.round((Number(activeConns) / poolSlots) * 1000) / 1000);
    const totalConnRatio = Math.round((Number(totalConns) / Math.max(1, Number(maxConns))) * 1000) / 1000;

    perShard.push({
      id: shard.id,
      seq: shard.seq,
      primarySite: shard.primarySite,
      standbySite: shard.standbySite,
      durabilityMode: shard.durabilityMode,
      dbDurability,
      standbyFenced: Boolean(shard.standbyFenced),
      cpuPct: pStats.cpuPct,
      memUsedMb: pStats.memUsedMb,
      memPct: pStats.memPct,
      activeConns: Number(activeConns),
      totalConns: Number(totalConns),
      maxConns: Number(maxConns),
      poolSlots,
      connRatio: activeConnRatio,
      totalConnRatio,
      lockWaits: Number(lockWaits),
      ordersTotal: Number(ordersCnt),
      ordersPerSec: Math.round(ordersPerSec * 100) / 100,
      totalStock: Number(totalStock),
      replLagBytes: Number(replLag),
      probeLatencyMs,
    });
  }

  let backendCpuMax = 0;
  let backendCpuSum = 0;
  let backendCpuCount = 0;
  let backendCountJ = 0;
  let backendCountS = 0;
  let totalProjectRamMb = 0;
  for (const [name, st] of statsMap.entries()) {
    totalProjectRamMb += st.memUsedMb;
    if (name.includes('-backend-j-')) {
      backendCountJ += 1;
      backendCpuMax = Math.max(backendCpuMax, st.cpuPct);
      backendCpuSum += st.cpuPct;
      backendCpuCount += 1;
    } else if (name.includes('-backend-s-')) {
      backendCountS += 1;
      backendCpuMax = Math.max(backendCpuMax, st.cpuPct);
      backendCpuSum += st.cpuPct;
      backendCpuCount += 1;
    } else if (name.includes('-backend-')) {
      backendCpuMax = Math.max(backendCpuMax, st.cpuPct);
      backendCpuSum += st.cpuPct;
      backendCpuCount += 1;
    }
  }
  const backendCpuAvg = backendCpuCount > 0 ? Math.round((backendCpuSum / backendCpuCount) * 100) / 100 : 0;

  const totalOrdersPerSec = perShard.reduce((a, s) => a + s.ordersPerSec, 0);
  const maxCpuPct = perShard.reduce((a, s) => Math.max(a, s.cpuPct), 0);
  const avgCpuPct = perShard.reduce((a, s) => a + s.cpuPct, 0) / Math.max(1, perShard.length);
  const maxConnRatio = perShard.reduce((a, s) => Math.max(a, s.connRatio), 0);
  const avgConnRatio = perShard.reduce((a, s) => a + s.connRatio, 0) / Math.max(1, perShard.length);
  const maxLockWaits = perShard.reduce((a, s) => Math.max(a, s.lockWaits), 0);
  const maxProbeMs = perShard.reduce((a, s) => Math.max(a, s.probeLatencyMs), 0);
  const ordersCounts = perShard.map((s) => s.ordersTotal);
  const avgOrders = ordersCounts.reduce((a, b) => a + b, 0) / Math.max(1, ordersCounts.length);
  const skewRatio = avgOrders >= 5 ? Math.round((Math.max(...ordersCounts) / Math.max(1, avgOrders)) * 100) / 100 : 1;

  return {
    timestamp: now,
    utc: new Date(now).toISOString(),
    project: ctx.project,
    activeShardCount: activeShards.length,
    minShards: Number(manifest.minShards || 2),
    maxShards: Number(manifest.maxShards || 4),
    drActive: drainingShards.length > 0 || lockHeld || pendingMig || perShard.some((s) => s.durabilityMode !== 'PROTECTED' || s.dbDurability !== 'PROTECTED' || s.standbyFenced || s.replLagBytes < 0),
    perShard,
    aggregates: {
      totalOrdersPerSec: Math.round(totalOrdersPerSec * 100) / 100,
      maxCpuPct,
      avgCpuPct: Math.round(avgCpuPct * 100) / 100,
      maxConnRatio,
      avgConnRatio: Math.round(avgConnRatio * 1000) / 1000,
      maxLockWaits,
      maxProbeMs,
      skewRatio,
      backendCpuMax,
      backendCpuAvg,
      backendCountJ,
      backendCountS,
      totalProjectRamMb: Math.round(totalProjectRamMb),
      hostFreeRamMb: Math.round(os.freemem() / 1048576),
    },
    nextSamples,
  };
}

function evaluateDecision(metrics, state, policy = defaultPolicy()) {
  const ag = metrics.aggregates;
  const now = metrics.timestamp;

  // Bottleneck attribution signals (multi-signal — never CPU alone!)
  const signalsHigh = [];
  if (ag.maxCpuPct >= policy.dbCpuHighPct) signalsHigh.push(`db_cpu=${ag.maxCpuPct}%`);
  if (ag.maxConnRatio >= policy.dbConnHighRatio) signalsHigh.push(`db_conn=${ag.maxConnRatio}`);
  if (ag.totalOrdersPerSec >= policy.ordersPerSecHigh) signalsHigh.push(`orders_ps=${ag.totalOrdersPerSec}`);
  if (ag.maxProbeMs >= policy.txLatencyHighMs) signalsHigh.push(`tx_lat=${ag.maxProbeMs}ms`);
  if (ag.maxLockWaits >= policy.lockWaitHigh) signalsHigh.push(`locks=${ag.maxLockWaits}`);
  if (ag.skewRatio >= policy.skewHighRatio) signalsHigh.push(`skew=${ag.skewRatio}`);

  const signalsLow =
    ag.avgCpuPct <= policy.dbCpuLowPct &&
    ag.avgConnRatio <= policy.dbConnLowRatio &&
    ag.totalOrdersPerSec <= policy.ordersPerSecLow &&
    ag.maxLockWaits === 0;

  let bottleneckType = 'NONE';
  if (signalsHigh.length >= 2) bottleneckType = 'DB_SATURATION';
  else if (ag.backendCpuMax >= policy.backendCpuHighPct && signalsHigh.length <= 1) bottleneckType = 'BACKEND_SATURATION';
  else if (signalsHigh.length === 1 && signalsHigh[0].startsWith('db_cpu=')) bottleneckType = 'CPU_ONLY_NOT_DB_SCALE';

  if (metrics.drActive) {
    return {
      action: 'NONE',
      reason: 'DR_ACTIVE_OR_UNPROTECTED',
      bottleneckType,
      signalsHigh,
      nextHighStreak: 0,
      nextLowStreak: 0,
      nextBackendHighStreak: 0,
      nextBackendLowStreak: 0,
    };
  }

  let nextHighStreak = signalsHigh.length >= 2 ? (state.highStreak || 0) + 1 : 0;
  let nextLowStreak = signalsLow ? (state.lowStreak || 0) + 1 : 0;
  const nextBackendHighStreak = bottleneckType === 'BACKEND_SATURATION' ? (state.backendHighStreak || 0) + 1 : 0;
  const nextBackendLowStreak =
    ag.backendCpuMax <= policy.backendCpuLowPct && signalsHigh.length === 0
      ? (state.backendLowStreak || 0) + 1
      : 0;

  const inCooldown =
    now - (state.lastScaleOutAt || 0) < policy.cooldownMs ||
    now - (state.lastScaleInAt || 0) < policy.cooldownMs;

  let dbDecision = null;
  if (nextHighStreak >= policy.scaleOutSustainTicks) {
    if (metrics.activeShardCount >= metrics.maxShards) {
      dbDecision = { action: 'NONE', reason: 'MAX_SHARDS_CAP_REACHED', bottleneckType, signalsHigh, nextHighStreak, nextLowStreak: 0 };
    } else if (ag.totalProjectRamMb + 450 > policy.ramBudgetMb || ag.hostFreeRamMb < 1024) {
      dbDecision = { action: 'NONE', reason: 'RESOURCE_BUDGET_EXCEEDED', bottleneckType, signalsHigh, nextHighStreak, nextLowStreak: 0 };
    } else if (inCooldown) {
      dbDecision = { action: 'NONE', reason: 'COOLDOWN_ACTIVE', bottleneckType, signalsHigh, nextHighStreak, nextLowStreak: 0 };
    } else {
      return {
        action: 'SCALE_OUT',
        reason: 'SUSTAINED_MULTI_SIGNAL_PRESSURE',
        bottleneckType,
        signalsHigh,
        nextHighStreak,
        nextLowStreak: 0,
        nextBackendHighStreak,
        nextBackendLowStreak,
      };
    }
  }

  if (!dbDecision && nextLowStreak >= policy.scaleInSustainTicks) {
    const effectiveMinShards = Math.max(metrics.minShards, policy.scaleInFloorShards || 0);
    if (metrics.activeShardCount <= effectiveMinShards) {
      dbDecision = { action: 'NONE', reason: 'MIN_SHARDS_FLOOR_REACHED', bottleneckType, signalsHigh, nextHighStreak: 0, nextLowStreak };
    } else if (inCooldown) {
      dbDecision = { action: 'NONE', reason: 'COOLDOWN_ACTIVE', bottleneckType, signalsHigh, nextHighStreak: 0, nextLowStreak };
    } else {
      // Choose least-loaded newest non-primary-home or highest-seq shard cleanly (preserve 'a' & 'b')
      const candidate = [...metrics.perShard].sort((a, b) => b.seq - a.seq)[0];
      return {
        action: 'SCALE_IN',
        targetShard: candidate.id,
        reason: 'SUSTAINED_LOW_LOAD',
        bottleneckType,
        signalsHigh,
        nextHighStreak: 0,
        nextLowStreak,
        nextBackendHighStreak,
        nextBackendLowStreak,
      };
    }
  }

  // Backend autoscaling runs only when DB decision is NONE (never scale backend during DB_SATURATION)
  if (policy.backendAutoEnabled === true) {
    const curJ = Number(ag.backendCountJ ?? policy.backendMinPerSite);
    const curS = Number(ag.backendCountS ?? policy.backendMinPerSite);
    const backendInCooldown = now - (state.lastBackendScaleAt || 0) < policy.cooldownMs;

    if (nextBackendHighStreak >= policy.backendOutSustainTicks) {
      if (curJ >= policy.backendMaxPerSite && curS >= policy.backendMaxPerSite) {
        return {
          action: 'NONE',
          reason: 'BACKEND_MAX_CAP_REACHED',
          bottleneckType,
          signalsHigh,
          nextHighStreak,
          nextLowStreak,
          nextBackendHighStreak,
          nextBackendLowStreak: 0,
        };
      }
      if (ag.totalProjectRamMb + 768 > policy.ramBudgetMb || ag.hostFreeRamMb < 1024) {
        return {
          action: 'NONE',
          reason: 'BACKEND_RAM_BUDGET_EXCEEDED',
          bottleneckType,
          signalsHigh,
          nextHighStreak,
          nextLowStreak,
          nextBackendHighStreak,
          nextBackendLowStreak: 0,
        };
      }
      if (backendInCooldown) {
        return {
          action: 'NONE',
          reason: 'COOLDOWN_ACTIVE',
          bottleneckType,
          signalsHigh,
          nextHighStreak,
          nextLowStreak,
          nextBackendHighStreak,
          nextBackendLowStreak: 0,
        };
      }
      const targetJ = Math.min(policy.backendMaxPerSite, curJ + 1);
      const targetS = Math.min(policy.backendMaxPerSite, curS + 1);
      return {
        action: 'SCALE_BACKEND_OUT',
        targetJ,
        targetS,
        reason: 'SUSTAINED_BACKEND_CPU_PRESSURE',
        bottleneckType,
        signalsHigh,
        nextHighStreak,
        nextLowStreak,
        nextBackendHighStreak,
        nextBackendLowStreak: 0,
      };
    }

    if (nextBackendLowStreak >= policy.backendInSustainTicks && (curJ > policy.backendMinPerSite || curS > policy.backendMinPerSite)) {
      if (backendInCooldown) {
        return {
          action: 'NONE',
          reason: 'COOLDOWN_ACTIVE',
          bottleneckType,
          signalsHigh,
          nextHighStreak,
          nextLowStreak,
          nextBackendHighStreak: 0,
          nextBackendLowStreak,
        };
      }
      const targetJ = Math.max(policy.backendMinPerSite, curJ - 1);
      const targetS = Math.max(policy.backendMinPerSite, curS - 1);
      return {
        action: 'SCALE_BACKEND_IN',
        targetJ,
        targetS,
        reason: 'SUSTAINED_BACKEND_LOW_CPU',
        bottleneckType,
        signalsHigh,
        nextHighStreak,
        nextLowStreak,
        nextBackendHighStreak: 0,
        nextBackendLowStreak,
      };
    }
  }

  if (dbDecision) {
    return { ...dbDecision, nextBackendHighStreak, nextBackendLowStreak };
  }

  return {
    action: 'NONE',
    reason: signalsLow ? 'MONITORING_LOW_LOAD' : 'WITHIN_TARGET_BAND',
    bottleneckType,
    signalsHigh,
    nextHighStreak,
    nextLowStreak,
    nextBackendHighStreak,
    nextBackendLowStreak,
  };
}

async function runSingleControllerStep(ctx, { policy = defaultPolicy(), dryRun = false } = {}) {
  if (loadMigState(ctx)) {
    if (dryRun) return { decision: { action: 'NONE', reason: 'PENDING_MIGRATION_IN_FLIGHT' } };
    await resumePendingMigration(ctx);
  }
  const state = loadState(ctx);
  const metrics = collectClusterMetrics(ctx, state);
  const decision = evaluateDecision(metrics, state, policy);

  state.highStreak = decision.nextHighStreak;
  state.lowStreak = decision.nextLowStreak;
  state.backendHighStreak = decision.nextBackendHighStreak ?? 0;
  state.backendLowStreak = decision.nextBackendLowStreak ?? 0;
  state.lastSamples = metrics.nextSamples;

  if (!dryRun && decision.action === 'SCALE_OUT') {
    const prov = await provisionShard(ctx);
    await rebalanceOnScaleOut(ctx, prov.shard.id);
    state.highStreak = 0;
    state.lowStreak = 0;
    state.lastScaleOutAt = Date.now();
    state.lastSamples = {};
    state.history.push({ utc: new Date().toISOString(), action: 'SCALE_OUT', shard: prov.shard.id, generation: prov.generation, signals: decision.signalsHigh });
    saveState(ctx, state);
    appendJournal(ctx, { action: 'controller_scale_out', shard: prov.shard.id, signals: decision.signalsHigh });
    return { metrics, decision, executed: prov };
  }

  if (!dryRun && decision.action === 'SCALE_IN') {
    const ret = await scaleInRetireShard(ctx, decision.targetShard);
    state.highStreak = 0;
    state.lowStreak = 0;
    state.lastScaleInAt = Date.now();
    state.lastSamples = {};
    state.history.push({ utc: new Date().toISOString(), action: 'SCALE_IN', retiredShard: decision.targetShard, generation: ret.generation });
    saveState(ctx, state);
    appendJournal(ctx, { action: 'controller_scale_in', retiredShard: decision.targetShard });
    return { metrics, decision, executed: ret };
  }

  if (!dryRun && (decision.action === 'SCALE_BACKEND_OUT' || decision.action === 'SCALE_BACKEND_IN')) {
    const res = await scaleBackends(ctx, decision.targetJ, decision.targetS);
    state.backendHighStreak = 0;
    state.backendLowStreak = 0;
    state.lastBackendScaleAt = Date.now();
    state.history.push({
      utc: new Date().toISOString(),
      action: decision.action,
      targetJ: decision.targetJ,
      targetS: decision.targetS,
      backendCpuMax: metrics.aggregates.backendCpuMax,
    });
    saveState(ctx, state);
    appendJournal(ctx, {
      action: decision.action.toLowerCase(),
      targetJ: decision.targetJ,
      targetS: decision.targetS,
      backendCpuMax: metrics.aggregates.backendCpuMax,
    });
    return { metrics, decision, executed: res };
  }

  saveState(ctx, state);
  return { metrics, decision, executed: null };
}

async function runDaemon(ctx, {
  policy = defaultPolicy(),
  intervalMs = 3000,
  maxDurationMs = 300000,
  exitAfterScaleIn = false,
  logPath = null,
} = {}) {
  const startAt = Date.now();
  const resolvedLog = logPath || path.join(ctx.runtimeRoot, 'db-scaler-daemon.jsonl');
  const pidPath = path.join(ctx.runtimeRoot, 'db-scaler.pid');
  const lockPath = path.join(ctx.runtimeRoot, 'db-scaler.lock.json');
  const stopFlagPath = path.join(ctx.runtimeRoot, 'db-scaler.stop');
  fs.mkdirSync(path.dirname(resolvedLog), { recursive: true });
  try { fs.unlinkSync(stopFlagPath); } catch {}

  let stopRequested = false;
  let sawScaleOut = false;
  const onSig = () => { stopRequested = true; };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);

  const appendDaemonLog = (obj) => {
    fs.appendFileSync(resolvedLog, JSON.stringify({ utc: new Date().toISOString(), ...obj }) + '\n');
  };

  fs.writeFileSync(pidPath, String(process.pid));
  fs.writeFileSync(lockPath, JSON.stringify({
    pid: process.pid,
    project: ctx.project,
    intervalMs,
    maxDurationMs,
    startedAtUtc: new Date().toISOString(),
  }, null, 2));

  appendDaemonLog({ event: 'daemon_start', pid: process.pid, project: ctx.project, intervalMs, maxDurationMs, policy });

  try {
    while (!stopRequested && !fs.existsSync(stopFlagPath) && (maxDurationMs <= 0 || Date.now() - startAt < maxDurationMs)) {
      const tickStart = Date.now();
      let res = null;
      try {
        res = await runSingleControllerStep(ctx, { policy, dryRun: false });
        appendDaemonLog({
          event: 'tick',
          activeShards: res.metrics.activeShardCount,
          backendCountJ: res.metrics.aggregates.backendCountJ,
          backendCountS: res.metrics.aggregates.backendCountS,
          backendCpuMax: res.metrics.aggregates.backendCpuMax,
          action: res.decision.action,
          reason: res.decision.reason,
          bottleneckType: res.decision.bottleneckType,
          signalsHigh: res.decision.signalsHigh,
          highStreak: res.decision.nextHighStreak,
          lowStreak: res.decision.nextLowStreak,
          backendHighStreak: res.decision.nextBackendHighStreak,
          backendLowStreak: res.decision.nextBackendLowStreak,
          totalOrdersPerSec: res.metrics.aggregates.totalOrdersPerSec,
          maxCpuPct: res.metrics.aggregates.maxCpuPct,
          maxConnRatio: res.metrics.aggregates.maxConnRatio,
          maxLockWaits: res.metrics.aggregates.maxLockWaits,
          executed: res.executed
            ? {
                action: res.decision.action,
                shard: res.executed.shard?.id || res.executed.retiredShard || null,
                backendJ: res.executed.backendJ || null,
                backendS: res.executed.backendS || null,
              }
            : null,
        });
        if (res.decision.action === 'SCALE_OUT' && res.executed) sawScaleOut = true;
        if (exitAfterScaleIn && sawScaleOut && res.decision.action === 'SCALE_IN' && res.executed) {
          appendDaemonLog({ event: 'daemon_exit_after_scale_in', retiredShard: res.executed.retiredShard });
          break;
        }
      } catch (err) {
        appendDaemonLog({ event: 'tick_error', error: err.message });
      }
      const remainingWait = Math.max(250, intervalMs - (Date.now() - tickStart));
      const sliceEnd = Date.now() + remainingWait;
      while (Date.now() < sliceEnd && !stopRequested && !fs.existsSync(stopFlagPath)) {
        await new Promise((r) => setTimeout(r, Math.min(250, Math.max(25, sliceEnd - Date.now()))));
      }
    }
  } finally {
    process.removeListener('SIGINT', onSig);
    process.removeListener('SIGTERM', onSig);
    try { fs.unlinkSync(stopFlagPath); } catch {}
    try {
      if (fs.existsSync(lockPath) && JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid === process.pid) {
        fs.unlinkSync(lockPath);
      }
    } catch {}
    try {
      if (fs.existsSync(pidPath) && Number(fs.readFileSync(pidPath, 'utf8').trim()) === process.pid) {
        fs.unlinkSync(pidPath);
      }
    } catch {}
    appendDaemonLog({ event: 'daemon_stop', pid: process.pid, elapsedMs: Date.now() - startAt });
  }
  return { ok: true, state: loadState(ctx), logPath: resolvedLog };
}

function formatWatchBar(pct, width = 20) {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  const filled = Math.round((clamped / 100) * width);
  const empty = Math.max(0, width - filled);
  const color = clamped >= 75 ? '\x1b[31m' : clamped >= 40 ? '\x1b[33m' : '\x1b[32m';
  return `${color}${'█'.repeat(filled)}\x1b[90m${'░'.repeat(empty)}\x1b[0m`;
}

function formatLocalDateTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const d = pad(date.getDate());
  const m = pad(date.getMonth() + 1);
  const y = date.getFullYear();
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${d}/${m}/${y}, ${hh}.${mm}.${ss}`;
}

function formatLocalTime(isoOrDate) {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return '--.--.--';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`;
}

function listProjectContainers(ctx) {
  try {
    const out = execFileSync(
      'docker',
      ['ps', '-a', '--filter', `label=com.docker.compose.project=${ctx.project}`, '--format', '{{.Names}}\t{{.Status}}\t{{.State}}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name = '', status = '', state = ''] = line.split('\t');
        const shortName = name.startsWith(`${ctx.project}-`) ? name.slice(ctx.project.length + 1) : name;
        return { name, shortName, status, state };
      });
  } catch {
    return [];
  }
}

function readTailDaemonLog(logPath, limit = 8) {
  if (!fs.existsSync(logPath)) return [];
  try {
    const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
    const tail = lines.slice(-limit);
    return tail
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function renderWatchScreen(ctx, { intervalMs = 3000, logPath } = {}) {
  const C = {
    reset: '\x1b[0m',
    bold: '\x1b[1m',
    dim: '\x1b[2m',
    cyan: '\x1b[36m',
    green: '\x1b[32m',
    yellow: '\x1b[33m',
    red: '\x1b[31m',
    white: '\x1b[97m',
    gray: '\x1b[90m',
  };
  const divider = `${C.gray}${'─'.repeat(65)}${C.reset}`;
  const resolvedLog = logPath || path.join(ctx.runtimeRoot, 'db-scaler-daemon.jsonl');
  const intervalSec = Math.round(intervalMs / 100) / 10;

  const containers = listProjectContainers(ctx);
  const backendJ = containers
    .filter((c) => c.shortName.startsWith('backend-j-'))
    .sort((a, b) => b.shortName.localeCompare(a.shortName, undefined, { numeric: true }));
  const backendS = containers
    .filter((c) => c.shortName.startsWith('backend-s-'))
    .sort((a, b) => b.shortName.localeCompare(a.shortName, undefined, { numeric: true }));

  const manifest = ensureTopology(ctx);
  const activeShards = Object.values(manifest.shards || {})
    .filter((s) => s.state === 'active')
    .sort((a, b) => (a.seq || 0) - (b.seq || 0));

  let metrics = null;
  let metricsErr = null;
  const anyPgRunning = containers.some((c) => c.shortName.startsWith('pg-') && c.state === 'running');
  if (anyPgRunning) {
    try {
      metrics = collectClusterMetrics(ctx);
    } catch (err) {
      metricsErr = err.message.split(/\r?\n/)[0];
    }
  } else {
    metricsErr = `container ${ctx.project} belum berjalan`;
  }
  const state = loadState(ctx);
  const logEntries = readTailDaemonLog(resolvedLog, 8);

  const lines = [];
  lines.push(`${C.cyan}┌───────────────────────────────────────────────────────────────┐${C.reset}`);
  lines.push(`${C.cyan}│${C.reset}  🚀 ${C.bold}${C.white}TEDUH Autoscaling Monitor${C.reset}  ${C.dim}(Ctrl+C untuk keluar)${C.reset}          ${C.cyan}│${C.reset}`);
  lines.push(`${C.cyan}└───────────────────────────────────────────────────────────────┘${C.reset}`);
  lines.push(`${C.dim}Waktu: ${formatLocalDateTime()}   Interval: ${intervalSec}s   Log: ${resolvedLog}${C.reset}`);
  lines.push('');

  lines.push(`${C.bold}${C.white}BACKEND REPLICAS${C.reset}`);
  lines.push(divider);
  const renderSiteGroup = (label, serviceName, list) => {
    lines.push(`${C.white}${label.padEnd(8)} (${serviceName})   replicas: ${C.bold}${list.length}${C.reset}`);
    if (list.length === 0) {
      lines.push(`  ${C.yellow}●${C.reset} ${C.dim}(tidak ada container aktif)${C.reset}`);
    } else {
      for (const c of list) {
        const dot = c.state === 'running' ? `${C.green}●${C.reset}` : `${C.red}●${C.reset}`;
        lines.push(`  ${dot} ${c.shortName.padEnd(28)} ${C.dim}${c.status}${C.reset}`);
      }
    }
  };
  renderSiteGroup('Site J', 'backend-j', backendJ);
  lines.push('');
  renderSiteGroup('Site S', 'backend-s', backendS);
  lines.push('');

  lines.push(`${C.bold}${C.white}DATABASE SHARDS${C.reset}`);
  lines.push(divider);
  if (activeShards.length === 0) {
    lines.push(`  ${C.yellow}●${C.reset} ${C.dim}(belum ada shard aktif)${C.reset}`);
  } else {
    for (const s of activeShards) {
      const idLower = String(s.id).toLowerCase();
      const pgNodes = containers.filter((c) => c.shortName.startsWith(`pg-${idLower}-`));
      const runningCount = pgNodes.filter((c) => c.state === 'running').length;
      const dot = runningCount === 2 ? `${C.green}●${C.reset}` : runningCount > 0 ? `${C.yellow}●${C.reset}` : `${C.red}●${C.reset}`;
      lines.push(`${dot} Shard ${String(s.id).toUpperCase().padEnd(4)} (${runningCount}/2 running)`);
    }
  }
  lines.push('');

  lines.push(`${C.bold}${C.white}DAEMON LOG  (8 tick terakhir)${C.reset}`);
  lines.push(divider);
  lines.push(`${C.dim}${'Waktu'.padEnd(10)}${'Shards'.padEnd(8)}${'Bkd J'.padEnd(7)}${'Bkd S'.padEnd(7)}${'CPU-BE'.padEnd(8)}${'CPU-DB'.padEnd(8)}Aksi${C.reset}`);
  if (logEntries.length === 0) {
    lines.push(`${C.dim}(belum ada log daemon — jalankan 'node scripts/multisite/db-scaler.cjs daemon')${C.reset}`);
  } else {
    for (const entry of logEntries) {
      const t = formatLocalTime(entry.utc).padEnd(10);
      if (entry.event === 'daemon_start') {
        lines.push(`${C.dim}${t}${C.reset}${C.cyan}── Daemon dimulai ──${C.reset}`);
      } else if (entry.event === 'daemon_stop') {
        lines.push(`${C.dim}${t}${C.reset}${C.yellow}── Daemon berhenti ──${C.reset}`);
      } else if (entry.event === 'tick_error') {
        lines.push(`${C.dim}${t}${C.reset}${C.red}ERROR: ${entry.error || 'unknown'}${C.reset}`);
      } else if (entry.event === 'tick') {
        const shards = String(entry.activeShards ?? '-').padEnd(8);
        const bkdJ = String(entry.backendCountJ ?? '-').padEnd(7);
        const bkdS = String(entry.backendCountS ?? '-').padEnd(7);
        const cpuBe = `${Math.round(entry.backendCpuMax ?? 0)}%`.padEnd(8);
        const cpuDb = `${Math.round(entry.maxCpuPct ?? 0)}%`.padEnd(8);
        const actColor = entry.action && entry.action !== 'NONE' ? C.yellow : C.dim;
        const aksi = `${entry.action || 'NONE'} (${entry.reason || '-'})`;
        lines.push(`${C.dim}${t}${C.reset}${shards}${bkdJ}${bkdS}${cpuBe}${cpuDb}${actColor}${aksi}${C.reset}`);
      } else {
        lines.push(`${C.dim}${t}${entry.event || 'event'}${C.reset}`);
      }
    }
  }
  lines.push('');

  lines.push(`${C.bold}${C.white}METRIK TERKINI${C.reset}`);
  lines.push(divider);
  if (metrics && metrics.aggregates) {
    const ag = metrics.aggregates;
    const cpuBe = Math.round(ag.backendCpuMax || 0);
    const cpuDb = Math.round(ag.maxCpuPct || 0);
    lines.push(`CPU Backend : ${formatWatchBar(cpuBe)}  ${cpuBe}%`);
    lines.push(`CPU DB      : ${formatWatchBar(cpuDb)}  ${cpuDb}%`);
    lines.push(`Orders/s    : ${C.cyan}${Number(ag.totalOrdersPerSec || 0).toFixed(2)}${C.reset}`);
    lines.push(`Conn ratio  : ${C.cyan}${Number(ag.maxConnRatio || 0).toFixed(3)}${C.reset}`);
    lines.push(`Lock waits  : ${C.cyan}${Number(ag.maxLockWaits || 0)}${C.reset}`);
    lines.push(`DB streak ↑ : ${state.highStreak || 0}  / ↓ ${state.lowStreak || 0}`);
    lines.push(`BE streak ↑ : ${state.backendHighStreak || 0}  / ↓ ${state.backendLowStreak || 0}`);
  } else {
    lines.push(`${C.yellow}Metrik belum tersedia: ${metricsErr || 'stack tidak aktif'}${C.reset}`);
  }
  lines.push('');
  lines.push(`${C.dim}Refresh otomatis setiap ${intervalSec}s · Ctrl+C untuk keluar${C.reset}`);
  return lines.join('\n');
}

async function runWatch(ctx, { intervalMs = 3000, logPath = null, once = false } = {}) {
  if (once) {
    process.stdout.write(renderWatchScreen(ctx, { intervalMs, logPath }) + '\n');
    return { ok: true, once: true };
  }
  let stopRequested = false;
  const onSig = () => { stopRequested = true; };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);
  try {
    while (!stopRequested) {
      const frameStart = Date.now();
      const output = renderWatchScreen(ctx, { intervalMs, logPath });
      process.stdout.write('\x1b[2J\x1b[H' + output + '\n');
      const remaining = Math.max(250, intervalMs - (Date.now() - frameStart));
      const sliceEnd = Date.now() + remaining;
      while (Date.now() < sliceEnd && !stopRequested) {
        await new Promise((r) => setTimeout(r, Math.min(200, Math.max(25, sliceEnd - Date.now()))));
      }
    }
  } finally {
    process.removeListener('SIGINT', onSig);
    process.removeListener('SIGTERM', onSig);
  }
  return { ok: true };
}

if (require.main === module) {
  const [cmd = 'observe', ...rest] = process.argv.slice(2);
  const argVal = (prefix, fallback) => {
    const hit = rest.find((a) => a.startsWith(prefix + '='));
    return hit ? hit.slice(prefix.length + 1) : fallback;
  };
  const scaleInFloor = argVal('--scale-in-floor', null);
  if (scaleInFloor) process.env.SCALER_SCALE_IN_FLOOR = scaleInFloor;
  const globalPort = argVal('--global-port', null);
  if (globalPort) process.env.TEDUH_GLOBAL_PORT = globalPort;
  const syntheticBuyers = argVal('--synthetic-buyers', null);
  if (syntheticBuyers) process.env.SESSION_SYNTHETIC_BUYERS = syntheticBuyers;
  const ctx = getContext({
    project: argVal('--project', undefined),
    runtimeRoot: argVal('--runtime-root', undefined),
    recoveryRoot: argVal('--recovery-root', undefined),
  });
  const dryRun = rest.includes('--dry-run');
  (async () => {
    if (cmd === 'observe') {
      const m = collectClusterMetrics(ctx);
      console.log(JSON.stringify({ metrics: m, decision: evaluateDecision(m, loadState(ctx)) }, null, 2));
    } else if (cmd === 'step') {
      console.log(JSON.stringify(await runSingleControllerStep(ctx, { dryRun }), null, 2));
    } else if (cmd === 'daemon') {
      const intervalMs = Number(argVal('--interval-ms', 3000));
      const maxDurationMs = Number(argVal('--max-ms', 300000));
      const exitAfterScaleIn = rest.includes('--exit-after-scale-in');
      const logPath = argVal('--log', null);
      console.log(JSON.stringify(await runDaemon(ctx, { intervalMs, maxDurationMs, exitAfterScaleIn, logPath }), null, 2));
    } else if (cmd === 'watch') {
      const intervalMs = Number(argVal('--interval-ms', 3000));
      const logPath = argVal('--log', null);
      const once = rest.includes('--once');
      await runWatch(ctx, { intervalMs, logPath, once });
    } else if (cmd === 'reset-state') {
      saveState(ctx, {
        highStreak: 0,
        lowStreak: 0,
        lastScaleOutAt: 0,
        lastScaleInAt: 0,
        backendHighStreak: 0,
        backendLowStreak: 0,
        lastBackendScaleAt: 0,
        lastSamples: {},
        history: [],
      });
      console.log(JSON.stringify({ ok: true, reset: true }));
    } else {
      throw new Error('Unknown command: ' + cmd);
    }
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  defaultPolicy,
  loadState,
  saveState,
  collectClusterMetrics,
  evaluateDecision,
  runSingleControllerStep,
  runDaemon,
  runWatch,
};

