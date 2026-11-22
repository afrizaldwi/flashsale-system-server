'use strict';

const { checkout, CheckoutError, normalize, orderSelect, uuid } = require('./checkout');
const { makePool } = require('../config/db');
const { auditEscrow } = require('./buyer-escrow-audit');
const { inTransaction, transferRights } = require('./buyer-escrow-transfers');
const { moveBucket, retireShard } = require('./buyer-escrow-migration');
const { activateRestoredCut, fenceBackupCut } = require('./buyer-escrow-recovery');

const writerNames = ['a', 'b', 'c'];
const bucketOf = buyer => (buyer * 37) % 4096;

function unavailable() {
  const error = new Error('Escrow authority is unavailable');
  error.code = '57P03';
  return error;
}

async function inspectIdentity(pool) {
  const { rows: [identity] } = await pool.query(`
    SELECT i.*, c.system_identifier::text AS observed_system, pg_is_in_recovery() AS recovering
    FROM r4.identity i CROSS JOIN pg_control_system() c
  `);
  return identity;
}

function handleLeasedClientErrors(pool) {
  // pg-pool handles idle clients. A disconnect can emit a second error while
  // checkout still owns the client and is unwinding its rejected query.
  const log = error => console.error('Escrow database connection', error.code || error.name);
  pool.on('acquire',client=>client.on('error',log));
  pool.on('release',(_error,client)=>client.off('error',log));
  return pool;
}

