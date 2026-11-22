'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { backendStats, routingEvidence, hostCounters, hostUsage, backendTarget } = require('../scripts/scale-backends.cjs');
const { assertServiceScope, assertIngressBinding, backendReaderHosts } = require('../scripts/scaling-scope.cjs');

test('backend policy steps by one over the 2–6 range and respects cooldowns', () => {
  for (let count = 2; count < 6; count++) {
    assert.equal(backendTarget(count, 6, 200000, 140000, 170000, null), count + 1);
  }
  assert.equal(backendTarget(6, 6, 200000, 140000, 170000, null), 6);
  assert.equal(backendTarget(2, 6, 200000, 140001, 170000, null), 2);
  assert.equal(backendTarget(2, 6, 200000, 140000, 170001, null), 2);
  for (let count = 6; count > 2; count--) {
    assert.equal(backendTarget(count, 6, 300000, 180000, null, 120000), count - 1);
  }
  assert.equal(backendTarget(2, 6, 300000, 180000, null, 120000), 2);
  assert.equal(backendTarget(3, 6, 300000, 180001, null, 120000), 3);
  assert.equal(backendTarget(3, 6, 300000, 180000, null, 120001), 3);
});

test('host headroom uses deltas and waits for a complete CPU interval', () => {
  const previous = hostCounters('cpu  100 0 50 300 50 0 0 0 0 0\nMemTotal: 1000 kB\nMemAvailable: 750 kB');
  const current = hostCounters('cpu  140 0 60 445 55 0 0 0 0 0\nMemTotal: 1000 kB\nMemAvailable: 600 kB');
  assert.deepEqual(hostUsage(undefined, current), { cpu: null, memory: 40 });
  assert.deepEqual(hostUsage(previous, current), { cpu: 25, memory: 40 });
  assert.throws(() => hostCounters('cpu 1 2'), /unavailable/);
});

test('matches backend utilization by container identity regardless of Docker stats ordering', () => {
  const writer = { ID: 'db-001', CPUPerc: '99%' };
  const first = { ID: 'app-001', CPUPerc: '42%' };
  const second = { Container: 'app-002full', CPUPerc: '61%' };
  assert.deepEqual(backendStats([writer, second, first], ['app-001full', 'app-002full']), [first, second]);
  assert.throws(() => backendStats([writer, second], ['app-001full']), /one stats row/);
});

test('requires all ready identities and a stable window after a retired peer or failed probe', () => {
  const expected = new Set(['a', 'b']);
  const samples = [{ id: 'a', at: 10 }, { id: 'retired', at: 20 }];
  assert.equal(routingEvidence(expected, samples, 4000).passed, false);
  samples.push({ id: 'b', at: 100 }, { id: null, at: 350 }, { id: 'a', at: 500 }, { id: 'b', at: 900 });
  assert.equal(routingEvidence(expected, samples, 3999).passed, false);
  assert.deepEqual(routingEvidence(expected, samples, 4000), {
    observedIds: ['a', 'b'], unexpectedIds: ['retired', null], passed: true,
  });
});

test('requires all backends to share the writer and the same ordered reader membership', () => {
  const backend = (writer, readers) => ({ Config: { Env: [
    'POSTGRES_HOST=' + writer, 'POSTGRES_READ_HOSTS=' + readers,
  ] } });
  const ready = backend('db-primary', 'db-standby,db-r2');
  assert.deepEqual(backendReaderHosts([ready, ready]), ['db-standby', 'db-r2']);
  assert.throws(() => backendReaderHosts([ready, backend('db-primary', 'db-standby')]), /disagree/);
  assert.throws(() => backendReaderHosts([ready, backend('db-restored', 'db-standby,db-r2')]), /disagree/);
  assert.throws(() => backendReaderHosts([backend('db-primary', 'db-standby,db-r3')]), /disagree/);
});

test('enforces project, role, working directory and exact ingress binding', () => {
  const labels = {
    'com.docker.compose.project': 'flashsale-rebuild',
    'com.docker.compose.project.working_dir': process.cwd(),
    'com.docker.compose.service': 'nginx-ingress',
  };
  const ports = { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }] };
  const ingress = { Config: { Labels: labels }, NetworkSettings: { Ports: ports } };
  assertServiceScope([ingress], 'flashsale-rebuild', 'nginx-ingress', process.cwd());
  assertIngressBinding(ingress, 8080);
  assert.throws(() => assertServiceScope([ingress], 'another-project', 'nginx-ingress', process.cwd()), /Unexpected/);
  assert.throws(() => assertServiceScope([ingress], 'flashsale-rebuild', 'backend', process.cwd()), /Unexpected/);
  assert.throws(() => assertServiceScope([ingress], 'flashsale-rebuild', 'nginx-ingress', require('node:os').tmpdir()), /Unexpected/);
  assert.throws(() => assertIngressBinding(ingress, 18279), /loopback binding/);
  ports['80/tcp'][0].HostIp = '0.0.0.0';
  assert.throws(() => assertIngressBinding(ingress, 8080), /loopback binding/);
});
