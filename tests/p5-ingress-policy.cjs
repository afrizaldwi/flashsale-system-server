'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { setTimeout: wait } = require('node:timers/promises');

const [docker, project, portText] = process.argv.slice(2);
const port = Number(portText);
assert.match(project || '', /^fs-rebuild-[a-z0-9-]+-ingress-policy$/);
assert(Number.isInteger(port) && port >= 18000 && port <= 18999);
const filter = 'label=com.docker.compose.project=' + project;
const env = { ...process.env, FIXTURE_PORT: String(port) };
const cli = (...args) => execFileSync(docker, args, { env, timeout: 60000, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const compose = (...args) => cli('compose', '-p', project, '-f', 'tests/p5-ingress-policy.yml', ...args);
const ids = () => cli('ps', '-aq', '--filter', filter).split(/\r?\n/).filter(Boolean);
const sum = (bytes) => createHash('sha256').update(bytes).digest('hex');
const expected = sum(readFileSync('frontend/seed-images/phone-x.webp'));
const url = 'http://127.0.0.1:' + port + '/assets/product-images/phone-x-v1.webp';
const emit = (stage, observations) => console.log(JSON.stringify({ stage, observations }));

async function probe(method = 'GET') {
  const response = await fetch(url, { method, signal: AbortSignal.timeout(5000) });
  return { status: response.status, peer: response.headers.get('x-edge-id'),
    sha256: sum(Buffer.from(await response.arrayBuffer())) };
}

function assertAsset(response) {
  assert.equal(response.status, 200);
  assert.equal(response.sha256, expected);
}

async function main() {
  assert(!ids().length && !cli('network', 'ls', '-q', '--filter', filter), 'Fixture already exists');
  assert(!cli('ps', '-aq', '--filter', 'name=' + project + '-'), 'Fixture name collision');
  try {
    compose('up', '-d', '--no-build');
    assert.equal(ids().length, 2);
    const baseline = [];
    for (let i = 0; i < 30; ++i) {
      try {
        const response = await probe();
        if (response.status === 200) baseline.push(response);
        if (new Set(baseline.map((entry) => entry.peer)).size === 2) break;
      } catch {}
      await wait(350);
    }
    baseline.forEach(assertAsset);
    assert.deepEqual([...new Set(baseline.map((entry) => entry.peer))].sort(), ['cdn-edge-1', 'cdn-edge-2']);
    emit('healthy', baseline);

    compose('exec', '-T', 'stub', 'touch', '/tmp/cdn-edge-1.off');
    const routed = [];
    for (let i = 0; i < 8; ++i) routed.push(await probe());
    routed.forEach((response) => { assertAsset(response); assert.equal(response.peer, 'cdn-edge-2'); });
    const stubLog = compose('logs', '--no-color', 'stub');
    assert(stubLog.includes('"name":"cdn-edge-1","fail":true'), 'No request reached the failing peer');
    emit('one_peer_503', routed);

    compose('exec', '-T', 'stub', 'touch', '/tmp/cdn-edge-2.off');
    const outage = await probe();
    assert([502, 503].includes(outage.status), 'Ingress must report an upstream outage');
    assert.equal((await probe('POST')).status, 403);
    emit('both_peers_503', outage);

    compose('exec', '-T', 'stub', 'rm', '/tmp/cdn-edge-1.off', '/tmp/cdn-edge-2.off');
    await wait(3500);
    const recovered = await probe();
    assertAsset(recovered);
    emit('recovered', recovered);
    writeFileSync('results/p5/ingress-policy-peers.log', compose('logs', '--no-color', 'stub') + '\n');
  } finally {
    compose('down');
    assert.equal(ids().length, 0);
    assert(!cli('volume', 'ls', '-q', '--filter', filter));
    emit('teardown', { containers: 0, volumes: 0 });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
