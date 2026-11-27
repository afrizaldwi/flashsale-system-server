'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
if (!process.env.BRAVE_BIN && process.platform === 'win32') {
  const chromeWin = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  if (fs.existsSync(chromeWin)) process.env.BRAVE_BIN = chromeWin;
}
const { withBrowser } = require('../../tests/e2e/lib/cdp');
const { openStorefront, openMonitorPage } = require('../../tests/e2e/lib/ui');
const { sleep } = require('../../tests/e2e/lib/http');

const BASE_URL = process.env.TEDUH_BASE_URL || 'http://127.0.0.1:8080';
const OUT_DIR = path.resolve(process.env.SCREENSHOT_OUT_DIR || 'docs/multisite-redesign/reports/evidence');

async function capturePng(browser, filename, { fullPage = false } = {}) {
  const { data } = await browser.send('Page.captureScreenshot', {
    format: 'png',
    ...(fullPage ? { captureBeyondViewport: true } : {}),
  });
  const target = path.join(OUT_DIR, filename);
  fs.writeFileSync(target, Buffer.from(data, 'base64'));
  return target;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  await withBrowser(async (browser) => {
    // 1. Desktop Storefront with all MinIO/CDN WebP images loaded
    await openStorefront(browser, BASE_URL, { viewport: { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false, touch: false } });
    await browser.waitFor(() => {
      const imgs = [...document.querySelectorAll('.product-card img')];
      return imgs.length === 8 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    }, { timeoutMs: 10000, message: 'Catalog WebP images failed to finish loading' });
    // Select user 3 via dropdown or ensure logged in
    await browser.evaluate(async () => {
      const sel = document.querySelector('#user-id-input');
      if (sel && sel.options.length > 0) {
        const opt = [...sel.options].find((o) => String(o.value) === '3') || sel.options[0];
        if (opt) {
          sel.value = opt.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    });
    await sleep(600);

    // Add 2 distinct items (SKU 1 and SKU 3) to cart so sidebar is populated
    const added = await browser.evaluate(() => {
      const btns = [...document.querySelectorAll('.product-card button')].filter((b) =>
        /Keranjang|\+ Keranjang|Tambah/i.test(b.innerText || '') && !b.disabled
      );
      if (btns[0]) btns[0].click();
      if (btns[2]) btns[2].click();
      return btns.length;
    });
    assert(added >= 2, `Expected >=2 add-to-cart buttons, got ${added}`);
    await browser.waitFor(() => document.querySelectorAll('.toast-item').length === 0, {
      timeoutMs: 8000,
      intervalMs: 250,
    }).catch(() => {});
    await sleep(300);
    const cartCount = await browser.evaluate(() => Number(document.querySelector('#header-cart-count')?.textContent || 0));
    assert(cartCount >= 2, `Cart count expected >=2, got ${cartCount}`);
    await browser.evaluate(() => window.scrollTo(0, 140));
    await sleep(250);
    await capturePng(browser, 'ui_desktop_storefront.png');
    await browser.evaluate(() => window.scrollTo(0, 0));

    // 2. Open Checkout Modal
    await browser.evaluate(() => document.querySelector('#btn-checkout-cart').click());
    await browser.waitFor(() => Boolean(document.querySelector('#btn-submit-checkout')), {
      timeoutMs: 5000,
      message: 'Checkout modal (#btn-submit-checkout) did not open',
    });
    await sleep(300);
    await capturePng(browser, 'ui_checkout_modal.png');

    // Submit atomic checkout directly & await confirmed PostgreSQL invoice
    await browser.evaluate(() => {
      const cb = document.querySelector('[role="dialog"] input[type="checkbox"]');
      if (cb && !cb.checked) cb.click();
      document.querySelector('#btn-submit-checkout').click();
    });
    await browser.waitFor(() => Boolean(document.querySelector('#btn-print-invoice')), {
      timeoutMs: 8000,
      message: 'Confirmed order invoice view (#btn-print-invoice) did not render',
    });
    await sleep(400);

    // 3. Confirmed Invoice Receipt View
    await capturePng(browser, 'ui_invoice_receipt.png');
    await browser.evaluate(() => document.querySelector('#btn-close-modal')?.click());

    // 4. Mobile Responsive Storefront + Orders History
    await browser.setViewport('mobile');
    await browser.navigate(`${BASE_URL}/`, { settleMs: 650 });
    await browser.clickByText('#btn-skip-splash, .splash-overlay button', 'Lewati|Mulai Belanja|Jelajahi').catch(() => {});
    await browser.waitFor(() => document.querySelectorAll('#orders-list .order-card, .product-card').length > 0, { timeoutMs: 6000 });
    await sleep(400);
    const overflowOk = await browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    assert(overflowOk, 'Horizontal overflow detected on mobile viewport');
    await capturePng(browser, 'ui_mobile_storefront.png');

    // 5. Operational Cluster Monitor Dashboard (/monitor.html) using dark conservatory mode so hero title pops cleanly
    await openMonitorPage(browser, BASE_URL, { viewport: { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false, touch: false }, dark: true });
    await browser.waitFor(() => {
      const ws = document.querySelector('#writer-status')?.textContent || '';
      const ord = document.querySelector('#orders')?.textContent || '—';
      const rows = document.querySelectorAll('#products tr').length;
      return ws && ws !== 'Memuat' && ord !== '—' && rows === 8;
    }, { timeoutMs: 8000, message: 'Monitor page did not populate telemetry' });
    await sleep(400);
    await capturePng(browser, 'ui_monitor_dashboard.png');

    assert.deepEqual(browser.pageErrors, [], `Unexpected page errors: ${browser.pageErrors.join('; ')}`);
    assert.deepEqual(browser.httpFailures, [], `Unexpected HTTP 5xx failures: ${browser.httpFailures.join('; ')}`);
    console.log(JSON.stringify({
      ok: true,
      outDir: OUT_DIR,
      screenshots: [
        'ui_desktop_storefront.png',
        'ui_checkout_modal.png',
        'ui_invoice_receipt.png',
        'ui_mobile_storefront.png',
        'ui_monitor_dashboard.png',
      ],
    }, null, 2));
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
