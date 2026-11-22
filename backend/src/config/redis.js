'use strict';

const fs = require('fs');
const path = require('path');
const { createClient } = require('redis');

const REDIS_URL = process.env.REDIS_URL || 'redis://redis:6379';
const REDIS_PASSWORD = process.env.REDIS_PASSWORD || '';
const LUA_SCRIPT_PATH = path.join(__dirname, '..', 'lua', 'reserve_stock.lua');
const RESERVE_STOCK_LUA = fs.readFileSync(LUA_SCRIPT_PATH, 'utf8');

const KEY_RECONCILING = 'system:flashsale:reconciling';
const KEY_CATALOG_CACHE = 'catalog:products';
const KEY_MONITOR_VERSION = 'monitor:summary:version';
const DEFAULT_SALE_TTL_SECONDS = 90000;

const clientOptions = {
  url: REDIS_URL,
  socket: {
    connectTimeout: 2000,
    reconnectStrategy(retries) {
      return Math.min(retries * 100, 2000);
    },
  },
};

if (REDIS_PASSWORD && !/^redis:\/\/[^/]*:[^/]*@/i.test(REDIS_URL)) {
  clientOptions.password = REDIS_PASSWORD;
}

const redisClient = createClient(clientOptions);

redisClient.on('error', (err) => {
  console.error('[Redis] Client error:', err.message);
});

redisClient.on('ready', () => {
  console.log('[Redis] Connected and ready');
});

let connectPromise = null;

async function ensureRedisConnected() {
  if (redisClient.isReady) {
    return redisClient;
  }
  if (!connectPromise) {
    connectPromise = redisClient
      .connect()
      .catch((err) => {
        connectPromise = null;
        throw err;
      });
  }
  await connectPromise;
  return redisClient;
}

function normalizeIdempotencyKey(idempotencyKey) {
  return String(idempotencyKey || '').trim().toLowerCase();
}

function stockKey(productId) {
  return `stock:product:${productId}`;
}

function idemKey(idempotencyKey) {
  return `idem:${normalizeIdempotencyKey(idempotencyKey)}`;
}

function idemOwnerKey(idempotencyKey) {
  return `idem_owner:${normalizeIdempotencyKey(idempotencyKey)}`;
}

function userBoughtKey(productId, userId) {
  return `user_bought:${productId}:${String(userId || '').trim()}`;
}

async function bumpMonitorSummaryVersion() {
  try {
    const client = await ensureRedisConnected();
    await client.incr(KEY_MONITOR_VERSION);
  } catch {
    // Non-fatal telemetry version bump
  }
}

// Returns remaining stock >= 0, or -1 (sold out), -2 (duplicate), -3 (reconciling), -4 (user limit).
async function reserveStockAtomic({
  productId,
  userId,
  idempotencyKey,
  quantity,
  maxPerUser,
  idemTtlSeconds = DEFAULT_SALE_TTL_SECONDS,
}) {
  const client = await ensureRedisConnected();
  const normKey = normalizeIdempotencyKey(idempotencyKey);
  const cleanUser = String(userId || '').trim();
  const ttl = Math.max(3600, Number(idemTtlSeconds) || DEFAULT_SALE_TTL_SECONDS);

  const result = await client.eval(RESERVE_STOCK_LUA, {
    keys: [
      KEY_RECONCILING,
      idemKey(normKey),
      userBoughtKey(productId, cleanUser),
      stockKey(productId),
      idemOwnerKey(normKey),
    ],
    arguments: [
      String(quantity),
      String(maxPerUser),
      String(ttl),
      cleanUser,
    ],
  });
  return Number(result);
}

// Compensate Redis keys if RabbitMQ publish fails or orderWorker dead-letters a poison message.
async function rollbackRedisReservation({
  productId,
  userId,
  idempotencyKey,
  quantity,
  keepFailedStatus = false,
  idemTtlSeconds = DEFAULT_SALE_TTL_SECONDS,
}) {
  const client = await ensureRedisConnected();
  const normKey = normalizeIdempotencyKey(idempotencyKey);
  const uKey = userBoughtKey(productId, userId);
  const ttl = Math.max(3600, Number(idemTtlSeconds) || DEFAULT_SALE_TTL_SECONDS);
  const multi = client.multi();

  multi.incrBy(stockKey(productId), Number(quantity));
  multi.decrBy(uKey, Number(quantity));
  multi.expire(uKey, ttl);
  if (keepFailedStatus) {
    multi.set(idemKey(normKey), 'FAILED', { EX: ttl });
  } else {
    multi.del(idemKey(normKey));
    multi.del(idemOwnerKey(normKey));
  }
  await multi.exec();

  const currentBought = Number((await client.get(uKey)) || 0);
  if (currentBought < 0) {
    await client.set(uKey, '0', { EX: ttl });
  }
}

module.exports = {
  redisClient,
  ensureRedisConnected,
  reserveStockAtomic,
  rollbackRedisReservation,
  bumpMonitorSummaryVersion,
  normalizeIdempotencyKey,
  KEY_RECONCILING,
  KEY_CATALOG_CACHE,
  KEY_MONITOR_VERSION,
  DEFAULT_SALE_TTL_SECONDS,
  stockKey,
  idemKey,
  idemOwnerKey,
  userBoughtKey,
};
