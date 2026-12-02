'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { getContext, ensureTopology, composeArgs } = require('./stack.cjs');

function scaleBackends(ctx, countJ, countS, extraEnv = {}) {
  ensureTopology(ctx);
  if (countJ < 1 || countS < 1 || countJ > 12 || countS > 12) {
    throw new Error(`Invalid backend scale targets J=${countJ}, S=${countS} (max 12 each)`);
  }
  const env = { ...ctx.env, ...extraEnv, TEDUH_BACKEND_COUNT_J: String(countJ), TEDUH_BACKEND_COUNT_S: String(countS) };
  execFileSync(
    'docker',
    composeArgs(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '90', '--scale', `backend-j=${countJ}`, '--scale', `backend-s=${countS}`, 'backend-j', 'backend-s']),
    { env, encoding: 'utf8', timeout: 120000 },
  );
  // Allow Nginx 5s DNS resolve to discover updated backend IP set cleanly
  return new Promise((resolve) => setTimeout(() => resolve({ ok: true, backendJ: countJ, backendS: countS }), 5200));
}

async function listActiveBackendIds(ctx, site) {
  const port = ctx.env.TEDUH_GLOBAL_PORT || 8080;
  const ids = new Set();
  for (let i = 0; i < 12; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/_site/${site}/api/monitor/summary`);
      if (r.ok) {
        const j = await r.json();
        if (j.backend_id) ids.add(j.backend_id);
      }
    } catch {}
  }
  return [...ids];
}

if (require.main === module) {
  const j = Number(process.argv[2] || 2);
  const s = Number(process.argv[3] || 2);
  const ctx = getContext();
  (async () => {
    const res = await scaleBackends(ctx, j, s);
    const activeJ = await listActiveBackendIds(ctx, 'site-j');
    const activeS = await listActiveBackendIds(ctx, 'site-s');
    console.log(JSON.stringify({ ...res, activeBackendIds: { 'site-j': activeJ, 'site-s': activeS } }, null, 2));
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { scaleBackends, listActiveBackendIds };
