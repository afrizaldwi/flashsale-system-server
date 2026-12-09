'use strict';

const express = require('express');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { hostname } = require('node:os');
const { pool, checkDbHealth, isTransientDbError, databaseFailureKind, readCatalog, closePools } = require('../config/db');
const { checkout, CheckoutError, orderSelect, positiveInt, uuid } = require('./checkout');
const { verifyOperatorRequest } = require('../config/auth');

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Backend-Id', hostname());
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '16kb' }));
const assets = process.env.ASSET_DIR || join(__dirname, '../../../frontend');
// Daftar host CDN Edge yang dikendalikan backend: coba Edge lokal dulu, lalu failover ke Edge situs seberang
const cdnEdgeHosts = [process.env.LOCAL_EDGE_HOST, process.env.PEER_EDGE_HOST].filter(Boolean);
if (cdnEdgeHosts.length > 0) {
  // Backend mencegat seluruh request aset statis (/assets/*) untuk mengatur routing & failover CDN
  app.get(/^\/assets\/.+/, async (req, res, next) => {
    for (const host of cdnEdgeHosts) {
      try {
        // Ambil aset dari container Nginx CDN Edge (edge-j atau edge-s) dengan batas waktu 2,5 detik
        const upstream = await fetch(`http://${host}${req.originalUrl}`, {
          signal: AbortSignal.timeout(2500),
        });
        // Jika Edge gagal/bukan 2xx, lanjut coba Edge berikutnya (PEER_EDGE_HOST)
        if (!upstream.ok) continue;
        // Teruskan header cache & status dari Nginx Edge (X-Cache-Status, X-Edge-Site, Cache-Control, ETag) ke client
        for (const [k, v] of upstream.headers.entries()) {
          if (k.startsWith('x-') || ['content-type', 'cache-control', 'etag', 'last-modified'].includes(k)) {
            res.set(k, v);
          }
        }
        // Tandai lewat header jalur CDN mana yang dipakai backend (contoh: backend->edge-j atau backend->edge-s)
        res.set('X-Asset-Via', 'backend->' + host);
        const buf = Buffer.from(await upstream.arrayBuffer());
        return res.status(200).send(buf);
      } catch {
        // Jika timeout/error jaringan ke Edge ini, coba peer edge atau jatuh ke fallback Express di bawah
      }
    }
    // Jaring pengaman terakhir: jika semua Edge mati, backend langsung melayani aset lokal dengan header fallback
    res.set('X-Asset-Fallback', 'express');
    return next();
  });
}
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
if (!['off', 'experimental', 'escrow-r4', 'multisite'].includes(mode)) throw new Error('Unknown checkout deployment mode');
const shards = mode === 'experimental' ? require('./sharded-checkout').createShardedCheckout(pool) : null;
const escrow = mode === 'escrow-r4' ? require('./buyer-escrow').createBuyerEscrow(pool) : null;
const multisite = mode === 'multisite' ? require('./multisite-shard-router').createMultisiteRouter() : null;
const topology = multisite || escrow || shards;
const orderVisibility = shards ? ' AND ' + shards.visibleOrder : '';
const transactionalHealth = topology ? topology.readiness : checkDbHealth;
const inventoryStats = multisite ? () => multisite.audit() : escrow ? escrow.audit : shards ? () => require('./shard-audit').auditShards(shards.nodePools, shards.fixture) :
  async () => (await pool.query(audit)).rows[0];
const checkoutProfile = process.env.CHECKOUT_PROFILE === 'yes' ? [] : null;
const profileStats = process.env.CHECKOUT_PROFILE === 'yes' ? { samples: 0, byOutcome: {}, byPath: {}, inflight: 0, peakInflight: 0 } : null;
const eventLoopMonitor = profileStats ? require('node:perf_hooks').monitorEventLoopDelay({ resolution: 10 }) : null;
if (eventLoopMonitor) eventLoopMonitor.enable();
const fixtureDbDiagnostics = process.env.SESSION_SYNTHETIC_BUYERS === 'yes' && process.env.CHECKOUT_R3_DIAGNOSTICS === 'yes';
let profileSequence = 0;

