'use strict';

const { createClient } = require('redis');
const { createHash, randomBytes } = require('node:crypto');
const { CheckoutError } = require('../api/checkout');
const { createSentinelSessionManager } = require('./sentinel-redis');

const ttl = Number(process.env.SESSION_TTL_SECONDS || 3600);
const maxSyntheticBuyer = /^(?:fs-rebuild-r4-[a-f0-9]{8}-(control|escrow)|teduh-.+)$/.test(
  process.env.R4_SYNTHETIC_PROJECT || process.env.TEDUH_PROJECT || '',
) ? Number(process.env.SYNTHETIC_BUYER_MAX || 15999) : 1999;
if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 604800) throw Error('Invalid session TTL');

const useSentinel = Boolean(process.env.REDIS_SENTINELS);
const sentinelManager = useSentinel
  ? createSentinelSessionManager({
      sentinelsSpec: process.env.REDIS_SENTINELS,
      masterName: process.env.REDIS_MASTER_NAME || 'teduh-sessions',
      password: process.env.REDIS_PASSWORD || '',
    })
  : null;

const directClient = useSentinel
  ? null
  : createClient({
      url: process.env.SESSION_REDIS_URL || 'redis://redis-session:6379',
      disableOfflineQueue: true,
      socket: { connectTimeout: 1000, reconnectStrategy: (retries) => Math.min(2000, 100 * (1 + retries)) },
    });
if (directClient) directClient.on('error', () => {});

const key = (token) => 'demo:session:' + createHash('sha256').update(token).digest('hex');

function previous(req) {
  return /(?:^|;\s*)flash_demo=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
}

function cookie(req) {
  return { httpOnly: true, sameSite: 'lax', path: '/', secure: req.secure || process.env.SESSION_HTTPS === 'yes' };
}

async function command(fn) {
  if (sentinelManager) {
    try {
      return await sentinelManager.exec(fn, 1500);
    } catch {
      throw new CheckoutError(503, 'SESSION_UNAVAILABLE');
    }
  }
  if (!directClient.isReady) throw new CheckoutError(503, 'SESSION_UNAVAILABLE');
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Session timeout')), 1500);
    });
    return await Promise.race([fn(directClient), deadline]);
  } catch {
    throw new CheckoutError(503, 'SESSION_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }
}

function install(app, wrap, pool, buyerStore) {
  if (sentinelManager) sentinelManager.connect();
  else directClient.connect().catch(() => {});

  const findUser = async (id, withAddress = false) => {
    if (buyerStore?.findUser) return buyerStore.findUser(id, withAddress);
    const cols = withAddress ? 'id,name,default_address' : 'id,name';
    const { rows } = await pool.query(`SELECT ${cols} FROM users WHERE id=$1`, [id]);
    return rows[0] || null;
  };

  app.get('/api/session/ready', wrap(async (_req, res) => {
    const ready = sentinelManager ? await sentinelManager.isReady() : directClient.isReady;
    res.status(ready ? 200 : 503).json({
      ready,
      ...(sentinelManager && { master: sentinelManager.currentMaster() }),
    });
  }));

  // Endpoint login pengguna: membuat token sesi di Redis sekaligus mencatat histori login pengguna
  app.post('/api/session/demo-login', wrap(async (req, res) => {
    const id = req.body?.user_id;
    const synthetic = process.env.SESSION_SYNTHETIC_BUYERS === 'yes' && id >= 1000 && id <= maxSyntheticBuyer;
    if (!Number.isInteger(id) || (!(id >= 1 && id <= 3) && !synthetic)) throw new CheckoutError(400, 'INVALID_USER');
    const user = await findUser(id, false);
    if (!user) throw new CheckoutError(400, 'INVALID_USER');
    // Token acak 32-byte untuk cookie sesi flash_demo
    const token = randomBytes(32).toString('hex');
    // Catatan histori login yang akan disimpan ke Redis (ID user, nama, situs layanan, dan waktu login)
    const loginRecord = JSON.stringify({
      user_id: id,
      name: user.name,
      site: process.env.SITE_NAME || 'unknown',
      at: new Date().toISOString(),
    });
    await command(async (c) => {
      const tx = c.multi();
      // Hapus sesi lama jika pengguna berganti akun
      if (previous(req)) tx.del(key(previous(req)));
      // Simpan token sesi aktif di Redis (TTL 3600 detik, direplikasi lintas situs via Sentinel)
      tx.set(key(token), String(id), { EX: ttl });
      // Tambahkan histori login ke list Redis 'demo:login_history' dan batasi maksimal 200 catatan terbaru
      tx.lPush('demo:login_history', loginRecord);
      tx.lTrim('demo:login_history', 0, 199);
      await tx.exec();
    });
    res.cookie('flash_demo', token, { ...cookie(req), maxAge: ttl * 1000 }).json(user);
  }));

  app.post('/api/session/logout', wrap(async (req, res) => {
    if (previous(req)) await command((c) => c.del(key(previous(req))));
    res.clearCookie('flash_demo', cookie(req)).sendStatus(204);
  }));

  app.use(['/api/session/me', '/api/flashsale'], wrap(async (req, res, next) => {
    const token = previous(req);
    const id = token && (await command((c) => c.get(key(token))));
    if (!id) throw new CheckoutError(401, 'LOGIN_REQUIRED');
    req.buyer = Number(id);
    if ((req.body?.user_id !== undefined && req.body.user_id !== req.buyer) ||
        (req.query.user_id !== undefined && req.query.user_id !== id)) {
      throw new CheckoutError(403, 'BUYER_MISMATCH');
    }
    if (req.method === 'POST') req.body = { ...req.body, user_id: req.buyer };
    next();
  }));

  app.get('/api/session/me', wrap(async (req, res) => {
    const user = await findUser(req.buyer, true);
    if (!user) throw new CheckoutError(401, 'LOGIN_REQUIRED');
    res.json(user);
  }));

  // Endpoint untuk membaca daftar histori login pengguna langsung dari list Redis 'demo:login_history'
  app.get('/api/session/history', wrap(async (req, res) => {
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || 20)));
    const raw = await command((c) => c.lRange('demo:login_history', 0, limit - 1));
    const history = (raw || []).map((item) => {
      try { return JSON.parse(item); } catch { return { raw: item }; }
    });
    res.json({ count: history.length, key: 'demo:login_history', history });
  }));
}

module.exports = {
  install,
  close: async () => {
    if (sentinelManager) await sentinelManager.close();
    if (directClient?.isOpen) await directClient.disconnect();
  },
  getMaster: () => (sentinelManager ? sentinelManager.currentMaster() : 'direct'),
};
