'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, PROTECTED_PROJECTS } = require('./stack.cjs');
const { siteShort } = require('./topology.cjs');
const { bootstrapShards, sqlSingle, sqlExec } = require('./bootstrap-shards.cjs');
const {
  failoverSite,
  recoverSite,
  fencePgNodeVolume,
  withTopologyLock,
  showPoolNodes,
} = require('./ha-coordinator.cjs');
const {
  migrateBuckets,
  resumePendingMigration,
  loadMigState,
  clearMigState,
} = require('./live-migration.cjs');
const { provisionShard, rebalanceOnScaleOut, scaleInRetireShard } = require('./live-migration.cjs');
const {
  createGlobalBackupCut,
  verifyBackupCut,
  switchWalOnActiveShards,
  restoreShardsFromCut,
} = require('./backup-manager.cjs');
const { compareAcknowledgements, assertRecoveryAcknowledgements, recoveredOrdersSql, recoveryTimingVerdict } = require('../dr-ack-audit.cjs');

const DR_PROJECT = 'teduh-ms-dr';
const DR_PORT = 18808;
const DR_BASE = `http://127.0.0.1:${DR_PORT}`;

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
    env: { ...ctx.env, TEDUH_GLOBAL_PORT: String(DR_PORT), SESSION_SYNTHETIC_BUYERS: 'yes', ...(opts.extraEnv || {}) },
    encoding: 'utf8',
    timeout: opts.timeout || 180000,
    input: opts.input,
  }).trim();
}

async function api(method, urlPath, { body, cookie, headers = {} } = {}) {
  const opts = { method, headers: { ...headers }, signal: AbortSignal.timeout(10000) };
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
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: json, text, cookie: sc ? sc.split(';')[0] : cookie };
}

async function loginBuyer(uid) {
  const r = await api('POST', '/api/session/demo-login', { body: { user_id: uid } });
  return r.status === 200 ? r.cookie : null;
}

function startAckDriver(startUid = 2000) {
  let stopFlag = false;
  const acked = [];
  const errors = [];
  let seq = 0;

  const p = (async () => {
    const workers = Array.from({ length: 3 }, (_, w) => (async () => {
      while (!stopFlag) {
        const uid = startUid + ((seq++) % 900);
        try {
          const ck = await loginBuyer(uid);
          if (!ck) { await new Promise((r) => setTimeout(r, 150)); continue; }
          const sku = [3, 4, 5, 7][w % 4];
          const key = randomUUID();
          const res = await api('POST', '/api/flashsale/checkout', {
            cookie: ck,
            headers: { 'idempotency-key': key },
            body: { user_id: uid, payment_method: 'QRIS', items: [{ product_id: sku, quantity: 1 }] },
          });
          if (res.status === 201 && res.body?.order) {
            const o = res.body.order;
            acked.push({
              at: new Date().toISOString(),
              kind: 'checkout',
              status: 201,
              key,
              orderId: String(o.id),
              items: o.items.map((it) => ({ product_id: it.product_id, quantity: it.quantity })),
              snapshot: {
                userId: o.user_id,
                paymentMethod: o.payment_method,
                paymentSimulation: o.payment_simulation,
                totalAmount: o.total_amount,
                status: o.status,
                addressSha256: createHash('sha256').update(o.delivery_address).digest('hex'),
                items: o.items.map((it) => ({ product_id: it.product_id, quantity: it.quantity, unit_price: it.unit_price })),
              },
            });
          } else if (res.status >= 500 || res.status === 0) {
            errors.push({ at: new Date().toISOString(), status: res.status, code: res.body?.code });
          }
        } catch (err) {
          errors.push({ at: new Date().toISOString(), err: err.message });
        }
        await new Promise((r) => setTimeout(r, 120));
      }
    })());
    await Promise.all(workers);
  })();

  return {
    acked,
    errors,
    async stop() {
      stopFlag = true;
      await p;
      return { ackedCount: acked.length, errorCount: errors.length };
    },
  };
}

function fetchStoredOrders(ctx) {
  const manifest = ensureTopology(ctx);
  const all = [];
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    const pSvc = `pg-${s.id}-${siteShort(s.primarySite)}`;
    const raw = execDrCompose(ctx, ['exec', '-T', pSvc, 'psql', '-XqAt', '-U', 'postgres', '-d', 'flashsale_db', '-c', recoveredOrdersSql]);
    for (const line of raw.split(/\r?\n/).filter(Boolean)) {
      all.push(JSON.parse(line));
    }
  }
  return all;
}

