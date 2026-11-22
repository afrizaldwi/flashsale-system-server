const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { launchBrowser } = require('./lib/cdp');
const { openStorefront } = require('./lib/ui');

const { startBrowserFixture } = require('./lib/browser-fixture');
const mock = process.env.MOCK_BROWSER_FIXTURE === 'yes';
const directBackend = process.env.BROWSER_BACKEND_FIXTURE === 'yes';
const capture = async (browser, path) => {
  const { data } = await browser.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path, Buffer.from(data, 'base64'));
};

async function verifyCartLayout(browser, targetDir) {
  for (const width of [320, 390, 834]) {
    await browser.setViewport({ width, height: 800, mobile: true, touch: true });
    await browser.evaluate(() => document.querySelector('#header-cart-btn').click());
    await browser.waitFor(() => document.querySelectorAll('.drawer-open [data-rec-add]').length === 3);
    const empty = await browser.evaluate(() => {
      const sidebar = document.querySelector('#cart-sidebar');
      const list = document.querySelector('#cart-items-list');
      const bounds = list.getBoundingClientRect();
      return {
        documentFits: document.documentElement.scrollWidth <= window.innerWidth + 1,
        drawerFits: sidebar.scrollWidth <= sidebar.clientWidth + 1,
        listFits: list.scrollWidth <= list.clientWidth + 1,
        recommendationButtonsFit: [...list.querySelectorAll('[data-rec-add]')].every((button) => {
          const rect = button.getBoundingClientRect();
          return rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
        }),
      };
    });
    assert.deepEqual(empty, { documentFits: true, drawerFits: true, listFits: true, recommendationButtonsFit: true },
      'Empty cart and recommendations must fit at ' + width + 'px');
    const lastRecommendationReachable = await browser.evaluate(() => {
      const list = document.querySelector('#cart-items-list');
      list.scrollTop = list.scrollHeight;
      const bounds = list.getBoundingClientRect();
      const last = [...list.querySelectorAll('[data-rec-add]')].at(-1).getBoundingClientRect();
      const reachable = last.top >= bounds.top - 1 && last.bottom <= bounds.bottom + 1;
      list.scrollTop = 0;
      return reachable;
    });
    assert(lastRecommendationReachable, 'The last recommendation must be reachable at ' + width + 'px');
    await capture(browser, targetDir + '/cart-empty-' + width + '.png');
    await browser.evaluate(() => document.querySelector('[data-rec-add]').click());
    await browser.waitFor(() => !!document.querySelector('.cart-item .qty-stepper'));
    const populated = await browser.evaluate(() => {
      const list = document.querySelector('#cart-items-list');
      const row = list.querySelector('.cart-item');
      const bounds = row.getBoundingClientRect();
      return list.scrollWidth <= list.clientWidth + 1 &&
        [...row.querySelectorAll('.qty-stepper, .btn-qty-delete, .cart-item-price')].every((control) => {
          const rect = control.getBoundingClientRect();
          return rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
        });
    });
    assert(populated, 'Cart row and controls must fit at ' + width + 'px');
    await capture(browser, targetDir + '/cart-populated-' + width + '.png');
    await browser.evaluate(() => {
      document.querySelector('.cart-item .btn-qty-delete').click();
      document.querySelector('#btn-close-cart-drawer').click();
    });
  }
  await browser.setViewport('desktop');
}

