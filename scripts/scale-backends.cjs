'use strict';
const { execFileSync } = require('node:child_process');
const { appendFileSync, existsSync } = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { topologyLocked, withTopologyLock } = require('./topology-lock.cjs');
const { assertServiceScope, assertIngressBinding, backendReaderHosts } = require('./scaling-scope.cjs');

const local = process.argv[2] === '--local';
const useVmHeadroom = local || process.env.SCALE_VM_HEADROOM === 'yes';
const project = local ? 'flashsale-rebuild' : process.env.FIXTURE_PROJECT;
const port = local ? 8080 : Number(process.env.FLASH_PORT);
const env = { ...process.env, COMPOSE_PROFILES: '' };
const files = ['-f', 'docker-compose.yml'];
if (process.env.SCALE_CPU_DEMO === 'yes') {
  if (local || !/^fs-rebuild-[a-z0-9-]+-cpu-demo$/.test(project || '')) {
    throw new Error('The CPU demo overlay requires its isolated fixture project');
  }
  files.push('-f', 'tests/cpu-demo.yml');
}
if (local) {
  for (const name of Object.keys(env)) {
    if (/^(COMPOSE_|FLASH_)/i.test(name)) delete env[name];
  }
  files.push('-f', 'docker-compose.p3.yml', '-f', 'docker-compose.p4.yml', '-f', 'docker-compose.p5.yml');
}
const cli = (...args) => execFileSync('docker', args, { env, encoding: 'utf8', timeout: 60000 }).trim();
const compose = (...args) => cli('compose', '--env-file', local ? '.env.local' : '.env.example', '-p', project, ...files, ...args);
const request = (endpoint) => fetch('http://127.0.0.1:' + port + '/api/' + endpoint,
  { signal: AbortSignal.timeout(4500) });
const emit = (event) => {
  const line = JSON.stringify({ at: new Date().toISOString(), ...event });
  console.log(line);
  if (process.env.SCALE_LOG) appendFileSync(process.env.SCALE_LOG, line + '\n');
};
const inspect = (...ids) => JSON.parse(cli('inspect', ...ids));
const idsFrom = (value) => value.split(/\r?\n/).filter(Boolean);
const maintenanceFrozen = () => process.env.DR_FREEZE_FILE && existsSync(process.env.DR_FREEZE_FILE);
let previousHost;

function hostCounters(proc) {
  const cpu = proc.match(/^cpu[ \t]+(.+)$/m)?.[1].trim().split(/\s+/).slice(0, 8).map(Number);
  const totalMemory = Number(proc.match(/^MemTotal:\s+(\d+)/m)?.[1]);
  const availableMemory = Number(proc.match(/^MemAvailable:\s+(\d+)/m)?.[1]);
  if (cpu?.length !== 8 || cpu.some((value) => !Number.isFinite(value)) ||
      !(totalMemory > 0 && availableMemory >= 0 && availableMemory <= totalMemory)) {
    throw new Error('Docker host CPU or memory counters are unavailable');
  }
  return { total: cpu.reduce((sum, value) => sum + value, 0), idle: cpu[3] + cpu[4],
    memory: 100 * (totalMemory - availableMemory) / totalMemory };
}

function hostUsage(previous, current) {
  const total = current.total - (previous?.total ?? current.total);
  const idle = current.idle - (previous?.idle ?? current.idle);
  return { cpu: total > 0 && idle >= 0 && idle <= total ? 100 * (total - idle) / total : null,
    memory: current.memory };
}

const scope = (containers, service) => assertServiceScope(containers, project, service, local && process.cwd());

function assertIngressScope() {
  const ids = idsFrom(compose('ps', '-q', 'nginx-ingress'));
  if (ids.length !== 1) throw new Error('Expected one running ingress');
  const containers = inspect(ids[0]);
  scope(containers, 'nginx-ingress');
  assertIngressBinding(containers[0], port);
}

function backendStats(rows, ids) {
  return ids.map((id) => {
    const matches = rows.filter((row) => row.Container === id || id.startsWith(row.ID || 'invalid-id'));
    if (matches.length !== 1) throw new Error('Expected exactly one stats row per backend');
    return matches[0];
  });
}

