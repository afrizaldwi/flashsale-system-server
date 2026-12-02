'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, runDocker } = require('./stack.cjs');
const { siteShort, buyerBucketOf } = require('./topology.cjs');
const { sqlSingle } = require('./bootstrap-shards.cjs');

function execCompose(ctx, args, opts = {}) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: { ...ctx.env, ...(opts.extraEnv || {}) },
    encoding: 'utf8',
    timeout: opts.timeout || 60000,
    input: opts.input,
  }).trim();
}

function showPoolNodes(ctx, poolService, opts = {}) {
  let out;
  try {
    out = execCompose(ctx, [
      'exec', '-T', '-e', 'PGPASSWORD', poolService,
      'psql', '-h', '127.0.0.1', '-p', '5432', '-U', 'postgres', '-d', 'flashsale_db',
      '-XAt', '-F', '|', '-c', 'SHOW POOL_NODES',
    ], { extraEnv: { PGPASSWORD: ctx.env.FLASH_PG_PASSWORD } });
  } catch (err) {
    if (opts.allowTransient) return null;
    throw err;
  }
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const cols = line.split('|');
      return {
        nodeId: Number(cols[0]),
        hostname: cols[1],
        port: Number(cols[2]),
        status: cols[3],
        pgStatus: cols[4],
        lbWeight: cols[5],
        role: cols[6],
        pgRole: cols[7],
        selectCnt: Number(cols[8] || 0),
        loadBalanceNode: cols[9],
        replicationDelay: cols[10],
        replicationState: cols[11],
        replicationSyncState: cols[12],
      };
    });
}

function getContainerIps(ctx, service) {
  const out = execCompose(ctx, ['exec', '-T', service, 'hostname', '-i']);
  return new Set(out.split(/\s+/).filter(Boolean));
}

function probeViaBackend(ctx, backendService, poolHost, appName, count, opts = {}) {
  const shardId = opts.shardId || '';
  const holdSeconds = opts.holdSeconds || 0;
  const doWrite = Boolean(opts.doWrite);
  const inlineJs = `
    const { Client } = require('pg');
    (async () => {
      const pass = process.env.PG_PASS;
      const runOne = async (idx) => {
        const c = new Client({
          host: ${JSON.stringify(poolHost)},
          port: 5432,
          user: 'postgres',
          password: pass,
          database: 'flashsale_db',
          application_name: ${JSON.stringify(appName)},
        });
        await c.connect();
        try {
          if (${holdSeconds} > 0) await c.query('SELECT pg_sleep(${holdSeconds})');
          let addr, rowCount = 0;
          if (${doWrite}) {
            const r = await c.query("UPDATE shard_tx.durability_barrier SET seq = seq + 1, updated_at = now() WHERE shard = $1 RETURNING split_part(inet_server_addr()::text, '/', 1) AS addr", [${JSON.stringify(shardId)}]);
            addr = r.rows[0].addr;
            rowCount = r.rowCount;
          } else {
            const r = await c.query("SELECT split_part(inet_server_addr()::text, '/', 1) AS addr, (SELECT count(*)::int FROM products) AS cnt");
            addr = r.rows[0].addr;
            rowCount = r.rows[0].cnt;
          }
          return { idx, addr, rowCount };
        } finally {
          await c.end();
        }
      };
      const tasks = Array.from({ length: ${count} }, (_, i) => runOne(i));
      const res = await Promise.all(tasks);
      console.log(JSON.stringify(res));
    })().catch((e) => { console.error(e); process.exit(1); });
  `;
  const raw = execCompose(ctx, [
    'exec', '-T', '-e', 'PG_PASS', backendService,
    'node', '-e', inlineJs,
  ], { timeout: 60000, extraEnv: { PG_PASS: ctx.env.FLASH_PG_PASSWORD } });
  return JSON.parse(raw);
}

