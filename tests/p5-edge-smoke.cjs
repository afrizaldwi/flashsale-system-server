'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const [docker, project, portValue, mode, postgresBin] = process.argv.slice(2);
const mixed = mode === '--mixed';
const controlImage = mixed ? null : mode;
if (mixed) assert(postgresBin, 'Provide the installed PostgreSQL bin directory');
const port = Number(portValue);
assert.match(project || '', /^fs-rebuild-[a-z0-9-]+-p5-edge$/);
assert(Number.isInteger(port) && port >= 18000 && port <= 18999);
const run = new Date().toISOString().replace(/[:.]/g, '-');
const root = path.resolve('results', 'p5', project, run);
const filter = 'label=com.docker.compose.project=' + project;
const env = { ...process.env, COMPOSE_PROFILES: '', FLASH_EDGE_TEST_PORT: String(port), FLASH_CACHE_TTL: '3s',
  FLASH_CACHE_SIZE: '100m', FLASH_ASSET_SNAPSHOTS: path.join(root, 'snapshots'),
  FLASH_MINIO_USER: 'fixture-admin', FLASH_MINIO_PASSWORD: randomUUID() };
if (controlImage) {
  assert.match(controlImage, /^fs-rebuild-[a-z0-9-]+-final-c1-backend$/);
  env.FLASH_EDGE_CONTROL_IMAGE = controlImage;
  env.FLASH_BACKEND_COUNT = '1';
  env.FLASH_CACHE_TTL = '5m';
}
if (mixed) env.FLASH_CACHE_TTL = '5m';
const entries = fs.readFileSync('frontend/asset-manifest.sha256', 'utf8').trim().split(/\r?\n/)
  .map((line) => line.split(' '));
const first = 'product-images/phone-x-v1.webp';
const second = 'product-images/phone-x-v2.webp';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const expected = (key) => entries.find((row) => row[2] === key)[0];
const cli = (...args) => execFileSync(docker, args, { env, timeout: 120000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const files = ['-f', 'docker-compose.yml', '-f', 'docker-compose.p5.yml', '-f', 'tests/p5-loopback.yml'];
if (env.P5_REUSE_FIXTURE_IMAGES === 'yes') files.push('-f', 'tests/full-verify-images.yml');
const compose = (...args) => cli('compose', '--env-file', '.env.example', '-p', project, ...files,
  '--profile', 'asset-ops', ...args);
const split = (output) => output ? output.split(/\r?\n/) : [];
const ids = () => split(cli('ps', '-aq', '--no-trunc', '--filter', filter));
const volumes = () => split(cli('volume', 'ls', '-q', '--filter', filter));
const networks = () => split(cli('network', 'ls', '-q', '--filter', filter));
const record = (event, details = {}) => {
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...details });
  console.log(line);
  fs.appendFileSync(path.join(root, 'evidence.ndjson'), line + '\n');
};

function verifyVolumeScope() {
  const owned = new Set(ids());
  for (const name of volumes()) {
    const [volume] = JSON.parse(cli('volume', 'inspect', name));
    const component = volume.Labels['com.docker.compose.volume'];
    assert.equal(volume.Labels['com.docker.compose.project'], project);
    assert(['minio-origin', 'edge-1-cache', 'edge-2-cache'].includes(component));
    assert.equal(name, project + '_' + component);
    assert(split(cli('ps', '-aq', '--no-trunc', '--filter', 'volume=' + name)).every((id) => owned.has(id)));
  }
}

async function request(key) {
  const response = await fetch('http://127.0.0.1:' + port + '/assets/' + key, { signal: AbortSignal.timeout(5500) });
  return { status: response.status, id: response.headers.get('x-edge-id'),
    backend: response.headers.get('x-backend-id'),
    cache: response.headers.get('x-cache-status'), type: response.headers.get('content-type'),
    sha256: hash(Buffer.from(await response.arrayBuffer())) };
}

async function ready(key) {
  for (let i = 0; i < 16; ++i) {
    try { const response = await request(key); if (response.status === 200) return response; } catch {}
    await sleep(300);
  }
  throw new Error('Edge did not deliver ' + key);
}