function recordPhaseStat(bucket, key, phases, totalMs) {
  let b = bucket[key];
  if (!b) {
    b = { count: 0, totalMsSum: 0, totalMsMax: 0, phasesSum: {}, phaseSamples: {} };
    bucket[key] = b;
  }
  b.count += 1;
  b.totalMsSum += totalMs;
  if (totalMs > b.totalMsMax) b.totalMsMax = totalMs;
  for (const [k, v] of Object.entries(phases)) {
    b.phasesSum[k] = (b.phasesSum[k] || 0) + v;
    if (b.count <= 4096) {
      if (!b.phaseSamples[k]) b.phaseSamples[k] = [];
      b.phaseSamples[k].push(v);
    }
  }
}

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const sessions = require('../config/session-store');
sessions.install(app, asyncRoute, pool, multisite);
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
app.get('/api/live', (_req, res) => res.json({ live: true, ...(multisite && { site: multisite.site }) }));
app.get('/api/ready', (_req, res) => res.json({ ready: true, scope: 'process routing', ...(multisite && { site: multisite.site }) }));
app.get('/api/health', asyncRoute(async (_req, res) => {
  const writable = await transactionalHealth();
  res.status(writable ? 200 : 503).json({ writable, ...(multisite && { site: multisite.site }) });
}));
app.get('/api/products', asyncRoute(async (req, res) => {
  const acceptsCache = cachedCatalog && req.get('prefer') === 'catalog-cache=250';
  const bypass = req.get('cache-control') === 'no-cache' || req.query?.nocache === '1';
  const result = multisite ? await multisite.readCatalog({ bypass }) : topology ? await topology.readCatalog() : acceptsCache ? await cachedCatalog() : await readCatalog(catalog);
  res.set('X-Read-From', result.source);
  if (result.cache) res.set({'X-Catalog-Cache':result.cache,'X-Catalog-Sample-Age-Ms':String(result.ageMs)});
  if (multisite) res.set('X-Backend-Site', multisite.site);
  if (result.lag != null) res.set('X-Replay-Lag-Bytes', String(result.lag));
  if (escrow || multisite) res.set({
    'X-Fixture-Catalog-Version': String(result.epoch),
    'X-Fixture-Catalog-Spread-Ms': String(result.observationSpreadMs),
  });
  res.json(result.rows);
}));
app.get('/api/users', asyncRoute(async (_req, res) => {
  if (multisite?.listDemoUsers) return res.json(await multisite.listDemoUsers());
  if (multisite) return res.json([]);
  const { rows } = await pool.query('SELECT id, name FROM users WHERE id BETWEEN 1 AND 3 ORDER BY id');
  res.json(rows);
}));
// Ambang batas circuit breaker pool DB.
// Jika jumlah request yang MENUNGGU koneksi DB melebihi ini, langsung balas 503
// daripada menumpuk dan timeout satu per satu — efek "avalanche" saat flash sale.
// Set via env CIRCUIT_BREAKER_POOL_THRESHOLD (default 5).
const CIRCUIT_BREAKER_POOL_THRESHOLD = Math.max(1, Number(process.env.CIRCUIT_BREAKER_POOL_THRESHOLD || 5));

function isPoolSaturated(req) {
  if (multisite) {
    // Mode multisite: hanya cek shard yang disentuh oleh buyer_id & idempotency-key ini.
    // Mencegah blast radius lintas-shard (hot skew di Shard A tidak memblokir Shard B/C).
    return multisite.isSaturatedForCheckout(
      req.body?.user_id,
      req.get('idempotency-key'),
      CIRCUIT_BREAKER_POOL_THRESHOLD,
    );
  }
  // Mode single-primary: cek pool utama
  return pool.waitingCount >= CIRCUIT_BREAKER_POOL_THRESHOLD;
}

