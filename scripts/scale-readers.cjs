'use strict';
const { execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { existsSync } = require('node:fs');
const { topologyLocked, withTopologyLock } = require('./topology-lock.cjs');
const { assertServiceScope, assertIngressBinding, backendReaderHosts } = require('./scaling-scope.cjs');

const local = process.argv[2] === '--local';
if (process.argv.length > 3) throw new Error('Usage: node scripts/scale-readers.cjs [--local or 1–3]');
const project = local ? 'flashsale-rebuild' : process.env.FIXTURE_PROJECT;
const port = local ? 8080 : Number(process.env.FLASH_PORT);
if (!local && (!/^fs-rebuild-[a-z0-9-]+$/.test(project || '') || !Number.isInteger(port) || port < 18000 || port > 18999)) {
  throw new Error('Provide an isolated fixture project and loopback port');
}
const env = { ...process.env, COMPOSE_PROFILES: '' };
const files = ['-f', 'docker-compose.yml', '-f', 'docker-compose.p3.yml'];
if (local) {
  if (!existsSync('.env.local')) throw new Error('Local deployment .env.local is required');
  for (const name of Object.keys(env)) {
    if (/^(COMPOSE_|FLASH_)/i.test(name)) delete env[name];
  }
  files.push('-f', 'docker-compose.p4.yml', '-f', 'docker-compose.p5.yml');
}
const companions = ['db-r2', 'db-r3'];
const application = { 'db-r2': 'r2', 'db-r3': 'r3' };
const requested = local || process.argv[2] === undefined ? null : Number(process.argv[2]);
if (requested !== null && ![1, 2, 3].includes(requested)) throw new Error('Prewarm or withdraw to 1, 2 or 3 replicas');
const runSeconds = Number(env.SCALE_READER_RUN_SECONDS || (local ? 15 : 0));
if (!Number.isInteger(runSeconds) || runSeconds < 0) throw new Error('Invalid reader controller run duration');
const maxReaders = Number(env.SCALE_READER_MAX || 3);
if (!Number.isInteger(maxReaders) || maxReaders < 1 || maxReaders > 3 || requested > maxReaders) {
  throw new Error('Invalid reader scaling maximum or requested count');
}
const cli = (...args) => execFileSync('docker', args, { env, encoding: 'utf8', timeout: 90000 }).trim();
const dc = (...args) => cli('compose', '--env-file', local ? '.env.local' : '.env.example', '-p', project, ...files, ...args);
const log = (kind, detail) => console.log(JSON.stringify({ at: new Date().toISOString(), kind, ...detail }));
const idsFrom = (value) => value.split(/\r?\n/).filter(Boolean);
function inspectOwned(ids, service) {
  if (!ids.length) throw new Error('Missing Compose service: ' + service);
  const containers = JSON.parse(cli('inspect', ...ids));
  assertServiceScope(containers, project, service, local && process.cwd());
  return containers;
}

function inspectService(service) {
  const ids = idsFrom(dc('ps', '-q', service));
  if (ids.length !== 1) throw new Error('Expected one running Compose service: ' + service);
  return inspectOwned(ids, service)[0];
}
const endpoint = (path) => fetch('http://127.0.0.1:' + port + '/api/' + path, {
  signal: AbortSignal.timeout(4000),
});
const checkWritable = async () => {
  const response = await endpoint('health');
  if (!response.ok || !(await response.json()).writable || (env.DR_FREEZE_FILE && existsSync(env.DR_FREEZE_FILE))) {
    throw new Error('Scaling frozen: writer unhealthy or DR marker present');
  }
};
const sql = (query) => dc('exec', '-T', 'db-primary', 'psql', '-XAt', '-U', 'postgres',
  '-d', 'flashsale_db', '-v', 'ON_ERROR_STOP=1', '-c', query);

function writerFreeKiB() {
  const fields = dc('exec', '-T', 'db-primary', 'df', '-Pk', '/var/lib/postgresql/data')
    .split(/\r?\n/).at(-1).trim().split(/\s+/);
  const free = Number(fields[3]);
  if (!Number.isFinite(free)) throw new Error('Writer disk headroom is unavailable');
  return free;
}

function currentReaders() {
  const ids = idsFrom(dc('ps', '-q', 'backend'));
  if (ids.length < 2 || ids.length > 6) throw new Error('Backend count outside 2–6 range');
  return { active: backendReaderHosts(inspectOwned(ids, 'backend')), count: ids.length };
}

async function reconcile(target) {
  assertIngressBinding(inspectService('nginx-ingress'), port);
  inspectService('db-primary');
  await checkWritable();
  const { active, count } = currentReaders();
  if (active.length === target) return;
  const desired = ['db-standby', ...companions.slice(0, target - 1)];
  if (target > active.length && writerFreeKiB() <= 1048576) throw new Error('Insufficient replica disk headroom');
  const started = Date.now();
  for (const service of desired.filter((name) => !active.includes(name))) {
    const existing = idsFrom(dc('ps', '-aq', service));
    if (existing.length) inspectOwned(existing, service);
    dc('up', '-d', '--no-deps', '--wait', service);
    inspectService(service);
    let eligible = false;
    for (let i = 0; i < 30; i++) {
      const lag = sql(`SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)
        FROM pg_stat_replication WHERE state='streaming' AND application_name='${application[service]}'`);
      if (lag && Number(lag) <= 1048576) { eligible = true; break; }
      await sleep(1000);
    }
    if (!eligible) throw new Error(service + ' failed catch-up eligibility');
  }
  await checkWritable();
  env.FLASH_READERS = desired.join(',');
  dc('up', '-d', '--no-deps', '--wait', '--scale', 'backend=' + count, 'backend');
  await checkWritable();
  if (currentReaders().active.join(',') !== desired.join(',')) throw new Error('Backend pools did not adopt the expected reader membership');
  const observed = new Set();
  for (let attempt = 0; attempt < 60; attempt++) {
    const response = await endpoint('products');
    if (response.ok) observed.add(response.headers.get('x-read-from'));
    if (desired.every((host) => observed.has(host))) break;
    await sleep(100);
  }
  if (!desired.every((host) => observed.has(host))) throw new Error('New read membership not observed');
  for (const service of active.filter((name) => !desired.includes(name))) {
    inspectService(service);
    dc('stop', service);
  }
  log('reader_membership', { from: active, to: desired, observed: [...observed], durationMs: Date.now() - started });
}

async function controller() {
  let hot = 0;
  let idle = 0;
  let last = 0;
  let samples = 0;
  const deadline = runSeconds ? Date.now() + runSeconds * 1000 : Infinity;
  while (Date.now() < deadline) {
    try {
      if (topologyLocked(project)) throw new Error('Scaling frozen: topology change in progress');
      assertIngressBinding(inspectService('nginx-ingress'), port);
      inspectService('db-primary');
      await checkWritable();
      const { active, count } = currentReaders();
      const ids = active.map((name) => inspectService(name).Id);
      const stats = cli('stats', '--no-stream', '--format', '{{json .}}', ...ids)
        .split(/\r?\n/).map(JSON.parse);
      const averageCpu = stats.reduce((sum, row) => sum + parseFloat(row.CPUPerc), 0) / stats.length;
      const memoryPercent = Math.max(...stats.map((row) => parseFloat(row.MemPerc)));
      const freeKiB = writerFreeKiB();
      const times = await Promise.all(Array.from({ length: 12 }, async () => {
        const start = performance.now();
        if (!(await endpoint('products')).ok) throw new Error('Catalog probe failed');
        return performance.now() - start;
      }));
      const p95 = [...times].sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1];
      const now = Date.now();
      const room = memoryPercent < 75 && freeKiB > 1048576;
      hot = room && averageCpu >= 70 && p95 >= 250 ? hot || now : 0;
      idle = averageCpu <= 25 && p95 < 100 ? idle || now : 0;
      if (!samples) log('reader_scope_verified', { project, port, dryRun: local });
      samples++;
      log('reader_sample', { active, backends: count, averageCpu, p95, memoryPercent, freeKiB });
      const out = active.length < maxReaders && hot && now - hot >= 45000 && now - last > 120000;
      const inside = active.length > 1 && idle && now - idle >= 180000 && now - last > 120000;
      if (out || inside) {
        const target = active.length + (out ? 1 : -1);
        log('reader_scale_requested', { from: active.length, target, pressureStartedAt: out ? hot : idle });
        if (local) log('reader_dry_run_scale', { target });
        else await withTopologyLock(project, () => reconcile(target));
        last = Date.now();
        hot = idle = 0;
      }
    } catch (error) {
      hot = idle = 0;
      log('reader_suppressed', { message: error.message.split('\n')[0] });
    }
    await sleep(Math.max(0, Math.min(5000, deadline - Date.now())));
  }
  if (local && !samples) throw new Error('No verified reader samples from the local deployment');
}
const work = requested === null ? controller : () => withTopologyLock(project, () => reconcile(requested));
work().catch((error) => { console.error(error.message); process.exitCode = 1; });