test('TEDUH browser catalog, atomic cart, demo address, invoice and mobile', {
  skip: (!mock && !process.env.FIXTURE_URL) || !process.env.BRAVE_BIN, timeout: 60000,
}, async () => {
  const fixture = mock || directBackend ? await startBrowserFixture(directBackend ? process.env.FIXTURE_URL : undefined) : null;
  const base = fixture?.base || process.env.FIXTURE_URL;
  if (mock) console.log('Browser verification with a synthetic HTTP contract fixture.');
  if (directBackend) console.log('Browser HTML served by the local test harness, API and assets forwarded to the live backend.');
  const browser = await launchBrowser().catch(async (error) => { await fixture?.close(); throw error; });
  const targetDir = process.env.BROWSER_EVIDENCE_DIR || 'results/p1';
  const auth = await fetch(base+'/api/session/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user_id:3})});
  const cookie = auth.headers.get('set-cookie')?.split(';')[0];
  const history = async () => (await fetch(base + '/api/flashsale/orders?user_id=3',{headers:{cookie}})).json();
  const before = (await history()).length;
  try {
    await openStorefront(browser, base);
    await browser.waitFor(() => document.querySelectorAll('#user-id-input option').length === 4);
    await browser.waitFor(() => [...document.querySelectorAll('.product-card img')]
      .filter((img) => img.complete && img.naturalWidth > 0 && img.src.includes('/assets/')).length === 8);
    await fs.mkdir(targetDir, { recursive: true });
    await verifyCartLayout(browser, targetDir);
    if (process.env.CHECKOUT_WIDTH) await browser.setViewport({width:Number(process.env.CHECKOUT_WIDTH),height:850,mobile:true,touch:true});
    await capture(browser, targetDir + '/desktop.png');
    await browser.evaluate(() => {
      const user = document.querySelector('#user-id-input');
      user.value = '3';
      user.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await browser.waitFor(() => window.TeduhApp.state.user.userId === '3');
    await browser.evaluate(() => {
      for (const card of [...document.querySelectorAll('.product-card')].slice(0, 2)) {
        [...card.querySelectorAll('button')].find((btn) => btn.textContent.includes('+ Keranjang')).click();
      }
      document.querySelector('#header-cart-btn').click();
      document.querySelector('#btn-checkout-cart').click();
    });
    await browser.waitFor(() => !!document.querySelector('#btn-submit-checkout'));
    assert.equal(await browser.evaluate(() => document.querySelectorAll('#modal-body .order-card').length), 2);
    assert.match(await browser.evaluate(() => document.querySelector('#modal-body').textContent), /Jl\. Daun Demo/);
    assert.equal(await browser.evaluate(() => document.querySelectorAll('[name=checkout-pay]').length), 3);
    let lost = false;
    await browser.interceptRequests([{ urlPattern: '*/api/flashsale/checkout', requestStage: 'Response' }], (event, session) => {
      if (!lost && event.responseStatusCode === (process.env.QUEUE_BROWSER_FIXTURE === 'yes' ? 202 : 201)) {
        lost = true;
        return session.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'ConnectionClosed' });
      }
      return session.send('Fetch.continueResponse', { requestId: event.requestId });
    });
    await browser.evaluate(() => {document.querySelector('#confirm-address').click();document.querySelector('#btn-submit-checkout').click();});
    await browser.waitFor(() => document.querySelector('#checkout-error')?.textContent);
    assert.equal(lost, true, 'the first successful checkout response was deliberately dropped');
    await browser.clearInterceptions();
    await browser.evaluate(() => {
      document.querySelector('#btn-close-modal').click();
      document.querySelector('#retry-pending-checkout').click();
    });
    await browser.waitFor(() => !!document.querySelector('#btn-print-invoice'));
    assert.equal(await browser.evaluate(() => document.querySelectorAll('.invoice-printable .order-card').length), 2);
    assert.equal((await history()).length, before + 1);
    await capture(browser, targetDir + '/invoice.png');
    await browser.setViewport('mobile');
    await browser.navigate(base + '/');
    await browser.waitFor(() => document.querySelector('#orders-list .order-card'));
    assert.equal(await browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    await capture(browser, targetDir + '/mobile.png');
    assert.deepEqual(browser.pageErrors, []);
    assert.equal(await browser.evaluate(async () => (await (await fetch('/api/session/me')).json()).id),3);
    await browser.setViewport('desktop');
    await browser.navigate(base + '/monitor.html');
    await browser.waitFor(() => document.querySelector('#writer-status')?.textContent === 'Checkout siap');
    await capture(browser, targetDir + '/monitor.png');
    assert.deepEqual(browser.pageErrors, []);
  } finally {
    try { await browser.close(); } finally { await fixture?.close(); }
  }
});
