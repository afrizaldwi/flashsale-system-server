'use strict';

const express = require('express');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { hostname } = require('node:os');
const { pool, checkDbHealth, isTransientDbError, databaseFailureKind, readCatalog, closePools } = require('../config/db');
const { checkout, CheckoutError, orderSelect, positiveInt, uuid } = require('./checkout');

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Backend-Id', hostname());
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '16kb' }));
const assets = process.env.ASSET_DIR || join(__dirname, '../../../frontend');
app.get(/^\/assets\/product-images\/([a-z0-9-]+)-v1\.webp$/, (req, res) => {
  res.sendFile(req.params[0] + '.webp', { root: join(assets, 'seed-images') });
});
app.use('/assets/product-images', express.static(join(assets, 'seed-images')));
app.get('/assets/branding/logo-v1.svg', (_req, res) => res.sendFile(join(assets, 'logo.svg')));
app.get('/assets/banners/sale-v1.webp', (_req, res) => res.sendFile(join(assets, 'seed-images', 'panci-sage.webp')));
for (const line of readFileSync(join(assets,'asset-manifest.sha256'),'utf8').trim().split(/\r?\n/)) {
  const [digest, source, key] = line.split(' ');
  if (!key.startsWith('bundle/')) continue;
  const bytes = readFileSync(join(assets,source));
  if (require('node:crypto').createHash('sha256').update(bytes).digest('hex') !== digest) {
    throw Error('Frontend manifest differs from source');
  }
  app.get('/assets/'+key, (_req,res) => res.type(source.endsWith('.js')?'application/javascript':'text/css')
    .set('Cache-Control','public, max-age=31536000, immutable').send(bytes));
}
app.use('/assets', express.static(join(assets, 'assets')));
const audit = readFileSync(process.env.AUDIT_SQL || join(__dirname, '../../../database/audit.sql'), 'utf8');
const catalog = 'SELECT * FROM products ORDER BY id';
const cachedCatalog = process.env.SCALE_CATALOG_CACHE === 'yes' ?
  require('./catalog-cache').createCatalogCache(() => readCatalog(catalog),250) : null;
const mode = process.env.SHARDING_MODE || 'off';
if (!['off', 'experimental', 'escrow-r4'].includes(mode)) throw new Error('Unknown checkout deployment mode');
const shards = mode === 'experimental' ? require('./sharded-checkout').createShardedCheckout(pool) : null;
const escrow = mode === 'escrow-r4' ? require('./buyer-escrow').createBuyerEscrow(pool) : null;
const topology = escrow || shards;
const orderVisibility = shards ? ' AND ' + shards.visibleOrder : '';
const transactionalHealth = topology ? topology.readiness : checkDbHealth;
const inventoryStats = escrow ? escrow.audit : shards ? () => require('./shard-audit').auditShards(shards.nodePools, shards.fixture) :
  async () => (await pool.query(audit)).rows[0];
