'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const { assertServiceScope, assertIngressBinding } = require('../scripts/scaling-scope.cjs');
const { routingEvidence, hostCounters, hostUsage } = require('../scripts/scale-backends.cjs');
const { withTopologyLock } = require('../scripts/topology-lock.cjs');

const [docker, project, portText] = process.argv.slice(2);
const cpuDemo = process.argv[5] === '--cpu-demo';
const r2ReplicaMatrix = process.argv[5] === '--r2-replica-matrix';
if (r2ReplicaMatrix) assert.match(project || '', /^fs-rebuild-r2-[a-f0-9]{8}-acceptance-full$/);
const writeCheck = process.argv[5] === '--write-a-check';
const shardOutage = process.argv[5] === '--write-c-outage';
const sharding = process.argv[5] === '--write-c' || shardOutage;
const eventOnly = /^--scale-event-(control|opt|queue)$/.test(process.argv[5]);
const anchor = /^--scale-minute-(opt|queue|backoff)$/.test(process.argv[5]);
const backoff = process.argv[5]==='--scale-minute-backoff';
const requestedMode = anchor ? (backoff ? '--scale-queue' : process.argv[5].replace('-minute','')) :
  eventOnly ? process.argv[5].replace('-event','') : process.argv[5];
const scaleMode = ['--scale-opt','--scale-queue','--scale-check','--scale-control','--scale-ui','--scale-regression'].includes(requestedMode) && requestedMode;
const queued = ['--scale-queue','--scale-check','--scale-ui'].includes(scaleMode);
const writeExperiment = process.argv[5] === '--write-a' || writeCheck || sharding || scaleMode;
const port = Number(portText);
assert(docker && (sharding ? /^fs-write-[a-z0-9-]+-c$/ : writeExperiment ? /^fs-write-[a-z0-9-]+-a$/ : cpuDemo ? /^fs-rebuild-[a-z0-9-]+-cpu-demo$/ :
  /^fs-rebuild-[a-z0-9-]+-acceptance-full$/).test(project));
assert(port >= 18000 && port <= 18999 && Number.isInteger(port));
const filter = 'label=com.docker.compose.project=' + project;
const output = path.join('results', writeExperiment ? 'p3-write-scaling' : 'p3', project);
const origin = 'http://127.0.0.1:' + port;
const shell = promisify(execFile);
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(?:COMPOSE_|FLASH_|SCALE_|SHARD_)/i.test(key) || /^(?:CPU_BUDGET|DR_FREEZE_FILE)$/i.test(key)) delete env[key];
}
Object.assign(env, { FLASH_PORT: portText, FLASH_PG_PASSWORD: randomUUID(), FLASH_BACKEND_COUNT: '2',
  SESSION_SYNTHETIC_BUYERS:'yes', COMPOSE_PROFILES: '', CHECKOUT_PROFILE:'yes', CHECKOUT_DIAGNOSTICS: 'yes', K6_NO_USAGE_REPORT: 'true' });
