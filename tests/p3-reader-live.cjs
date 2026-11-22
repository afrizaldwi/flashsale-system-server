'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:net');
const { setTimeout: sleep } = require('node:timers/promises');

const [docker, project] = process.argv.slice(2);
assert.match(project || '', /^fs-rebuild-[a-z0-9-]+-reader$/);
const filter = 'label=com.docker.compose.project=' + project;
const password = randomUUID();
const backendPort = 18277;
const base = 'http://127.0.0.1:' + backendPort;
const env = { ...process.env, FLASH_PG_PASSWORD: password, FLASH_R1_SOURCE: 'db-primary', FLASH_BACKEND_COUNT:'1', FLASH_WRITER:'db-primary', FLASH_READERS:'db-standby' };
const cli = (...args) => execFileSync(docker, args, { env, timeout: 90000, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const dc = (...args) => cli('compose', '--env-file', '.env.example', '-p', project, '-f', 'docker-compose.yml',
  '-f', 'tests/p3-reader-loopback.yml', ...args);
const list = (value) => value.split(/\r?\n/).filter(Boolean);
const ids = () => list(cli('ps', '-aq', '--no-trunc', '--filter', filter));
const volumes = () => list(cli('volume', 'ls', '-q', '--filter', filter));
const networks = () => list(cli('network', 'ls', '-q', '--filter', filter));
const sql = (service, statement) => dc('exec', '-T', service, 'psql', '-XqAt', '-U', 'postgres', '-d',
  'flashsale_db', '-v', 'ON_ERROR_STOP=1', '-c', statement);
const emit = (event, data) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }));

async function requireUnusedPort(port) {
  await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}

function requireOwned(service) {
  const id = dc('ps', '-aq', service);
  assert(id);
  const labels = JSON.parse(cli('inspect', '-f', '{{json .Config.Labels}}', id));
  assert.equal(labels['com.docker.compose.project'], project);
  assert.equal(labels['com.docker.compose.service'], service);
}

function validateVolumeScope() {
  const owned = new Set(ids());
  for (const name of volumes()) {
    const [volume] = JSON.parse(cli('volume', 'inspect', name));
    const component = volume.Labels['com.docker.compose.volume'];
    assert.equal(volume.Labels['com.docker.compose.project'], project);
    assert(['primary-data', 'standby-data'].includes(component));
    assert.equal(name, project + '_' + component);
    assert(list(cli('ps', '-aq', '--no-trunc', '--filter', 'volume=' + name)).every((id) => owned.has(id)));
  }
}

async function api(path, options = {}) {
  const response = await fetch(base + '/api/' + path, { ...options, signal: AbortSignal.timeout(5000) });
  return { status: response.status, source: response.headers.get('x-read-from'),
    lag: response.headers.get('x-replay-lag-bytes'), data: await response.json() };
}
async function awaitCatalog(source) {
  let last;
  for (let i = 0; i < 24; ++i) {
    try {
      const result = await api('products');
      if (result.status === 200 && result.source === source) return result;
      const { status, source: observed, lag } = result;
      last = { status, source: observed, lag };
    } catch (error) {
      last = { error: error.cause?.code || error.code || error.message };
    }
    await sleep(300);
  }
  emit('unexpected_catalog', { expected: source, last });
  throw new Error('Expected catalog source ' + source + '. Last probe: ' + JSON.stringify(last));
}
async function awaitWriter() {
  for (let i = 0; i < 24; ++i) {
    try { if ((await api('health')).status === 200) return; } catch {}
    await sleep(300);
  }
  throw new Error('Writer did not become available');
}
let cookie;
const checkout = (key) => api('flashsale/checkout', { method: 'POST',
  headers: { Cookie:cookie, 'Idempotency-Key': key, 'Content-Type': 'application/json' },
  body: JSON.stringify({ user_id: 1, payment_method: 'QRIS',
    items: [{ product_id: 1, quantity: 1 }, { product_id: 3, quantity: 1 }] }),
});

