'use strict';

const crypto = require('crypto');

// AUTH_SECRET WAJIB diset secara eksplisit via env var.
// Jika tidak diset, tiap instance backend punya secret berbeda →
// token dari satu backend tidak bisa divalidasi backend lain → user ter-logout tiba-tiba.
// Generate sekali: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
if (!process.env.AUTH_SECRET) {
  throw new Error(
    '[auth] AUTH_SECRET env var tidak diset. ' +
    'Generate dengan: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))" ' +
    'lalu tambahkan ke file .env kamu.'
  );
}
const AUTH_SECRET = process.env.AUTH_SECRET;

// PAYMENT_WEBHOOK_SECRET: disarankan diset eksplisit via env var.
// Jika tidak diset, derivasikan secara deterministik dari AUTH_SECRET (bukan random per-proses)
// agar semua replica backend di balik load balancer tetap memiliki secret yang identik.
let PAYMENT_WEBHOOK_SECRET;
if (process.env.PAYMENT_WEBHOOK_SECRET) {
  PAYMENT_WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET;
} else {
  PAYMENT_WEBHOOK_SECRET = crypto
    .createHmac('sha256', AUTH_SECRET)
    .update('teduh-payment-webhook-secret')
    .digest('hex');
  console.warn(
    '[auth] PERINGATAN: PAYMENT_WEBHOOK_SECRET tidak diset — menggunakan derivasi deterministik dari AUTH_SECRET. ' +
    'Untuk produksi, set eksplisit via: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
  );
}

// MONITOR_OPERATOR_TOKEN: wajib diset di docker-compose agar konsisten dengan script ops/warmup.
// Jika tidak diset di env lokal, derivasikan secara deterministik dari AUTH_SECRET (bukan random)
// agar seluruh replica backend tetap memiliki token operator yang sama.
let MONITOR_OPERATOR_TOKEN;
if (process.env.MONITOR_OPERATOR_TOKEN) {
  MONITOR_OPERATOR_TOKEN = process.env.MONITOR_OPERATOR_TOKEN;
} else {
  MONITOR_OPERATOR_TOKEN = crypto
    .createHmac('sha256', AUTH_SECRET)
    .update('teduh-monitor-operator-token')
    .digest('hex');
  console.warn(
    '[auth] PERINGATAN: MONITOR_OPERATOR_TOKEN tidak diset — menggunakan derivasi deterministik dari AUTH_SECRET. ' +
    'Set eksplisit via: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
  );
}

const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;

function hasControlChars(value) {
  return CONTROL_CHAR_REGEX.test(String(value || ''));
}

function isValidUserId(rawUserId) {
  if (typeof rawUserId !== 'string') return false;
  if (hasControlChars(rawUserId)) return false;
  const trimmed = rawUserId.trim();
  return trimmed.length >= 1 && trimmed.length <= 100;
}

function safeTimingEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function signTokenPayload(payload) {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(encoded).digest('base64url');
  if (!safeTimingEqual(providedSig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload || typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function signBuyerToken(userId, ttlSeconds = 86400) {
  const cleanUserId = String(userId).trim();
  const nowSec = Math.floor(Date.now() / 1000);
  return signTokenPayload({
    sub: cleanUserId,
    role: 'buyer',
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  });
}

function signOperatorToken(ttlSeconds = 86400) {
  const nowSec = Math.floor(Date.now() / 1000);
  return signTokenPayload({
    sub: 'teduh-operator',
    role: 'operator',
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  });
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

function extractBuyerTokenFromRequest(req) {
  const authHeader = req.get('Authorization') || '';
  if (/^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, '').trim();
  }
  const xToken = req.get('X-Buyer-Token');
  if (xToken) return xToken.trim();
  const cookies = parseCookies(req.get('Cookie'));
  if (cookies.teduh_session) return cookies.teduh_session;
  return null;
}

function verifyBuyerRequest(req) {
  const token = extractBuyerTokenFromRequest(req);
  if (!token) return null;
  const payload = verifySignedToken(token);
  if (!payload || payload.role !== 'buyer' || !isValidUserId(payload.sub)) {
    return null;
  }
  return {
    userId: payload.sub.trim(),
    role: 'buyer',
    token,
  };
}

function verifyOperatorRequest(req) {
  const explicitMonitorToken = req.get('X-Monitor-Token');
  if (explicitMonitorToken) {
    if (safeTimingEqual(explicitMonitorToken.trim(), MONITOR_OPERATOR_TOKEN)) {
      return { role: 'operator', sub: 'teduh-operator' };
    }
    const verified = verifySignedToken(explicitMonitorToken.trim());
    if (verified && verified.role === 'operator') return verified;
    return null;
  }

  const authHeader = req.get('Authorization') || '';
  if (/^Bearer\s+/i.test(authHeader)) {
    const raw = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (safeTimingEqual(raw, MONITOR_OPERATOR_TOKEN)) {
      return { role: 'operator', sub: 'teduh-operator' };
    }
    const verified = verifySignedToken(raw);
    if (verified && verified.role === 'operator') return verified;
    return null;
  }

  if (/^Basic\s+/i.test(authHeader)) {
    try {
      const decoded = Buffer.from(authHeader.replace(/^Basic\s+/i, '').trim(), 'base64').toString('utf8');
      const [, pass] = decoded.split(':');
      if (pass && safeTimingEqual(pass, MONITOR_OPERATOR_TOKEN)) {
        return { role: 'operator', sub: 'teduh-operator' };
      }
    } catch {
      return null;
    }
  }

  const cookies = parseCookies(req.get('Cookie'));
  if (cookies.teduh_monitor_session) {
    const raw = cookies.teduh_monitor_session;
    if (safeTimingEqual(raw, MONITOR_OPERATOR_TOKEN)) {
      return { role: 'operator', sub: 'teduh-operator' };
    }
    const verified = verifySignedToken(raw);
    if (verified && verified.role === 'operator') return verified;
  }

  return null;
}

function computePaymentSignature(idempotencyKey, userId) {
  const normKey = String(idempotencyKey || '').trim().toLowerCase();
  const cleanUser = String(userId || '').trim();
  return crypto
    .createHmac('sha256', PAYMENT_WEBHOOK_SECRET)
    .update(`${normKey}:${cleanUser}`)
    .digest('hex');
}

function verifyPaymentSignature(idempotencyKey, userId, signature) {
  if (!signature || typeof signature !== 'string') return false;
  const expected = computePaymentSignature(idempotencyKey, userId);
  return safeTimingEqual(signature.trim().toLowerCase(), expected);
}

module.exports = {
  AUTH_SECRET,
  PAYMENT_WEBHOOK_SECRET,
  MONITOR_OPERATOR_TOKEN,
  CONTROL_CHAR_REGEX,
  hasControlChars,
  isValidUserId,
  signBuyerToken,
  signOperatorToken,
  verifySignedToken,
  verifyBuyerRequest,
  verifyOperatorRequest,
  computePaymentSignature,
  verifyPaymentSignature,
};
