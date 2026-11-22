'use strict';

const { assert, sleep } = require('./http');

async function openStorefront(session, baseUrl, { viewport = 'desktop', dark = false } = {}) {
  await session.setViewport(viewport);
  const nav = await session.navigate(`${baseUrl}/`, { settleMs: 600 });
  assert(nav.status === 200 || nav.status === 304, `Expected 200 on ${baseUrl}/, got ${nav.status}`);

  // Dismiss timed splash overlay (Screen 01) if still active.
  await session.clickByText('#btn-skip-splash, .splash-overlay button', 'Lewati|Mulai Belanja|Jelajahi').catch(() => {});
  await session
    .waitFor(
      () => {
        const sp = document.querySelector('.splash-overlay');
        return !sp || sp.classList.contains('hidden') || getComputedStyle(sp).display === 'none';
      },
      { timeoutMs: 3000, intervalMs: 120, message: 'Splash overlay did not dismiss' }
    )
    .catch(() => {});

  await session
    .waitFor(
      () => document.querySelectorAll('.product-card, #product-grid .empty-state-card').length > 0,
      { timeoutMs: 4000, intervalMs: 100, message: 'Catalog cards did not finish initial render' }
    )
    .catch(() => {});

  if (dark) {
    await ensureTheme(session, 'dark');
  } else {
    await ensureTheme(session, 'light');
  }
  return nav;
}

async function getTheme(session) {
  return session.evaluate(() => document.documentElement.getAttribute('data-theme') || 'light');
}

async function ensureTheme(session, desiredTheme) {
  const current = await getTheme(session);
  if (current === desiredTheme) {
    return current;
  }
  const clicked = await session.clickByText(
    'button, [role="switch"], [role="button"]',
    'Mode Malam|Mode Terang|Dark|Light|Tema|Conservatory|Botanical'
  );
  if (clicked.clicked) {
    await sleep(200);
  }
  const after = await getTheme(session);
  if (after !== desiredTheme) {
    const toggledByAria = await session.evaluate(() => {
      const btn = [...document.querySelectorAll('button, [role="switch"]')].find((el) =>
        /theme|tema|dark|light|mode/i.test(
          `${el.id} ${el.className} ${el.getAttribute('aria-label') || ''} ${el.innerText || ''}`
        )
      );
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    });
    if (toggledByAria) {
      await sleep(200);
    }
  }
  return getTheme(session);
}

async function setBuyerUserId(session, userId) {
  const filledDirect = await session.evaluate((uid) => {
    const input = [...document.querySelectorAll('input')].find((el) => {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') {
        return false;
      }
      const meta = `${el.id} ${el.name} ${el.placeholder} ${el.getAttribute('aria-label') || ''}`;
      return /user.?id|akun|pengguna/i.test(meta);
    });
    if (!input) {
      return false;
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) {
      setter.call(input, uid);
    } else {
      input.value = uid;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, userId);

  if (filledDirect) {
    return true;
  }

  await session.clickByText('button, a, [role="tab"]', 'Akun|Masuk|Pengaturan|Ganti Akun');
  await sleep(250);
  return session.evaluate((uid) => {
    const input = [...document.querySelectorAll('input')].find((el) => {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') {
        return false;
      }
      const meta = `${el.id} ${el.name} ${el.placeholder} ${el.getAttribute('aria-label') || ''}`;
      return /user|akun|telepon|email|hp/i.test(meta);
    });
    if (!input) {
      return false;
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) {
      setter.call(input, uid);
    } else {
      input.value = uid;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, userId);
}

async function openCartView(session) {
  const res = await session.clickByText('a[href="#cart-sidebar"], .mob-nav-item, button', 'Keranjang|Cart');
  await sleep(250);
  return res.clicked;
}

async function openPdpForProduct(session, productRegex) {
  const opened = await session.evaluate((pat) => {
    const re = new RegExp(pat, 'i');
    const titleButtons = [...document.querySelectorAll('.card-title-btn, .product-card h3 button, .product-card a')];
    const match = titleButtons.find((el) => {
      const st = getComputedStyle(el);
      return st.display !== 'none' && re.test((el.innerText || el.textContent || '').trim());
    });
    if (match) {
      match.scrollIntoView({ block: 'center' });
      match.click();
      return true;
    }
    const fallbackCard = [...document.querySelectorAll('.product-card')].find((c) => re.test(c.innerText || ''));
    const btn = fallbackCard?.querySelector('.card-title-btn, img');
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  }, productRegex);
  await sleep(300);
  return opened;
}

async function applyVoucherCode(session, code) {
  const applied = await session.evaluate((val) => {
    const input = [...document.querySelectorAll('input')].find((el) => {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') {
        return false;
      }
      const meta = `${el.id} ${el.name} ${el.placeholder} ${el.getAttribute('aria-label') || ''}`;
      return /voucher|promo|kode/i.test(meta);
    });
    if (!input) {
      return { ok: false, reason: 'Voucher input field not found' };
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) {
      setter.call(input, val);
    } else {
      input.value = val;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));

    const rowBtn = input.parentElement?.querySelector('button');
    if (rowBtn && !rowBtn.disabled) {
      rowBtn.click();
      return { ok: true };
    }
    return { ok: false, reason: 'Apply voucher button not found next to input' };
  }, code);
  if (!applied.ok) {
    const fallback = await session.clickByText('button', 'Terapkan|Pakai|Gunakan|Apply|Terpasang');
    assert(fallback.clicked, applied.reason || 'Apply voucher button not found');
  }
  await sleep(250);
}

