'use strict';

const { createClient } = require('redis');
const { createHash, randomBytes } = require('node:crypto');
const { CheckoutError } = require('../api/checkout');
const ttl = Number(process.env.SESSION_TTL_SECONDS || 3600);
const maxSyntheticBuyer = /^fs-rebuild-r4-[a-f0-9]{8}-(control|escrow)$/.test(process.env.R4_SYNTHETIC_PROJECT || '') ? 3999 : 1999;
if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 604800) throw Error('Invalid session TTL');
const client = createClient({
  url: process.env.SESSION_REDIS_URL || 'redis://redis-session:6379',
  disableOfflineQueue: true,
  socket: { connectTimeout: 1000, reconnectStrategy: retries => Math.min(2000, 100 * (1 + retries)) }
});
client.on('error', () => {});
const key = token => 'demo:session:' + createHash('sha256').update(token).digest('hex');
function previous(req) {
  return /(?:^|;\s*)flash_demo=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
}
function cookie(req) {
  return { httpOnly: true, sameSite: 'lax', path: '/', secure: req.secure || process.env.SESSION_HTTPS === 'yes' };
}
async function command(fn) {
  if (!client.isReady) throw new CheckoutError(503, 'SESSION_UNAVAILABLE');
  let timer;
  try {
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Session timeout')),1500); });
    return await Promise.race([fn(),deadline]);
  } catch {
    throw new CheckoutError(503,'SESSION_UNAVAILABLE');
  } finally { clearTimeout(timer); }
}
function install(app, wrap, pool) {
  client.connect().catch(() => {});
  app.get('/api/session/ready', (_req,res) => res.status(client.isReady ? 200 : 503).json({ ready: client.isReady }));
  app.post('/api/session/demo-login', wrap(async (req,res) => {
    const id = req.body?.user_id;
    const synthetic = process.env.SESSION_SYNTHETIC_BUYERS === 'yes' && id >= 1000 && id <= maxSyntheticBuyer;
    if (!Number.isInteger(id) || (!(id >= 1 && id <= 3) && !synthetic)) throw new CheckoutError(400,'INVALID_USER');
    const {rows} = await pool.query('SELECT id,name FROM users WHERE id=$1',[id]);
    if (!rows.length) throw new CheckoutError(400,'INVALID_USER');
    const token = randomBytes(32).toString('hex');
    const tx = client.multi();
    if (previous(req)) tx.del(key(previous(req)));
    tx.set(key(token),String(id),{EX:ttl});
    await command(() => tx.exec());
    res.cookie('flash_demo',token,{ ...cookie(req), maxAge:ttl*1000 }).json(rows[0]);
  }));
  app.post('/api/session/logout', wrap(async (req,res) => {
    if (previous(req)) await command(() => client.del(key(previous(req))));
    res.clearCookie('flash_demo',cookie(req)).sendStatus(204);
  }));
  app.use(['/api/session/me','/api/flashsale'], wrap(async (req,res,next) => {
    const token = previous(req);
    const id = token && await command(() => client.get(key(token)));
    if (!id) throw new CheckoutError(401,'LOGIN_REQUIRED');
    req.buyer = Number(id);
    if ((req.body?.user_id !== undefined && req.body.user_id !== req.buyer) ||
        (req.query.user_id !== undefined && req.query.user_id !== id)) throw new CheckoutError(403,'BUYER_MISMATCH');
    if (req.method === 'POST') req.body = {...req.body,user_id:req.buyer};
    next();
  }));
  app.get('/api/session/me',wrap(async (req,res) => {
    const {rows} = await pool.query('SELECT id,name,default_address FROM users WHERE id=$1',[req.buyer]);
    if (!rows.length) throw new CheckoutError(401,'LOGIN_REQUIRED');
    res.json(rows[0]);
  }));
}
module.exports = { install, close: async () => { if (client.isOpen) await client.disconnect(); } };