function admin(...args) {
  const origin = compose('ps', '-q', 'minio');
  assert(origin, 'MinIO must be running');
  const [onlyContainer] = ids();
  assert.equal(ids().length, 1, 'asset-admin requires the one origin container');
  assert(onlyContainer.startsWith(origin), 'asset-admin cannot run with an edge present');
  return compose('run', '--rm', '--no-deps', '-e', 'ALLOW_SYNTHETIC_ASSET_VERSION=yes', 'asset-admin', ...args);
}

async function benchmark(arm) {
  const direct = arm === 'express';
  const productAssets = entries.filter(([, , key]) => key.startsWith('product-images/') && key.endsWith('-v1.webp'));
  assert.equal(productAssets.length, 8);
  await ready(first);
  for (const [sha256, , key] of productAssets) {
    const cold = await request(key);
    const warm = await request(key);
    assert.equal(warm.status, 200);
    assert.equal(cold.sha256, sha256);
    assert.equal(warm.sha256, sha256);
    if (direct) assert(warm.backend && !warm.id);
    else assert(warm.id && warm.cache === 'HIT');
  }
  record('benchmark_asset_verification', { arm, routes: productAssets.map((row) => row[2]) });
  for (const vus of [10, 100, 500, 1000]) {
    const reference = path.join(root, arm + '-' + vus);
    const output = fs.openSync(reference + '.txt', 'w');
    let finished;
    try {
      const load = spawn('k6', ['run', '--quiet', '--log-output=none', '--summary-export', reference + '.json',
        'tests/cdn-stress-test.js'], { stdio: ['ignore', output, output], signal: AbortSignal.timeout(55000),
        env: { ...env, BASE_URL: 'http://127.0.0.1:' + port, VUS: String(vus), DURATION: '20s', K6_NO_USAGE_REPORT: 'true' } });
      finished = new Promise((resolve) => {
        load.once('error', () => resolve(-1));
        load.once('exit', (code) => resolve(code));
      });
    } finally { fs.closeSync(output); }
    let stats;
    try {
      await sleep(6000);
      stats = cli('stats', '--no-stream', '--format', '{{json .}}', ...ids());
    } finally {
      const exit = await finished;
      assert([0, 99].includes(exit), 'k6 did not finish its fixture trial: ' + exit);
      const { metrics } = JSON.parse(fs.readFileSync(reference + '.json', 'utf8'));
      record('benchmark', { arm, vus, duration: '20s', exit, rps: metrics.http_reqs.rate,
        p95: metrics.http_req_duration['p(95)'], technicalErrors: metrics.asset_error.value,
        cacheHitRatio: metrics.cache_hit.value, resources: split(stats).map(JSON.parse) });
    }
  }
}

async function exerciseEdge(service, priorId) {
  assert.equal(ids().length, 1, 'edge requires the one origin container');
  compose('up', '-d', '--no-deps', '--no-build', service);
  const count = ids().length;
  assert.equal(count, 2, 'fixture must contain exactly one edge and one origin');
  try {
    const cold = await ready(first);
    const warm = await request(first);
    assert.equal(cold.cache, 'MISS');
    assert.equal(warm.cache, 'HIT');
    assert(cold.id && cold.id !== priorId);
    assert.equal(warm.id, cold.id);
    assert.equal(cold.sha256, expected(first));
    assert.equal(warm.sha256, expected(first));
    assert.equal(warm.type, 'image/webp');
    record('cache', { service, count, cold, warm });

    const version = await request(second);
    assert.equal(version.status, 200);
    assert.equal(version.sha256, expected('product-images/headset-v1.webp'));
    assert.notEqual(version.sha256, warm.sha256);
    record('versions', { service, old: warm, new: version });
    await sleep(4500);
    const expired = await request(first);
    assert.equal(expired.cache, 'EXPIRED');
    assert.equal(expired.sha256, expected(first));
    record('expiry', { service, expired });

    compose('stop', 'minio');
    try {
      await sleep(4500);
      const stale = await request(first);
      const uncached = await request('product-images/absent-fixture.webp');
      assert.equal(stale.status, 200);
      assert.equal(stale.cache, 'STALE');
      assert.equal(stale.sha256, expected(first));
      assert(uncached.status >= 500, 'Origin outage must fail uncached requests');
      record('origin_outage', { service, stale, uncached });
    } finally { compose('start', 'minio'); }
    fs.writeFileSync(path.join(root, service + '.log'), compose('logs', '--no-color', service) + '\n');
    return cold.id;
  } finally { compose('rm', '--stop', '--force', service); }
}

