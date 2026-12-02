'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs, adminHeaders } = require('./stack.cjs');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';

function execCompose(ctx, args, opts = {}) {
  return execFileSync('docker', composeArgs(ctx, args), {
    env: { ...ctx.env, ...(opts.extraEnv || {}) },
    encoding: 'utf8',
    timeout: opts.timeout || 60000,
  }).trim();
}

function execDocker(ctx, args) {
  return execFileSync('docker', args, { env: ctx.env, encoding: 'utf8', timeout: 60000 }).trim();
}

async function api(method, urlPath, { body, cookie, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
  if (cookie) opts.headers.cookie = cookie;
  if (urlPath.includes('/api/admin/')) Object.assign(opts.headers, adminHeaders(null));
  if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${urlPath}`, opts);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  const setCookie = res.headers.get('set-cookie');
  const nextCookie = setCookie ? setCookie.split(';')[0] : cookie;
  return {
    status: res.status,
    headers: Object.fromEntries(res.headers.entries()),
    body: json,
    text,
    cookie: nextCookie,
  };
}

function getSentinelMaster(ctx, sentinelService) {
  try {
    const out = execDocker(ctx, [
      'exec', `${ctx.project}-${sentinelService}-1`,
      'redis-cli', '-p', '26379', 'SENTINEL', 'get-master-addr-by-name', 'teduh-sessions',
    ]);
    const lines = out.split(/\r?\n/).filter(Boolean);
    return lines.length >= 2 ? `${lines[0]}:${lines[1]}` : null;
  } catch {
    return null;
  }
}

function getContainerXsiteIp(ctx, service) {
  return execDocker(ctx, [
    'inspect', '-f', '{{with index .NetworkSettings.Networks "' + ctx.project + '_xsite-session"}}{{.IPAddress}}{{end}}',
    `${ctx.project}-${service}-1`,
  ]).trim();
}

function getRedisRole(ctx, service) {
  return execCompose(ctx, [
    'exec', '-T', '-e', 'REDISCLI_AUTH', service,
    'redis-cli', 'ROLE',
  ], { extraEnv: { REDISCLI_AUTH: ctx.env.FLASH_REDIS_PASSWORD } }).split(/\r?\n/)[0];
}

function flushCacheRedis(ctx, cacheService) {
  return execCompose(ctx, ['exec', '-T', cacheService, 'redis-cli', 'FLUSHDB']);
}

async function main() {
  const ctx = getContext();
  ensureTopology(ctx);
  const outDir = path.resolve('results/multisite/c5-redis');
  fs.mkdirSync(outDir, { recursive: true });

  // 0. Ensure session & cache containers are healthy before test
  execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '60', 'redis-session-j', 'redis-session-s', 'redis-cache-j', 'redis-cache-s', 'backend-j', 'backend-s']);

  // 1. Cross-replica & cross-site shared session test + backend replica stop
  const login1 = await api('POST', '/_site/site-j/api/session/demo-login', { body: { user_id: 1 } });
  assert.equal(login1.status, 200);
  const cookie1 = login1.cookie;

  const backendsHitPre = new Set();
  for (let i = 0; i < 20; i++) {
    const mon = await api('GET', '/_site/site-j/api/monitor/summary');
    assert.equal(mon.status, 200);
    backendsHitPre.add(mon.body.backend_id);
    if (backendsHitPre.size >= 2 && i >= 5) break;
    await new Promise((r) => setTimeout(r, 350));
  }
  assert.ok(backendsHitPre.size >= 2, `Expected both site-j backends hit, got ${[...backendsHitPre]}`);

  for (let i = 0; i < 7; i++) {
    const s = await api('GET', '/_site/site-j/api/session/me', { cookie: cookie1 });
    assert.equal(s.status, 200);
    assert.equal(s.body.id, 1);
  }
  for (let i = 0; i < 4; i++) {
    const s = await api('GET', '/_site/site-s/api/session/me', { cookie: cookie1 });
    assert.equal(s.status, 200);
    assert.equal(s.body.id, 1);
  }

  const backendJ1 = `${ctx.project}-backend-j-1`;
  execDocker(ctx, ['stop', backendJ1]);
  const survivorsOk = [];
  for (let i = 0; i < 6; i++) {
    const res = await api('GET', '/_site/site-j/api/session/me', { cookie: cookie1 });
    assert.equal(res.status, 200);
    assert.equal(res.body.id, 1);
    survivorsOk.push(res.status);
  }
  const crossSiteDuringOutage = await api('GET', '/_site/site-s/api/session/me', { cookie: cookie1 });
  assert.equal(crossSiteDuringOutage.status, 200);
  assert.equal(crossSiteDuringOutage.body.id, 1);
  execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '60', 'backend-j']);

  // 2. Redis session failover via 3 Sentinels (quorum=2)
  const ipJ = getContainerXsiteIp(ctx, 'redis-session-j');
  const ipS = getContainerXsiteIp(ctx, 'redis-session-s');
  const addrJ = `${ipJ}:6379`;
  const addrS = `${ipS}:6379`;

  const initialMasters = {
    j: getSentinelMaster(ctx, 'redis-sentinel-j'),
    s: getSentinelMaster(ctx, 'redis-sentinel-s'),
    r: getSentinelMaster(ctx, 'redis-sentinel-r'),
  };
  // Ensure redis-session-j is initial master if previous run left s as master
  if (initialMasters.j !== addrJ) {
    execDocker(ctx, ['exec', `${ctx.project}-redis-sentinel-j-1`, 'redis-cli', '-p', '26379', 'SENTINEL', 'FAILOVER', 'teduh-sessions']);
    for (let i = 0; i < 30; i++) {
      if (getSentinelMaster(ctx, 'redis-sentinel-j') === addrJ) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  const login2 = await api('POST', '/api/session/demo-login', { body: { user_id: 2 } });
  assert.equal(login2.status, 200);
  const cookie2 = login2.cookie;
  await new Promise((r) => setTimeout(r, 400)); // allow async replication to standby

  const tFail0 = Date.now();
  execCompose(ctx, ['stop', 'redis-session-j']);
  let promotedAt = null;
  let promotedMasters = {};
  for (let i = 0; i < 35; i++) {
    const rdy = await api('GET', '/api/session/ready');
    if (rdy.status === 200 && rdy.body?.master === addrS) {
      const mj = getSentinelMaster(ctx, 'redis-sentinel-j');
      const ms = getSentinelMaster(ctx, 'redis-sentinel-s');
      const mr = getSentinelMaster(ctx, 'redis-sentinel-r');
      const agreed = [mj, ms, mr].filter((x) => x === addrS).length;
      if (agreed >= 2) {
        promotedAt = Date.now() - tFail0;
        promotedMasters = { j: mj, s: ms, r: mr };
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.ok(promotedAt !== null, `Sentinels failed to promote ${addrS} within 20s`);

  // Verify existing user 2 session survived failover and new login works!
  const meAfterFailover = await api('GET', '/api/session/me', { cookie: cookie2 });
  assert.equal(meAfterFailover.status, 200);
  assert.equal(meAfterFailover.body.id, 2);

  const login3AfterFailover = await api('POST', '/api/session/demo-login', { body: { user_id: 3 } });
  assert.equal(login3AfterFailover.status, 200);
  const logout3 = await api('POST', '/api/session/logout', { cookie: login3AfterFailover.cookie });
  assert.equal(logout3.status, 204);

  // Restart redis-session-j and verify it rejoins as slave
  execCompose(ctx, ['start', 'redis-session-j']);
  let roleJRejoined = null;
  for (let i = 0; i < 30; i++) {
    try {
      const role = getRedisRole(ctx, 'redis-session-j');
      if (role === 'slave') {
        roleJRejoined = role;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal(roleJRejoined, 'slave', 'Restarted old Redis master must rejoin as replica (slave)');

  // Restore Site J as master via SENTINEL FAILOVER for baseline symmetry
  const failbackTarget = `${getContainerXsiteIp(ctx, 'redis-session-j')}:6379`;
  execDocker(ctx, ['exec', `${ctx.project}-redis-sentinel-j-1`, 'redis-cli', '-p', '26379', 'SENTINEL', 'FAILOVER', 'teduh-sessions']);
  let failbackOk = false;
  for (let i = 0; i < 40; i++) {
    const rdy = await api('GET', '/api/session/ready');
    if (rdy.status === 200 && rdy.body?.master === failbackTarget && getSentinelMaster(ctx, 'redis-sentinel-j') === failbackTarget) {
      failbackOk = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal(failbackOk, true, 'Controlled Sentinel failback to redis-session-j did not settle');

  // 3. Site-local catalog cache: MISS -> HIT -> TTL expire -> invalidation -> Coalescing -> BYPASS outage
  flushCacheRedis(ctx, 'redis-cache-j');
  const coldJ = await api('GET', '/_site/site-j/api/products');
  assert.equal(coldJ.status, 200);
  assert.equal(coldJ.headers['x-catalog-cache'], 'MISS');
  assert.equal(coldJ.headers['x-site-id'], 'site-j');

  const warmJ = await api('GET', '/_site/site-j/api/products');
  assert.equal(warmJ.status, 200);
  assert.equal(warmJ.headers['x-catalog-cache'], 'HIT');
  assert.ok(Number(warmJ.headers['x-catalog-sample-age-ms']) <= 600);

  // Explicit invalidation
  const invRes = await api('POST', '/_site/site-j/api/admin/invalidate-catalog');
  assert.equal(invRes.status, 200);
  assert.equal(invRes.body.invalidated, true);
  const afterInvJ = await api('GET', '/_site/site-j/api/products');
  assert.equal(afterInvJ.headers['x-catalog-cache'], 'MISS');

  // TTL expiration (> 500ms default)
  await new Promise((r) => setTimeout(r, 700));
  const afterTtlJ = await api('GET', '/_site/site-j/api/products');
  assert.equal(afterTtlJ.headers['x-catalog-cache'], 'MISS');

  // Single-flight miss coalescing against single container replica (20 parallel calls)
  flushCacheRedis(ctx, 'redis-cache-j');
  const coalOut = execCompose(ctx, [
    'exec', '-T', 'backend-j', 'node', '-e',
    `Promise.all(Array.from({length:20},()=>fetch('http://127.0.0.1:3000/api/products').then(r=>({status:r.status,cache:r.headers.get('x-catalog-cache')})))).then(res=>console.log(JSON.stringify(res)))`,
  ]);
  const coalResults = JSON.parse(coalOut);
  assert.equal(coalResults.filter((r) => r.status === 200).length, 20);
  const missCnt = coalResults.filter((r) => r.cache === 'MISS').length;
  const coalescedOrHitCnt = coalResults.filter((r) => r.cache === 'COALESCED' || r.cache === 'HIT').length;
  assert.equal(missCnt, 1, `Expected 1 DB origin MISS among 20 concurrent calls, got ${JSON.stringify(coalResults)}`);
  assert.equal(coalescedOrHitCnt, 19);

  // Cache Redis outage fallback (BYPASS) in Site J while Site S keeps HITting independently
  execCompose(ctx, ['stop', 'redis-cache-j']);
  await new Promise((r) => setTimeout(r, 400));

  const bypassJ = [];
  for (let i = 0; i < 6; i++) {
    const r = await api('GET', '/_site/site-j/api/products');
    assert.equal(r.status, 200);
    assert.equal(r.body.length, 8);
    bypassJ.push(r.headers['x-catalog-cache']);
  }
  assert.ok(bypassJ.every((c) => c === 'BYPASS'), `Expected BYPASS on all Site J reads while cache stopped, got ${JSON.stringify(bypassJ)}`);

  flushCacheRedis(ctx, 'redis-cache-s');
  await api('GET', '/_site/site-s/api/products');
  const siteSStillHits = await api('GET', '/_site/site-s/api/products');
  assert.equal(siteSStillHits.status, 200);
  assert.equal(siteSStillHits.headers['x-catalog-cache'], 'HIT');

  // Recover redis-cache-j and verify HIT resumes after backoff window
  execCompose(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '60', 'redis-cache-j']);
  let cacheRecovered = false;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const r1 = await api('GET', '/_site/site-j/api/products');
    const r2 = await api('GET', '/_site/site-j/api/products');
    if (r2.headers['x-catalog-cache'] === 'HIT') {
      cacheRecovered = true;
      break;
    }
  }
  assert.equal(cacheRecovered, true, 'Site J catalog cache did not recover HIT mode after restart');

  const summary = {
    ok: true,
    timestamp: new Date().toISOString(),
    project: ctx.project,
    sessionReplicaFailover: {
      backendsObservedPre: [...backendsHitPre],
      siteJSurvivorsOkCount: survivorsOk.length,
      crossSiteDuringOutageStatus: crossSiteDuringOutage.status,
    },
    sentinelSessionFailover: {
      promotedMaster: `redis-session-s (${addrS})`,
      failoverMs: promotedAt,
      sentinelsAgreed: promotedMasters,
      existingSessionPreservedUserId: meAfterFailover.body.id,
      postFailoverLoginStatus: login3AfterFailover.status,
      oldMasterRejoinedRole: roleJRejoined,
      failbackRestoredSite J: failbackOk,
    },
    catalogCache: {
      coldHeader: coldJ.headers['x-catalog-cache'],
      warmHeader: warmJ.headers['x-catalog-cache'],
      warmAgeMs: Number(warmJ.headers['x-catalog-sample-age-ms']),
      afterInvalidationHeader: afterInvJ.headers['x-catalog-cache'],
      afterTtlHeader: afterTtlJ.headers['x-catalog-cache'],
      coalescingBurst: { total: 20, miss: missCnt, coalescedOrHit: coalescedOrHitCnt },
      outageFallbackHeadersJ: bypassJ,
      site-sIndependentHitDuringJOutage: siteSStillHits.headers['x-catalog-cache'],
      recoveredCacheHitsJ: cacheRecovered,
    },
  };

  fs.writeFileSync(path.join(outDir, 'c5-verification.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
