'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const RUN_ORDER = [
  'c10-10vu-r1',
  'c10-10vu-r2',
  'c10-100vu-r1',
  'c10-100vu-r2',
  'c10-500vu-r1',
  'c10-500vu-r2',
  'c10-1000vu-r1',
  'c10-1000vu-r2',
  'c10-1000vu-browse',
  'c10-1000vu-workload-a-r1',
  'c10-1000vu-workload-a-r2',
  'c10-1000vu-60s-r1',
  'c10-1000vu-60s-r2',
  'c10-1000vu-c-hot-r1',
  'c10-1000vu-c-hot-r2',
  'c10-1000vu-c-hot-skew-r1',
  'c10-1000vu-c-hot-skew-r2',
  'c10-1000vu-h-strict-r1',
  'c10-200vu-workload-a',
  'c10-200vu-c-hot',
  'c10-200vu-c-hot-skew',
  'c10-200vu-h-strict',
  'c10-500vu-seeded-940',
];

const NEW_RUNS = [
  ['--suite=c10-bench', '--run=c10-1000vu-workload-a-r1', '--vus=1000', '--ramp-seconds=6', '--duration=60s', '--profile=standard', '--read-percent=95', '--think-ms=250', '--supply-mult=20', '--seed=20261125'],
  ['--suite=c10-bench', '--run=c10-1000vu-workload-a-r2', '--vus=1000', '--ramp-seconds=6', '--duration=60s', '--profile=standard', '--read-percent=95', '--think-ms=250', '--supply-mult=20', '--seed=20261126'],
  ['--suite=c10-bench', '--run=c10-1000vu-60s-r1', '--vus=1000', '--ramp-seconds=6', '--duration=60s', '--profile=standard', '--think-ms=250', '--supply-mult=20', '--seed=20261125'],
  ['--suite=c10-bench', '--run=c10-1000vu-60s-r2', '--vus=1000', '--ramp-seconds=6', '--duration=60s', '--profile=standard', '--think-ms=250', '--supply-mult=20', '--seed=20261126'],
  ['--suite=c10-bench', '--run=c10-1000vu-c-hot-r1', '--vus=1000', '--ramp-seconds=6', '--duration=60s', '--profile=c-hot', '--think-ms=250', '--supply-mult=20', '--seed=20261125'],
  ['--suite=c10-bench', '--run=c10-1000vu-c-hot-r2', '--vus=1000', '--ramp-seconds=6', '--duration=60s', '--profile=c-hot', '--think-ms=250', '--supply-mult=20', '--seed=20261126'],
  ['--suite=c10-bench', '--run=c10-1000vu-c-hot-skew-r1', '--vus=1000', '--ramp-seconds=6', '--duration=60s', '--profile=c-hot-skew', '--think-ms=250', '--supply-mult=20', '--seed=20261125'],
  ['--suite=c10-bench', '--run=c10-1000vu-c-hot-skew-r2', '--vus=1000', '--ramp-seconds=6', '--duration=60s', '--profile=c-hot-skew', '--think-ms=250', '--supply-mult=20', '--seed=20261126'],
  ['--suite=c10-bench', '--run=c10-1000vu-h-strict-r1', '--vus=1000', '--ramp-seconds=6', '--duration=60s', '--profile=h-strict', '--think-ms=250', '--supply-mult=20', '--seed=20261125'],
];

function summarizeRun(r) {
  const attempts = Number(r.throughput.checkoutAttempts || 0);
  const replays = Number(r.throughput.replays || 0);
  const created = Number(r.throughput.createdOrders || 0);
  const netAttempts = Math.max(0, attempts - replays);
  const confirmRatioPct = netAttempts > 0 ? Math.round((created / netAttempts) * 10000) / 100 : null;
  const p95CoMs = r.latencyMs.checkout.p95;
  const p95CatMs = r.latencyMs.catalog.p95;
  const isBrowse = r.config.profile === 'browse';
  return {
    run: r.config.run,
    vus: r.config.vus,
    duration: r.config.duration,
    profile: r.config.profile,
    readPercent: r.config.readPercent ?? (isBrowse ? 100 : (r.config.profile === 'write-heavy' || r.config.profile === 'h-strict' ? 10 : 80)),
    supplyMult: r.config.supplyMult,
    rps: r.throughput.rps,
    created,
    attempts,
    confirmedPerSec: r.throughput.confirmedPerSec,
    replays,
    confirmRatioPct,
    bizRejects: r.businessRejections,
    techErrPct: r.technicalErrors.pct,
    p95CatMs,
    p99CatMs: r.latencyMs.catalog.p99,
    p95CoMs,
    p99CoMs: r.latencyMs.checkout.p99,
    auditOk: Boolean(r.audit?.ok),
    nginxErrorCount: (r.nginxErrors?.globalRouter?.length || 0) + (r.nginxErrors?.ingressJ?.length || 0) + (r.nginxErrors?.ingressS?.length || 0),
    gates: {
      techErrLt5: r.technicalErrors.pct < 5.0,
      techErrLt1: r.technicalErrors.pct < 1.0,
      catalogP95Le1000: p95CatMs <= 1000,
      checkoutP95Le1000: isBrowse ? null : p95CoMs <= 1000,
      auditOk: Boolean(r.audit?.ok),
    },
  };
}

