'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: sleep } = require('node:timers/promises');
const tiers = [10, 100, 500, 1000];
const mixes = [90, 70, 40, 10];
const matrix = mixes.flatMap((readPercent) => tiers.flatMap((vus) =>
  ['fixed', 'auto'].map((mode) => ({ mode, readPercent, vus, duration: '60s' }))));
const failedMatrixCells = matrix.filter(({ readPercent, vus }) =>
  (readPercent === 40 && vus === 1000) || (readPercent === 10 && vus >= 500));
const resilienceTrials = ['backend', 'db-standby'].map((service) =>
  ({ service, vus: 100, readPercent: 90, duration: '60s' }));
const readerComparison = { vus: 1000, readPercent: 90, duration: '90s',
  reactive: { initialReaders: 1, controllerSeconds: 110 }, proactive: { initialReaders: 2 } };
if (process.argv[2] === '--matrix-plan') {
  fs.writeSync(1, JSON.stringify(matrix, null, 2) + '\n');
  process.exit(0);
}
if (process.argv[2] === '--resilience-plan') {
  fs.writeSync(1, JSON.stringify(resilienceTrials, null, 2) + '\n');
  process.exit(0);
}
if (process.argv[2] === '--reader-plan') {
  fs.writeSync(1, JSON.stringify(readerComparison, null, 2) + '\n');
  process.exit(0);
}
if (process.argv[2] === '--retest-plan') {
  const retest = { matrix: failedMatrixCells, readerComparison, resilienceTrials, maxBackends: 3, maxReaders: 2 };
  fs.writeSync(1, JSON.stringify(retest, null, 2) + '\n');
  process.exit(0);
}
const project = process.env.FIXTURE_PROJECT;
const port = Number(process.env.FLASH_PORT);
if (!/^fs-rebuild-[a-z0-9-]+$/.test(project || '') || !Number.isInteger(port) || port < 18000 || port > 18999) {
  throw new Error('Select a disposable project and loopback port in 18000–18999');
}
const env = { ...process.env };
const focusedRetest = env.P3_FAILED_MATRIX_ONLY === 'yes';
if (env.P3_RESILIENCE === 'yes' && (!project.endsWith('-full') || env.P3_FULL_MATRIX !== 'yes')) {
  throw new Error('Sustained-load faults require the isolated full fixture and full P3 matrix');
}
if (focusedRetest && env.P3_RESILIENCE !== 'yes') {
  throw new Error('The focused retest requires the isolated full P3 fixture with resilience enabled');
}
if (focusedRetest && (env.SCALE_BACKEND_MAX !== '3' || env.SCALE_READER_MAX !== '2')) {
  throw new Error('The focused retest requires at most one extra backend or reader per phase');
}
const base = 'http://127.0.0.1:' + port;
const output = 'results/p3/' + project + '/' + new Date().toISOString().replace(/[:.]/g, '-');
const failedChecks = [];
const execute = promisify(execFile);
const composeArgs = ['compose', '--env-file', '.env.example', '-p', project,
  '-f', 'docker-compose.yml', '-f', 'docker-compose.p3.yml'];
