'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { Pool } = require('pg');
const { createClient } = require('redis');
const { databaseFailureKind, isTransientDbError } = require('../config/db');
const { CheckoutError, normalize } = require('./checkout');

const DEFAULT_CATALOG_SUPPLY = { 1: 200, 2: 50, 3: 300, 4: 120, 5: 90, 6: 40, 7: 80, 8: 60 };

const multisiteOrderSelect = `
  SELECT o.id, o.receipt_id, o.user_id, u.name AS user_name, o.idempotency_key, o.delivery_address,
         o.payment_method, o.payment_simulation, o.total_amount, o.status, o.expires_at, o.created_at,
         (SELECT json_agg(json_build_object('product_id', i.product_id, 'name', p.name,
           'quantity', i.quantity, 'unit_price', i.unit_price::text) ORDER BY i.product_id)
          FROM order_items i JOIN products p ON p.id = i.product_id
          WHERE i.order_id = o.id) AS items
  FROM orders o JOIN users u ON u.id = o.user_id`;

class StaleShardEpochError extends Error {
  constructor(reason) {
    super(reason || 'STALE_SHARD_EPOCH');
  }
}

function isBucketActive(entry) {
  if (!Array.isArray(entry)) return false;
  return entry[2] === 1 || entry[2] === 'active' || entry[2] === true;
}