async function completeCheckoutStepsAndPay(session) {
  const startCheckout = await session.clickByText('button', 'Checkout Sekarang|Lanjut Checkout|Checkout');
  assert(startCheckout.clicked, 'Checkout CTA missing');
  await sleep(300);

  for (let i = 0; i < 3; i += 1) {
    const next = await session.clickByText('[role="dialog"] button', 'Lanjut ke Pengiriman|Lanjut ke Pembayaran|Lanjut Pengiriman|Lanjut Pembayaran');
    if (!next.clicked) {
      break;
    }
    await sleep(250);
  }

  const submitBtn = await session.clickByText(
    '[role="dialog"] button',
    'Bayar Sekarang|Buat Pesanan|Konfirmasi Pesanan|Proses Checkout'
  );
  assert(submitBtn.clicked, 'Final checkout submit button missing in checkout dialog');

  await session.waitFor(
    () => /Simulasikan Pembayaran Berhasil|QRIS|Menunggu Pembayaran/i.test(document.body.innerText),
    { timeoutMs: 8000, message: 'Checkout did not reach Payment (Screen 10)' }
  );

  const simPay = await session.clickByText('[role="dialog"] button, button', 'Simulasikan Pembayaran Berhasil');
  assert(simPay.clicked, 'Simulasikan Pembayaran Berhasil button missing');

  await session.waitFor(
    () => /Berhasil|Lunas|LUNAS|Invoice/i.test(document.body.innerText),
    { timeoutMs: 6000, message: 'Payment confirmation (Screen 11/12) not reached' }
  );
}

async function openMonitorPage(session, baseUrl, { viewport = 'desktop', dark = false } = {}) {
  await session.setViewport(viewport);
  const nav = await session.navigate(`${baseUrl}/monitor.html`, { settleMs: 650 });
  assert(nav.status === 200 || nav.status === 304, `Expected 200 on ${baseUrl}/monitor.html, got ${nav.status}`);

  const meta = await session.evaluate(() => ({
    title: document.title,
    h1: document.querySelector('h1')?.innerText?.trim() || '',
    bodyText: (document.body.innerText || '').trim(),
  }));

  const isStorefrontFallback =
    /Flash Sale Kurasi Rumah & Gaya Hidup/i.test(meta.title) ||
    /Rumah Tenang, Gaya Hidup Nyaman/i.test(meta.h1);

  assert(
    !isStorefrontFallback,
    `/monitor.html is falling back to storefront index.html (title="${meta.title}", h1="${meta.h1}")`
  );

  if (dark) {
    await ensureTheme(session, 'dark');
  }
  return { nav, meta };
}

module.exports = {
  openStorefront,
  getTheme,
  ensureTheme,
  setBuyerUserId,
  openCartView,
  openPdpForProduct,
  applyVoucherCode,
  completeCheckoutStepsAndPay,
  openMonitorPage,
};