function routingEvidence(expected, samples, now, stableMs = 3500) {
  const lastUnexpected = samples.findLastIndex(({ id }) => !expected.has(id));
  const wave = samples.slice(lastUnexpected + 1);
  const seen = new Set(wave.map(({ id }) => id));
  return { observedIds: [...seen], unexpectedIds: [...new Set(samples.slice(0, lastUnexpected + 1)
    .map(({ id }) => id).filter((id) => !expected.has(id)))],
  passed: seen.size === expected.size && wave.length > 0 && now - wave[0].at >= stableMs };
}

function backendTarget(count, maximum, now, lastAction, hotSince, idleSince) {
  if (count < maximum && hotSince !== null && now - hotSince >= 30000 && now - lastAction >= 60000) return count + 1;
  if (count > 2 && idleSince !== null && now - idleSince >= 180000 && now - lastAction >= 120000) return count - 1;
  return count;
}

async function sample() {
  const ids = idsFrom(compose('ps', '-q', 'backend'));
  if (ids.length < 2 || ids.length > 6) throw new Error('Backend count outside controller range');
  const writer = compose('ps', '-q', 'db-primary');
  const containers = inspect(...ids, writer);
  scope(containers.slice(0, ids.length), 'backend');
  scope(containers.slice(ids.length), 'db-primary');
  const readers = backendReaderHosts(containers.slice(0, ids.length));
  if (containers.some((container) => container.State.Health?.Status !== 'healthy')) throw new Error('Container unhealthy');
  const started = performance.now();
  const catalog = await request('products');
  const catalogMs = performance.now() - started;
  const health = await request('health');
  if (!catalog.ok || !health.ok || !(await health.json()).writable) throw new Error('Transactional or catalog probe failed');
  const db = compose('exec', '-T', 'db-primary', 'psql', '-XAt', '-U', 'postgres', '-d', 'flashsale_db',
    '-c', "SELECT count(*) FILTER (WHERE backend_type='client backend'), count(*) FILTER (WHERE wait_event_type='Lock') FROM pg_stat_activity");
  const [connections, locks] = db.split('|').map(Number);
  const stats = cli('stats', '--no-stream', '--format', '{{json .}}', ...ids, writer)
    .split(/\r?\n/).map(JSON.parse);
  const percent = (value) => Number(value.replace('%', ''));
  const backends = backendStats(stats, containers.slice(0, ids.length).map((container) => container.Id));
  let host;
  if (useVmHeadroom) {
    const current = hostCounters(cli('exec', writer, 'cat', '/proc/stat', '/proc/meminfo'));
    host = hostUsage(previousHost, current);
    previousHost = current;
  }
  return { count: ids.length, avgCpu: backends.reduce((sum, row) => sum + percent(row.CPUPerc), 0) / ids.length,
    aggregateCpu: stats.reduce((sum, row) => sum + percent(row.CPUPerc), 0),
    maxMemory: Math.max(...stats.map((row) => percent(row.MemPerc))), connections, locks, catalogMs, readers, host };
}

async function verifyScaledRouting(target) {
  const running = idsFrom(compose('ps', '-q', 'backend'));
  const expected = new Set(inspect(...running).map((container) => container.Config.Hostname));
  if (running.length !== target || expected.size !== target) throw new Error('Unexpected ready backend membership');
  const samples = [];
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    let id = null;
    try {
      const response = await request('live');
      if (response.ok) id = response.headers.get('x-backend-id');
    } catch {}
    samples.push({ id, at: Date.now() });
    if (routingEvidence(expected, samples, Date.now()).passed) break;
    await sleep(100);
  }
  emit({ kind: 'routing_probe', target, expectedIds: [...expected], ...routingEvidence(expected, samples, Date.now()) });
}