function createBuyerEscrow(registry) {
  const fixture = process.env.R4_ESCROW_ID;
  const project = process.env.R4_ESCROW_PROJECT;
  if (!uuid.test(fixture || '') || !/^fs-rebuild-r4-[a-f0-9]{8}-escrow$/.test(project || '') ||
      process.env.SESSION_SYNTHETIC_BUYERS !== 'yes' || process.env.POSTGRES_HOST !== 'db-primary' ||
      (process.env.POSTGRES_READ_HOSTS || '') !== '' ||
      ['SCALE_QUEUE', 'CHECKOUT_OPTIMIZED', 'CHECKOUT_INLINE_RECEIPT', 'CHECKOUT_R3_GUARDED_WRITE']
        .some(flag => process.env[flag] === 'yes')) {
    throw new Error('Invalid buyer escrow fixture configuration');
  }
  const identity = { fixture, project };
  handleLeasedClientErrors(registry);
  const writers = Object.fromEntries(writerNames.map(name => [name, handleLeasedClientErrors(makePool('db-escrow-' + name, 5))]));
  const catalogs = Object.fromEntries(writerNames.map(name => [name, makePool('db-escrow-' + name, 3)]));
  const counters = Object.fromEntries(writerNames.map(name => [name, { requests: 0, created: 0, replayed: 0 }]));

  async function nodes() {
    return (await registry.query(`
      SELECT n.shard,n.system_id,n.incarnation,n.active,v.shard IS NOT NULL AS retired,
        i.metadata_version
      FROM r4.nodes n LEFT JOIN r4.retired_nodes v USING(shard) CROSS JOIN r4.identity i
      WHERE i.fixture=$1 AND i.project=$2 AND i.shard='registry' AND i.writable
        AND NOT pg_is_in_recovery()
        AND i.system_id=(SELECT system_identifier::text FROM pg_control_system())
      ORDER BY n.shard
    `,[fixture,project])).rows;
  }

  function assertIdentity(identity, shard, expectedSystem, incarnation) {
    if (!identity || identity.fixture !== fixture || identity.project !== project || identity.shard !== shard ||
        identity.recovering || identity.system_id !== identity.observed_system ||
        (expectedSystem && identity.system_id !== expectedSystem) ||
        (incarnation && identity.incarnation !== incarnation) || !identity.writable) throw unavailable();
  }

  async function initialize() {
    const identity = await inspectIdentity(registry);
    assertIdentity(identity, 'registry');
    const active = (await nodes()).filter(node => node.active);
    if (active.length < 2 || new Set([identity.system_id, ...active.map(node => node.system_id)]).size !== active.length + 1) {
      throw unavailable();
    }
    await Promise.all(active.map(async node =>
      assertIdentity(await inspectIdentity(writers[node.shard]), node.shard, node.system_id, node.incarnation)));
  }

  async function route(buyer, key = null) {
    const { rows: [target] } = await registry.query(`
      SELECT r.bucket,r.shard,r.epoch,n.system_id,n.incarnation,k.buyer_id AS key_buyer,
        i.metadata_version
      FROM r4.routes r JOIN r4.nodes n ON n.shard=r.shard CROSS JOIN r4.identity i
      LEFT JOIN r4.key_bindings k ON k.key=$2::uuid
      WHERE r.bucket=$1 AND r.active AND n.active
        AND i.fixture=$3 AND i.project=$4 AND i.shard='registry' AND i.writable
        AND NOT pg_is_in_recovery()
        AND i.system_id=(SELECT system_identifier::text FROM pg_control_system())
    `, [bucketOf(buyer), key, fixture, project]);
    if (!target) throw unavailable();
    if (target.key_buyer != null && target.key_buyer !== buyer) {
      throw new CheckoutError(409, 'IDEMPOTENCY_CONFLICT');
    }
    return target;
  }

  async function localFence(client, target) {
    const { rowCount } = await client.query(`
      SELECT i.incarnation
      FROM r4.identity i JOIN r4.buckets b ON b.bucket=$1
      WHERE i.fixture=$2 AND i.project=$3 AND i.shard=$4 AND i.system_id=$5
        AND i.incarnation=$6 AND i.writable AND b.epoch=$7 AND b.active AND i.metadata_version=$8
        AND i.system_id=(SELECT system_identifier::text FROM pg_control_system())
        AND NOT pg_is_in_recovery()
      FOR SHARE OF i,b
    `, [target.bucket, fixture, project, target.shard, target.system_id, target.incarnation, target.epoch,target.metadata_version]);
    if (rowCount !== 1) throw unavailable();
  }

  async function reserveKey(key, buyer) {
    const bound = await registry.query(`
      INSERT INTO r4.key_bindings (key,buyer_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING buyer_id
    `, [key, buyer]);
    if (bound.rowCount) return;
    // A conflict may have committed after the INSERT statement acquired its snapshot.
    const { rows: [existing] } = await registry.query('SELECT buyer_id FROM r4.key_bindings WHERE key=$1', [key]);
    if (existing?.buyer_id !== buyer) throw new CheckoutError(409, 'IDEMPOTENCY_CONFLICT');
  }

  async function purchase(rawKey, input, mark, trace) {
    const body = normalize(rawKey, input);
    const target = await route(body.user_id, rawKey);
    mark?.('buyerRoute');
    if (trace) trace.shard = target.shard;
    const count = counters[target.shard];
    count.requests++;
    const outcome = await checkout(writers[target.shard], rawKey, body, mark, trace, {
      async fence(client) {
        await localFence(client, target);
        mark?.('ownershipFence');
      },
      reserveKey: target.key_buyer == null ? () => reserveKey(rawKey, body.user_id) : undefined,
    });
    if (outcome.duplicate) count.replayed++;
    else count.created++;
    return { ...outcome, shard: target.shard, epoch: target.epoch };
  }

  async function orders(buyer, key) {
    const target = await route(buyer);
    const client = await writers[target.shard].connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await localFence(client, target);
      const result = key ? await client.query(orderSelect + ' WHERE o.idempotency_key=$1 AND o.user_id=$2', [key, buyer]) :
        await client.query(orderSelect + ' WHERE o.user_id=$1 ORDER BY o.created_at DESC,o.id DESC LIMIT 100', [buyer]);
      await client.query('COMMIT');
      return result.rows;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async function catalog() {
    const registered = (await nodes()).filter(node=>!node.retired);
    if (!registered.length || registered.some(node => !node.active)) throw unavailable();
    const metadataVersion=registered[0].metadata_version;
    const observations = await Promise.all(registered.map(async node => {
      const { rows } = await catalogs[node.shard].query(`
        SELECT p.*, to_jsonb(i) AS identity, c.system_identifier::text AS observed_system,
          pg_is_in_recovery() AS recovering, statement_timestamp() AS observed_at
        FROM products p CROSS JOIN r4.identity i CROSS JOIN pg_control_system() c ORDER BY p.id
      `);
      if (!rows.length) throw unavailable();
      const { identity, observed_system, recovering, observed_at } = rows[0];
      assertIdentity({ ...identity, observed_system, recovering }, node.shard, node.system_id, node.incarnation);
      return { version: identity.metadata_version, at:observed_at,
        products: rows.map(({ identity, observed_system, recovering, observed_at, ...p }) => p) };
    }));
    const reference = observations[0];
    const metadata = ({ stock, initial_stock, updated_at, ...snapshot }) => JSON.stringify(snapshot);
    if (observations.some(o => o.version !== metadataVersion || o.products.length !== reference.products.length)) {
      throw unavailable();
    }
    const rows = reference.products.map((product, index) => {
      const copies = observations.map(o => o.products[index]);
      if (copies.some(copy => metadata(copy) !== metadata(product))) throw unavailable();
      return { ...product, stock: copies.reduce((sum, row) => sum + row.stock, 0),
        initial_stock: copies.reduce((sum, row) => sum + row.initial_stock, 0) };
    });
    const sampleTimes=observations.map(o=>o.at.getTime());
    return { source: 'buyer-escrow', epoch: reference.version, observationSpreadMs:Math.max(...sampleTimes)-Math.min(...sampleTimes), rows };
  }

  function metrics() {
    return Object.fromEntries(writerNames.map(name => [name, { ...counters[name],
      pool: { total: writers[name].totalCount, idle: writers[name].idleCount, waiting: writers[name].waitingCount },
      catalogPool: { total: catalogs[name].totalCount, waiting: catalogs[name].waitingCount },
    }]));
  }

  return { initialize, checkout: purchase, orders, readCatalog: catalog, metrics,
    readiness: async () => { try { await initialize(); return true; } catch { return false; } },
    audit: () => auditEscrow(registry, writers),
    transfer: (input,checkpoint,interrupt) => transferRights(registry,writers,identity,input,checkpoint,interrupt),
    move: (input,afterFence) => moveBucket(registry,writers,identity,input,afterFence),
    retire: shard => retireShard(registry,writers,identity,shard),
    fenceBackupCut: shard => fenceBackupCut(registry,writers,identity,shard),
    activateRestoredCut: cut => activateRestoredCut(registry,writers,identity,cut),
    probeFence: target => inTransaction(writers[target.shard],client=>localFence(client,target)),
    close: () => Promise.all([...Object.values(writers), ...Object.values(catalogs)].map(pool => pool.end())) };
}

module.exports = { createBuyerEscrow, bucketOf };