function compose(...args) {
  return execFileSync('docker', [...composeArgs, ...args],
  { env, encoding: 'utf8', timeout: 120000 }).trim();
}
const docker = async (...args) => (await execute('docker', args, { env, timeout: 4500 })).stdout.trim();
async function sample(trial) {
  const scope = 'label=com.docker.compose.project=' + project;
  const names = (await docker('ps', '-q', '--filter', scope)).split(/\r?\n/).filter(Boolean);
  if (!names.length) throw new Error('No running fixture containers to sample');
  const [stats, database, disk] = await Promise.all([
    docker('stats', '--no-stream', '--format', '{{json .}}', ...names),
    docker(...composeArgs, 'exec', '-T', 'db-primary', 'psql', '-XAt', '-U', 'postgres', '-d', 'flashsale_db',
      '-v', 'ON_ERROR_STOP=1', '-c', `SELECT json_build_object(
        'activity', (SELECT json_object_agg(event, active) FROM (
          SELECT coalesce(wait_event_type, state, 'unknown') AS event, count(*) AS active
          FROM pg_stat_activity WHERE backend_type='client backend' AND pid <> pg_backend_pid()
          GROUP BY 1) counts),
        'io', (SELECT json_build_object('blocks_read', blks_read, 'buffer_hits', blks_hit)
          FROM pg_stat_database WHERE datname=current_database()),
        'replication', (SELECT coalesce(json_agg(json_build_object('name',application_name,
          'state',state,'lag_bytes',pg_wal_lsn_diff(pg_current_wal_lsn(),replay_lsn))), '[]'::json)
          FROM pg_stat_replication))`),
    docker(...composeArgs, 'exec', '-T', 'db-primary', 'df', '-Pk', '/var/lib/postgresql/data'),
  ]);
  record('resource_sample', { trial, containers: stats.split(/\r?\n/).map(JSON.parse),
    writer: JSON.parse(database), writerDisk: disk.split(/\r?\n/).at(-1) });
}
function record(event, details = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...details });
  console.log(line);
  fs.appendFileSync(output + '/runs.ndjson', line + '\n');
}
const get = (route) => fetch(base + '/api/' + route, { signal: AbortSignal.timeout(4000) });

