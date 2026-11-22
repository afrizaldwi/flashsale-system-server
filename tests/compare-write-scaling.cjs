'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const [stageA, repeatA, stageC] = process.argv.slice(2);
function report(directory) {
  assert(directory && path.resolve(directory).startsWith(path.resolve('results/p3-write-scaling') + path.sep));
  return JSON.parse(fs.readFileSync(path.join(directory, 'analysis.json'), 'utf8'));
}
const inputs = [stageA, repeatA, stageC].map(report);
const [a, repeat, c] = inputs.map(input => new Map(input.trials.map(trial => [trial.start.name, trial])));
const workloadFields = ['name', 'vus', 'catalog', 'auto', 'duration', 'cartProfile', 'limited'];
function comparable(reference, experiment) {
  for (const field of workloadFields) assert.equal(reference.start[field], experiment.start[field], field);
}
function metrics(trial) {
  return { rate: trial.finish.commitsPerSecond, technicalPercent: trial.finish.errors * 100,
    checkoutP95: trial.latenciesMs.checkout.p95, catalogP95: trial.latenciesMs.catalog.p95,
    perDatabaseCore: trial.resources.commitsPerSampledDatabaseCore,
    perDatabaseMemoryGiB: trial.resources.commitsPerGiBOfDatabaseMemoryLimit,
    observedDiskWriteDeltaBytes: Object.values(trial.resources.nodes).reduce((sum, node) =>
      sum + (node.observedDiskWriteDeltaBytes || 0), 0) };
}
const comparisons = [...c].map(([name, experiment]) => {
  const reference = a.get(name);
  const repeated = repeat.get(name);
  assert(reference, 'Missing Stage A peer for ' + name);
  comparable(reference, experiment);
  if (repeated) comparable(reference, repeated);
  const A = metrics(reference);
  const C = metrics(experiment);
  return { workload: Object.fromEntries(workloadFields.map(field => [field, reference.start[field]])),
    A, ...(repeated && { repeat: metrics(repeated) }), C,
    throughputChangePercent: A.rate ? (C.rate / A.rate - 1) * 100 : null,
    technicalChangePoints: C.technicalPercent - A.technicalPercent };
});
assert(comparisons.length, 'No matched trials');
const output = { inputDirectories: [stageA, repeatA, stageC], trials: comparisons };
fs.writeFileSync(path.join(stageC, 'comparisons.json'), JSON.stringify(output, null, 2) + '\n');
const flat = comparisons.map(row => ({ trial: row.workload.name, ordersA: row.A.rate, ordersRepeat: row.repeat?.rate,
  ordersC: row.C.rate, errorA: row.A.technicalPercent, errorRepeat: row.repeat?.technicalPercent, errorC: row.C.technicalPercent }));
const columns = Object.keys(flat[0]);
fs.writeFileSync(path.join(stageC, 'comparisons.csv'), [columns.join(','), ...flat.map(row => columns.map(key => row[key] ?? '').join(','))].join('\n') + '\n');
for (const row of comparisons) console.log('| ' + [row.workload.name, row.A.rate.toFixed(2), row.repeat?.rate.toFixed(2) ?? '—',
  row.C.rate.toFixed(2), row.A.technicalPercent.toFixed(2), row.repeat?.technicalPercent.toFixed(2) ?? '—',
  row.C.technicalPercent.toFixed(2), row.throughputChangePercent?.toFixed(1) ?? '—'].join(' | ') + ' |');
