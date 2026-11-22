'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

module.exports = async function checkShards({ request, sql, dc, cli, containers, audit, membership, record, resumeRecovery, shardOutage }) {
  const roleNode = { a: 'db-shard-a', b: 'db-shard-b', coordinator: 'db-primary' };
  const keySql = key => "'" + key + "'::uuid";
  const post = async (user, ids, key = randomUUID(), crash) => {
    const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': key };
    if (crash) headers['X-Fixture-Shard-Crash'] = crash;
    const response = await request('flashsale/checkout', { method: 'POST', headers,
      body: JSON.stringify({ user_id: user, payment_method: 'QRIS', items: ids.map(product_id => ({ product_id, quantity: 1 })) }) });
    const body = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
    return { status: response.status, body, retryAfter: response.headers.get('Retry-After') };
  };
  const get = async name => {
    const response = await request(name);
    return { status: response.status, source: response.headers.get('X-Read-From'), body: await response.json() };
  };
  const stock = async () => (await get('products')).body.map(product => product.stock);
  const exact = async (key) => {
    const k = keySql(key);
    const state = JSON.parse(await sql('db-primary', `SELECT coalesce(jsonb_build_object('decision',decision,'finished',finished_at IS NOT NULL,
      'participants',participants,'fences',(SELECT count(*) FROM fs_dist.sku_fence WHERE key=${k}),
      'orderExists',(SELECT EXISTS (SELECT 1 FROM orders WHERE idempotency_key=${k}))),'{}')
      FROM fs_dist.claim WHERE key=${k}`) || '{}');
    const branches = await Promise.all(Object.entries(roleNode).map(async ([role, service]) => [role, JSON.parse(await sql(service,
      `SELECT jsonb_build_object('prepared',(SELECT EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE gid='fs_write_v1_${key}_${role}')),
      'committed',(SELECT EXISTS(SELECT 1 FROM fs_dist.branch_marker WHERE key=${k})))`))]));
    return { state, branches: Object.fromEntries(branches) };
  };
  async function eventually(probe, accepts) {
    for (let count = 0; count < 30; count++) {
      const value = await probe().catch(() => null);
      if (value && accepts(value)) return value;
      await wait(400);
    }
    throw new Error('Fixture condition did not converge');
  }
  const liveAgain = () => eventually(() => get('health'), response => response.status === 200);
  async function restoreBackends() {
    const peers = await containers('backend', true);
    for (const peer of peers.filter(peer => !peer.State.Running)) await cli('start', peer.Id);
    await liveAgain();
  }
  const run = async (id, check) => {
    try { record('shard_check', { id, pass: true, ...await check() }); }
    catch (error) { record('shard_check', { id, pass: false, error: error.message.slice(0, 800) }); throw error; }
  };
  const activeWriterOutage = () => run('SC-14', async () => {
    const [writer] = await containers('db-shard-b');
    const key = randomUUID();
    const before = await stock();
    const locker = sql('db-shard-b', `SET application_name='fs_shard_fault_lock'; BEGIN;
      SELECT id FROM products WHERE id=3 FOR UPDATE; SELECT pg_sleep(14); ROLLBACK;`).catch(() => null);
    let response;
    let blocked;
    try {
      await eventually(() => sql('db-shard-b', `SELECT count(*) FROM pg_stat_activity
        WHERE application_name='fs_shard_fault_lock' AND wait_event='PgSleep'`), count => count === '1');
      const checkout = post(1040,[3,6],key).catch(() => ({status:0}));
      blocked = await eventually(() => sql('db-shard-b', `SELECT coalesce(jsonb_agg(jsonb_build_object(
        'pid',pid,'wait',wait_event,'state',state)), '[]') FROM pg_stat_activity
        WHERE wait_event_type='Lock' AND query LIKE '%FROM products p%' AND query LIKE '%FOR UPDATE%'`)
        .then(JSON.parse), sessions => sessions.length === 1);
      await cli('stop',writer.Id);
      response = await checkout;
      assert.deepEqual([response.status,response.retryAfter],[503,'2']);
      assert.equal((await get('health')).status,503);
      assert.equal((await get('flashsale/orders/' + key)).status,404);
    } finally {
      await locker;
      const [latest] = JSON.parse(await cli('inspect',writer.Id));
      if (!latest.State.Running) await cli('start',writer.Id);
    }
    await liveAgain();
    const retry = await post(1040,[3,6],key);
    assert.equal(retry.status,409);
    assert.deepEqual(await stock(),before);
    const state = await exact(key);
    assert.equal(state.state.decision,'ABORT');
    assert(!state.state.orderExists && Object.values(state.branches).every(branch => !branch.committed && !branch.prepared));
    return { key, stopped: writer.Id, phase: 'wait for Writer B product lock', blocked, unavailableHttp: response.status,
      retry: retry.status, ...state, audit: await audit() };
  });
  await membership(2);
  if (shardOutage) {
    await activeWriterOutage();
    return;
  }
  await run('SC-01', async () => {
    const nodes = await Promise.all(Object.values(roleNode).map(service => sql(service, `SELECT jsonb_build_object(
      'role',i.role,'writable',NOT pg_is_in_recovery(),'systemId',(SELECT system_identifier::text FROM pg_control_system()),
      'preparedLimit',current_setting('max_prepared_transactions')::int,'products',(SELECT array_agg(id ORDER BY id) FROM products))
      FROM fs_dist.identity i`).then(JSON.parse)));
    assert.equal(new Set(nodes.map(node => node.systemId)).size, 3);
    assert(nodes.every(node => node.writable && node.preparedLimit === 24));
    assert.deepEqual(nodes.slice(0,2).map(node => node.products), [[2,4,6,8], [1,3,5,7]]);
    const wrongOwner = await sql('db-shard-a', 'UPDATE products SET id=11 WHERE id=8').then(() => false,
      error => /inventory_write_owner/.test(error.stderr || ''));
    assert(wrongOwner, 'Wrong-owner row accepted or test did not reach its constraint');
    const before = await stock();
    const a = await post(1000, [2]);
    const b = await post(1000, [1]);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(a.body.order.total_amount, '8499000.00');
    assert.equal(b.body.order.total_amount, '2999000.00');
    const after = await stock();
    assert.deepEqual(after, before.map((qty, i) => qty - Number(i <= 1)));
    return { nodes, orders: [a.body.order.id,b.body.order.id], wrongOwnerRejected: true };
  });
  await run('SC-02', async () => {
    const key = randomUUID();
    const created = await post(1001, [2,4], key);
    const replay = await post(1001, [4,2], key);
    assert.equal(created.status, 201);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body.order, created.body.order);
    assert.deepEqual((await exact(key)).state.participants, ['a','coordinator']);
    return { key, status: [created.status,replay.status] };
  });
  let receipt;
  await run('SC-03', async () => {
    const key = randomUUID();
    const before = await stock();
    const result = await post(1002, [1,2], key);
    assert.equal(result.status, 201);
    assert.equal(result.body.order.items.length, 2);
    assert.equal(result.body.order.total_amount, '11498000.00');
    assert.deepEqual(await stock(), before.map((qty, i) => qty - Number(i <= 1)));
    receipt = result.body.order;
    const state = await exact(key);
    assert(Object.values(state.branches).every(branch => branch.committed && !branch.prepared));
    return { key, ...state };
  });
  await run('SC-04', async () => {
    await sql('db-shard-b', 'UPDATE products SET initial_stock=initial_stock-stock,stock=0 WHERE id=7');
    const before = await stock();
    const key = randomUUID();
    const result = await post(1003, [6,7], key);
    assert.equal(result.body?.code, 'SOLD_OUT');
    assert.deepEqual(await stock(), before);
    const state = await exact(key);
    assert.equal(state.state.decision, 'ABORT');
    assert(!state.state.orderExists && Object.values(state.branches).every(branch => !branch.committed && !branch.prepared));
    return { key, status: result.status, ...state };
  });
  const repeatedKey = randomUUID();
  await run('SC-05', async () => {
    const results = await Promise.all([post(1004, [3,6], repeatedKey),post(1004, [6,3], repeatedKey)]);
    assert.deepEqual(results.map(result => result.status).sort(), [200,201]);
    assert.deepEqual(results[0].body.order, results[1].body.order);
    return { key: repeatedKey, order: results[0].body.order.id, status: results.map(result => result.status) };
  });
  await run('SC-06', async () => {
    const before = await stock();
    const result = await post(1004, [3,8], repeatedKey);
    assert.equal(result.status, 409);
    assert.equal(result.body?.code, 'IDEMPOTENCY_CONFLICT');
    assert.deepEqual(await stock(), before);
    return { key: repeatedKey, status: result.status, code: result.body.code };
  });
  await run('SC-07', async () => {
    await sql('db-shard-a', 'UPDATE products SET initial_stock=initial_stock-stock+1,stock=1 WHERE id=8');
    const results = await Promise.all([1005,1006,1007].map(buyer => post(buyer, [8])));
    assert.equal(results.filter(result => result.status === 201).length, 1);
    assert.equal(results.filter(result => result.body?.code === 'SOLD_OUT').length, 2);
    assert.equal((await stock())[7], 0);
    return { outcomes: results.map(result => result.body.code) };
  });
  await run('SC-08', async () => {
    await sql('db-shard-a','UPDATE products SET max_per_user=1 WHERE id=2');
    await sql('db-shard-b','UPDATE products SET max_per_user=1 WHERE id=1');
    const results = await Promise.all(Array.from({ length: 4 }, () => post(1008, [1,2])));
    assert.equal(results.filter(result => result.status === 201).length, 1);
    assert.equal(results.filter(result => result.body?.code === 'USER_LIMIT').length, 3);
    return { outcomes: results.map(result => result.body.code) };
  });

  const phases = ['before_prepare','after_first_prepare','before_decision','after_commit_decision','before_response'];
  for (const [index, phase] of phases.entries()) await run('SC-' + String(index + 9).padStart(2,'0'), async () => {
    const key = randomUUID();
    const before = await stock();
    const interruption = await post(1020 + index,[3,6],key,phase).catch(() => ({status: 0}));
    assert(![200,201].includes(interruption.status), 'Crash emitted a success acknowledgement');
    const peers = await containers('backend', true);
    const exited = peers.filter(peer => !peer.State.Running && peer.State.ExitCode === 77);
    assert.equal(exited.length, 1, 'No isolated backend exited at the requested phase');
    const traces = await dc('logs','--no-color','--no-log-prefix','backend');
    assert(traces.includes(JSON.stringify({ event: 'shard_fixture_crash', phase, key })));
    const mid = await exact(key);
    assert.equal(mid.state.decision, index < 3 ? null : 'COMMIT');
    assert.equal(mid.state.finished, index === 4);
    assert.equal(mid.state.fences, index === 4 ? 0 : 2);
    assert.equal(Object.values(mid.branches).filter(branch => branch.prepared).length, [0,1,3,2,0][index]);
    assert.equal(Object.values(mid.branches).filter(branch => branch.committed).length, [0,0,0,1,3][index]);
    const found = await eventually(() => get('flashsale/orders/' + key), response => [200,404].includes(response.status));
    assert.equal(found.status,index === 4 ? 200 : 404);
    if (index === 3) {
      const blocked = await post(1900, [6]);
      assert.equal(blocked.status, 503);
      assert.equal(blocked.retryAfter, '2');
    }
    await restoreBackends();
    const retry = await post(1020 + index, [3,6], key);
    assert.equal(retry.status,index < 3 ? 409 : 200);
    if (index < 3) assert.equal(retry.body.code,'CHECKOUT_ABORTED');
    const after = await exact(key);
    assert.equal(after.state.decision, index < 3 ? 'ABORT' : 'COMMIT');
    assert.equal(after.state.fences,0);
    assert(after.state.finished && Object.values(after.branches).every(branch => !branch.prepared));
    assert.deepEqual(await stock(),before.map((qty,i) => qty - Number(index >= 3 && [2,5].includes(i))));
    return { phase, key, exitedBackend: exited[0].Id, exitCode: 77, beforeRetry: mid, afterRetry: after,
      interruption: interruption.status, retry: retry.status };
  });
  await activeWriterOutage();
  await run('SC-15', async () => {
    const key = randomUUID();
    const abort = await post(1050,[3,6],key,'after_commit_decision').catch(() => ({status: 0}));
    assert(![200,201].includes(abort.status));
    const mid = await exact(key);
    assert.deepEqual([mid.state.decision,mid.state.finished],['COMMIT',false]);
    const [coordinator] = await containers('db-primary');
    await cli('stop', coordinator.Id);
    try {
      assert.equal((await post(1050,[3,6],key)).status,503);
    } finally { await cli('start',coordinator.Id); }
    await liveAgain();
    await resumeRecovery();
    const state = await eventually(() => exact(key), result => result.state.finished);
    assert.equal(state.state.decision,'COMMIT');
    assert(Object.values(state.branches).every(branch => branch.committed && !branch.prepared));
    const log = await dc('logs','--no-color','--no-log-prefix','backend');
    assert(log.includes(`"event":"shard_recovered","key":"${key}","decision":"COMMIT"`));
    const retry = await post(1050,[3,6],key);
    assert.equal(retry.status,200);
    return { key, stopped: coordinator.Id, beforeRestart: mid, afterWorker: state, retry: retry.status };
  });
  await run('SC-17', async () => {
    const catalog = await get('products');
    assert.equal(catalog.source,'write-shards');
    assert.equal(catalog.body.length,8);
    const exactReceipt = await get('flashsale/orders/' + receipt.idempotency_key);
    assert.deepEqual(exactReceipt.body.order,receipt);
    const history = await get('flashsale/orders?user_id=1002');
    assert(history.body.some(order => order.id === receipt.id));
    const state = await audit();
    assert.equal(state.pending,'0');
    assert(Object.values(state.prepared).every(count => count === '0'));
    return { catalog: catalog.source, order: receipt.id, audit: state };
  });
};