async function main() {
  if (process.argv.length > (local ? 3 : 2)) throw new Error('Usage: node scripts/scale-backends.cjs [--local]');
  if (!local && (!/^fs-rebuild-[a-z0-9-]+$/.test(project || '') || !Number.isInteger(port) || port < 18000 || port > 18999)) {
    throw new Error('Provide the isolated FIXTURE_PROJECT and its loopback FLASH_PORT (18000–18999)');
  }
  if (local && !existsSync('.env.local')) throw new Error('Local deployment .env.local is required');
  const maxBackends = Number(process.env.SCALE_BACKEND_MAX || 6);
  if (!Number.isInteger(maxBackends) || maxBackends < 2 || maxBackends > 6) {
    throw new Error('Backend scaling maximum must be an integer between 2 and 6');
  }
  let hotSince = null;
  let idleSince = null;
  let lastAction = 0;
  const ends = Date.now() + Number(process.env.SCALE_RUN_SECONDS || 180) * 1000;
  let scopeVerified = false;
  while (Date.now() < ends) {
    const drFreeze = Boolean(maintenanceFrozen());
    const topologyLock = topologyLocked(project);
    if (drFreeze || topologyLock) {
      hotSince = idleSince = null;
      emit({ kind: 'frozen', drFreeze, topologyLock, lastAction });
      await sleep(Math.max(0, Math.min(5000, ends - Date.now())));
      continue;
    }
    if (!scopeVerified) {
      assertIngressScope();
      emit({ kind: 'scope_verified', project, port, dryRun: process.env.SCALE_DRY_RUN === 'yes' });
      scopeVerified = true;
    }
    try {
      const state = await sample();
      const cpuBudget = Number(process.env.CPU_BUDGET || (useVmHeadroom ? Infinity : 300));
      const hostReady = !useVmHeadroom || (state.host.cpu !== null && state.host.cpu < 80 && state.host.memory < 80);
      const sharedBlockers = [];
      if (!hostReady) sharedBlockers.push('host_headroom');
      if (!(state.connections < 70)) sharedBlockers.push('connections');
      if (!(state.locks < 5)) sharedBlockers.push('locks');
      if (!(state.maxMemory < 80)) sharedBlockers.push('memory');
      if (!(state.aggregateCpu < cpuBudget)) sharedBlockers.push('cpu_budget');
      const outCpu = Number(process.env.SCALE_OUT_CPU || 75);
      const inCpu = Number(process.env.SCALE_IN_CPU || 25);
      const outBlockers = [...sharedBlockers];
      const inBlockers = [...sharedBlockers];
      if (!(state.avgCpu >= outCpu)) outBlockers.push('below_scale_out_cpu');
      if (!(state.avgCpu <= inCpu)) inBlockers.push('above_scale_in_cpu');
      if (!(state.catalogMs < 250)) inBlockers.push('catalog_latency');
      const now = Date.now();
      hotSince = outBlockers.length ? null : hotSince || now;
      idleSince = inBlockers.length ? null : idleSince || now;
      emit({ kind: 'sample', ...state, hotSince, idleSince, lastAction, outBlockers, inBlockers,
        thresholds: { outCpu, inCpu, cpuBudget: Number.isFinite(cpuBudget) ? cpuBudget : null,
          hotMs: 30000, idleMs: 180000, outCooldownMs: 60000, inCooldownMs: 120000 } });
      const target = backendTarget(state.count, maxBackends, now, lastAction, hotSince, idleSince);
      if (target !== state.count) {
        const change = { kind: 'scale_requested', from: state.count, target, trigger: target > state.count ? hotSince : idleSince };
        if (process.env.SCALE_DRY_RUN === 'yes') {
          emit(change);
          emit({ kind: 'dry_run_scale', target });
          lastAction = Date.now();
          hotSince = idleSince = null;
          continue;
        }
        await withTopologyLock(project, async () => {
          assertIngressScope();
          const current = idsFrom(compose('ps', '-q', 'backend'));
          if (current.length !== state.count) throw new Error('Backend count changed since the last sample');
          scope(inspect(...idsFrom(compose('ps', '-aq', 'backend'))), 'backend');
          const readers = backendReaderHosts(inspect(...current));
          if (readers.join(',') !== state.readers.join(',')) throw new Error('Reader membership changed since the last sample');
          const health = await request('health');
          if (maintenanceFrozen() || !health.ok || !(await health.json()).writable) throw new Error('Scaling frozen');
          emit(change);
          env.FLASH_WRITER = 'db-primary';
          env.FLASH_READERS = readers.join(',');
          compose('up', '-d', '--no-deps', '--no-recreate', '--wait', '--scale', 'backend=' + target, 'backend');
          lastAction = Date.now();
          hotSince = idleSince = null;
          emit({ kind: 'containers_ready', target });
          await verifyScaledRouting(target);
        });
      }
    } catch (error) {
      hotSince = idleSince = null;
      emit({ kind: 'suppressed', message: error.message.split('\n')[0] });
    }
    await sleep(5000);
  }
}
if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { backendStats, routingEvidence, hostCounters, hostUsage, backendTarget };
