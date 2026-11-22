'use strict';
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');

const [docker, project] = process.argv.slice(2);
const origin = process.env.FIXTURE_URL;
assert.match(project || '', /^fs-rebuild-[a-z0-9-]+-drain-final-c1$/);
assert.match(origin || '', /^http:\/\/127\.0\.0\.1:18\d{3}$/);
const prefix = ['compose', '--env-file', '.env.example', '-p', project, '-f', 'docker-compose.c1.yml'];
const psql = ['exec', '-T', 'db-primary', 'psql', '-XqAt', '-U', 'postgres', '-d', 'flashsale_db',
  '-v', 'ON_ERROR_STOP=1'];
const run = promisify(execFile);
const cli = async (...args) => (await run(docker, args, { encoding: 'utf8', timeout: 12000 })).stdout.trim();
const sql = (query) => cli(...prefix, ...psql, '-c', query);

async function main() {
  const backend = await cli(...prefix, 'ps', '-q', 'backend');
  assert(backend);
  const [meta] = JSON.parse(await cli('inspect', backend));
  assert.equal(meta.Config.Labels['com.docker.compose.project'], project);
  assert.equal(meta.Config.Labels['com.docker.compose.service'], 'backend');
  const login=await fetch(origin+'/api/session/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"user_id":1}'});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const key = randomUUID();
  const locker = spawn(docker, [...prefix, ...psql], { stdio: ['pipe', 'pipe', 'inherit'], timeout: 10000 });
  const lines = createInterface({ input: locker.stdout });
  try {
    locker.stdin.write("BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('" + key + "',0)); SELECT 'held';\n");
    let held = false;
    for await (const line of lines) {
      if (line.trim() === 'held') { held = true; break; }
    }
    assert(held, 'Advisory lock was not acquired');
    const checkout = fetch(origin + '/api/flashsale/checkout', {
      method: 'POST', headers: { Cookie:cookie, 'Idempotency-Key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: 1, payment_method: 'QRIS',
        items: [{ product_id: 1, quantity: 1 }, { product_id: 3, quantity: 1 }] }),
      signal: AbortSignal.timeout(6000),
    });
    checkout.catch(() => {});
    let blocked = false;
    for (let i = 0; i < 6; ++i) {
      if (await sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND wait_event='advisory';") === '1') {
        blocked = true;
        break;
      }
      await wait(35);
    }
    assert(blocked, 'Checkout was not observed in the database before shutdown');
    const termAt = new Date().toISOString();
    await cli('kill', '--signal=TERM', backend);
    let stoppedAccepting = false;
    for (let i = 0; i < 3; ++i) {
      try {
        await fetch(origin + '/api/live', { headers: { Connection: 'close' }, signal: AbortSignal.timeout(150) });
      } catch { stoppedAccepting = true; break; }
      await wait(35);
    }
    locker.stdin.end('COMMIT;\n');
    const response = await checkout;
    const data = await response.json();
    assert(stoppedAccepting, 'Backend still accepted new direct HTTP requests during shutdown');
    assert.equal(response.status, 201);
    assert.equal(data.order.items.length, 2);
    assert.equal(await cli('wait', backend), '0');
    assert.equal(await sql("SELECT count(*), (SELECT count(*) FROM order_items) FROM orders WHERE idempotency_key='" + key + "';"), '1|2');
    const logs = await cli('logs', backend);
    const drained = logs.split(/\r?\n/).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).find((entry) => entry?.event === 'backend_drained');
    assert.equal(drained?.signal, 'SIGTERM');
    console.log(JSON.stringify({ termAt, checkoutStatus: response.status, stoppedAccepting, orderCount: 1,
      lineCount: 2, backendExit: 0, drained }));
  } finally {
    lines.close();
    if (!locker.stdin.destroyed && !locker.stdin.writableEnded) locker.stdin.end('ROLLBACK;\n');
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