const checkoutProfile = process.env.CHECKOUT_PROFILE === 'yes' ? [] : null;
const fixtureDbDiagnostics = process.env.SESSION_SYNTHETIC_BUYERS === 'yes' && process.env.CHECKOUT_R3_DIAGNOSTICS === 'yes';
let profileSequence = 0;

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const sessions = require('../config/session-store');
sessions.install(app, asyncRoute, pool);
if (process.env.SCALE_QUEUE === 'yes') {
  if (topology) throw Error('Queue requires the single-primary fixture');
  const queue = require('./scale-queue').createQueue(pool);
  app.get('/api/monitor/queue',asyncRoute(async (_req,res) => res.json(await queue.metrics())));
  if (process.env.SCALE_WORKERS !== 'off') queue.start();
  app.post('/api/flashsale/checkout', asyncRoute(async (req,res) => {
    const [status, body] = await queue.submit(req.get('idempotency-key'),req.body);
    if (status === 429) res.set('Retry-After','1');
    res.status(status).json(body);
  }));
  app.get('/api/flashsale/tickets/:key', asyncRoute(async (req,res) => {
    const [status, body] = await queue.status(req.params.key,req.get('x-ticket-token'));
    res.status(status).json(body);
  }));
  process.once('SIGTERM',queue.stop);
}
app.get('/api/time', (_req, res) => res.json({ epoch_ms: Date.now() }));
app.get('/api/live', (_req, res) => res.json({ live: true }));
app.get('/api/ready', (_req, res) => res.json({ ready: true, scope: 'process routing' }));
app.get('/api/health', asyncRoute(async (_req, res) => {
  const writable = await transactionalHealth();
  res.status(writable ? 200 : 503).json({ writable });
}));
app.get('/api/products', asyncRoute(async (req, res) => {
  const acceptsCache = cachedCatalog && req.get('prefer') === 'catalog-cache=250';
  const result = topology ? await topology.readCatalog() : acceptsCache ? await cachedCatalog() : await readCatalog(catalog);
  res.set('X-Read-From', result.source);
  if (result.cache) res.set({'X-Catalog-Cache':result.cache,'X-Catalog-Sample-Age-Ms':String(result.ageMs)});
  if (result.lag != null) res.set('X-Replay-Lag-Bytes', String(result.lag));
  if (escrow) res.set({'X-Fixture-Catalog-Version':String(result.epoch),
    'X-Fixture-Catalog-Spread-Ms':String(result.observationSpreadMs)});
  res.json(result.rows);
}));
app.get('/api/users', asyncRoute(async (_req, res) => {
  const { rows } = await pool.query('SELECT id, name FROM users WHERE id BETWEEN 1 AND 3 ORDER BY id');
  res.json(rows);
}));
app.post('/api/flashsale/checkout', asyncRoute(async (req, res) => {
  const sample = checkoutProfile && ++profileSequence % 32 === 0 && checkoutProfile.length < 256;
  const started = sample ? performance.now() : 0;
  let last = started;
  const phases = sample ? {} : null;
  const trace = sample && fixtureDbDiagnostics ? { queriesMs: [] } : undefined;
  const mark = sample ? (phase) => {
    const now = performance.now();
    phases[phase] = Math.round((now - last) * 1000) / 1000;
    last = now;
  } : undefined;
  let outcome = 'failed';
  try {
    const key = req.get('idempotency-key');
    const result = escrow ? await escrow.checkout(key, req.body, mark, trace) :
      shards ? await shards.checkout(key, req.body, req.get('x-fixture-shard-crash'), mark) :
        await checkout(pool, key, req.body, mark, trace);
    const { duplicate, order } = result;
    if (escrow) res.set({'X-Fixture-Writer':result.shard,'X-Fixture-Bucket-Epoch':String(result.epoch)});
    outcome = duplicate ? 'replayed' : 'created';
    res.status(duplicate ? 200 : 201).json({ code: duplicate ? 'DUPLICATE' : 'CREATED', order });
  } catch (error) {
    outcome = error instanceof CheckoutError ? error.message : databaseFailureKind(error);
    throw error;
  } finally {
    if (sample && checkoutProfile.length < 256) checkoutProfile.push({ outcome, phases,
      totalMs: Math.round((performance.now() - started) * 1000) / 1000,
      ...(trace && { utc: new Date().toISOString(), shard:trace.shard, transactionMs: trace.transactionMs,
        queryCount: trace.queriesMs.length, queriesMs: trace.queriesMs,
        queryTotalMs: trace.queriesMs.reduce((sum, ms) => sum + ms, 0) }),
    });
  }
}));
app.get('/api/flashsale/orders', asyncRoute(async (req, res) => {
  const user = req.buyer;
  if (escrow) return res.json(await escrow.orders(user));
  const { rows } = await pool.query(orderSelect + ' WHERE o.user_id = $1' + orderVisibility + ' ORDER BY o.id DESC LIMIT 100', [user]);
  res.json(rows);
}));
app.get('/api/flashsale/orders/:idempotencyKey', asyncRoute(async (req, res) => {
  const { idempotencyKey } = req.params;
  if (!uuid.test(idempotencyKey)) throw new CheckoutError(400, 'INVALID_KEY');
  const rows = escrow ? await escrow.orders(req.buyer, idempotencyKey) :
    (await pool.query(orderSelect + ' WHERE o.idempotency_key = $1 AND o.user_id = $2' + orderVisibility, [idempotencyKey, req.buyer])).rows;
  if (!rows.length) throw new CheckoutError(404, 'ORDER_NOT_FOUND');
  res.json({ order: rows[0] });
}));
app.get('/api/stats', asyncRoute(async (_req, res) => res.json(await inventoryStats())));
app.get('/api/monitor/summary', asyncRoute(async (_req, res) => {
  const replication = await pool.query('SELECT application_name, state, sync_state, pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::text AS lag_bytes FROM pg_stat_replication');
  res.json({ backend_id: hostname(), writable: await transactionalHealth(), standbys: replication.rows,
    inventory: await inventoryStats(), ...(shards && { sharding: 'experimental' }),
    ...(escrow && { sharding: 'escrow-r4', writerMetrics: escrow.metrics() }) });
}));

