'use strict';
const { createHash } = require('node:crypto');

const recoveredOrdersSql = `
SELECT json_build_object(
  'key', o.idempotency_key, 'orderId', o.id::text, 'userId', o.user_id,
  'paymentMethod', o.payment_method, 'paymentSimulation', to_jsonb(o)->>'payment_simulation', 'totalAmount', o.total_amount::text,
  'status', o.status, 'deliveryAddress', o.delivery_address,
  'items', coalesce((SELECT json_agg(json_build_object('product_id', i.product_id,
    'quantity', i.quantity, 'unit_price', i.unit_price::text) ORDER BY i.product_id)
    FROM order_items i WHERE i.order_id = o.id), '[]'::json))
FROM orders o ORDER BY o.id`;

const ordered = (items) => items.slice().sort((a, b) => a.product_id - b.product_id);
const itemKeys = (items) => JSON.stringify(ordered(items).map((item) => [item.product_id, item.quantity]));
const prices = (items) => JSON.stringify(ordered(items).map((item) => [item.product_id, item.unit_price]));
const money = /^\d+\.\d{2}$/;
const isMoney = (value) => typeof value === 'string' && money.test(value);

function complete(snapshot) {
  return snapshot && Number.isInteger(snapshot.userId) && typeof snapshot.paymentMethod === 'string' &&
    isMoney(snapshot.totalAmount) && snapshot.status === 'CONFIRMED' &&
    /^[0-9a-f]{64}$/.test(snapshot.addressSha256) && Array.isArray(snapshot.items) &&
    snapshot.items.length > 0 && snapshot.items.every((item) =>
      Number.isInteger(item.product_id) && Number.isInteger(item.quantity) && isMoney(item.unit_price));
}

function compareAcknowledgements(acked, restored) {
  const recovered = new Map(restored.map((row) => [row.key, row]));
  const missing = [];
  const mismatches = [];
  const unverified = [];
  const verified = [];
  for (const ack of acked) {
    const row = recovered.get(ack.key);
    if (!row) { missing.push(ack); continue; }
    const fields = [];
    if (String(row.orderId) !== String(ack.orderId)) fields.push('order_id');
    if (itemKeys(row.items) !== itemKeys(ack.items)) fields.push('requested_items');
    const snapshot = ack.snapshot;
    const comparable = complete(snapshot);
    if (comparable) {
      if (row.userId !== snapshot.userId) fields.push('user_id');
      if (row.paymentMethod !== snapshot.paymentMethod) fields.push('payment_method');
      if (snapshot.paymentSimulation && row.paymentSimulation !== snapshot.paymentSimulation) fields.push('payment_simulation');
      if (row.totalAmount !== snapshot.totalAmount) fields.push('total_amount');
      if (row.status !== snapshot.status) fields.push('status');
      if (typeof row.deliveryAddress !== 'string' ||
          createHash('sha256').update(row.deliveryAddress).digest('hex') !== snapshot.addressSha256) fields.push('delivery_address');
      if (itemKeys(row.items) !== itemKeys(snapshot.items)) fields.push('ack_items');
      if (prices(row.items) !== prices(snapshot.items)) fields.push('unit_prices');
    }
    if (fields.length) mismatches.push({ key: ack.key, at: ack.at, fields });
    else if (!comparable) unverified.push({ key: ack.key, at: ack.at });
    else verified.push({ key: ack.key, at: ack.at });
  }
  return { missing, mismatches, unverified, verified };
}

function recoveryTimingVerdict(rtoSeconds, rpoBoundaryAgeSeconds) {
  function assess(measured, maximum) {
    if (!Number.isFinite(measured) || measured < 0) return 'UNVERIFIED';
    return measured <= maximum ? 'PASS' : 'FAIL';
  }
  return { rto: assess(rtoSeconds, 300), rpo: assess(rpoBoundaryAgeSeconds, 60) };
}

module.exports = { compareAcknowledgements, recoveredOrdersSql, recoveryTimingVerdict };