async function main() {
  assert(!ids().length && !volumes().length && !networks().length, 'Fixture already exists');
  assert(!cli('ps', '-aq', '--filter', 'name=' + project + '-'), 'Container name collision');
  assert(!cli('volume', 'ls', '-q', '--filter', 'name=' + project + '_'), 'Volume name collision');
  assert(!cli('network', 'ls', '-q', '--filter', 'name=' + project + '_'), 'Network name collision');
  await requireUnusedPort(backendPort);
  try {
    dc('up','-d','--build','--wait','db-primary','db-standby','redis-session','backend');
    assert.equal(ids().length,4);
    for(const service of ['db-primary','db-standby','redis-session','backend']) requireOwned(service);
    const initial = await awaitCatalog('db-standby');
    const login=await fetch(base+'/api/session/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user_id:1})});
    assert.equal(login.status,200);
    cookie=login.headers.get('set-cookie').split(';')[0];
    assert.equal(initial.data.length, 8);
    emit('eligible_standby', { source: initial.source, lag: Number(initial.lag), fixtureContainers: ids().length });

    sql('db-standby', 'SELECT pg_wal_replay_pause()');
    let pauseState;
    for (let i = 0; i < 15; ++i) {
      pauseState = sql('db-standby', 'SELECT pg_get_wal_replay_pause_state()');
      if (pauseState === 'paused') break;
      await sleep(150);
    }
    assert.equal(pauseState, 'paused');
    const replay = sql('db-standby', 'SELECT pg_last_wal_replay_lsn()');
    assert.match(replay, /^[0-9A-F]+\/[0-9A-F]+$/i);
    sql('db-primary', "CREATE TABLE fixture_reader_wal AS SELECT repeat(md5(i::text), 8) FROM generate_series(1, 12000) AS i");
    const lag = Number(sql('db-primary', "SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), '" + replay + "')"));
    assert(lag > 1048576, 'Fixture did not exceed the default replay limit');
    const fallback = await awaitCatalog('primary-fallback');
    assert.equal(fallback.data.length, 8);
    const key = randomUUID();
    const order = await checkout(key);
    assert.equal(order.status, 201);
    assert.equal(order.data.order.items.length, 2);
    assert.equal(sql('db-primary', 'SELECT count(*) FROM orders'), '1');
    assert.equal(sql('db-standby', 'SELECT count(*) FROM orders'), '0');
    emit('lag_withdrawal', { pausedReplayLag: lag, source: fallback.source, checkoutStatus: order.status,
      ordersOnWriter: 1, ordersOnPausedStandby: 0 });

    const resumeAt = performance.now();
    sql('db-standby', 'SELECT pg_wal_replay_resume()');
    const caught = await awaitCatalog('db-standby');
    for (let i = 0; i < 20 && sql('db-standby', 'SELECT count(*) FROM orders') !== '1'; ++i) await sleep(100);
    assert.equal(sql('db-standby', 'SELECT count(*) FROM orders'), '1');
    emit('standby_reentry', { source: caught.source, lag: Number(caught.lag), routeReadyMs: Math.round(performance.now() - resumeAt) });

    requireOwned('db-primary');
    dc('stop', 'db-primary');
    const degraded = await awaitCatalog('db-standby-degraded');
    const health = await api('health');
    const unavailable = await checkout(randomUUID());
    assert.equal(health.status, 503);
    assert.equal(unavailable.status, 503);
    assert.equal(sql('db-standby', 'SELECT count(*) FROM orders'), '1');
    emit('writer_outage', { source: degraded.source, products: degraded.data.length,
      healthStatus: health.status, checkoutStatus: unavailable.status });

    dc('start', 'db-primary');
    await awaitWriter();
    requireOwned('db-standby');
    dc('stop', 'db-standby');
    const withoutStandby = await awaitCatalog('primary-fallback');
    emit('standby_outage', { source: withoutStandby.source, products: withoutStandby.data.length });
  } finally {
    validateVolumeScope();
    dc('down', '--volumes');
    assert.equal(ids().length, 0);
    assert.equal(volumes().length, 0);
    assert.equal(networks().length, 0);
    emit('teardown', { containers: 0, volumes: 0, networks: 0 });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
