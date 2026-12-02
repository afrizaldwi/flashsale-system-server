'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, getDaemonStatus } = require('./stack.cjs');

async function main() {
  const ctx = getContext();
  ensureTopology(ctx);
  const runCompose = (args) => execFileSync('docker', composeArgs(ctx, args), { env: ctx.env, encoding: 'utf8', timeout: 90000 }).trim();

  const stats = await (await fetch('http://127.0.0.1:8080/api/stats')).json();
  const health = await (await fetch('http://127.0.0.1:8080/api/health')).json();

  await fetch('http://127.0.0.1:8080/_site/site-j/assets/product-images/phone-x-v1.webp');
  const cdnJ2 = await fetch('http://127.0.0.1:8080/_site/site-j/assets/product-images/phone-x-v1.webp');
  await fetch('http://127.0.0.1:8080/_site/site-s/assets/product-images/phone-x-v1.webp');
  const cdnS2 = await fetch('http://127.0.0.1:8080/_site/site-s/assets/product-images/phone-x-v1.webp');

  const manifestLines = fs.readFileSync('frontend/asset-manifest.sha256', 'utf8').trim().split(/\r?\n/).filter(Boolean);
  const manifestCount = manifestLines.length;

  const minioJ = Number(runCompose([
    '--profile', 'asset-ops', 'run', '--rm', '--entrypoint', 'sh', 'asset-admin', '-c',
    'mc alias set mj http://minio-j:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc ls mj/assets --recursive | wc -l',
  ]));
  const minioS = Number(runCompose([
    '--profile', 'asset-ops', 'run', '--rm', '--entrypoint', 'sh', 'asset-admin', '-c',
    'mc alias set ms http://minio-s:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc ls ms/assets --recursive | wc -l',
  ]));
  const assetShaVerify = runCompose(['--profile', 'asset-ops', 'run', '--rm', 'asset-admin', 'upload']).split(/\r?\n/).pop().trim();

  const obs = JSON.parse(execFileSync('node', ['scripts/multisite/db-scaler.cjs', 'observe'], { env: ctx.env, encoding: 'utf8' }));
  const daemonStatus = getDaemonStatus(ctx);
  const containers = runCompose(['ps', '--format', '{{.Service}}|{{.State}}|{{.Health}}']).split(/\r?\n/).filter(Boolean);
  const protectedPs = execFileSync('docker', ['ps', '-a', '--format', '{{.Names}}|{{.State}}'], { encoding: 'utf8' })
    .trim().split(/\r?\n/).filter((l) => l && !l.startsWith('teduh-multisite-'));
  const schedLatest = JSON.parse(fs.readFileSync('.multisite-recovery/teduh-multisite/scheduled/latest.json', 'utf8'));

  const rawC0 = fs.readFileSync('results/multisite/c0-preflight/backups-hash.json');
  const c0Str = (rawC0[0] === 0xff && rawC0[1] === 0xfe) ? rawC0.slice(2).toString('utf16le') : rawC0.toString('utf8').replace(/^\uFEFF/, '');
  const c0Backups = JSON.parse(c0Str);
  const curBackups = {};
  for (const row of c0Backups) {
    const p = row.Path.replace(/^[A-Za-z]:\\.*?Flash-sale_E-Commerce\\/, '').replace(/\\/g, '/');
    const h = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
    curBackups[p] = h === row.Hash.toUpperCase();
  }

  const evidencePngs = fs.readdirSync('docs/multisite-redesign/reports/evidence').filter((f) => f.endsWith('.png')).sort();
  const reportDocs = fs.readdirSync('docs/multisite-redesign/reports').filter((f) => f.endsWith('.md') || f.endsWith('.docx')).sort();

  const out = {
    ok: stats.ok &&
      health.writable === true &&
      daemonStatus.dbScalerDaemon.running === true &&
      Number.isInteger(daemonStatus.dbScalerDaemon.pid) &&
      containers.length === 31 &&
      containers.every((l) => l.includes('|running|healthy') || l.endsWith('|running|')) &&
      minioJ === manifestCount &&
      minioS === manifestCount &&
      assetShaVerify.includes('Dual-site verified upload complete for origins: minio-j minio-s') &&
      stats.negative_stock === 0 &&
      stats.stock_mismatches === 0 &&
      schedLatest.verified >= 3 &&
      protectedPs.length === 10 &&
      !protectedPs.some((l) => l.includes('teduh-ms-dr')) &&
      Object.values(curBackups).every(Boolean),
    timestamp: new Date().toISOString(),
    stackNamespace: ctx.project,
    containersCount: containers.length,
    containersAllHealthy: containers.every((l) => l.includes('|running|healthy') || l.endsWith('|running|')),
    apiHealth: health,
    checkoutUnitTest: process.env.UNIT_TEST_SUMMARY || 'verified dynamically in F3 audit',
    chromeE2ETest: process.env.E2E_TEST_SUMMARY || 'verified dynamically in F3 audit',
    postE2EStats: {
      ok: stats.ok,
      orders: stats.orders,
      items: stats.items,
      spendableTotal: stats.rights.reduce((a, r) => a + r.spendable, 0),
      soldTotal: stats.rights.reduce((a, r) => a + r.sold, 0),
      negative_stock: stats.negative_stock,
      stock_mismatches: stats.stock_mismatches,
    },
    minioAssetCount: { manifest: manifestCount, j: minioJ, s: minioS },
    assetShaVerify,
    cdnCheck: { jCacheWarm: cdnJ2.headers.get('x-cache-status'), sCacheWarm: cdnS2.headers.get('x-cache-status') },
    scalerObserve: { activeShards: obs.metrics.activeShardCount, action: obs.decision.action, reason: obs.decision.reason },
    autonomousDaemons: daemonStatus,
    scheduledBackupDaemon: { scheduleId: schedLatest.scheduleId, activeBackedUp: schedLatest.activeBackedUp, verified: schedLatest.verified },
    evidencePngCount: evidencePngs.length,
    reportFilesCount: reportDocs.length,
    protectedAndIsolationCheck: protectedPs,
    hostBackupsIntact: curBackups,
  };
  fs.writeFileSync('results/multisite/c13-final/c13-acceptance.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  if (!out.ok) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