const prefix = ['compose', '--env-file', '.env.example', '-p', project, '-f', 'docker-compose.yml'];
if (cpuDemo) prefix.push('-f', 'tests/cpu-demo.yml');
if (writeExperiment) prefix.push('-f', 'tests/write-scaling-profile.yml');
if (scaleMode && scaleMode !== '--scale-control') {
  prefix.push('-f','tests/scale-candidate.yml');
  Object.assign(env,{SCALE_QUEUE:queued ? 'yes' : 'no', SCALE_TOKEN_SECRET:randomUUID(),
    SCALE_CATALOG_CACHE:eventOnly ? 'yes' : 'no',
    SCALE_WORKERS:scaleMode==='--scale-check' ? 'off' : 'on'});
}
if (sharding) {
  prefix.push('-f', 'docker-compose.p3-write-shards.yml');
  Object.assign(env, { SHARD_FIXTURE_ID: randomUUID(), SHARD_FIXTURE_FAULTS: 'yes', SHARD_RECOVERY: 'manual' });
}
const list = value => value.split(/\r?\n/).filter(Boolean);
const cli = async (...args) => (await shell(docker, args, { env, timeout: 120000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
const dc = (...args) => cli(...prefix, ...args);
const volumes = () => cli('volume', 'ls', '-q', '--filter', filter).then(list);
const networks = () => cli('network', 'ls', '-q', '--filter', filter).then(list);
const owned = () => cli('ps', '-aq', '--no-trunc', '--filter', filter).then(list);
const queryNode = (service, query) => dc('exec', '-T', service, 'psql', '-XqAt', '-U', 'postgres', '-d', 'flashsale_db',
  '-v', 'ON_ERROR_STOP=1', '-c', query);
const sql = query => queryNode('db-primary', query);
const buyerCookies=new Map();
async function request(route,options={}) {
  if(route.startsWith('flashsale/')){
    const id=options.body ? JSON.parse(options.body).user_id : 1;
    if(!buyerCookies.has(id)){
      const login=await fetch(origin+'/api/session/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user_id:id})});
      if(!login.ok) return login;
      buyerCookies.set(id,login.headers.get('set-cookie').split(';')[0]);
    }
    options={...options,headers:{...options.headers,Cookie:buyerCookies.get(id)}};
  }
  return fetch(origin+'/api/'+route,{...options,signal:AbortSignal.timeout(5000)});
}
function record(event, details = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...details });
  fs.appendFileSync(path.join(output, 'events.ndjson'), line + '\n');
  if (event !== 'resource_sample') console.log(line);
}
async function containers(service, stopped = false) {
  const ids = list(await dc('ps', stopped ? '-aq' : '-q', service));
  assert(ids.length > 0);
  const data = JSON.parse(await cli('inspect', ...ids));
  assertServiceScope(data, project, service, process.cwd());
  return data;
}
async function audit() {
  const response = await request('stats');
  assert.equal(response.status, 200);
  const data = await response.json();
  for (const field of ['negative_stock', 'stock_mismatches', 'duplicate_keys', 'invalid_orders']) assert.equal(data[field], '0');
  return data;
}
async function membership(target) {
  const live = await containers('backend');
  assert.equal(live.length, target);
  assert.equal((await owned()).length, target + (sharding ? 5 : 4));
  assert(live.every(container => container.State.Health.Status === 'healthy'));
  const expected = new Set(live.map(container => container.Config.Hostname));
  const samples = [];
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const response = await request('live').catch(() => null);
    samples.push({ at: Date.now(), id: response?.ok ? response.headers.get('x-backend-id') : null });
    const result = routingEvidence(expected, samples, Date.now());
    if (result.passed) {
      record('membership', { target, totalContainers: (await owned()).length, expected: [...expected], ...result });
      return live;
    }
    await wait(100);
  }
  throw new Error('Ingress did not reach stable backend membership of ' + target);
}
function followLogs(container) {
  let log = '';
  const child = spawn(docker, ['logs', '--follow', '--since', '1s', container.Id], { env, windowsHide: true });
  const completed = new Promise(resolve => {
    child.once('close', resolve);
    child.once('error', resolve);
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
  return { container, child, completed, read: () => log };
}
async function resize(target, before) {
  assertIngressBinding((await containers('nginx-ingress'))[0], port);
  const logs = target < before.length ? before.map(followLogs) : [];
  try {
    await wait(250);
    await dc('up', '-d', '--no-deps', '--no-recreate', '--wait', '--scale', 'backend=' + target, 'backend');
    const after = await membership(target);
    const afterIds = new Set(after.map(container => container.Id));
    for (const log of logs.filter(entry => !afterIds.has(entry.container.Id))) {
      const drained = list(log.read()).flatMap(line => {
        try { return [JSON.parse(line)]; } catch { return []; }
      }).find(row => row.event === 'backend_drained' && row.signal === 'SIGTERM');
      record('drain', { target, backend: log.container.Config.Hostname, drained: drained || null });
      assert(drained, 'Retired backend must record graceful SIGTERM drain');
    }
    return after;
  } finally {
    for (const log of logs) log.child.kill();
    await Promise.all(logs.map(entry => entry.completed));
  }
}
async function lifecycle() {
  let members = await membership(2);
  const keyPrefix = randomUUID().slice(0, 8);
  const keys = new Set();
  const failures = [];
  let stop = false;
  let attempts = 0;
  const traffic = (async () => {
    while (!stop) {
      const key = keyPrefix + randomUUID().slice(8);
      attempts++;
      try {
        const options = { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
          body: JSON.stringify({ user_id: 1000, payment_method: 'QRIS',
            items: [{ product_id: 1, quantity: 1 }, { product_id: 3, quantity: 1 }] }) };
        const initial = await request('flashsale/checkout', options);
        assert.equal(initial.status, 201);
        const order = (await initial.json()).order;
        assert.equal(order.items.length, 2);
        const retry = await request('flashsale/checkout', options);
        assert.equal(retry.status, 200);
        assert.deepEqual((await retry.json()).order, order);
        keys.add(key);
      } catch (error) {
        failures.push(error.message.split('\n')[0]);
      }
      await wait(100);
    }
  })();
  try {
    for (const target of [3, 4, 5, 6, 5, 4, 3, 2]) members = await resize(target, members);
  } finally {
    stop = true;
    await traffic;
    const data = await audit();
    record('lifecycle_checkout', { attempts, verifiedKeys: keys.size, failures, audit: data });
    assert(keys.size > 10);
    assert.deepEqual(failures, []);
    assert.equal(Number(data.orders), keys.size);
    assert.equal(Number(data.items), keys.size * 2);
  }
}

function samplesFromNetstat(data) {
  const lines = list(data);
  const i = lines.findIndex(line => line.startsWith('TcpExt:'));
  const values = Object.fromEntries(lines[i].split(/\s+/).map((key, index) => [key, Number(lines[i + 1].split(/\s+/)[index])]));
  return Object.fromEntries(['ListenOverflows', 'ListenDrops', 'TCPReqQFullDrop', 'TCPBacklogDrop'].map(key => [key, values[key]]));
}
const writerSampleSql = `SELECT json_build_object(
  'clients', count(*) FILTER (WHERE backend_type='client backend'),
  'locks', count(*) FILTER (WHERE wait_event_type='Lock'),
  'ioWaits', count(*) FILTER (WHERE wait_event_type='IO'),
  'maxConnections', current_setting('max_connections'),
  'waitEvents', (SELECT jsonb_object_agg(event, n) FROM (SELECT wait_event_type||':'||wait_event event, count(*) n
    FROM pg_stat_activity WHERE wait_event IS NOT NULL GROUP BY 1) waits),
  'oldestTransactionMs', max(extract(epoch FROM clock_timestamp()-xact_start)*1000),
  'oldestLockWaitMs', (SELECT max(extract(epoch FROM clock_timestamp()-waitstart)*1000) FROM pg_locks WHERE NOT granted),
  'walBytes', (SELECT wal_bytes FROM pg_stat_wal),
  'ungrantedLocks', (SELECT count(*) FROM pg_locks WHERE NOT granted),
  'prepared', (SELECT count(*) FROM pg_prepared_xacts WHERE database=current_database()),
  'oldestPreparedSeconds', (SELECT max(extract(epoch FROM clock_timestamp()-prepared)) FROM pg_prepared_xacts WHERE database=current_database()),
  'dbIo', (SELECT row_to_json(s) FROM (SELECT blks_read, blks_hit, blk_read_time, blk_write_time,
    xact_commit, xact_rollback FROM pg_stat_database WHERE datname=current_database()) s),
  'tables', (SELECT jsonb_object_agg(relname,jsonb_build_array(n_tup_ins,n_tup_upd,n_tup_hot_upd,n_dead_tup))
    FROM pg_stat_user_tables WHERE relname IN ('orders','order_items','products')),
  'wal', (SELECT jsonb_agg(jsonb_build_object('standby',application_name,'state',state,
    'lagBytes',pg_wal_lsn_diff(pg_current_wal_lsn(),replay_lsn))) FROM pg_stat_replication))
  FROM pg_stat_activity WHERE pid <> pg_backend_pid()`;
async function benchmark(name, vus, catalog, auto = false, { cartProfile = 'standard', limited = false } = {}) {
  const [writer] = await containers('db-primary');
  const mount = writer.Mounts.find(entry => entry.Destination === '/var/lib/postgresql/data');
  assert.equal(mount?.Type, 'volume');
  assert.equal(mount.Name, project + '_primary-data');
  assert.equal(await sql('SELECT count(*) FROM users WHERE id BETWEEN 1000 AND 1999'), '1000');
  assert.equal(await sql('SELECT count(*) FROM orders WHERE user_id NOT BETWEEN 1000 AND 1999'), '0');
  if (sharding) {
    const prior = await waitForShardAudit();
    assert.equal(prior.pending, '0');
    await sql('TRUNCATE TABLE order_items, orders, fs_dist.sku_fence, fs_dist.claim, fs_dist.branch_marker RESTART IDENTITY');
    for (const service of ['db-shard-a','db-shard-b']) {
      const [owner] = await containers(service);
      const data = owner.Mounts.find(entry => entry.Destination === '/var/lib/postgresql/data');
      assert.equal(data?.Name, project + '_' + service.slice(3) + '-data');
      await queryNode(service, `TRUNCATE fs_dist.branch_marker,fs_dist.user_product_quota;
        UPDATE products SET initial_stock=500000,stock=500000,max_per_user=500000,
          sale_start_at=now()-interval '1 hour',sale_end_at=now()+interval '1 day'`);
    }
    if (limited) await queryNode('db-shard-b','UPDATE products SET initial_stock=50, stock=50 WHERE id=1');
  } else {
    if (queued) {
      assert.equal(await sql("SELECT count(*) FROM scale_command WHERE state IN ('PENDING','WAITING')"),'0');
      await sql('TRUNCATE scale_command');
    }
    await sql('TRUNCATE TABLE order_items, orders RESTART IDENTITY; UPDATE products SET initial_stock=500000,stock=500000');
    if (limited) await sql('UPDATE products SET initial_stock=50,stock=50 WHERE id=1');
  }
  await sql('VACUUM (ANALYZE) orders, order_items, products');
  const start = new Date().toISOString();
  const duration = scaleMode && !anchor ? '15s' : '60s';
  const childEnv = { ...env, BASE_URL: origin, VUS: String(vus), READ_PERCENT: String(catalog), DURATION: duration,
    ARRIVAL_RATE: '', THINK_SECONDS: '0.2', LEDGER: '', CART_PROFILE: cartProfile, LOG_FAULTS: '' };
  if (eventOnly) Object.assign(childEnv,{EVENT_PROFILE:'yes', EVENT_SECONDS:'15',EVENT_SAMPLE:'0.0003',
    EVENT_VISITORS:'1000000',EVENT_PEAK_FACTOR:'3',REQUESTS_PER_VISITOR:'2'});
  if (backoff) childEnv.SCALE_CLIENT_BACKOFF='yes';
  if (r2ReplicaMatrix) childEnv.WORKLOAD_SEED = '131';
  if (r2ReplicaMatrix) childEnv.WORKLOAD_SEED = '131';
  function run(file, args, fileName, processEnv) {
    const fd = fs.openSync(path.join(output, fileName), 'w');
    try {
      const child = spawn(file, args, { env: processEnv, stdio: ['ignore', fd, fd], windowsHide: true, timeout: 105000 });
      return { child, exit: new Promise(resolve => {
        child.once('close', code => resolve(code));
        child.once('error', () => resolve(null));
      }) };
    } finally { fs.closeSync(fd); }
  }
  const relative = path.join(output, name + '.json');
  const sockets = () => dc('exec', '-T', 'nginx-ingress', 'cat', '/proc/net/netstat').then(samplesFromNetstat);
  const startNet = await sockets();
  record('load_start', { name, vus, catalog, auto, duration, cartProfile, limited });
  const ledgerFile = path.join(output,name+'-tickets.ndjson');
  const logArgs = queued ? ['--log-format','raw','--log-output=file='+ledgerFile] : ['--log-output=none'];
  const load = run('k6', ['run', '--quiet', ...logArgs, '--summary-export', relative, scaleMode ? 'tests/scale-load.js' : 'tests/stress-test.js'],
    name + '.txt', childEnv);
  const controller = auto && run(process.execPath, ['scripts/scale-backends.cjs'], name + '-controller.ndjson',
    { ...env, FIXTURE_PROJECT: project, SCALE_VM_HEADROOM: 'yes', SCALE_RUN_SECONDS: '65', SCALE_BACKEND_MAX: '6' });
  let previous;
  for (;;) {
    if (await Promise.race([load.exit.then(() => true), wait(7000, false)])) break;
    try {
      const ids = await owned();
      const [rawStats, writer, vm, shardDb] = await Promise.all([
        cli('stats', '--no-stream', '--format', '{{json .}}', ...ids),
        sql(writerSampleSql),
        dc('exec', '-T', 'db-primary', 'cat', '/proc/stat', '/proc/meminfo'),
        sharding ? Promise.all(['db-shard-a','db-shard-b'].map(async node => [node, JSON.parse(await queryNode(node, writerSampleSql))])).then(Object.fromEntries) : null,
      ]);
      const current = hostCounters(vm);
      let generator;
      if (anchor && process.platform==='win32' && Number.isInteger(load.child.pid)) {
        const command = `$p=Get-Process -Id ${load.child.pid} -ErrorAction SilentlyContinue; if($p){[pscustomobject]@{pid=$p.Id;cpuSeconds=$p.CPU;rss=$p.WorkingSet64}|ConvertTo-Json -Compress}`;
        const sample = await shell('powershell',['-NoProfile','-Command',command],{timeout:5000});
        if (sample.stdout.trim()) generator=JSON.parse(sample.stdout);
      }
      const queue = queued ? JSON.parse(await sql("SELECT json_build_object('depth',count(*),'oldestSeconds',extract(epoch FROM now()-min(enqueued))) FROM scale_command WHERE state='PENDING'")) : null;
      record('resource_sample', { name, queue, generator, writer: JSON.parse(writer), shardDb, host: hostUsage(previous, current),
        stats: list(rawStats).map(JSON.parse) });
      previous = current;
    } catch (error) {
      record('sample_error', { name, message: error.message.split('\n')[0] });
    }
  }
  const exit = await load.exit;
  if (controller) assert.equal(await controller.exit, 0);
  assert([0, 99].includes(exit) && fs.existsSync(relative), 'Incomplete k6 trial ' + name);
  const m = JSON.parse(fs.readFileSync(relative, 'utf8')).metrics;
  await wait(4500);
  let queueSummary;
  if (queued) {
    const deadline = Date.now()+65000;
    while (Date.now()<deadline && await sql("SELECT count(*) FROM scale_command WHERE state IN ('WAITING','PENDING')") !== '0') await wait(500);
    const summarySql = fs.readFileSync('tests/scale-summary.sql','utf8');
    const summary = JSON.parse(await sql(anchor ? summarySql.replaceAll('15 seconds','60 seconds')
      .replaceAll('First15s','First60s') : summarySql));
    queueSummary = summary;
    const received = list(fs.readFileSync(ledgerFile,'utf8')).filter(line=>line.startsWith('{"key":')).map(line=>JSON.parse(line).key);
    const stored = new Set(list(await sql('SELECT key FROM scale_command')));
    const missing = received.filter(key=>!stored.has(key));
    record('queue_finish',{name,...summary,clientTickets:received.length,missing:missing.length,storedWithoutTicket:stored.size-new Set(received).size});
    assert(received.length>0 && missing.length===0,'Client ticket reconciliation');
    assert.equal(summary.pending+summary.waiting,0,'Unfinished accepted commands');
    assert.equal(summary.confirmed,Number(await sql('SELECT count(*) FROM orders')));
  }
  const logs = await dc('logs', '--no-color', '--no-log-prefix', '--since', start, 'backend');
  fs.writeFileSync(path.join(output, name + '-writer.ndjson'), list(logs).filter(l =>
    /"event":"checkout_(db_diagnostics|profile)"/.test(l)).join('\n') + '\n');
  const endNet = await sockets();
  record('load_finish', { name, exit, errors: m.technical_error.value, throughput: m.http_reqs.rate,
    commitsPerSecond: queueSummary ? (anchor ? queueSummary.commitsFirst60s/60 : queueSummary.commitsFirst15s/15) : m.checkout_commits.rate,
    commitSource: queueSummary ? 'DB finished in '+duration+' from first submission' : 'HTTP confirmed 201',
    refusals: m.transport_connection_refused.count,
    transportTimeouts: m.transport_timeouts.count, http503: m.service_unavailable_errors.count,
    ingressTcpDelta: Object.fromEntries(Object.keys(endNet).map(key => [key, endNet[key] - startNet[key]])),
    catalogP95: m['http_req_duration{operation:catalog}']['p(95)'],
    checkoutP95: m['http_req_duration{operation:checkout}']['p(95)'], audit: sharding ? await waitForShardAudit() : await audit() });
}

async function waitForShardAudit() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await request('stats');
    assert.equal(response.status, 200);
    const value = await response.json();
    if (value.pending !== '0') { await wait(1000); continue; }
    for (const field of ['negative_stock','stock_mismatches','duplicate_keys','invalid_orders','sku_fences',
      'participant_mismatches','quota_mismatches']) assert.equal(value[field], '0', field);
    assert(Object.values(value.prepared).every(count => count === '0'));
    return value;
  }
  throw new Error('Unresolved prepared checkouts after workload');
}

async function cleanup() {
  const known = new Set(await owned());
  const volumeNames = await volumes();
  if (writeExperiment) {
    const services = known.size ? JSON.parse(await cli('inspect', ...known)) : [];
    for (const service of services) {
      const role = service.Config.Labels['com.docker.compose.service'];
      assert(['redis-session','db-primary', 'db-standby', 'backend', 'nginx-ingress', ...(sharding ? ['db-shard-a','db-shard-b'] : [])].includes(role));
      assertServiceScope([service], project, role, process.cwd());
    }
    const names = await networks();
    for (const id of names) {
      const [network] = JSON.parse(await cli('network', 'inspect', id));
      assert.equal(network.Labels['com.docker.compose.project'], project);
      assert([project + '_app', project + '_db'].includes(network.Name));
      assert(Object.keys(network.Containers || {}).every(container => known.has(container)));
    }
    record('verified_teardown_scope', { project, services: services.map(service => service.Name),
      volumes: volumeNames, networks: names });
  }
  for (const name of volumeNames) {
    const [volume] = JSON.parse(await cli('volume', 'inspect', name));
    const role = volume.Labels['com.docker.compose.volume'];
    assert(['primary-data', 'standby-data', ...(sharding ? ['shard-a-data','shard-b-data'] : [])].includes(role));
    assert.equal(volume.Labels['com.docker.compose.project'], project);
    assert.equal(name, project + '_' + role);
    assert(list(await cli('ps', '-aq', '--no-trunc', '--filter', 'volume=' + name)).every(id => known.has(id)));
  }
  await dc('down', '--volumes');
  const counts = [(await owned()).length, (await volumes()).length, (await networks()).length];
  record('teardown', { containers: counts[0], volumes: counts[1], networks: counts[2] });
  assert.deepEqual(counts, [0, 0, 0]);
}
async function automaticDemo() {
  const initial = await membership(2);
  if (process.env.R2_VERIFY_FREEZE === 'yes') {
    const freezeFile = path.resolve(output, 'synthetic-dr-freeze.flag');
    fs.writeFileSync(freezeFile, 'Disposable controller policy assertion\n', { flag: 'wx' });
    const frozen = async (extra, expected) => {
      const { stdout } = await shell(process.execPath, ['scripts/scale-backends.cjs'], {
        env: { ...env, FIXTURE_PROJECT: project, SCALE_CPU_DEMO: 'yes', SCALE_RUN_SECONDS: '6', ...extra },
        timeout: 15000, windowsHide: true,
      });
      const events = list(stdout).map(JSON.parse);
      assert(events.length >= 1 && events.every(entry => entry.kind === 'frozen' && entry[expected] === true));
      record('controller_freeze_check', { expected, events, replicas: (await containers('backend')).length });
    };
    await withTopologyLock(project, () => frozen({}, 'topologyLock'));
    await frozen({ DR_FREEZE_FILE: freezeFile }, 'drFreeze');
  }
  const controllerFile = path.join(output, 'controller.ndjson');
  const log = fs.openSync(controllerFile, 'w');
  const controller = spawn(process.execPath, ['scripts/scale-backends.cjs'], {
    env: { ...env, FIXTURE_PROJECT: project, SCALE_CPU_DEMO: 'yes', SCALE_VM_HEADROOM: 'yes', SCALE_RUN_SECONDS: '540' },
    stdio: ['ignore', log, log], windowsHide: true,
  });
  fs.closeSync(log);
  const exit = once(controller, 'close');
  const rows = () => list(fs.readFileSync(controllerFile, 'utf8')).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  const worker = `
    const end = Date.now() + 75000;
    let requests = 0, failed = 0;
    async function lane() {
      while (Date.now() < end) {
        try {
          const result = await fetch('http://127.0.0.1:3000/api/fixture-cpu', { signal: AbortSignal.timeout(3000) });
          if (!result.ok || !(await result.json()).rounds) throw new Error('CPU response failed');
          requests++;
        } catch { failed++; await new Promise(resolve => setTimeout(resolve, 100)); }
      }
    }
    Promise.all([lane(), lane()]).then(() => console.log(JSON.stringify({requests, failed})));
  `;
  const workers = initial.map(container => cli('exec', container.Id, 'node', '-e', worker)
    .then(value => ({ backend: container.Config.Hostname, ...JSON.parse(value) })));
  const loadDone = Promise.allSettled(workers);
  try {
    const results = await loadDone;
    const grew = rows().some(e => e.kind === 'containers_ready' && e.target === 3);
    const samples = results.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    record('cpu_workload', { location: 'backend loopback', durationSeconds: 75, samples, grew });
    assert(grew, 'No legitimate automatic scale-out within the measured pressure window');
    const idleDeadline = Date.now() + 420000;
    while (Date.now() < idleDeadline && !rows().some(e => e.kind === 'routing_probe' && e.target === 2 && e.passed)) await wait(1000);
    const evidence = rows();
    const out = evidence.filter(e => e.kind === 'scale_requested' && e.target > e.from);
    const inward = evidence.find(e => e.kind === 'scale_requested' && e.target < e.from);
    assert.equal(out.length, 1, 'The short sustained workload should permit only one scale-out');
    assert(Date.parse(out[0].at) - out[0].trigger >= 30000);
    assert(evidence.some(e => e.kind === 'routing_probe' && e.target === 3 && e.passed));
    assert(inward && Date.parse(inward.at) - inward.trigger >= 180000);
    assert(Date.parse(inward.at) - Date.parse(out[0].at) >= 120000);
    await membership(2);
    record('automatic_result', { out: out[0], inward, audit: await audit() });
  } finally {
    await loadDone;
    controller.kill();
    await exit;
  }
}
async function singleWriterRegression() {
  const post = async (user, ids, key = randomUUID(), payment = 'QRIS') => {
    const response = await request('flashsale/checkout', { method: 'POST', headers: {
      'Content-Type': 'application/json', 'Idempotency-Key': key,
    }, body: JSON.stringify({ user_id: user, payment_method: payment,
      items: ids.map(product_id => ({ product_id, quantity: 1 })) }) });
    return { status: response.status, body: await response.json() };
  };
  const expect = async (probe, predicate) => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const result = await probe().catch(() => null);
      if (result && await predicate(result)) return result;
      await wait(400);
    }
    throw new Error('Expected fixture route did not recover');
  };
  await membership(2);
  await sql("UPDATE products SET initial_stock=1, stock=1 WHERE id=8; UPDATE products SET sale_end_at=now() WHERE id=4");
  const checks = ['INVALID_CHECKOUT', 'INVALID_CHECKOUT', 'INVALID_PRODUCT', 'SALE_CLOSED'];
  assert.deepEqual((await Promise.all([post(1, [], randomUUID()), post(1, [1], randomUUID(), 'CARD'),
    post(1, [1, 123]), post(1, [1, 4])])).map(item => item.body.code), checks);
  assert.equal((await audit()).orders, '0');
  const key = randomUUID();
  const pair = await Promise.all([post(1, [1, 3], key), post(1, [3, 1], key)]);
  assert.deepEqual(pair.map(result => result.status).sort(), [200, 201]);
  assert.deepEqual(pair[0].body.order, pair[1].body.order);
  assert.equal(pair[0].body.order.items.length, 2);
  assert.equal(pair[0].body.order.total_amount, '3348000.00');
  assert.equal((await post(1, [1, 2], key)).body.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await post(1, [1])).body.code, 'USER_LIMIT');
  const hot = await Promise.all([1, 2, 3].map(buyer => post(buyer, [7, 8])));
  assert.equal(hot.filter(result => result.status === 201).length, 1);
  assert.equal(hot.filter(result => result.body.code === 'SOLD_OUT').length, 2);
  assert.equal((await audit()).orders, '2');
  const [peer] = await containers('backend');
  await cli('stop', peer.Id);
  await expect(() => request('live'), result => result.ok && result.headers.get('x-backend-id') !== peer.Config.Hostname);
  await cli('start', peer.Id);
  await expect(async () => (JSON.parse(await cli('inspect', peer.Id)))[0],
    result => result.State.Health.Status === 'healthy');
  await membership(2);
  const replay = await post(1, [1, 3], key);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body.order, pair[0].body.order);
  const [reader] = await containers('db-standby');
  await cli('stop', reader.Id);
  await expect(() => request('products'), result => result.ok && result.headers.get('x-read-from') === 'primary-fallback');
  await cli('start', reader.Id);
  await expect(() => request('products'), result => result.ok && result.headers.get('x-read-from') === 'db-standby');
  const [writer] = await containers('db-primary');
  await cli('stop', writer.Id);
  const blocked = await post(2, [2, 6]);
  assert.equal(blocked.status, 503);
  await expect(() => request('products'), result => result.ok && result.headers.get('x-read-from') === 'db-standby-degraded');
  await cli('start', writer.Id);
  await expect(() => request('health'), result => result.ok);
  await expect(() => request('products'), result => result.ok && result.headers.get('x-read-from') === 'db-standby');
  assert.equal((await post(2, [2, 6])).status, 201);
  record('single_writer_regression', { rejectionsWithoutMutation: checks, duplicate: 'same receipt', lastUnit: '1 order, 2 SOLD_OUT',
    backendRestart: true, replicaFallback: true, writerOutageStatus: blocked.status, restoredCheckout: 201, audit: await audit() });
}
async function main() {
  assert.deepEqual([(await owned()).length, (await volumes()).length, (await networks()).length], [0, 0, 0]);
  for (const [type, separator] of [['container', '-'], ['volume', '_'], ['network', '_']]) {
    const args = type === 'container' ? ['ps', '-aq'] : [type, 'ls', '-q'];
    assert.equal(await cli(...args, '--filter', 'name=^' + project + separator), '');
  }
  const socket = createServer();
  socket.listen(port, '127.0.0.1');
  await once(socket, 'listening');
  await new Promise(resolve => socket.close(resolve));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.mkdirSync(output);
  try {
    if (writeExperiment) record('source_manifest', { project, origin, files: Object.fromEntries([
      'docker-compose.yml', 'tests/write-scaling-profile.yml', 'tests/stress-test.js', 'tests/final-c3.cjs',
      'tests/load-fixture.sql', 'backend/src/api/checkout.js', 'backend/src/api/server.js', 'backend/src/config/db.js',
      'database/schema.sql', 'database/init.sql', 'database/audit.sql', 'nginx/lb.conf',
      ...(scaleMode ? ['tests/scale-load.js','tests/scale-summary.sql','tests/scale-candidate.yml',
        'backend/src/api/scale-queue.js','database/scale-queue.sql','frontend/storefront-checkout.js'] : []),
      ...(sharding ? ['docker-compose.p3-write-shards.yml','database/sharding/identity.sql','database/sharding/coordinator.sql',
        'database/sharding/inventory.sql','backend/src/api/shard-sessions.js','backend/src/api/sharded-checkout.js',
        'backend/src/api/shard-audit.js','tests/write-shard-checks.cjs'] : []),
    ].map(file => [file, createHash('sha256').update(fs.readFileSync(file)).digest('hex')])) });
    await dc('up', '-d', '--build', '--wait', 'nginx-ingress', ...(sharding ? [] : ['db-standby']));
    assert.equal(await sql('SELECT pg_is_in_recovery()'), 'f');
    if (cpuDemo) {
      await automaticDemo();
      return;
    }
    if (r2ReplicaMatrix) {
      await sql(fs.readFileSync('tests/load-fixture.sql', 'utf8'));
      await membership(2);
      await benchmark('fixed-two-250', 250, 10);
      await resize(3, await containers('backend'));
      await benchmark('fixed-three-250', 250, 10);
      await resize(2, await containers('backend'));
      await benchmark('auto-250', 250, 10, true);
      return;
    }
    if (sharding) {
      await sql(`INSERT INTO users SELECT id,'Synthetic load buyer '||id,'Synthetic test address'
        FROM generate_series(1000,1999) id`);
      await require('./write-shard-checks.cjs')({ request, sql: queryNode, dc, cli, containers, audit, membership, record,
        shardOutage,
        resumeRecovery: async () => {
          env.SHARD_FIXTURE_FAULTS = 'no';
          env.SHARD_RECOVERY = 'automatic';
          await containers('backend', true);
          await dc('up','-d','--force-recreate','--no-deps','--wait','backend');
          await membership(2);
        } });
      if (shardOutage) return;
      for (const [name, vus, catalog, cartProfile, limited] of [
        ['checkout-100',100,10,'cross',false], ['checkout-500',500,10,'cross',false],
        ['checkout-1000',1000,10,'cross',false], ['balanced-100',100,40,'balanced',false],
        ['hot-100',100,10,'hot',false], ['limited-hot-100',100,10,'hot',true],
        ['browse-100',100,90,'cross',false], ['mixed-100',100,70,'cross',false],
      ]) await benchmark(name,vus,catalog,false,{cartProfile,limited});
      record('shard_check', { id: 'SC-16', pass: true, audit: await waitForShardAudit() });
      return;
    }
    if (writeCheck || (scaleMode === '--scale-opt' && !eventOnly && !anchor)) {
      await singleWriterRegression();
      if (scaleMode) await sql('TRUNCATE order_items,orders RESTART IDENTITY; UPDATE products SET initial_stock=stock');
    }
    await sql(fs.readFileSync('tests/load-fixture.sql', 'utf8'));
    if(anchor) {
      await benchmark('minute-1000',1000,10,false,{cartProfile:'cross'});
      return;
    }
    if(eventOnly) {
      if (scaleMode!=='--scale-control') {
        const seen=new Set();
        for(let i=0;i<12;i++) {
          const r=await request('products',{headers:{Prefer:'catalog-cache=250'}});
          assert.equal(r.status,200);
          assert.equal((await r.json()).length,8);
          seen.add(r.headers.get('x-catalog-cache'));
        }
        assert(seen.has('HIT'));
        record('catalog_cache',{observed:[...seen]});
      }
      await benchmark('event-arrival',100,90,false,{cartProfile:'cross'});
      return;
    }
    if (['--scale-regression','--scale-ui'].includes(scaleMode)) {
      const suiteEnv = {...env,FIXTURE_URL:origin,BROWSER_EVIDENCE_DIR:path.join(output,'browser'),
        QUEUE_BROWSER_FIXTURE:queued ? 'yes' : 'no'};
      assert(fs.existsSync(suiteEnv.BRAVE_BIN),'Provide local Chromium executable');
      async function suite(file,tests) {
        const {stdout} = await shell(process.execPath,['--test',...tests],{env:suiteEnv,timeout:90000});
        fs.writeFileSync(path.join(output,file),stdout);
      }
      if (!queued) {
        await sql('UPDATE products SET initial_stock=1,stock=1 WHERE id=8; UPDATE products SET max_per_user=1 WHERE id=1');
        await suite('live-checkout.tap',['tests/checkout.test.cjs']);
      }
      await suite('browser.tap',['tests/e2e/rebuild.test.cjs']);
      if (queued) {
        await sql('UPDATE products SET initial_stock=initial_stock-stock+1,stock=1 WHERE id=8');
        const before=Number(await sql('SELECT stock FROM products WHERE id=7'));
        async function buy(index) {
          const key=randomUUID();
          const cart={user_id:1000+index,payment_method:'QRIS',items:(index%2?[7,8]:[8,7]).map(product_id=>({product_id,quantity:1}))};
          let response=await request('flashsale/checkout',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},
            body:JSON.stringify(cart)});
          let body=await response.json();
          assert(['WAITING','PENDING'].includes(body.state) && !body.order);
          for(let n=0;n<80 && ['WAITING','PENDING'].includes(body.state);n++) {
            await wait(100);
            response=await request('flashsale/tickets/'+key,{headers:{'x-ticket-token':body.token}});
            body=await response.json();
          }
          return body.order?.status || body.code;
        }
        const outcomes=await Promise.all([0,1,2].map(buy));
        assert.deepEqual(outcomes.sort(),['CONFIRMED','SOLD_OUT','SOLD_OUT']);
        assert.equal(Number(await sql('SELECT stock FROM products WHERE id=7')),before-1);
        assert.equal(await sql('SELECT stock FROM products WHERE id=8'),'0');
        record('queue_last_unit',{outcomes});
      }
      record('regression',{queued,audit:await audit()});
      return;
    }
    if (scaleMode === '--scale-check') {
      const [backend] = await containers('backend');
      await cli('cp','tests/scale-faults.cjs',backend.Id+':/tmp/scale-faults.cjs');
      const result = JSON.parse(await cli('exec',backend.Id,'node','/tmp/scale-faults.cjs'));
      record('worker_fault_tests',result);
      const metrics=await (await request('monitor/queue')).json();
      assert.equal(metrics.completed,2);
      assert.equal(metrics.depth,1);
      record('queue_metrics',metrics);
      await dc('stop','db-primary');
      const unavailable = await request('flashsale/checkout',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':randomUUID()},
        body:JSON.stringify({user_id:1000,payment_method:'QRIS',items:[{product_id:1,quantity:1}]})});
      assert.equal(unavailable.status,503);
      await dc('up','-d','--wait','db-primary');
      const state = () => sql("SELECT count(*) FROM scale_command WHERE state='PENDING'");
      assert.equal(await state(),'1');
      await dc('exec','-T','db-primary','pg_dump','-U','postgres','-Fc','-f','/tmp/scale.dump','flashsale_db');
      await dc('exec','-T','db-primary','createdb','-U','postgres','scale_restore');
      await dc('exec','-T','db-primary','pg_restore','-U','postgres','-d','scale_restore','--exit-on-error','/tmp/scale.dump');
      const counts = await dc('exec','-T','db-primary','psql','-U','postgres','-d','scale_restore','-Atc',
        "SELECT state,count(*) FROM scale_command GROUP BY state ORDER BY state");
      assert.match(counts,/PENDING\|1/);
      assert.match(counts,/CONFIRMED\|2/);
      const restoredKey = await dc('exec','-T','db-primary','psql','-U','postgres','-d','scale_restore','-Atc',
        "SELECT key FROM scale_command WHERE state='PENDING'");
      assert.equal(restoredKey,result.pending.key);
      async function resumeWorker(host,database,expected) {
        const script = `const {pool,closePools}=require('./src/config/db');const queue=require('./src/api/scale-queue').createQueue(pool);
          (async()=>{let n=0;while(await queue.processOne())n++;console.log(n)})()
          .catch(e=>{console.error(e);process.exitCode=1}).finally(closePools)`;
        assert.equal(await cli('exec','-e','POSTGRES_HOST='+host,'-e','POSTGRES_DB='+database,
          backend.Id,'node','-e',script),String(expected));
      }
      await resumeWorker('db-primary','scale_restore',1);
      const restoredAudit=JSON.parse(await dc('exec','-T','db-primary','psql','-U','postgres','-d','scale_restore','-Atc',
        "SELECT row_to_json(a) FROM ("+fs.readFileSync('database/audit.sql','utf8').trim().replace(/;$/,'')+") a"));
      for (const field of ['negative_stock','stock_mismatches','duplicate_keys','invalid_orders']) assert.equal(Number(restoredAudit[field]),0);
      await resumeWorker('db-primary','flashsale_db',1);
      // The receipt after this snapshot must be individually detectable as missing.
      const laterKey=randomUUID();
      const later=await request('flashsale/checkout',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':laterKey},
        body:JSON.stringify({user_id:1001,payment_method:'QRIS',items:[{product_id:1,quantity:1}]})});
      assert.equal(later.status,202);
      assert.equal((await later.json()).state,'PENDING');
      const missing=await dc('exec','-T','db-primary','psql','-U','postgres','-d','scale_restore','-Atc',
        "SELECT count(*) FROM scale_command WHERE key='"+laterKey+"'");
      assert.equal(missing,'0');
      record('broker_recovery',{unavailable:unavailable.status,restored:counts,restoredAudit,missingAfterSnapshot:laterKey,audit:await audit()});
      for(let tries=0;tries<30 && await queryNode('db-standby',"SELECT count(*) FROM scale_command WHERE key='"+laterKey+"'")!=='1';tries++) await wait(250);
      await dc('stop','db-primary');
      assert.equal(await dc('ps','-q','db-primary'),'');
      assert.equal(await queryNode('db-standby','SELECT pg_promote(true,10)'),'t');
      assert.equal(await queryNode('db-standby','SELECT pg_is_in_recovery()'),'f');
      assert.equal(await queryNode('db-standby',"SELECT count(*) FROM scale_command WHERE state='PENDING'"),'1');
      await resumeWorker('db-standby','flashsale_db',1);
      assert.equal(await queryNode('db-standby',"SELECT count(*) FROM orders"),'4');
      record('fenced_promotion',{oldPrimary:'stopped',pendingReplayed:1,finalOrders:4});
      assert.equal(await cli('exec','-e','POSTGRES_HOST=db-standby',backend.Id,'node','/tmp/scale-faults.cjs','--legacy'),
        'legacy replay and conflict passed');
      record('legacy_receipt',{exactReplay:true,conflictRejected:true});
      return;
    }
    if (scaleMode) {
      for (const vus of [100,250,500,750,1000]) await benchmark('checkout-'+vus,vus,10,false,{cartProfile:'cross'});
      for (const [name,share,cart] of [['hot',10,'hot'],['uniform',10,'balanced'],['browse',95,'cross'],['mixed',90,'cross'],['repeat',10,'cross']])
        await benchmark(name+'-1000',1000,share,false,{cartProfile:cart});
      return;
    }
    if (writeExperiment) {
      record('postgres_settings', JSON.parse(await sql(`SELECT jsonb_object_agg(name,setting) FROM pg_settings
        WHERE name IN ('track_io_timing','max_connections','max_prepared_transactions','shared_buffers','synchronous_commit')`)));
      const trials = [
        ['checkout-100', 100, 10, 'cross', false], ['checkout-500', 500, 10, 'cross', false],
        ['checkout-1000', 1000, 10, 'cross', false], ['balanced-100', 100, 40, 'balanced', false],
        ['hot-100', 100, 10, 'hot', false], ['limited-hot-100', 100, 10, 'hot', true],
        ['browse-100', 100, 90, 'cross', false], ['mixed-100', 100, 70, 'cross', false],
      ];
      if (writeCheck) {
        await sql('TRUNCATE TABLE order_items, orders RESTART IDENTITY');
        await sql('UPDATE products SET initial_stock=stock');
      }
      for (const [name, vus, catalog, cartProfile, limited] of writeCheck ? trials.slice(0, 3) : trials) {
        await benchmark(name, vus, catalog, false, { cartProfile, limited });
      }
      return;
    }
    fs.writeFileSync(path.join(output, 'nginx-effective.txt'), await dc('exec', '-T', 'nginx-ingress', 'nginx', '-T'));
    let lifecycleError;
    try { await lifecycle(); } catch (error) {
      lifecycleError = error;
      record('lifecycle_error', { message: error.message });
      await dc('up', '-d', '--no-deps', '--no-recreate', '--wait', '--scale', 'backend=2', 'backend');
    }
    for (const [name, vus, catalog, automatic] of [
      ['fixed-10-100', 100, 10], ['fixed-10-500', 500, 10], ['auto-10-500', 500, 10, true],
      ['fixed-10-1000', 1000, 10], ['auto-10-1000', 1000, 10, true],
      ['fixed-40-500', 500, 40], ['auto-40-500', 500, 40, true],
      ['fixed-40-1000', 1000, 40], ['auto-40-1000', 1000, 40, true], ['fixed-70-1000', 1000, 70],
    ]) {
      if ((await containers('backend')).length !== 2) await resize(2, await containers('backend'));
      await benchmark(name, vus, catalog, automatic);
    }
    await resize(6, await containers('backend'));
    await benchmark('fixed-six-10-1000', 1000, 10);
    if (lifecycleError) throw lifecycleError;
  } finally {
    await cleanup();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
