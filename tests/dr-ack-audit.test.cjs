'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { compareAcknowledgements, recoveryTimingVerdict } = require('../scripts/dr-ack-audit.cjs');

const stored = {
  key: 'order-key', orderId: '9007199254740993', userId: 1, paymentMethod: 'QRIS', totalAmount: '80.00',
  deliveryAddress: 'Address fixture', status: 'CONFIRMED',
  items: [{ product_id: 1, quantity: 1, unit_price: '20.00' }, { product_id: 2, quantity: 2, unit_price: '30.00' }],
};
const ack = {
  key: stored.key, orderId: stored.orderId, at: '2026-11-20T00:00:00.000Z',
  items: [{ product_id: 2, quantity: 2 }, { product_id: 1, quantity: 1 }],
  snapshot: { ...stored, addressSha256: createHash('sha256').update(stored.deliveryAddress).digest('hex') },
};

test('verifies exact saved prices, totals, contract fields, and unordered cart lines', () => {
  const result = compareAcknowledgements([ack], [stored]);
  assert.equal(result.verified.length, 1);
  assert.equal(result.missing.length + result.mismatches.length + result.unverified.length, 0);
});

test('reports changed fields including money, delivery snapshot, and order ID', () => {
  const changed = structuredClone(stored);
  changed.paymentMethod = 'BANK_TRANSFER';
  changed.deliveryAddress = 'Different address fixture';
  changed.items[0].unit_price = '21.00';
  changed.totalAmount = '81.00';
  changed.orderId = '9007199254740994';
  assert.deepEqual(compareAcknowledgements([ack], [changed]).mismatches[0].fields,
    ['order_id', 'payment_method', 'total_amount', 'delivery_address', 'unit_prices']);
});

test('keeps missing orders and historical sparse records distinct from verified orders', () => {
  const { snapshot, ...legacy } = ack;
  assert.equal(compareAcknowledgements([legacy], []).missing.length, 1);
  const result = compareAcknowledgements([legacy], [stored]);
  assert.equal(result.unverified.length, 1);
  assert.equal(result.verified.length, 0);
  assert.deepEqual(compareAcknowledgements([legacy], [{ ...stored, items: [] }]).mismatches[0].fields, ['requested_items']);
});

test('enforces independent RTO and RPO timing targets and rejects missing measurements', () => {
  assert.deepEqual(recoveryTimingVerdict(300, 60), { rto: 'PASS', rpo: 'PASS' });
  assert.deepEqual(recoveryTimingVerdict(300.001, 59), { rto: 'FAIL', rpo: 'PASS' });
  assert.deepEqual(recoveryTimingVerdict(299, 60.001), { rto: 'PASS', rpo: 'FAIL' });
  assert.deepEqual(recoveryTimingVerdict(12.821, null), { rto: 'PASS', rpo: 'UNVERIFIED' });
  assert.deepEqual(recoveryTimingVerdict(NaN, -1), { rto: 'UNVERIFIED', rpo: 'UNVERIFIED' });
});
