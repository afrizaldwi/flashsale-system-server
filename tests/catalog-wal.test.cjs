'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWalSampler } = require('../backend/src/config/db.js');

test('concurrent catalog reads share a WAL sample and refresh after 250 ms', async () => {
  let time = 0;
  let calls = 0;
  const sample = createWalSampler(() => '0/' + ++calls, 250, () => time);
  assert.deepEqual(await Promise.all(Array.from({ length: 32 }, sample)), Array(32).fill('0/1'));
  time = 249;
  assert.equal(await sample(), '0/1');
  time = 250;
  assert.equal(await sample(), '0/2');
});

test('an unavailable writer never reuses the last successful LSN', async () => {
  let time = 0;
  let result = '0/12';
  const sample = createWalSampler(() => result, 250, () => time);
  assert.equal(await sample(), '0/12');
  time = 250;
  result = null;
  assert.equal(await sample(), null);
  time = 500;
  result = '0/13';
  assert.equal(await sample(), '0/13');
});