async function exerciseCapacity() {
  assert.equal(ids().length, 1, 'capacity test requires the one origin container');
  env.FLASH_CACHE_SIZE = '1m';
  env.FLASH_CACHE_TTL = '5m';
  const service = 'cdn-edge-1';
  compose('up', '-d', '--no-deps', '--no-build', service);
  assert.equal(ids().length, 2);
  try {
    const key = 'product-images/cache-cap-1.webp';
    const cold = await ready(key);
    assert.equal(cold.cache, 'MISS');
    assert.equal((await request(key)).cache, 'HIT');
    for (let i = 2; i <= 75; ++i) {
      const response = await request('product-images/cache-cap-' + i + '.webp');
      assert.equal(response.status, 200);
    }
    await sleep(15000);
    const disk = compose('exec', '-T', service, 'du', '-sk', '/var/cache/nginx/cdn');
    const reread = await request(key);
    assert.equal(reread.cache, 'MISS', 'first cache entry must be evicted while TTL is still valid');
    assert.equal(reread.sha256, expected('product-images/panci-sage-v1.webp'));
    record('capacity', { service, size: '1m', disk, reread });
  } finally { compose('rm', '--stop', '--force', service); }
}

async function main() {
  assert(!ids().length && !volumes().length && !networks().length, 'fixture already exists');
  for (const [object, name] of [['ps', project + '-'], ['volume', project + '_'], ['network', project + '_']]) {
    const args = object === 'ps' ? ['ps', '-aq'] : [object, 'ls', '-q'];
    assert(!cli(...args, '--filter', 'name=' + name), 'fixture name collides with an existing Docker ' + object);
  }
  fs.mkdirSync(root, { recursive: true });
  record('fixture', { project, port, evidenceDirectory: root });
  fs.mkdirSync(env.FLASH_ASSET_SNAPSHOTS);
  try {
    if (controlImage) {
      cli('image', 'inspect', '--format', '{{.Id}}', controlImage);
      compose('up', '-d', '--no-deps', '--no-build', 'backend');
      assert.equal(ids().length, 1);
      try { await benchmark('express'); } finally { compose('rm', '--stop', '--force', 'backend'); }
      assert.equal(ids().length, 0, 'Express control must be gone before starting MinIO');
    }
    compose('up', '-d', '--no-deps', '--no-build', 'minio');
    record('origin_upload', { log: admin('upload'), assets: entries.length });
    if (controlImage || mixed) {
      assert.equal(ids().length, 1, 'origin must be alone before starting the benchmark edge');
      compose('up', '-d', '--no-deps', '--no-build', 'cdn-edge-1');
      assert.equal(ids().length, 2);
      if (mixed) {
        await ready(first);
        for (const [digest, , key] of entries.filter(([, , name]) => name.startsWith('product-images/') && name.endsWith('-v1.webp'))) {
          assert.equal((await request(key)).sha256, digest);
          assert.equal((await request(key)).cache, 'HIT');
        }
        await require('./p5-mixed-live.cjs').runMixed(root, 'http://127.0.0.1:' + port, postgresBin, record);
      } else await benchmark('edge');
      return;
    }
    admin('fixture-version');
    record('asset_recovery', { snapshot: admin('snapshot', 'edge-fixture'),
      restore: admin('restore', 'edge-fixture', 'recovery-edge-fixture') });
    const manifest = fs.readFileSync(path.join(env.FLASH_ASSET_SNAPSHOTS, 'edge-fixture', 'files.sha256'), 'utf8');
    assert.equal(split(manifest.trim()).length, entries.length + 1);
    admin('fixture-capacity');
    // All admin containers have exited before the first edge is created.
    const firstId = await exerciseEdge('cdn-edge-1');
    await exerciseEdge('cdn-edge-2', firstId);
    await exerciseCapacity();
  } finally {
    verifyVolumeScope();
    compose('down', '--volumes');
    assert.equal(ids().length, 0, 'Leftover fixture containers');
    assert.equal(volumes().length, 0, 'Leftover fixture volumes');
    assert.equal(networks().length, 0, 'Leftover fixture networks');
    record('teardown', { containers: 0, volumes: 0, networks: 0 });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
