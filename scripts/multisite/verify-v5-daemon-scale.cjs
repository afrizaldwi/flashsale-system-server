'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const {
  getContext,
  ensureTopology,
  composeArgs,
  runDocker,
  ensureScalerDaemon,
  stopScalerDaemon,
  getDaemonStatus,
  PROTECTED_PROJECTS,
} = require('./stack.cjs');
const { bootstrapShards } = require('./bootstrap-shards.cjs');
const { loadMigState, runOnShardWriterPool } = require('./live-migration.cjs');

const V5_PROJECT = 'teduh-ms-scale';
const V5_PORT = 18812;
const V5_BASE = `http://127.0.0.1:${V5_PORT}`;
const OUT_DIR = path.resolve('results/multisite/v5-daemon');

function getScaleCtx() {
  if (PROTECTED_PROJECTS.has(V5_PROJECT)) throw new Error('Protected project');
  return getContext({
    project: V5_PROJECT,
    runtimeRoot: `./.multisite-runtime/${V5_PROJECT}`,
    recoveryRoot: `./.multisite-recovery/${V5_PROJECT}`,
  });
}

async function drivePressure(ctx, manifest, durationMs = 15000) {
  const k6Res = await new Promise((resolve) => {
    const child = spawn(
      'k6',
      [
        'run', '--quiet',
        '-e', `BASE_URL=${V5_BASE}`,
        '-e', 'VUS=160',
        '-e', `DURATION=${Math.round(durationMs / 1000)}s`,
        '-e', 'PROFILE=c-standard',
        '-e', 'THINK_MS=10',
        '-e', 'BUYER_COUNT=3000',
        '-e', `SHARD_COUNT=${Object.values(manifest.shards).filter((s) => s.state === 'active').length}`,
        'tests/multisite/multisite-bench.js',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ code, stderr: stderr.slice(-200) }));
  });
  return { k6Res };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const mainCtx = getContext({ project: 'teduh-multisite' });
  const ctx = getScaleCtx();
  ctx.env.COMPOSE_PROJECT_NAME = V5_PROJECT;
  ctx.env.TEDUH_GLOBAL_PORT = String(V5_PORT);
  ctx.env.SESSION_SYNTHETIC_BUYERS = 'yes';
  ctx.env.FLASH_BACKUP_ENABLED = 'no';

  const origScaleFloor = process.env.SCALER_SCALE_IN_FLOOR;
  const origInterval = process.env.SCALER_DAEMON_INTERVAL_MS;
  process.env.SCALER_SCALE_IN_FLOOR = '3';
  process.env.SCALER_DAEMON_INTERVAL_MS = '2500';

  // Pause main stack cleanly (preserving canonical volumes!)
  stopScalerDaemon(mainCtx);
  try { execFileSync('docker', composeArgs(mainCtx, ['stop']), { env: mainCtx.env, stdio: 'ignore', timeout: 120000 }); } catch {}

  try {
    try { stopScalerDaemon(ctx); } catch {}
    try { execFileSync('docker', composeArgs(ctx, ['down', '--volumes', '--remove-orphans']), { env: ctx.env, stdio: 'ignore', timeout: 120000 }); } catch {}
    fs.rmSync(ctx.runtimeRoot, { recursive: true, force: true });
    fs.rmSync(ctx.recoveryRoot, { recursive: true, force: true });

    let manifest = ensureTopology(ctx, 3);
    runDocker(ctx, composeArgs(ctx, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '180']), { inherit: true, timeout: 240000 });
    runDocker(ctx, composeArgs(ctx, ['--profile', 'asset-ops', 'run', '--rm', 'asset-admin', 'upload']), { inherit: true, timeout: 120000 });
    manifest = await bootstrapShards(ctx, manifest, {
      openWindow: true,
      resetRights: true,
      syntheticBuyers: true,
      syntheticBuyerCount: 5000,
      supplyBySku: { 1: 4000, 2: 2000, 3: 6000, 4: 4000, 5: 4000, 6: 2000, 7: 4000, 8: 2000 },
    });

    // 1. Test stale PID detection & cleanup before daemon launch
    const stalePidPath = path.join(ctx.runtimeRoot, 'db-scaler.pid');
    fs.writeFileSync(stalePidPath, '999999');
    const staleCheck = getDaemonStatus(ctx);
    assert.equal(staleCheck.dbScalerDaemon.staleCleaned, true, 'Expected stale PID cleanup');
    assert.equal(staleCheck.dbScalerDaemon.running, false);

    // 2. Launch external detached daemon via stack.cjs ensureScalerDaemon()
    const launched = ensureScalerDaemon(ctx);
    assert.equal(launched.started, true);
    const dupGuard = ensureScalerDaemon(ctx);
    assert.equal(dupGuard.started, false);
    assert.equal(dupGuard.alreadyRunning, true);
    assert.equal(dupGuard.pid, launched.pid);

    // Wait >6s for independent ticks before applying pressure
    await new Promise((r) => setTimeout(r, 6500));
    const preLoadStatus = getDaemonStatus(ctx);
    assert.equal(preLoadStatus.dbScalerDaemon.running, true);

    // 3. Drive 150-160 VU load until detached daemon autonomously scales OUT (3 -> 4, shard 'd')
    let scaledOut = false;
    const logPath = path.join(ctx.runtimeRoot, 'db-scaler-daemon.jsonl');
    const pressureRuns = [];
    for (let wave = 0; wave < 2 && !scaledOut; wave++) {
      pressureRuns.push(await drivePressure(ctx, ensureTopology(ctx), 14000));
      const waitOutEnd = Date.now() + 60000;
      while (Date.now() < waitOutEnd) {
        const curM = ensureTopology(ctx);
        const activeNow = Object.values(curM.shards).filter((s) => s.state === 'active').length;
        const migPending = Boolean(loadMigState(ctx));
        if (activeNow >= 4 && !migPending && fs.existsSync(logPath)) {
          const evs = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
          if (evs.some((e) => (e.executed && e.executed.action === 'SCALE_OUT') || e.activeShards >= 4)) {
            scaledOut = true;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    if (!scaledOut) {
      console.error('DAEMON LOG:', fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : 'NO LOG');
    }
    assert.equal(scaledOut, true, 'Detached win32_wmi_detached daemon must autonomously trigger SCALE_OUT 3->4');

    const activeAt4 = Object.values(ensureTopology(ctx).shards).filter((s) => s.state === 'active').map((s) => s.id);
    assert.deepEqual(activeAt4, ['a', 'b', 'c', 'd']);
    const statsAt4 = await (await fetch(`${V5_BASE}/api/stats`)).json();
    assert.equal(statsAt4.ok, true, `statsAt4 not ok: ${JSON.stringify(statsAt4)}`);

    // 4. Keep cluster idle and wait for SAME detached daemon to autonomously execute SCALE_IN (4 -> 3)
    let scaledIn = false;
    const waitInEnd = Date.now() + 180000;
    while (Date.now() < waitInEnd) {
      if (fs.existsSync(logPath)) {
        const evs = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
        if (evs.some((e) => e.executed && e.executed.action === 'SCALE_IN')) {
          scaledIn = true;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (!scaledIn) {
      console.error('SCALE_IN TIMEOUT DAEMON LOG:', fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : 'NO LOG');
    }
    assert.equal(scaledIn, true, 'Detached win32_wmi_detached daemon must autonomously trigger SCALE_IN 4->3');

    const activeAfterIn = Object.values(ensureTopology(ctx).shards).filter((s) => s.state === 'active').map((s) => s.id);
    assert.deepEqual(activeAfterIn, ['a', 'b', 'c']);

    // 5. Stop daemon gracefully & inspect JSONL events
    const stopped = stopScalerDaemon(ctx);
    assert.equal(stopped.stopped, true);
    const afterStop = getDaemonStatus(ctx);
    assert.equal(afterStop.dbScalerDaemon.running, false);

    const events = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const scaleOutEv = events.find((e) => (e.executed && e.executed.action === 'SCALE_OUT') || e.activeShards === 4);
    const scaleInEv = events.find((e) => e.executed && e.executed.action === 'SCALE_IN');
    assert.ok(scaleOutEv, 'Log missing autonomous SCALE_OUT');
    assert.ok(scaleInEv, 'Log missing autonomous SCALE_IN');
    assert.ok(events.some((e) => e.event === 'daemon_stop'), 'Log missing graceful daemon_stop');

    const statsAfterIn = await (await fetch(`${V5_BASE}/api/stats`)).json();
    assert.equal(statsAfterIn.ok, true);
    assert.equal(statsAfterIn.negative_stock, 0);
    assert.equal(statsAfterIn.stock_mismatches, 0);

    // 6. Run Chrome E2E cleanly against disposable fixture so canonical teduh-multisite 938/2/1 state stays pristine
    const chromePath = fs.existsSync('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
      ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
      : 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    execFileSync(process.execPath, ['tests/e2e/run-e2e.js', `--base-url=${V5_BASE}`], {
      env: { ...process.env, BRAVE_BIN: chromePath },
      stdio: 'inherit',
      timeout: 120000,
    });

    const summary = {
      ok: true,
      timestamp: new Date().toISOString(),
      fixture: V5_PROJECT,
      daemonLaunch: launched,
      duplicateStartPrevented: dupGuard.alreadyRunning,
      stalePidCleaned: staleCheck.dbScalerDaemon.staleCleaned,
      tickCount: events.filter((e) => e.event === 'tick').length,
      scaleOutEvent: scaleOutEv,
      scaleInEvent: scaleInEv,
      gracefulStopLogged: events.some((e) => e.event === 'daemon_stop'),
      activeShardsAtPeak: activeAt4,
      activeShardsAfterScaleIn: activeAfterIn,
      statsAt4: { ok: statsAt4.ok, orders: statsAt4.orders, negative_stock: statsAt4.negative_stock, stock_mismatches: statsAt4.stock_mismatches },
      statsAfterScaleIn: { ok: statsAfterIn.ok, orders: statsAfterIn.orders, negative_stock: statsAfterIn.negative_stock, stock_mismatches: statsAfterIn.stock_mismatches },
      chromeE2EPassed: true,
      eventsLog: events,
    };
    fs.writeFileSync(path.join(OUT_DIR, 'v5-daemon-scale.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify({ ok: true, pid: launched.pid, ticks: summary.tickCount, scaled: '3 -> 4(d) -> 3', e2e: true }, null, 2));
  } finally {
    if (origScaleFloor === undefined) delete process.env.SCALER_SCALE_IN_FLOOR;
    else process.env.SCALER_SCALE_IN_FLOOR = origScaleFloor;
    if (origInterval === undefined) delete process.env.SCALER_DAEMON_INTERVAL_MS;
    else process.env.SCALER_DAEMON_INTERVAL_MS = origInterval;

    try { stopScalerDaemon(ctx); } catch {}
    try { execFileSync('docker', composeArgs(ctx, ['down', '--volumes', '--remove-orphans']), { env: ctx.env, stdio: 'ignore', timeout: 120000 }); } catch {}
    fs.rmSync(ctx.runtimeRoot, { recursive: true, force: true });
    fs.rmSync(ctx.recoveryRoot, { recursive: true, force: true });

    // Restore primary teduh-multisite WITH autonomous persistent daemon active!
    execFileSync(process.execPath, ['scripts/multisite/stack.cjs', 'up'], { env: mainCtx.env, stdio: 'inherit', timeout: 240000 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
