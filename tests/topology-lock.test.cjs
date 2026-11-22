'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { topologyLocked, withTopologyLock } = require('../scripts/topology-lock.cjs');

test('both scaling entry points and a competing recovery respect a held project lock', async () => {
  const project = 'fs-rebuild-' + randomUUID() + '-dr-t02';
  const env = {
    ...process.env, FIXTURE_PROJECT: project, FLASH_PORT: '18838', FLASH_PG_PASSWORD: randomUUID(),
    DR_FREEZE_FILE: '', SCALE_RUN_SECONDS: '1', SCALE_READER_RUN_SECONDS: '1', PATH: '',
  };
  const run = (...args) => spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 10000 });
  assert.equal(topologyLocked(project), false);

  await withTopologyLock(project, () => {
    const backend = run('scripts/scale-backends.cjs');
    assert.equal(backend.status, 0, backend.stderr);
    assert.match(backend.stdout, /"kind":"frozen"/);
    assert.doesNotMatch(backend.stdout, /"kind":"sample"/);

    const reactive = run('scripts/scale-readers.cjs');
    assert.equal(reactive.status, 0, reactive.stderr);
    assert.match(reactive.stdout, /Scaling frozen: topology change in progress/);

    for (const [entry, argument] of [['scale-readers', '2'], ['dr-fixture', 't02']]) {
      const rejected = run('scripts/' + entry + '.cjs', argument);
      assert.equal(rejected.status, 1, rejected.stderr);
      assert.match(rejected.stderr, /Topology changes already in progress/);
    }
  });
  assert.equal(topologyLocked(project), false);
});

test('releases a project lock on error and keeps project names independent', async () => {
  const project = 'fs-rebuild-' + randomUUID();
  const other = project + '-other';
  await assert.rejects(withTopologyLock(project, async () => {
    await withTopologyLock(other, () => assert.equal(topologyLocked(other), true));
    assert.equal(topologyLocked(other), false);
    throw new Error('operation failed');
  }), /operation failed/);
  await withTopologyLock(project, () => assert.equal(topologyLocked(project), true));
  assert.equal(topologyLocked(project), false);
});
