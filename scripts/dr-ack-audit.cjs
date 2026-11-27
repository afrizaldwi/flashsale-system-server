'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const recoveredOrdersSql = `
SELECT json_build_object(
  'key', o.idempotency_key,
  'orderId', o.id::text,
  'receiptId', to_jsonb(o)->>'receipt_id',
  'userId', o.user_id,
  'paymentMethod', o.payment_method,
  'paymentSimulation', to_jsonb(o)->>'payment_simulation',
  'totalAmount', o.total_amount::text,
  'status', o.status,
  'deliveryAddress', o.delivery_address,
  'createdAt', to_jsonb(o)->>'created_at',
  'items', coalesce((
    SELECT json_agg(json_build_object(
      'product_id', i.product_id,
      'quantity', i.quantity,
      'unit_price', i.unit_price::text
    ) ORDER BY i.product_id)
    FROM order_items i WHERE i.order_id = o.id
  ), '[]'::json)
)
FROM orders o ORDER BY o.id`;

const moneyRe = /^\d+\.\d{2}$/;

function canonicalMoney(value) {
  if (typeof value === 'string' && moneyRe.test(value.trim())) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return value.toFixed(2);
  if (typeof value === 'string' && /^\d+(\.\d{1,2})?$/.test(value.trim())) {
    return Number(value.trim()).toFixed(2);
  }
  return null;
}

function isMoney(value) {
  const m = canonicalMoney(value);
  return typeof m === 'string' && moneyRe.test(m);
}

const ordered = (items) => (Array.isArray(items) ? items.slice().sort((a, b) => Number(a.product_id) - Number(b.product_id)) : []);
const itemKeys = (items) => JSON.stringify(ordered(items).map((item) => [Number(item.product_id), Number(item.quantity)]));
const prices = (items) => JSON.stringify(ordered(items).map((item) => [Number(item.product_id), canonicalMoney(item.unit_price)]));

function complete(snapshot) {
  return Boolean(
    snapshot &&
    Number.isInteger(Number(snapshot.userId)) &&
    Number(snapshot.userId) > 0 &&
    typeof snapshot.paymentMethod === 'string' &&
    snapshot.paymentMethod.length > 0 &&
    isMoney(snapshot.totalAmount) &&
    snapshot.status === 'CONFIRMED' &&
    typeof snapshot.addressSha256 === 'string' &&
    /^[0-9a-f]{64}$/i.test(snapshot.addressSha256) &&
    Array.isArray(snapshot.items) &&
    snapshot.items.length > 0 &&
    snapshot.items.every((item) =>
      Number.isInteger(Number(item.product_id)) &&
      Number(item.product_id) > 0 &&
      Number.isInteger(Number(item.quantity)) &&
      Number(item.quantity) > 0 &&
      isMoney(item.unit_price)),
  );
}

function compareAcknowledgements(acked, restored, options = {}) {
  const strict = Boolean(options.strict || options.requireCompleteSnapshots);
  const ackList = Array.isArray(acked) ? acked : [];
  const restList = Array.isArray(restored) ? restored : [];

  const seenAckKeys = new Set();
  const duplicateAckKeys = [];
  for (const ack of ackList) {
    if (seenAckKeys.has(ack.key)) duplicateAckKeys.push(ack.key);
    seenAckKeys.add(ack.key);
  }

  const recovered = new Map();
  const duplicateRestoredKeys = [];
  const seenOrderIds = new Set();
  const duplicateOrderIds = [];
  for (const row of restList) {
    if (recovered.has(row.key)) duplicateRestoredKeys.push(row.key);
    else recovered.set(row.key, row);
    const oid = String(row.orderId);
    if (seenOrderIds.has(oid)) duplicateOrderIds.push(oid);
    seenOrderIds.add(oid);
  }

  const missing = [];
  const mismatches = [];
  const unverified = [];
  const incompleteSnapshots = [];
  const verified = [];

  for (const ack of ackList) {
    const row = recovered.get(ack.key);
    if (!row) {
      missing.push(ack);
      continue;
    }
    const fields = [];
    if (String(row.orderId) !== String(ack.orderId)) fields.push('order_id');
    if (ack.receiptId && row.receiptId && String(row.receiptId) !== String(ack.receiptId)) fields.push('receipt_id');
    if (itemKeys(row.items) !== itemKeys(ack.items)) fields.push('requested_items');

    const snapshot = ack.snapshot;
    const comparable = complete(snapshot);
    if (comparable) {
      if (Number(row.userId) !== Number(snapshot.userId)) fields.push('user_id');
      if (row.paymentMethod !== snapshot.paymentMethod) fields.push('payment_method');
      if (snapshot.paymentSimulation && row.paymentSimulation !== snapshot.paymentSimulation) fields.push('payment_simulation');
      if (canonicalMoney(row.totalAmount) !== canonicalMoney(snapshot.totalAmount)) fields.push('total_amount');
      if (row.status !== snapshot.status) fields.push('status');
      if (
        typeof row.deliveryAddress !== 'string' ||
        createHash('sha256').update(row.deliveryAddress).digest('hex').toLowerCase() !== String(snapshot.addressSha256).toLowerCase()
      ) {
        fields.push('delivery_address');
      }
      if (itemKeys(row.items) !== itemKeys(snapshot.items)) fields.push('ack_items');
      if (prices(row.items) !== prices(snapshot.items)) fields.push('unit_prices');
      if (snapshot.receiptId && row.receiptId && String(row.receiptId) !== String(snapshot.receiptId)) fields.push('receipt_id');
    } else {
      incompleteSnapshots.push({ key: ack.key, at: ack.at, orderId: ack.orderId });
      if (strict) fields.push('incomplete_snapshot');
    }

    if (fields.length) mismatches.push({ key: ack.key, orderId: ack.orderId, at: ack.at, fields });
    else if (!comparable) unverified.push({ key: ack.key, orderId: ack.orderId, at: ack.at });
    else verified.push({ key: ack.key, orderId: ack.orderId, at: ack.at });
  }

  return {
    expectedCount: ackList.length,
    recoveredCount: restList.length,
    missing,
    mismatches,
    unverified,
    incompleteSnapshots,
    verified,
    duplicateAckKeys,
    duplicateRestoredKeys,
    duplicateOrderIds,
  };
}

function assertRecoveryAcknowledgements({
  preCutAcked,
  postCutAcked,
  restored,
  allowEmptyPre = false,
  allowEmptyPost = false,
  label = 'recovery',
}) {
  assert(Array.isArray(preCutAcked), `${label}: preCutAcked must be an array`);
  assert(Array.isArray(postCutAcked), `${label}: postCutAcked must be an array`);
  assert(Array.isArray(restored), `${label}: restored must be an array`);
  if (!allowEmptyPre) assert(preCutAcked.length > 0, `${label}: unexpected empty pre-cut acknowledgement set`);
  if (!allowEmptyPost) assert(postCutAcked.length > 0, `${label}: unexpected empty post-cut acknowledgement set`);

  const cmpPre = compareAcknowledgements(preCutAcked, restored, { strict: true });
  const cmpPost = compareAcknowledgements(postCutAcked, restored, { strict: true });

  assert.equal(cmpPre.duplicateAckKeys.length, 0, `${label}: duplicate pre-cut ACK keys: ${cmpPre.duplicateAckKeys.slice(0, 5).join(',')}`);
  assert.equal(cmpPost.duplicateAckKeys.length, 0, `${label}: duplicate post-cut ACK keys: ${cmpPost.duplicateAckKeys.slice(0, 5).join(',')}`);
  assert.equal(cmpPre.duplicateRestoredKeys.length, 0, `${label}: duplicate restored keys in DB: ${cmpPre.duplicateRestoredKeys.slice(0, 5).join(',')}`);
  assert.equal(cmpPre.duplicateOrderIds.length, 0, `${label}: duplicate restored order IDs in DB: ${cmpPre.duplicateOrderIds.slice(0, 5).join(',')}`);
  assert.equal(cmpPre.incompleteSnapshots.length, 0, `${label}: pre-cut records missing complete snapshot fields (${cmpPre.incompleteSnapshots.length})`);
  assert.equal(cmpPost.incompleteSnapshots.length, 0, `${label}: post-cut records missing complete snapshot fields (${cmpPost.incompleteSnapshots.length})`);
  assert.equal(cmpPre.missing.length, 0, `${label}: missing pre-cut acknowledged orders (${cmpPre.missing.length})`);
  assert.equal(cmpPost.missing.length, 0, `${label}: missing post-cut acknowledged orders (${cmpPost.missing.length})`);
  assert.equal(cmpPre.mismatches.length, 0, `${label}: pre-cut payload mismatches (${cmpPre.mismatches.length}): ${JSON.stringify(cmpPre.mismatches.slice(0, 3))}`);
  assert.equal(cmpPost.mismatches.length, 0, `${label}: post-cut payload mismatches (${cmpPost.mismatches.length}): ${JSON.stringify(cmpPost.mismatches.slice(0, 3))}`);
  assert.equal(cmpPre.verified.length, preCutAcked.length, `${label}: pre-cut verified count != expected`);
  assert.equal(cmpPost.verified.length, postCutAcked.length, `${label}: post-cut verified count != expected`);

  return { ok: true, cmpPre, cmpPost };
}

function recoveryTimingVerdict(rtoSeconds, rpoBoundaryAgeSeconds) {
  function assess(measured, maximum) {
    if (!Number.isFinite(measured) || measured < 0 || measured === null) return 'UNVERIFIED';
    return measured <= maximum ? 'PASS' : 'FAIL';
  }
  return { rto: assess(rtoSeconds, 300), rpo: assess(rpoBoundaryAgeSeconds, 60) };
}

module.exports = {
  compareAcknowledgements,
  assertRecoveryAcknowledgements,
  recoveredOrdersSql,
  recoveryTimingVerdict,
  complete,
  canonicalMoney,
};
