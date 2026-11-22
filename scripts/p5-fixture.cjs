'use strict';
const fs = require('node:fs');
const { resolve } = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

const project = process.env.FIXTURE_PROJECT;
const port = Number(process.env.FLASH_PORT);
if (!/^fs-rebuild-[a-z0-9-]+-p5$/.test(project || '') || port < 18000 || port > 18999) throw new Error('Use a fresh isolated P5 project.');
const dir = 'results/p5/' + project;
const env = { ...process.env, BASE_URL: 'http://127.0.0.1:' + port,
  FLASH_ASSET_SNAPSHOTS: resolve(dir, 'synthetic-snapshots'), K6_NO_USAGE_REPORT: 'true' };
const manifest = fs.readFileSync('frontend/asset-manifest.sha256', 'utf8').trim()
  .split(/\r?\n/).map((row) => row.split(' '));
const asset = 'product-images/phone-x-v1.webp';
const sha = (value) => createHash('sha256').update(value).digest('hex');
const hashOf = (name) => manifest.find(([, , key]) => key === name)[0];
const assert = (value, message) => { if (!value) throw new Error(message); };
function emit(event, details = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), event, ...details });
  console.log(line);
  fs.appendFileSync(dir + '/observations.ndjson', line + '\n');
}

function docker(args, input) {
  return execFileSync('docker', args, { env, input, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'] }).trim();
}
const dc = (cdn, args, input) => docker(['compose', '--env-file', '.env.example', '-p', project,
  '-f', 'docker-compose.yml', ...(cdn ? ['-f', 'docker-compose.p5.yml'] : []), ...(cdn && env.P5_REUSE_FIXTURE_IMAGES==='yes' ? ['-f','tests/full-verify-images.yml'] : []), ...args], input);

async function request(key) {
  try {
    const response = await fetch(env.BASE_URL + '/assets/' + key, { signal: AbortSignal.timeout(8000) });
    return { key, http: response.status, edge: response.headers.get('x-edge-id'),
      cache: response.headers.get('x-cache-status'), backend: response.headers.get('x-backend-id'),
      type: response.headers.get('content-type'), hash: sha(Buffer.from(await response.arrayBuffer())) };
  } catch (error) {
    return { key, http: 0, code: error.name };
  }
}

function owned(service) {
  const id = dc(true, ['ps', '-q', service]);
  assert(id, 'Fixture service missing: ' + service);
  const [info] = JSON.parse(docker(['inspect', id]));
  assert(info.Config.Labels['com.docker.compose.project'] === project &&
    info.Config.Labels['com.docker.compose.service'] === service, 'Service ownership mismatch');
  return id;
}

function launch(script, args, childEnv, name) {
  const fd = fs.openSync(dir + '/' + name + '.txt', 'w');
  const child = spawn('k6', ['run', '--quiet', '--log-output=none', '--summary-export',
    dir + '/' + name + '.json', ...args, script], { env: childEnv, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  return new Promise((done) => {
    child.once('exit', done);
    child.once('error', () => done(-1));
  });
}

async function benchmark(mode, vu) {
  const stats = () => docker(['stats', '--no-stream', '--format', '{{json .}}',
    ...dc(mode === 'cdn', ['ps', '-q', 'backend']).split(/\r?\n/)]);
  const load = launch('tests/cdn-stress-test.js', [], { ...env, VUS: String(vu), DURATION: '20s' }, mode + '-' + vu);
  await sleep(6000);
  const sample = stats();
  emit('benchmark', { mode, vu, seconds: 20, exit: await load, backendStats: sample });
}

async function approach(key, predicate, limit = 16) {
  const probes = [];
  for (let i = 0; i < limit; i++) {
    const row = await request(key);
    probes.push(row);
    if (predicate(row, probes)) return probes;
    await sleep(150);
  }
  throw new Error('Probe failed: ' + JSON.stringify(probes.slice(-4)));
}

function admin(...args) {
  return dc(true, ['run', '--rm', '--no-deps', 'asset-admin', ...args]);
}

async function main() {
  if (process.env.P5_RESUME_DIRECT === 'yes') {
    const observed = fs.readFileSync(dir + '/observations.ndjson', 'utf8').trim().split(/\r?\n/).map(JSON.parse);
    assert(observed.some((row) => row.event === 'express_bytes') &&
      [10, 100, 500, 1000].every((vu) => observed.some((row) => row.event === 'benchmark' &&
        row.mode === 'express' && row.vu === vu)), 'Complete direct-control evidence required');
    const ingress = dc(false, ['ps', '-a', '-q', 'nginx-ingress']);
    const labels = JSON.parse(docker(['inspect', '-f', '{{json .Config.Labels}}', ingress]));
    assert(labels['com.docker.compose.project'] === project, 'Existing fixture ownership mismatch');
    emit('resume_after_direct');
  } else {
  assert(!fs.existsSync(dir) && !docker(['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + project]) &&
    !docker(['volume', 'ls', '-q', '--filter', 'label=com.docker.compose.project=' + project]), 'Fixture already exists');
  fs.mkdirSync(env.FLASH_ASSET_SNAPSHOTS, { recursive: true });
  dc(false, ['up', '-d', '--build', '--wait']);
  await approach(asset, (row) => row.http === 200 && row.backend);
  const direct = [];
  for (const [hash, , key] of manifest) {
    const row = await request(key);
    assert(row.http === 200 && row.hash === hash && row.backend, 'Express bytes differ for ' + key);
    direct.push(row);
  }
  emit('express_bytes', { assets: direct });
  for (const tier of [10, 100, 500, 1000]) await benchmark('express', tier);

  }
  dc(true, ['up', '-d', '--wait']);
  emit('upload', { log: admin('upload') });
  const edgeIds = ['cdn-edge-1', 'cdn-edge-2'].map((service) =>
    docker(['inspect', '-f', '{{.Config.Hostname}}', owned(service)]));
  const coldWarm = await approach(asset, (_row, seen) =>
    edgeIds.every((id) => ['MISS', 'HIT'].every((state) => seen.some((row) =>
      row.edge === id && row.cache === state && row.hash === hashOf(asset) && row.type === 'image/webp'))));
  emit('cold_warm', { edgeIds, evidence: coldWarm });
  for (const [hash, , key] of manifest) {
    await approach(key, (_row, seen) => edgeIds.every((id) =>
      seen.some((row) => row.edge === id && row.cache === 'HIT' && row.hash === hash && (!key.endsWith('.js') || /javascript/.test(row.type)) && (!key.endsWith('.css') || /text\/css/.test(row.type)))), 24);
  }
  emit('all_assets_warmed', { edgeIds, count: manifest.length });
  for (const tier of [10, 100, 500, 1000]) await benchmark('cdn', tier);
  dc(true, ['exec', '-T', 'db-primary', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'flashsale_db'],
    fs.readFileSync('tests/load-fixture.sql', 'utf8'));
  const combined = await Promise.all([
    launch('tests/cdn-stress-test.js', [], { ...env, VUS: '30', DURATION: '20s' }, 'mixed-assets'),
    launch('tests/stress-test.js', [], { ...env, VUS: '10', DURATION: '20s', READ_PERCENT: '0' }, 'mixed-checkout'),
  ]);
  const audit = await fetch(env.BASE_URL + '/api/stats').then((response) => response.json());
  emit('checkout_with_assets', { exits: combined, audit });

  const access = dc(true, ['logs', '--no-color', '--no-log-prefix', 'cdn-edge-1', 'cdn-edge-2']);
  fs.writeFileSync(dir + '/edge-access.log', access + '\n');
  const originGets = access.split(/\r?\n/).filter((line) => / GET \/assets\/.+ (MISS|EXPIRED) 200$/.test(line)).length;
  const hits = access.split(/\r?\n/).filter((line) => / GET \/assets\/.+ HIT -$/.test(line)).length;
  emit('cache_access', { proxiedOriginGets: originGets, hits });

  owned('cdn-edge-1');
  try {
    dc(true, ['stop', 'cdn-edge-1']);
    emit('edge_failure', { evidence: await approach(asset, (row) => row.http === 200 && row.edge === edgeIds[1]) });
  } finally { dc(true, ['start', 'cdn-edge-1']); }

  owned('minio');
  try {
    dc(true, ['stop', 'minio']);
    const cached = await approach(asset, (row) => row.http === 200 && ['HIT', 'STALE'].includes(row.cache));
    const uncached = await request('product-images/uncached-negative-fixture.webp');
    assert(uncached.http >= 500 || (uncached.http === 404 && uncached.backend), 'Unexpected status during origin failure');
    emit('origin_failure', { cached, uncached });
  } finally { dc(true, ['start', 'minio']); }

  owned('cdn-edge-1');
  owned('cdn-edge-2');
  try {
    dc(true, ['stop', 'cdn-edge-1', 'cdn-edge-2']);
    const outage = await request(asset);
    assert(outage.http === 200 && outage.backend && !outage.edge && outage.hash===hashOf(asset), 'Direct fallback failed');
    emit('both_edges_failure', { outage });
  } finally { dc(true, ['start', 'cdn-edge-1', 'cdn-edge-2']); }

  env.FLASH_CACHE_TTL = '3s';
  dc(true, ['up', '-d', '--no-deps', '--wait', 'cdn-edge-1', 'cdn-edge-2']);
  dc(true, ['run', '--rm', '--no-deps', '-e', 'ALLOW_SYNTHETIC_ASSET_VERSION=yes', 'asset-admin', 'fixture-version']);
  const version = 'product-images/phone-x-v2.webp';
  const newHash = hashOf('product-images/headset-v1.webp');
  const fresh = await approach(version, (row) => row.http === 200 && row.cache === 'MISS' && row.hash === newHash);
  const old = await request(asset);
  assert(old.hash === hashOf(asset) && old.hash !== fresh.at(-1).hash, 'Immutable version assertion failed');
  emit('versioned_update', { old, fresh });
  await sleep(3800);
  emit('ttl', { evidence: await approach(version, (row) => row.cache === 'EXPIRED' && row.hash === newHash) });

  env.FLASH_CACHE_TTL = '5m';
  env.FLASH_CACHE_SIZE = '1m';
  dc(true, ['up', '-d', '--no-deps', '--wait', 'cdn-edge-1', 'cdn-edge-2']);
  dc(true, ['run', '--rm', '--no-deps', '-e', 'ALLOW_SYNTHETIC_ASSET_VERSION=yes', 'asset-admin', 'fixture-capacity']);
  const evictionProbe = '/assets/product-images/cache-cap-1.webp';
  const wget = (url) => dc(true, ['exec', '-T', 'nginx-ingress', 'sh', '-c', 'wget -S -O /dev/null ' + url + ' 2>&1']);
  const edge = 'http://cdn-edge-1';
  const first = wget(edge + evictionProbe);
  const second = wget(edge + evictionProbe);
  assert(/X-Cache-Status: MISS/i.test(first) && /X-Cache-Status: HIT/i.test(second), 'Capacity probe could not prime edge one');
  dc(true, ['exec', '-T', 'nginx-ingress', 'sh', '-c',
    'for i in $(seq 2 75); do wget -q -O /dev/null http://cdn-edge-1/assets/product-images/cache-cap-$i.webp || exit; done']);
  await sleep(12000);
  const disk = dc(true, ['exec', '-T', 'cdn-edge-1', 'du', '-sk', '/var/cache/nginx/cdn']);
  const reread = wget(edge + evictionProbe);
  emit('capacity', { config: '1m', disk, evicted: /X-Cache-Status: MISS/i.test(reread), reread });
  emit('snapshot', { snapshot: admin('snapshot', 'fixture'), restore: admin('restore', 'fixture', 'recovery-fixture'),
    manifest: dir + '/synthetic-snapshots/fixture/files.sha256' });
}
main().catch((error) => {
  if (fs.existsSync(dir)) emit('failed', { message: error.message.split('\n')[0] });
  console.error(error.message);
  process.exitCode = 1;
});
