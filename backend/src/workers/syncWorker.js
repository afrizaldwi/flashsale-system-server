'use strict';

const { pool, isTransientDbError } = require('../config/db');
const {
  redisClient,
  ensureRedisConnected,
  bumpMonitorSummaryVersion,
  KEY_RECONCILING,
  DEFAULT_SALE_TTL_SECONDS,
  stockKey,
  userBoughtKey,
  idemKey,
} = require('../config/redis');

const SYNC_INTERVAL_MS = parseInt(process.env.SYNC_INTERVAL_MS || '30000', 10);
const BATCH_SIZE = 100;

let isRunning = false;
let shuttingDown = false;
let intervalHandle = null;
let activeCyclePromise = null;

async function isReconcilingActive() {
  try {
    const redis = await ensureRedisConnected();
    return (await redis.get(KEY_RECONCILING)) === '1';
  } catch {
    return false;
  }
}

async function reclaimExpiredBatch() {
  if (await isReconcilingActive()) {
    console.log('[SyncWorker] Skipping reclamation batch while system:flashsale:reconciling is active.');
    return 0;
  }

  let client;
  const expiredOrders = [];

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const { rows } = await client.query(
      `SELECT id, idempotency_key, user_id, product_id, quantity
       FROM orders
       WHERE status = 'PENDING_PAYMENT'
         AND expires_at < NOW()
       ORDER BY expires_at ASC
       LIMIT 100
       FOR UPDATE SKIP LOCKED`
    );

    if (rows.length === 0) {
      await client.query('COMMIT');
      return 0;
    }

    for (const order of rows) {
      await client.query(
        `UPDATE orders
         SET status = 'EXPIRED', updated_at = NOW()
         WHERE id = $1`,
        [order.id]
      );

      await client.query(
        `UPDATE products
         SET stock = stock + $1, updated_at = NOW()
         WHERE id = $2`,
        [order.quantity, order.product_id]
      );

      expiredOrders.push(order);
    }

    await client.query('COMMIT');
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    if (isTransientDbError(err)) {
      console.warn('[SyncWorker] PostgreSQL unavailable during reclamation cycle:', err.code || err.message);
    } else {
      console.error('[SyncWorker] Reclamation transaction failed:', err.message);
    }
    return 0;
  } finally {
    if (client) {
      client.release();
    }
  }

  // Restore Redis stock and user quota only after PostgreSQL commits and when not reconciling.
  try {
    const redis = await ensureRedisConnected();
    if ((await redis.get(KEY_RECONCILING)) === '1') {
      console.log('[SyncWorker] Reconciling pause gate active after DB commit; deferring Redis sync to reconcile.js.');
      return expiredOrders.length;
    }

    const multi = redis.multi();

    for (const order of expiredOrders) {
      const uKey = userBoughtKey(order.product_id, order.user_id);
      multi.incrBy(stockKey(order.product_id), Number(order.quantity));
      multi.decrBy(uKey, Number(order.quantity));
      multi.expire(uKey, DEFAULT_SALE_TTL_SECONDS);
      multi.set(idemKey(order.idempotency_key), 'EXPIRED', { EX: DEFAULT_SALE_TTL_SECONDS });
    }

    await multi.exec();

    for (const order of expiredOrders) {
      const uKey = userBoughtKey(order.product_id, order.user_id);
      const currentVal = Number((await redis.get(uKey)) || 0);
      if (currentVal < 0) {
        await redis.set(uKey, '0', { EX: DEFAULT_SALE_TTL_SECONDS });
      }
    }

    await bumpMonitorSummaryVersion();
    console.log(`[SyncWorker] Reclaimed ${expiredOrders.length} expired order(s) back to PostgreSQL & Redis.`);
  } catch (redisErr) {
    console.error('[SyncWorker] Redis update failed after DB commit (run reconcile.js if needed):', redisErr.message);
  }

  return expiredOrders.length;
}

async function reclaimExpiredOrders() {
  if (isRunning || shuttingDown) {
    return 0;
  }
  isRunning = true;
  let totalReclaimed = 0;

  const run = async () => {
    while (!shuttingDown) {
      const reclaimed = await reclaimExpiredBatch();
      totalReclaimed += reclaimed;
      if (reclaimed < BATCH_SIZE) {
        break;
      }
    }
    return totalReclaimed;
  };

  activeCyclePromise = run();
  try {
    return await activeCyclePromise;
  } finally {
    activeCyclePromise = null;
    isRunning = false;
  }
}

async function shutdown(signal) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`[SyncWorker] Received ${signal}, shutting down...`);
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
  if (activeCyclePromise) {
    await Promise.race([
      activeCyclePromise,
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  }
  await redisClient.quit().catch(() => {});
  await pool.end().catch(() => {});
  process.exit(0);
}

async function startSyncWorker() {
  console.log(`[SyncWorker] Started stock reclamation loop (interval=${SYNC_INTERVAL_MS}ms)`);
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  await ensureRedisConnected().catch((err) => {
    console.warn('[SyncWorker] Initial Redis connect warning:', err.message);
  });

  await reclaimExpiredOrders();
  intervalHandle = setInterval(() => {
    reclaimExpiredOrders().catch((err) => {
      console.error('[SyncWorker] Cycle error:', err.message);
    });
  }, SYNC_INTERVAL_MS);
  if (typeof intervalHandle.unref === 'function') {
    intervalHandle.unref();
  }
}

if (require.main === module) {
  startSyncWorker();
}

module.exports = {
  reclaimExpiredBatch,
  reclaimExpiredOrders,
};
