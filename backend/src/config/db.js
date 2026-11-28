'use strict';

const { Pool } = require('pg');

const writerPort = Number(process.env.POSTGRES_PORT || 5432);

function makePool(host, max, connectionString, port = writerPort) {
  const pool = new Pool({
    connectionString,
    host,
    port,
    database: process.env.POSTGRES_DB || 'flashsale_db',
    user: process.env.POSTGRES_USER || 'postgres',
    password: process.env.POSTGRES_PASSWORD,
    max,
    connectionTimeoutMillis: 1500,
    idleTimeoutMillis: 10000,
    statement_timeout: 3000,
    options: '-c lock_timeout=2000',
  });
  pool.on('error', (error) => console.error('Idle database connection', error.code || error.name));
  return pool;
}

// Pool size untuk writer utama (single-primary mode).
// Nilai default 10 untuk normal deployment; naikkan ke 20-25 saat flash sale.
// Rumus aman: jangan melebihi max_connections PostgreSQL dibagi total backend instance.
const cap = Number(process.env.CHECKOUT_FIXTURE_POOL || 10);
if (!Number.isInteger(cap) || cap < 5 || cap > 50) throw Error('CHECKOUT_FIXTURE_POOL harus antara 5 dan 50');
const pool = makePool(process.env.POSTGRES_HOST, cap, process.env.DATABASE_URL);
const readerPort = Number(process.env.POSTGRES_READ_PORT || writerPort);
const readers = (process.env.POSTGRES_READ_HOSTS || '').split(',').map((host) => host.trim())
  .filter(Boolean).map((host) => ({ host, pool: makePool(host, 3, undefined, readerPort) }));
const maxLag = Number(process.env.MAX_REPLAY_LAG_BYTES || 1048576);
const walSampleMs = 250;
let nextReader = 0;

function createWalSampler(read, interval, now = () => performance.now()) {
  let value;
  let sampledAt = -Infinity;
  let pending;
  return async function sample() {
    if (now() - sampledAt < interval) return value;
    if (!pending) {
      pending = Promise.resolve().then(read).then((result) => {
        value = result;
        sampledAt = now();
        return value;
      }).finally(() => { pending = undefined; });
    }
    return pending;
  };
}

const primaryWal = createWalSampler(async () => {
  try {
    return (await pool.query('SELECT pg_current_wal_lsn() AS lsn')).rows[0].lsn;
  } catch (error) {
    // Preserve degraded reads on writer outage. A failed sample never reuses an old LSN.
    if (isTransientDbError(error) || error.code === '57014') return null;
    throw error;
  }
}, walSampleMs);

function isTransientDbError(error) {
  return /^(08|57P0)/.test(error.code || '') ||
    ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ETIMEDOUT',
      '53300', '55P03', '40001'].includes(error.code) ||
    /connection terminated|timeout exceeded when trying to connect|connection timeout/i.test(error.message);
}

function databaseFailureKind(error) {
  if (error.message === 'timeout exceeded when trying to connect') return 'pool_wait_timeout';
  if (error.message === 'Connection terminated due to connection timeout') return 'connect_timeout';
  if (error.message === 'Primary catalog fallback saturated') return 'catalog_fallback_saturated';
  switch (error.code) {
    case '55P03': return 'lock_timeout';
    case '57014': return /statement timeout/i.test(error.message) ? 'statement_timeout' : 'statement_canceled';
    case '40P01': return 'deadlock';
    case '53300': return 'connection_limit';
    case '25006': return 'read_only';
    default: return isTransientDbError(error) ? 'connection_error' : 'other';
  }
}

async function checkDbHealth() {
  try {
    return (await pool.query(`SELECT NOT pg_is_in_recovery()
      AND current_setting('transaction_read_only') = 'off'
      AND to_regclass('public.order_items') IS NOT NULL AS writable`)).rows[0].writable;
  } catch {
    return false;
  }
}

async function readCatalog(query) {
  if (!readers.length) return { source: 'primary', rows: (await pool.query(query)).rows };
  const primary = await primaryWal();
  const offset = nextReader++ % readers.length;
  for (let index = 0; index < readers.length; index++) {
    const reader = readers[(offset + index) % readers.length];
    try {
      const { rows: [role] } = await reader.pool.query(`
        SELECT pg_is_in_recovery() AS standby,
          CASE WHEN $1::pg_lsn IS NOT NULL THEN
            pg_wal_lsn_diff(greatest($1::pg_lsn, pg_last_wal_receive_lsn()), pg_last_wal_replay_lsn())::text
          END AS lag`,
      [primary]);
      if (role.standby && (primary ? role.lag !== null && Number(role.lag) <= maxLag : true)) {
        return { source: primary ? reader.host : reader.host + '-degraded',
          lag: role.lag === null ? null : Math.max(0, Number(role.lag)),
          rows: (await reader.pool.query(query)).rows };
      }
    } catch (error) {
      if (!isTransientDbError(error) && error.code !== '57014') throw error;
    }
  }
  if (pool.waitingCount >= 5) {
    const error = new Error('Primary catalog fallback saturated');
    error.code = '53300';
    throw error;
  }
  return { source: 'primary-fallback', rows: (await pool.query(query)).rows };
}

function closePools() {
  return Promise.all([pool.end(), ...readers.map((reader) => reader.pool.end())]);
}

module.exports = { pool, makePool, checkDbHealth, isTransientDbError, databaseFailureKind, readCatalog, closePools, createWalSampler };
