'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, runDocker } = require('./stack.cjs');
const { siteShort, oppositeSite, buyerBucketOf, writeTopologyFiles } = require('./topology.cjs');

function sqlExec(ctx, service, query) {
  const args = ctx.viaPgContainer
    ? ['exec', '-i', '-e', `PGPASSWORD=${ctx.env.FLASH_PG_PASSWORD}`, ctx.viaPgContainer, 'psql', '-h', service, '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'flashsale_db']
    : composeArgs(ctx, ['exec', '-T', service, 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'flashsale_db']);
  return execFileSync('docker', args, { env: ctx.env, input: query + '\n', encoding: 'utf8', timeout: 30000 }).trim();
}

function sqlSingle(ctx, service, query) {
  const args = ctx.viaPgContainer
    ? ['exec', '-i', '-e', `PGPASSWORD=${ctx.env.FLASH_PG_PASSWORD}`, ctx.viaPgContainer, 'psql', '-h', service, '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'flashsale_db', '-c', query]
    : composeArgs(ctx, ['exec', '-T', service, 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'flashsale_db', '-c', query]);
  return execFileSync('docker', args, { env: ctx.env, encoding: 'utf8', timeout: 30000 }).trim();
}

function allocateDisjointRights(totalSupply, shardCount, shardIndexZeroBased) {
  const base = Math.floor(totalSupply / shardCount);
  const rem = totalSupply % shardCount;
  return base + (shardIndexZeroBased < rem ? 1 : 0);
}

async function bootstrapShards(ctx, manifest, options = {}) {
  const activeShards = Object.values(manifest.shards)
    .filter((s) => s.state === 'active')
    .sort((a, b) => a.seq - b.seq);

  if (activeShards.length < 2) throw new Error('At least 2 active shards required');

  const schemaSql = fs.readFileSync(path.resolve('database/multisite/shard-schema.sql'), 'utf8');
  const systemIds = new Set();

  // 1. Validate primary/standby roles and distinct system identifiers
  for (const shard of activeShards) {
    const pService = `pg-${shard.id}-${siteShort(shard.primarySite)}`;
    const sService = `pg-${shard.id}-${siteShort(shard.standbySite)}`;

    const pInfo = sqlSingle(ctx, pService, 'SELECT system_identifier::text || \'|\' || pg_is_in_recovery() FROM pg_control_system()');
    const [pSysId, pRec] = pInfo.split('|');
    if (pRec !== 'false') throw new Error(`Expected primary ${pService} to be writable`);

    const sInfo = sqlSingle(ctx, sService, 'SELECT system_identifier::text || \'|\' || pg_is_in_recovery() FROM pg_control_system()');
    const [sSysId, sRec] = sInfo.split('|');
    if (sRec !== 'true') throw new Error(`Expected standby ${sService} to be in recovery`);
    if (pSysId !== sSysId) throw new Error(`Standby ${sService} system_identifier differs from primary ${pService}`);
    if (systemIds.has(pSysId)) throw new Error(`Duplicate system_identifier ${pSysId} across shards`);
    systemIds.add(pSysId);
    shard.systemId = pSysId;
  }

  // 2. Apply schema first, then determine canonical catalog supply safely
  for (const shard of activeShards) {
    const pService = `pg-${shard.id}-${siteShort(shard.primarySite)}`;
    sqlExec(ctx, pService, schemaSql);
  }

  const firstPrimary = `pg-${activeShards[0].id}-${siteShort(activeShards[0].primarySite)}`;
  const anySplit = activeShards.some((s) => Number(sqlSingle(ctx, `pg-${s.id}-${siteShort(s.primarySite)}`, 'SELECT count(*) FROM shard_tx.local_identity')) > 0);
  const perShardProducts = activeShards.map((s) =>
    JSON.parse(sqlSingle(ctx, `pg-${s.id}-${siteShort(s.primarySite)}`, 'SELECT json_agg(json_build_object(\'id\', id, \'initial_stock\', initial_stock) ORDER BY id) FROM products')),
  );
  const products = perShardProducts[0].map((p, idx) => {
    const summed = perShardProducts.reduce((acc, rows) => acc + Number(rows[idx].initial_stock), 0);
    return { id: p.id, initial_stock: anySplit ? summed : Number(p.initial_stock) };
  });
  const customSupply = options.supplyBySku || (!anySplit ? null : (manifest.catalogSupply && Number(manifest.catalogSupply['1']) >= products[0].initial_stock ? manifest.catalogSupply : null));

  const shardToBuyerBuckets = Object.fromEntries(activeShards.map((s) => [s.id, []]));
  const shardToKeyBuckets = Object.fromEntries(activeShards.map((s) => [s.id, []]));
  manifest.buyerBuckets.forEach(([shardId, epoch, state], b) => {
    if (state === 1 && shardToBuyerBuckets[shardId]) shardToBuyerBuckets[shardId].push([b, epoch]);
  });
  manifest.keyBuckets.forEach(([shardId, epoch, state], b) => {
    if (state === 1 && shardToKeyBuckets[shardId]) shardToKeyBuckets[shardId].push([b, epoch]);
  });

  // 3. Apply schema, identity, sequences, buckets, users, disjoint rights on each shard primary
  for (let idx = 0; idx < activeShards.length; idx++) {
    const shard = activeShards[idx];
    const pService = `pg-${shard.id}-${siteShort(shard.primarySite)}`;
    const sService = `pg-${shard.id}-${siteShort(shard.standbySite)}`;

    // Check if already initialized with existing orders (never silently reset real orders unless forced)
    const existingOrders = Number(sqlSingle(ctx, pService, 'SELECT count(*) FROM orders'));
    const existingIdentity = sqlSingle(ctx, pService, 'SELECT count(*) FROM shard_tx.local_identity');

    if (existingIdentity === '0' || options.resetRights) {
      if (existingOrders > 0 && !options.allowResetWithOrders) {
        throw new Error(`Shard ${shard.id} already has ${existingOrders} orders; refusing reset`);
      }

      const rightsValues = products
        .map((p) => {
          const total = customSupply?.[p.id] ?? p.initial_stock;
          const alloc = allocateDisjointRights(total, activeShards.length, idx);
          return `(${p.id}, ${alloc})`;
        })
        .join(', ');

      const buyerBucketValues = shardToBuyerBuckets[shard.id]
        .map(([b, ep]) => `(${b}, ${ep}, true)`)
        .join(', ');
      const keyBucketValues = shardToKeyBuckets[shard.id]
        .map(([b, ep]) => `(${b}, ${ep}, true)`)
        .join(', ');

      // Build owned demo + synthetic user rows strictly for buckets belonging to this shard
      const ownedDemoUsers = [
        [1, 'Alya Demo', 'Jl. Taman Demo 1, Bandung 40111'],
        [2, 'Bima Demo', 'Jl. Kebun Demo 2, Site J 10110'],
        [3, 'Citra Demo', 'Jl. Daun Demo 3, Site S 60111'],
      ].filter(([id]) => manifest.buyerBuckets[buyerBucketOf(id)][0] === shard.id);

      const synMaxId = 1000 + Math.max(1000, Number(options.syntheticBuyerCount || 3000)) - 1;
      const syntheticUsersSql = options.syntheticBuyers
        ? `INSERT INTO users SELECT id, 'Synthetic load buyer ' || id, 'Synthetic test address'
           FROM generate_series(1000, ${synMaxId}) id
           WHERE ((id::bigint * 37) % 4096)::int IN (SELECT bucket FROM shard_tx.buyer_buckets WHERE active)
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, default_address = EXCLUDED.default_address;`
        : '';

      const demoUsersSql = ownedDemoUsers.length
        ? `INSERT INTO users (id, name, default_address) VALUES ${ownedDemoUsers
            .map(([id, n, a]) => `(${id}, '${n}', '${a}')`)
            .join(', ')} ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, default_address = EXCLUDED.default_address;`
        : '';

      const sql = `
        BEGIN;
        INSERT INTO shard_tx.local_identity (id, project, shard, shard_seq, site, system_id, incarnation, writable, durability_mode, metadata_version, sync_standby_name)
        VALUES (1, '${ctx.project}', '${shard.id}', ${shard.seq}, '${shard.primarySite}', '${shard.systemId}', ${shard.incarnation}, true, 'PROTECTED', ${manifest.productMetadataVersion}, '${sService}')
        ON CONFLICT (id) DO UPDATE SET
          project = EXCLUDED.project,
          shard = EXCLUDED.shard,
          shard_seq = EXCLUDED.shard_seq,
          site = EXCLUDED.site,
          system_id = EXCLUDED.system_id,
          incarnation = EXCLUDED.incarnation,
          writable = true,
          durability_mode = 'PROTECTED',
          metadata_version = EXCLUDED.metadata_version,
          sync_standby_name = EXCLUDED.sync_standby_name,
          updated_at = now();

        TRUNCATE shard_tx.buyer_buckets, shard_tx.key_buckets;
        ${buyerBucketValues ? `INSERT INTO shard_tx.buyer_buckets (bucket, epoch, active) VALUES ${buyerBucketValues};` : ''}
        ${keyBucketValues ? `INSERT INTO shard_tx.key_buckets (bucket, epoch, active) VALUES ${keyBucketValues};` : ''}

        DELETE FROM users WHERE ((id::bigint * 37) % 4096)::int NOT IN (SELECT bucket FROM shard_tx.buyer_buckets WHERE active);
        ${demoUsersSql}
        ${syntheticUsersSql}

        UPDATE products p
        SET initial_stock = v.units,
            stock = v.units,
            max_per_user = ${options.maxPerUser || 'p.max_per_user'},
            sale_start_at = ${options.openWindow ? "now() - interval '1 hour'" : 'p.sale_start_at'},
            sale_end_at = ${options.openWindow ? "now() + interval '1 day'" : 'p.sale_end_at'},
            updated_at = now()
        FROM (VALUES ${rightsValues}) AS v(id, units)
        WHERE p.id = v.id;

        ALTER SEQUENCE orders_id_seq START WITH ${shard.orderIdMin} MINVALUE ${shard.orderIdMin} MAXVALUE ${shard.orderIdMax} RESTART WITH ${shard.orderIdMin};
        SELECT setval('orders_id_seq', GREATEST(${shard.orderIdMin}, COALESCE((SELECT MAX(id) FROM orders) + 1, ${shard.orderIdMin})), false);
        ALTER SEQUENCE order_items_id_seq START WITH ${shard.orderIdMin} MINVALUE ${shard.orderIdMin} MAXVALUE ${shard.orderIdMax} RESTART WITH ${shard.orderIdMin};
        SELECT setval('order_items_id_seq', GREATEST(${shard.orderIdMin}, COALESCE((SELECT MAX(id) FROM order_items) + 1, ${shard.orderIdMin})), false);

        INSERT INTO shard_tx.durability_barrier (shard, seq) VALUES ('${shard.id}', 1)
        ON CONFLICT (shard) DO NOTHING;
        COMMIT;
      `;
      sqlExec(ctx, pService, sql);
    } else if (options.openWindow) {
      sqlSingle(ctx, pService, "UPDATE products SET sale_start_at = now() - interval '1 hour', sale_end_at = now() + interval '1 day'");
    }

    // Sinkronkan password role least-privilege teduh_app agar cocok dengan backend
    const appDbUser = (ctx.env.FLASH_APP_DB_USER || 'teduh_app').replace(/[^a-zA-Z0-9_]/g, '');
    const appDbPass = (ctx.env.FLASH_APP_DB_PASSWORD || ctx.env.FLASH_PG_PASSWORD || '').replace(/'/g, "''");
    if (appDbUser && appDbUser !== 'postgres' && appDbPass) {
      sqlExec(ctx, pService, `ALTER ROLE ${appDbUser} WITH PASSWORD '${appDbPass}';`);
    }

    // 4. Enable synchronous replication (PROTECTED) and verify remote flush sync state
    sqlSingle(ctx, pService, `ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 ("${sService}")'`);
    sqlSingle(ctx, pService, `ALTER SYSTEM SET synchronous_commit = 'on'`);
    sqlSingle(ctx, pService, 'SELECT pg_reload_conf()');

    let synced = false;
    for (let i = 0; i < 40; i++) {
      const state = sqlSingle(ctx, pService, `SELECT state || '|' || sync_state FROM pg_stat_replication WHERE application_name = '${sService}'`);
      if (state === 'streaming|sync') {
        synced = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!synced) throw new Error(`Standby ${sService} failed to reach streaming|sync on ${pService}`);

    // Execute a synchronous barrier WAL write to confirm remote flush durability end-to-end
    sqlSingle(ctx, pService, `UPDATE shard_tx.durability_barrier SET seq = seq + 1, updated_at = now() WHERE shard = '${shard.id}'`);
  }

  manifest.catalogSupply = Object.fromEntries(
    products.map((p) => [String(p.id), Number(customSupply?.[p.id] ?? p.initial_stock)]),
  );
  manifest.updatedAt = new Date().toISOString();
  writeTopologyFiles(manifest, ctx.runtimeRoot, ctx.shardsCompose);
  return manifest;
}

if (require.main === module) {
  const ctx = getContext();
  const manifest = ensureTopology(ctx);
  const syntheticBuyers = process.argv.includes('--synthetic');
  const openWindow = process.argv.includes('--open-window');
  const resetRights = process.argv.includes('--reset-rights');
  const allowResetWithOrders = process.argv.includes('--allow-reset-with-orders');
  const canonical940 = process.argv.includes('--canonical-940');
  const CANONICAL_940 = { 1: 200, 2: 50, 3: 300, 4: 120, 5: 90, 6: 40, 7: 80, 8: 60 };
  if (canonical940) {
    manifest.catalogSupply = Object.fromEntries(Object.entries(CANONICAL_940).map(([k, v]) => [k, v]));
  }
  bootstrapShards(ctx, manifest, {
    syntheticBuyers,
    openWindow,
    resetRights,
    allowResetWithOrders,
    supplyBySku: canonical940 ? CANONICAL_940 : undefined,
  })
    .then((updated) => {
      console.log(JSON.stringify({
        ok: true,
        project: ctx.project,
        shards: Object.values(updated.shards).map((s) => ({
          id: s.id,
          seq: s.seq,
          primarySite: s.primarySite,
          standbySite: s.standbySite,
          systemId: s.systemId,
          durabilityMode: s.durabilityMode,
        })),
      }, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { bootstrapShards, allocateDisjointRights, sqlSingle, sqlExec };
