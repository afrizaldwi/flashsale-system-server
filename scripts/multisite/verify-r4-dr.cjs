'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, PROTECTED_PROJECTS } = require('./stack.cjs');
const { siteShort } = require('./topology.cjs');
const { bootstrapShards, sqlSingle } = require('./bootstrap-shards.cjs');
const { failoverSite, recoverSite, fencePgNodeVolume, syncPgpoolAfterTopologyChange } = require('./ha-coordinator.cjs');
const { provisionShard, scaleInRetireShard, resumePendingMigration, clearMigState } = require('./live-migration.cjs');
const { createGlobalBackupCut, verifyBackupCut, switchWalOnActiveShards, restoreShardsFromCut } = require('./backup-manager.cjs');
const {
  compareAcknowledgements,
  assertRecoveryAcknowledgements,
  recoveredOrdersSql,
  recoveryTimingVerdict,
} = require('../dr-ack-audit.cjs');

const IS_V2 = process.argv.includes('--v2') || process.env.R4_V2 === '1';
const SELF_TEST = process.argv.includes('--self-test-verifier');
const DR_PROJECT = 'teduh-ms-r4';
const DR_PORT = 18809;
const DR_BASE = `http://127.0.0.1:${DR_PORT}`;
const OUT_DIR = path.resolve(IS_V2 ? 'results/multisite/r4-dr-v2' : 'results/multisite/r4-dr');
const OUT_FILE = IS_V2 ? 'r4-dr-v2-verification.json' : 'r4-dr-verification.json';

function getDrCtx() {
  if (PROTECTED_PROJECTS.has(DR_PROJECT)) throw new Error('Protected project');
  return getContext({
    project: DR_PROJECT,
    runtimeRoot: `./.multisite-runtime/${DR_PROJECT}`,
    recoveryRoot: `./.multisite-recovery/${DR_PROJECT}`,
  });
}

function execDrCompose(ctx, args, opts = {}) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: {
      ...ctx.env,
      TEDUH_GLOBAL_PORT: String(DR_PORT),
      SESSION_SYNTHETIC_BUYERS: 'yes',
      FLASH_BACKUP_INTERVAL: '8',
      FLASH_BACKUP_ENABLED: 'yes',
      ...(opts.extraEnv || {}),
    },
    encoding: 'utf8',
    timeout: opts.timeout || 240000,
    input: opts.input,
  }).trim();
}

