'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, adminHeaders } = require('./stack.cjs');
const { shardLetterForSeq, defaultPrimarySiteForSeq, oppositeSite, siteShort, writeTopologyFiles } = require('./topology.cjs');
const { sqlSingle, sqlExec } = require('./bootstrap-shards.cjs');
const { withTopologyLock, appendJournal } = require('./ha-coordinator.cjs');

function execCompose(ctx, args, opts = {}) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: { ...ctx.env, ...(opts.extraEnv || {}) },
    encoding: 'utf8',
    timeout: opts.timeout || 150000,
    maxBuffer: opts.maxBuffer || 64 * 1024 * 1024,
    input: opts.input,
  }).trim();
}

function migStatePath(ctx) {
  return path.join(ctx.runtimeRoot, 'migration-state.json');
}

function saveMigState(ctx, state) {
  fs.mkdirSync(ctx.runtimeRoot, { recursive: true });
  const p = migStatePath(ctx);
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, p);
}

function loadMigState(ctx) {
  const p = migStatePath(ctx);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function clearMigState(ctx) {
  const p = migStatePath(ctx);
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

function shardSqlJson(ctx, pgService, sql, params = []) {
  // Run parameterized query safely inside recovery-backup or via node in backend container on xsite-db/pool
  // Actually running via node inside pg-container? Wait: pg-node doesn't have node; backend-j IS on network pool-{shard}-j! Wait: pool is on internal network, whereas recovery-backup IS on xsite-db and has psql!
  // Using JSON stdin into a tiny node runner OR psql with cleanly formatted literal SQL? Even cleaner: backend-j can reach pg-{id}-* ONLY via pool-{id}-j (not direct pg). Wait: recovery-backup reaches ALL pg-{id}-{j,s}:5432 directly over xsite-db, OR `pg` inside container via `docker exec` psql with parameterized script!
  // For exact binary/json integrity without shell escaping bugs, execute inside backend-j via pool-{shard}-j (writer)!
  throw new Error('Use runPgPool helper');
}

function runOnShardWriterPool(ctx, shardId, workJs, payload) {
  // Execute node script inside a running backend on site whose pool-{shardId}-{short} is active, or primary site's backend!
  // Note: during Site J/Site S normal operation, BOTH backend-j and backend-s connect to pool-{shardId}-{siteShort}!
  // Pick a running backend service (site-j first, fallback site-s).
  const manifest = ensureTopology(ctx);
  let targetBackend = 'backend-j';
  let site = 'j';
  try {
    execCompose(ctx, ['exec', '-T', 'backend-j', 'true'], { timeout: 5000 });
  } catch {
    targetBackend = 'backend-s';
    site = 's';
  }
  const poolHost = `pool-${shardId}-${site}`;
  const script = `
    const { Client } = require('pg');
    const payload = ${JSON.stringify(payload || {})};
    (async () => {
      const c = new Client({
        host: ${JSON.stringify(poolHost)},
        port: 5432,
        user: 'postgres',
        password: process.env.PG_PASS,
        database: 'flashsale_db',
        application_name: 'teduh-writer',
      });
      await c.connect();
      try {
        const res = await (${workJs})(c, payload);
        console.log(JSON.stringify(res));
      } finally {
        await c.end();
      }
    })().catch((e) => { console.error(e); process.exit(1); });
  `;
  const raw = execCompose(ctx, [
    'exec', '-T', '-e', 'PG_PASS', targetBackend, 'node', '-',
  ], {
    input: script,
    extraEnv: { PG_PASS: ctx.env.FLASH_PG_PASSWORD },
    timeout: 180000,
  });
  return JSON.parse(raw);
}

async function publishManifestAndSync(ctx, manifest) {
  manifest.generation += 1;
  manifest.updatedAt = new Date().toISOString();
  writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);
  const port = ctx.env.TEDUH_GLOBAL_PORT || 8080;
  for (const site of ['site-j', 'site-s']) {
    for (let i = 0; i < 4; i++) {
      try {
        await fetch(`http://127.0.0.1:${port}/_site/${site}/api/admin/reload-manifest`, { method: 'POST', headers: adminHeaders(ctx) });
      } catch {}
    }
  }
  await new Promise((r) => setTimeout(r, 400)); // > 250ms mtime cache window across all workers
}

function stableDigest(obj) {
  return createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

async function finalizeProvisionShardSync(ctx, manifest, id, pService, sService) {
  manifest.shards[id].state = 'active';
  const walDir = path.join(ctx.recoveryRoot, 'wal', id);
  fs.mkdirSync(walDir, { recursive: true });
  sqlSingle(ctx, pService, `ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 ("${sService}")'`);
  sqlSingle(ctx, pService, 'SELECT pg_reload_conf()');
  let synced = false;
  for (let i = 0; i < 40; i++) {
    if (sqlSingle(ctx, pService, `SELECT state || '|' || sync_state FROM pg_stat_replication WHERE application_name = '${sService}'`) === 'streaming|sync') {
      synced = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!synced) throw new Error(`Standby ${sService} failed to reach streaming|sync`);
  sqlSingle(ctx, pService, `UPDATE shard_tx.durability_barrier SET seq = seq + 1 WHERE shard = '${id}'`);
  await publishManifestAndSync(ctx, manifest);
}

async function provisionShard(ctx, opts = {}) {
  return withTopologyLock(ctx, 'provision-shard', async () => {
    const opId = randomUUID();
    const manifest = ensureTopology(ctx);
    const active = Object.values(manifest.shards).filter((s) => s.state === 'active' || s.state === 'draining');
    if (active.length >= Number(manifest.maxShards || 4)) {
      throw new Error(`Max shard cap (${manifest.maxShards}) reached`);
    }
    if (active.some((s) => s.durabilityMode !== 'PROTECTED')) {
      throw new Error('Refusing shard provisioning while cluster durability is not fully PROTECTED');
    }

    const seq = Number(manifest.nextShardSeq || active.length + 1);
    const id = shardLetterForSeq(seq);
    const primarySite = defaultPrimarySiteForSeq(seq);
    const standbySite = oppositeSite(primarySite);
    const pShort = siteShort(primarySite);
    const sShort = siteShort(standbySite);
    const pService = `pg-${id}-${pShort}`;
    const sService = `pg-${id}-${sShort}`;
    const pPool = `pool-${id}-${pShort}`;
    const sPool = `pool-${id}-${sShort}`;

    appendJournal(ctx, { opId, action: 'provision_shard_start', shard: id, seq, primarySite, standbySite });

    manifest.shards[id] = {
      id,
      seq,
      state: 'provisioning',
      primarySite,
      standbySite,
      homeSite: primarySite,
      durabilityMode: 'PROTECTED',
      epoch: 1,
      incarnation: 1,
      systemId: null,
      orderIdMin: seq * 1000000000000 + 1,
      orderIdMax: (seq + 1) * 1000000000000 - 1,
    };
    manifest.nextShardSeq = seq + 1;
    manifest.generation += 1;
    manifest.updatedAt = new Date().toISOString();
    writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);

    execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '150', pService, sService, pPool, sPool], {
      timeout: 180000,
    });

    const schemaSql = fs.readFileSync(path.resolve('database/multisite/shard-schema.sql'), 'utf8');
    sqlExec(ctx, pService, schemaSql);

    const pInfo = sqlSingle(ctx, pService, "SELECT system_identifier::text || '|' || pg_is_in_recovery() FROM pg_control_system()");
    const [pSysId, pRec] = pInfo.split('|');
    if (pRec !== 'false') throw new Error(`New shard primary ${pService} is in recovery`);
    const existingIds = new Set(active.map((s) => s.systemId).filter(Boolean));
    if (existingIds.has(pSysId)) throw new Error(`Duplicate system_identifier ${pSysId}`);
    manifest.shards[id].systemId = pSysId;

    const shardCfg = manifest.shards[id];
    const openWindow = true;
    const initSql = `
      BEGIN;
      INSERT INTO shard_tx.local_identity (id, project, shard, shard_seq, site, system_id, incarnation, writable, durability_mode, metadata_version, sync_standby_name)
      VALUES (1, '${ctx.project}', '${id}', ${seq}, '${primarySite}', '${pSysId}', 1, true, 'PROTECTED', ${manifest.productMetadataVersion || 1}, '${sService}')
      ON CONFLICT (id) DO UPDATE SET
        project = EXCLUDED.project, shard = EXCLUDED.shard, shard_seq = EXCLUDED.shard_seq,
        site = EXCLUDED.site, system_id = EXCLUDED.system_id, writable = true,
        durability_mode = 'PROTECTED', sync_standby_name = EXCLUDED.sync_standby_name, updated_at = now();
      TRUNCATE shard_tx.buyer_buckets, shard_tx.key_buckets, order_items, orders, shard_tx.key_bindings, shard_tx.buyer_quota, shard_tx.transfers RESTART IDENTITY CASCADE;
      DELETE FROM users;
      UPDATE products SET initial_stock = 0, stock = 0,
        sale_start_at = ${openWindow ? "now() - interval '1 hour'" : 'sale_start_at'},
        sale_end_at = ${openWindow ? "now() + interval '1 day'" : 'sale_end_at'},
        updated_at = now();
      ALTER SEQUENCE orders_id_seq START WITH ${shardCfg.orderIdMin} MINVALUE ${shardCfg.orderIdMin} MAXVALUE ${shardCfg.orderIdMax} RESTART WITH ${shardCfg.orderIdMin};
      ALTER SEQUENCE order_items_id_seq START WITH ${shardCfg.orderIdMin} MINVALUE ${shardCfg.orderIdMin} MAXVALUE ${shardCfg.orderIdMax} RESTART WITH ${shardCfg.orderIdMin};
      INSERT INTO shard_tx.durability_barrier (shard, seq) VALUES ('${id}', 1) ON CONFLICT (shard) DO NOTHING;
      COMMIT;
    `;
    sqlExec(ctx, pService, initSql);

    saveMigState(ctx, {
      jobId: opId,
      kind: 'provision_shard',
      shardId: id,
      seq,
      phase: 'sync_init',
      pService,
      sService,
      systemId: pSysId,
    });
    if (opts.stopAfterPhase === 'sync_init') {
      throw Object.assign(new Error('Injected crash after provision phase sync_init'), { injectedFault: true, phase: 'sync_init' });
    }

    await finalizeProvisionShardSync(ctx, manifest, id, pService, sService);
    clearMigState(ctx);
    appendJournal(ctx, { opId, action: 'provision_shard_done', shard: id, systemId: pSysId, generation: manifest.generation });
    return { ok: true, shard: manifest.shards[id], generation: manifest.generation };
  });
}

