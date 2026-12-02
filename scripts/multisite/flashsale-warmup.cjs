#!/usr/bin/env node
/**
 * flashsale-warmup.cjs
 * Jalankan script ini ~10-15 menit SEBELUM flash sale dibuka.
 *
 * Yang dilakukan:
 *  1. Scale up backend (Site J + Site S)
 *  2. Reload Nginx rate limiting config
 *  3. Invalidate catalog cache (agar saat flash sale buka, data fresh)
 *  4. Smoke test semua endpoint penting
 *  5. Tampilkan ringkasan kesiapan sistem
 *
 * Cara pakai:
 *   node scripts/multisite/flashsale-warmup.cjs [backend_j] [backend_s]
 *   node scripts/multisite/flashsale-warmup.cjs 4 4   # scale ke 4 backend per site
 */

'use strict';

const { execFileSync, execSync } = require('node:child_process');
const { getContext, composeArgs } = require('./stack.cjs');
const { scaleBackends, listActiveBackendIds } = require('./backend-scaler.cjs');

const BASE_URL = `http://127.0.0.1`;

// ── Konfigurasi default flash sale ────────────────────────────────────────────
const FLASH_SCALE_J  = Number(process.argv[2] || 4);  // backend Site J
const FLASH_SCALE_S  = Number(process.argv[3] || 4);  // backend Site S

function log(emoji, msg) {
  console.log(`${emoji}  [${new Date().toISOString()}] ${msg}`);
}

function ok(msg)   { log('✅', msg); }
function warn(msg) { log('⚠️ ', msg); }
function info(msg) { log('ℹ️ ', msg); }
function fail(msg) { log('❌', msg); }

async function checkEndpoint(label, url, expectedKey) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) { warn(`${label}: HTTP ${res.status}`); return false; }
    const json = await res.json();
    if (expectedKey && !json[expectedKey]) { warn(`${label}: response missing "${expectedKey}"`); return false; }
    ok(`${label}: OK`);
    return true;
  } catch (e) {
    fail(`${label}: ${e.message}`);
    return false;
  }
}

async function invalidateCatalogCache(port, site, monitorToken) {
  try {
    const headers = monitorToken ? { 'X-Monitor-Token': monitorToken } : {};
    const res = await fetch(`${BASE_URL}:${port}/_site/${site}/api/admin/invalidate-catalog`, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) { ok(`Catalog cache ${site} diinvalidate`); return true; }
    warn(`Catalog cache ${site}: HTTP ${res.status}${res.status === 401 ? ' (cek MONITOR_OPERATOR_TOKEN)' : ''}`);
    return false;
  } catch (e) {
    warn(`Catalog cache ${site}: ${e.message}`);
    return false;
  }
}

