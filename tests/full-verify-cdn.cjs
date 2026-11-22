'use strict';
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { selectBackup } = require('../scripts/select-backup.cjs');

const [docker, project, output] = process.argv.slice(2);
const url = process.env.FIXTURE_URL;
assert.match(project || '', /^fs-rebuild-[a-z0-9-]+-full$/);
assert.match(url || '', /^http:\/\/127\.0\.0\.1:18\d{3}$/);
assert.equal(project, process.env.FIXTURE_PROJECT);
const environment = { ...process.env, COMPOSE_PROFILES: '' };
const cli = (...args) => execFileSync(docker, args, { env: environment, encoding: 'utf8',
  timeout: 120000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const dc = (...args) => cli('compose', '--env-file', '.env.example', '-p', project,
  '-f', 'docker-compose.yml', '-f', 'docker-compose.p3.yml', '-f', 'docker-compose.p4.yml',
  '-f', 'docker-compose.p5.yml', '-f', 'tests/full-verify-images.yml', ...args);
const filter = 'label=com.docker.compose.project=' + project;
const manifest = fs.readFileSync('frontend/asset-manifest.sha256', 'utf8').trim().split(/\r?\n/)
  .map((row) => row.split(' '));
const first = 'product-images/phone-x-v1.webp';
const assetHash = (key) => manifest.find((row) => row[2] === key)[0];
const split = (raw) => raw.split(/\r?\n/).filter(Boolean);
const failedTrials = [];

function emit(stage, details) {
  const line = JSON.stringify({ utc: new Date().toISOString(), stage, ...details });
  console.log(line);
  fs.appendFileSync(path.join(output, 'cdn.ndjson'), line + '\n');
}

function owned(service) {
  const id = dc('ps', '-q', service);
  assert(id && !id.includes('\n'), 'expected one running ' + service);
  const [info] = JSON.parse(cli('inspect', id));
  assert.equal(info.Config.Labels['com.docker.compose.project'], project);
  assert.equal(info.Config.Labels['com.docker.compose.service'], service);
  return { id: info.Id, hostname: info.Config.Hostname };
}
async function asset(key) {
  const result = await fetch(url + '/assets/' + key, { signal: AbortSignal.timeout(12000) });
  return { status: result.status, cache: result.headers.get('x-cache-status'), edge: result.headers.get('x-edge-id'),
    backend: result.headers.get('x-backend-id'), contentType: result.headers.get('content-type'),
    sha256: createHash('sha256').update(Buffer.from(await result.arrayBuffer())).digest('hex') };
}
async function until(check, attempts = 25) {
  for (let index = 0; index < attempts; index++) {
    try { const outcome = await check(); if (outcome) return outcome; } catch {}
    await wait(350);
  }
  throw new Error('Timed out waiting for fixture assertion');
}
function load(name, script, vus, extra = {}) {
  const summary = path.join(output, name + '.json');
  const fd = fs.openSync(path.join(output, name + '.txt'), 'wx');
  const child = spawn('k6', ['run', '--quiet', '--log-output=none', '--summary-export', summary, script], {
    env: { ...environment, BASE_URL: url, VUS: String(vus), DURATION: '20s', K6_NO_USAGE_REPORT: 'true', ...extra },
    stdio: ['ignore', fd, fd], signal: AbortSignal.timeout(50000),
  });
  fs.closeSync(fd);
  return new Promise((resolve) => {
    child.once('exit', resolve);
    child.once('error', () => resolve(-1));
  }).then((exit) => {
    assert([0, 99].includes(exit), name + ' did not finish its k6 trial: ' + exit);
    if (exit !== 0) failedTrials.push(name);
    return { exit, metrics: JSON.parse(fs.readFileSync(summary, 'utf8')).metrics };
  });
}
function samples() {
  const ids = split(cli('ps', '-q', '--filter', filter));
  return split(cli('stats', '--no-stream', '--format', '{{json .}}', ...ids)).map(JSON.parse);
}
async function benchmark(arm) {
  for (const vus of [10, 100, 500, 1000]) {
    const running = load('asset-' + arm + '-' + vus, 'tests/cdn-stress-test.js', vus);
    let resources;
    try { await wait(5500); resources = samples(); } finally {
      const { exit, metrics } = await running;
      emit('asset_benchmark', { arm, vus, seconds: 20, exit, rps: metrics.http_reqs.rate,
        p95: metrics.http_req_duration['p(95)'], errors: metrics.asset_error.value,
        hitRatio: metrics.cache_hit.value, resources });
    }
  }
}

async function probeFailover(firstEdge, secondEdge) {
  cli('stop', firstEdge.id);
  try {
    const survivor = await until(async () => {
      const result = await asset(first);
      return result.status === 200 && result.edge === secondEdge.hostname ? result : null;
    });
    assert.equal(survivor.sha256, assetHash(first));
    const batch = [];
    for (let i = 0; i < 8; i++) batch.push(await asset(first));
    assert(batch.every((result) => result.status === 200 && result.edge === secondEdge.hostname && result.sha256 === assetHash(first)));
    emit('one_edge_down', { survivor: survivor.edge, successful: batch.length });
    cli('stop', secondEdge.id);
    try {
      const outage = await asset(first);
      assert(outage.status === 200 && outage.backend && !outage.edge && outage.sha256 === assetHash(first));
      emit('both_edges_down', { status: outage.status });
    } finally { cli('start', secondEdge.id); }
  } finally { cli('start', firstEdge.id); }
  const seen = new Set();
  await until(async () => {
    const row = await asset(first);
    if (row.status === 200 && row.sha256 === assetHash(first)) seen.add(row.edge);
    return seen.has(firstEdge.hostname) && seen.has(secondEdge.hostname);
  });
  emit('edges_recovered', { seen: [...seen] });
}

async function backup() {
  const log = dc('run', '--rm', '--no-deps', 'db-backup', 'once');
  const systemId = dc('exec', '-T', 'db-primary', 'psql', '-XAt', '-U', 'postgres', '-d', 'flashsale_db',
    '-c', 'SELECT system_identifier FROM pg_control_system()');
  const { manifest: selected, checksum } = await selectBackup(environment.FLASH_BACKUP_DIR, systemId);
  assert(selected);
  emit('combined_database_backup', { id: selected.id, bytes: selected.size, checksum, log });
}

async function main() {
  owned('nginx-ingress');
  assert.equal(split(cli('ps', '-q', '--filter', filter)).length, 6);
  for (const [sha, , key] of manifest) {
    const result = await asset(key);
    assert(result.status === 200 && result.backend && !result.edge && result.sha256 === sha, 'Bad control asset ' + key);
  }
  emit('asset_control_verified', { count: manifest.length });
  await benchmark('express');
  dc('up', '-d', '--no-build', '--wait', 'nginx-ingress', 'minio', 'cdn-edge-1', 'cdn-edge-2');
  assert.equal(split(cli('ps', '-q', '--filter', filter)).length, 9);
  const one = owned('cdn-edge-1');
  const two = owned('cdn-edge-2');
  owned('minio');
  dc('run', '--rm', '--no-deps', 'asset-admin', 'upload');
  const cold = new Set();
  const warm = new Set();
  await until(async () => {
    const row = await asset(first);
    if (row.status === 200 && row.sha256 === assetHash(first)) {
      if (row.cache === 'MISS') cold.add(row.edge);
      if (row.cache === 'HIT') warm.add(row.edge);
    }
    return [one.hostname, two.hostname].every((host) => cold.has(host) && warm.has(host));
  }, 36);
  emit('cold_warm_both_edges', { misses: [...cold], hits: [...warm] });
  for (const [sha, , key] of manifest) {
    const served = new Set();
    await until(async () => {
      const result = await asset(key);
      if (result.status === 200 && result.cache === 'HIT' && result.sha256 === sha) served.add(result.edge);
      return [one.hostname, two.hostname].every((host) => served.has(host));
    }, 36);
  }
  emit('warm_manifest_both_edges', { count: manifest.length });
  await benchmark('edge');

  const checkout = load('combined-checkout', 'tests/stress-test.js', 10, { READ_PERCENT: '0', LEDGER: '' });
  const assets = load('combined-assets', 'tests/cdn-stress-test.js', 30);
  let db;
  try {
    await wait(5500);
    db = dc('exec', '-T', 'db-primary', 'psql', '-XAt', '-U', 'postgres', '-d', 'flashsale_db', '-c',
      "SELECT count(*) FILTER (WHERE wait_event_type='Lock'),count(*) FILTER (WHERE backend_type='client backend') FROM pg_stat_activity");
  } finally {
    const [orders, files] = await Promise.all([checkout, assets]);
    emit('concurrent_checkout_cdn', { ordersExit: orders.exit, assetsExit: files.exit,
      commits: orders.metrics.checkout_commits.count, checkoutP95: orders.metrics['http_req_duration{operation:checkout}']['p(95)'],
      assetRps: files.metrics.http_reqs.rate, assetP95: files.metrics.http_req_duration['p(95)'],
      dbLockAndClientSample: db });
  }
  await probeFailover(one, two);
  await backup();
  const log = dc('logs', '--no-color', '--no-log-prefix', 'cdn-edge-1', 'cdn-edge-2');
  fs.writeFileSync(path.join(output, 'cdn-access.log'), log + '\n');
  const fetches = split(log).filter((line) => / GET \/assets\/.+ (MISS|EXPIRED) 200$/.test(line));
  const bytes = fetches.reduce((sum, line) => sum + Number(line.split(/\s+/).at(-3)), 0);
  emit('cdn_request_accounting', { successfulOriginGets: fetches.length, originBytesDeliveredOnFetch: bytes,
    edge1Disk: dc('exec', '-T', 'cdn-edge-1', 'du', '-sk', '/var/cache/nginx/cdn'),
    edge2Disk: dc('exec', '-T', 'cdn-edge-2', 'du', '-sk', '/var/cache/nginx/cdn') });
  emit('load_verdict', { passed: failedTrials.length === 0, failedTrials });
  if (failedTrials.length) process.exitCode = 1;
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