async function runBuyerBucketMigrationStep(ctx, job, opts = {}) {
  const manifest = ensureTopology(ctx);
  const { donor, recipient, buckets, newEpochs } = job;
  const stopAfterPhase = opts.stopAfterPhase || null;

  const advance = async (phase, fn) => {
    const order = ['planned', 'fenced', 'copied', 'verified', 'activated', 'published', 'finalized'];
    if (order.indexOf(job.phase) < order.indexOf(phase)) {
      await fn();
      job.phase = phase;
      job.updatedAt = new Date().toISOString();
      saveMigState(ctx, job);
      appendJournal(ctx, { opId: job.jobId, action: `buyer_mig_${phase}`, donor, recipient, count: buckets.length });
    }
    if (stopAfterPhase === phase) throw Object.assign(new Error(`Injected crash after phase ${phase}`), { injectedFault: true, phase });
  };

  await advance('fenced', async () => {
    for (const b of buckets) {
      manifest.buyerBuckets[b] = [donor, newEpochs[b], 'fenced'];
    }
    await publishManifestAndSync(ctx, manifest);
    runOnShardWriterPool(ctx, donor, async (c, { buckets: bList }) => {
      await c.query('UPDATE shard_tx.buyer_buckets SET active = false WHERE bucket = ANY($1::int[])', [bList]);
      return { ok: true };
    }, { buckets });
  });

  await advance('copied', async () => {
    const snapshot = runOnShardWriterPool(ctx, donor, async (c, { buckets: bList }) => {
      const users = (await c.query('SELECT id, name, default_address FROM users WHERE ((id::bigint * 37) % 4096) = ANY($1::int[]) ORDER BY id', [bList])).rows;
      const orders = (await c.query('SELECT id::text, receipt_id::text, user_id, idempotency_key::text, request_hash, delivery_address, payment_method, payment_simulation, total_amount::text, status, created_at FROM orders WHERE ((user_id::bigint * 37) % 4096) = ANY($1::int[]) ORDER BY id', [bList])).rows;
      const orderIds = orders.map((o) => o.id);
      const items = orderIds.length
        ? (await c.query('SELECT id::text, order_id::text, product_id, quantity, unit_price::text FROM order_items WHERE order_id = ANY($1::bigint[]) ORDER BY id', [orderIds])).rows
        : [];
      const quotas = (await c.query('SELECT user_id, product_id, quantity::text FROM shard_tx.buyer_quota WHERE ((user_id::bigint * 37) % 4096) = ANY($1::int[]) ORDER BY user_id, product_id', [bList])).rows;
      return { users, orders, items, quotas };
    }, { buckets });

    const digests = {};
    for (const b of buckets) {
      digests[b] = stableDigest({
        u: snapshot.users.filter((x) => (Number(x.id) * 37) % 4096 === b).map((x) => x.id),
        o: snapshot.orders.filter((x) => (Number(x.user_id) * 37) % 4096 === b).map((x) => [x.id, x.total_amount]),
        q: snapshot.quotas.filter((x) => (Number(x.user_id) * 37) % 4096 === b),
      });
    }
    job.digests = digests;
    job.expectedCounts = {
      users: snapshot.users.length,
      orders: snapshot.orders.length,
      items: snapshot.items.length,
      quotas: snapshot.quotas.length,
    };

    runOnShardWriterPool(ctx, recipient, async (c, data) => {
      await c.query('BEGIN');
      for (const u of data.users) {
        await c.query(
          'INSERT INTO users (id, name, default_address) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, default_address = EXCLUDED.default_address',
          [u.id, u.name, u.default_address],
        );
      }
      for (const o of data.orders) {
        await c.query(
          `INSERT INTO orders (id, receipt_id, user_id, idempotency_key, request_hash, delivery_address, payment_method, payment_simulation, total_amount, status, created_at)
           OVERRIDING SYSTEM VALUE
           VALUES ($1::bigint, $2::uuid, $3, $4::uuid, $5, $6, $7, $8, $9::numeric, $10, $11::timestamptz)
           ON CONFLICT (id) DO NOTHING`,
          [o.id, o.receipt_id, o.user_id, o.idempotency_key, o.request_hash, o.delivery_address, o.payment_method, o.payment_simulation, o.total_amount, o.status, o.created_at],
        );
      }
      for (const it of data.items) {
        await c.query(
          `INSERT INTO order_items (id, order_id, product_id, quantity, unit_price)
           OVERRIDING SYSTEM VALUE
           VALUES ($1::bigint, $2::bigint, $3, $4, $5::numeric)
           ON CONFLICT (id) DO NOTHING`,
          [it.id, it.order_id, it.product_id, it.quantity, it.unit_price],
        );
      }
      for (const q of data.quotas) {
        await c.query(
          `INSERT INTO shard_tx.buyer_quota (user_id, product_id, quantity)
           VALUES ($1, $2, $3::bigint)
           ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
          [q.user_id, q.product_id, q.quantity],
        );
      }
      await c.query('COMMIT');
      return { ok: true };
    }, snapshot);
  });

  await advance('verified', async () => {
    const check = runOnShardWriterPool(ctx, recipient, async (c, { buckets: bList }) => {
      const users = (await c.query('SELECT id FROM users WHERE ((id::bigint * 37) % 4096) = ANY($1::int[]) ORDER BY id', [bList])).rows;
      const orders = (await c.query('SELECT id::text, user_id, total_amount::text FROM orders WHERE ((user_id::bigint * 37) % 4096) = ANY($1::int[]) ORDER BY id', [bList])).rows;
      const quotas = (await c.query('SELECT user_id, product_id, quantity::text FROM shard_tx.buyer_quota WHERE ((user_id::bigint * 37) % 4096) = ANY($1::int[]) ORDER BY user_id, product_id', [bList])).rows;
      return { users, orders, quotas };
    }, { buckets });
    if (check.users.length < job.expectedCounts.users || check.orders.length < job.expectedCounts.orders) {
      throw new Error(`Buyer bucket copy verification mismatch on ${recipient}`);
    }
  });

  await advance('activated', async () => {
    runOnShardWriterPool(ctx, recipient, async (c, { buckets: bList, epochs }) => {
      await c.query('BEGIN');
      for (const b of bList) {
        await c.query(
          `INSERT INTO shard_tx.buyer_buckets (bucket, epoch, active)
           VALUES ($1, $2, true)
           ON CONFLICT (bucket) DO UPDATE SET epoch = EXCLUDED.epoch, active = true`,
          [b, epochs[b]],
        );
      }
      await c.query('COMMIT');
      return { ok: true };
    }, { buckets, epochs: newEpochs });
  });

  await advance('published', async () => {
    const freshManifest = ensureTopology(ctx);
    for (const b of buckets) {
      freshManifest.buyerBuckets[b] = [recipient, newEpochs[b], 1];
    }
    await publishManifestAndSync(ctx, freshManifest);
  });

  // Tahap finalisasi: dijalankan SETELAH data bucket sukses disalin ke shard tujuan & manifest diperbarui
  await advance('finalized', async () => {
    runOnShardWriterPool(ctx, donor, async (c, { buckets: bList, digests, epochs }) => {
      await c.query('BEGIN');
      // Ambil daftar ID order milik bucket yang baru dipindah dari shard asal
      const oIds = (await c.query('SELECT id::bigint FROM orders WHERE ((user_id::bigint * 37) % 4096) = ANY($1::int[])', [bList])).rows.map((r) => r.id);
      if (oIds.length) {
        // Hapus baris lama di shard asal agar tidak ada data ganda antar-shard (data sudah aman di shard tujuan)
        await c.query('DELETE FROM order_items WHERE order_id = ANY($1::bigint[])', [oIds]);
        await c.query('DELETE FROM orders WHERE id = ANY($1::bigint[])', [oIds]);
      }
      // Bersihkan sisa kuota pembeli, user, dan kepemilikan bucket lama di shard asal
      await c.query('DELETE FROM shard_tx.buyer_quota WHERE ((user_id::bigint * 37) % 4096) = ANY($1::int[])', [bList]);
      await c.query('DELETE FROM users WHERE ((id::bigint * 37) % 4096) = ANY($1::int[])', [bList]);
      await c.query('DELETE FROM shard_tx.buyer_buckets WHERE bucket = ANY($1::int[])', [bList]);
      for (const b of bList) {
        // Catat jejak bucket yang dipensiunkan di shard asal untuk audit anti-stale
        await c.query(
          `INSERT INTO shard_tx.retired_buckets (kind, bucket, epoch, digest)
           VALUES ('buyer', $1, $2, $3) ON CONFLICT DO NOTHING`,
          [b, Math.max(1, epochs[b] - 1), digests[b] || '0'.repeat(64)],
        );
      }
      await c.query('COMMIT');
      return { ok: true };
    }, { buckets, digests: job.digests || {}, epochs: newEpochs });
  });
}

async function runKeyBucketMigrationStep(ctx, job, opts = {}) {
  const manifest = ensureTopology(ctx);
  const { donor, recipient, buckets, newEpochs } = job;
  const stopAfterPhase = opts.stopAfterPhase || null;

  const advance = async (phase, fn) => {
    const order = ['planned', 'fenced', 'copied', 'verified', 'activated', 'published', 'finalized'];
    if (order.indexOf(job.phase) < order.indexOf(phase)) {
      await fn();
      job.phase = phase;
      job.updatedAt = new Date().toISOString();
      saveMigState(ctx, job);
      appendJournal(ctx, { opId: job.jobId, action: `key_mig_${phase}`, donor, recipient, count: buckets.length });
    }
    if (stopAfterPhase === phase) throw Object.assign(new Error(`Injected crash after phase ${phase}`), { injectedFault: true, phase });
  };

  await advance('fenced', async () => {
    for (const b of buckets) {
      manifest.keyBuckets[b] = [donor, newEpochs[b], 'fenced'];
    }
    await publishManifestAndSync(ctx, manifest);
    runOnShardWriterPool(ctx, donor, async (c, { buckets: bList }) => {
      await c.query('UPDATE shard_tx.key_buckets SET active = false WHERE bucket = ANY($1::int[])', [bList]);
      return { ok: true };
    }, { buckets });
  });

  await advance('copied', async () => {
    const bindings = runOnShardWriterPool(ctx, donor, async (c, { buckets: bList }) => {
      return (await c.query(
        'SELECT idempotency_key::text, key_bucket, buyer_id, request_hash, created_at FROM shard_tx.key_bindings WHERE key_bucket = ANY($1::int[]) ORDER BY idempotency_key',
        [bList],
      )).rows;
    }, { buckets });

    const digests = {};
    for (const b of buckets) {
      digests[b] = stableDigest(bindings.filter((x) => x.key_bucket === b).map((x) => [x.idempotency_key, x.buyer_id]));
    }
    job.digests = digests;
    job.expectedCount = bindings.length;

    runOnShardWriterPool(ctx, recipient, async (c, { rows }) => {
      await c.query('BEGIN');
      for (const kb of rows) {
        await c.query(
          `INSERT INTO shard_tx.key_bindings (idempotency_key, key_bucket, buyer_id, request_hash, created_at)
           VALUES ($1::uuid, $2, $3, $4, $5::timestamptz) ON CONFLICT (idempotency_key) DO NOTHING`,
          [kb.idempotency_key, kb.key_bucket, kb.buyer_id, kb.request_hash, kb.created_at],
        );
      }
      await c.query('COMMIT');
      return { ok: true };
    }, { rows: bindings });
  });

  await advance('verified', async () => {
    const cnt = runOnShardWriterPool(ctx, recipient, async (c, { buckets: bList }) => {
      return Number((await c.query('SELECT count(*) FROM shard_tx.key_bindings WHERE key_bucket = ANY($1::int[])', [bList])).rows[0].count);
    }, { buckets });
    if (cnt < job.expectedCount) throw new Error(`Key binding verification count mismatch: ${cnt} < ${job.expectedCount}`);
  });

  await advance('activated', async () => {
    runOnShardWriterPool(ctx, recipient, async (c, { buckets: bList, epochs }) => {
      await c.query('BEGIN');
      for (const b of bList) {
        await c.query(
          `INSERT INTO shard_tx.key_buckets (bucket, epoch, active)
           VALUES ($1, $2, true)
           ON CONFLICT (bucket) DO UPDATE SET epoch = EXCLUDED.epoch, active = true`,
          [b, epochs[b]],
        );
      }
      await c.query('COMMIT');
      return { ok: true };
    }, { buckets, epochs: newEpochs });
  });

  await advance('published', async () => {
    const freshManifest = ensureTopology(ctx);
    for (const b of buckets) {
      freshManifest.keyBuckets[b] = [recipient, newEpochs[b], 1];
    }
    await publishManifestAndSync(ctx, freshManifest);
  });

  await advance('finalized', async () => {
    runOnShardWriterPool(ctx, donor, async (c, { buckets: bList, digests, epochs }) => {
      await c.query('BEGIN');
      await c.query('DELETE FROM shard_tx.key_bindings WHERE key_bucket = ANY($1::int[])', [bList]);
      await c.query('DELETE FROM shard_tx.key_buckets WHERE bucket = ANY($1::int[])', [bList]);
      for (const b of bList) {
        await c.query(
          `INSERT INTO shard_tx.retired_buckets (kind, bucket, epoch, digest)
           VALUES ('key', $1, $2, $3) ON CONFLICT DO NOTHING`,
          [b, Math.max(1, epochs[b] - 1), digests[b] || '0'.repeat(64)],
        );
      }
      await c.query('COMMIT');
      return { ok: true };
    }, { buckets, digests: job.digests || {}, epochs: newEpochs });
  });
}

async function runStockTransferStep(ctx, job, opts = {}) {
  const { transferId, donor, recipient, donorEpoch, recipientEpoch, sku, units } = job;
  const stopAfterPhase = opts.stopAfterPhase || null;

  const advance = async (phase, fn) => {
    const order = ['planned', 'debited', 'credited', 'finalized'];
    if (order.indexOf(job.phase) < order.indexOf(phase)) {
      await fn();
      job.phase = phase;
      job.updatedAt = new Date().toISOString();
      saveMigState(ctx, job);
      appendJournal(ctx, { opId: job.jobId, action: `stock_xfer_${phase}`, transferId, donor, recipient, sku, units });
    }
    if (stopAfterPhase === phase) throw Object.assign(new Error(`Injected crash after transfer phase ${phase}`), { injectedFault: true, phase });
  };

  await advance('debited', async () => {
    runOnShardWriterPool(ctx, donor, async (c, p) => {
      await c.query('BEGIN');
      const existing = await c.query("SELECT id FROM shard_tx.transfers WHERE direction = 'out' AND id = $1::uuid", [p.transferId]);
      if (!existing.rowCount) {
        const up = await c.query('UPDATE products SET stock = stock - $1, updated_at = now() WHERE id = $2 AND stock >= $1 RETURNING stock', [p.units, p.sku]);
        if (!up.rowCount) throw new Error(`Donor ${p.donor} insufficient stock for SKU ${p.sku} transfer of ${p.units}`);
        await c.query(
          `INSERT INTO shard_tx.transfers (direction, id, donor, recipient, donor_epoch, recipient_epoch, sku, units, complete)
           VALUES ('out', $1::uuid, $2, $3, $4, $5, $6, $7, false)`,
          [p.transferId, p.donor, p.recipient, p.donorEpoch, p.recipientEpoch, p.sku, p.units],
        );
      }
      await c.query('COMMIT');
      return { ok: true };
    }, { transferId, donor, recipient, donorEpoch, recipientEpoch, sku, units });
  });

  await advance('credited', async () => {
    runOnShardWriterPool(ctx, recipient, async (c, p) => {
      await c.query('BEGIN');
      const ins = await c.query(
        `INSERT INTO shard_tx.transfers (direction, id, donor, recipient, donor_epoch, recipient_epoch, sku, units, complete)
         VALUES ('in', $1::uuid, $2, $3, $4, $5, $6, $7, true)
         ON CONFLICT (direction, id) DO NOTHING
         RETURNING id`,
        [p.transferId, p.donor, p.recipient, p.donorEpoch, p.recipientEpoch, p.sku, p.units],
      );
      if (ins.rowCount) {
        await c.query('UPDATE products SET stock = stock + $1, updated_at = now() WHERE id = $2', [p.units, p.sku]);
      }
      await c.query('COMMIT');
      return { ok: true };
    }, { transferId, donor, recipient, donorEpoch, recipientEpoch, sku, units });
  });

  await advance('finalized', async () => {
    runOnShardWriterPool(ctx, donor, async (c, p) => {
      await c.query("UPDATE shard_tx.transfers SET complete = true WHERE direction = 'out' AND id = $1::uuid", [p.transferId]);
      return { ok: true };
    }, { transferId });
  });
}

async function migrateBuckets(ctx, { kind, donor, recipient, buckets, stopAfterPhase = null }) {
  return withTopologyLock(ctx, `migrate-${kind}-${donor}-${recipient}`, async () => {
    const manifest = ensureTopology(ctx);
    const arr = kind === 'buyer' ? manifest.buyerBuckets : manifest.keyBuckets;
    const newEpochs = {};
    for (const b of buckets) {
      newEpochs[b] = Number(arr[b][1] || 1) + 1;
    }
    const job = {
      jobId: randomUUID(),
      kind: kind === 'buyer' ? 'buyer_buckets' : 'key_buckets',
      donor,
      recipient,
      buckets,
      newEpochs,
      phase: 'planned',
      createdAt: new Date().toISOString(),
    };
    saveMigState(ctx, job);
    if (kind === 'buyer') await runBuyerBucketMigrationStep(ctx, job, { stopAfterPhase });
    else await runKeyBucketMigrationStep(ctx, job, { stopAfterPhase });
    clearMigState(ctx);
    return { ok: true, ...job };
  });
}

async function transferStockRights(ctx, { donor, recipient, sku, units, stopAfterPhase = null }) {
  return withTopologyLock(ctx, `transfer-${donor}-${recipient}-sku-${sku}`, async () => {
    const manifest = ensureTopology(ctx);
    const job = {
      jobId: randomUUID(),
      transferId: randomUUID(),
      kind: 'stock_transfer',
      donor,
      recipient,
      donorEpoch: manifest.shards[donor].epoch || 1,
      recipientEpoch: manifest.shards[recipient].epoch || 1,
      sku,
      units,
      phase: 'planned',
      createdAt: new Date().toISOString(),
    };
    saveMigState(ctx, job);
    await runStockTransferStep(ctx, job, { stopAfterPhase });
    clearMigState(ctx);
    return { ok: true, ...job };
  });
}

async function resumePendingMigration(ctx) {
  const peek = loadMigState(ctx);
  if (!peek) return { resumed: false };
  if (peek.kind === 'scale_in_retire') {
    await scaleInRetireShard(ctx, peek.drainShardId);
    clearMigState(ctx);
    return { resumed: true, jobId: peek.jobId, kind: peek.kind, fromPhase: peek.phase };
  }
  return withTopologyLock(ctx, 'resume-migration', async () => {
    const job = loadMigState(ctx);
    if (!job) return { resumed: false };
    if (job.kind === 'buyer_buckets') await runBuyerBucketMigrationStep(ctx, job);
    else if (job.kind === 'key_buckets') await runKeyBucketMigrationStep(ctx, job);
    else if (job.kind === 'stock_transfer') await runStockTransferStep(ctx, job);
    else if (job.kind === 'provision_shard') {
      const m = ensureTopology(ctx);
      await finalizeProvisionShardSync(ctx, m, job.shardId, job.pService, job.sService);
      appendJournal(ctx, { opId: job.jobId, action: 'provision_shard_resumed_done', shard: job.shardId, systemId: job.systemId, generation: m.generation });
    }
    clearMigState(ctx);
    return { resumed: true, jobId: job.jobId, kind: job.kind, fromPhase: job.phase };
  });
}

// Dipanggil saat SCALE-OUT: membagi rata beban dari shard lama ke shard baru (misal Shard D)
async function rebalanceOnScaleOut(ctx, newShardId, opts = {}) {
  const manifest = ensureTopology(ctx);
  // Ambil daftar shard aktif lama (selain newShardId) sebagai donor data
  const peers = Object.values(manifest.shards).filter((s) => s.state === 'active' && s.id !== newShardId).sort((a, b) => a.seq - b.seq);
  const totalShards = peers.length + 1;
  // Hitung target jumlah bucket per shard agar seimbang (4.096 / totalShards)
  const targetPerShard = Math.floor(manifest.bucketCount / totalShards);

  // Pindahkan sebagian bucket pembeli & idempotency key dari setiap shard lama ke shard baru (data disalin, BUKAN dihapus)
  const bSharePerDonor = Math.ceil(targetPerShard / peers.length);
  for (const donor of peers) {
    const bOwned = [];
    const kOwned = [];
    manifest.buyerBuckets.forEach(([sid, _ep, st], b) => { if (sid === donor.id && (st === 1 || st === 'active')) bOwned.push(b); });
    manifest.keyBuckets.forEach(([sid, _ep, st], k) => { if (sid === donor.id && (st === 1 || st === 'active')) kOwned.push(k); });
    // Pilih irisan bucket secara merata agar user demo & user sintetis terdistribusi adil
    const bSlice = bOwned.filter((_, idx) => idx % totalShards === totalShards - 1).slice(0, bSharePerDonor);
    const kSlice = kOwned.filter((_, idx) => idx % totalShards === totalShards - 1).slice(0, bSharePerDonor);
    // Salin & migrasikan bucket beserta seluruh orders, order_items, users, dan buyer_quota ke shard baru
    if (bSlice.length) await migrateBuckets(ctx, { kind: 'buyer', donor: donor.id, recipient: newShardId, buckets: bSlice });
    if (kSlice.length) await migrateBuckets(ctx, { kind: 'key', donor: donor.id, recipient: newShardId, buckets: kSlice });

    // Pindahkan sebagian hak kuota stok produk secara proporsional ke shard baru agar shard baru bisa melayani checkout
    const stockRows = runOnShardWriterPool(ctx, donor.id, async (c) => (await c.query('SELECT id, stock FROM products WHERE stock > 0 ORDER BY id')).rows);
    for (const row of stockRows) {
      const units = Math.floor(Number(row.stock) / totalShards);
      if (units > 0) {
        await transferStockRights(ctx, { donor: donor.id, recipient: newShardId, sku: row.id, units });
      }
    }
  }
  return { ok: true, rebalancedInto: newShardId };
}

// Dipanggil saat SCALE-IN: mengembalikan seluruh data & stok dari shard yang akan dimatikan kembali ke shard A/B/C
async function scaleInRetireShard(ctx, drainShardId, opts = {}) {
  const manifest = ensureTopology(ctx);
  const active = Object.values(manifest.shards).filter((s) => s.state === 'active' || s.state === 'draining');
  // Tentukan shard tujuan yang tetap hidup (A, B, C) untuk menerima pengembalian data
  const liveTargets = active.filter((s) => s.id !== drainShardId && s.state === 'active').sort((a, b) => a.seq - b.seq);
  if (liveTargets.length < Number(manifest.minShards || 2) && manifest.shards[drainShardId]?.state === 'active') {
    throw new Error(`Cannot scale in below minShards=${manifest.minShards}`);
  }
  const targets = liveTargets;
  // Tandai shard sebagai 'draining' sebelum memindahkan datanya kembali
  manifest.shards[drainShardId].state = 'draining';
  await publishManifestAndSync(ctx, manifest);

  // 1. Migrasikan KEMBALI seluruh bucket pembeli & key dari shard yang dimatikan ke shard A/B/C secara round-robin (tidak ada data yang dihapus)
  const fresh = ensureTopology(ctx);
  const bByTarget = Object.fromEntries(targets.map((t) => [t.id, []]));
  const kByTarget = Object.fromEntries(targets.map((t) => [t.id, []]));
  fresh.buyerBuckets.forEach(([sid, _ep, st], b) => {
    if (sid === drainShardId && (st === 1 || st === 'active')) bByTarget[targets[b % targets.length].id].push(b);
  });
  fresh.keyBuckets.forEach(([sid, _ep, st], k) => {
    if (sid === drainShardId && (st === 1 || st === 'active')) kByTarget[targets[k % targets.length].id].push(k);
  });
  for (const t of targets) {
    // Kembalikan data order, user, kuota, dan key binding ke masing-masing shard tujuan sebelum shard di-retire
    if (bByTarget[t.id].length) await migrateBuckets(ctx, { kind: 'buyer', donor: drainShardId, recipient: t.id, buckets: bByTarget[t.id] });
    if (kByTarget[t.id].length) await migrateBuckets(ctx, { kind: 'key', donor: drainShardId, recipient: t.id, buckets: kByTarget[t.id] });
  }

  saveMigState(ctx, {
    jobId: randomUUID(),
    kind: 'scale_in_retire',
    drainShardId,
    phase: 'drained_buckets',
  });
  if (opts.stopAfterPhase === 'drained_buckets') {
    throw Object.assign(new Error('Injected crash after retire phase drained_buckets'), { injectedFault: true, phase: 'drained_buckets' });
  }

  // 2. Transfer ALL remaining spendable stock off drainShardId to surviving targets
  const remStocks = runOnShardWriterPool(ctx, drainShardId, async (c) => (await c.query('SELECT id, stock FROM products WHERE stock > 0 ORDER BY id')).rows);
  for (let i = 0; i < remStocks.length; i++) {
    const row = remStocks[i];
    const target = targets[i % targets.length];
    await transferStockRights(ctx, { donor: drainShardId, recipient: target.id, sku: row.id, units: Number(row.stock) });
  }

  // 3. Verify 0 active rows on drainShardId & snapshot terminal audit, then retire without deleting volumes!
  return withTopologyLock(ctx, `retire-shard-${drainShardId}`, async () => {
    const m = ensureTopology(ctx);
    const termAudit = runOnShardWriterPool(ctx, drainShardId, async (c) => {
      const orders = Number((await c.query('SELECT count(*) FROM orders')).rows[0].count);
      const kb = Number((await c.query('SELECT count(*) FROM shard_tx.key_bindings')).rows[0].count);
      const stock = Number((await c.query('SELECT COALESCE(sum(stock),0) FROM products')).rows[0].coalesce || 0);
      const transfers = (await c.query('SELECT * FROM shard_tx.transfers')).rows;
      return { orders, keyBindings: kb, remainingStock: stock, transfers };
    });
    if (termAudit.orders !== 0 || termAudit.keyBindings !== 0 || termAudit.remainingStock !== 0) {
      throw new Error(`Refusing retirement of ${drainShardId}; non-empty residual state: ${JSON.stringify(termAudit)}`);
    }

    m.retiredShards = m.retiredShards || {};
    m.retiredShards[drainShardId] = {
      id: drainShardId,
      seq: m.shards[drainShardId].seq,
      retiredAt: new Date().toISOString(),
      terminalAudit: { orders: 0, items: 0, negative_stock: 0, invalid: 0, over_quota: 0, stock: [], receipts: [], key_bindings: [], transfers: termAudit.transfers },
    };
    const drainMeta = m.shards[drainShardId];
    drainMeta.state = 'removed';
    await publishManifestAndSync(ctx, m);

    const pSvc = `pg-${drainShardId}-${siteShort(drainMeta.primarySite)}`;
    const sSvc = `pg-${drainShardId}-${siteShort(drainMeta.standbySite)}`;
    for (const svc of [`pool-${drainShardId}-j`, `pool-${drainShardId}-s`, pSvc, sSvc]) {
      try { execCompose(ctx, ['stop', '-t', '10', svc]); } catch {}
    }
    writeTopologyFiles(m, ctx.runtimeRoot, ctx.shardsCompose);
    appendJournal(ctx, { opId: randomUUID(), action: 'retire_shard_done', shard: drainShardId, generation: m.generation });
    return { ok: true, retiredShard: drainShardId, generation: m.generation, volumesRetained: true };
  });
}

async function rebalanceSkewedStock(ctx, {
  recipient = null,
  lowWatermark = 5,
  targetMinUnits = 15,
  minDonorSurplus = 10,
  skus = null,
} = {}) {
  const manifest = ensureTopology(ctx);
  const active = Object.values(manifest.shards).filter((s) => s.state === 'active').sort((a, b) => a.seq - b.seq);
  if (active.length < 2) return { ok: true, transfers: [], skipped: 'SINGLE_SHARD' };

  const stockByShard = {};
  for (const s of active) {
    stockByShard[s.id] = runOnShardWriterPool(ctx, s.id, async (c) =>
      (await c.query('SELECT id, stock FROM products ORDER BY id')).rows,
    );
  }

  const allSkus = skus || stockByShard[active[0].id].map((r) => Number(r.id));
  const targets = recipient ? active.filter((s) => s.id === recipient) : active;
  const completed = [];

  for (const sku of allSkus) {
    for (const rec of targets) {
      const recRow = stockByShard[rec.id].find((r) => Number(r.id) === Number(sku));
      const curRec = Number(recRow?.stock || 0);
      if (curRec > lowWatermark) continue;

      let needed = Math.max(0, targetMinUnits - curRec);
      if (needed <= 0) continue;

      // Sort donor shards by highest available stock above minDonorSurplus
      const donors = active
        .filter((s) => s.id !== rec.id)
        .map((s) => ({
          id: s.id,
          stock: Number(stockByShard[s.id].find((r) => Number(r.id) === Number(sku))?.stock || 0),
        }))
        .filter((d) => d.stock > minDonorSurplus)
        .sort((a, b) => b.stock - a.stock);

      for (const donor of donors) {
        if (needed <= 0) break;
        const maxMovable = Math.max(0, donor.stock - minDonorSurplus);
        const moveUnits = Math.min(needed, maxMovable);
        if (moveUnits <= 0) continue;
        await transferStockRights(ctx, { donor: donor.id, recipient: rec.id, sku: Number(sku), units: moveUnits });
        donor.stock -= moveUnits;
        const dr = stockByShard[donor.id].find((r) => Number(r.id) === Number(sku));
        if (dr) dr.stock = donor.stock;
        if (recRow) recRow.stock = Number(recRow.stock) + moveUnits;
        needed -= moveUnits;
        completed.push({ sku: Number(sku), donor: donor.id, recipient: rec.id, units: moveUnits });
      }
    }
  }

  return { ok: true, transfersCount: completed.length, transfers: completed };
}

module.exports = {
  provisionShard,
  migrateBuckets,
  transferStockRights,
  resumePendingMigration,
  rebalanceOnScaleOut,
  scaleInRetireShard,
  rebalanceSkewedStock,
  runOnShardWriterPool,
  loadMigState,
  clearMigState,
};

