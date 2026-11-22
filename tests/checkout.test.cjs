const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { normalize } = require('../backend/src/api/checkout');
const base = process.env.FIXTURE_URL;
const checkoutBody = (user_id, ids) => ({ user_id, payment_method: 'QRIS',
  items: ids.map((product_id) => ({ product_id, quantity: 1 })) });

test('validates keys, item limits, payment and duplicate product IDs', () => {
  const valid = checkoutBody(1, [8, 7]);
  assert.deepEqual(normalize(randomUUID(), valid), checkoutBody(1, [7, 8]));
  assert.throws(() => normalize('bad', valid), /INVALID_CHECKOUT/);
  assert.throws(() => normalize(randomUUID(), checkoutBody(1, [8, 8])), /DUPLICATE_PRODUCT/);
  assert.throws(() => normalize(randomUUID(), { ...valid, payment_method: 'CARD' }), /INVALID_CHECKOUT/);
  assert.throws(() => normalize(randomUUID(), { ...valid, items: [{ product_id: 1, quantity: 101 }] }), /INVALID_ITEM/);
});

const sessions = new Map();
async function request(path, body, key) {
  const id = body?.user_id || 1;
  if (!sessions.has(id)) sessions.set(id, fetch(base + '/api/session/demo-login', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({user_id:id})
  }).then(async r => ({cookie:r.headers.get('set-cookie')?.split(';')[0],status:r.status,body:await r.json()})));
  const login = await sessions.get(id);
  if (!login.cookie) return login;
  const response = await fetch(base + '/api/' + path, body ? {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, Cookie: login.cookie },
  } : {headers:{Cookie:login.cookie}});
  return { status: response.status, body: await response.json() };
}
const post = (body, key = randomUUID()) => request('flashsale/checkout', body, key);
const fresh = { skip: !base };

test('concurrent equivalent retries create one atomic order, with authoritative snapshots and history', fresh, async () => {
  const before = (await request('products')).body;
  assert.equal(before.length, 8);
  const key = randomUUID();
  const body = checkoutBody(1, [1, 3]);
  const results = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    post(index % 2 ? checkoutBody(1, [3, 1]) : body, key)));
  assert.equal(results.filter((result) => result.status === 201).length, 1);
  const order = results[0].body.order;
  for (const result of results) {
    assert.ok([200, 201].includes(result.status));
    assert.deepEqual(result.body.order, order);
  }
  assert.equal(order.items.length, 2);
  assert.equal(order.status, 'CONFIRMED');
  assert.equal(order.payment_simulation, 'SIMULATED_PAID');
  assert.equal(order.payment_method, 'QRIS');
  assert.equal(order.total_amount, '3348000.00');
  assert.equal(order.delivery_address, (await request('session/me')).body.default_address);
  assert.deepEqual((await request('flashsale/orders/' + key)).body.order, order);
  assert.equal((await request('flashsale/orders?user_id=1')).body.filter((row) => row.id === order.id).length, 1);
  assert.equal((await post(checkoutBody(1, [1, 4]), key)).body.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await post(checkoutBody(1, [1]))).body.code, 'USER_LIMIT');
  const after = (await request('products')).body;
  for (const id of [1, 3]) assert.equal(after[id - 1].stock, before[id - 1].stock - 1);
});

test('last unit contention and sold-out second item preserve all-or-nothing stock', fresh, async () => {
  // Requires a fresh synthetic fixture with product 8 seeded to one unit.
  const before = (await request('products')).body;
  assert.equal(before[7].stock, 1);
  const attempts = await Promise.all([1, 2, 3].map((id) => post(checkoutBody(id, [7, 8]))));
  assert.equal(attempts.filter((result) => result.status === 201).length, 1);
  assert.equal(attempts.filter((result) => result.body.code === 'SOLD_OUT').length, 2);
  const after = (await request('products')).body;
  assert.equal(after[6].stock, before[6].stock - 1);
  assert.equal(after[7].stock, 0);
  assert.equal((await post(checkoutBody(321, [8]))).body.code, 'INVALID_USER');
  assert.equal((await post(checkoutBody(1, [123]))).body.code, 'INVALID_PRODUCT');
  const audit = (await request('stats')).body;
  console.log(JSON.stringify(audit));
  for (const key of ['negative_stock', 'stock_mismatches', 'duplicate_keys', 'invalid_orders']) assert.equal(audit[key], '0');
});
