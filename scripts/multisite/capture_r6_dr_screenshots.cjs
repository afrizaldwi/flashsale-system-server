'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
if (!process.env.BRAVE_BIN && process.platform === 'win32') {
  const chromeWin = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  if (fs.existsSync(chromeWin)) process.env.BRAVE_BIN = chromeWin;
}
const { getContext, ensureTopology, composeArgs } = require('./stack.cjs');
const { siteShort } = require('./topology.cjs');
const { failoverSite, recoverSite } = require('./ha-coordinator.cjs');
const { withBrowser } = require('../../tests/e2e/lib/cdp');
const { openMonitorPage } = require('../../tests/e2e/lib/ui');
const { sleep } = require('../../tests/e2e/lib/http');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';
const OUT_DIR = path.resolve('docs/multisite-redesign/reports/evidence');

async function capturePng(browser, filename) {
  const { data } = await browser.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  const target = path.join(OUT_DIR, filename);
  fs.writeFileSync(target, Buffer.from(data, 'base64'));
  return target;
}

async function waitMonitorPopulated(browser) {
  await browser.waitFor(() => {
    const ws = document.querySelector('#writer-status')?.textContent || '';
    const rows = document.querySelectorAll('#products tr').length;
    return ws && ws !== 'Memuat' && rows === 8;
  }, { timeoutMs: 10000, message: 'Monitor dashboard did not finish loading telemetry' });
  await sleep(600);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ctx = getContext();
  const manifest = ensureTopology(ctx);

  // 1. Capture Pre-Outage Normal PROTECTED state on /monitor.html
  await withBrowser(async (browser) => {
    await openMonitorPage(browser, BASE_URL, { viewport: { width: 1440, height: 1900, deviceScaleFactor: 1, mobile: false, touch: false }, dark: true });
    await waitMonitorPopulated(browser);
    await capturePng(browser, 'dr_01_protected_pre_outage.png');
  });

  // 2. Simulate Site J Site Outage -> failoverSite('site-j') -> Capture Active DEGRADED Outage Monitor Dashboard
  const jSvcs = ['ingress-j', 'backend-j', 'edge-j', 'minio-j', 'redis-cache-j', 'redis-sentinel-j', 'redis-session-j'];
  for (const s of Object.values(manifest.shards).filter((x) => x.state === 'active')) {
    jSvcs.push(`pool-${s.id}-j`, `pg-${s.id}-j`);
  }
  execFileSync('docker', composeArgs(ctx, ['stop', '-t', '3', ...jSvcs]), { env: ctx.env, stdio: 'pipe', timeout: 120000 });
  try {
    await failoverSite(ctx, 'site-j');
    await sleep(1500);
    await withBrowser(async (browser) => {
      await openMonitorPage(browser, BASE_URL, { viewport: { width: 1440, height: 1900, deviceScaleFactor: 1, mobile: false, touch: false }, dark: true });
      await waitMonitorPopulated(browser);
      await capturePng(browser, 'dr_02_site-j_outage_degraded.png');
    });
  } finally {
    // 3. Recover Site J cleanly back to home primaries + PROTECTED sync -> Capture Post-Recovery Dashboard
    await recoverSite(ctx, 'site-j', { restoreHome: true });
    await sleep(1500);
  }

  await withBrowser(async (browser) => {
    await openMonitorPage(browser, BASE_URL, { viewport: { width: 1440, height: 1900, deviceScaleFactor: 1, mobile: false, touch: false }, dark: true });
    await waitMonitorPopulated(browser);
    await capturePng(browser, 'dr_03_post_recovery_protected.png');
  });

  console.log(JSON.stringify({
    ok: true,
    captured: [
      'dr_01_protected_pre_outage.png',
      'dr_02_site-j_outage_degraded.png',
      'dr_03_post_recovery_protected.png',
    ],
  }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
