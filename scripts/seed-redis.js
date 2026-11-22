'use strict';

const fs = require('fs');
const path = require('path');

function resolveBackendModule(relPath) {
  const localPath = path.join(__dirname, '..', 'backend', relPath);
  if (fs.existsSync(localPath)) {
    if (!process.env.REDIS_URL) {
      process.env.REDIS_URL = 'redis://127.0.0.1:6379';
    }
    if (!process.env.POSTGRES_HOST) process.env.POSTGRES_HOST = '127.0.0.1';
    if (!process.env.POSTGRES_PORT) process.env.POSTGRES_PORT = '5434';
    return require(localPath);
  }
  const containerPath = path.join('/app', relPath);
  return require(containerPath);
}

const { pool } = resolveBackendModule('src/config/db.js');
const {
  ensureRedisConnected,
  bumpMonitorSummaryVersion,
  KEY_CATALOG_CACHE,
  KEY_RECONCILING,
  DEFAULT_SALE_TTL_SECONDS,
  stockKey,
  idemKey,
  idemOwnerKey,
  userBoughtKey,
} = resolveBackendModule('src/config/redis.js');

async function scanKeysByPattern(redis, pattern) {
  const keys = [];
  for await (const key of redis.scanIterator({ MATCH: pattern, COUNT: 200 })) {
    keys.push(key);
  }
  return keys;
}

async function seedRedis() {
  const redis = await ensureRedisConnected();
  const client = await pool.connect();

  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const { rows: products } = await client.query(
      `SELECT id, sku, name, description, price, image_path, initial_stock, stock, max_per_user, sale_start_at, sale_end_at
       FROM products
       ORDER BY id ASC`
    );

    const { rows: orders } = await client.query(
      `SELECT idempotency_key, user_id, product_id, quantity, status
       FROM orders`
    );
    await client.query('COMMIT');

    if (products.length === 0) {
      console.warn('[seed-redis] No products found in PostgreSQL.');
      return;
    }

    const activeByProduct = new Map();
    const userBoughtTotals = new Map();
    const validIdemKeys = new Set();
    const validIdemOwnerKeys = new Set();

    for (const ord of orders) {
      validIdemKeys.add(idemKey(ord.idempotency_key));
      validIdemOwnerKeys.add(idemOwnerKey(ord.idempotency_key));
      if (ord.status === 'PENDING_PAYMENT' || ord.status === 'CONFIRMED') {
        activeByProduct.set(
          ord.product_id,
          (activeByProduct.get(ord.product_id) || 0) + Number(ord.quantity)
        );
        const uKey = userBoughtKey(ord.product_id, ord.user_id);
        userBoughtTotals.set(uKey, (userBoughtTotals.get(uKey) || 0) + Number(ord.quantity));
      }
    }

    const [existingUserBought, existingIdem, existingIdemOwner] = await Promise.all([
      scanKeysByPattern(redis, 'user_bought:*'),
      scanKeysByPattern(redis, 'idem:*'),
      scanKeysByPattern(redis, 'idem_owner:*'),
    ]);

    const catalog = products.map((row) => {
      const trueStock = Math.max(
        0,
        Number(row.initial_stock) - (activeByProduct.get(row.id) || 0)
      );
      return {
        ...row,
        price: Number(row.price),
        initial_stock: Number(row.initial_stock),
        stock: trueStock,
        max_per_user: Number(row.max_per_user),
      };
    });

    const multi = redis.multi();

    for (const k of existingUserBought) {
      if (!userBoughtTotals.has(k)) multi.del(k);
    }
    for (const k of existingIdem) {
      if (!validIdemKeys.has(k)) multi.del(k);
    }
    for (const k of existingIdemOwner) {
      if (!validIdemOwnerKeys.has(k)) multi.del(k);
    }

    for (const product of catalog) {
      multi.set(stockKey(product.id), String(product.stock));
    }

    for (const [uKey, qty] of userBoughtTotals.entries()) {
      multi.set(uKey, String(qty), { EX: DEFAULT_SALE_TTL_SECONDS });
    }

    for (const ord of orders) {
      multi.set(idemKey(ord.idempotency_key), ord.status, { EX: DEFAULT_SALE_TTL_SECONDS });
      multi.set(idemOwnerKey(ord.idempotency_key), String(ord.user_id).trim(), {
        EX: DEFAULT_SALE_TTL_SECONDS,
      });
    }

    multi.set(KEY_CATALOG_CACHE, JSON.stringify(catalog), { EX: 30 });
    multi.del(KEY_RECONCILING);

    await multi.exec();
    await bumpMonitorSummaryVersion();

    console.log('[seed-redis] Synchronized products, user_bought quotas, and stock into Redis:');
    for (const product of catalog) {
      console.log(`  - ${product.sku} (id=${product.id}): stock=${product.stock}, max_per_user=${product.max_per_user}`);
    }
  } finally {
    client.release();
  }
}

seedRedis()
  .then(async () => {
    const { redisClient } = resolveBackendModule('src/config/redis.js');
    await redisClient.quit().catch(() => {});
    await pool.end().catch(() => {});
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('[seed-redis] FAILED:', err);
    await pool.end().catch(() => {});
    process.exit(1);
  });
