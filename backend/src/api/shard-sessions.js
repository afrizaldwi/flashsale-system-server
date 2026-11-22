'use strict';

const { uuid } = require('./checkout');

const roles = ['a', 'b', 'coordinator'];
function branchId(key, role) {
  if (!uuid.test(key) || !roles.includes(role)) throw new Error('Invalid checkout branch identity');
  return `fs_write_v1_${key}_${role}`;
}

async function withSession(pool, callback) {
  const client = await pool.connect();
  let broken = false;
  let transaction = false;
  let locked = false;
  const onError = () => { broken = true; };
  client.on('error', onError);
  const query = (sql, values) => {
    if (broken) throw new Error('Pinned PostgreSQL checkout session lost');
    return client.query(sql, values);
  };
  const begin = async () => {
    // The response can be lost after the server has entered the transaction.
    transaction = true;
    await query('BEGIN');
  };
  const finish = async (sql) => {
    await query(sql);
    transaction = false;
  };
  const rollback = async () => {
    if (transaction) await finish('ROLLBACK');
  };
  const lock = async (value, namespace, tryOnly = false) => {
    locked = true;
    const procedure = tryOnly ? 'pg_try_advisory_lock' : 'pg_advisory_lock';
    const result = await query(`SELECT ${procedure}(hashtextextended($1,$2)) AS acquired`, [value, namespace]);
    return !tryOnly || result.rows[0].acquired;
  };
  try {
    return await callback({ query, begin, finish, rollback, lock });
  } finally {
    try {
      await rollback();
      if (locked) await query('SELECT pg_advisory_unlock_all()');
    } catch {
      broken = true;
    }
    client.removeListener('error', onError);
    client.release(broken);
  }
}

async function assertNode(session, fixture, role) {
  const { rows: [node] } = await session.query(`SELECT fixture_id, role,
    NOT pg_is_in_recovery() AND current_setting('transaction_read_only')='off'
    AND current_setting('max_prepared_transactions')::int > 0
    AND current_setting('synchronous_commit')='on' AS writable FROM fs_dist.identity`);
  if (!node?.writable || node.fixture_id !== fixture || node.role !== role) {
    throw new Error('Unrecognized or unavailable prepared-transaction participant');
  }
}

module.exports = { roles, branchId, withSession, assertNode };
