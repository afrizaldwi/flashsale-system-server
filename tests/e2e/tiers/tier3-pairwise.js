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
  uuidv4,
} = require('../lib/http');
const { withBrowser } = require('../lib/cdp');
const {
  REPO_ROOT,
  auditPageContrast,
  checkResponsiveOverflow,
  checkTapTargets,
  runAuditSql,
  runPsql,
  runRedisCmd,
  scanAntislopCode,
} = require('../lib/checks');
const {
  applyVoucherCode,
  openCartView,
  openMonitorPage,
  openStorefront,
  setBuyerUserId,
} = require('../lib/ui');

function skipTest(reason) {
  const err = new Error(reason);
  err.isSkip = true;
  throw err;
}

function buildTier3Tests(ctx) {
  const { baseUrl, cdnUrl, runId, faultInjection } = ctx;
  const tests = [];
  const add = (id, feature, name, fn) => tests.push({ id, tier: 3, feature, name, fn });

  add('T3-01', 'F4+F8+F6+F12', 'API checkout -> worker -> payment -> UI Invoice print media (State 10)', async () => {
    const uid = uniqueUser(runId, 't3_01');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });
    assertEqual(payRes.status, 200, 'pay');

    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await setBuyerUserId(session, uid);
      await session.clickByText('button, a, [role="tab"]', 'Pesanan|Riwayat');
      await sleep(350);
      await session.clickByText('button, a', 'Invoice');
      await sleep(250);
      await session.setEmulatedMedia({ media: 'print' });
      await sleep(150);
      const printInfo = await session.evaluate((ref) => {
        const header = document.querySelector('header, nav');
        const text = document.body.innerText;
        return {
          navHidden: !header || getComputedStyle(header).display === 'none',
          hasLunas: /LUNAS/i.test(text),
          hasRef: text.includes(ref.slice(0, 8)),
        };
      }, key);
      await session.setEmulatedMedia({ media: '' });
      assert(printInfo.navHidden && printInfo.hasLunas, `Print invoice check failed: ${JSON.stringify(printInfo)}`);
    });
  });

  add('T3-02', 'F4+F8+F10', 'Checkout -> expiry -> sync-worker reclamation -> audit balanced -> user re-purchase', async () => {
    const uid = uniqueUser(runId, 't3_02');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 1, quantity: 1 });
    runPsql(`UPDATE orders SET expires_at = NOW() - INTERVAL '5 seconds' WHERE idempotency_key = '${key}'::uuid;`);
    const exp = await pollOrderUntil(baseUrl, key, ['EXPIRED'], { timeoutMs: 36000, intervalMs: 1000 });
    assertEqual(exp.json?.status, 'EXPIRED', 'expired');

    const audit = runAuditSql(REPO_ROOT);
    assertEqual(audit.allBalanced, true, 'audit unbalanced after expiry');

    const again = await checkout(baseUrl, { userId: uid, productId: 1, quantity: 1 });
    assertEqual(again.res.status, 202, `Expected 202 re-purchase after reclamation, got ${again.res.status}`);
  });

  add('T3-03', 'F4+F5+F11', 'Cart + KILAT10 voucher + UI checkout prevents duplicate orders on double-click', async () => {
    const uid = uniqueUser(runId, 't3_03');
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await setBuyerUserId(session, uid);
      await session.clickByText('.product-card button', 'Headset|\\+ Keranjang|Keranjang');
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
      // Rapidly click submit twice to verify client-side lock / Idempotency-Key deduplication.
      await session.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) =>
          /Buat Pesanan|Bayar Sekarang|Proses Checkout/i.test(b.innerText)
        );
        if (btn) {
          btn.click();
          btn.click();
        }
      });
      await sleep(1500);
      const hist = await reqJson(`${baseUrl}/api/flashsale/orders?user_id=${encodeURIComponent(uid)}`);
      assertEqual(hist.status, 200, `history (${hist.text})`);
      assert(hist.json.orders.length === 1, `Expected 1 order after double click, got ${hist.json.orders.length}`);
    });
  });

  add('T3-04', 'F9+F14', '/monitor.html cross-origin fetch to :8081 reads non-null X-Cache-Status', async () => {
    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      const corsProbe = await session.evaluate(async (cdn) => {
        const res = await fetch(`${cdn}/assets/product-images/phone-x.webp`);
        return {
          status: res.status,
          cacheStatus: res.headers.get('X-Cache-Status'),
        };
      }, cdnUrl);
      assertEqual(corsProbe.status, 200, 'CDN fetch from :8080 origin');
      assert(
        corsProbe.cacheStatus === 'HIT' || corsProbe.cacheStatus === 'MISS',
        `Expected exposed X-Cache-Status HIT/MISS, got ${JSON.stringify(corsProbe.cacheStatus)}`
      );
    });
  });

  add('T3-05', 'F7+F4+F14', 'Live checkout+pay increments /api/monitor/summary and /monitor.html counters', async () => {
    const before = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(before.status, 200, `before summary (${before.text})`);

    const uid = uniqueUser(runId, 't3_05');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });
    assertEqual(payRes.status, 200, 'pay');

    const after = await reqJson(`${baseUrl}/api/monitor/summary`);
    assert(after.json.orders.confirmed >= before.json.orders.confirmed + 1, 'confirmed did not increment');

    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      await session.waitFor(
        (expectedConfirmed) => document.body.innerText.includes(String(expectedConfirmed)),
        { timeoutMs: 6000, message: '/monitor.html did not display live confirmed count' },
        after.json.orders.confirmed
      );
    });
  });

  add('T3-06', 'F12+F13+F11', 'Dark Conservatory + Mobile (393x852) + Modal Focus Trap & Tap Targets', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'mobile', dark: true });
      const ov = await checkResponsiveOverflow(session, 393);
      assert(ov.ok, `Mobile dark overflow: ${JSON.stringify(ov)}`);
      const taps = await checkTapTargets(session, 44);
      assert(taps.ok, `Mobile dark tap targets: ${JSON.stringify(taps.failures)}`);
      const contrast = await auditPageContrast(session);
      assertEqual(contrast.failures.length, 0, `Mobile dark contrast: ${JSON.stringify(contrast.failures.slice(0, 6))}`);

      await session.clickByText('.product-card button, .card-title-btn', 'Detail|Lihat|Phone|Headset');
      await sleep(250);
      const modalOpen = await session.evaluate(() => Boolean(document.querySelector('[role="dialog"][aria-modal="true"]:not(.hidden)')));
      if (modalOpen) {
        await session.pressKey('Tab', 'Tab', 9);
        const trapped = await session.evaluate(() => {
          const dlg = document.querySelector('[role="dialog"][aria-modal="true"]:not(.hidden)');
          return dlg ? dlg.contains(document.activeElement) : false;
        });
        assert(trapped, 'Focus escaped mobile dark modal');
        await session.pressKey('Escape', 'Escape', 27);
        await sleep(200);
      }
    });
  });

  add('T3-07', 'F1+F3+F11', 'Server time offset overrides skewed client Date.now() for countdown accuracy', async () => {
    await withBrowser(async (session) => {
      // Skew client Date.now() by +3 hours before loading storefront to prove /api/time drives countdown.
      await session.send('Page.addScriptToEvaluateOnNewDocument', {
        source: 'const __realNow = Date.now; Date.now = () => __realNow() + 3 * 3600 * 1000;',
      });
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const countdownText = await session.evaluate(() => {
        const h = document.querySelector('#cd-hours')?.innerText;
        const m = document.querySelector('#cd-minutes')?.innerText;
        const s = document.querySelector('#cd-seconds')?.innerText;
        return h !== undefined ? `${h}:${m}:${s}` : '';
      });
      assert(countdownText && countdownText !== '00:00:00', `Countdown collapsed under skewed client clock: "${countdownText}"`);
    });
  });

  add('T3-08', 'F2+F4+F7', 'Reconciling pause gate synchronizes /api/health, /api/monitor/summary, and 503 checkout [fault-injection]', async () => {
    if (!faultInjection) {
      skipTest('Requires --fault-injection (global system:flashsale:reconciling mutation)');
    }
    try {
      runRedisCmd('SET', 'system:flashsale:reconciling', '1', 'EX', '8');
      const [h, m, co] = await Promise.all([
        reqJson(`${baseUrl}/api/health`),
        reqJson(`${baseUrl}/api/monitor/summary`),
        checkout(baseUrl, { userId: uniqueUser(runId, 't3_08'), productId: 3, quantity: 1 }),
      ]);
      assertEqual(h.json?.reconciling, true, 'health reconciling');
      assertEqual(m.json?.reconciling, true, 'monitor summary reconciling');
      assertEqual(co.res.status, 503, 'checkout 503');
      assertEqual(co.res.json?.error, 'RECONCILING_PAUSE', 'checkout error');
    } finally {
      runRedisCmd('DEL', 'system:flashsale:reconciling');
    }
  });

  add('T3-09', 'F3+F9+F11', 'Every storefront product image loads from :8081 Edge CDN with naturalWidth > 0', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const imgs = await session.evaluate(() =>
        [...document.querySelectorAll('.product-card img, img[src*="8081"]')].map((img) => ({
          src: img.src,
          complete: img.complete,
          naturalWidth: img.naturalWidth,
        }))
      );
      assert(imgs.length >= 8, `Expected >= 8 CDN product images, got ${imgs.length}`);
      for (const img of imgs) {
        assert(img.src.includes(':8081/assets/'), `Image not routed via Edge CDN :8081: ${img.src}`);
        assert(img.complete && img.naturalWidth > 0, `Broken image ${img.src}`);
      }
    });
  });

  add('T3-10', 'F5+F6+F11', 'Hard reload preserves user orders in Screen 13 via ?user_id= and allows UI payment', async () => {
    const uid = uniqueUser(runId, 't3_10');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await setBuyerUserId(session, uid);
      await session.reload({ settleMs: 900 });
      await session.clickByText('button, a, [role="tab"]', 'Pesanan|Riwayat');
      await sleep(500);
      const foundBeforePay = await session.evaluate(
        (ref) => document.body.innerText.includes(ref.slice(0, 8)) || /Menunggu/i.test(document.body.innerText),
        key
      );
      assert(foundBeforePay, 'Persisted PENDING_PAYMENT order not displayed in Screen 13 after reload');

      const clickedPay = await session.clickByText('button', 'Bayar Sekarang|Bayar');
      if (clickedPay.clicked) {
        await sleep(300);
        await session.clickByText('button', 'Simulasikan Pembayaran Berhasil|Bayar');
        await sleep(500);
        const poll = await reqJson(`${baseUrl}/api/flashsale/orders/${key}`);
        assertEqual(poll.json?.status, 'CONFIRMED', 'Order did not transition to CONFIRMED from Screen 13');
      }
    });
  });

  add('T3-11', 'F4+F6+F8', 'Expired order blocks POST /pay with 409 ORDER_EXPIRED and remains balanced after sweep', async () => {
    const uid = uniqueUser(runId, 't3_11');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    runPsql(`UPDATE orders SET expires_at = NOW() - INTERVAL '5 seconds' WHERE idempotency_key = '${key}'::uuid;`);
    const payRes = await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });
    assertEqual(payRes.status, 409, `pay expired status (${payRes.text})`);
    assertEqual(payRes.json?.error, 'ORDER_EXPIRED', 'ORDER_EXPIRED');
    await pollOrderUntil(baseUrl, key, ['EXPIRED'], { timeoutMs: 36000, intervalMs: 1000 });
    const audit = runAuditSql(REPO_ROOT);
    assertEqual(audit.allBalanced, true, 'audit unbalanced');
  });

  add('T3-12', 'F11+F12+F13', 'State 03 invalid voucher + KILAT10 recovery passes Dark Conservatory contrast', async () => {
    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop', dark: true });
      await session.clickByText('.product-card button', 'Headset|\\+ Keranjang|Keranjang');
      await sleep(200);
      await openCartView(session);
      await applyVoucherCode(session, 'SALAH99');
      const contrast = await auditPageContrast(session);
      assertEqual(contrast.failures.length, 0, `Dark State 03 contrast failures: ${JSON.stringify(contrast.failures.slice(0, 6))}`);

      await applyVoucherCode(session, 'KILAT10');
      const recovered = await session.evaluate(() => /20\.000|20,000|KILAT10/i.test(document.body.innerText));
      assert(recovered, 'KILAT10 discount not applied after State 03 recovery');
    });
  });

  add('T3-13', 'F14+F2+F13', '/monitor.html supports keyboard Tab navigation and live k6 replay without errors', async () => {
    const fixturePath = path.join(REPO_ROOT, 'tests', 'e2e', 'fixtures', 'sample-k6-summary.json');
    await withBrowser(async (session) => {
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      await session.pressKey('Tab', 'Tab', 9);
      const focusMoved = await session.evaluate(() => document.activeElement !== document.body);
      assert(focusMoved, 'Tab did not move focus inside /monitor.html');
      await session.uploadFile('input[type="file"]', fixturePath);
      await sleep(400);
      assertEqual(session.pageErrors.length, 0, 'Page errors during /monitor.html keyboard/upload flow');
    });
  });

  add('T3-14', 'F10+F4+F5', '10 concurrent buyers persist cleanly to PG with audit.sql balanced', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        checkout(baseUrl, {
          userId: uniqueUser(runId, `t3_14_${idx}`),
          productId: 3,
          quantity: 1,
        })
      )
    );
    for (const r of results) {
      assertEqual(r.res.status, 202, `concurrent checkout (${r.res.text})`);
    }
    await Promise.all(
      results.map((r) => pollOrderUntil(baseUrl, r.key, ['PENDING_PAYMENT', 'CONFIRMED'], { timeoutMs: 10000 }))
    );
    const audit = runAuditSql(REPO_ROOT);
    assertEqual(audit.allBalanced, true, `audit unbalanced: ${JSON.stringify(audit.productBalances)}`);
  });

  add('T3-15', 'F11+F12+F9', 'Offline /api/products failure (State 07) recovers cleanly to live catalog + CDN images', async () => {
    await withBrowser(async (session) => {
      await session.interceptRequests([{ urlPattern: '*/api/products*' }], async (params, cdp) => {
        await cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'Failed' }).catch(() => {});
      });
      await session.navigate(`${baseUrl}/`, { settleMs: 700 });
      const offline = await session.evaluate(() => /Offline|Koneksi|Tidak Stabil|Coba Lagi/i.test(document.body.innerText));
      assert(offline, 'State 07 offline state missing');
      await session.clearInterceptions();
      await session.clickByText('button', 'Coba Lagi|Muat Ulang|Retry');
      await session.waitFor(() => document.querySelectorAll('.product-card img').length >= 8, {
        timeoutMs: 6000,
        message: 'Catalog did not recover after restoring network',
      });
    });
  });

  add('T3-16', 'F15+F14+F11', 'Both storefront and /monitor.html pass antislop-code and zero em-dash UI copy', async () => {
    const scan = scanAntislopCode(REPO_ROOT, { includeE2E: true });
    const uiViolations = scan.violations.filter((v) => v.file.startsWith('frontend/'));
    assertEqual(uiViolations.length, 0, `frontend antislop-code violations: ${JSON.stringify(uiViolations.slice(0, 6))}`);

    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      const homeEm = await session.evaluate(() => (document.body.innerText.match(/\u2014/g) || []).length);
      assertEqual(homeEm, 0, 'Em-dash in storefront UI');
      await openMonitorPage(session, baseUrl, { viewport: 'desktop' });
      const monEm = await session.evaluate(() => (document.body.innerText.match(/\u2014/g) || []).length);
      assertEqual(monEm, 0, 'Em-dash in /monitor.html UI');
    });
  });

  add('T3-17', 'F11+F5+F6', 'Payment success -> Screen 18 Tracking & Review -> Screen 13 Order History', async () => {
    const uid = uniqueUser(runId, 't3_17');
    const { key } = await checkoutAndWaitPending(baseUrl, { userId: uid, productId: 3, quantity: 1 });
    await reqJson(`${baseUrl}/api/flashsale/orders/${key}/pay`, { method: 'POST' });

    await withBrowser(async (session) => {
      await openStorefront(session, baseUrl, { viewport: 'desktop' });
      await setBuyerUserId(session, uid);
      await session.clickByText('button, a, [role="tab"]', 'Lacak|Ulasan|Pengiriman');
      await sleep(300);
      const trackOk = await session.evaluate(() => /Resi|Dikemas|Dikirim|Pengiriman/i.test(document.body.innerText));
      assert(trackOk, 'Screen 18 Tracking timeline missing');

      const reviewInputOk = await session.evaluate(() => {
        const ta = document.querySelector('textarea, input[placeholder*="ulasan" i]');
        if (!ta) {
          return false;
        }
        ta.value = 'Pengiriman cepat dan suara jernih';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      });
      if (reviewInputOk) {
        await session.clickByText('button', 'Kirim Ulasan|Submit');
        await sleep(250);
      }
      await session.clickByText('button, a, [role="tab"]', 'Pesanan|Riwayat');
      await sleep(350);
      const hasConfirmed = await session.evaluate(() => /Lunas|CONFIRMED/i.test(document.body.innerText));
      assert(hasConfirmed, 'Confirmed order missing in Screen 13');
    });
  });

  add('T3-18', 'F7+F10+F8', '/api/monitor/summary counters match direct PostgreSQL audit queries', async () => {
    const summaryRes = await reqJson(`${baseUrl}/api/monitor/summary`);
    assertEqual(summaryRes.status, 200, `summary (${summaryRes.text})`);
    const audit = runAuditSql(REPO_ROOT);
    const pgCountsRaw = runPsql(
      `SELECT COUNT(*)::int,
        COUNT(*) FILTER (WHERE status = 'PENDING_PAYMENT')::int,
        COUNT(*) FILTER (WHERE status = 'CONFIRMED')::int,
        COUNT(*) FILTER (WHERE status = 'EXPIRED')::int,
        COUNT(*) FILTER (WHERE status = 'FAILED')::int
       FROM orders;`
    );
    const [total, pending, confirmed, expired, failed] = pgCountsRaw.split('|').map(Number);
    const s = summaryRes.json;
    assertEqual(s.audit.negative_stock_count, audit.negativeStockRows.length, 'negative_stock_count');
    assertEqual(s.audit.duplicate_idem_count, audit.duplicateIdemRows.length, 'duplicate_idem_count');
    assertEqual(s.audit.all_balanced, audit.allBalanced, 'all_balanced');
    assert(Math.abs(s.orders.total - total) <= 2, `orders.total mismatch (${s.orders.total} vs ${total})`);
    assert(Math.abs(s.orders.confirmed - confirmed) <= 2, `confirmed mismatch (${s.orders.confirmed} vs ${confirmed})`);
    assert(Math.abs(s.orders.expired - expired) <= 2, `expired mismatch (${s.orders.expired} vs ${expired})`);
    assert(Math.abs(s.orders.failed - failed) <= 2, `failed mismatch (${s.orders.failed} vs ${failed})`);
    assert(Math.abs(s.orders.pending_payment - pending) <= 2, `pending mismatch (${s.orders.pending_payment} vs ${pending})`);
  });

  return tests;
}

module.exports = { buildTier3Tests };