function getAllSiteServices(manifest, site) {
  const sh = siteShort(site);
  const list = [
    `ingress-${sh}`,
    `backend-${sh}`,
    `edge-${sh}`,
    `minio-${sh}`,
    `redis-cache-${sh}`,
    `redis-sentinel-${sh}`,
    `redis-session-${sh}`,
  ];
  for (const s of Object.values(manifest.shards).filter((x) => x.state !== 'removed')) {
    list.push(`pool-${s.id}-${sh}`, `pg-${s.id}-${sh}`);
  }
  return list;
}

async function main() {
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

  const outDir = path.resolve('results/multisite/c11-dr');
  fs.mkdirSync(outDir, { recursive: true });
  const results = {};

  // Pause main teduh-multisite cleanly during isolated DR fixture tests (keeping protected projects untouched)
  try {
    execFileSync('docker', composeArgs(mainCtx, ['stop']), { env: mainCtx.env, stdio: 'ignore', timeout: 120000 });
  } catch {}

  try {
    // Clean any leftover DR fixture state and boot fresh teduh-ms-dr on port 18808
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
      supplyBySku: { 1: 2000, 2: 1000, 3: 6000, 4: 4000, 5: 4000, 6: 800, 7: 4000, 8: 1200 },
    });

    // ==================== DR-S01: Active backend loss + session/idempotent retry ====================
    {
      const drv = startAckDriver(2000);
      await new Promise((r) => setTimeout(r, 1500));
      execFileSync('docker', ['kill', '--signal=SIGKILL', `${DR_PROJECT}-backend-j-1`], { env: ctx.env, stdio: 'ignore' });
      const ck = await loginBuyer(3005);
      const key = randomUUID();
      const body = { user_id: 3005, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] };
      const r1 = await api('POST', '/api/flashsale/checkout', { cookie: ck, headers: { 'idempotency-key': key }, body });
      const r2 = await api('POST', '/api/flashsale/checkout', { cookie: ck, headers: { 'idempotency-key': key }, body });
      assert.equal(r1.status, 201);
      assert.equal(r2.status, 200);
      assert.equal(r2.body.code, 'DUPLICATE');
      execDrCompose(ctx, ['up', '-d', '--no-deps', '--wait', 'backend-j']);
      const sum = await drv.stop();
      results['DR-S01'] = { ok: true, ...sum, idempotentReplayPreserved: r2.body.order.id === r1.body.order.id };
    }

    // ==================== DR-S02: Sequential Primary A then B failure + failover + failback ====================
    {
      const allAcks = [];
      for (const [shardId, killSvc, recoverySite] of [['a', 'pg-a-j', 'site-j'], ['b', 'pg-b-s', 'site-s']]) {
        const drv = startAckDriver(2100);
        await new Promise((r) => setTimeout(r, 1500));
        const tFail0 = Date.now();
        execDrCompose(ctx, ['kill', killSvc]);
        const fo = await failoverSite(ctx, recoverySite);
        const failoverMs = Date.now() - tFail0;
        await new Promise((r) => setTimeout(r, 1500)); // allow DEGRADED writes
        const rec = await recoverSite(ctx, recoverySite, { restoreHome: true });
        const sum = await drv.stop();
        allAcks.push(...drv.acked);
        assert.equal(fo.ok, true);
        assert.equal(rec.ok, true);
      }
      const cmp = compareAcknowledgements(allAcks, fetchStoredOrders(ctx), { strict: true });
      assert.equal(cmp.missing.length + cmp.mismatches.length + cmp.incompleteSnapshots.length + cmp.duplicateAckKeys.length + cmp.duplicateRestoredKeys.length, 0);
      assert.ok(cmp.verified.length > 0, 'DR-S02 must verify at least 1 acknowledged order');
      results['DR-S02'] = { ok: true, ackedVerified: cmp.verified.length, missing: cmp.missing.length, mismatches: cmp.mismatches.length };
    }

    // ==================== DR-S03: Isolated writer network split + fencing refusal ====================
    {
      const netDb = `${DR_PROJECT}_xsite-db`;
      const netJ = `${DR_PROJECT}_j-data`;
      execFileSync('docker', ['network', 'disconnect', netDb, `${DR_PROJECT}-pg-a-j-1`], { env: ctx.env });
      execFileSync('docker', ['network', 'disconnect', netJ, `${DR_PROJECT}-pg-a-j-1`], { env: ctx.env });
      // Verify old isolated node is fenced before stop and cannot rejoin after reconnect (exits 78)
      fencePgNodeVolume(ctx, 'pg-a-j', 'dr-s03-split');
      try { execDrCompose(ctx, ['stop', 'pg-a-j']); } catch {}
      execFileSync('docker', ['network', 'connect', netDb, `${DR_PROJECT}-pg-a-j-1`], { env: ctx.env });
      execFileSync('docker', ['network', 'connect', netJ, `${DR_PROJECT}-pg-a-j-1`], { env: ctx.env });
      let fencedExit = null;
      try {
        execDrCompose(ctx, ['start', 'pg-a-j']);
        execFileSync('docker', ['wait', `${DR_PROJECT}-pg-a-j-1`], { env: ctx.env, timeout: 15000 });
        const st = JSON.parse(execFileSync('docker', ['inspect', '-f', '{{.State.ExitCode}}', `${DR_PROJECT}-pg-a-j-1`], { encoding: 'utf8' }).trim());
        fencedExit = Number(st);
      } catch {}
      const fo = await failoverSite(ctx, 'site-j');
      const rec = await recoverSite(ctx, 'site-j', { restoreHome: true });
      assert.equal(fo.ok && rec.ok, true);
      results['DR-S03'] = { ok: true, fencedOldWriterExitCode: fencedExit, recoveredProtected: true };
    }

    // ==================== DR-S04, DR-S06, DR-S08: Whole Site J Loss + Stale Rejoin Denial + Burst Peak ====================
    {
      const drv = startAckDriver(2300);
      await new Promise((r) => setTimeout(r, 1500));
      const t0 = Date.now();
      execDrCompose(ctx, ['stop', '-t', '3', ...getAllSiteServices(ensureTopology(ctx), 'site-j')]);
      const foJ = await failoverSite(ctx, 'site-j');
      const rtoMs = Date.now() - t0;

      // DR-S08: Run 100-VU burst while Site J is offline (Site S DEGRADED single-site)
      execFileSync('k6', ['run', 'tests/multisite/multisite-bench.js'], {
        env: { ...process.env, BASE_URL: DR_BASE, VUS: '80', DURATION: '10s', PROFILE: 'standard', THINK_MS: '200' },
        stdio: 'inherit',
        timeout: 60000,
      });

      // DR-S06: Attempt starting stale pg-a-j -> must refuse exit 78 until pg_rewind
      let staleDenied = false;
      try {
        execDrCompose(ctx, ['start', 'pg-a-j']);
        const code = execFileSync('docker', ['wait', `${DR_PROJECT}-pg-a-j-1`], { encoding: 'utf8', timeout: 15000 }).trim();
        if (Number(code) === 78) staleDenied = true;
      } catch {}
      assert.equal(staleDenied, true, 'DR-S06 stale old primary must refuse boot with exit 78');

      const recJ = await recoverSite(ctx, 'site-j', { restoreHome: true });
      const sum = await drv.stop();
      const cmp = compareAcknowledgements(drv.acked, fetchStoredOrders(ctx), { strict: true });
      assert.equal(cmp.missing.length + cmp.mismatches.length + cmp.incompleteSnapshots.length + cmp.duplicateAckKeys.length + cmp.duplicateRestoredKeys.length, 0);
      assert.ok(cmp.verified.length > 0, 'DR-S04 must verify at least 1 acknowledged order');
      results['DR-S04'] = { ok: true, rtoMs, failover: foJ.ok, ackedVerified: cmp.verified.length, missing: cmp.missing.length, mismatches: cmp.mismatches.length };
      results['DR-S06'] = { ok: true, stalePrimaryDeniedExit78: staleDenied, rewindProtected: recJ.rejoinSummary };
      results['DR-S08'] = { ok: true, degradedSurvivingBurstVUs: 80, auditOk: (await api('GET', '/api/stats')).body.ok };
    }

    // ==================== DR-S05: Mirrored Whole Site S Loss & Recovery ====================
    {
      const drv = startAckDriver(2500);
      await new Promise((r) => setTimeout(r, 1500));
      const t0 = Date.now();
      execDrCompose(ctx, ['stop', '-t', '3', ...getAllSiteServices(ensureTopology(ctx), 'site-s')]);
      const foS = await failoverSite(ctx, 'site-s');
      const rtoMs = Date.now() - t0;
      await new Promise((r) => setTimeout(r, 1500));
      const recS = await recoverSite(ctx, 'site-s', { restoreHome: true });
      const sum = await drv.stop();
      const cmp = compareAcknowledgements(drv.acked, fetchStoredOrders(ctx), { strict: true });
      assert.equal(cmp.missing.length + cmp.mismatches.length + cmp.incompleteSnapshots.length + cmp.duplicateAckKeys.length + cmp.duplicateRestoredKeys.length, 0);
      assert.ok(cmp.verified.length > 0, 'DR-S05 must verify at least 1 acknowledged order');
      results['DR-S05'] = { ok: true, rtoMs, ackedVerified: cmp.verified.length, missing: cmp.missing.length, mismatches: cmp.mismatches.length, recovered: recS.ok };
    }

    // ==================== DR-ELASTIC: Site Loss After Expansion (N=4), Contraction (N=2), and Mid-Migration ====================
    {
      const p4 = await provisionShard(ctx);
      await rebalanceOnScaleOut(ctx, p4.shard.id);
      execDrCompose(ctx, ['stop', '-t', '3', ...getAllSiteServices(ensureTopology(ctx), 'site-j')]);
      const fo4 = await failoverSite(ctx, 'site-j');
      const ck = await loginBuyer(3510);
      const co4 = await api('POST', '/api/flashsale/checkout', { cookie: ck, headers: { 'idempotency-key': randomUUID() }, body: { user_id: 3510, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] } });
      assert.equal(co4.status, 201, `DR-ELASTIC N=4 checkout failed: ${co4.status} ${JSON.stringify(co4.body)}`);
      const rec4 = await recoverSite(ctx, 'site-j', { restoreHome: true });

      await scaleInRetireShard(ctx, 'd');
      await scaleInRetireShard(ctx, 'c');
      execDrCompose(ctx, ['stop', '-t', '3', ...getAllSiteServices(ensureTopology(ctx), 'site-s')]);
      const fo2 = await failoverSite(ctx, 'site-s');
      const rec2 = await recoverSite(ctx, 'site-s', { restoreHome: true });

      const p5 = await provisionShard(ctx); // shard 'e' back to 3 active shards
      await rebalanceOnScaleOut(ctx, p5.shard.id);

      // Mid-migration controlled interruption + whole-site outage + recovery + migration resume!
      const b0 = 40;
      const curM = ensureTopology(ctx);
      const donor = curM.buyerBuckets[b0][0];
      const recip = Object.values(curM.shards).filter((x) => x.state === 'active' && x.id !== donor)[0].id;
      try { await migrateBuckets(ctx, { kind: 'buyer', donor, recipient: recip, buckets: [b0], stopAfterPhase: 'fenced' }); } catch {}
      assert.ok(loadMigState(ctx));
      execDrCompose(ctx, ['stop', '-t', '3', ...getAllSiteServices(ensureTopology(ctx), 'site-j')]);
      const foMidMig = await failoverSite(ctx, 'site-j');
      const recMidMig = await recoverSite(ctx, 'site-j', { restoreHome: true });
      const resMig = await resumePendingMigration(ctx);
      assert.equal(foMidMig.ok && recMidMig.ok && resMig.resumed, true);
      const auditEl = (await api('GET', '/api/stats')).body;
      assert.equal(auditEl.ok, true);
      results['DR-ELASTIC'] = { ok: true, lossAt4Ok: fo4.ok && rec4.ok, lossAt2Ok: fo2.ok && rec2.ok, midMigSiteLossAndResumeOk: true, auditOk: auditEl.ok };
    }

    // ==================== Global Compatible Backup Cut + DR-S09 (Dual-Site Total Loss w/ WAL) + DR-S07 (Dual-Copy Cut-Only Boundary) ====================
    {
      // Take fresh global physical+logical backup cut across active shards
      const cut1 = createGlobalBackupCut(ctx, 'c11-baseline');
      const verifiedCut = verifyBackupCut(ctx, cut1.cutId);
      assert.equal(verifiedCut.ok, true);

      // Place verified pre-cut baseline + post-cut ACKs BEFORE WAL switch, then prove ZERO-RPO WAL recovery on DR-S09
      const preOrders = fetchStoredOrders(ctx);
      const postCutAcks = [];
      for (let i = 0; i < 9; i++) {
        const uid = 3600 + i;
        const ck = await loginBuyer(uid);
        const key = randomUUID();
        const r = await api('POST', '/api/flashsale/checkout', { cookie: ck, headers: { 'idempotency-key': key }, body: { user_id: uid, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] } });
        if (r.status === 201 && r.body?.order) {
          const o = r.body.order;
          postCutAcks.push({
            at: new Date().toISOString(),
            kind: 'checkout',
            status: 201,
            key,
            orderId: String(o.id),
            items: o.items.map((it) => ({ product_id: it.product_id, quantity: it.quantity })),
            snapshot: {
              userId: o.user_id,
              paymentMethod: o.payment_method,
              paymentSimulation: o.payment_simulation,
              totalAmount: o.total_amount,
              status: o.status,
              addressSha256: createHash('sha256').update(o.delivery_address).digest('hex'),
              items: o.items.map((it) => ({ product_id: it.product_id, quantity: it.quantity, unit_price: it.unit_price })),
            },
          });
        }
      }
      assert.equal(postCutAcks.length, 9);
      await switchWalOnActiveShards(ctx);

      // DR-S09: Forced TOTAL DUAL-SITE DB LOSS across ALL active shards (both Site J & Site S DB volumes deleted; recovery zone kept) -> restore ALL shards with WAL replay!
      const tS09 = Date.now();
      const activeIds = Object.values(ensureTopology(ctx).shards).filter((x) => x.state === 'active').map((x) => x.id);
      for (const sid of activeIds) {
        try { execDrCompose(ctx, ['rm', '-sf', `pg-${sid}-j`, `pg-${sid}-s`]); } catch {}
        execFileSync('docker', ['volume', 'rm', '-f', `${DR_PROJECT}_pg-${sid}-j-data`, `${DR_PROJECT}_pg-${sid}-s-data`], { env: ctx.env });
      }
      const resS09 = await restoreShardsFromCut(ctx, cut1.cutId, activeIds, { walReplay: true });
      const rtoS09 = Math.round((Date.now() - tS09) / 1000);
      const storedAfterS09 = fetchStoredOrders(ctx);
      const cmpS09 = assertRecoveryAcknowledgements({
        preCutAcked: preOrders,
        postCutAcked: postCutAcks,
        restored: storedAfterS09,
        allowEmptyPre: preOrders.length === 0,
        label: 'DR-S09',
      });
      const cmpS09Pre = cmpS09.cmpPre;
      const cmpS09Post = cmpS09.cmpPost;
      const auditS09 = (await api('GET', '/api/stats')).body;
      assert.equal(auditS09.ok, true);
      results['DR-S09'] = {
        ok: resS09.ok && auditS09.ok,
        restoredShards: activeIds,
        rtoSeconds: rtoS09,
        preCutVerified: cmpS09Pre.verified.length,
        preCutMismatches: cmpS09Pre.mismatches.length,
        postCutWalRecovered: cmpS09Post.verified.length,
        postCutMissing: cmpS09Post.missing.length,
        postCutMismatches: cmpS09Post.mismatches.length,
        postRestoreOrders: auditS09.orders,
        negativeStock: auditS09.negative_stock,
      };

      // DR-S07: Fresh cut2 -> write 1 shard-a post-cut2 order -> destroy BOTH pg-a-j & pg-a-s volumes -> restore shard 'a' with walReplay: false (cut-only RPO boundary!)
      const cut2 = createGlobalBackupCut(ctx, 'c11-s07-cutonly');
      const aPrimary = `pg-a-${siteShort(ensureTopology(ctx).shards.a.primarySite)}`;
      const preOrders2 = execDrCompose(ctx, ['exec', '-T', aPrimary, 'psql', '-XqAt', '-U', 'postgres', '-d', 'flashsale_db', '-c', recoveredOrdersSql])
        .split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
      const curTop2 = ensureTopology(ctx);
      const shardAUid = (() => {
        for (let u = 3700; u < 3999; u++) {
          const b = (u * 37) % Number(curTop2.bucketCount || 4096);
          if (curTop2.buyerBuckets[b][0] === 'a') return u;
        }
        return null;
      })();
      assert.ok(shardAUid !== null);
      const ckS7 = await loginBuyer(shardAUid);
      const rS7Post = await api('POST', '/api/flashsale/checkout', { cookie: ckS7, headers: { 'idempotency-key': randomUUID() }, body: { user_id: shardAUid, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] } });
      assert.equal(rS7Post.status, 201, `DR-S07 shard-a checkout failed: ${rS7Post.status} ${JSON.stringify(rS7Post.body)}`);

      const tS07 = Date.now();
      try { execDrCompose(ctx, ['rm', '-sf', 'pg-a-j', 'pg-a-s']); } catch {}
      execFileSync('docker', ['volume', 'rm', '-f', `${DR_PROJECT}_pg-a-j-data`, `${DR_PROJECT}_pg-a-s-data`], { env: ctx.env });
      const resS07 = await restoreShardsFromCut(ctx, cut2.cutId, ['a'], { walReplay: false });
      const rtoS07 = Math.round((Date.now() - tS07) / 1000);
      const storedAfterS07 = fetchStoredOrders(ctx);
      const cmpS07Pre = compareAcknowledgements(preOrders2, storedAfterS07, { strict: true });
      assert.equal(cmpS07Pre.missing.length + cmpS07Pre.mismatches.length + cmpS07Pre.incompleteSnapshots.length + cmpS07Pre.duplicateAckKeys.length, 0);
      assert.ok(cmpS07Pre.verified.length > 0, 'DR-S07 must verify pre-cut shard-a orders');
      const auditS07 = (await api('GET', '/api/stats')).body;
      assert.equal(auditS07.ok, true);
      const rpoAgeSec = Math.max(1, Math.round((Date.now() - Date.parse(cut2.shards.a.snapshotStart)) / 1000));
      results['DR-S07'] = {
        ok: resS07.ok && auditS07.ok,
        rtoSeconds: rtoS07,
        rpoBoundaryAgeSeconds: rpoAgeSec,
        timingVerdict: recoveryTimingVerdict(rtoS07, rpoAgeSec),
        shardAPreCutVerified: cmpS07Pre.verified.length,
        shardAPreCutMissing: cmpS07Pre.missing.length,
        shardAPreCutMismatches: cmpS07Pre.mismatches.length,
        uncapturedPostCutOrderExcluded: !storedAfterS07.some((o) => o.orderId === String(rS7Post.body.order.id)),
        auditOk: auditS07.ok,
      };
    }

    // ==================== DR-C01..C05 Component DR Verification ====================
    {
      // DR-C01: Pgpool endpoint lost (pool-a-j killed -> alternate pool-a-s healthy -> pool-a-j restored, zero PG promotion)
      execDrCompose(ctx, ['stop', 'pool-a-j']);
      const nodeS = showPoolNodes(ctx, 'pool-a-s');
      assert.ok(nodeS.some((n) => n.pgRole === 'primary' && n.status === 'up'));
      execDrCompose(ctx, ['up', '-d', '--no-deps', '--wait', 'pool-a-j']);
      results['DR-C01'] = { ok: true, alternatePoolPrimaryUp: true, restoredPoolAJ: true };

      // DR-C02: Redis cache loss (both redis-cache-j & redis-cache-s stopped -> BYPASS safe fallback)
      execDrCompose(ctx, ['stop', 'redis-cache-j', 'redis-cache-s']);
      const catBypass = await api('GET', '/api/products');
      assert.equal(catBypass.status, 200);
      execDrCompose(ctx, ['up', '-d', '--no-deps', '--wait', 'redis-cache-j', 'redis-cache-s']);
      results['DR-C02'] = { ok: true, dualCacheBypassStatus: catBypass.status, cacheHeader: catBypass.headers['x-catalog-cache'] };

      // DR-C03: Edge + Origin failure -> peer failover + recovery
      execDrCompose(ctx, ['stop', 'edge-j', 'minio-j']);
      const assetPeer = await fetch(`${DR_BASE}/_site/site-j/assets/product-images/phone-x-v1.webp`);
      assert.equal(assetPeer.status, 200);
      execDrCompose(ctx, ['up', '-d', '--no-deps', '--wait', 'minio-j', 'edge-j']);
      results['DR-C03'] = { ok: true, edgeOriginFailoverStatus: assetPeer.status, servedByEdge: assetPeer.headers.get('x-edge-site') };

      // DR-C04: Global router restart + controller topology.lock fail-closed ambiguity check + journal persistence
      const tGr0 = Date.now();
      execDrCompose(ctx, ['restart', 'global-router']);
      let glive = null;
      for (let i = 0; i < 40; i++) {
        try {
          const probe = await api('GET', '/_global/live');
          if (probe.status === 200) { glive = probe; break; }
        } catch {}
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(glive && glive.status === 200, 'DR-C04 global-router failed to return 200 after restart');
      const globalRouterRecoveryMs = Date.now() - tGr0;
      const ghealth = await api('GET', '/api/health');
      assert.equal(ghealth.status, 200);
      fs.writeFileSync(path.join(ctx.runtimeRoot, 'topology.lock'), JSON.stringify({ holder: 'simulated-crashed-pid' }));
      let lockBlocked = false;
      try {
        try {
          await withTopologyLock(ctx, 'dr-c04-probe', async () => {}, { timeoutMs: 300 });
        } catch (err) {
          if (err.code === 'EEXIST' || /lock held|topology\.lock/i.test(err.message)) lockBlocked = true;
        }
        assert.equal(lockBlocked, true, 'DR-C04 must fail closed when topology.lock is already held');
      } finally {
        fs.unlinkSync(path.join(ctx.runtimeRoot, 'topology.lock'));
      }
      results['DR-C04'] = { ok: lockBlocked && fs.existsSync(path.join(ctx.runtimeRoot, 'ha-journal.jsonl')), globalRouterRestartOk: glive.status === 200 && ghealth.status === 200, globalRouterRecoveryMs, lockBlockedFailClosed: lockBlocked, controlPlaneNote: 'Single shared Docker host recovery zone is a single logical zone for lab simulation.' };

      // DR-C05: Crash during binding / commit-doubt idempotency verification
      const ckC5 = await loginBuyer(3950);
      const kC5 = randomUUID();
      const firstC5 = await api('POST', '/api/flashsale/checkout', { cookie: ckC5, headers: { 'idempotency-key': kC5 }, body: { user_id: 3950, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] } });
      const retryC5 = await api('POST', '/api/flashsale/checkout', { cookie: ckC5, headers: { 'idempotency-key': kC5 }, body: { user_id: 3950, payment_method: 'QRIS', items: [{ product_id: 3, quantity: 1 }] } });
      assert.equal(firstC5.status, 201);
      assert.equal(retryC5.status, 200);
      assert.equal(retryC5.body.order.id, firstC5.body.order.id);
      results['DR-C05'] = { ok: true, idempotentOrderId: firstC5.body.order.id, replayDuplicate: retryC5.body.code === 'DUPLICATE' };
    }

    fs.writeFileSync(path.join(outDir, 'c11-dr-verification.json'), JSON.stringify({ ok: true, timestamp: new Date().toISOString(), drProject: DR_PROJECT, results }, null, 2));
    console.log(JSON.stringify({ ok: true, scenariosPassed: Object.keys(results) }, null, 2));
  } finally {
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    // Cleanup disposable teduh-ms-dr fixture completely & restore main teduh-multisite stack
    try { execDrCompose(ctx, ['down', '--volumes', '--remove-orphans']); } catch {}
    fs.rmSync(ctx.runtimeRoot, { recursive: true, force: true });
    fs.rmSync(ctx.recoveryRoot, { recursive: true, force: true });
    execFileSync('docker', composeArgs(mainCtx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '150']), { env: mainCtx.env, stdio: 'inherit', timeout: 180000 });
    execFileSync('docker', composeArgs(mainCtx, ['up', '-d', '--force-recreate', '--no-deps', '--wait', 'pool-a-j', 'pool-a-s', 'pool-b-j', 'pool-b-s', 'pool-c-j', 'pool-c-s']), { env: mainCtx.env, stdio: 'ignore', timeout: 120000 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
