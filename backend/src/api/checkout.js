'use strict';

const { createHash } = require('node:crypto');
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const methods = new Set(['BANK_TRANSFER', 'E_WALLET', 'QRIS']);
const positiveInt = (value) => Number.isInteger(value) && value > 0 && value <= 2147483647;

class CheckoutError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function normalize(key, body) {
  if (!uuid.test(key || '') || !positiveInt(body?.user_id) || !methods.has(body.payment_method) ||
      !Array.isArray(body.items) || !body.items.length || body.items.length > 8) {
    throw new CheckoutError(400, 'INVALID_CHECKOUT');
  }
  if (body.address_id !== undefined && body.address_id !== 'default') throw new CheckoutError(400, 'INVALID_ADDRESS');
  const items = body.items.map((item) => {
    if (!positiveInt(item?.product_id) || !positiveInt(item.quantity) || item.quantity > 100) {
      throw new CheckoutError(400, 'INVALID_ITEM');
    }
    return { product_id: item.product_id, quantity: item.quantity };
  }).sort((a, b) => a.product_id - b.product_id);
  if (new Set(items.map((item) => item.product_id)).size !== items.length) {
    throw new CheckoutError(400, 'DUPLICATE_PRODUCT');
  }
  return { user_id: body.user_id, payment_method: body.payment_method, items };
}

const orderSelect = `
  SELECT o.id, o.user_id, u.name AS user_name, o.idempotency_key, o.delivery_address,
         o.payment_method, o.payment_simulation, o.total_amount, o.status, o.created_at,
         (SELECT json_agg(json_build_object('product_id', i.product_id, 'name', p.name,
           'quantity', i.quantity, 'unit_price', i.unit_price::text) ORDER BY i.product_id)
          FROM order_items i JOIN products p ON p.id = i.product_id
          WHERE i.order_id = o.id) AS items
  FROM orders o JOIN users u ON u.id = o.user_id`;

