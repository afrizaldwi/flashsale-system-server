'use strict';

const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { CheckoutError, normalize, orderSelect, uuid } = require('./checkout');
const { makePool } = require('../config/db');
const { roles, branchId, withSession, assertNode } = require('./shard-sessions');

const decisionLock = 417502;
const participantLock = 417503;
const recoveryLock = 417504;
const skuLock = 417505;
const visibleOrder = `EXISTS (SELECT 1 FROM fs_dist.claim claim WHERE claim.key=o.idempotency_key
  AND claim.decision='COMMIT' AND claim.finished_at IS NOT NULL)`;
const pending = () => new CheckoutError(503, 'CHECKOUT_IN_DOUBT');
const aborted = () => new CheckoutError(409, 'CHECKOUT_ABORTED');
const owner = id => id % 2 === 0 ? 'a' : 'b';
const validPhases = new Set(['before_prepare', 'after_first_prepare', 'before_decision', 'after_commit_decision', 'before_response']);
const one = async (session, query, values) => (await session.query(query, values)).rows[0];
const readClaim = (session, key) => one(session, 'SELECT * FROM fs_dist.claim WHERE key=$1', [key]);

function createShardedCheckout(orderPool) {
  const fixture = process.env.SHARD_FIXTURE_ID;
  const project = process.env.SHARD_FIXTURE_PROJECT;
  const recoveryMode = process.env.SHARD_RECOVERY || 'automatic';
  const faults = process.env.SHARD_FIXTURE_FAULTS === 'yes';
  if (!/^fs-write-[a-z0-9-]+-c$/.test(project || '') || !uuid.test(fixture || '') ||
      process.env.POSTGRES_HOST !== 'db-primary' || process.env.DATABASE_URL || process.env.POSTGRES_READ_HOSTS ||
      !['manual', 'automatic'].includes(recoveryMode) || (recoveryMode === 'manual' && !faults)) {
    throw new Error('Sharding requires the isolated write experiment configuration');
  }
  const nodePools = { a: makePool('db-shard-a', 5), b: makePool('db-shard-b', 5), coordinator: orderPool };
  const decisions = makePool('db-primary', 5);
  const election = makePool('db-primary', 1);
  const catalogOwners = { a: makePool('db-shard-a', 3), b: makePool('db-shard-b', 3) };
  const inScope = (pool, role, callback) => withSession(pool, async session => {
    await assertNode(session, fixture, role);
    return callback(session);
  });
  let recovering = false;
  let stopping = false;

  function withBranches(claim, callback, index = 0, sessions = {}) {
    if (index === claim.participants.length) return callback(sessions);
    const role = claim.participants[index];
    if (!roles.includes(role) || role in sessions) throw new Error('Invalid durable participant list');
    return inScope(nodePools[role], role, async session => {
      await session.lock(branchId(claim.key, role), participantLock);
      sessions[role] = session;
      return withBranches(claim, callback, index + 1, sessions);
    });
  }

  async function acquireFences(manager, claim) {
    const end = performance.now() + 1200;
    do {
      await manager.begin();
      try {
        await manager.query(`SELECT pg_advisory_xact_lock($2, id)
          FROM (SELECT id FROM unnest($1::int[]) AS id ORDER BY id) sorted`, [claim.product_ids, skuLock]);
        const result = await manager.query(`INSERT INTO fs_dist.sku_fence(product_id,key)
          SELECT unnest($1::int[]), $2 ON CONFLICT DO NOTHING`, [claim.product_ids, claim.key]);
        if (result.rowCount === claim.product_ids.length) {
          await manager.finish('COMMIT');
          return;
        }
      } finally {
        await manager.rollback();
      }
      await sleep(35);
    } while (performance.now() < end);
    throw pending();
  }

  async function choose(manager, claim, decision, rejection = null) {
    const result = await manager.query(`UPDATE fs_dist.claim SET decision=$2,status=$3,code=$4,decided_at=clock_timestamp()
      WHERE key=$1 AND decision IS NULL RETURNING *`, [claim.key, decision, rejection?.status, rejection?.message]);
    if (result.rowCount !== 1) throw new Error('Duplicate global decision attempt');
    return result.rows[0];
  }

  async function branchEvidence(session, claim, role) {
    return one(session, `SELECT
      (SELECT json_build_object('database',database,'owner',owner) FROM pg_prepared_xacts WHERE gid=$2) AS prepared,
      (SELECT request_hash FROM fs_dist.branch_marker WHERE key=$1) AS marker,
      current_database() AS database,current_user AS owner`, [claim.key, branchId(claim.key, role)]);
  }

  async function resolveBranch(session, claim, role) {
    const gid = branchId(claim.key, role);
    const evidence = await branchEvidence(session, claim, role);
    if (evidence.prepared && (evidence.prepared.owner !== evidence.owner ||
        evidence.prepared.database !== evidence.database || evidence.marker)) {
      throw new Error('Conflicting participant preparation');
    }
    if (claim.decision === 'ABORT' && evidence.marker) throw new Error('Committed branch with global abort');
    if (claim.decision === 'COMMIT' && !evidence.prepared && evidence.marker !== claim.request_hash) {
      throw new Error('Missing participant proof for global commit');
    }
    if (evidence.prepared) await session.query(`${claim.decision === 'COMMIT' ? 'COMMIT' : 'ROLLBACK'} PREPARED '${gid}'`);
    const result = await one(session, 'SELECT request_hash FROM fs_dist.branch_marker WHERE key=$1', [claim.key]);
    if ((result?.request_hash ?? null) !== (claim.decision === 'COMMIT' ? claim.request_hash : null)) {
      throw new Error('Participant outcome disagrees with durable decision');
    }
  }

  async function finishClaim(manager, claim, branches, hook) {
    for (const [index, role] of claim.participants.entries()) {
      await resolveBranch(branches[role], claim, role);
      if (!index && claim.decision === 'COMMIT') hook?.('after_commit_decision', claim.key);
    }
    await manager.begin();
    const { rows: [final] } = await manager.query(`UPDATE fs_dist.claim SET finished_at=clock_timestamp()
      WHERE key=$1 AND decision=$2 AND finished_at IS NULL RETURNING *`, [claim.key, claim.decision]);
    if (!final) throw new Error('Claim changed before completion');
    await manager.query('DELETE FROM fs_dist.sku_fence WHERE key=$1', [claim.key]);
    await manager.finish('COMMIT');
    return final;
  }

  async function stageInventory(session, claim, user, items) {
    const ids = items.map(item => item.product_id);
    const { rows: products } = await session.query(`SELECT p.id, p.price::text, p.stock, p.max_per_user,
      p.sale_start_at, p.sale_end_at FROM products p
      WHERE p.id=ANY($1::int[]) ORDER BY p.id FOR UPDATE`, [ids]);
    if (products.length !== items.length) throw new Error('Authoritative product membership is inconsistent');
    const { bought, now } = await one(session, `SELECT coalesce(jsonb_object_agg(product_id, quantity),'{}') AS bought,
      clock_timestamp() AS now FROM fs_dist.user_product_quota WHERE user_id=$1 AND product_id=ANY($2::int[])`, [user, ids]);
    const lines = [];
    for (const [index, product] of products.entries()) {
      const item = items[index];
      if (product.id !== item.product_id) throw new Error('Unexpected authoritative stock row');
      if (now < product.sale_start_at || now >= product.sale_end_at) throw new CheckoutError(409, 'SALE_CLOSED');
      if (item.quantity > product.stock) throw new CheckoutError(409, 'SOLD_OUT');
      if ((bought[product.id] || 0) + item.quantity > product.max_per_user) throw new CheckoutError(409, 'USER_LIMIT');
      lines.push({ ...item, unit_price: product.price });
    }
    const quantities = items.map(item => item.quantity);
    const updated = await session.query(`WITH cart AS (SELECT * FROM unnest($2::int[], $3::int[]) AS i(id,qty)),
      added AS (INSERT INTO fs_dist.user_product_quota (user_id,product_id,quantity)
        SELECT $1,id,qty FROM cart ON CONFLICT(user_id,product_id) DO UPDATE
        SET quantity=fs_dist.user_product_quota.quantity + excluded.quantity RETURNING product_id)
      UPDATE products p SET stock=p.stock-cart.qty,updated_at=now() FROM cart JOIN added ON added.product_id=cart.id
      WHERE p.id=cart.id`, [user, ids, quantities]);
    if (updated.rowCount !== items.length) throw new Error('Incomplete inventory mutation');
    await stageMarker(session, claim, lines);
    return lines;
  }

  function stageMarker(session, claim, lines) {
    return session.query('INSERT INTO fs_dist.branch_marker(key,request_hash,lines) VALUES($1,$2,$3::jsonb)',
      [claim.key, claim.request_hash, JSON.stringify(lines)]);
  }

  async function stageOrder(session, claim, user, address, payment, lines) {
    const result = await session.query(`WITH cart AS (
        SELECT * FROM jsonb_to_recordset($6::jsonb) AS i(product_id int, quantity int, unit_price numeric)),
      header AS (INSERT INTO orders(user_id,idempotency_key,request_hash,delivery_address,payment_method,total_amount)
        SELECT $1,$2,$3,$4,$5,SUM(quantity * unit_price) FROM cart RETURNING id)
      INSERT INTO order_items(order_id,product_id,quantity,unit_price)
      SELECT header.id,cart.product_id,cart.quantity,cart.unit_price FROM header CROSS JOIN cart`,
    [user, claim.key, claim.request_hash, address, payment, JSON.stringify(lines)]);
    if (result.rowCount !== lines.length) throw new Error('Incomplete order staging');
    await stageMarker(session, claim, lines);
  }

  async function settle(manager, initial, payload, hook, mark) {
    return withBranches(initial, async branches => {
      let claim = await readClaim(manager, initial.key);
      if (!claim || claim.request_hash !== initial.request_hash || claim.finished_at) throw new Error('Invalid pinned claim');
      if (!claim.decision && payload) {
        try {
          const coordinator = branches.coordinator;
          await coordinator.begin();
          const buyer = await one(coordinator, 'SELECT default_address FROM users WHERE id=$1', [payload.user_id]);
          if (!buyer) throw new CheckoutError(400, 'INVALID_USER');
          const lines = [];
          for (const role of claim.participants.filter(role => role !== 'coordinator')) {
            await branches[role].begin();
            lines.push(...await stageInventory(branches[role], claim, payload.user_id,
              payload.items.filter(item => owner(item.product_id) === role)));
          }
          lines.sort((left, right) => left.product_id - right.product_id);
          if (lines.length !== payload.items.length) throw new Error('Missing authoritative order lines');
          await stageOrder(coordinator, claim, payload.user_id, buyer.default_address, payload.payment_method, lines);
          mark?.('validateAndStage');
          hook?.('before_prepare', claim.key);
          for (const [index, role] of claim.participants.entries()) {
            await branches[role].finish(`PREPARE TRANSACTION '${branchId(claim.key, role)}'`);
            if (!index) hook?.('after_first_prepare', claim.key);
          }
          mark?.('prepare');
        } catch (error) {
          // Open branch transactions cannot prepare after this callback has rolled them back.
          await Promise.allSettled(Object.values(branches).map(branch => branch.rollback()));
          const reason = error instanceof CheckoutError && error.status < 500 ? error : aborted();
          claim = await choose(manager, claim, 'ABORT', reason);
        }
        if (!claim.decision) {
          hook?.('before_decision', claim.key);
          claim = await choose(manager, claim, 'COMMIT');
        }
      } else if (!claim.decision) {
        claim = await choose(manager, claim, 'ABORT', aborted());
      }
      mark?.('decide');
      const final = await finishClaim(manager, claim, branches, hook);
      mark?.('finish');
      return final;
    });
  }

  async function checkout(rawKey, body, phase, mark) {
    const payload = normalize(rawKey, body);
    const key = rawKey.toLowerCase();
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const hook = faults && validPhases.has(phase) ? (name, id) => {
      if (name !== phase) return;
      require('node:fs').writeSync(1, JSON.stringify({ event: 'shard_fixture_crash', phase, key: id }) + '\n');
      process.exit(77); // Deliberately bypass the server shutdown and transaction cleanup paths.
    } : null;
    try {
      return await inScope(decisions, 'coordinator', async manager => {
        await manager.lock(key, decisionLock);
        let claim = await readClaim(manager, key);
        const duplicate = !!claim;
        if (claim && claim.request_hash !== hash) throw new CheckoutError(409, 'IDEMPOTENCY_CONFLICT');
        if (!claim) {
          const ids = payload.items.map(item => item.product_id);
          const { rows: mapping } = await manager.query(`SELECT product_id,role FROM fs_dist.product_owner
            WHERE product_id=ANY($1::int[]) ORDER BY product_id`, [ids]);
          if (mapping.length !== ids.length) throw new CheckoutError(400, 'INVALID_PRODUCT');
          if (mapping.some(row => row.role !== owner(row.product_id))) throw new Error('Mismatched shard ownership');
          const nodes = [...new Set(mapping.map(row => row.role))].sort();
          nodes.push('coordinator');
          claim = await one(manager, `INSERT INTO fs_dist.claim(key,request_hash,product_ids,participants)
            VALUES($1,$2,$3,$4) RETURNING *`, [key, hash, ids, nodes]);
          mark?.('claim');
          try {
            await acquireFences(manager, claim);
          } catch (error) {
            if (error instanceof CheckoutError) await settle(manager, claim);
            throw error;
          }
          mark?.('fence');
        }
        if (!claim.finished_at) claim = await settle(manager, claim, duplicate ? null : payload, hook, mark);
        if (claim.decision === 'ABORT') throw new CheckoutError(claim.status, claim.code);
        const order = await one(manager, `${orderSelect} WHERE o.idempotency_key=$1 AND ${visibleOrder}`, [key]);
        if (!order || order.items?.length !== claim.product_ids.length) throw new Error('Completed checkout receipt unavailable');
        hook?.('before_response', key);
        return { duplicate, order };
      });
    } catch (error) {
      if (error instanceof CheckoutError) throw error;
      console.error(JSON.stringify({ event: 'shard_checkout_deferred', code: error.code || error.name }));
      throw pending();
    }
  }

  async function recover() {
    if (recovering || stopping) return;
    recovering = true;
    try {
      await inScope(election, 'coordinator', async leader => {
        if (!await leader.lock('recovery', recoveryLock, true)) return;
        const { rows } = await leader.query(`SELECT key FROM fs_dist.claim WHERE finished_at IS NULL
          AND created_at < clock_timestamp() - interval '1 second' ORDER BY created_at LIMIT 16`);
        for (const { key } of rows) {
          try {
            await inScope(decisions, 'coordinator', async manager => {
              if (!await manager.lock(key, decisionLock, true)) return;
              const claim = await readClaim(manager, key);
              if (!claim?.finished_at && claim) {
                const final = await settle(manager, claim);
                console.log(JSON.stringify({ event: 'shard_recovered', key, decision: final.decision }));
              }
            });
          } catch (error) {
            console.error(JSON.stringify({ event: 'shard_recovery_deferred', key, code: error.code || error.name }));
          }
        }
      });
    } catch (error) {
      console.error(JSON.stringify({ event: 'shard_recovery_unavailable', code: error.code || error.name }));
    } finally {
      recovering = false;
    }
  }

  const timer = recoveryMode === 'automatic' ? setInterval(() => { void recover(); }, 1500).unref() : null;
  function close() {
    stopping = true;
    clearInterval(timer);
    return Promise.all([decisions, election, nodePools.a, nodePools.b, catalogOwners.a, catalogOwners.b].map(pool => pool.end()));
  }

  async function readCatalog() {
    const result = await Promise.all(['a','b'].map(role => inScope(catalogOwners[role], role, session =>
      session.query('SELECT * FROM products ORDER BY id'))));
    const rows = result.flatMap(node => node.rows).sort((a, b) => a.id - b.id);
    if (rows.length !== 8 || rows.some((row, index) => row.id !== index + 1)) throw new Error('Incomplete shard catalog membership');
    return { source: 'write-shards', rows };
  }

  async function readiness() {
    try {
      await Promise.all(roles.map(role => inScope(nodePools[role], role, async () => {})));
      return true;
    } catch { return false; }
  }

  return { checkout, visibleOrder, readCatalog, close, readiness, nodePools, fixture };
}

module.exports = { createShardedCheckout, owner };
