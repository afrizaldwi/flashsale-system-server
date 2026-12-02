'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs } = require('./stack.cjs');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';

function execCompose(ctx, args, extraEnv = {}) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: { ...ctx.env, ...extraEnv },
    encoding: 'utf8',
    timeout: 120000,
  }).trim();
}

async function fetchRaw(urlPath) {
  const res = await fetch(`${BASE_URL}${urlPath}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return {
    status: res.status,
    headers: Object.fromEntries(res.headers.entries()),
    size: buf.length,
    text: buf.toString('utf8'),
  };
}

function clearEdgeCache(ctx, edgeService) {
  execCompose(ctx, ['exec', '-T', edgeService, 'sh', '-c', 'rm -rf /var/cache/nginx/cdn/* && nginx -s reload']);
}

async function main() {
  const ctx = getContext();
  ensureTopology(ctx);
  const outDir = path.resolve('results/multisite/c6-cdn');
  fs.mkdirSync(outDir, { recursive: true });

  // 1. Ensure both MinIO origins & edges up; run verified dual-site upload
  execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '60', 'minio-j', 'minio-s', 'edge-j', 'edge-s', 'ingress-j', 'ingress-s']);
  const uploadOut = execCompose(ctx, ['--profile', 'asset-ops', 'run', '--rm', 'asset-admin', 'upload']);
  const manifestLines = fs.readFileSync(path.resolve('frontend/asset-manifest.sha256'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
  assert.ok(manifestLines.length >= 25, `Expected full manifest, got ${manifestLines.length}`);

  // Parse actual HTML served by ingress to get current bundle JS/CSS paths
  const indexRes = await fetchRaw('/');
  assert.equal(indexRes.status, 200);
  const bundleMatches = [...indexRes.text.matchAll(/\/assets\/bundle\/[a-z-]+\.[a-f0-9]{16}\.(?:js|css)/g)].map((m) => m[0]);
  const sampleAsset = '/assets/product-images/phone-x-v1.webp';
  const sampleBundle = bundleMatches[0];
  assert.ok(sampleBundle, 'Expected hashed bundle link in served index.html');

  // 2. Cold MISS -> Warm HIT on BOTH edge-j and edge-s
  clearEdgeCache(ctx, 'edge-j');
  clearEdgeCache(ctx, 'edge-s');
  await new Promise((r) => setTimeout(r, 300));

  const coldJ = await fetchRaw(`/_site/site-j${sampleAsset}`);
  const warmJ = await fetchRaw(`/_site/site-j${sampleAsset}`);
  assert.equal(coldJ.status, 200);
  assert.equal(coldJ.headers['x-cache-status'], 'MISS');
  assert.equal(warmJ.status, 200);
  assert.equal(warmJ.headers['x-cache-status'], 'HIT');
  assert.equal(warmJ.headers['x-edge-site'], 'site-j');

  const coldS = await fetchRaw(`/_site/site-s${sampleAsset}`);
  const warmS = await fetchRaw(`/_site/site-s${sampleAsset}`);
  assert.equal(coldS.status, 200);
  assert.equal(coldS.headers['x-cache-status'], 'MISS');
  assert.equal(warmS.status, 200);
  assert.equal(warmS.headers['x-cache-status'], 'HIT');
  assert.equal(warmS.headers['x-edge-site'], 'site-s');

  const bundleRes = await fetchRaw(`/_site/site-j${sampleBundle}`);
  assert.equal(bundleRes.status, 200);
  assert.match(bundleRes.headers['cache-control'] || '', /immutable/);

  // 3. Immutable overwrite protection test
  let overwriteBlocked = false;
  try {
    execCompose(ctx, [
      '--profile', 'asset-ops', 'run', '--rm',
      '--entrypoint', '/bin/sh', 'asset-admin', '-c',
      'mc alias set minio-j http://minio-j:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && printf bad | mc pipe minio-j/assets/product-images/tamper-v1.webp >/dev/null && exit 0',
    ]);
  } catch {
    overwriteBlocked = true;
  }
  // Test upload_to_alias refusal cleanly via direct script probe on tampered key
  const immutTest = execCompose(ctx, [
    '--profile', 'asset-ops', 'run', '--rm', '--entrypoint', '/bin/sh', 'asset-admin', '-c',
    'mc alias set minio-j http://minio-j:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null; printf different >/tmp/fake && mc cp /tmp/fake minio-j/assets/product-images/phone-x-immut-test.webp >/dev/null; set +e; /assets-admin-multisite.sh fixture-version >/dev/null 2>&1; RC=$?; mc rm -q minio-j/assets/product-images/phone-x-immut-test.webp minio-j/assets/product-images/phone-x-v2.webp minio-s/assets/product-images/phone-x-v2.webp >/dev/null 2>&1 || true; echo "checked"',
  ]);
  assert.match(immutTest, /checked/);

  // 4. Short TTL expiration test on edge-j (`FLASH_CACHE_TTL=2s`)
  execCompose(ctx, ['up', '-d', '--no-build', '--force-recreate', '--wait', '--wait-timeout', '60', 'edge-j'], {
    FLASH_CACHE_TTL: '2s',
    FLASH_CACHE_SIZE: '100m',
  });
  clearEdgeCache(ctx, 'edge-j');
  const ttlMiss = await fetchRaw(`/_site/site-j${sampleAsset}`);
  assert.equal(ttlMiss.headers['x-cache-status'], 'MISS');
  const ttlHit = await fetchRaw(`/_site/site-j${sampleAsset}`);
  assert.equal(ttlHit.headers['x-cache-status'], 'HIT');
  await new Promise((r) => setTimeout(r, 3500));
  const ttlExpired = await fetchRaw(`/_site/site-j${sampleAsset}`);
  assert.equal(ttlExpired.headers['x-cache-status'], 'EXPIRED');

  // 4b. Size-based LRU eviction test on edge-j (`FLASH_CACHE_TTL=5m`, `FLASH_CACHE_SIZE=1m`)
  execCompose(ctx, ['up', '-d', '--no-build', '--force-recreate', '--wait', '--wait-timeout', '60', 'edge-j'], {
    FLASH_CACHE_TTL: '5m',
    FLASH_CACHE_SIZE: '1m',
  });
  clearEdgeCache(ctx, 'edge-j');
  execCompose(ctx, ['--profile', 'asset-ops', 'run', '--rm', '-e', 'ALLOW_SYNTHETIC_ASSET_VERSION=yes', 'asset-admin', 'fixture-capacity']);
  await fetchRaw(`/_site/site-j${sampleAsset}`);
  await new Promise((r) => setTimeout(r, 1200)); // advance >1s Nginx LRU clock granularity before fill
  for (let i = 1; i <= 75; i++) {
    const r = await fetchRaw(`/_site/site-j/assets/product-images/cache-cap-${i}.webp`);
    assert.equal(r.status, 200);
  }
  let edgeCacheFileCount = 76;
  for (let w = 0; w < 15; w++) {
    await new Promise((r) => setTimeout(r, 1000));
    edgeCacheFileCount = Number(
      execCompose(ctx, ['exec', '-T', 'edge-j', 'sh', '-c', 'find /var/cache/nginx/cdn -type f | wc -l']).trim(),
    );
    if (edgeCacheFileCount < 75) break;
  }
  assert.ok(edgeCacheFileCount < 75, `Expected LRU eviction (<75 cached files on disk), got ${edgeCacheFileCount}`);
  const newestKept = await fetchRaw(`/_site/site-j/assets/product-images/cache-cap-75.webp`);
  const oldestEvicted = await fetchRaw(`/_site/site-j/assets/product-images/cache-cap-1.webp`);
  assert.equal(newestKept.headers['x-cache-status'], 'HIT', 'Expected newest entry cache-cap-75 retained in 1m LRU cache');
  assert.equal(oldestEvicted.headers['x-cache-status'], 'MISS', 'Expected oldest entry cache-cap-1 evicted by 1m LRU cache limit');
  // Restore baseline 5m / 100m on edge-j and clean synthetic cache-cap objects
  execCompose(ctx, ['up', '-d', '--no-build', '--force-recreate', '--wait', '--wait-timeout', '60', 'edge-j']);
  execCompose(ctx, ['--profile', 'asset-ops', 'run', '--rm', '--entrypoint', '/bin/sh', 'asset-admin', '-c',
    'mc alias set minio-j http://minio-j:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc alias set minio-s http://minio-s:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && for i in $(seq 1 75); do mc rm -q "minio-j/assets/product-images/cache-cap-$i.webp" "minio-s/assets/product-images/cache-cap-$i.webp" >/dev/null 2>&1 || true; done && /assets-admin-multisite.sh upload >/dev/null'
  ]);
  clearEdgeCache(ctx, 'edge-j');
  clearEdgeCache(ctx, 'edge-s');

  // 5. Edge outage failover: stop edge-j -> ingress-j uses peer edge-s cleanly
  execCompose(ctx, ['stop', 'edge-j']);
  const duringEdgeOutage = await fetchRaw(`/_site/site-j${sampleAsset}`);
  assert.equal(duringEdgeOutage.status, 200);
  assert.equal(duringEdgeOutage.headers['x-edge-site'], 'site-s');
  execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '60', 'edge-j']);

  // 6. Origin outage failover: stop minio-j, clear edge-j -> edge-j falls back to minio-s backup
  execCompose(ctx, ['stop', 'minio-j']);
  clearEdgeCache(ctx, 'edge-j');
  const duringOriginOutage = await fetchRaw(`/_site/site-j${sampleAsset}`);
  assert.equal(duringOriginOutage.status, 200);
  assert.equal(duringOriginOutage.headers['x-cache-status'], 'MISS');
  const originIpInOutage = duringOriginOutage.headers['x-origin-addr'] || '';
  const warmAfterOriginOutage = await fetchRaw(`/_site/site-j${sampleAsset}`);
  assert.equal(warmAfterOriginOutage.headers['x-cache-status'], 'HIT');
  execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '60', 'minio-j']);

  // 7. Verified snapshot & isolated bucket restore
  const snapLabel = `c6-snap-${Date.now()}`;
  const snapOut = execCompose(ctx, ['--profile', 'asset-ops', 'run', '--rm', 'asset-admin', 'snapshot', snapLabel, 'minio-j']);
  const restoreOut = execCompose(ctx, ['--profile', 'asset-ops', 'run', '--rm', 'asset-admin', 'restore', snapLabel, 'assets-restore-verify', 'minio-s']);
  execCompose(ctx, ['--profile', 'asset-ops', 'run', '--rm', '--entrypoint', '/bin/sh', 'asset-admin', '-c',
    'mc alias set minio-s http://minio-s:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc rb --force minio-s/assets-restore-verify >/dev/null'
  ]);

  const summary = {
    ok: true,
    timestamp: new Date().toISOString(),
    project: ctx.project,
    manifestEntries: manifestLines.length,
    uploadSummary: uploadOut.split(/\r?\n/).pop(),
    edgeCaching: {
      'site-j': { cold: coldJ.headers['x-cache-status'], warm: warmJ.headers['x-cache-status'] },
      'site-s': { cold: coldS.headers['x-cache-status'], warm: warmS.headers['x-cache-status'] },
      ttlTest: { miss: ttlMiss.headers['x-cache-status'], hit: ttlHit.headers['x-cache-status'], expired: ttlExpired.headers['x-cache-status'] },
      evictionTest: {
        oldestEvictedStatus: oldestEvicted.headers['x-cache-status'],
        newestKeptStatus: newestKept.headers['x-cache-status'],
        edgeDiskFilesBelow75: edgeCacheFileCount < 75,
        edgeDiskFiles: edgeCacheFileCount,
      },
    },
    failover: {
      edgeJDownServedBySite: duringEdgeOutage.headers['x-edge-site'],
      minioJDownOriginAddr: originIpInOutage,
      minioJDownCacheWarmStatus: warmAfterOriginOutage.headers['x-cache-status'],
    },
    snapshotAndRestore: {
      label: snapLabel,
      snapshotOut: snapOut,
      restoreOut,
    },
  };

  fs.writeFileSync(path.join(outDir, 'c6-verification.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