function attachPgpoolNode(ctx, poolService, nodeIndex) {
  const cmd = `printf '127.0.0.1:9898:pcpadmin:%s\\n' "$PCP_PASS" > /tmp/.pcppass && chmod 600 /tmp/.pcppass && PCPPASSFILE=/tmp/.pcppass pcp_attach_node -h 127.0.0.1 -p 9898 -U pcpadmin -w -n ${nodeIndex} && rm -f /tmp/.pcppass`;
  return execCompose(ctx, ['exec', '-T', '-e', 'PCP_PASS', poolService, 'sh', '-c', cmd], {
    extraEnv: { PCP_PASS: ctx.env.FLASH_PG_PASSWORD },
  });
}

async function main() {
  const ctx = getContext();
  const manifest = ensureTopology(ctx);
  const outDir = path.resolve('results/multisite/c3-pgpool');
  fs.mkdirSync(outDir, { recursive: true });

  const activeShards = Object.values(manifest.shards)
    .filter((s) => s.state === 'active')
    .sort((a, b) => a.seq - b.seq);

  // 0. Ensure any standby stopped in a previous partial run is restarted & attached before testing
  for (const shard of activeShards) {
    const pService = `pg-${shard.id}-${siteShort(shard.primarySite)}`;
    const sService = `pg-${shard.id}-${siteShort(shard.standbySite)}`;
    execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '60', sService]);
    for (let i = 0; i < 40; i++) {
      const state = sqlSingle(ctx, pService, `SELECT COALESCE((SELECT state || '|' || sync_state FROM pg_stat_replication WHERE application_name = '${sService}'), 'none')`);
      if (state === 'streaming|sync') break;
      await new Promise((r) => setTimeout(r, 250));
    }
    for (const site of ['site-j', 'site-s']) {
      const poolService = `pool-${shard.id}-${siteShort(site)}`;
      const nodes = showPoolNodes(ctx, poolService, { allowTransient: true }) || [];
      for (const n of nodes) {
        if (n.status === 'down') attachPgpoolNode(ctx, poolService, n.nodeId);
      }
    }
  }

  // 1. Shard identity, sync replication, buckets, sequences, products, users
  const shardAudit = [];
  const allBuyerBuckets = new Set();
  const allKeyBuckets = new Set();
  const systemIds = new Set();
  const skuStockSums = new Map();
  const skuInitialSums = new Map();
  const userShardMap = new Map();

  for (const shard of activeShards) {
    const pService = `pg-${shard.id}-${siteShort(shard.primarySite)}`;
    const sService = `pg-${shard.id}-${siteShort(shard.standbySite)}`;

    const pCtrl = sqlSingle(ctx, pService, `SELECT system_identifier::text || '|' || pg_is_in_recovery() FROM pg_control_system()`);
    const sCtrl = sqlSingle(ctx, sService, `SELECT system_identifier::text || '|' || pg_is_in_recovery() FROM pg_control_system()`);
    const [pSysId, pRec] = pCtrl.split('|');
    const [sSysId, sRec] = sCtrl.split('|');
    if (pRec !== 'false' || sRec !== 'true') throw new Error(`Invalid primary/standby recovery roles on shard ${shard.id}`);
    if (pSysId !== sSysId) throw new Error(`System ID mismatch on shard ${shard.id}`);
    if (systemIds.has(pSysId)) throw new Error(`Duplicate system_id ${pSysId}`);
    systemIds.add(pSysId);

    const repl = sqlSingle(ctx, pService, `SELECT application_name || '|' || state || '|' || sync_state || '|' || pg_wal_lsn_diff(sent_lsn, replay_lsn)::bigint FROM pg_stat_replication WHERE application_name = '${sService}'`);
    const syncNames = sqlSingle(ctx, pService, `SHOW synchronous_standby_names`);
    const identityJson = sqlSingle(ctx, pService, `SELECT row_to_json(t) FROM shard_tx.local_identity t WHERE id = 1`);
    const seqRows = JSON.parse(sqlSingle(ctx, pService, `SELECT json_agg(json_build_object('seq', sequencename, 'min', min_value::text, 'max', max_value::text, 'start', start_value::text)) FROM pg_sequences WHERE sequencename IN ('orders_id_seq', 'order_items_id_seq')`));

    const bBuckets = JSON.parse(sqlSingle(ctx, pService, `SELECT json_agg(bucket ORDER BY bucket) FROM shard_tx.buyer_buckets WHERE active`));
    const kBuckets = JSON.parse(sqlSingle(ctx, pService, `SELECT json_agg(bucket ORDER BY bucket) FROM shard_tx.key_buckets WHERE active`));
    for (const b of bBuckets) {
      if (allBuyerBuckets.has(b)) throw new Error(`Overlapping buyer bucket ${b}`);
      allBuyerBuckets.add(b);
    }
    for (const k of kBuckets) {
      if (allKeyBuckets.has(k)) throw new Error(`Overlapping key bucket ${k}`);
      allKeyBuckets.add(k);
    }

    const prodRows = JSON.parse(sqlSingle(ctx, pService, `SELECT json_agg(json_build_object('id', id, 'stock', stock, 'initial_stock', initial_stock) ORDER BY id) FROM products`));
    for (const p of prodRows) {
      skuStockSums.set(p.id, (skuStockSums.get(p.id) || 0) + Number(p.stock));
      skuInitialSums.set(p.id, (skuInitialSums.get(p.id) || 0) + Number(p.initial_stock));
    }

    const userIds = JSON.parse(sqlSingle(ctx, pService, `SELECT COALESCE(json_agg(id ORDER BY id), '[]'::json) FROM users`));
    for (const uid of userIds) {
      if (userShardMap.has(uid)) throw new Error(`Duplicate user ${uid} across shards`);
      userShardMap.set(uid, shard.id);
    }

    const pIps = getContainerIps(ctx, pService);
    const sIps = getContainerIps(ctx, sService);
    shardAudit.push({
      shard: shard.id,
      primaryService: pService,
      standbyService: sService,
      primaryIps: [...pIps],
      standbyIps: [...sIps],
      systemId: pSysId,
      replication: repl,
      synchronousStandbyNames: syncNames,
      identity: JSON.parse(identityJson),
      sequences: seqRows,
      buyerBucketCount: bBuckets.length,
      keyBucketCount: kBuckets.length,
      products: prodRows,
      users: userIds,
    });
  }

  const primaryIpMap = new Map(shardAudit.map((s) => [s.shard, new Set(s.primaryIps)]));
  const standbyIpMap = new Map(shardAudit.map((s) => [s.shard, new Set(s.standbyIps)]));

  if (allBuyerBuckets.size !== 4096 || allKeyBuckets.size !== 4096) {
    throw new Error(`Bucket coverage mismatch: buyer=${allBuyerBuckets.size}, key=${allKeyBuckets.size}`);
  }

  // 2. Pgpool 6-endpoint routing test
  const pgpoolAudit = [];
  for (const shard of activeShards) {
    const pIps = primaryIpMap.get(shard.id);
    const sIps = standbyIpMap.get(shard.id);
    for (const site of ['site-j', 'site-s']) {
      const poolService = `pool-${shard.id}-${siteShort(site)}`;
      const backendService = `backend-${siteShort(site)}`;
      const nodes = showPoolNodes(ctx, poolService);
      if (nodes.length !== 2 || !nodes.every((n) => n.status === 'up')) {
        throw new Error(`${poolService} pool nodes unhealthy: ${JSON.stringify(nodes)}`);
      }
      const writerRuns = probeViaBackend(ctx, backendService, poolService, 'teduh-writer', 15, { doWrite: true, shardId: shard.id });
      const catalogRuns = probeViaBackend(ctx, backendService, poolService, 'teduh-catalog', 15, { doWrite: false });
      const writerPrimaryCount = writerRuns.filter((r) => pIps.has(r.addr)).length;
      const catalogStandbyCount = catalogRuns.filter((r) => sIps.has(r.addr)).length;
      if (writerPrimaryCount !== 15) throw new Error(`${poolService} teduh-writer leaked off primary: ${writerPrimaryCount}/15 primary (${JSON.stringify(writerRuns.map((r) => r.addr))})`);
      if (catalogStandbyCount !== 15) throw new Error(`${poolService} teduh-catalog did not route to standby: ${catalogStandbyCount}/15 standby (${JSON.stringify(catalogRuns.map((r) => r.addr))})`);

      pgpoolAudit.push({
        poolService,
        site,
        shard: shard.id,
        nodes,
        writerPrimaryCount,
        writerSamples: writerRuns.length,
        catalogStandbyCount,
        catalogSamples: catalogRuns.length,
        writerAddrs: [...new Set(writerRuns.map((r) => r.addr))],
        catalogAddrs: [...new Set(catalogRuns.map((r) => r.addr))],
      });
    }
  }

  // 3. Standby outage fallback & re-attach test on shard a (pg-a-s)
  const standbyTest = { shard: 'a', standbyService: 'pg-a-s' };
  const tStop0 = Date.now();
  execCompose(ctx, ['stop', 'pg-a-s']);

  let detectedAt = null;
  let nodesDuringOutage = {};
  for (let i = 0; i < 30; i++) {
    const jNodes = showPoolNodes(ctx, 'pool-a-j', { allowTransient: true });
    const sNodes = showPoolNodes(ctx, 'pool-a-s', { allowTransient: true });
    if (jNodes && sNodes) {
      const jDown = jNodes.filter((n) => n.status === 'down').length;
      const sDown = sNodes.filter((n) => n.status === 'down').length;
      if (jDown === 1 && sDown === 1) {
        detectedAt = Date.now() - tStop0;
        nodesDuringOutage = { poolAJ: jNodes, poolAS: sNodes };
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!detectedAt) throw new Error('Pgpool did not detect pg-a-s outage within 30s');

  const fallbackCatalogJ = probeViaBackend(ctx, 'backend-j', 'pool-a-j', 'teduh-catalog', 10);
  const fallbackCatalogS = probeViaBackend(ctx, 'backend-s', 'pool-a-s', 'teduh-catalog', 10);
  const fallbackReplRows = sqlSingle(ctx, 'pg-a-j', 'SELECT count(*)::int FROM pg_stat_replication');

  standbyTest.detectionMs = detectedAt;
  standbyTest.nodesDuringOutage = nodesDuringOutage;
  standbyTest.replCountDuringOutage = Number(fallbackReplRows);
  standbyTest.fallbackCatalogPrimaryJ = fallbackCatalogJ.filter((r) => primaryIpMap.get('a').has(r.addr)).length;
  standbyTest.fallbackCatalogPrimaryS = fallbackCatalogS.filter((r) => primaryIpMap.get('a').has(r.addr)).length;
  if (standbyTest.fallbackCatalogPrimaryJ !== 10 || standbyTest.fallbackCatalogPrimaryS !== 10) {
    throw new Error('Catalog fallback to primary failed during standby outage');
  }

  // Recover pg-a-s and verify auto_failback=off requires explicit re-attach after streaming|sync
  const tStart0 = Date.now();
  execCompose(ctx, ['start', 'pg-a-s']);
  let resyncedAt = null;
  for (let i = 0; i < 60; i++) {
    const state = sqlSingle(ctx, 'pg-a-j', `SELECT COALESCE((SELECT state || '|' || sync_state FROM pg_stat_replication WHERE application_name = 'pg-a-s'), 'none')`);
    if (state === 'streaming|sync') {
      resyncedAt = Date.now() - tStart0;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!resyncedAt) throw new Error('pg-a-s failed to resync streaming|sync');
  standbyIpMap.set('a', getContainerIps(ctx, 'pg-a-s'));

  const beforeAttachJ = showPoolNodes(ctx, 'pool-a-j');
  const beforeAttachS = showPoolNodes(ctx, 'pool-a-s');
  const standbyIdxJ = beforeAttachJ.find((n) => n.hostname === 'pg-a-s')?.nodeId;
  const standbyIdxS = beforeAttachS.find((n) => n.hostname === 'pg-a-s')?.nodeId;
  const attachOutputs = {};
  if (beforeAttachJ[standbyIdxJ]?.status === 'down') {
    attachOutputs.poolAJ = attachPgpoolNode(ctx, 'pool-a-j', standbyIdxJ);
  }
  if (beforeAttachS[standbyIdxS]?.status === 'down') {
    attachOutputs.poolAS = attachPgpoolNode(ctx, 'pool-a-s', standbyIdxS);
  }

  let reattachedAt = null;
  for (let i = 0; i < 20; i++) {
    const jN = showPoolNodes(ctx, 'pool-a-j');
    const sN = showPoolNodes(ctx, 'pool-a-s');
    if (jN.every((n) => n.status === 'up') && sN.every((n) => n.status === 'up')) {
      reattachedAt = Date.now() - tStart0;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!reattachedAt) throw new Error('Pgpool pools did not return all nodes up after re-attach');

  const postRecoverCatalogJ = probeViaBackend(ctx, 'backend-j', 'pool-a-j', 'teduh-catalog', 15);
  const postRecoverCatalogS = probeViaBackend(ctx, 'backend-s', 'pool-a-s', 'teduh-catalog', 15);
  standbyTest.resyncMs = resyncedAt;
  standbyTest.autoFailbackObservedDownBeforeAttach = {
    poolAJStandbyStatus: beforeAttachJ[standbyIdxJ]?.status,
    poolASStandbyStatus: beforeAttachS[standbyIdxS]?.status,
  };
  standbyTest.attachOutputs = attachOutputs;
  standbyTest.reattachedMs = reattachedAt;
  standbyTest.postRecoverCatalogStandbyJ = postRecoverCatalogJ.filter((r) => standbyIpMap.get('a').has(r.addr)).length;
  standbyTest.postRecoverCatalogStandbyS = postRecoverCatalogS.filter((r) => standbyIpMap.get('a').has(r.addr)).length;

  // 4. Concurrency test (60 simultaneous connections through pool-a-j vs num_init_children=48 & max_connections=150)
  const concStart = Date.now();
  const concRuns = probeViaBackend(ctx, 'backend-j', 'pool-a-j', 'teduh-writer', 60, { holdSeconds: 0.08, doWrite: false });
  const concDurationMs = Date.now() - concStart;
  const pgMaxConns = Number(sqlSingle(ctx, 'pg-a-j', 'SHOW max_connections'));
  const pgActiveBackends = Number(sqlSingle(ctx, 'pg-a-j', `SELECT count(*)::int FROM pg_stat_activity WHERE datname = 'flashsale_db'`));

  const summary = {
    ok: true,
    timestamp: new Date().toISOString(),
    project: ctx.project,
    shardCount: activeShards.length,
    bucketCoverage: { buyerBuckets: allBuyerBuckets.size, keyBuckets: allKeyBuckets.size },
    skuStockTotals: Object.fromEntries(skuStockSums),
    skuInitialTotals: Object.fromEntries(skuInitialSums),
    demoUsersOwnership: Object.fromEntries(
      [1, 2, 3].map((id) => [id, { bucket: buyerBucketOf(id), actualShard: userShardMap.get(id) }]),
    ),
    shards: shardAudit,
    pgpools: pgpoolAudit,
    standbyOutageAndRecovery: standbyTest,
    concurrencyTest: {
      poolService: 'pool-a-j',
      concurrentClients: 60,
      succeeded: concRuns.length,
      primaryRouted: concRuns.filter((r) => primaryIpMap.get('a').has(r.addr)).length,
      durationMs: concDurationMs,
      pgMaxConnections: pgMaxConns,
      pgActiveBackendsPostBurst: pgActiveBackends,
    },
  };

  fs.writeFileSync(path.join(outDir, 'c3-verification.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
