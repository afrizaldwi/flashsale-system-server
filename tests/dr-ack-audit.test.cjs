'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const {
  compareAcknowledgements,
  assertRecoveryAcknowledgements,
  recoveryTimingVerdict,
} = require('../scripts/dr-ack-audit.cjs');

function makeOrder({ key, orderId, userId = 1001, paymentMethod = 'QRIS', paymentSimulation = 'SIMULATED_PAID', address = 'Jl. Raya Site S 1', items }) {
  const lineItems = items || [
    { product_id: 1, quantity: 1, unit_price: '20.00' },
    { product_id: 2, quantity: 2, unit_price: '30.00' },
  ];
  const total = lineItems.reduce((sum, it) => sum + Number(it.unit_price) * it.quantity, 0).toFixed(2);
  const stored = {
    key,
    orderId: String(orderId),
    userId,
    paymentMethod,
    paymentSimulation,
    totalAmount: total,
    deliveryAddress: address,
    status: 'CONFIRMED',
    items: lineItems,
  };
  const ack = {
    at: '2026-11-26T22:00:00.000Z',
    kind: 'checkout',
    status: 201,
    key,
    orderId: String(orderId),
    items: lineItems.slice().reverse().map((it) => ({ product_id: it.product_id, quantity: it.quantity })),
    snapshot: {
      userId,
      paymentMethod,
      paymentSimulation,
      totalAmount: total,
      status: 'CONFIRMED',
      addressSha256: createHash('sha256').update(address).digest('hex'),
      items: lineItems.map((it) => ({ ...it })),
    },
  };
  return { stored, ack };
}

const preFixture = makeOrder({ key: '11111111-1111-4111-8111-111111111111', orderId: '1000000000001', userId: 4001 });
const postFixture = makeOrder({ key: '22222222-2222-4222-8222-222222222222', orderId: '2000000000001', userId: 4002 });

test('1. identical expected and recovered pre-cut + post-cut records pass strict verifier (unordered items & numeric format canonicalization)', () => {
  const preAck = structuredClone(preFixture.ack);
  preAck.snapshot.totalAmount = 80; // numeric form canonicalizes identically to '80.00'
  preAck.snapshot.items = preAck.snapshot.items.map((x) => ({ ...x, unit_price: Number(x.unit_price) }));
  const res = assertRecoveryAcknowledgements({
    preCutAcked: [preAck],
    postCutAcked: [postFixture.ack],
    restored: [preFixture.stored, postFixture.stored],
  });
  assert.equal(res.ok, true);
  assert.equal(res.cmpPre.verified.length, 1);
  assert.equal(res.cmpPost.verified.length, 1);
});

test('2. missing pre-cut order causes strict verification failure', () => {
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [preFixture.ack],
      postCutAcked: [postFixture.ack],
      restored: [postFixture.stored],
    }),
    /missing pre-cut acknowledged orders/,
  );
});

test('3. missing post-cut order causes strict verification failure', () => {
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [preFixture.ack],
      postCutAcked: [postFixture.ack],
      restored: [preFixture.stored],
    }),
    /missing post-cut acknowledged orders/,
  );
});

test('4. modified pre-cut payload causes strict failure (regression for prior cmpPre.mismatches omission)', () => {
  const tamperedPre = structuredClone(preFixture.stored);
  tamperedPre.totalAmount = '99.00';
  tamperedPre.paymentMethod = 'BANK_TRANSFER';
  tamperedPre.deliveryAddress = 'Tampered Address';
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [preFixture.ack],
      postCutAcked: [postFixture.ack],
      restored: [tamperedPre, postFixture.stored],
    }),
    /pre-cut payload mismatches/,
  );
});

test('5. modified post-cut payload causes strict failure', () => {
  const tamperedPost = structuredClone(postFixture.stored);
  tamperedPost.totalAmount = '999.00';
  tamperedPost.status = 'CANCELLED';
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [preFixture.ack],
      postCutAcked: [postFixture.ack],
      restored: [preFixture.stored, tamperedPost],
    }),
    /post-cut payload mismatches/,
  );
});

test('6. incorrect customer ownership (user_id mismatch) fails strict verification', () => {
  const wrongOwner = structuredClone(preFixture.stored);
  wrongOwner.userId = 9999;
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [preFixture.ack],
      postCutAcked: [postFixture.ack],
      restored: [wrongOwner, postFixture.stored],
    }),
    /user_id/,
  );
});

test('7. incorrect order item (product_id mismatch) fails strict verification', () => {
  const wrongItem = structuredClone(preFixture.stored);
  wrongItem.items[1].product_id = 8;
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [preFixture.ack],
      postCutAcked: [postFixture.ack],
      restored: [wrongItem, postFixture.stored],
    }),
    /requested_items/,
  );
});

test('8. incorrect quantity fails strict verification', () => {
  const wrongQty = structuredClone(preFixture.stored);
  wrongQty.items[0].quantity = 5;
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [preFixture.ack],
      postCutAcked: [postFixture.ack],
      restored: [wrongQty, postFixture.stored],
    }),
    /requested_items/,
  );
});

test('9. duplicate idempotency key in ledger or restored database fails strict verification', () => {
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [preFixture.ack, preFixture.ack],
      postCutAcked: [postFixture.ack],
      restored: [preFixture.stored, postFixture.stored],
    }),
    /duplicate pre-cut ACK keys/,
  );
  const dupRestored = structuredClone(preFixture.stored);
  dupRestored.orderId = '1000000000999';
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [preFixture.ack],
      postCutAcked: [postFixture.ack],
      restored: [preFixture.stored, dupRestored, postFixture.stored],
    }),
    /duplicate restored keys/,
  );
});

test('10. missing required snapshot fields cannot be silently skipped in strict verification', () => {
  const { snapshot: _omitted, ...sparseAck } = preFixture.ack;
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [sparseAck],
      postCutAcked: [postFixture.ack],
      restored: [preFixture.stored, postFixture.stored],
    }),
    /missing complete snapshot fields/,
  );
  // Legacy non-strict mode continues distinguishing unverified records cleanly
  const legacyRes = compareAcknowledgements([sparseAck], [preFixture.stored]);
  assert.equal(legacyRes.unverified.length, 1);
  assert.equal(legacyRes.verified.length, 0);
});

test('11. unexpected empty acknowledgement set fails strict verification (cannot report false zero-loss pass)', () => {
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [],
      postCutAcked: [postFixture.ack],
      restored: [postFixture.stored],
    }),
    /unexpected empty pre-cut acknowledgement set/,
  );
  assert.throws(
    () => assertRecoveryAcknowledgements({
      preCutAcked: [preFixture.ack],
      postCutAcked: [],
      restored: [preFixture.stored],
    }),
    /unexpected empty post-cut acknowledgement set/,
  );
});

test('12. preserves independent RTO/RPO timing verdicts and null/NaN UNVERIFIED guard', () => {
  assert.deepEqual(recoveryTimingVerdict(300, 60), { rto: 'PASS', rpo: 'PASS' });
  assert.deepEqual(recoveryTimingVerdict(300.001, 59), { rto: 'FAIL', rpo: 'PASS' });
  assert.deepEqual(recoveryTimingVerdict(299, 60.001), { rto: 'PASS', rpo: 'FAIL' });
  assert.deepEqual(recoveryTimingVerdict(12.821, null), { rto: 'PASS', rpo: 'UNVERIFIED' });
  assert.deepEqual(recoveryTimingVerdict(NaN, -1), { rto: 'UNVERIFIED', rpo: 'UNVERIFIED' });
});