async function reloadNginx(ctx, service) {
  try {
    execFileSync('docker', composeArgs(ctx, ['exec', service, 'nginx', '-s', 'reload']),
      { encoding: 'utf8', timeout: 10000 });
    ok(`Nginx ${service} reload berhasil`);
    return true;
  } catch (e) {
    warn(`Nginx ${service} reload: ${e.message.split('\n')[0]}`);
    return false;
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────
(async () => {
  const ctx = getContext();
  const port = ctx.env.TEDUH_GLOBAL_PORT || 8080;
  const monitorToken = ctx.env.MONITOR_OPERATOR_TOKEN || process.env.MONITOR_OPERATOR_TOKEN || '';

  console.log('\n' + '═'.repeat(60));
  console.log('🚀  FLASH SALE WARMUP SCRIPT');
  console.log('═'.repeat(60));
  info(`Target scale: Site J=${FLASH_SCALE_J} backend, Site S=${FLASH_SCALE_S} backend`);
  info(`Catalog cache TTL: ${ctx.env.CATALOG_CACHE_TTL_MS || 500}ms (dari CATALOG_CACHE_TTL_MS)`);
  console.log('─'.repeat(60) + '\n');

  const results = { ok: 0, warn: 0, fail: 0 };

  // ── STEP 1: Cek sistem sebelum warmup ─────────────────────────────────────
  info('STEP 1/5 — Cek kondisi sistem saat ini...');
  const globalLive = await checkEndpoint('Global router', `${BASE_URL}:${port}/_global/live`, 'live');
  if (!globalLive) {
    fail('Global router tidak hidup! Pastikan stack sudah berjalan: node scripts/multisite/stack.cjs up');
    process.exit(1);
  }
  results.ok++;

  // ── STEP 2: Scale up backend & terapkan CATALOG_CACHE_TTL_MS ───────────────
  console.log('\n' + '─'.repeat(60));
  info(`STEP 2/5 — Scale backend ke J=${FLASH_SCALE_J}, S=${FLASH_SCALE_S} (CATALOG_CACHE_TTL_MS=${CATALOG_TTL_MS}ms)...`);
  try {
    await scaleBackends(ctx, FLASH_SCALE_J, FLASH_SCALE_S, {
      CATALOG_CACHE_TTL_MS: String(CATALOG_TTL_MS),
    });
    ok(`Backend di-scale ke J=${FLASH_SCALE_J}, S=${FLASH_SCALE_S} dengan cache TTL ${CATALOG_TTL_MS}ms`);
    results.ok++;
  } catch (e) {
    fail(`Scale backend gagal: ${e.message}`);
    results.fail++;
  }

  // ── STEP 3: Reload Nginx (apply rate limiting terbaru) ────────────────────
  console.log('\n' + '─'.repeat(60));
  info('STEP 3/5 — Reload Nginx ingress (apply rate limiting)...');
  const nginxJ = await reloadNginx(ctx, 'ingress-j');
  const nginxS = await reloadNginx(ctx, 'ingress-s');
  if (nginxJ && nginxS) results.ok++; else results.warn++;

  // ── STEP 4: Invalidate catalog cache ─────────────────────────────────────
  console.log('\n' + '─'.repeat(60));
  info('STEP 4/5 — Invalidate catalog cache (agar data produk fresh saat buka)...');
  if (!monitorToken) {
    warn('MONITOR_OPERATOR_TOKEN tidak ditemukan di env — invalidate mungkin kena 401');
  }
  const invJ = await invalidateCatalogCache(port, 'site-j', monitorToken);
  const invS = await invalidateCatalogCache(port, 'site-s', monitorToken);
  if (invJ && invS) results.ok++; else results.warn++;

  // ── STEP 5: Smoke test semua endpoint ─────────────────────────────────────
  console.log('\n' + '─'.repeat(60));
  info('STEP 5/5 — Smoke test endpoint penting...');
  const checks = await Promise.all([
    checkEndpoint('Site J live',   `${BASE_URL}:${port}/_site/site-j/api/live`,   'live'),
    checkEndpoint('Site S live',  `${BASE_URL}:${port}/_site/site-s/api/live`,  'live'),
    checkEndpoint('Site J health', `${BASE_URL}:${port}/_site/site-j/api/health`, 'writable'),
    checkEndpoint('Site S health',`${BASE_URL}:${port}/_site/site-s/api/health`,'writable'),
    checkEndpoint('Katalog produk', `${BASE_URL}:${port}/api/products`,             null),
    checkEndpoint('Session ready',  `${BASE_URL}:${port}/api/session/ready`,        'ready'),
  ]);
  checks.forEach(c => c ? results.ok++ : results.fail++);

  // ── Cek backend aktif ─────────────────────────────────────────────────────
  const activeJ = await listActiveBackendIds(ctx, 'site-j');
  const activeS = await listActiveBackendIds(ctx, 'site-s');
  info(`Backend Site J aktif  : ${activeJ.length} instance`);
  info(`Backend Site S aktif : ${activeS.length} instance`);

  // ── Ringkasan ─────────────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(60));
  console.log('📊  RINGKASAN KESIAPAN FLASH SALE');
  console.log('═'.repeat(60));
  console.log(`  ✅ OK    : ${results.ok}`);
  console.log(`  ⚠️  WARN  : ${results.warn}`);
  console.log(`  ❌ FAIL  : ${results.fail}`);
  console.log('─'.repeat(60));

  if (results.fail === 0 && results.warn === 0) {
    console.log('\n🟢  SISTEM SIAP — Flash sale boleh dibuka!\n');
  } else if (results.fail === 0) {
    console.log('\n🟡  SISTEM HAMPIR SIAP — Ada peringatan, periksa log di atas.\n');
  } else {
    console.log('\n🔴  SISTEM BELUM SIAP — Perbaiki error di atas sebelum membuka flash sale!\n');
    process.exit(1);
  }

  console.log('💡  Tips: Monitor sistem saat flash sale berlangsung:');
  console.log(`   curl http://127.0.0.1:${port}/_site/site-j/api/monitor/summary | jq`);
  console.log(`   curl http://127.0.0.1:${port}/_site/site-s/api/monitor/summary | jq\n`);
})().catch(err => {
  fail(`Warmup gagal: ${err.message}`);
  process.exit(1);
});