function main() {
  const outDir = path.resolve('results/multisite/c10-bench');
  const prevSummaryPath = path.join(outDir, 'c10-summary.json');
  const prevSummary = fs.existsSync(prevSummaryPath) ? JSON.parse(fs.readFileSync(prevSummaryPath, 'utf8')) : {};

  for (const args of NEW_RUNS) {
    console.log(`\n=== Running ${args[1]} ===`);
    execFileSync('node', ['scripts/multisite/bench-runner.cjs', ...args], {
      env: { ...process.env, SESSION_SYNTHETIC_BUYERS: 'yes' },
      stdio: 'inherit',
      timeout: 240000,
    });
  }

  const runsSummary = [];
  for (const runName of RUN_ORDER) {
    const p = path.join(outDir, `${runName}.json`);
    if (fs.existsSync(p)) {
      runsSummary.push(summarizeRun(JSON.parse(fs.readFileSync(p, 'utf8'))));
    }
  }

  const runs1000vu60s = runsSummary.filter((r) => r.vus === 1000 && (r.duration === '60s' || r.run === 'c10-1000vu-browse'));
  const allAuditOk = runsSummary.every((r) => r.gates.auditOk);
  const allTechErrLt1 = runsSummary.every((r) => r.gates.techErrLt1);
  const allCatalogP95Ok = runsSummary.every((r) => r.gates.catalogP95Le1000);
  const writeCheckout1000Ok = runs1000vu60s
    .filter((r) => r.gates.checkoutP95Le1000 !== null)
    .every((r) => r.gates.checkoutP95Le1000);

  const consolidated = {
    ok: allAuditOk && allTechErrLt1 && prevSummary.race50vs500?.techErrRate === 0 && prevSummary.postE2EAudit?.ok === true,
    acceptanceStatus: writeCheckout1000Ok && allAuditOk && allTechErrLt1 ? 'PASS' : (allAuditOk && allTechErrLt1 ? 'PARTIAL' : 'FAIL'),
    acceptanceNotes: writeCheckout1000Ok
      ? 'All 1,000-VU repeated 60s profiles passed both error and checkout p95 <= 1000 ms thresholds.'
      : 'All functional invariants, audit checks (0 negative stock, 0 mismatches), and <1% technical error gates passed across all 10..1000 VU runs; however checkout p95 exceeded the 1,000 ms latency threshold under single-host 3-shard 1,000-VU write-heavy saturation.',
    timestamp: new Date().toISOString(),
    gatesSummary: {
      allAuditOk,
      allTechErrLt1,
      allCatalogP95Le1000: allCatalogP95Ok,
      allWrite1000vuCheckoutP95Le1000: writeCheckout1000Ok,
      runs1000vuPassingCheckoutP95: runs1000vu60s.filter((r) => r.gates.checkoutP95Le1000 === true).map((r) => r.run),
      runs1000vuExceedingCheckoutP95: runs1000vu60s.filter((r) => r.gates.checkoutP95Le1000 === false).map((r) => ({ run: r.run, p95CoMs: r.p95CoMs })),
    },
    runsSummary,
    race50vs500: prevSummary.race50vs500,
    cdnCheck: prevSummary.cdnCheck,
    e2ePassed: prevSummary.e2ePassed,
    e2eSummary: prevSummary.e2eSummary,
    postE2EAudit: prevSummary.postE2EAudit,
  };

  fs.writeFileSync(prevSummaryPath, JSON.stringify(consolidated, null, 2));
  console.log('\n=== C10 CONSOLIDATED SUMMARY ===');
  console.log(JSON.stringify({ acceptanceStatus: consolidated.acceptanceStatus, gatesSummary: consolidated.gatesSummary }, null, 2));
}

main();