function isConnectionDrop(error) {
  if (!error) return false;
  const msg = String(error.message || '');
  return (
    ['57P01', '57P02', '57P03', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', '08006', '08003'].includes(error.code) ||
    msg.includes('Connection terminated unexpectedly') ||
    msg.includes('server closed the connection unexpectedly')
  );
}

function isCommitDoubt(error) {
  if (!error) return false;
  if (isConnectionDrop(error) || isTransientDbError(error)) return true;
  return ['57014', '57000', '58000', '58030'].includes(error.code);
}

function createMultisiteRouter() {
  const site = process.env.TEDUH_SITE || 'site-j';
  const manifestPath = process.env.TEDUH_MANIFEST_PATH || '/runtime/topology-manifest.json';
  const siteShort = site === 'site-j' ? 'j' : 's';
  const catalogCacheUrl = process.env.CATALOG_CACHE_REDIS_URL || '';

  // TTL cache katalog produk di Redis.
  // Mode normal  : 500ms (default) — data relatif fresh, cocok untuk traffic rendah.
  // Mode flash sale: set CATALOG_CACHE_TTL_MS=3000 lewat env → kurangi drastis hit DB
  //                  saat ribuan user buka halaman produk bersamaan.
  // Min 50ms (cegah hammering), Max 30000ms (30 detik, data tidak boleh terlalu stale).
  const rawTtl = Number(process.env.CATALOG_CACHE_TTL_MS || 500);
  const catalogCacheTtlMs = Math.min(30000, Math.max(50, rawTtl));
  if (rawTtl > 30000 || rawTtl < 50) {
    console.warn(`[multisite] CATALOG_CACHE_TTL_MS=${rawTtl} di luar rentang 50-30000, digunakan ${catalogCacheTtlMs}ms`);
  }

  // Batas waktu pembayaran order PENDING (default 300 detik = 5 menit).
  const paymentTimeoutSeconds = Math.max(5, Number(process.env.PAYMENT_TIMEOUT_SECONDS || 300));
  let expiryTimer = null;

  let manifest = null;
  let lastCheckedAt = 0;
  let lastMtimeMs = 0;
  let invalidateSeq = 0;
  let inflightCatalog = null;
  let cacheClient = null;
  let cacheRetryAfter = 0;
  const writerPools = new Map();
  const keyPools = new Map();
  const catalogPools = new Map();

  if (catalogCacheUrl) {
    cacheClient = createClient({
      url: catalogCacheUrl,
      disableOfflineQueue: true,
      socket: {
        connectTimeout: 400,
        reconnectStrategy: (retries) => Math.min(2000, 150 + retries * 150),
      },
    });
    cacheClient.on('error', (err) => {
      cacheRetryAfter = Date.now() + 2000;
      console.error(`Site catalog cache (${site}) error:`, err.code || err.message);
    });
  }

  function catalogCacheKey(m) {
    const ver = m.productMetadataVersion || m.generation || 1;
    return `teduh:catalog:${site}:v${ver}`;
  }

  function makePool(host, max, appName) {
    const pool = new Pool({
      host,
      port: Number(process.env.POSTGRES_PORT || 5432),
      database: process.env.POSTGRES_DB || 'flashsale_db',
      user: process.env.POSTGRES_USER || 'postgres',
      password: process.env.POSTGRES_PASSWORD,
      application_name: appName,
      max,
      connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS || 4500),
      idleTimeoutMillis: 15000,
      statement_timeout: Number(process.env.PG_STATEMENT_TIMEOUT_MS || 5000),
      options: '-c lock_timeout=3000',
    });
    pool.on('error', (err) => console.error(`Multisite PG pool (${host}/${appName}) error:`, err.code || err.name || err.message));
    return pool;
  }

  function reconcilePools(nextManifest) {
    const activeShards = new Set(
      Object.values(nextManifest.shards || {})
        .filter((s) => s.state === 'active' || s.state === 'draining')
        .map((s) => s.id),
    );
    const writerMax = Number(process.env.MULTISITE_WRITER_POOL_MAX || 6);
    const keyMax = Number(process.env.MULTISITE_KEY_POOL_MAX || 4);
    const catalogMax = Number(process.env.MULTISITE_CATALOG_POOL_MAX || 4);

    for (const shardId of activeShards) {
      const host = `pool-${shardId}-${siteShort}`;
      if (!writerPools.has(shardId)) writerPools.set(shardId, makePool(host, writerMax, 'teduh-writer'));
      if (!keyPools.has(shardId)) keyPools.set(shardId, makePool(host, keyMax, 'teduh-writer'));
      if (!catalogPools.has(shardId)) catalogPools.set(shardId, makePool(host, catalogMax, 'teduh-catalog'));
    }
    for (const [shardId, pool] of writerPools.entries()) {
      if (!activeShards.has(shardId)) {
        writerPools.delete(shardId);
        pool.end().catch(() => {});
      }
    }
    for (const [shardId, pool] of keyPools.entries()) {
      if (!activeShards.has(shardId)) {
        keyPools.delete(shardId);
        pool.end().catch(() => {});
      }
    }
    for (const [shardId, pool] of catalogPools.entries()) {
      if (!activeShards.has(shardId)) {
        catalogPools.delete(shardId);
        pool.end().catch(() => {});
      }
    }
  }

  function loadManifest(force = false) {
    const now = Date.now();
    if (!force && manifest && now - lastCheckedAt < 250) return manifest;
    try {
      const st = fs.statSync(manifestPath);
      lastCheckedAt = now;
      if (!force && manifest && st.mtimeMs === lastMtimeMs) return manifest;
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (!manifest || parsed.generation !== manifest.generation) {
        reconcilePools(parsed);
      }
      manifest = parsed;
      lastMtimeMs = st.mtimeMs;
      return manifest;
    } catch (error) {
      if (manifest) return manifest;
      throw error;
    }
  }

  function bucketCountOf(m) {
    return Number(m?.bucketCount || 4096);
  }

  function buyerBucketOf(buyerId, m = loadManifest()) {
    const n = Number(buyerId);
    if (!Number.isSafeInteger(n) || n <= 0) throw new CheckoutError(400, 'INVALID_USER');
    return (n * 37) % bucketCountOf(m);
  }

  function keyBucketOf(rawUuid, m = loadManifest()) {
    const norm = String(rawUuid || '').trim().toLowerCase();
    const digest = createHash('sha256').update(norm).digest();
    return digest.readUInt32BE(0) % bucketCountOf(m);
  }

  function resolveBuyerRoute(buyerId, m = loadManifest()) {
    const bucket = buyerBucketOf(buyerId, m);
    const entry = m.buyerBuckets?.[bucket];
    if (!entry) throw new CheckoutError(503, 'SHARD_UNAVAILABLE');
    const [shardId, epoch, state] = entry;
    if (!isBucketActive(entry)) throw new CheckoutError(503, 'SHARD_MIGRATING');
    const shardMeta = m.shards?.[shardId];
    if (!shardMeta || shardMeta.state !== 'active') throw new CheckoutError(503, 'SHARD_UNAVAILABLE');
    const writer = keyPools.get(shardId) || writerPools.get(shardId);
    if (!writer) throw new CheckoutError(503, 'SHARD_UNAVAILABLE');
    return { bucket, shardId, epoch: Number(epoch), state, writer, meta: shardMeta };
  }

  function resolveKeyRoute(rawKey, m = loadManifest()) {
    const bucket = keyBucketOf(rawKey, m);
    const entry = m.keyBuckets?.[bucket];
    if (!entry) throw new CheckoutError(503, 'SHARD_UNAVAILABLE');
    const [shardId, epoch, state] = entry;
    if (!isBucketActive(entry)) throw new CheckoutError(503, 'SHARD_MIGRATING');
    const shardMeta = m.shards?.[shardId];
    if (!shardMeta || shardMeta.state !== 'active') throw new CheckoutError(503, 'SHARD_UNAVAILABLE');
    const writer = keyPools.get(shardId) || writerPools.get(shardId);
    if (!writer) throw new CheckoutError(503, 'SHARD_UNAVAILABLE');
    return { bucket, shardId, epoch: Number(epoch), state, writer, meta: shardMeta };
  }

  async function queryWithRetry(pool, sql, params = []) {
    try {
      return await pool.query(sql, params);
    } catch (error) {
      if (isConnectionDrop(error)) {
        return await pool.query(sql, params);
      }
      throw error;
    }
  }

  async function connectWithRetry(pool) {
    try {
      return await pool.connect();
    } catch (error) {
      if (isConnectionDrop(error)) {
        return await pool.connect();
      }
      throw error;
    }
  }

  async function initialize() {
    loadManifest(true);
    if (cacheClient) {
      await cacheClient.connect().catch((err) => {
        cacheRetryAfter = Date.now() + 2000;
        console.error(`Initial catalog cache connect failed (${site}):`, err.message);
      });
    }
    if (!expiryTimer) {
      expiryTimer = setInterval(() => {
        expireStaleOrders().catch(() => {});
      }, 10000);
      expiryTimer.unref();
    }
  }

  async function readiness() {
    try {
      const m = loadManifest();
      const active = Object.values(m.shards || {}).filter((s) => s.state === 'active');
      if (!active.length) return false;
      const checks = await Promise.allSettled(
        active.map(async (s) => {
          const p = writerPools.get(s.id);
          if (!p) return false;
          const { rows } = await queryWithRetry(p, 'SELECT NOT pg_is_in_recovery() AS writable');
          return Boolean(rows[0]?.writable);
        }),
      );
      return checks.some((r) => r.status === 'fulfilled' && r.value);
    } catch {
      return false;
    }
  }

  async function findUser(id, withAddress = false) {
    const numId = Number(id);
    if (!Number.isSafeInteger(numId) || numId <= 0) return null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const m = loadManifest(attempt > 0);
        const route = resolveBuyerRoute(numId, m);
        const cols = withAddress ? 'id, name, default_address' : 'id, name';
        const { rows } = await queryWithRetry(route.writer, `SELECT ${cols} FROM users WHERE id = $1`, [numId]);
        return rows[0] || null;
      } catch (err) {
        if (attempt === 0 && err instanceof CheckoutError && err.status === 503) continue;
        if (err instanceof CheckoutError && err.status === 400) return null;
        throw err;
      }
    }
    return null;
  }

  async function listDemoUsers() {
    const m = loadManifest();
    const active = Object.values(m.shards || {}).filter((s) => s.state === 'active');
    const results = await Promise.allSettled(
      active.map(async (s) => {
        const pool = catalogPools.get(s.id) || writerPools.get(s.id);
        if (!pool) return [];
        const { rows } = await queryWithRetry(pool, 'SELECT id, name FROM users WHERE id BETWEEN 1 AND 3 ORDER BY id');
        return rows;
      }),
    );
    const byId = new Map();
    for (const r of results) {
      if (r.status === 'fulfilled') {
        for (const u of r.value) byId.set(u.id, u);
      }
    }
    return [...byId.values()].sort((a, b) => a.id - b.id);
  }

  async function fetchCatalogFromShards(m) {
    const active = Object.values(m.shards || {}).filter((s) => s.state === 'active');
    if (!active.length) throw Object.assign(new Error('No active shards'), { code: '57P03' });
    const t0 = performance.now();
    const perShard = await Promise.allSettled(
      active.map(async (s) => {
        const p = catalogPools.get(s.id) || writerPools.get(s.id);
        const { rows } = await queryWithRetry(
          p,
          'SELECT id, sku, name, description, price, image_path, initial_stock, stock, max_per_user, sale_start_at, sale_end_at FROM products ORDER BY id',
        );
        return { shard: s.id, observedAt: performance.now() - t0, rows };
      }),
    );
    const fulfilled = perShard.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    if (!fulfilled.length) throw Object.assign(new Error('Catalog shards unavailable'), { code: '57P03' });
    const partial = fulfilled.length < active.length;
    const base = fulfilled[0].rows.map((row) => ({ ...row, stock: 0, initial_stock: 0 }));
    for (const obs of fulfilled) {
      obs.rows.forEach((r, idx) => {
        if (base[idx]) {
          base[idx].stock += Number(r.stock);
          base[idx].initial_stock += Number(r.initial_stock);
        }
      });
    }
    const times = fulfilled.map((o) => o.observedAt);
    return {
      source: partial ? `multisite-${site}-partial` : `multisite-${site}`,
      epoch: m.productMetadataVersion || m.generation || 1,
      observationSpreadMs: Math.round((Math.max(...times) - Math.min(...times)) * 100) / 100,
      cachedAt: Date.now(),
      rows: base,
    };
  }

  async function readFromSiteCache(cacheKey) {
    if (!cacheClient || !cacheClient.isReady || Date.now() < cacheRetryAfter) return null;
    let timer;
    try {
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), 250);
      });
      const raw = await Promise.race([cacheClient.get(cacheKey), timeout]);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      cacheRetryAfter = Date.now() + 2000;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function writeToSiteCache(cacheKey, payload) {
    if (!cacheClient || !cacheClient.isReady || Date.now() < cacheRetryAfter) return false;
    try {
      await Promise.race([
        cacheClient.set(cacheKey, JSON.stringify(payload), { PX: catalogCacheTtlMs }),
        new Promise((resolve) => setTimeout(resolve, 200)),
      ]);
      return true;
    } catch {
      cacheRetryAfter = Date.now() + 2000;
      return false;
    }
  }

  async function invalidateCatalogCache() {
    invalidateSeq += 1;
    if (!cacheClient || !cacheClient.isReady) return { invalidated: false };
    try {
      const m = loadManifest();
      await Promise.race([
        cacheClient.del(catalogCacheKey(m)),
        new Promise((resolve) => setTimeout(resolve, 200)),
      ]);
      return { invalidated: true, key: catalogCacheKey(m) };
    } catch {
      return { invalidated: false };
    }
  }

  async function readCatalog(options = {}) {
    const m = loadManifest();
    const bypass = Boolean(options?.bypass);
    const cacheEnabled = Boolean(cacheClient);
    const key = catalogCacheKey(m);

    if (cacheEnabled && !bypass) {
      const cached = await readFromSiteCache(key);
      if (cached) {
        return {
          ...cached,
          cache: 'HIT',
          ageMs: Math.max(0, Date.now() - Number(cached.cachedAt || Date.now())),
        };
      }
    }

    const cacheHealthy = cacheEnabled && cacheClient.isReady && Date.now() >= cacheRetryAfter;
    if (inflightCatalog && !bypass) {
      const shared = await inflightCatalog;
      return {
        ...shared,
        cache: bypass || !cacheHealthy ? 'BYPASS' : 'COALESCED',
        ageMs: Math.max(0, Date.now() - Number(shared.cachedAt || Date.now())),
      };
    }

    const seqAtStart = invalidateSeq;
    const loadPromise = (async () => {
      const fresh = await fetchCatalogFromShards(m);
      if (cacheEnabled && !bypass && invalidateSeq === seqAtStart) {
        await writeToSiteCache(key, fresh);
      }
      return fresh;
    })();
    if (!bypass) inflightCatalog = loadPromise;
    try {
      const fresh = await loadPromise;
      return {
        ...fresh,
        cache: bypass || !cacheHealthy ? 'BYPASS' : 'MISS',
        ageMs: 0,
      };
    } finally {
      if (inflightCatalog === loadPromise) inflightCatalog = null;
    }
  }

  async function reserveKeyExternal(keyRoute, key, userId, requestHash) {
    // Coalesced 1-RTT atomic CTE reserve (synchronous WAL commit verified before return)
    const cteSql = `
      WITH fence AS MATERIALIZED (
        SELECT li.writable, li.shard, kb.active AS kb_active, kb.epoch AS kb_epoch
        FROM shard_tx.local_identity li
        LEFT JOIN shard_tx.key_buckets kb ON kb.bucket = $2
        WHERE li.id = 1
      ),
      ins AS (
        INSERT INTO shard_tx.key_bindings (idempotency_key, key_bucket, buyer_id, request_hash)
        SELECT $1::uuid, $2, $3, $4
        FROM fence
        WHERE fence.writable AND fence.shard = $5 AND fence.kb_active AND fence.kb_epoch = $6
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING buyer_id
      )
      SELECT f.writable, f.shard, f.kb_active, f.kb_epoch,
             (SELECT count(*)::int FROM ins) AS inserted
      FROM fence f`;
    const { rows: [row] } = await queryWithRetry(keyRoute.writer, cteSql, [
      key,
      keyRoute.bucket,
      userId,
      requestHash,
      keyRoute.shardId,
      keyRoute.epoch,
    ]);
    if (!row?.writable || row.shard !== keyRoute.shardId || !row.kb_active || Number(row.kb_epoch) !== keyRoute.epoch) {
      throw new StaleShardEpochError(`Key shard ${keyRoute.shardId} fence/epoch mismatch`);
    }
    if (!row.inserted) {
      // Unique index conflict waited for concurrent holder commit; inspect committed owner+hash
      const { rows: [existing] } = await queryWithRetry(
        keyRoute.writer,
        'SELECT buyer_id, request_hash FROM shard_tx.key_bindings WHERE idempotency_key = $1::uuid',
        [key],
      );
      if (!existing || Number(existing.buyer_id) !== userId || existing.request_hash !== requestHash) {
        throw new CheckoutError(409, 'IDEMPOTENCY_CONFLICT');
      }
    }
  }

  async function inspectGlobalStockForShortage(m, ownerShardId, localStocks, requiredItems) {
    const shortageItems = requiredItems.filter((it) => (localStocks.get(it.product_id) ?? 0) < it.quantity);
    if (!shortageItems.length) return null;
    const shortageIds = shortageItems.map((it) => it.product_id);
    const otherShards = Object.values(m.shards || {}).filter((s) => s.state === 'active' && s.id !== ownerShardId);
    const otherTotals = new Map();
    const results = await Promise.allSettled(
      otherShards.map(async (s) => {
        const pool = catalogPools.get(s.id) || writerPools.get(s.id);
        if (!pool) return [];
        const { rows } = await queryWithRetry(pool, 'SELECT id, stock FROM products WHERE id = ANY($1::int[])', [shortageIds]);
        return rows;
      }),
    );
    for (const r of results) {
      if (r.status === 'fulfilled') {
        for (const row of r.value) {
          otherTotals.set(row.id, (otherTotals.get(row.id) || 0) + Number(row.stock));
        }
      }
    }
    const localSufficiencyIfBalanced = shortageItems.every(
      (it) => (localStocks.get(it.product_id) ?? 0) + (otherTotals.get(it.product_id) || 0) >= it.quantity,
    );
    return localSufficiencyIfBalanced ? 'LOCAL_STOCK_UNAVAILABLE' : 'SOLD_OUT';
  }

  async function executeSingleAttempt(key, normalized, requestHash, mark, trace, deferPayment = false) {
    const m = loadManifest();
    const { user_id, payment_method, items } = normalized;
    const buyerRoute = resolveBuyerRoute(user_id, m);
    const keyRoute = resolveKeyRoute(key, m);
    const sameShard = keyRoute.shardId === buyerRoute.shardId;
    if (trace) {
      trace.sameShard = sameShard;
      trace.shard = buyerRoute.shardId;
      trace.keyShard = keyRoute.shardId;
    }
    mark?.('route');

    if (!sameShard) {
      await reserveKeyExternal(keyRoute, key, user_id, requestHash);
      mark?.('keyBinding');
    }

    const client = await connectWithRetry(buyerRoute.writer);
    mark?.('pool');
    const started = trace ? performance.now() : 0;
    const tx = trace && Array.isArray(trace.queriesMs)
      ? {
          async query(...args) {
            const sentAt = performance.now();
            try {
              return await client.query(...args);
            } finally {
              trace.queriesMs.push(performance.now() - sentAt);
            }
          },
        }
      : client;

    let discard = false;
    let rolledBack = false;
    let inCommit = false;
    let shortageCheck = null;

    try {
      await tx.query('BEGIN');
      mark?.('begin');
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
      mark?.('advisoryLock');

      // 1. Coalesced fresh-snapshot preflight: fence + bucket epochs + idempotent binding/replay + buyer check (1 RTT vs 4)
      const preflightSql = `
        SELECT li.writable, li.shard, li.durability_mode, li.metadata_version,
               bb.active AS bb_active, bb.epoch AS bb_epoch,
               kb.active AS kb_active, kb.epoch AS kb_epoch,
               (SELECT buyer_id FROM shard_tx.key_bindings WHERE idempotency_key = $3::uuid AND $4::boolean) AS kb_buyer_id,
               (SELECT request_hash FROM shard_tx.key_bindings WHERE idempotency_key = $3::uuid AND $4::boolean) AS kb_request_hash,
               (SELECT id FROM orders WHERE idempotency_key = $3::uuid) AS existing_order_id,
               (SELECT request_hash FROM orders WHERE idempotency_key = $3::uuid) AS existing_request_hash,
               (SELECT name FROM users WHERE id = $5) AS user_name,
               (SELECT default_address FROM users WHERE id = $5) AS user_address
        FROM shard_tx.local_identity li
        LEFT JOIN shard_tx.buyer_buckets bb ON bb.bucket = $1
        LEFT JOIN shard_tx.key_buckets kb ON kb.bucket = $2 AND $4::boolean
        WHERE li.id = 1`;
      const { rows: [pre] } = await tx.query(preflightSql, [
        buyerRoute.bucket,
        keyRoute.bucket,
        key,
        sameShard,
        user_id,
      ]);

      if (
        !pre?.writable ||
        pre.shard !== buyerRoute.shardId ||
        !pre.bb_active ||
        Number(pre.bb_epoch) !== buyerRoute.epoch ||
        (sameShard && (!pre.kb_active || Number(pre.kb_epoch) !== keyRoute.epoch))
      ) {
        throw new StaleShardEpochError(`Buyer shard ${buyerRoute.shardId} fence/epoch mismatch`);
      }
      mark?.('fence');

      if (sameShard && pre.kb_buyer_id != null && (Number(pre.kb_buyer_id) !== user_id || pre.kb_request_hash !== requestHash)) {
        throw new CheckoutError(409, 'IDEMPOTENCY_CONFLICT');
      }

      if (pre.existing_order_id != null) {
        if (pre.existing_request_hash !== requestHash) {
          throw new CheckoutError(409, 'IDEMPOTENCY_CONFLICT');
        }
        // Remote-flush barrier in PROTECTED mode before replaying committed receipt
        if (pre.durability_mode === 'PROTECTED') {
          await tx.query(
            'UPDATE shard_tx.durability_barrier SET seq = seq + 1, updated_at = now() WHERE shard = $1',
            [buyerRoute.shardId],
          );
        }
        const { rows: [replayed] } = await tx.query(multisiteOrderSelect + ' WHERE o.idempotency_key = $1::uuid', [key]);
        inCommit = true;
        await tx.query('COMMIT');
        mark?.('replay');
        return {
          duplicate: true,
          order: replayed,
          shard: buyerRoute.shardId,
          keyShard: keyRoute.shardId,
          epoch: buyerRoute.epoch,
          durabilityMode: pre.durability_mode,
        };
      }
      mark?.('idempotency');

      // 2. Validate buyer exists in this shard
      if (pre.user_address == null) throw new CheckoutError(400, 'INVALID_USER');

      // 3. Acquire deterministic ascending product row locks
      const ids = items.map((it) => it.product_id);
      const quantities = items.map((it) => it.quantity);
      const { rows: lockedProducts } = await tx.query(
        `SELECT id, name, price, stock, max_per_user, sale_start_at, sale_end_at, clock_timestamp() AS now
         FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`,
        [ids],
      );
      mark?.('productLocks');
      if (lockedProducts.length !== items.length) throw new CheckoutError(400, 'INVALID_PRODUCT');

      const localStocks = new Map();
      let hasShortage = false;
      for (let i = 0; i < lockedProducts.length; i++) {
        const p = lockedProducts[i];
        const qty = items[i].quantity;
        if (p.now < p.sale_start_at || p.now >= p.sale_end_at) {
          throw new CheckoutError(409, 'SALE_CLOSED');
        }
        localStocks.set(p.id, Number(p.stock));
        if (Number(p.stock) < qty) hasShortage = true;
      }

      if (hasShortage) {
        shortageCheck = { m, shardId: buyerRoute.shardId, localStocks, items };
        await tx.query('ROLLBACK');
        rolledBack = true;
        const rejectCode = await inspectGlobalStockForShortage(m, buyerRoute.shardId, localStocks, items);
        throw new CheckoutError(409, rejectCode);
      }

      // 4+5. Coalesced O(1) quota check, same-shard idempotency binding, atomic inventory deduction & order creation (1 RTT vs 3)
      const { rows: [writeRow] } = await tx.query(
        `WITH q_up AS (
           INSERT INTO shard_tx.buyer_quota (user_id, product_id, quantity)
           SELECT $1, id, qty FROM unnest($6::int[], $7::int[]) AS t(id, qty)
           ON CONFLICT (user_id, product_id)
           DO UPDATE SET quantity = shard_tx.buyer_quota.quantity + EXCLUDED.quantity
           RETURNING product_id, quantity
         ), q_bad AS (
           SELECT COALESCE(bool_or(q_up.quantity > p.max_per_user), false) AS over_limit
           FROM q_up JOIN products p ON p.id = q_up.product_id
         ), kb_ins AS (
           INSERT INTO shard_tx.key_bindings (idempotency_key, key_bucket, buyer_id, request_hash)
           SELECT $2::uuid, $10::int, $1, $3
           FROM q_bad WHERE $9::boolean AND NOT q_bad.over_limit
           ON CONFLICT (idempotency_key) DO NOTHING
           RETURNING 1
         ), cart AS (
           SELECT p.id, q.quantity, p.price, p.name
           FROM unnest($6::int[], $7::int[]) q(id, quantity)
           JOIN products p USING (id)
           CROSS JOIN q_bad
           WHERE NOT q_bad.over_limit
         ), new_order AS (
           INSERT INTO orders (user_id, idempotency_key, request_hash, delivery_address, payment_method, payment_simulation, status, expires_at, total_amount)
           SELECT $1, $2::uuid, $3, $4, $5,
                  CASE WHEN $11::boolean THEN 'PENDING_PAYMENT' ELSE 'SIMULATED_PAID' END,
                  CASE WHEN $11::boolean THEN 'PENDING' ELSE 'CONFIRMED' END,
                  CASE WHEN $11::boolean THEN now() + make_interval(secs => $12::int) ELSE NULL END,
                  sum(price * quantity)
           FROM cart
           HAVING count(*) > 0
           RETURNING *
         ), new_items AS (
           INSERT INTO order_items (order_id, product_id, quantity, unit_price)
           SELECT new_order.id, cart.id, cart.quantity, cart.price
           FROM new_order CROSS JOIN cart
           RETURNING product_id, quantity
         ), inventory AS (
           UPDATE products p SET stock = p.stock - new_items.quantity, updated_at = now()
           FROM new_items WHERE p.id = new_items.product_id
           RETURNING p.id
         )
         SELECT q_bad.over_limit,
                o.id, o.receipt_id, o.user_id, $8::text AS user_name, o.idempotency_key, o.delivery_address,
                o.payment_method, o.payment_simulation, o.total_amount, o.status, o.expires_at, o.created_at,
                (SELECT json_agg(json_build_object('product_id', id, 'name', name, 'quantity', quantity,
                  'unit_price', price::text) ORDER BY id) FROM cart) AS items,
                (SELECT count(*)::int FROM inventory) AS updated_skus,
                (SELECT count(*)::int FROM kb_ins) AS kb_inserted
         FROM q_bad LEFT JOIN new_order o ON true`,
        [
          user_id,
          key,
          requestHash,
          pre.user_address,
          payment_method,
          ids,
          quantities,
          pre.user_name,
          sameShard,
          keyRoute.bucket,
          Boolean(deferPayment),
          paymentTimeoutSeconds,
        ],
      );
      if (writeRow.over_limit) {
        throw new CheckoutError(409, 'USER_LIMIT');
      }
      const { over_limit: _ol, updated_skus: _us, kb_inserted: _kb, ...createdOrder } = writeRow;
      mark?.('writes');

      inCommit = true;
      await tx.query('COMMIT');
      mark?.('commit');

      return {
        duplicate: false,
        order: createdOrder,
        shard: buyerRoute.shardId,
        keyShard: keyRoute.shardId,
        epoch: buyerRoute.epoch,
        durabilityMode: pre.durability_mode,
      };
    } catch (error) {
      if (!rolledBack && !inCommit) {
        try { await client.query('ROLLBACK'); } catch { discard = true; }
      } else if (inCommit) {
        discard = true;
      }
      if (inCommit && isCommitDoubt(error)) {
        throw new CheckoutError(503, 'CHECKOUT_IN_DOUBT');
      }
      if (error instanceof CheckoutError || error instanceof StaleShardEpochError) throw error;
      if (isConnectionDrop(error)) {
        throw new CheckoutError(503, 'CHECKOUT_IN_DOUBT');
      }
      throw error;
    } finally {
      if (trace) {
        trace.shard = buyerRoute.shardId;
        trace.transactionMs = performance.now() - started;
      }
      client.release(discard);
    }
  }

  async function checkout(rawKey, body, mark, trace) {
    const normalized = normalize(rawKey, body);
    const key = rawKey.trim().toLowerCase();
    const requestHash = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
    const deferPayment = body?.defer_payment === true || process.env.PAYMENT_TIMEOUT_MODE === 'always';
    mark?.('canonicalize');

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (attempt > 0) loadManifest(true);
        return await executeSingleAttempt(key, normalized, requestHash, mark, trace, deferPayment);
      } catch (error) {
        if (attempt === 0 && error instanceof StaleShardEpochError) continue;
        if (error instanceof StaleShardEpochError) {
          throw new CheckoutError(503, 'SHARD_MIGRATING');
        }
        throw error;
      }
    }
  }

  async function expireStaleOrders() {
    const m = loadManifest();
    const active = Object.values(m.shards || {}).filter((s) => s.state === 'active');
    let totalExpired = 0;
    let totalReleased = 0;
    const byShard = {};

    for (const s of active) {
      const pool = writerPools.get(s.id);
      if (!pool) continue;
      let client;
      let discard = false;
      try {
        client = await connectWithRetry(pool);
        await client.query('BEGIN');
        const { rows: [res] } = await client.query(`
          WITH expired AS (
            UPDATE orders
            SET status = 'EXPIRED', payment_simulation = 'PAYMENT_EXPIRED'
            WHERE id IN (
              SELECT id FROM orders
              WHERE status = 'PENDING' AND expires_at IS NOT NULL AND expires_at <= now()
              ORDER BY id
              LIMIT 100
              FOR UPDATE SKIP LOCKED
            )
            RETURNING id, user_id
          ),
          returned_items AS (
            SELECT e.user_id, oi.product_id, sum(oi.quantity)::bigint AS qty
            FROM expired e
            JOIN order_items oi ON oi.order_id = e.id
            GROUP BY e.user_id, oi.product_id
          ),
          sku_totals AS (
            SELECT product_id, sum(qty)::bigint AS qty
            FROM returned_items
            GROUP BY product_id
          ),
          restock AS (
            UPDATE products p
            SET stock = p.stock + st.qty, updated_at = now()
            FROM sku_totals st
            WHERE p.id = st.product_id
            RETURNING p.id
          ),
          requota AS (
            UPDATE shard_tx.buyer_quota bq
            SET quantity = GREATEST(0, bq.quantity - r.qty)
            FROM returned_items r
            WHERE bq.user_id = r.user_id AND bq.product_id = r.product_id
            RETURNING 1
          )
          SELECT (SELECT count(*)::int FROM expired) AS expired_count,
                 (SELECT COALESCE(sum(qty), 0)::int FROM sku_totals) AS released_units
        `);
        await client.query('COMMIT');
        const exp = Number(res?.expired_count || 0);
        const rel = Number(res?.released_units || 0);
        if (exp > 0) {
          totalExpired += exp;
          totalReleased += rel;
          byShard[s.id] = { expired: exp, releasedUnits: rel };
        }
      } catch (err) {
        try { await client?.query('ROLLBACK'); } catch { discard = true; }
      } finally {
        client?.release(discard);
      }
    }

    if (totalExpired > 0) {
      await invalidateCatalogCache().catch(() => {});
      console.log(JSON.stringify({
        event: 'orders_expired_released',
        site,
        expiredOrders: totalExpired,
        releasedUnits: totalReleased,
        byShard,
      }));
    }
    return { expiredOrders: totalExpired, releasedUnits: totalReleased, byShard };
  }

  async function confirmOrderPayment(buyerId, rawOrderId) {
    const orderIdStr = String(rawOrderId || '').trim();
    if (!/^\d+$/.test(orderIdStr)) {
      throw new CheckoutError(400, 'INVALID_ORDER_ID');
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const m = loadManifest(attempt > 0);
        const route = resolveBuyerRoute(buyerId, m);
        const { rows: [updated] } = await queryWithRetry(
          route.writer,
          `UPDATE orders
           SET status = 'CONFIRMED', payment_simulation = 'SIMULATED_PAID', expires_at = NULL
           WHERE id = $1::bigint AND user_id = $2
             AND status = 'PENDING'
             AND (expires_at IS NULL OR expires_at > now())
           RETURNING id`,
          [orderIdStr, buyerId],
        );
        if (updated) {
          const { rows: [full] } = await queryWithRetry(
            route.writer,
            multisiteOrderSelect + ' WHERE o.id = $1::bigint AND o.user_id = $2',
            [orderIdStr, buyerId],
          );
          return { alreadyPaid: false, order: full };
        }
        const { rows: [existing] } = await queryWithRetry(
          route.writer,
          multisiteOrderSelect + ' WHERE o.id = $1::bigint AND o.user_id = $2',
          [orderIdStr, buyerId],
        );
        if (!existing) {
          throw new CheckoutError(404, 'ORDER_NOT_FOUND');
        }
        if (existing.status === 'CONFIRMED') {
          return { alreadyPaid: true, order: existing };
        }
        await expireStaleOrders().catch(() => {});
        throw new CheckoutError(409, 'PAYMENT_EXPIRED');
      } catch (err) {
        if (attempt === 0 && err instanceof CheckoutError && err.status === 503) continue;
        throw err;
      }
    }
  }

  async function orders(buyerId, idempotencyKey) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const m = loadManifest(attempt > 0);
        const route = resolveBuyerRoute(buyerId, m);
        if (idempotencyKey) {
          const { rows } = await queryWithRetry(
            route.writer,
            multisiteOrderSelect + ' WHERE o.idempotency_key = $1::uuid AND o.user_id = $2',
            [idempotencyKey.toLowerCase(), buyerId],
          );
          return rows;
        }
        const { rows } = await queryWithRetry(
          route.writer,
          multisiteOrderSelect + ' WHERE o.user_id = $1 ORDER BY o.id DESC LIMIT 100',
          [buyerId],
        );
        return rows;
      } catch (err) {
        if (attempt === 0 && err instanceof CheckoutError && err.status === 503) continue;
        throw err;
      }
    }
  }

  async function audit() {
    const m = loadManifest(true);
    const active = Object.values(m.shards || {}).filter((s) => s.state === 'active' || s.state === 'draining');
    const retired = Object.values(m.retiredShards || {});
    const bucketCount = bucketCountOf(m);

    const shardAuditSql = `
      WITH lines AS (
        SELECT i.order_id, sum(i.quantity * i.unit_price) AS amount,
               string_agg('{"product_id":' || i.product_id || ',"quantity":' || i.quantity || '}', ',' ORDER BY i.product_id) AS canonical
        FROM order_items i GROUP BY i.order_id
      ), sold AS (
        SELECT i.product_id, COALESCE(sum(i.quantity), 0)::bigint AS units
        FROM order_items i JOIN orders o ON o.id = i.order_id
        WHERE o.status IN ('PENDING', 'CONFIRMED')
        GROUP BY i.product_id
      )
      SELECT json_build_object(
        'orders', (SELECT count(*)::bigint FROM orders WHERE status IN ('PENDING', 'CONFIRMED')),
        'items', (SELECT COALESCE(sum(i.quantity), 0)::bigint FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.status IN ('PENDING', 'CONFIRMED')),
        'negative_stock', (SELECT count(*)::bigint FROM products WHERE stock < 0),
        'stock', (SELECT json_agg(json_build_object('sku', p.id, 'available', p.stock, 'initial_stock', p.initial_stock, 'sold', COALESCE(s.units, 0)) ORDER BY p.id)
                  FROM products p LEFT JOIN sold s ON s.product_id = p.id),
        'invalid', (SELECT count(*)::bigint FROM orders o LEFT JOIN lines l ON l.order_id = o.id
                    WHERE l.amount IS DISTINCT FROM o.total_amount
                       OR NOT (
                         (o.status = 'CONFIRMED' AND o.payment_simulation = 'SIMULATED_PAID') OR
                         (o.status = 'PENDING' AND o.payment_simulation = 'PENDING_PAYMENT') OR
                         (o.status = 'EXPIRED' AND o.payment_simulation = 'PAYMENT_EXPIRED')
                       )
                       OR o.request_hash IS DISTINCT FROM encode(sha256(convert_to(
                         '{"user_id":' || o.user_id || ',"payment_method":"' || o.payment_method || '","items":[' || COALESCE(l.canonical, '') || ']}', 'UTF8'
                       )), 'hex')),
        'over_quota', (SELECT count(*)::bigint FROM (
                         SELECT o.user_id, p.id FROM orders o
                         JOIN order_items i ON i.order_id = o.id
                         JOIN products p ON p.id = i.product_id
                         WHERE o.status IN ('PENDING', 'CONFIRMED')
                         GROUP BY o.user_id, p.id, p.max_per_user
                         HAVING sum(i.quantity) > p.max_per_user
                       ) q),
        'quota_table_mismatch', (SELECT count(*)::bigint FROM (
                                   SELECT COALESCE(a.user_id, b.user_id) AS user_id,
                                          COALESCE(a.product_id, b.product_id) AS product_id,
                                          COALESCE(a.ordered, 0) AS ordered,
                                          COALESCE(b.quantity, 0) AS tracked
                                   FROM (SELECT o.user_id, i.product_id, sum(i.quantity)::bigint AS ordered
                                         FROM orders o JOIN order_items i ON i.order_id = o.id
                                         WHERE o.status IN ('PENDING', 'CONFIRMED')
                                         GROUP BY o.user_id, i.product_id) a
                                   FULL OUTER JOIN shard_tx.buyer_quota b
                                     ON a.user_id = b.user_id AND a.product_id = b.product_id
                                   WHERE COALESCE(a.ordered, 0) <> COALESCE(b.quantity, 0)
                                 ) qm),
        'receipts', (SELECT COALESCE(json_agg(json_build_object(
                       'id', o.id::text,
                       'receipt_id', o.receipt_id::text,
                       'key', o.idempotency_key::text,
                       'buyer', o.user_id,
                       'bucket', ((o.user_id::bigint * 37) % ${bucketCount})::int
                     )), '[]'::json) FROM orders o WHERE o.status IN ('PENDING', 'CONFIRMED')),
        'key_bindings', (SELECT COALESCE(json_agg(json_build_object(
                           'key', kb.idempotency_key::text,
                           'bucket', kb.key_bucket,
                           'buyer', kb.buyer_id
                         )), '[]'::json) FROM shard_tx.key_bindings kb),
        'active_buyer_buckets', (SELECT COALESCE(json_agg(json_build_object('bucket', bucket, 'epoch', epoch)), '[]'::json)
                                 FROM shard_tx.buyer_buckets WHERE active),
        'active_key_buckets', (SELECT COALESCE(json_agg(json_build_object('bucket', bucket, 'epoch', epoch)), '[]'::json)
                               FROM shard_tx.key_buckets WHERE active),
        'transfers', (SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM shard_tx.transfers t)
      ) AS audit
    `;

    const perShardData = await Promise.all(
      active.map(async (s) => {
        const pool = writerPools.get(s.id);
        if (!pool) throw new CheckoutError(503, 'SHARD_UNAVAILABLE');
        const { rows: [{ audit: a }] } = await queryWithRetry(pool, shardAuditSql);
        return [s.id, a];
      }),
    );

    const supply = m.catalogSupply || DEFAULT_CATALOG_SUPPLY;
    const rights = new Map(
      Object.entries(supply).map(([sku, units]) => [
        Number(sku),
        { sku: Number(sku), supply: Number(units), spendable: 0, inFlight: 0, sold: 0 },
      ]),
    );

    const report = {
      ok: true,
      orders: 0,
      items: 0,
      negative_stock: 0,
      stock_mismatches: 0,
      duplicate_keys: 0,
      duplicate_order_ids: 0,
      duplicate_receipt_ids: 0,
      invalid_orders: 0,
      quota_violations: 0,
      ownership_violations: 0,
      transfer_violations: 0,
      perShard: {},
    };

    const seenOrderIds = new Set();
    const seenReceiptIds = new Set();
    const seenOrderKeys = new Map();
    const seenKeyBindings = new Map();
    const transfersMap = new Map();

    const applyTerminalRetired = (ret) => {
      if (!ret?.terminalAudit) return;
      const ta = ret.terminalAudit;
      report.orders += Number(ta.orders || 0);
      report.items += Number(ta.items || 0);
      report.negative_stock += Number(ta.negative_stock || 0);
      report.invalid_orders += Number(ta.invalid || 0);
      report.quota_violations += Number(ta.over_quota || 0);
      report.perShard[ret.id] = { state: 'retired', orders: Number(ta.orders || 0), items: Number(ta.items || 0), available: ta.stock || [] };
      for (const st of ta.stock || []) {
        const entry = rights.get(Number(st.sku));
        if (entry) {
          entry.spendable += Number(st.available || 0);
          entry.sold += Number(st.sold || 0);
        }
      }
      for (const r of ta.receipts || []) {
        if (seenOrderIds.has(r.id)) report.duplicate_order_ids++;
        else seenOrderIds.add(r.id);
        if (seenReceiptIds.has(r.receipt_id)) report.duplicate_receipt_ids++;
        else seenReceiptIds.add(r.receipt_id);
        if (seenOrderKeys.has(r.key)) report.duplicate_keys++;
        else seenOrderKeys.set(r.key, Number(r.buyer));
      }
      for (const kb of ta.key_bindings || []) {
        if (seenKeyBindings.has(kb.key)) report.duplicate_keys++;
        else seenKeyBindings.set(kb.key, Number(kb.buyer));
      }
      for (const t of ta.transfers || []) {
        const cur = transfersMap.get(t.id) || {};
        cur[t.direction] = t;
        transfersMap.set(t.id, cur);
      }
    };
    for (const r of retired) applyTerminalRetired(r);

    for (const [shardId, a] of perShardData) {
      report.orders += Number(a.orders || 0);
      report.items += Number(a.items || 0);
      report.negative_stock += Number(a.negative_stock || 0);
      report.invalid_orders += Number(a.invalid || 0);
      report.quota_violations += Number(a.over_quota || 0) + Number(a.quota_table_mismatch || 0);
      report.perShard[shardId] = {
        state: m.shards[shardId]?.state || 'active',
        orders: Number(a.orders || 0),
        items: Number(a.items || 0),
        available: a.stock || [],
      };

      for (const st of a.stock || []) {
        const entry = rights.get(Number(st.sku));
        if (entry) {
          entry.spendable += Number(st.available || 0);
          entry.sold += Number(st.sold || 0);
        }
      }

      const activeBB = new Map((a.active_buyer_buckets || []).map((b) => [b.bucket, Number(b.epoch)]));
      const activeKB = new Map((a.active_key_buckets || []).map((b) => [b.bucket, Number(b.epoch)]));

      for (const r of a.receipts || []) {
        if (seenOrderIds.has(r.id)) report.duplicate_order_ids++;
        else seenOrderIds.add(r.id);
        if (seenReceiptIds.has(r.receipt_id)) report.duplicate_receipt_ids++;
        else seenReceiptIds.add(r.receipt_id);
        if (seenOrderKeys.has(r.key)) report.duplicate_keys++;
        else seenOrderKeys.set(r.key, Number(r.buyer));

        const manifestOwner = m.buyerBuckets?.[r.bucket];
        if (!activeBB.has(r.bucket) || manifestOwner?.[0] !== shardId || !isBucketActive(manifestOwner)) {
          report.ownership_violations++;
        }
      }

      for (const kb of a.key_bindings || []) {
        if (seenKeyBindings.has(kb.key)) {
          report.duplicate_keys++;
        } else {
          seenKeyBindings.set(kb.key, Number(kb.buyer));
        }
        const manifestKeyOwner = m.keyBuckets?.[kb.bucket];
        if (!activeKB.has(kb.bucket) || manifestKeyOwner?.[0] !== shardId || !isBucketActive(manifestKeyOwner)) {
          report.ownership_violations++;
        }
      }

      for (const t of a.transfers || []) {
        const cur = transfersMap.get(t.id) || {};
        if (cur[t.direction]) report.transfer_violations++;
        cur[t.direction] = t;
        transfersMap.set(t.id, cur);
      }
    }

    for (const [k, buyer] of seenOrderKeys.entries()) {
      const bound = seenKeyBindings.get(k);
      if (bound == null || bound !== buyer) {
        report.duplicate_keys++;
      }
    }

    for (const { out, in: incoming } of transfersMap.values()) {
      if ((incoming && !out) || (out?.complete && !incoming)) {
        report.transfer_violations++;
      }
      if (out && !incoming) {
        const entry = rights.get(Number(out.sku));
        if (entry) entry.inFlight += Number(out.units);
      }
    }

    for (const row of rights.values()) {
      if (row.supply !== row.spendable + row.inFlight + row.sold) {
        report.stock_mismatches++;
      }
    }

    report.ok =
      report.negative_stock === 0 &&
      report.stock_mismatches === 0 &&
      report.duplicate_keys === 0 &&
      report.duplicate_order_ids === 0 &&
      report.duplicate_receipt_ids === 0 &&
      report.invalid_orders === 0 &&
      report.quota_violations === 0 &&
      report.ownership_violations === 0 &&
      report.transfer_violations === 0;

    return { ...report, rights: [...rights.values()], transfers: transfersMap.size };
  }

  async function close() {
    if (expiryTimer) {
      clearInterval(expiryTimer);
      expiryTimer = null;
    }
    if (cacheClient && cacheClient.isOpen) {
      await cacheClient.disconnect().catch(() => {});
    }
    await Promise.all([
      ...[...writerPools.values()].map((p) => p.end()),
      ...[...keyPools.values()].map((p) => p.end()),
      ...[...catalogPools.values()].map((p) => p.end()),
    ]);
  }

  return {
    site,
    loadManifest,
    initialize,
    readiness,
    findUser,
    listDemoUsers,
    readCatalog,
    invalidateCatalogCache,
    checkout,
    confirmOrderPayment,
    expireStaleOrders,
    orders,
    audit,
    buyerBucketOf: (id) => buyerBucketOf(id),
    keyBucketOf: (k) => keyBucketOf(k),
    getWriterPool: (shardId) => writerPools.get(shardId),
    getCatalogPool: (shardId) => catalogPools.get(shardId),
    metrics: () => ({
      site,
      generation: manifest?.generation || 0,
      shards: [...writerPools.keys()],
      catalogCacheReady: Boolean(cacheClient?.isReady),
      catalogCacheTtlMs,
    }),
    close,
    isSaturatedForCheckout: (buyerId, rawKey, threshold) => {
      try {
        const m = loadManifest();
        if (!m) return false;
        const targetShards = new Set();
        const n = Number(buyerId);
        if (Number.isSafeInteger(n) && n > 0) {
          const bEntry = m.buyerBuckets?.[buyerBucketOf(n, m)];
          if (bEntry?.[0]) targetShards.add(bEntry[0]);
        }
        if (typeof rawKey === 'string' && rawKey.trim()) {
          const kEntry = m.keyBuckets?.[keyBucketOf(rawKey, m)];
          if (kEntry?.[0]) targetShards.add(kEntry[0]);
        }
        if (targetShards.size === 0) return false;
        for (const sid of targetShards) {
          const w = writerPools.get(sid);
          const k = keyPools.get(sid);
          if ((w && w.waitingCount >= threshold) || (k && k.waitingCount >= threshold)) {
            return { saturated: true, shardId: sid };
          }
        }
        return false;
      } catch {
        return false;
      }
    },
    poolStats: () => {
      const out = {};
      for (const sid of new Set([...writerPools.keys(), ...keyPools.keys(), ...catalogPools.keys()])) {
        const w = writerPools.get(sid);
        const k = keyPools.get(sid);
        const c = catalogPools.get(sid);
        out[sid] = {
          writer: w ? { total: w.totalCount, idle: w.idleCount, waiting: w.waitingCount } : null,
          key: k ? { total: k.totalCount, idle: k.idleCount, waiting: k.waitingCount } : null,
          catalog: c ? { total: c.totalCount, idle: c.idleCount, waiting: c.waitingCount } : null,
        };
      }
      return out;
    },
    isTransientDbError,
    databaseFailureKind,
  };
}

module.exports = { createMultisiteRouter };
