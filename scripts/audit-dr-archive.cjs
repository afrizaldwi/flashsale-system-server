'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { compareAcknowledgements } = require('./dr-ack-audit.cjs');
const { selectBackup } = require('./select-backup.cjs');

const [directory, pgRestore] = process.argv.slice(2);
const read = (file) => readFileSync(join(directory, file), 'utf8');
const ndjson = (file) => read(file).trim().split(/\r?\n/).map(JSON.parse);
const elapsed = (end, start) => (Date.parse(end) - Date.parse(start)) / 1000;

function copyRows(script, table, expected) {
  const lines = script.split(/\r?\n/);
  const prefix = 'COPY public.' + table + ' (';
  const start = lines.findIndex((line) => line.startsWith(prefix));
  assert(start >= 0 && lines[start].endsWith(') FROM stdin;'), 'Missing COPY data for ' + table);
  const columns = lines[start].slice(prefix.length, -') FROM stdin;'.length).split(', ');
  assert(expected.every((name) => columns.includes(name)), 'COPY columns are incomplete for ' + table);
  const end = lines.indexOf('\\.', start + 1);
  assert(end > start, 'Unterminated COPY data for ' + table);
  return lines.slice(start + 1, end).map((line) => {
    const fields = line.split('\t');
    assert.equal(fields.length, columns.length, 'Malformed COPY row in ' + table);
    return Object.fromEntries(expected.map((name) => [name, fields[columns.indexOf(name)]]));
  });
}

function cents(value) {
  assert(/^\d+\.\d{2}$/.test(value), 'Invalid money field');
  return BigInt(value.replace('.', ''));
}

function copyText(value) {
  const escapes = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\' };
  return value.replace(/\\(.)/g, (_match, escape) => {
    assert(Object.hasOwn(escapes, escape), 'Unexpected escape in archived address');
    return escapes[escape];
  });
}

async function main() {
  assert(directory && pgRestore, 'Usage: node scripts/audit-dr-archive.cjs <T02 evidence directory> <pg_restore executable>');
  const events = ndjson('incident.ndjson');
  const injection = events.find(({ state }) => state === 'injection');
  const recovery = events.find(({ state }) => state === 'business_recovered');
  const gap = JSON.parse(read('pre-replay-gap.json'));
  assert.equal(injection.scenario, 't02');
  const { t0, t1 } = recovery;
  assert.equal(gap.t0, t0);
  assert.equal(elapsed(t1, t0), recovery.rtoSeconds);
  const probes = events.filter(({ state, at }) => state === 'outage_probe' && at <= t0).slice(-2);
  assert.deepEqual(probes.map(({ status }) => status), [503, 503]);

  const backup = join(directory, 'synthetic-backups');
  const { manifest, checksum } = await selectBackup(backup, injection.metadata.writerSystemId);
  assert.equal(manifest?.id, injection.metadata.id);
  assert.equal(checksum, injection.checksum);
  assert.equal(manifest.snapshotStart, recovery.boundary);
  assert.equal(elapsed(t0, manifest.snapshotStart), recovery.rpoBoundaryAgeSeconds);
  assert(Date.parse(manifest.completedAt) <= Date.parse(injection.injectionAt));

  const script = execFileSync(pgRestore, ['--data-only', '--table=orders', '--table=order_items',
    '--file=-', join(backup, manifest.id + '.dump')], { encoding: 'utf8', timeout: 10000 });
  const rows = copyRows(script, 'orders', [
    'id', 'idempotency_key', 'user_id', 'payment_method', 'total_amount', 'status', 'delivery_address',
  ]).map((order) => ({
    key: order.idempotency_key, orderId: order.id, userId: Number(order.user_id), paymentMethod: order.payment_method,
    totalAmount: order.total_amount, status: order.status, deliveryAddress: copyText(order.delivery_address), items: [],
  }));
  const byId = new Map(rows.map((order) => [order.orderId, order]));
  assert.equal(byId.size, rows.length, 'Duplicate order IDs in dump');
  assert.equal(new Set(rows.map(({ key }) => key)).size, rows.length, 'Duplicate order keys in dump');
  const lines = copyRows(script, 'order_items', ['order_id', 'product_id', 'quantity', 'unit_price']);
  for (const item of lines) {
    assert(byId.has(item.order_id), 'Archive contains an orphan order line');
    const product = Number(item.product_id);
    const quantity = Number(item.quantity);
    assert(Number.isSafeInteger(product) && product > 0 && Number.isSafeInteger(quantity) && quantity > 0);
    byId.get(item.order_id).items.push({ product_id: product, quantity, unit_price: item.unit_price });
  }
  for (const order of rows) {
    assert(order.items.length && new Set(order.items.map((item) => item.product_id)).size === order.items.length);
    const total = order.items.reduce((sum, item) => sum + cents(item.unit_price) * BigInt(item.quantity), 0n);
    assert.equal(total, cents(order.totalAmount));
  }

  const acked = ndjson('acks.ndjson').filter((row) => row.status === 201 && row.at <= t0)
    .sort((a, b) => a.at.localeCompare(b.at));
  assert.equal(acked.length, new Set(acked.map(({ key }) => key)).size);
  assert.equal(acked.length, gap.acknowledged);
  const { missing, mismatches, unverified, verified } = compareAcknowledgements(acked, rows);
  const recordedMissing = new Set(gap.missing.map(({ key }) => key));
  assert(missing.length === recordedMissing.size && missing.every(({ key }) => recordedMissing.has(key)),
    'Archive loss does not match the recorded pre-replay keys');
  assert.equal(mismatches.length, 0, 'Archived order snapshots differ from the ledger');
  assert.equal(missing.length, recovery.missing);
  const verifiedKeys = new Set(verified.map(({ key }) => key));
  let prefixBoundary;
  for (const ack of acked) {
    if (!verifiedKeys.has(ack.key)) break;
    prefixBoundary = ack.at;
  }
  if (gap.verified) {
    assert.equal(verified.length, gap.verified.length);
    assert.equal(unverified.length, gap.unverified.length);
    assert.equal(prefixBoundary, recovery.verifiedPrefixBoundary);
  }
  console.log(JSON.stringify({
    source: directory, dumpId: manifest.id, checksum, archiveOrders: rows.length, archiveItems: lines.length,
    outageStatuses: probes.map(({ status }) => status), injection: injection.injectionAt, t0, t1,
    rtoSeconds: elapsed(t1, t0), snapshotStart: manifest.snapshotStart,
    snapshotCompletedAt: manifest.completedAt, rpoBoundaryAgeSeconds: elapsed(t0, manifest.snapshotStart),
    acknowledged: acked.length, absentFromDump: missing.length, matchedKeyOrderAndItems: unverified.length + verified.length,
    fullyVerified: verified.length, verifiedPrefixBoundary: prefixBoundary,
    verifiedPrefixAgeSeconds: prefixBoundary ? elapsed(t0, prefixBoundary) : null,
    firstAbsentAck: missing[0]?.at, lastAbsentAck: missing.at(-1)?.at,
    observedLossWindowSeconds: missing.length ? elapsed(missing.at(-1).at, missing[0].at) : null,
    ackSnapshotsAvailable: acked.filter(({ snapshot }) => snapshot).length,
  }, null, 2));
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
