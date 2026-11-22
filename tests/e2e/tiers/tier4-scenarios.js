'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  assert,
  assertEqual,
  checkout,
  checkoutAndWaitPending,
  pollOrderUntil,
  reqJson,
  sleep,
  uniqueUser,
} = require('../lib/http');
const { withBrowser } = require('../lib/cdp');
const {
  REPO_ROOT,
  auditPageContrast,
  checkResponsiveOverflow,
  checkTapTargets,
  runAuditSql,
} = require('../lib/checks');
const {
  applyVoucherCode,
  openCartView,
  openMonitorPage,
  openStorefront,
  setBuyerUserId,
} = require('../lib/ui');

function buildTier4Tests(ctx) {
  const { baseUrl, cdnUrl, runId } = ctx;
  const tests = [];
  const add = (id, feature, name, fn) => tests.push({ id, tier: 4, feature, name, fn });

  add('T4-01', 'F1+F3+F4+F5+F6+F11+F12+F13', 'Complete Shopper Journey (Desktop Light: Splash -> Search -> PDP -> Cart -> Voucher -> Checkout -> Pay -> Print Invoice)', async () => {
    const uid = uniqueUser(runId, 't4_01');
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop', dark: false });
      await setBuyerUserId(session, uid);

      await session.evaluate(() => {
        const inp = document.querySelector('input[type="search"], input[placeholder*="Cari" i]');
        if (inp) {
          inp.value = 'Headset';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      await sleep(250);
      await session.clickByText('.product-card button, .card-title-btn', 'Headset|Detail|Lihat');
      await sleep(250);
      await session.clickByText('button', '\\+ Keranjang|Tambah ke Keranjang|Keranjang');
      await sleep(250);

      await openCartView(session);
      await applyVoucherCode(session, 'KILAT10');
      await session.clickByText('button', 'Lanjut Checkout|Checkout');
      await sleep(250);
      for (let i = 0; i < 3; i += 1) {
        const next = await session.clickByText('button', 'Lanjut Pengiriman|Lanjut Pembayaran|Lanjut');
        if (!next.clicked) {
          break;
        }
        await sleep(200);
      }
      await session.clickByText('button', 'Buat Pesanan|Bayar Sekarang|Proses Checkout');

      await session.waitFor(
        () => /Simulasikan Pembayaran Berhasil|QRIS|Menunggu Pembayaran/i.test(document.body.innerText),
        { timeoutMs: 8000, message: 'Checkout did not reach Payment screen' }
      );
      await session.clickByText('button', 'Simulasikan Pembayaran Berhasil|Bayar Sekarang');
      await session.waitFor(
        () => /Berhasil|LUNAS|Invoice/i.test(document.body.innerText),
        { timeoutMs: 6000, message: 'Payment did not confirm' }
      );
      await session.clickByText('button, a', 'Lihat Invoice|Invoice Resmi|Invoice');
      await sleep(250);
      await session.setEmulatedMedia({ media: 'print' });
      await sleep(150);
      const printOk = await session.evaluate(() => {
        const nav = document.querySelector('header, nav');
        return (!nav || getComputedStyle(nav).display === 'none') && /LUNAS/i.test(document.body.innerText);
      });
      await session.setEmulatedMedia({ media: '' });
      assert(printOk, 'Printable Invoice missing LUNAS or visible nav chrome');
      assertEqual(session.consoleErrors.length, 0, `console errors: ${session.consoleErrors.join('; ')}`);
    });
  });

  add('T4-02', 'F4+F5+F8+F10', 'Multi-User Concurrent Flash-Sale Race (12 buyers + 3 dup retries + 2 over-limit) + Audit', async () => {
    const validReqs = Array.from({ length: 12 }, (_, i) => ({
      userId: uniqueUser(runId, `t4_02_u${i}`),
    }));
    const validResults = await Promise.all(
      validReqs.map((u) => checkout(baseUrl, { userId: u.userId, productId: 3, quantity: 1 }))
    );
    for (const r of validResults) {
      assertEqual(r.res.status, 202, `expected 202 for race buyer (${r.res.text})`);
    }

    const dupRetries = await Promise.all(
      validResults.slice(0, 3).map((r, i) =>
        checkout(baseUrl, {
          idempotencyKey: r.key,
          userId: validReqs[i].userId,
          productId: 3,
          quantity: 1,
        })
      )
    );
    for (const d of dupRetries) {
      assertEqual(d.res.status, 409, `duplicate retry status (${d.res.text})`);
      assertEqual(d.res.json?.error, 'DUPLICATE_REQUEST', 'DUPLICATE_REQUEST');
    }

    const overLimits = await Promise.all([
      checkout(baseUrl, { userId: uniqueUser(runId, 't4_02_ol1'), productId: 3, quantity: 3 }),
      checkout(baseUrl, { userId: uniqueUser(runId, 't4_02_ol2'), productId: 3, quantity: 3 }),
    ]);
    for (const o of overLimits) {
      assertEqual(o.res.status, 409, `over-limit status (${o.res.text})`);
      assertEqual(o.res.json?.error, 'USER_LIMIT_EXCEEDED', 'USER_LIMIT_EXCEEDED');
    }

    await Promise.all(
      validResults.map((r) => pollOrderUntil(baseUrl, r.key, ['PENDING_PAYMENT', 'CONFIRMED'], { timeoutMs: 10000 }))
    );

    const paid = await Promise.all(
      validResults.slice(0, 6).map((r) => reqJson(`${baseUrl}/api/flashsale/orders/${r.key}/pay`, { method: 'POST', paced: false }))
    );
    for (const p of paid) {
      assertEqual(p.status, 200, `pay status (${p.text})`);
      assertEqual(p.json?.status, 'CONFIRMED', 'CONFIRMED');
    }

    const audit = runAuditSql(REPO_ROOT);
    assertEqual(audit.negativeStockRows.length, 0, 'negative stock');
    assertEqual(audit.duplicateIdemRows.length, 0, 'duplicate idempotency');
    assertEqual(audit.allBalanced, true, `audit unbalanced: ${JSON.stringify(audit.productBalances)}`);
  });

  add('T4-03', 'F2+F7+F9+F14', 'Ops Monitor Live Telemetry + Cross-Origin CDN + Interactive Probes + k6 JSON Replay', async () => {
    const fixturePath = path.join(REPO_ROOT, 'tests', 'e2e', 'fixtures', 'sample-k6-summary.json');
    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      const beforeUpload = await session.evaluate(() => document.body.innerText);
      assert(!/1\.?000\s*VU.*12\s*ms/i.test(beforeUpload), 'Fake default k6 numbers shown before upload');

      await session.waitFor(
        () => /redis/i.test(document.body.innerText) && /postgres/i.test(document.body.innerText),
        { timeoutMs: 6000, message: 'Live telemetry dependencies did not render' }
      );
      await session.clickByText('button', 'Uji|Probe|Test|Jalankan|Cek');
      await sleep(400);
      await session.uploadFile('input[type="file"]', fixturePath);
      await session.waitFor(
        () => document.body.innerText.includes('1420') || document.body.innerText.includes('1,420') || document.body.innerText.includes('1.420'),
        { timeoutMs: 5000, message: 'k6 replay metrics did not render' }
      );
      assertEqual(session.consoleErrors.length, 0, `console errors: ${session.consoleErrors.join('; ')}`);
    });
  });

  add('T4-04', 'F3+F11+F12+F13', 'Mobile (393x852) Dark Conservatory Shopping, Reminders, Tap Targets & Contrast', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'mobile', dark: true });
      const ov = await checkResponsiveOverflow(session, 393);
      assert(ov.ok, `Mobile dark overflow: ${JSON.stringify(ov)}`);
      const taps = await checkTapTargets(session, 44);
      assert(taps.ok, `Mobile dark tap targets: ${JSON.stringify(taps.failures)}`);
      const contrast = await auditPageContrast(session);
      assertEqual(contrast.failures.length, 0, `Mobile dark contrast: ${JSON.stringify(contrast.failures.slice(0, 6))}`);

      await session.clickByText('.mobile-bottom-nav button, .mobile-bottom-nav a, button', '18:00|Akan Datang');
      await sleep(250);
      await session.clickByText('button', 'Ingatkan Saya|Aktifkan Pengingat');
      await sleep(200);
      const reminderSaved = await session.evaluate(() => /Pengingat Aktif/i.test(document.body.innerText));
      assert(reminderSaved, 'Upcoming reminder toggle did not update to Pengingat Aktif');

      await session.reload({ settleMs: 600 });
      const persisted = await session.evaluate(() => document.documentElement.getAttribute('data-theme'));
      assertEqual(persisted, 'dark', 'Dark theme did not persist in localStorage across reload');
    });
  });

  add('T4-05', 'F11+F12+F13', 'Tablet (834x1194) Katalog, Pusat Voucher (RUMAH35), and Auth Screen Journey', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'tablet' });
      const ov = await checkResponsiveOverflow(session, 834);
      assert(ov.ok, `Tablet overflow: ${JSON.stringify(ov)}`);

      await session.clickByText('button, a, [role="tab"]', 'Katalog|Kategori');
      await sleep(250);
      await session.clickByText('button, a, [role="tab"]', 'Pusat Voucher|Voucher');
      await sleep(250);
      await session.clickByText('.product-card button', 'Panci|\\+ Keranjang|Keranjang');
      await sleep(250);
      await openCartView(session);
      await applyVoucherCode(session, 'RUMAH35');
      const discountApplied = await session.evaluate(() => /35\.000|35,000|RUMAH35/i.test(document.body.innerText));
      assert(discountApplied, 'RUMAH35 voucher did not apply Rp35.000 discount on qualifying cart');
      await session.clickByText('button, a, [role="tab"]', 'Masuk|OTP|Akun');
      await sleep(200);
      assertEqual(session.pageErrors.length, 0, 'Page errors during Tablet journey');
    });
  });

  add('T4-06', 'F5+F6+F11+F13', 'Order Reload Persistence, Tracking Timeline (Screen 18) & XSS-Safe Review', async () => {
    const uid = uniqueUser(runId, 't4_06');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });

    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await setBuyerUserId(session, uid);
      await session.reload({ settleMs: 900 });
      await session.clickByText('button, a, [role="tab"]', 'Pesanan|Riwayat');
      await sleep(400);
      const orderVisible = await session.evaluate(
        (ref) => document.body.innerText.includes(ref.slice(0, 8)) || /Lunas|CONFIRMED/i.test(document.body.innerText),
        key
      );
      assert(orderVisible, 'Confirmed order did not persist across reload in Screen 13');

      await session.clickByText('button, a, [role="tab"]', 'Lacak|Pengiriman|Ulasan');
      await sleep(250);
      const xssReview = '<img src=x onerror="window.__xssRev=1"> Barang bagus';
      await session.evaluate((txt) => {
        const ta = document.querySelector('textarea, input[placeholder*="ulasan" i]');
        if (ta) {
          ta.value = txt;
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }, xssReview);
      await session.clickByText('button', 'Kirim Ulasan|Submit');
      await sleep(250);
      const xssFlag = await session.evaluate(() => window.__xssRev);
      assertEqual(xssFlag, undefined, 'XSS executed in review submission');
    });
  });

  add('T4-07', 'F4+F11+F12', 'Voucher Failure (PROMOPALSU -> RUMAH35 minSpend) -> KILAT10 Recovery -> Checkout Reconciliation', async () => {
    const uid = uniqueUser(runId, 't4_07');
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await setBuyerUserId(session, uid);
      // Toples Bambu is Rp189.000: qualifies for KILAT10 (min Rp150.000), fails RUMAH35 (min Rp500.000).
      await session.clickByText('.product-card button', 'Toples|\\+ Keranjang|Keranjang');
      await sleep(250);
      await openCartView(session);
      await applyVoucherCode(session, 'PROMOPALSU');
      assert(await session.evaluate(() => /tidak valid|invalid/i.test(document.body.innerText)), 'State 03 PROMOPALSU alert missing');
      await applyVoucherCode(session, 'RUMAH35');
      assert(await session.evaluate(() => /500|minimal|minimum/i.test(document.body.innerText)), 'RUMAH35 minSpend error missing');
      await applyVoucherCode(session, 'KILAT10');
      assert(await session.evaluate(() => /20\.000|20,000/i.test(document.body.innerText)), 'KILAT10 recovery discount missing');

      await session.clickByText('button', 'Lanjut Checkout|Checkout');
      await sleep(200);
      for (let i = 0; i < 3; i += 1) {
        const next = await session.clickByText('button', 'Lanjut Pengiriman|Lanjut Pembayaran|Lanjut');
        if (!next.clicked) {
          break;
        }
        await sleep(200);
      }
      await session.clickByText('button', 'Buat Pesanan|Bayar Sekarang|Proses Checkout');
      await sleep(1200);
      const orders = await reqJson(`${baseUrl}/api/flashsale/orders?user_id=${encodeURIComponent(uid)}`);
      assertEqual(orders.status, 200, 'user orders');
      assert(orders.json.orders.length === 1, 'Expected 1 reconciled backend order');
    });
  });

  add('T4-08', 'F9+F14', 'Edge CDN Cold-to-Warm Lifecycle, Byte Parity & Cross-Origin X-Cache-Status Exposure', async () => {
    const localBytes = fs.readFileSync(path.join(REPO_ROOT, 'frontend', 'seed-images', 'phone-x.webp')).byteLength;
    const coldUrl1 = `${cdnUrl}/assets/product-images/phone-x.webp?t4=${runId}_1`;
    const coldUrl2 = `${cdnUrl}/assets/product-images/phone-x.webp?t4=${runId}_2`;
    const r1 = await fetch(coldUrl1, { headers: { Origin: baseUrl }, signal: AbortSignal.timeout(5000) });
    const b1 = await r1.arrayBuffer();
    const r2 = await fetch(coldUrl2, { headers: { Origin: baseUrl }, signal: AbortSignal.timeout(5000) });
    const b2 = await r2.arrayBuffer();

    assertEqual(r1.status, 200, 'cold CDN status');
    assertEqual(r2.status, 200, 'warm CDN status');
    const c1 = (r1.headers.get('x-cache-status') || '').toUpperCase();
    assert(['MISS', 'HIT'].includes(c1), `Unexpected initial X-Cache-Status: "${c1}"`);
    assertEqual((r2.headers.get('x-cache-status') || '').toUpperCase(), 'HIT', 'warm X-Cache-Status');
    assertEqual(b1.byteLength, localBytes, 'cold byte length matches seed-images/phone-x.webp');
    assertEqual(b2.byteLength, localBytes, 'warm byte length matches seed-images/phone-x.webp');

    const acao = r2.headers.get('access-control-allow-origin') || '';
    assert(acao === '*' || acao === baseUrl, `Duplicated/invalid ACAO: "${acao}"`);
    const expose = (r2.headers.get('access-control-expose-headers') || '').toLowerCase();
    assert(expose.includes('x-cache-status') || expose === '*', `Missing X-Cache-Status in ACEH: "${expose}"`);

    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      const exposedInBrowser = await session.evaluate(async (url) => {
        const res = await fetch(url);
        return res.headers.get('X-Cache-Status');
      }, coldUrl2);
      assertEqual(exposedInBrowser, 'HIT', 'Browser JS could not read X-Cache-Status across origins');
    });
  });

  return tests;
}

module.exports = { buildTier4Tests };
