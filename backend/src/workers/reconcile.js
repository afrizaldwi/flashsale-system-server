'use strict';

const { pool } = require('../config/db');
const {
  ensureRedisConnected,
  bumpMonitorSummaryVersion,
  KEY_RECONCILING,
  KEY_CATALOG_CACHE,
  DEFAULT_SALE_TTL_SECONDS,
  stockKey,
  idemKey,
  idemOwnerKey,
  userBoughtKey,
} = require('../config/redis');

async function scanKeysByPattern(redis, pattern) {
  const keys = [];
  for await (const key of redis.scanIterator({ MATCH: pattern, COUNT: 200 })) {
    keys.push(key);
  }
  return keys;
}

async function reconcile() {
  const startMs = Date.now();
  const redis = await ensureRedisConnected();
  let client;
  let reconcileSucceeded = false;

  console.log('[Reconcile] Enabling fail-closed checkout pause gate...');
  await redis.set(KEY_RECONCILING, '1', { EX: 180 });

  const renewTimer = setInterval(() => {
    redis.set(KEY_RECONCILING, '1', { EX: 180 }).catch(() => {});
  }, 30000);
  if (typeof renewTimer.unref === 'function') {
    renewTimer.unref();
  }

  try {
    client = await pool.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');

    console.log('[Reconcile] Computing authoritative product stocks from PostgreSQL...');
    const { rows: stockSummary } = await client.query(`
      SELECT
        p.id AS product_id,
        p.sku,
        p.initial_stock,
        p.stock AS recorded_stock,
        COALESCE(SUM(o.quantity) FILTER (WHERE o.status IN ('PENDING_PAYMENT', 'CONFIRMED')), 0)::int AS active_qty,
        (p.initial_stock - COALESCE(SUM(o.quantity) FILTER (WHERE o.status IN ('PENDING_PAYMENT', 'CONFIRMED')), 0)::int) AS true_stock
      FROM products p
      LEFT JOIN orders o ON o.product_id = p.id
      GROUP BY p.id, p.sku, p.initial_stock, p.stock
      ORDER BY p.id ASC
    `);

    for (const row of stockSummary) {
      if (row.true_stock < 0) {
        throw new Error(`CRITICAL INVARIANT VIOLATION: product ${row.sku} has true_stock=${row.true_stock}`);
      }
      if (Number(row.recorded_stock) !== Number(row.true_stock)) {
        console.log(
          `[Reconcile] Fixing products.stock for ${row.sku}: ${row.recorded_stock} -> ${row.true_stock}`
        );
        await client.query(
          'UPDATE products SET stock = $1, updated_at = NOW() WHERE id = $2',
          [row.true_stock, row.product_id]
        );
      }
    }

    const { rows: allProducts } = await client.query(
      `SELECT id, sku, name, description, price, image_path, initial_stock, stock, max_per_user, sale_start_at, sale_end_at
       FROM products
       ORDER BY id ASC`
    );

    const { rows: allOrders } = await client.query(
      `SELECT idempotency_key, user_id, product_id, quantity, status
       FROM orders`
    );

    await client.query('COMMIT');

    const userBoughtTotals = new Map();
    const validIdemKeys = new Set();
    const validIdemOwnerKeys = new Set();

    for (const ord of allOrders) {
      const iKey = idemKey(ord.idempotency_key);
      const oKey = idemOwnerKey(ord.idempotency_key);
      validIdemKeys.add(iKey);
      validIdemOwnerKeys.add(oKey);
      if (ord.status === 'PENDING_PAYMENT' || ord.status === 'CONFIRMED') {
        const mapKey = userBoughtKey(ord.product_id, ord.user_id);
        userBoughtTotals.set(mapKey, (userBoughtTotals.get(mapKey) || 0) + Number(ord.quantity));
      }
    }

    console.log('[Reconcile] Scanning stale user_bought and orphaned idem keys for atomic rewrite...');
    const [existingUserBoughtKeys, existingIdemKeys, existingIdemOwnerKeys] = await Promise.all([
      scanKeysByPattern(redis, 'user_bought:*'),
      scanKeysByPattern(redis, 'idem:*'),
      scanKeysByPattern(redis, 'idem_owner:*'),
    ]);

    const multi = redis.multi();

    for (const staleKey of existingUserBoughtKeys) {
      if (!userBoughtTotals.has(staleKey)) {
        multi.del(staleKey);
      }
    }

    for (const oldIdem of existingIdemKeys) {
      if (!validIdemKeys.has(oldIdem)) {
        multi.del(oldIdem);
      }
    }

    for (const oldOwner of existingIdemOwnerKeys) {
      if (!validIdemOwnerKeys.has(oldOwner)) {
        multi.del(oldOwner);
      }
    }

    for (const row of stockSummary) {
      multi.set(stockKey(row.product_id), String(row.true_stock));
    }

    for (const ord of allOrders) {
      multi.set(idemKey(ord.idempotency_key), ord.status, { EX: DEFAULT_SALE_TTL_SECONDS });
      multi.set(idemOwnerKey(ord.idempotency_key), String(ord.user_id).trim(), {
        EX: DEFAULT_SALE_TTL_SECONDS,
      });
    }

    for (const [k, qty] of userBoughtTotals.entries()) {
      multi.set(k, String(qty), { EX: DEFAULT_SALE_TTL_SECONDS });
    }

    const catalogPayload = allProducts.map((p) => ({
      ...p,
      price: Number(p.price),
      initial_stock: Number(p.initial_stock),
      stock: Number(p.stock),
      max_per_user: Number(p.max_per_user),
    }));
    multi.set(KEY_CATALOG_CACHE, JSON.stringify(catalogPayload), { EX: 30 });

    await multi.exec();
    await bumpMonitorSummaryVersion();
    reconcileSucceeded = true;

    console.log('[Reconcile] Summary:');
    for (const row of stockSummary) {
      console.log(
        `  - ${row.sku} (id=${row.product_id}): initial=${row.initial_stock}, active_orders=${row.active_qty}, true_stock=${row.true_stock}`
      );
    }
    console.log(`[Reconcile] Synced ${allOrders.length} orders and ${userBoughtTotals.size} user_bought counters.`);
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    await redis.set(KEY_RECONCILING, '1', { EX: 3600 }).catch(() => {});
    console.error('[Reconcile] Keeping checkout pause gate CLOSED (EX 3600s) due to error:', err.message);
    throw err;
  } finally {
    clearInterval(renewTimer);
    if (client) {
      client.release();
    }
    if (reconcileSucceeded) {
      console.log('[Reconcile] Releasing checkout pause gate...');
      await redis.del(KEY_RECONCILING).catch((delErr) => {
        console.error('[Reconcile] Failed removing pause flag:', delErr.message);
      });
    }
    await redis.quit().catch(() => {});
    await pool.end().catch(() => {});
  }

  console.log(`[Reconcile] Completed in ${Date.now() - startMs}ms`);
}

if (require.main === module) {
  reconcile()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Reconcile] FAILED:', err);
      process.exit(1);
    });
}

module.exports = {
  reconcile,
};