function launch(command, args, options, output) {
  const fd = fs.openSync(output, 'a');
  const process = spawn(command, args, { ...options, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  return process;
}
const done = (child) => new Promise((resolve) => {
  child.once('exit', resolve);
  child.once('error', () => resolve(-1));
});

async function run(name, vus, mix, extra = {}, exercise) {
  const started = new Date().toISOString();
  record('run_started', { name, vus, mix, duration: extra.DURATION || '60s' });
  const prefix = output + '/' + name;
  const consoleLog = prefix + '-events.ndjson';
  const child = launch('k6', ['run', '--quiet', '--log-format', 'raw', '--console-output', consoleLog,
    '--summary-export', prefix + '.json', 'tests/stress-test.js'], { env: {
    ...env, BASE_URL: base, VUS: String(vus), READ_PERCENT: String(mix), DURATION: '60s',
    THINK_SECONDS: '0.2', ARRIVAL_RATE: '', LOG_FAULTS: 'no', LEDGER: '', K6_NO_USAGE_REPORT: 'true', ...extra,
  } }, prefix + '.txt');
  let finished = false;
  const ended = done(child).then((code) => { finished = true; return code; });
  let unavailable = 0;
  let nextSample = Date.now() + 10000;
  let sampling = Promise.resolve();
  let fault;
  while (!finished) {
    await Promise.race([ended, sleep(5000, null, { ref: false })]);
    if (finished) break;
    if (exercise && !fault && Date.now() >= Date.parse(started) + 10000) {
      fault = exercise(() => !finished).then(() => true).catch((error) => {
        record('resilience_failed', { trial: name, message: error.message.split('\n')[0] });
        return false;
      });
    }
    if (Date.now() >= nextSample) {
      nextSample = Date.now() + 15000;
      sampling = sampling.then(() => sample(name)).catch((error) =>
        record('resource_sample_failed', { trial: name, message: error.message.split('\n')[0] }));
    }
    try {
      unavailable = (await get('live')).ok ? 0 : unavailable + 1;
    } catch { unavailable++; }
    if (unavailable >= 3) {
      child.kill();
      record('watchdog_stop', { name, unavailable });
      break;
    }
  }
  const exit = await ended;
  await sampling;
  if (exercise && !fault) record('resilience_failed', { trial: name, message: 'k6 ended before the fault window' });
  if (exercise && !(await fault)) failedChecks.push({ name: name + '-fault' });
  let firstUnexpected;
  if (fs.existsSync(consoleLog)) {
    for (const line of fs.readFileSync(consoleLog, 'utf8').split(/\r?\n/)) {
      try {
        const event = JSON.parse(line);
        if (event.kind === 'unexpected' && (!firstUnexpected || event.at < firstUnexpected.at)) firstUnexpected = event;
      } catch {}
    }
  }
  const summary = fs.existsSync(prefix + '.json');
  record('run_finished', { name, exit, summary, firstUnexpected });
  if (env.CHECKOUT_DIAGNOSTICS === 'yes') {
    try {
      const log = compose('logs', '--no-color', '--since', started, 'backend');
      const observations = log.split(/\r?\n/).filter((line) => line.includes('"event":"checkout_db_diagnostics"'));
      fs.writeFileSync(prefix + '-checkout-db.txt', observations.join('\n') + '\n');
    } catch (error) {
      record('diagnostics_read_failed', { trial: name, message: error.message.split('\n')[0] });
    }
  }
  if (exit !== 0 || !summary) failedChecks.push({ name, exit, summary });
}

async function waitForSources(expected) {
  const observed = new Set();
  for (let i = 0; i < 40; i++) {
    try {
      const response = await get('products');
      if (response.ok) observed.add(response.headers.get('x-read-from'));
      if (expected.every((source) => observed.has(source))) return [...observed];
    } catch {}
    await sleep(250);
  }
  throw new Error('Expected catalog sources absent. Observed ' + [...observed]);
}

async function ownedServices(service, count) {
  const ids = (await docker(...composeArgs, 'ps', '-q', service)).split(/\r?\n/).filter(Boolean);
  assert.equal(ids.length, count, 'Unexpected service count for ' + service);
  const containers = JSON.parse(await docker('inspect', ...ids));
  for (const item of containers) {
    assert.equal(item.Config.Labels['com.docker.compose.project'], project);
    assert.equal(item.Config.Labels['com.docker.compose.service'], service);
    assert.equal(item.State.Running, true);
  }
  return containers.map((item) => ({ id: item.Id, host: item.Config.Hostname }));
}

async function resetSyntheticOrders() {
  if (env.P3_RESET_BETWEEN_TRIALS !== 'yes') return;
  const [writer] = await ownedServices('db-primary', 1);
  const sql = `BEGIN;
    DO $fixture$ BEGIN
      IF (SELECT count(*) FROM users WHERE id BETWEEN 1000 AND 1999) <> 1000
          OR (SELECT count(*) FROM products WHERE initial_stock = 500000 AND max_per_user = 500000) <> 8
          OR EXISTS (SELECT FROM orders WHERE user_id NOT BETWEEN 1000 AND 1999) THEN
        RAISE EXCEPTION 'Synthetic fixture seed or order scope does not match';
      END IF;
    END $fixture$;
    TRUNCATE order_items, orders RESTART IDENTITY;
    UPDATE products SET stock = initial_stock;
    ANALYZE products;
    ANALYZE orders;
    ANALYZE order_items;
    COMMIT;`;
  await execute('docker', ['exec', writer.id, 'psql', '-XqAt', '-U', 'postgres', '-d', 'flashsale_db',
    '-v', 'ON_ERROR_STOP=1', '-c', sql], { env, timeout: 30000 });
}

async function waitForFaultProbe(trial, phase, workloadActive, check) {
  for (let i = 0; i < 20 && workloadActive(); i++) {
    try {
      const observation = await check();
      record('resilience_probe', { trial, phase, ...observation });
      if (observation.passed && workloadActive()) return;
    } catch (error) {
      record('resilience_probe', { trial, phase, error: error.name });
    }
    await sleep(300);
  }
  throw new Error(phase + ' probe did not converge while k6 was running');
}

async function verifyOneFault(service, workloadActive) {
  const trial = 'fault-' + service;
  const [ingress] = await ownedServices('nginx-ingress', 1);
  assert.equal(await docker('port', ingress.id, '80/tcp'), '127.0.0.1:' + port);
  const backends = await ownedServices('backend', 2);
  const [target] = service === 'backend' ? backends : await ownedServices('db-standby', 1);
  const backendFailure = service === 'backend';
  assert(workloadActive(), 'k6 ended before fault injection');
  record('resilience_injection', { trial, service, id: target.id });
  try {
    await execute('docker', ['stop', '--time', '8', target.id], { env, timeout: 18000 });
    record('resilience_stopped', { trial, service, id: target.id });
    const expectedBackend = backendFailure ? backends[1].host : null;
    await waitForFaultProbe(trial, 'outage_catalog', workloadActive, async () => {
      const response = await get('products');
      const backend = response.headers.get('x-backend-id');
      const source = response.headers.get('x-read-from');
      const expectedSource = backendFailure ? 'db-standby' : 'primary-fallback';
      return { status: response.status, backend, source,
        passed: response.ok && source === expectedSource && (!expectedBackend || backend === expectedBackend) };
    });
    const login=await fetch(base+'/api/session/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"user_id":1999}'});
    assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    const key = randomUUID();
    await waitForFaultProbe(trial, 'outage_checkout', workloadActive, async () => {
      const response = await fetch(base + '/api/flashsale/checkout', {
        signal: AbortSignal.timeout(3000), method: 'POST',
        headers: { Cookie:cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ user_id: 1999, payment_method: 'QRIS',
          items: [{ product_id: 1, quantity: 1 }, { product_id: 8, quantity: 1 }] }),
      });
      const backend = response.headers.get('x-backend-id');
      const { order } = response.ok ? await response.json() : {};
      return { status: response.status, backend, orderId: order?.id,
        passed: [200, 201].includes(response.status) && order?.status === 'CONFIRMED' &&
          order.items?.length === 2 && (!expectedBackend || backend === expectedBackend) };
    });
  } finally {
    await execute('docker', ['start', target.id], { env, timeout: 18000 });
    record('resilience_restarted', { trial, service, id: target.id });
  }
  await waitForFaultProbe(trial, 'recovery', workloadActive, async () => {
    const response = await get(backendFailure ? 'ready' : 'products');
    const backend = response.headers.get('x-backend-id');
    const source = response.headers.get('x-read-from');
    return { status: response.status, backend, source,
      passed: response.ok && (backendFailure ? backend === target.host : source === 'db-standby') };
  });
  record('resilience_verdict', { trial, passed: true });
}