const checkoutDiagnostics = process.env.CHECKOUT_DIAGNOSTICS === 'yes' ? new Map() : null;
if (checkoutProfile) setInterval(() => {
  if (checkoutProfile.length) console.log(JSON.stringify({ event: 'checkout_profile', samples: checkoutProfile.splice(0) }));
}, 5000).unref();
if (checkoutDiagnostics) {
  setInterval(() => {
    console.log(JSON.stringify({
      event: 'checkout_db_diagnostics', utc: new Date().toISOString(),
      writerPool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
      failures: Object.fromEntries(checkoutDiagnostics),
    }));
    checkoutDiagnostics.clear();
  }, 5000).unref();
}
if (escrow && checkoutDiagnostics) setInterval(() => {
  console.log(JSON.stringify({ event:'buyer_escrow_metrics', utc:new Date().toISOString(), writers:escrow.metrics() }));
}, 5000).unref();

app.use((error, req, res, _next) => {
  if (error instanceof CheckoutError) {
    if (error.message === 'CHECKOUT_IN_DOUBT') res.set('Retry-After', '2');
    return res.status(error.status).json({ code: error.message });
  }
  if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
    return res.status(error.status).json({ code: 'INVALID_BODY' });
  }
  const unavailable = isTransientDbError(error) || ['25006', '57014', '40P01'].includes(error.code);
  if (fixtureDbDiagnostics && unavailable) res.set('X-Fixture-Db-Failure',databaseFailureKind(error));
  if (checkoutDiagnostics && req.method === 'POST' && req.route?.path === '/api/flashsale/checkout') {
    const kind = databaseFailureKind(error);
    checkoutDiagnostics.set(kind, (checkoutDiagnostics.get(kind) || 0) + 1);
  }
  if (!unavailable) console.error('Unexpected request error', error.code || error.name);
  return res.status(unavailable ? 503 : 500).json({ code: unavailable ? 'DB_UNAVAILABLE' : 'INTERNAL_ERROR' });
});

const port = Number(process.env.PORT || 3000);
const server = escrow ? require('node:http').createServer(app) : app.listen(port, process.env.BIND_HOST);
if (escrow) escrow.initialize().then(() => server.listen(port, process.env.BIND_HOST)).catch(error => {
  console.error('Buyer escrow startup refused', error.code || error.name);
  process.exit(1);
});
let shutdownStarted = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    const started = performance.now();
    const deadline = setTimeout(() => {
      console.error(JSON.stringify({ event: 'backend_shutdown_timeout', signal }));
      process.exit(1);
    }, 8000);
    deadline.unref();
    server.close(async (error) => {
      try {
        if (error) throw error;
        if (topology) await topology.close();
        await sessions.close();
        await closePools();
        console.log(JSON.stringify({ event: 'backend_drained', signal,
          durationMs: Math.round(performance.now() - started) }));
      } catch (failure) {
        console.error(JSON.stringify({ event: 'backend_shutdown_error', signal, code: failure.code || failure.name }));
        process.exitCode = 1;
      } finally {
        clearTimeout(deadline);
      }
    });
  });
}
