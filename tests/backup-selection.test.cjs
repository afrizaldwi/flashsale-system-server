'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, readdir, rmdir, unlink, writeFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { selectBackup } = require('../scripts/select-backup.cjs');

const writer = '7710224896436039714';
const payload = Buffer.from('PGDMP synthetic bytes for selector test');

async function fixture(t) {
  const directory = await mkdtemp(resolve('results/p4/selector-test-'));
  t.after(async () => {
    for (const file of await readdir(directory)) await unlink(join(directory, file));
    await rmdir(directory);
  });
  return directory;
}

async function writeTriplet(directory, second, options = {}) {
  const id = 'backup-20261120T1210' + second + 'Z-1';
  const time = '2026-11-20T12:10:' + second + 'Z';
  const hash = createHash('sha256').update(payload).digest('hex');
  await writeFile(join(directory, id + '.dump'), options.corrupt ? Buffer.alloc(payload.length, 1).fill('PGDMP', 0, 5) : payload);
  await writeFile(join(directory, id + '.sha256'), hash + '  ' + id + '.dump\n');
  if (!options.incomplete) {
    await writeFile(join(directory, id + '.meta.json'), JSON.stringify({
      id, snapshotStart: time, completedAt: time, writerSystemId: options.writer || writer,
      database: 'flashsale_db', schema: 'atomic-cart-v1', format: 'pg_dump-custom',
      size: payload.length, state: 'verified-list-and-hash',
    }));
  }
  return id;
}

test('selects newest intact published backup and ignores uncommitted or foreign sets', async (t) => {
  const directory = await fixture(t);
  await writeTriplet(directory, '11');
  const newest = await writeTriplet(directory, '12');
  await writeTriplet(directory, '13', { incomplete: true });
  await writeTriplet(directory, '14', { writer: '1234' });
  const result = await selectBackup(directory, writer);
  assert.equal(result.manifest.id, newest);
  assert.equal(result.rejected.length, 1);
});

test('falls back from corrupt newest dump and refuses recovery when no complete set verifies', async (t) => {
  const directory = await fixture(t);
  const prior = await writeTriplet(directory, '11');
  await writeTriplet(directory, '12', { corrupt: true });
  const result = await selectBackup(directory, writer);
  assert.equal(result.manifest.id, prior);
  assert.match(result.rejected[0].reason, /SHA-256 mismatch/);
  await unlink(join(directory, prior + '.sha256'));
  assert.equal((await selectBackup(directory, writer)).manifest, null);
});