function readEvents(log) {
  return fs.readFileSync(log, 'utf8').split(/\r?\n/).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

async function setReaderCount(count, name) {
  const log = output + '/' + name + '-controller.txt';
  const exit = await done(launch(process.execPath, ['scripts/scale-readers.cjs', String(count)], { env }, log));
  record('reader_preparation', { name, count, exit, events: readEvents(log) });
  if (exit !== 0) throw new Error('Replica configuration failed at ' + name);
}

async function resetReaderComparison(count, name) {
  await setReaderCount(count, name);
  // A failed prewarm can leave a running, ineligible standby outside read routing.
  const remaining = await docker(...composeArgs, 'ps', '-q', 'db-r2', 'db-r3');
  if (!remaining) return;
  const containers = JSON.parse(await docker('inspect', ...remaining.split(/\r?\n/)));
  for (const item of containers) {
    assert.equal(item.Config.Labels['com.docker.compose.project'], project);
    assert(['db-r2', 'db-r3'].includes(item.Config.Labels['com.docker.compose.service']));
  }
  await execute('docker', ['stop', ...containers.map((item) => item.Id)], { env, timeout: 30000 });
  record('reader_orphan_stopped', { name, services: containers.map((item) => item.Config.Labels['com.docker.compose.service']) });
}

async function compareReaderScaling() {
  const { vus, readPercent, duration, proactive, reactive } = readerComparison;
  const log = output + '/readers-reactive-controller.txt';
  const [ingress] = await ownedServices('nginx-ingress', 1);
  assert.equal(await docker('port', ingress.id, '80/tcp'), '127.0.0.1:' + port);
  await waitForSources(['db-standby']);
  await resetSyntheticOrders();
  const controller = launch(process.execPath, ['scripts/scale-readers.cjs'], {
    env: { ...env, SCALE_READER_RUN_SECONDS: String(reactive.controllerSeconds) },
  }, log);
  const controlExit = done(controller);
  try {
    await run('readers-reactive', vus, readPercent, { DURATION: duration });
  } finally {
    const exit = await controlExit;
    const events = readEvents(log);
    const samples = events.filter(({ kind }) => kind === 'reader_sample').length;
    const requests = events.filter(({ kind }) => kind === 'reader_scale_requested');
    const membership = events.filter(({ kind }) => kind === 'reader_membership');
    const converged = requests.every((request) => membership.some((change) =>
      change.at >= request.at && change.from.length === request.from && change.to.length === request.target));
    record('reactive_readers_verdict', { exit, samples, requests, membership, converged });
    if (exit !== 0 || !samples || !converged) {
      failedChecks.push({ name: 'readers-reactive-controller', exit });
    }
    await resetReaderComparison(reactive.initialReaders, 'readers-reactive-reset');
  }
  try {
    await setReaderCount(proactive.initialReaders, 'readers-proactive-prewarm');
    await resetSyntheticOrders();
    await waitForSources(['db-standby', 'db-r2']);
    await run('readers-proactive', vus, readPercent, { DURATION: duration });
  } finally {
    await resetReaderComparison(reactive.initialReaders, 'readers-proactive-reset');
  }
}

async function provisionReplicas() {
  const started = Date.now();
  compose('up', '-d', '--no-deps', '--wait', 'db-r2', 'db-r3');
  const states = compose('exec', '-T', 'db-primary', 'psql', '-XAt', '-U', 'postgres', '-d', 'flashsale_db',
    '-c', 'SELECT application_name, state, pg_wal_lsn_diff(pg_current_wal_lsn(),replay_lsn) FROM pg_stat_replication ORDER BY 1');
  if (!['r1', 'r2', 'r3'].every((id) => states.includes(id + '|streaming|'))) throw new Error('Standbys not streaming');
  env.FLASH_READERS = 'db-standby,db-r2,db-r3';
  compose('up', '-d', '--no-deps', '--wait', 'backend');
  record('replica_provision', { states, durationMs: Date.now() - started,
    observed: await waitForSources(['db-standby', 'db-r2', 'db-r3']) });
  await run('three-readers', 100, 90);
  env.FLASH_READERS = 'db-standby,db-r2';
  compose('up', '-d', '--no-deps', '--wait', 'backend');
  compose('stop', 'db-r3');
  record('replica_removed', { removed: 'db-r3', observed: await waitForSources(['db-standby', 'db-r2']) });
  await run('two-readers', 100, 90);
  env.FLASH_READERS = 'db-standby';
  compose('up', '-d', '--no-deps', '--wait', 'backend');
  compose('stop', 'db-r2');
  record('replica_removed', { removed: 'db-r2', observed: await waitForSources(['db-standby']) });
}

function restoreFixedBackends() {
  compose('up', '-d', '--no-deps', '--wait', '--scale', 'backend=2', 'backend');
}

async function runAuto(name, vus, mix, threshold) {
  const log = output + '/' + name + '-controller.txt';
  const controller = launch(process.execPath, ['scripts/scale-backends.cjs'], {
    env: { ...env, SCALE_OUT_CPU: threshold, SCALE_RUN_SECONDS: '75' },
  }, log);
  const controlExit = done(controller);
  try {
    await run(name, vus, mix);
  } finally {
    const exit = await controlExit;
    try {
      const events = readEvents(log);
      const requests = events.filter(({ kind }) => kind === 'scale_requested');
      const probes = events.filter(({ kind }) => kind === 'routing_probe');
      const converged = requests.every((request) => probes.some((probe) =>
        probe.at >= request.at && probe.target === request.target && probe.passed));
      record('controller_exit', { name, exit, threshold, requests: requests.length, converged });
      if (exit !== 0 || !converged) failedChecks.push({ name: name + '-controller', exit });
    } finally {
      restoreFixedBackends();
    }
  }
}

async function verifyScaleIn() {
  compose('up', '-d', '--no-deps', '--no-recreate', '--wait', '--scale', 'backend=3', 'backend');
  const log = output + '/scale-in-controller.txt';
  const controller = launch(process.execPath, ['scripts/scale-backends.cjs'], {
    env: { ...env, SCALE_OUT_CPU: '1000000', SCALE_IN_CPU: '100', SCALE_RUN_SECONDS: '225' },
  }, log);
  const ended = done(controller);
  try {
    await run('scale-in-10', 10, 90, { DURATION: '210s' });
  } finally {
    const exit = await ended;
    const routing = readEvents(log).findLast((item) => item.kind === 'routing_probe' && item.target === 2);
    const passed = exit === 0 && routing?.passed === true;
    record('scale_in_verdict', { calibratedIdleCpu: 100, scaleOutDisabledForTrial: true, exit, routing, passed });
    if (!passed) failedChecks.push({ name: 'scale-in-controller', exit });
    restoreFixedBackends();
  }
}

async function main() {
  const ingress = compose('ps', '-q', 'nginx-ingress');
  const labels = JSON.parse(execFileSync('docker', ['inspect', '-f', '{{json .Config.Labels}}', ingress], { encoding: 'utf8' }));
  if (labels['com.docker.compose.project'] !== project || !(await get('health')).ok) throw new Error('Unverified load target');
  fs.mkdirSync(output, { recursive: true });
  env.FLASH_READERS = 'db-standby';
  env.FLASH_BACKEND_COUNT = '2';
  restoreFixedBackends();
  await waitForSources(['db-standby']);
  if (process.env.P3_FULL_MATRIX === 'yes') {
    for (const { mode, vus, readPercent } of focusedRetest ? failedMatrixCells : matrix) {
      const name = mode + '-' + readPercent + '-' + vus;
      await resetSyntheticOrders();
      if (env.P3_RESET_BETWEEN_TRIALS === 'yes') record('synthetic_state_reset', { name });
      if (mode === 'fixed') await run(name, vus, readPercent);
      else await runAuto(name, vus, readPercent, process.env.SCALE_OUT_CPU || '75');
    }
    if (env.P3_RESILIENCE === 'yes') {
      try { await compareReaderScaling(); } catch (error) {
        record('reader_comparison_failed', { message: error.message.split('\n')[0] });
        failedChecks.push({ name: 'reader-comparison' });
      }
    }
    if (!focusedRetest) {
      await provisionReplicas();
      await verifyScaleIn();
    }
    if (env.P3_RESILIENCE === 'yes') {
      for (const { service, vus, readPercent, duration } of resilienceTrials) {
        await run('fault-' + service, vus, readPercent, { LOG_FAULTS: 'yes', DURATION: duration },
          (active) => verifyOneFault(service, active));
      }
    }
  } else {
    for (const tier of [500, 1000]) await run('fixed-' + tier, tier, 90);
    await provisionReplicas();
    await runAuto('scaled-100', 100, 90, process.env.SCALE_OUT_CPU || '1');
    for (const mix of [70, 40, 10]) await run('mix-' + mix + '-10', 10, mix);
  }
  if (!focusedRetest) await run('arrival-50', 10, 40, { ARRIVAL_RATE: '50' });
  fs.writeFileSync(output + '/audit.json', JSON.stringify(await (await get('stats')).json(), null, 2));
  record('load_verdict', { passed: failedChecks.length === 0, failedChecks });
  if (failedChecks.length) process.exitCode = 1;
}
main().catch((error) => {
  const message = error.message.split('\n')[0];
  if (fs.existsSync(output)) record('failed', { message });
  else console.error(message);
  process.exitCode = 1;
});