async function api(method, urlPath, { body, cookie, headers = {} } = {}) {
  const opts = { method, headers: { ...headers }, signal: AbortSignal.timeout(12000) };
  if (cookie) opts.headers.cookie = cookie;
  if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${DR_BASE}${urlPath}`, opts);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  const sc = res.headers.get('set-cookie');
  return {
    status: res.status,
    headers: Object.fromEntries(res.headers.entries()),
    body: json,
    text,
    cookie: sc ? sc.split(';')[0] : cookie,
  };
}

async function loginBuyer(uid) {
  const r = await api('POST', '/api/session/demo-login', { body: { user_id: uid } });
  return r.status === 200 ? r.cookie : null;
}

function fetchStoredOrders(ctx, targetShardIds = null) {
  const manifest = ensureTopology(ctx);
  const all = [];
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active' && (!targetShardIds || targetShardIds.includes(x.id)))) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    const raw = execDrCompose(ctx, ['exec', '-T', pSvc, 'psql', '-XqAt', '-U', 'postgres', '-d', 'flashsale_db', '-c', recoveredOrdersSql]);
    for (const line of raw.split(/\r?\n/).filter(Boolean)) {
      all.push(JSON.parse(line));
    }
  }
  return all;
}

function captureShardWalState(ctx) {
  const manifest = ensureTopology(ctx);
  const state = {};
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    try {
      const raw = sqlSingle(
        ctx,
        pSvc,
        "SELECT pg_current_wal_lsn()::text || '|' || pg_walfile_name(pg_current_wal_lsn())::text || '|' || (SELECT COALESCE(last_archived_wal, '') FROM pg_stat_archiver)",
      );
      const [lsn, walFile, lastArchivedWal] = raw.split('|');
      state[s.id] = { primaryService: pSvc, lsn, walFile, lastArchivedWal };
    } catch (e) {
      state[s.id] = { primaryService: pSvc, error: e.message };
    }
  }
  return state;
}

function buildAckEntryFromOrder(order, key, cyclePhase = 'runtime', extra = {}) {
  return {
    at: new Date().toISOString(),
    kind: 'checkout',
    status: 201,
    key,
    orderId: String(order.id),
    cyclePhase,
    items: order.items.map((it) => ({ product_id: it.product_id, quantity: it.quantity })),
    snapshot: {
      userId: order.user_id,
      paymentMethod: order.payment_method,
      paymentSimulation: order.payment_simulation,
      totalAmount: order.total_amount,
      status: order.status,
      addressSha256: createHash('sha256').update(order.delivery_address).digest('hex'),
      items: order.items.map((it) => ({
        product_id: it.product_id,
        quantity: it.quantity,
        unit_price: it.unit_price,
      })),
    },
    ...extra,
  };
}

class ExternalAckLedger {
  constructor() {
    this.acked = [];
    this.uncertain = [];
    this.rejected = [];
    this.uncommitted = [];
    this.byKey = new Map();
  }

  recordAck(entry) {
    if (this.byKey.has(entry.key)) {
      throw new Error(`ExternalAckLedger duplicate ACK key detected: ${entry.key}`);
    }
    this.byKey.set(entry.key, entry);
    this.acked.push(entry);
    return entry;
  }

  recordAttempt({ key, userId, sku, status, code = null, error = null, cyclePhase = 'runtime', order = null }) {
    const at = new Date().toISOString();
    if (status === 201 && order) {
      return this.recordAck(buildAckEntryFromOrder(order, key, cyclePhase));
    }
    if (status >= 400 && status < 500) {
      this.rejected.push({ at, kind: 'checkout', status, code, key, userId, sku, cyclePhase });
      return null;
    }
    if (status === 0 || status >= 500) {
      this.uncertain.push({ at, kind: 'checkout', status, code, error, key, userId, sku, cyclePhase });
      return null;
    }
    this.uncommitted.push({ at, kind: 'checkout', status, code, error, key, userId, sku, cyclePhase });
    return null;
  }

  snapshotCounts() {
    return {
      acked: this.acked.length,
      uncertain: this.uncertain.length,
      rejected: this.rejected.length,
      uncommitted: this.uncommitted.length,
    };
  }
}

function writeNdjson(filePath, rows) {
  const content = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
  fs.writeFileSync(filePath, content, 'utf8');
}

function exportCycleLedgerArtifacts(cycleDir, {
  preCutAcked,
  postCutAcked,
  allAttemptsLedger,
  verificationResult,
  preReplayStats,
  storedAfter,
}) {
  fs.mkdirSync(cycleDir, { recursive: true });
  const preKeySet = new Set(preCutAcked.map((x) => x.key));
  const postKeySet = new Set(postCutAcked.map((x) => x.key));
  const combinedAcked = [...preCutAcked, ...postCutAcked];

  writeNdjson(path.join(cycleDir, 'acks-all.ndjson'), combinedAcked);
  writeNdjson(path.join(cycleDir, 'acks-pre-cut.ndjson'), preCutAcked);
  writeNdjson(path.join(cycleDir, 'acks-post-cut.ndjson'), postCutAcked);
  writeNdjson(path.join(cycleDir, 'acks-uncertain.ndjson'), allAttemptsLedger.uncertain);
  writeNdjson(path.join(cycleDir, 'acks-rejected.ndjson'), allAttemptsLedger.rejected);
  writeNdjson(path.join(cycleDir, 'acks-uncommitted.ndjson'), allAttemptsLedger.uncommitted);

  const summary = {
    exportedAtUtc: new Date().toISOString(),
    counts: {
      preCutAcked: preCutAcked.length,
      postCutAcked: postCutAcked.length,
      combinedAcked: combinedAcked.length,
      restoredDatabaseOrders: storedAfter.length,
      uncertainAttempts: allAttemptsLedger.uncertain.length,
      rejectedAttempts: allAttemptsLedger.rejected.length,
      uncommittedAttempts: allAttemptsLedger.uncommitted.length,
    },
    preCutAudit: {
      acknowledged: verificationResult.cmpPre.acknowledged,
      verified: verificationResult.cmpPre.verified.length,
      missing: verificationResult.cmpPre.missing,
      mismatches: verificationResult.cmpPre.mismatches,
      duplicateAckKeys: verificationResult.cmpPre.duplicateAckKeys,
      duplicateRestoredKeys: verificationResult.cmpPre.duplicateRestoredKeys,
      duplicateOrderIds: verificationResult.cmpPre.duplicateOrderIds,
      incompleteSnapshots: verificationResult.cmpPre.incompleteSnapshots,
      unverified: verificationResult.cmpPre.unverified,
    },
    postCutAudit: {
      acknowledged: verificationResult.cmpPost.acknowledged,
      verified: verificationResult.cmpPost.verified.length,
      missing: verificationResult.cmpPost.missing,
      mismatches: verificationResult.cmpPost.mismatches,
      duplicateAckKeys: verificationResult.cmpPost.duplicateAckKeys,
      duplicateRestoredKeys: verificationResult.cmpPost.duplicateRestoredKeys,
      duplicateOrderIds: verificationResult.cmpPost.duplicateOrderIds,
      incompleteSnapshots: verificationResult.cmpPost.incompleteSnapshots,
      unverified: verificationResult.cmpPost.unverified,
    },
    recoveredSnapshotSummary: {
      totalRows: storedAfter.length,
      preCutMatchedRows: storedAfter.filter((r) => preKeySet.has(r.key)).length,
      postCutMatchedRows: storedAfter.filter((r) => postKeySet.has(r.key)).length,
      samplePreCutOrderIds: verificationResult.cmpPre.verified.slice(0, 5).map((v) => v.orderId),
      samplePostCutOrderIds: verificationResult.cmpPost.verified.slice(0, 5).map((v) => v.orderId),
    },
    auditStatsBeforeReplay: preReplayStats,
  };
  fs.writeFileSync(path.join(cycleDir, 'pre-replay-audit.json'), JSON.stringify(summary, null, 2));
  return summary;
}

function startAckDriver(ledger, startUid = 2000, skuPool = [1, 3, 4, 5, 7], cyclePhase = 'dr-driver') {
  let stopFlag = false;
  const localAcked = [];
  const errors = [];
  let seq = 0;

  const p = (async () => {
    const workers = Array.from({ length: 4 }, (_, w) => (async () => {
      while (!stopFlag) {
        const uid = startUid + ((seq++) % 1500);
        const sku = skuPool[w % skuPool.length];
        const key = randomUUID();
        try {
          const ck = await loginBuyer(uid);
          if (!ck) { await new Promise((r) => setTimeout(r, 120)); continue; }
          const res = await api('POST', '/api/flashsale/checkout', {
            cookie: ck,
            headers: { 'idempotency-key': key },
            body: { user_id: uid, payment_method: 'QRIS', items: [{ product_id: sku, quantity: 1 }] },
          });
          if (res.status === 201 && res.body?.order) {
            const entry = ledger.recordAttempt({
              key,
              userId: uid,
              sku,
              status: 201,
              cyclePhase,
              order: res.body.order,
            });
            localAcked.push(entry);
          } else {
            ledger.recordAttempt({
              key,
              userId: uid,
              sku,
              status: res.status,
              code: res.body?.code || null,
              cyclePhase,
            });
            if (res.status >= 500 || res.status === 0) {
              errors.push({ at: new Date().toISOString(), status: res.status, code: res.body?.code });
            }
          }
        } catch (err) {
          ledger.recordAttempt({
            key,
            userId: uid,
            sku,
            status: 0,
            error: err.message,
            cyclePhase,
          });
          errors.push({ at: new Date().toISOString(), err: err.message });
        }
        await new Promise((r) => setTimeout(r, 80));
      }
    })());
    await Promise.all(workers);
  })();

  return {
    acked: localAcked,
    errors,
    async stop() {
      stopFlag = true;
      await p;
      return { ackedCount: localAcked.length, errorCount: errors.length };
    },
  };
}

async function batchSeedConfirmedOrders(ledger, targetCount, startUid = 4000, cyclePhase = 'seed') {
  const batchAcked = [];
  const buyersPerWave = 24;
  let uidCursor = startUid;
  let waves = 0;
  const skus = [1, 3, 4, 5, 7, 8];
  while (batchAcked.length < targetCount) {
    waves += 1;
    if (waves > 350) {
      throw new Error(`batchSeedConfirmedOrders exceeded 350 waves (${batchAcked.length}/${targetCount} acked, uidCursor=${uidCursor})`);
    }
    const wave = Array.from({ length: buyersPerWave }, (_, i) => uidCursor + i);
    uidCursor += buyersPerWave;
    if (uidCursor > 15500) uidCursor = startUid;
    await Promise.all(wave.map(async (uid, idx) => {
      try {
        const ck = await loginBuyer(uid);
        if (!ck) return;
        for (let rep = 0; rep < 3 && batchAcked.length < targetCount; rep++) {
          const sku = skus[(idx + rep) % skus.length];
          const key = randomUUID();
          try {
            const res = await api('POST', '/api/flashsale/checkout', {
              cookie: ck,
              headers: { 'idempotency-key': key },
              body: { user_id: uid, payment_method: 'QRIS', items: [{ product_id: sku, quantity: 1 }] },
            });
            if (res.status === 201 && res.body?.order) {
              const entry = ledger.recordAttempt({
                key,
                userId: uid,
                sku,
                status: 201,
                cyclePhase,
                order: res.body.order,
              });
              batchAcked.push(entry);
            } else {
              ledger.recordAttempt({
                key,
                userId: uid,
                sku,
                status: res.status,
                code: res.body?.code || null,
                cyclePhase,
              });
            }
          } catch (err) {
            ledger.recordAttempt({
              key,
              userId: uid,
              sku,
              status: 0,
              error: err.message,
              cyclePhase,
            });
          }
        }
      } catch {}
    }));
  }
  return batchAcked;
}

function getAllSiteServices(manifest, site) {
  const sh = siteShort(site);
  const list = [`ingress-${sh}`, `backend-${sh}`, `edge-${sh}`, `minio-${sh}`, `redis-cache-${sh}`, `redis-sentinel-${sh}`, `redis-session-${sh}`];
  for (const s of Object.values(manifest.shards).filter((x) => x.state !== 'removed')) {
    list.push(`pool-${s.id}-${sh}`, `pg-${s.id}-${sh}`);
  }
  return list;
}

function listContainerNetworks(containerName, env) {
  try {
    const out = execFileSync('docker', ['inspect', '-f', '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}', containerName], { env, encoding: 'utf8' }).trim();
    return out.split(/\s+/).filter(Boolean);
  } catch {
    return [];
  }
}

function verifyPreCutBaselineAgainstDb(ctx, cumulativeClientAcks, ledger, initialBaselineKeys) {
  const stored = fetchStoredOrders(ctx);
  const ackKeySet = new Set(cumulativeClientAcks.map((a) => a.key));
  const uncertainKeySet = new Set(ledger.uncertain.map((u) => u.key));
  const unaccounted = stored.filter(
    (r) => !initialBaselineKeys.has(r.key) && !ackKeySet.has(r.key) && !uncertainKeySet.has(r.key),
  );
  const uncertainCommitted = stored.filter((r) => uncertainKeySet.has(r.key));
  assert.equal(
    unaccounted.length,
    0,
    `Stored DB contains ${unaccounted.length} unaccounted rows not in initialBaseline/acked/uncertain ledger`,
  );
  const cmp = compareAcknowledgements(cumulativeClientAcks, stored, { strict: true });
  assert.equal(
    cmp.missing.length + cmp.mismatches.length + cmp.incompleteSnapshots.length + cmp.duplicateAckKeys.length + cmp.duplicateRestoredKeys.length,
    0,
    'Cumulative external HTTP ACK ledger must match pre-cut database state cleanly',
  );
  return { stored, uncertainCommittedCount: uncertainCommitted.length };
}

function runCycleVerifierSelfTest() {
  const mkPair = (idx) => {
    const key = `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`;
    const orderId = String(100000000 + idx);
    const userId = 4000 + idx;
    const deliveryAddress = `Address ${idx}`;
    const addressSha256 = createHash('sha256').update(deliveryAddress).digest('hex');
    return {
      ack: {
        at: new Date(Date.UTC(2026, 10, 26, 12, 0, idx)).toISOString(),
        kind: 'checkout',
        status: 201,
        key,
        orderId,
        items: [{ product_id: 3, quantity: 1 }],
        snapshot: {
          userId,
          paymentMethod: 'QRIS',
          paymentSimulation: 'instant',
          totalAmount: '1500000.00',
          status: 'CONFIRMED',
          addressSha256,
          items: [{ product_id: 3, quantity: 1, unit_price: '1500000.00' }],
        },
      },
      stored: {
        key,
        orderId,
        userId,
        paymentMethod: 'QRIS',
        paymentSimulation: 'instant',
        totalAmount: '1500000.00',
        status: 'CONFIRMED',
        deliveryAddress,
        items: [{ product_id: 3, quantity: 1, unit_price: '1500000.00' }],
      },
    };
  };
  const p1 = mkPair(1);
  const p2 = mkPair(2);
  const p3 = mkPair(3);
  const preCut = [p1.ack, p2.ack];
  const postCut = [p3.ack];
  const healthyDb = [p1.stored, p2.stored, p3.stored];

  // 1. Clean baseline passes
  const passRes = assertRecoveryAcknowledgements({
    preCutAcked: preCut,
    postCutAcked: postCut,
    restored: healthyDb,
    label: 'self-test-clean',
  });
  assert.equal(passRes.cmpPre.verified.length, 2);
  assert.equal(passRes.cmpPost.verified.length, 1);

  // 2. Corrupted pre-cut total_amount MUST throw (proving cmpPre.mismatches bug is fixed!)
  const tamperedPre = structuredClone(healthyDb);
  tamperedPre[0].totalAmount = '999.00';
  assert.throws(
    () => assertRecoveryAcknowledgements({ preCutAcked: preCut, postCutAcked: postCut, restored: tamperedPre, label: 'self-test-tampered-pre' }),
    /pre-cut payload mismatches \(1\)/,
  );

  // 3. Corrupted pre-cut userId MUST throw
  const wrongOwnerPre = structuredClone(healthyDb);
  wrongOwnerPre[1].userId = 99999;
  assert.throws(
    () => assertRecoveryAcknowledgements({ preCutAcked: preCut, postCutAcked: postCut, restored: wrongOwnerPre, label: 'self-test-owner-pre' }),
    /pre-cut payload mismatches \(1\)/,
  );

  // 4. Empty preCutAcked MUST throw
  assert.throws(
    () => assertRecoveryAcknowledgements({ preCutAcked: [], postCutAcked: postCut, restored: healthyDb, label: 'self-test-empty-pre' }),
    /unexpected empty pre-cut acknowledgement set/,
  );

  // 5. Missing post-cut ACK MUST throw
  const missingPostDb = healthyDb.slice(0, 2);
  assert.throws(
    () => assertRecoveryAcknowledgements({ preCutAcked: preCut, postCutAcked: postCut, restored: missingPostDb, label: 'self-test-missing-post' }),
    /missing post-cut acknowledged orders \(1\)/,
  );

  console.log(JSON.stringify({ ok: true, selfTest: 'verify-r4-dr strict recovery verifier checks passed (5/5)' }, null, 2));
}

async function runFullDualSiteDestructionCycle(
  ctx,
  ledger,
  initialBaselineKeys,
  cycleName,
  targetOrderTotal,
  minPreBatch = 600,
) {
  const manifest = ensureTopology(ctx);
  const activeIds = Object.values(manifest.shards).filter((s) => s.state === 'active').map((s) => s.id);
  const startPreCount = ledger.acked.length;
  const needToSeed = Math.max(minPreBatch, targetOrderTotal - startPreCount);
  await batchSeedConfirmedOrders(
    ledger,
    needToSeed,
    cycleName === 'cycle1' ? 4000 : 8500,
    `${cycleName}-pre-cut`,
  );

  // Freeze an exact copy of 100% real HTTP pre-cut ACKs (ZERO SQL reconstruction!)
  const preCutLedger = ledger.acked.slice();
  assert(preCutLedger.length >= targetOrderTotal, `Expected >=${targetOrderTotal} HTTP ACKs in pre-cut ledger, got ${preCutLedger.length}`);
  const preBaselineCheck = verifyPreCutBaselineAgainstDb(ctx, preCutLedger, ledger, initialBaselineKeys);

  const lastPreCutAckAtUtc = preCutLedger.at(-1).at;

  // Take compatible global backup cut + MinIO asset snapshot
  const cut = createGlobalBackupCut(ctx, `r4-dual-${cycleName}`);
  const verifiedCut = verifyBackupCut(ctx, cut.cutId);
  assert.equal(verifiedCut.ok, true);
  const snapLabel = `r4-assets-${cycleName}`;
  execDrCompose(ctx, ['--profile', 'asset-ops', 'run', '--rm', 'asset-admin', 'snapshot', snapLabel, 'minio-j']);

  // Write >=64 real post-cut HTTP ACKs AFTER backup cut, capture LSNs, then switch WAL to recovery archive
  const postCutAcks = await batchSeedConfirmedOrders(
    ledger,
    64,
    cycleName === 'cycle1' ? 12000 : 13500,
    `${cycleName}-post-cut`,
  );
  assert(postCutAcks.length >= 64, `Expected >=64 post-cut ACKs, got ${postCutAcks.length}`);
  const lastPostCutAckAtUtc = postCutAcks.at(-1).at;
  const preT0WalState = captureShardWalState(ctx);
  const walSwitchResult = await switchWalOnActiveShards(ctx);
  const walSwitchCompletedAtUtc = new Date().toISOString();
  await new Promise((r) => setTimeout(r, 1500));

  // Total Dual-Site Destruction: kill & remove BOTH sites' app, DB, pool, MinIO, edge, Redis, sentinel containers AND ALL runtime data volumes!
  const t0Ms = Date.now();
  const t0InjectionUtc = new Date(t0Ms).toISOString();
  const siteServices = [...getAllSiteServices(manifest, 'site-j'), ...getAllSiteServices(manifest, 'site-s')];
  const destroyedContainers = ['global-router', ...siteServices];
  try { execDrCompose(ctx, ['rm', '-sf', ...destroyedContainers]); } catch {}

  const allSiteVolumes = [
    'redis-session-j-data', 'redis-session-s-data',
    'sentinel-j-data', 'sentinel-s-data',
    'minio-j-data', 'minio-s-data',
    'edge-j-cache', 'edge-s-cache',
  ];
  for (const sid of activeIds) {
    allSiteVolumes.push(`pg-${sid}-j-data`, `pg-${sid}-s-data`);
  }
  const destroyedVolumes = allSiteVolumes.map((v) => `${DR_PROJECT}_${v}`);
  execFileSync('docker', ['volume', 'rm', '-f', ...destroyedVolumes], { env: ctx.env, stdio: 'ignore' });

  // Reconstruct BOTH sites purely from preserved /recovery (cut + WAL + MinIO snapshots) & /runtime!
  // 1) Bring up session Redis/Sentinel & MinIO/Edge & restore MinIO assets with SHA-256 verification
  execDrCompose(ctx, [
    'up', '-d', '--no-build', '--wait', '--wait-timeout', '120',
    'redis-session-j', 'redis-session-s', 'redis-sentinel-j', 'redis-sentinel-s',
    'redis-cache-j', 'redis-cache-s', 'minio-j', 'minio-s', 'edge-j', 'edge-s',
  ]);
  execDrCompose(ctx, ['--profile', 'asset-ops', 'run', '--rm', 'asset-admin', 'restore', snapLabel, 'assets', 'minio-j minio-s']);
  const t1InfraMs = Date.now();

  // 2) Reconstruct all PG shards (basebackup + WAL replay + sync streaming re-protect + Pgpool-II)
  const restoreRes = await restoreShardsFromCut(ctx, cut.cutId, activeIds, { walReplay: true });
  assert.equal(restoreRes.ok, true);
  const t2DbMs = Date.now();

  // 3) Bring up stateless backends, site ingresses, global-router & probe health/live
  execDrCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '150', 'backend-j', 'backend-s', 'ingress-j', 'ingress-s', 'global-router']);
  const liveProbe = await api('GET', '/_global/live');
  const healthProbe = await api('GET', '/api/health');
  assert.equal(liveProbe.status, 200);
  assert.equal(healthProbe.status, 200);
  const t3ServiceMs = Date.now();

  // 4) PRE-REPLAY STRICT VERIFICATION (BEFORE ANY 200 DUPLICATE REPLAY OR NEW LIVE CHECKOUT!)
  const storedAfter = fetchStoredOrders(ctx);
  const preKeySetAfter = new Set(preCutLedger.map((a) => a.key));
  const postKeySetAfter = new Set(postCutAcks.map((a) => a.key));
  const uncertainKeySetAfter = new Set(ledger.uncertain.map((u) => u.key));
  const unaccountedAfter = storedAfter.filter(
    (r) => !initialBaselineKeys.has(r.key) && !preKeySetAfter.has(r.key) && !postKeySetAfter.has(r.key) && !uncertainKeySetAfter.has(r.key),
  );
  const uncertainCommittedAfter = storedAfter.filter((r) => uncertainKeySetAfter.has(r.key));
  assert.equal(
    unaccountedAfter.length,
    0,
    `${cycleName} restored DB contains ${unaccountedAfter.length} unaccounted rows outside baseline/pre-cut/post-cut/uncertain ledgers`,
  );
  const strictVerification = assertRecoveryAcknowledgements({
    preCutAcked: preCutLedger,
    postCutAcked: postCutAcks,
    restored: storedAfter,
    label: `DR-R4-DUAL-SITE-${cycleName.toUpperCase()}`,
  });
  const auditBeforeReplay = (await api('GET', '/api/stats')).body;
  assert.equal(auditBeforeReplay.ok, true);
  assert.equal(Number(auditBeforeReplay.negative_stock), 0);
  assert.equal(Number(auditBeforeReplay.stock_mismatches), 0);
  assert.equal(Number(auditBeforeReplay.duplicate_keys), 0);
  assert.equal(Number(auditBeforeReplay.invalid_orders), 0);
  const postRestoreWalState = captureShardWalState(ctx);

  // Persist portable pre-replay NDJSON ledgers & structured comparison report
  const cycleLedgerDir = path.join(OUT_DIR, 'ledgers', cycleName);
  const exportedLedgerSummary = exportCycleLedgerArtifacts(cycleLedgerDir, {
    preCutAcked: preCutLedger,
    postCutAcked: postCutAcks,
    allAttemptsLedger: ledger,
    verificationResult: strictVerification,
    preReplayStats: auditBeforeReplay,
    storedAfter,
  });

  // 5) POST-VERIFICATION REPLAY & FIRST BUSINESS OPERATION + CDN CHECK
  const sampleAck = postCutAcks[0];
  const replayCk = await loginBuyer(sampleAck.snapshot.userId);
  const replayRes = await api('POST', '/api/flashsale/checkout', {
    cookie: replayCk,
    headers: { 'idempotency-key': sampleAck.key },
    body: {
      user_id: sampleAck.snapshot.userId,
      payment_method: sampleAck.snapshot.paymentMethod,
      items: sampleAck.items,
    },
  });
  assert.equal(replayRes.status, 200);
  assert.equal(replayRes.body.code, 'DUPLICATE');
  assert.equal(String(replayRes.body.order.id), String(sampleAck.orderId));

  const liveUid = cycleName === 'cycle1' ? 14800 : 14900;
  const liveKey = randomUUID();
  const liveCk = await loginBuyer(liveUid);
  const liveCo = await api('POST', '/api/flashsale/checkout', {
    cookie: liveCk,
    headers: { 'idempotency-key': liveKey },
    body: { user_id: liveUid, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] },
  });
  assert.equal(liveCo.status, 201);
  // Keep cumulative ledger exact if another cycle follows!
  ledger.recordAttempt({
    key: liveKey,
    userId: liveUid,
    sku: 3,
    status: 201,
    cyclePhase: `${cycleName}-post-restore-live`,
    order: liveCo.body.order,
  });

  const assetRes = await fetch(`${DR_BASE}/assets/product-images/phone-x-v1.webp`);
  assert.equal(assetRes.status, 200);
  const t4FirstBizMs = Date.now();
  const auditAfter = (await api('GET', '/api/stats')).body;
  assert.equal(auditAfter.ok, true);

  // Measure honest RPO & phase-separated RTO bounds
  const infraRestoreSeconds = Number(((t1InfraMs - t0Ms) / 1000).toFixed(2));
  const dbRestoreSeconds = Number(((t2DbMs - t0Ms) / 1000).toFixed(2));
  const serviceRtoSeconds = Math.round((t3ServiceMs - t0Ms) / 1000);
  const serviceRtoExactSeconds = Number(((t3ServiceMs - t0Ms) / 1000).toFixed(2));
  const firstBusinessOpSeconds = Number(((t4FirstBizMs - t0Ms) / 1000).toFixed(2));
  const cutAgeAtT0Seconds = Number(((t0Ms - Date.parse(cut.completedAt)) / 1000).toFixed(2));
  const temporalRpoBoundSeconds = Number(Math.max(0, (t0Ms - Date.parse(lastPostCutAckAtUtc)) / 1000).toFixed(2));

  return {
    ok: true,
    cycle: cycleName,
    cutId: cut.cutId,
    cutStartedAtUtc: cut.startedAt,
    cutCompletedAtUtc: cut.completedAt,
    lastPreCutAckAtUtc,
    lastPostCutAckAtUtc,
    walSwitchCompletedAtUtc,
    t0InjectionUtc,
    t1InfraUpUtc: new Date(t1InfraMs).toISOString(),
    t2DbRestoredUtc: new Date(t2DbMs).toISOString(),
    t3ServiceRestoredUtc: new Date(t3ServiceMs).toISOString(),
    t4FirstBusinessOpUtc: new Date(t4FirstBizMs).toISOString(),
    infraRestoreSeconds,
    dbRestoreSeconds,
    rtoSeconds: serviceRtoSeconds,
    serviceRtoExactSeconds,
    firstBusinessOpSeconds,
    redundancyRestoredSeconds: dbRestoreSeconds,
    cutAgeAtT0Seconds,
    observedAcknowledgedOrderLoss: 0,
    temporalRpoBoundSeconds,
    rpoNote: `Observed acknowledged order loss = 0 (pre=${strictVerification.cmpPre.verified.length}, post=${strictVerification.cmpPost.verified.length}); temporalRpoBoundSeconds = interval between last acknowledged checkout before T0 and fault injection T0.`,
    timingVerdict: recoveryTimingVerdict(serviceRtoSeconds, temporalRpoBoundSeconds),
    preCutOrdersVerified: strictVerification.cmpPre.verified.length,
    postCutWalOrdersRecovered: strictVerification.cmpPost.verified.length,
    uncertainCommittedInDb: uncertainCommittedAfter.length,
    unaccountedDbRows: unaccountedAfter.length,
    totalRecoveredBeforeReplay: storedAfter.length,
    missingPreOrPost: strictVerification.cmpPre.missing.length + strictVerification.cmpPost.missing.length,
    mismatches: strictVerification.cmpPre.mismatches.length + strictVerification.cmpPost.mismatches.length,
    duplicateKeys: strictVerification.cmpPre.duplicateAckKeys.length + strictVerification.cmpPost.duplicateAckKeys.length,
    incompleteSnapshots: strictVerification.cmpPre.incompleteSnapshots.length + strictVerification.cmpPost.incompleteSnapshots.length,
    preT0WalState,
    walSwitchResult,
    postRestoreWalState,
    destroyedArtifacts: {
      containerCount: destroyedContainers.length,
      containers: destroyedContainers,
      volumeCount: destroyedVolumes.length,
      volumes: destroyedVolumes,
    },
    preservedRecoveryArtifacts: {
      backupCutManifest: `manifests/${cut.cutId}.json`,
      assetSnapshotLabel: snapLabel,
      walShardsPreserved: activeIds,
    },
    ledgerArtifactsDir: path.relative(process.cwd(), cycleLedgerDir).replace(/\\/g, '/'),
    ledgerSnapshotCounts: exportedLedgerSummary.counts,
    replayPreDisasterIdempotentOk: true,
    livePostRestoreCheckoutStatus: liveCo.status,
    cdnRestoredAssetStatus: assetRes.status,
    auditBeforeReplayOk: auditBeforeReplay.ok,
    auditOk: auditAfter.ok,
    negativeStock: auditAfter.negative_stock,
    duplicateDbKeys: auditAfter.duplicate_keys,
    stockMismatches: auditAfter.stock_mismatches,
  };
}

async function main() {
  if (SELF_TEST) {
    runCycleVerifierSelfTest();
    return;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const mainCtx = getContext({ project: 'teduh-multisite' });
  const origEnv = {
    COMPOSE_PROJECT_NAME: process.env.COMPOSE_PROJECT_NAME,
    TEDUH_GLOBAL_PORT: process.env.TEDUH_GLOBAL_PORT,
    SESSION_SYNTHETIC_BUYERS: process.env.SESSION_SYNTHETIC_BUYERS,
  };
  process.env.COMPOSE_PROJECT_NAME = DR_PROJECT;
  process.env.TEDUH_GLOBAL_PORT = String(DR_PORT);
  process.env.SESSION_SYNTHETIC_BUYERS = 'yes';

  const ctx = getDrCtx();
  ctx.env.COMPOSE_PROJECT_NAME = DR_PROJECT;
  ctx.env.TEDUH_GLOBAL_PORT = String(DR_PORT);
  ctx.env.SESSION_SYNTHETIC_BUYERS = 'yes';
  ctx.env.FLASH_BACKUP_INTERVAL = '8';
  ctx.env.FLASH_BACKUP_ENABLED = 'yes';

  // Pause main teduh-multisite during isolated DR destruction runs (protected rapid-mind & manajemen-kost stay untouched)
  try { execFileSync('docker', composeArgs(mainCtx, ['stop']), { env: mainCtx.env, stdio: 'ignore', timeout: 120000 }); } catch {}

  const ledger = new ExternalAckLedger();
  const results = {};
  try {
    try { execDrCompose(ctx, ['down', '--volumes', '--remove-orphans']); } catch {}
    fs.rmSync(ctx.runtimeRoot, { recursive: true, force: true });
    fs.rmSync(ctx.recoveryRoot, { recursive: true, force: true });
    fs.mkdirSync(ctx.runtimeRoot, { recursive: true });
    fs.mkdirSync(ctx.recoveryRoot, { recursive: true });

    let manifest = ensureTopology(ctx, 3);
    execDrCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '180'], { timeout: 240000 });
    execDrCompose(ctx, ['--profile', 'asset-ops', 'run', '--rm', 'asset-admin', 'upload'], { timeout: 120000 });
    manifest = await bootstrapShards(ctx, manifest, {
      openWindow: true,
      resetRights: true,
      syntheticBuyers: true,
      supplyBySku: { 1: 4000, 2: 2000, 3: 8000, 4: 6000, 5: 6000, 6: 2000, 7: 6000, 8: 3000 },
      syntheticBuyerCount: 15000,
    });

    const initialBaselineOrders = fetchStoredOrders(ctx);
    const initialBaselineCount = initialBaselineOrders.length;
    const initialBaselineKeys = new Set(initialBaselineOrders.map((o) => o.key));

    // 1. DR-R4-ALL-BE-DOWN: Kill ALL backend-j replicas independently -> Site S handles 100% traffic with 0 lost ACKs -> restore backend-j
    {
      const drv = startAckDriver(ledger, 2000, [1, 3, 4, 5, 7], 'dr-r4-all-be-down');
      await new Promise((r) => setTimeout(r, 1500));
      const t0 = Date.now();
      execFileSync('docker', ['kill', '--signal=SIGKILL', `${DR_PROJECT}-backend-j-1`, `${DR_PROJECT}-backend-j-2`], { env: ctx.env, stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 2500));
      const resMid = await api('GET', '/api/products');
      assert.equal(resMid.status, 200);
      execDrCompose(ctx, ['up', '-d', '--no-deps', '--wait', 'backend-j']);
      const rtoSeconds = Math.round((Date.now() - t0) / 1000);
      await drv.stop();
      const storedAfter = fetchStoredOrders(ctx);
      const strict = assertRecoveryAcknowledgements({
        preCutAcked: [],
        postCutAcked: drv.acked,
        restored: storedAfter,
        allowEmptyPre: true,
        label: 'DR-R4-ALL-BE-DOWN',
      });
      results['DR-R4-ALL-BE-DOWN'] = {
        ok: true,
        rtoSeconds,
        ackedVerified: strict.cmpPost.verified.length,
        missing: strict.cmpPost.missing.length,
        mismatches: strict.cmpPost.mismatches.length,
      };
    }

    // 2. DR-R4-NET-ISOLATE: Full Site J Docker network isolation (all nets disconnected) -> fencing -> failover -> network reconnect -> pg_rewind recovery
    {
      const drv = startAckDriver(ledger, 2200, [1, 3, 4, 5, 7], 'dr-r4-net-isolate');
      await new Promise((r) => setTimeout(r, 1500));
      const disconnected = [];
      const jContNames = getAllSiteServices(ensureTopology(ctx), 'site-j').map((s) => `${DR_PROJECT}-${s}-1`).concat([`${DR_PROJECT}-backend-j-2`]);
      for (const cName of jContNames) {
        const nets = listContainerNetworks(cName, ctx.env);
        for (const n of nets) {
          try {
            execFileSync('docker', ['network', 'disconnect', '-f', n, cName], { env: ctx.env, stdio: 'ignore' });
            disconnected.push({ cName, net: n });
          } catch {}
        }
      }
      const t0 = Date.now();
      const fo = await failoverSite(ctx, 'site-j');
      const failoverRtoSec = Math.round((Date.now() - t0) / 1000);
      await new Promise((r) => setTimeout(r, 1500));
      for (const { cName, net } of disconnected) {
        try { execFileSync('docker', ['network', 'connect', net, cName], { env: ctx.env, stdio: 'ignore' }); } catch {}
      }
      try { execDrCompose(ctx, ['rm', '-sf', 'ingress-j', 'backend-j', 'redis-session-j', 'redis-sentinel-j', 'redis-cache-j', 'edge-j', 'minio-j', 'pool-a-j', 'pool-b-j', 'pool-c-j']); } catch {}
      fencePgNodeVolume(ctx, 'pg-a-j', 'r4-net-isolate');
      try { execDrCompose(ctx, ['stop', 'pg-a-j']); } catch {}
      let fencedExit = null;
      try {
        execDrCompose(ctx, ['start', 'pg-a-j']);
        fencedExit = Number(execFileSync('docker', ['wait', `${DR_PROJECT}-pg-a-j-1`], { encoding: 'utf8', timeout: 15000 }).trim());
      } catch {}
      const rec = await recoverSite(ctx, 'site-j', { restoreHome: true });
      await drv.stop();
      const storedAfter = fetchStoredOrders(ctx);
      assert.equal(fo.ok && rec.ok, true);
      const strict = assertRecoveryAcknowledgements({
        preCutAcked: [],
        postCutAcked: drv.acked,
        restored: storedAfter,
        allowEmptyPre: true,
        label: 'DR-R4-NET-ISOLATE',
      });
      results['DR-R4-NET-ISOLATE'] = {
        ok: true,
        disconnectedEdgesCount: disconnected.length,
        failoverRtoSec,
        fencedOldPrimaryExitCode: fencedExit,
        ackedVerified: strict.cmpPost.verified.length,
        missing: strict.cmpPost.missing.length,
        mismatches: strict.cmpPost.mismatches.length,
      };
    }

    // 3. DR-R4-CRASH-PROV & DR-R4-CRASH-RETIRE: Controller crash mid-provision & mid-retire -> resume/reconcile -> audit ok
    {
      try {
        await provisionShard(ctx, { stopAfterPhase: 'sync_init' });
        throw new Error('Expected injected provision crash');
      } catch (e) {
        if (!e.injectedFault) throw e;
      }
      const resProv = await resumePendingMigration(ctx);
      assert.equal(resProv.resumed, true);
      const afterProv = Object.values(ensureTopology(ctx).shards).filter((s) => s.state === 'active').map((s) => s.id);
      assert.equal(afterProv.length, 4);

      try {
        await scaleInRetireShard(ctx, 'd', { stopAfterPhase: 'drained_buckets' });
        throw new Error('Expected injected retire crash');
      } catch (e) {
        if (!e.injectedFault) throw e;
      }
      const resRet = await resumePendingMigration(ctx);
      assert.equal(resRet.resumed, true);
      const afterRet = Object.values(ensureTopology(ctx).shards).filter((s) => s.state === 'active').map((s) => s.id);
      assert.deepEqual(afterRet, ['a', 'b', 'c']);
      clearMigState(ctx);
      const auditCr = (await api('GET', '/api/stats')).body;
      assert.equal(auditCr.ok, true);
      results['DR-R4-CRASH-PROV-RETIRE'] = {
        ok: true,
        provisionResumedFrom: resProv.fromPhase,
        retireResumedFrom: resRet.fromPhase,
        finalActiveShards: afterRet,
        auditOk: auditCr.ok,
      };
    }

    // 4. DR-R4-SCHED-RESTORE: Restore shard 'a' directly from automatically scheduled /recovery/scheduled/sched-* dump + strict payload verify & audit
    {
      await batchSeedConfirmedOrders(ledger, 36, 2800, 'dr-r4-sched-pre');
      const seedDoneSecIso = new Date(Date.now() + 2000).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
      const minSchedId = `sched-${seedDoneSecIso}`;
      execDrCompose(ctx, ['up', '-d', '--no-deps', '--wait', 'recovery-backup']);
      let schedCutDir = null;
      for (let i = 0; i < 40; i++) {
        const schedRoot = path.join(ctx.recoveryRoot, 'scheduled');
        if (fs.existsSync(schedRoot)) {
          const dirs = fs.readdirSync(schedRoot).filter((d) => d.startsWith('sched-') && d >= minSchedId).sort().reverse();
          for (const d of dirs) {
            const metaP = path.join(schedRoot, d, 'schedule-meta.json');
            if (fs.existsSync(metaP)) {
              const meta = JSON.parse(fs.readFileSync(metaP, 'utf8'));
              if (meta.verified >= 3 && fs.existsSync(path.join(schedRoot, d, 'a.dump'))) {
                schedCutDir = { id: d, hostDir: path.join(schedRoot, d), meta };
                break;
              }
            }
          }
        }
        if (schedCutDir) break;
        await new Promise((r) => setTimeout(r, 1500));
      }
      assert(schedCutDir, 'Timed out waiting for post-seed scheduled automatic backup cut');

      const t0 = Date.now();
      const preDestroyShardARows = fetchStoredOrders(ctx, ['a']);
      const preDestroyShardAKeys = new Set(preDestroyShardARows.map((r) => r.key));
      const expectedShardAAcks = ledger.acked.filter((a) => preDestroyShardAKeys.has(a.key));
      assert.ok(expectedShardAAcks.length > 0, 'DR-R4-SCHED-RESTORE must have real HTTP ACKs on shard a');

      try { execDrCompose(ctx, ['rm', '-sf', 'pg-a-j', 'pg-a-s']); } catch {}
      execFileSync('docker', ['volume', 'rm', '-f', `${DR_PROJECT}_pg-a-j-data`, `${DR_PROJECT}_pg-a-s-data`], { env: ctx.env, stdio: 'ignore' });
      execDrCompose(ctx, ['up', '-d', '--no-deps', '--wait', '--wait-timeout', '120', 'pg-a-j']);
      execDrCompose(ctx, ['exec', '-T', 'pg-a-j', 'sh', '-eu', '-c', "PGPASSWORD=\"$POSTGRES_PASSWORD\" psql -U postgres -d flashsale_db -c \"TRUNCATE TABLE order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers, shard_tx.retired_buckets RESTART IDENTITY CASCADE;\""]);
      const dumpStream = fs.readFileSync(path.join(schedCutDir.hostDir, 'a.dump'));
      execFileSync('docker', composeArgs(ctx, ['exec', '-T', 'pg-a-j', 'sh', '-c', 'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore --clean --if-exists --no-owner -U postgres -d flashsale_db']), {
        env: ctx.env,
        input: dumpStream,
        encoding: 'utf8',
        timeout: 120000,
      });
      execDrCompose(ctx, ['up', '-d', '--no-deps', '--wait', '--wait-timeout', '120', 'pg-a-s']);
      sqlSingle(ctx, 'pg-a-j', `ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 ("pg-a-s")'`);
      sqlSingle(ctx, 'pg-a-j', 'SELECT pg_reload_conf()');
      sqlSingle(ctx, 'pg-a-j', "UPDATE shard_tx.local_identity SET writable = true, durability_mode = 'PROTECTED', sync_standby_name = 'pg-a-s', updated_at = now() WHERE id = 1");
      execDrCompose(ctx, ['up', '-d', '--force-recreate', '--no-deps', '--wait', 'pool-a-j', 'pool-a-s']);
      await syncPgpoolAfterTopologyChange(ctx, 'pool-a-j', 'pg-a-j', 'pg-a-s', { allowStandbyDown: false });
      await syncPgpoolAfterTopologyChange(ctx, 'pool-a-s', 'pg-a-j', 'pg-a-s', { allowStandbyDown: false });
      const walADir = path.join(ctx.recoveryRoot, 'wal', 'a');
      try { fs.rmSync(walADir, { recursive: true, force: true }); } catch {}
      fs.mkdirSync(walADir, { recursive: true });
      await switchWalOnActiveShards(ctx);
      const rtoSeconds = Math.round((Date.now() - t0) / 1000);
      const restoredShardARows = fetchStoredOrders(ctx, ['a']);
      const strictSched = assertRecoveryAcknowledgements({
        preCutAcked: expectedShardAAcks,
        postCutAcked: [],
        restored: restoredShardARows,
        allowEmptyPost: true,
        label: 'DR-R4-SCHED-RESTORE',
      });
      const auditSched = (await api('GET', '/api/stats')).body;
      assert.equal(auditSched.ok, true);
      results['DR-R4-SCHED-RESTORE'] = {
        ok: true,
        scheduleId: schedCutDir.id,
        rtoSeconds,
        preDestroyShardAOrders: preDestroyShardARows.length,
        restoredShardAOrders: restoredShardARows.length,
        shardAAcksVerified: strictSched.cmpPre.verified.length,
        missingOrdersFromCut: strictSched.cmpPre.missing.length,
        mismatches: strictSched.cmpPre.mismatches.length,
        auditOk: auditSched.ok,
      };
    }

    // 5. DR-R4-SHARD-PAIR-WAL-PASS vs DR-S07 Cut-Only Negative Control (Individual dual-copy shard loss positive control!)
    {
      const preShardARows = fetchStoredOrders(ctx, ['a']);
      const preShardAKeySet = new Set(preShardARows.map((r) => r.key));
      const preCutShardAAcks = ledger.acked.filter((a) => preShardAKeySet.has(a.key));
      const cutShardWal = createGlobalBackupCut(ctx, 'r4-shard-a-wal-pass');
      const curTop = ensureTopology(ctx);
      const shardAUid = (() => {
        for (let u = 3800; u < 4100; u++) {
          if (curTop.buyerBuckets[(u * 37) % 4096][0] === 'a') return u;
        }
        return null;
      })();
      assert(shardAUid);
      const ck = await loginBuyer(shardAUid);
      const k = randomUUID();
      const postA = await api('POST', '/api/flashsale/checkout', {
        cookie: ck,
        headers: { 'idempotency-key': k },
        body: { user_id: shardAUid, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] },
      });
      assert.equal(postA.status, 201);
      const postAAck = ledger.recordAttempt({
        key: k,
        userId: shardAUid,
        sku: 3,
        status: 201,
        cyclePhase: 'dr-r4-shard-pair-wal-pass',
        order: postA.body.order,
      });
      const preT0Wal = captureShardWalState(ctx).a;
      await switchWalOnActiveShards(ctx);
      await new Promise((r) => setTimeout(r, 1200));

      const t0Ms = Date.now();
      const t0Utc = new Date(t0Ms).toISOString();
      try { execDrCompose(ctx, ['rm', '-sf', 'pg-a-j', 'pg-a-s']); } catch {}
      execFileSync('docker', ['volume', 'rm', '-f', `${DR_PROJECT}_pg-a-j-data`, `${DR_PROJECT}_pg-a-s-data`], { env: ctx.env, stdio: 'ignore' });
      const resWalPass = await restoreShardsFromCut(ctx, cutShardWal.cutId, ['a'], { walReplay: true });
      const walADir = path.join(ctx.recoveryRoot, 'wal', 'a');
      try { fs.rmSync(walADir, { recursive: true, force: true }); } catch {}
      fs.mkdirSync(walADir, { recursive: true });
      await switchWalOnActiveShards(ctx);
      const rtoSeconds = Math.round((Date.now() - t0Ms) / 1000);
      const restoredShardA = fetchStoredOrders(ctx, ['a']);
      const strictWal = assertRecoveryAcknowledgements({
        preCutAcked: preCutShardAAcks,
        postCutAcked: [postAAck],
        restored: restoredShardA,
        label: 'DR-R4-SHARD-PAIR-WAL-PASS',
      });
      assert.equal(resWalPass.ok, true);
      const temporalRpoBoundSeconds = Number(Math.max(0, (t0Ms - Date.parse(postAAck.at)) / 1000).toFixed(2));
      results['DR-R4-SHARD-PAIR-WAL-PASS'] = {
        ok: true,
        rtoSeconds,
        t0InjectionUtc: t0Utc,
        lastPostCutAckAtUtc: postAAck.at,
        observedAcknowledgedOrderLoss: 0,
        temporalRpoBoundSeconds,
        preT0Wal,
        preCutShardAVerified: strictWal.cmpPre.verified.length,
        postCutOrderId: String(postA.body.order.id),
        postCutOrderRecoveredByWal: strictWal.cmpPost.verified.length === 1,
        mismatches: strictWal.cmpPre.mismatches.length + strictWal.cmpPost.mismatches.length,
        positiveControlNote: 'Direct WAL-replay contrast against DR-S07 cut-only (walReplay:false) negative control.',
      };
    }

    // 6. DR-R4-DUAL-SITE-FULL-1 & DR-R4-DUAL-SITE-FULL-2 (>=2,520 / >=2,920 real HTTP ACKs, BOTH sites wiped: DB+MinIO+Redis+Ingress!)
    results['DR-R4-DUAL-SITE-FULL-1'] = await runFullDualSiteDestructionCycle(
      ctx,
      ledger,
      initialBaselineKeys,
      'cycle1',
      2520,
      800,
    );
    results['DR-R4-DUAL-SITE-FULL-2'] = await runFullDualSiteDestructionCycle(
      ctx,
      ledger,
      initialBaselineKeys,
      'cycle2',
      2920,
      400,
    );

    const outPayload = {
      ok: true,
      mode: IS_V2 ? 'v2-strict-external-ledger' : 'standard',
      timestamp: new Date().toISOString(),
      drProject: DR_PROJECT,
      initialBaselineCount,
      cumulativeHttpLedgerCounts: ledger.snapshotCounts(),
      results,
    };
    fs.writeFileSync(path.join(OUT_DIR, OUT_FILE), JSON.stringify(outPayload, null, 2));
    console.log(JSON.stringify({ ok: true, mode: outPayload.mode, outFile: path.join(OUT_DIR, OUT_FILE), scenariosPassed: Object.keys(results) }, null, 2));
  } finally {
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try { execDrCompose(ctx, ['down', '--volumes', '--remove-orphans']); } catch {}
    fs.rmSync(ctx.runtimeRoot, { recursive: true, force: true });
    fs.rmSync(ctx.recoveryRoot, { recursive: true, force: true });
    execFileSync('docker', composeArgs(mainCtx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '150']), { env: mainCtx.env, stdio: 'inherit', timeout: 240000 });
    execFileSync('docker', composeArgs(mainCtx, ['up', '-d', '--force-recreate', '--no-deps', '--wait', 'pool-a-j', 'pool-a-s', 'pool-b-j', 'pool-b-s', 'pool-c-j', 'pool-c-s']), { env: mainCtx.env, stdio: 'ignore', timeout: 120000 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