async function checkout(pool, rawKey, body, mark, trace, authority) {
  const { user_id, payment_method, items } = normalize(rawKey, body);
  const key = rawKey.toLowerCase();
  mark?.('canonicalize');
  const connection = pool.connect();
  const client = await (mark ? connection.finally(() => mark('pool')) : connection);
  const started = trace ? performance.now() : 0;
  const transaction = trace ? {
    async query(...args) {
      const sentAt = performance.now();
      try {
        return await client.query(...args);
      } finally {
        trace.queriesMs.push(performance.now() - sentAt);
      }
    },
  } : client;
  let discard = false;
  try {
    await transaction.query('BEGIN');
    mark?.('begin');
    if (authority) await authority.fence(transaction);
    const result = await checkoutInTransaction(transaction, key, { user_id, payment_method, items },
      mark, undefined, authority?.reserveKey);
    await transaction.query('COMMIT');
    mark?.('commit');
    return result;
  } catch (error) {
    try { await transaction.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    if (trace) trace.transactionMs = performance.now() - started;
    client.release(discard);
  }
}

async function checkoutInTransaction(client, key, body, mark, recoveryOrderId, reserveKey) {
    const { user_id, payment_method, items } = body;
    const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
    mark?.('advisoryLock');
    const optimized = process.env.CHECKOUT_OPTIMIZED === 'yes';
    const existing = optimized ? await client.query(`
      SELECT (SELECT request_hash FROM orders WHERE idempotency_key=$1) AS request_hash,
             (SELECT default_address FROM users WHERE id=$2) AS default_address`, [key, user_id]) :
      await client.query('SELECT request_hash FROM orders WHERE idempotency_key = $1', [key]);
    mark?.('idempotency');
    const duplicate = existing.rows[0]?.request_hash != null;
    if (duplicate && existing.rows[0].request_hash !== hash) {
      throw new CheckoutError(409, 'IDEMPOTENCY_CONFLICT');
    }
    if (!duplicate) {
      const created = await insertCart(client, key, hash, user_id, payment_method, items, mark,
        optimized ? existing.rows[0] : undefined, recoveryOrderId, reserveKey);
      if (created) return {duplicate:false, order:created};
    }
    const result = await client.query(orderSelect + ' WHERE o.idempotency_key = $1', [key]);
    mark?.('receipt');
    return { duplicate, order: result.rows[0] };
}

async function validateSaleAndQuota(client, userId, ids, items, products) {
  const { rows: [{ bought, now }] } = await client.query(`
    SELECT coalesce(jsonb_object_agg(product_id, quantity), '{}'::jsonb) AS bought,
      clock_timestamp() AS now
    FROM (
      SELECT i.product_id, sum(i.quantity) AS quantity
      FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.user_id = $1 AND i.product_id = ANY($2::int[]) GROUP BY i.product_id
    ) prior`, [userId, ids]);
  for (const [index, product] of products.entries()) {
    const { quantity } = items[index];
    if (now < product.sale_start_at || now >= product.sale_end_at) throw new CheckoutError(409, 'SALE_CLOSED');
    if (product.stock < quantity) throw new CheckoutError(409, 'SOLD_OUT');
    if ((bought[product.id] || 0) + quantity > product.max_per_user) {
      throw new CheckoutError(409, 'USER_LIMIT');
    }
  }
}

// Run this after the ordered product lock command, so Read Committed can see purchases
// committed while this checkout waited for those locks.
const guardedCartCtes = `
  prior AS (
    SELECT i.product_id, sum(i.quantity) AS bought
    FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE o.user_id = $1 AND i.product_id = ANY($6::int[])
    GROUP BY i.product_id
  ), checked_at AS MATERIALIZED (
    SELECT date_trunc('milliseconds', clock_timestamp()) AS ts
  ), verdicts AS (
    SELECT c.id, CASE
      WHEN t.ts < date_trunc('milliseconds', c.sale_start_at)
        OR t.ts >= date_trunc('milliseconds', c.sale_end_at) THEN 'SALE_CLOSED'
      WHEN c.stock < c.quantity THEN 'SOLD_OUT'
      WHEN coalesce(p.bought, 0) + c.quantity > c.max_per_user THEN 'USER_LIMIT'
    END AS reason
    FROM cart c LEFT JOIN prior p ON p.product_id = c.id CROSS JOIN checked_at t
  ), failure AS (
    SELECT reason FROM verdicts WHERE reason IS NOT NULL ORDER BY id LIMIT 1
  ),`;

async function insertCart(client, key, hash, userId, method, items, mark, buyer, recoveryOrderId, reserveKey) {
  const user = buyer || (await client.query('SELECT default_address FROM users WHERE id = $1', [userId])).rows[0];
  mark?.('buyer');
  if (user?.default_address == null) throw new CheckoutError(400, 'INVALID_USER');
  const ids = items.map((item) => item.product_id);
  const quantities = items.map((item) => item.quantity);
  const products = (await client.query(`
    SELECT id, stock, sale_start_at, sale_end_at, max_per_user
    FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [ids])).rows;
  mark?.('productLocks');
  if (products.length !== items.length) throw new CheckoutError(400, 'INVALID_PRODUCT');

  const inlineReceipt = process.env.CHECKOUT_INLINE_RECEIPT === 'yes';
  const guardedWrite = process.env.SESSION_SYNTHETIC_BUYERS === 'yes' &&
    process.env.CHECKOUT_R3_GUARDED_WRITE === 'yes' && !inlineReceipt && recoveryOrderId == null;
  if (!guardedWrite) {
    await validateSaleAndQuota(client, userId, ids, items, products);
    mark?.('saleAndQuota');
  }
  if (reserveKey) {
    await reserveKey();
    mark?.('globalKeyBinding');
  }
  const mutation = `
    UPDATE products p SET stock = p.stock - new_items.quantity, updated_at = now()
    FROM new_items WHERE p.id = new_items.product_id`;
  let writeResult = mutation;
  if (guardedWrite) {
    writeResult = `, inventory AS (${mutation} RETURNING p.id)
      SELECT (SELECT reason FROM failure) AS reason`;
  }
  if (inlineReceipt) {
    writeResult = `, inventory AS (${mutation} RETURNING p.id)
      SELECT o.id, o.user_id, u.name AS user_name, o.idempotency_key, o.delivery_address,
        o.payment_method, o.payment_simulation, o.total_amount, o.status, o.created_at,
        (SELECT json_agg(json_build_object('product_id',id,'name',name,'quantity',quantity,
          'unit_price',price::text) ORDER BY id) FROM cart) AS items
      FROM new_order o JOIN users u ON u.id=o.user_id`;
  }
  const values = [userId, key, hash, user.default_address, method, ids, quantities];
  if (recoveryOrderId != null) values.push(recoveryOrderId);
  const write = await client.query(`
    WITH cart AS (
      SELECT p.id, q.quantity, p.price, p.name${guardedWrite ? ', p.stock, p.sale_start_at, p.sale_end_at, p.max_per_user' : ''}
      FROM unnest($6::int[], $7::int[]) q(id, quantity)
      JOIN products p USING (id)
    ), ${guardedWrite ? guardedCartCtes : ''} new_order AS (
      INSERT INTO orders (user_id, idempotency_key, request_hash, delivery_address, payment_method, payment_simulation, total_amount${recoveryOrderId == null ? '' : ', id'})
      ${recoveryOrderId == null ? '' : 'OVERRIDING SYSTEM VALUE'}
      SELECT $1, $2, $3, $4, $5, 'SIMULATED_PAID', sum(price * quantity)${recoveryOrderId == null ? '' : ', $8::bigint'} FROM cart
      ${guardedWrite ? 'HAVING NOT EXISTS (SELECT 1 FROM failure)' : ''}
      RETURNING ${inlineReceipt ? '*' : 'id'}
    ), new_items AS (
      INSERT INTO order_items (order_id, product_id, quantity, unit_price)
      SELECT new_order.id, cart.id, cart.quantity, cart.price
      FROM new_order CROSS JOIN cart
      RETURNING product_id, quantity
    )
    ${writeResult}`, values);
  mark?.(guardedWrite ? 'guardedWrite' : 'writes');
  if (guardedWrite && write.rows[0].reason) throw new CheckoutError(409, write.rows[0].reason);
  if (inlineReceipt) return write.rows[0];
}

module.exports = { checkout, checkoutInTransaction, CheckoutError, normalize, orderSelect, positiveInt, uuid };