app.post('/api/flashsale/checkout', asyncRoute(async (req, res) => {
  // ── Circuit Breaker ───────────────────────────────────────────────────────
  // Tolak checkout lebih awal jika pool DB shard target sudah antri melebihi threshold.
  // Ini mencegah semua request menunggu di Node.js tanpa memblokir shard lain yang longgar.
  const sat = isPoolSaturated(req);
  if (sat) {
    const scope = sat.shardId ? `shard=${sat.shardId}` : 'primary';
    console.warn(`[circuit-breaker] Pool DB jenuh (${scope}, threshold=${CIRCUIT_BREAKER_POOL_THRESHOLD}), tolak checkout`);
    return res.status(503)
      .set('Retry-After', '2')
      .json({ code: 'POOL_SATURATED', message: 'Server sedang sangat sibuk, coba lagi dalam beberapa detik.' });
  }
  // ─────────────────────────────────────────────────────────────────────────
  const trackAll = Boolean(profileStats);
  const sample = checkoutProfile && ++profileSequence % 32 === 0 && checkoutProfile.length < 256;
  const started = (sample || trackAll) ? performance.now() : 0;
  let last = started;
  const phases = (sample || trackAll) ? {} : null;
  const trace = (sample && fixtureDbDiagnostics) ? { queriesMs: [] } : (trackAll ? {} : undefined);
  const mark = (sample || trackAll) ? (phase) => {
    const now = performance.now();
    phases[phase] = Math.round((now - last) * 1000) / 1000;
    last = now;
  } : undefined;
  let outcome = 'failed';
  if (profileStats) {
    profileStats.inflight += 1;
    if (profileStats.inflight > profileStats.peakInflight) profileStats.peakInflight = profileStats.inflight;
  }
  try {
    const key = req.get('idempotency-key');
    const result = multisite ? await multisite.checkout(key, req.body, mark, trace) :
      escrow ? await escrow.checkout(key, req.body, mark, trace) :
      shards ? await shards.checkout(key, req.body, req.get('x-fixture-shard-crash'), mark) :
        await checkout(pool, key, req.body, mark, trace);
    const { duplicate, order } = result;
    if (multisite) res.set({
      'X-Backend-Site': multisite.site,
      'X-Shard-Owner': result.shard,
      'X-Key-Shard': result.keyShard,
      'X-Shard-Epoch': String(result.epoch),
      'X-Durability-Mode': result.durabilityMode,
    });
    if (escrow) res.set({'X-Fixture-Writer':result.shard,'X-Fixture-Bucket-Epoch':String(result.epoch)});
    outcome = duplicate ? 'replayed' : 'created';
    res.status(duplicate ? 200 : 201).json({ code: duplicate ? 'DUPLICATE' : 'CREATED', order });
  } catch (error) {
    outcome = error instanceof CheckoutError ? error.message : databaseFailureKind(error);
    throw error;
  } finally {
    if (profileStats) profileStats.inflight = Math.max(0, profileStats.inflight - 1);
    const elapsedMs = (sample || trackAll) ? Math.round((performance.now() - started) * 1000) / 1000 : 0;
    if (trackAll) {
      profileStats.samples += 1;
      recordPhaseStat(profileStats.byOutcome, outcome, phases, elapsedMs);
      const pathKey = trace?.sameShard === true ? 'sameShard' : trace?.sameShard === false ? 'crossShard' : 'unknown';
      recordPhaseStat(profileStats.byPath, `${outcome}:${pathKey}`, phases, elapsedMs);
    }
    if (sample && checkoutProfile.length < 256) checkoutProfile.push({ outcome, phases,
      totalMs: elapsedMs,
      ...(trace && Array.isArray(trace.queriesMs) && { utc: new Date().toISOString(), shard:trace.shard, transactionMs: trace.transactionMs,
        queryCount: trace.queriesMs.length, queriesMs: trace.queriesMs,
        queryTotalMs: trace.queriesMs.reduce((sum, ms) => sum + ms, 0) }),
    });
  }
}));
if (profileStats) {
  const calcP95 = (arr) => {
    if (!arr || !arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] * 100) / 100;
  };
  const summarizeBuckets = (obj) => Object.fromEntries(
    Object.entries(obj).map(([k, v]) => [
      k,
      {
        count: v.count,
        avgTotalMs: Math.round((v.totalMsSum / Math.max(1, v.count)) * 100) / 100,
        maxTotalMs: Math.round(v.totalMsMax * 100) / 100,
        avgPhasesMs: Object.fromEntries(
          Object.entries(v.phasesSum).map(([pk, pv]) => [pk, Math.round((pv / Math.max(1, v.count)) * 100) / 100]),
        ),
        p95PhasesMs: Object.fromEntries(
          Object.entries(v.phaseSamples || {}).map(([pk, arr]) => [pk, calcP95(arr)]),
        ),
      },
    ]),
  );
  app.get('/api/monitor/checkout-profile', (req, res) => {
    const out = {
      site: multisite?.site || 'single',
      backend: hostname(),
      totalSamples: profileStats.samples,
      peakInflightCheckout: profileStats.peakInflight,
      eventLoopDelayMs: eventLoopMonitor ? {
        p50: Math.round((eventLoopMonitor.percentile(50) / 1e6) * 100) / 100,
        p95: Math.round((eventLoopMonitor.percentile(95) / 1e6) * 100) / 100,
        max: Math.round((eventLoopMonitor.max / 1e6) * 100) / 100,
      } : null,
      pools: multisite?.poolStats ? multisite.poolStats() : null,
      byOutcome: summarizeBuckets(profileStats.byOutcome),
      byPath: summarizeBuckets(profileStats.byPath),
    };
    if (req.query.reset === '1') {
      profileStats.samples = 0;
      profileStats.peakInflight = 0;
      profileStats.byOutcome = {};
      profileStats.byPath = {};
      if (eventLoopMonitor) eventLoopMonitor.reset();
    }
    res.json(out);
  });
}
app.get('/api/flashsale/orders', asyncRoute(async (req, res) => {
  const user = req.buyer;
  if (multisite) return res.json(await multisite.orders(user));
  if (escrow) return res.json(await escrow.orders(user));
  const { rows } = await pool.query(orderSelect + ' WHERE o.user_id = $1' + orderVisibility + ' ORDER BY o.id DESC LIMIT 100', [user]);
  res.json(rows);
}));
app.get('/api/flashsale/orders/:idempotencyKey', asyncRoute(async (req, res) => {
  const { idempotencyKey } = req.params;
  if (!uuid.test(idempotencyKey)) throw new CheckoutError(400, 'INVALID_KEY');
  const rows = multisite ? await multisite.orders(req.buyer, idempotencyKey) :
    escrow ? await escrow.orders(req.buyer, idempotencyKey) :
    (await pool.query(orderSelect + ' WHERE o.idempotency_key = $1 AND o.user_id = $2' + orderVisibility, [idempotencyKey, req.buyer])).rows;
  if (!rows.length) throw new CheckoutError(404, 'ORDER_NOT_FOUND');
  res.json({ order: rows[0] });
}));
app.get('/api/stats', asyncRoute(async (_req, res) => res.json(await inventoryStats())));
app.get('/api/monitor/summary', asyncRoute(async (_req, res) => {
  if (multisite) {
    return res.json({
      backend_id: hostname(),
      site: multisite.site,
      writable: await transactionalHealth(),
      session_master: sessions.getMaster(),
      sharding: 'multisite-v2',
      topology: multisite.metrics(),
      inventory: await inventoryStats(),
    });
  }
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

if (multisite) {
  // Middleware operator auth — cek token sebelum semua endpoint /api/admin/*
  function requireOperator(req, res, next) {
    if (!verifyOperatorRequest(req)) {
      return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Operator token diperlukan' });
    }
    next();
  }

  app.post('/api/admin/reload-manifest', requireOperator, asyncRoute(async (_req, res) => {
    const m = multisite.loadManifest(true);
    await multisite.invalidateCatalogCache();
    res.json({ ok: true, site: multisite.site, generation: m.generation, shards: Object.keys(m.shards || {}) });
  }));
  app.post('/api/admin/invalidate-catalog', requireOperator, asyncRoute(async (_req, res) => {
    const info = await multisite.invalidateCatalogCache();
    res.json({ ok: true, site: multisite.site, ...info });
  }));
  app.post('/api/admin/expire-orders', requireOperator, asyncRoute(async (_req, res) => {
    const result = await multisite.expireStaleOrders();
    res.json({ ok: true, site: multisite.site, ...result });
  }));
  app.post('/api/flashsale/orders/:id/pay', asyncRoute(async (req, res) => {
    const result = await multisite.confirmOrderPayment(req.buyer, req.params.id);
    res.json({
      code: result.alreadyPaid ? 'ALREADY_PAID' : 'PAID',
      order: result.order,
    });
  }));
}

app.use((error, req, res, _next) => {
  if (error instanceof CheckoutError) {
    if (error.message === 'CHECKOUT_IN_DOUBT') res.set('Retry-After', '2');
    else if (['SHARD_MIGRATING', 'SHARD_UNAVAILABLE', 'SHARD_READ_ONLY'].includes(error.message)) res.set('Retry-After', '1');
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
const server = (escrow || multisite) ? require('node:http').createServer(app) : app.listen(port, process.env.BIND_HOST);
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
if (escrow || multisite) topology.initialize().then(() => server.listen(port, process.env.BIND_HOST)).catch(error => {
  console.error('Topology startup refused', error.code || error.name);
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
