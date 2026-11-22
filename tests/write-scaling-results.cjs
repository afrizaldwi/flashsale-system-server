'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const directory = process.argv[2];
assert(directory && path.resolve(directory).startsWith(path.resolve('results/p3-write-scaling') + path.sep));
const read = file => fs.readFileSync(path.join(directory, file), 'utf8');
const rows = file => read(file).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const events = rows('events.ndjson');
const quantile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1];
};
const max = values => values.length ? Math.max(...values) : null;
const median = values => quantile(values, 0.5);
const diskBytes = (value) => {
  const match = /^(\d+(?:\.\d+)?)([kMGTPE]?B)$/i.exec(value.trim());
  return match ? Number(match[1]) * 1000 ** ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'].indexOf(match[2].toUpperCase()) : null;
};

const trials = events.filter(event => event.event === 'load_finish').map(finish => {
  const { name } = finish;
  const start = events.find(event => event.event === 'load_start' && event.name === name);
  const metrics = JSON.parse(read(name + '.json')).metrics;
  const data = events.filter(event => event.event === 'resource_sample' && event.name === name);
  const endpoint = (operation) => {
    const v = metrics['http_req_duration{operation:' + operation + '}'];
    return v ? { p50: v.med, p95: v['p(95)'], p99: v['p(99)'] } : null;
  };
  const logs = rows(name + '-writer.ndjson');
  const failures = {};
  for (const log of logs) {
    for (const [kind, number] of Object.entries(log.failures || {})) failures[kind] = (failures[kind] || 0) + number;
  }
  const profiles = logs.flatMap(log => log.samples || []);
  const created = profiles.filter(sample => sample.outcome === 'created');
  const phases = Object.fromEntries([...new Set(created.flatMap(sample => Object.keys(sample.phases)))].map(phase => {
    const ms = created.map(sample => sample.phases[phase]).filter(Number.isFinite);
    return [phase, { p50: median(ms), p95: quantile(ms, 0.95) }];
  }));
  const dbs = [...new Set(data.flatMap(r => r.stats.map(s => s.Name)).filter(n => /-db-(primary|standby|shard-[ab])-/.test(n)))];
  const nodes = Object.fromEntries(dbs.map(node => {
    const readings = data.flatMap(row => row.stats.filter(s => s.Name === node));
    const cpu = readings.map(reading => Number.parseFloat(reading.CPUPerc)).filter(Number.isFinite);
    const memory = readings.map(reading => Number.parseFloat(reading.MemPerc)).filter(Number.isFinite);
    const disk = readings.map(reading => (reading.BlockIO || '').split('/').map(diskBytes));
    const pg = data.map(row => node.includes('-db-primary-') ? row.writer : node.includes('-db-shard-a-') ?
      row.shardDb?.['db-shard-a'] : node.includes('-db-shard-b-') ? row.shardDb?.['db-shard-b'] : null).filter(Boolean);
    return [node, { cpuAveragePercent: cpu.length ? cpu.reduce((sum, item) => sum + item, 0) / cpu.length : null,
      cpuPeakPercent: max(cpu), memoryPeakPercent: max(memory),
      clientsPeak: max(pg.map(row => row.clients)), locksPeak: max(pg.map(row => row.locks)),
      preparedPeak: max(pg.map(row => row.prepared).filter(Number.isFinite)),
      oldestPreparedSeconds: max(pg.map(row => Number(row.oldestPreparedSeconds)).filter(Number.isFinite)),
      observedDiskReadDeltaBytes: disk[0]?.[0] != null && disk.at(-1)?.[0] != null ? disk.at(-1)[0] - disk[0][0] : null,
      observedDiskWriteDeltaBytes: disk[0]?.[1] != null && disk.at(-1)?.[1] != null ? disk.at(-1)[1] - disk[0][1] : null }];
  }));
  const dbCoreEquivalent = Object.values(nodes).reduce((sum, node) => sum + (node.cpuAveragePercent || 0) / 100, 0);
  return {
    start, finish, latenciesMs: { catalog: endpoint('catalog'), checkout: endpoint('checkout') },
    counts: Object.fromEntries(['http_reqs', 'checkout_commits', 'business_rejections', 'throttles', 'server_errors',
      'transport_errors', 'transport_connection_refused', 'transport_timeouts', 'unexpected_non_5xx_http'].map(key => [key, metrics[key]?.count ?? null])),
    checkoutProfile: { size: profiles.length, committedSamples: created.length, committedPhaseTimesMs: phases, failures },
    resources: { sampleCount: data.length, writerLockPeak: max(data.map(row => row.writer.locks)),
      writerClientPeak: max(data.map(row => row.writer.clients)), writerIoWaitPeak: max(data.map(row => row.writer.ioWaits)),
      meanDatabaseCoreEquivalent: dbCoreEquivalent || null,
      commitsPerSampledDatabaseCore: dbCoreEquivalent ? finish.commitsPerSecond / dbCoreEquivalent : null,
      commitsPerGiBOfDatabaseMemoryLimit: dbs.length ? finish.commitsPerSecond / (dbs.length * 0.5) : null,
      vmCpuPeakPercent: max(data.map(row => row.host.cpu).filter(Number.isFinite)), nodes },
  };
});

assert(trials.length, 'No completed load trials');
const output = { manifest: events.find(event => event.event === 'source_manifest'), settings: events.find(event => event.event === 'postgres_settings'),
  teardown: events.find(event => event.event === 'teardown'), trials };
fs.writeFileSync(path.join(directory, 'analysis.json'), JSON.stringify(output, null, 2) + '\n');
console.table(trials.map(row => ({ name: row.start.name, exit: row.finish.exit, technicalPercent: (row.finish.errors * 100).toFixed(2),
  ordersPerSecond: row.finish.commitsPerSecond.toFixed(2), checkoutP95: row.latenciesMs.checkout?.p95.toFixed(2),
  poolTimeouts: row.checkoutProfile.failures.pool_wait_timeout || 0, lockPeak: row.resources.writerLockPeak })));
