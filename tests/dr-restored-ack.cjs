'use strict';
const assert = require('node:assert/strict');
const { readFileSync, writeFileSync } = require('node:fs');
const { compareAcknowledgements } = require('../scripts/dr-ack-audit.cjs');

const [beforePath, afterPath, restoredPath, evidencePath] = process.argv.slice(2);
const read = (path) => readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
const acknowledged = (path) => read(path).filter((row) => row.kind === 'checkout' && [200, 201].includes(row.status));
const before = acknowledged(beforePath);
const after = acknowledged(afterPath);
assert(before.length >= 4 && after.length >= 4);
assert.equal(new Set([...before, ...after].map((row) => row.key)).size, before.length + after.length);
const result = compareAcknowledgements([...before, ...after], read(restoredPath));
const report = { beforeSnapshotAcknowledgements: before.length, afterSnapshotAcknowledgements: after.length, ...result };
writeFileSync(evidencePath, JSON.stringify(report, null, 2) + '\n');
assert.deepEqual(result.verified.map((row) => row.key), before.map((row) => row.key));
assert.deepEqual(result.missing.map((row) => row.key), after.map((row) => row.key));
assert.equal(result.mismatches.length + result.unverified.length, 0);
console.log(JSON.stringify({ beforeSnapshotAcknowledgements: before.length, afterSnapshotAcknowledgements: after.length,
  verified: result.verified.length, missing: result.missing.length, mismatches: 0, unverified: 0 }));
