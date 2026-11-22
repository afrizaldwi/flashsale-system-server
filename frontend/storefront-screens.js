'use strict';

(function (global) {
  const App = global.TeduhApp;
  const state = App.state;
  const u = App.utils;

  function initSplash() {
    const splash = document.getElementById('splash-overlay');
    const skipBtn = document.getElementById('btn-skip-splash');
    if (!splash) return;

    let dismissed = false;
    function dismissSplash() {
      if (dismissed) return;
      dismissed = true;
      splash.classList.add('splash-leaving');
      setTimeout(function () {
        splash.classList.add('hidden');
      }, 280);
    }

    if (skipBtn) skipBtn.addEventListener('click', dismissSplash);

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const seen = sessionStorage.getItem('teduh_splash_seen') === '1';
    if (reducedMotion || seen) {
      splash.classList.add('hidden');
      return;
    }

    sessionStorage.setItem('teduh_splash_seen', '1');
    setTimeout(dismissSplash, 800);
  }

  function renderSearchDirectoryView() {
    const container = document.getElementById('view-search');
    if (!container) return;
    const counts = u.getCategory9Counts();
    const popularTerms = ['Panci Keramik', 'Lampu Solar', 'Selimut Daun', 'Bantal Linen', 'Toples Bambu', 'Headset', 'Phone', 'Laptop'];

    container.innerHTML =
      '<div class="spa-view-header">' +
      '<div><h2 id="search-view-heading" class="section-title">Pencarian &amp; 9 Kategori Kurasi (' + state.products.length + ' Produk)</h2>' +
      '<p class="section-subtitle">Jelajahi direktori kategori TEDUH yang dipetakan langsung ke katalog PostgreSQL aktif.</p></div>' +
      '<button type="button" class="btn btn-soft" data-back-home="1">Kembali ke Beranda</button>' +
      '</div>' +
      '<div class="pdp-box">' +
      '<label for="dir-search-input" class="field-label">Cari Produk atau SKU</label>' +
      '<div class="voucher-input-row">' +
      '<input id="dir-search-input" type="search" class="form-input" placeholder="Ketik nama produk atau SKU..." value="' + u.escapeHtml(state.searchQuery) + '" />' +
      '<button type="button" id="btn-dir-open-filter" class="btn btn-soft">Filter Lanjut</button>' +
      '</div>' +
      '<div class="category-pills" style="margin-top:6px;">' +
      popularTerms.map(function (term) {
        return '<button type="button" class="cat-pill" data-pop-term="' + u.escapeHtml(term) + '">' + u.escapeHtml(term) + '</button>';
      }).join('') +
      '</div>' +
      '</div>' +
      '<div class="category-directory-grid">' +
      App.CATEGORIES_9.map(function (cat) {
        const cnt = counts[cat.key] || 0;
        return '<button type="button" class="category-dir-card" data-dir-cat="' + u.escapeHtml(cat.key) + '">' +
          '<div><strong>' + u.escapeHtml(cat.label) + '</strong><p class="card-meta-line" style="margin:4px 0 0;">' + u.escapeHtml(cat.desc) + '</p></div>' +
          '<span class="badge-pill ' + (cnt > 0 ? 'badge-discount' : 'badge-normal-price') + '" style="justify-self:start;">' + cnt + ' Produk</span>' +
          '</button>';
      }).join('') +
      '</div>';

    container.querySelector('[data-back-home]').addEventListener('click', function () {
      App.navigateToView('home');
    });

    const dirSearch = document.getElementById('dir-search-input');
    dirSearch.addEventListener('input', function () {
      state.searchQuery = dirSearch.value.trim().toLowerCase();
      const topSearch = document.getElementById('catalog-search');
      if (topSearch) topSearch.value = dirSearch.value;
    });
    dirSearch.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        App.navigateToView('home');
        App.ui.renderCatalog();
      }
    });

    document.getElementById('btn-dir-open-filter').addEventListener('click', function (e) {
      App.ui.openFilterDrawer(e.currentTarget);
    });

    container.querySelectorAll('[data-pop-term]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const term = btn.getAttribute('data-pop-term') || '';
        state.searchQuery = term.toLowerCase();
        const topSearch = document.getElementById('catalog-search');
        if (topSearch) topSearch.value = term;
        App.navigateToView('home');
        App.ui.renderCatalog();
      });
    });

    container.querySelectorAll('[data-dir-cat]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const catKey = btn.getAttribute('data-dir-cat');
        state.filterDrawer.categories9 = [catKey];
        state.activeCategory = 'ALL';
        App.navigateToView('home');
        App.ui.renderCatalog();
      });
    });
  }

  function renderUpcomingView() {
    const container = document.getElementById('view-upcoming');
    if (!container) return;

    const now = new Date(u.getServerNowMs());
    const next18 = new Date(now);
    next18.setHours(18, 0, 0, 0);
    if (next18.getTime() <= now.getTime()) next18.setDate(next18.getDate() + 1);
    const diffSec = Math.max(0, Math.floor((next18.getTime() - now.getTime()) / 1000));
    const h = String(Math.floor(diffSec / 3600)).padStart(2, '0');
    const m = String(Math.floor((diffSec % 3600) / 60)).padStart(2, '0');
    const s = String(diffSec % 60).padStart(2, '0');

    const previewProducts = state.products.slice(0, 4);

    container.innerHTML =
      '<div class="spa-view-header">' +
      '<div><h2 id="upcoming-view-heading" class="section-title">Sesi Akan Datang (18:00 WIB)</h2>' +
      '<p class="section-subtitle">Aktifkan pengingat lokal untuk pratinjau kurasi sesi sore pukul 18:00 WIB.</p></div>' +
      '<button type="button" class="btn btn-soft" data-back-home="1">Sesi Aktif Sekarang</button>' +
      '</div>' +
      '<div class="hero-card">' +
      '<div class="hero-copy">' +
      '<p class="hero-kicker">JADWAL BERIKUTNYA · HARI INI PUKUL 18:00 WIB</p>' +
      '<h3 class="hero-title" style="margin:0 0 8px;">Kurasi Sore: Aktifkan Pengingat</h3>' +
      '<p class="timer-caption" style="margin:0;">Daftar pratinjau diambil dari katalog aktif database untuk persiapan sesi berikutnya.</p>' +
      '</div>' +
      '<div class="hero-timer-box">' +
      '<p class="timer-heading">MENUJU SESI 18:00 WIB</p>' +
      '<div class="timer-digits"><span class="digit-box">' + h + '</span><span class="digit-sep">:</span><span class="digit-box">' + m + '</span><span class="digit-sep">:</span><span class="digit-box accent">' + s + '</span></div>' +
      '</div>' +
      '</div>' +
      '<div class="voucher-strip">' +
      '<div><strong>Aktifkan Pengingat Otomatis Sesi 18:00 WIB</strong><p class="card-meta-line" style="margin:2px 0 0;">Pengingat sesi 18:00 WIB disimpan secara lokal di perangkat Anda.</p></div>' +
      '<label class="switch-control" for="upcoming-auto-switch"><input id="upcoming-auto-switch" type="checkbox"' + (state.prefs.auto1800Reminder ? ' checked' : '') + ' /><span class="switch-track" aria-hidden="true"></span><span class="switch-label">' + (state.prefs.auto1800Reminder ? 'Aktif' : 'Nonaktif') + '</span></label>' +
      '</div>' +
      '<div class="product-grid">' +
      previewProducts.map(function (p) {
        const reminded = state.upcomingReminders.has(p.id);
        return '<article class="product-card">' +
          '<div class="card-media-wrap"><img src="' + u.escapeHtml(u.resolveLocalFallbackUrl(p.image_path)) + '" alt="' + u.escapeHtml(p.name) + '" width="640" height="480" loading="lazy" /></div>' +
          '<strong>' + u.escapeHtml(p.name) + '</strong>' +
          '<div class="card-price-block"><span class="price-current">' + u.escapeHtml(u.formatRupiah(p.price)) + '</span></div>' +
          '<span class="card-meta-line">Pratinjau Sesi 18:00 · SKU ' + u.escapeHtml(p.sku) + '</span>' +
          '<button type="button" class="btn ' + (reminded ? 'btn-primary' : 'btn-soft') + ' full-width" data-upcoming-rem="' + p.id + '">' + (reminded ? '✓ Pengingat Aktif' : 'Ingatkan Saya') + '</button>' +
          '</article>';
      }).join('') +
      '</div>';

    container.querySelector('[data-back-home]').addEventListener('click', function () {
      App.navigateToView('home');
    });

    document.getElementById('upcoming-auto-switch').addEventListener('change', function (e) {
      state.prefs.auto1800Reminder = e.target.checked;
      u.saveReminders();
      u.savePrefs();
      renderUpcomingView();
    });

    container.querySelectorAll('[data-upcoming-rem]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const pid = Number(btn.getAttribute('data-upcoming-rem'));
        if (state.upcomingReminders.has(pid)) state.upcomingReminders.delete(pid);
        else state.upcomingReminders.add(pid);
        u.saveReminders();
        renderUpcomingView();
      });
    });
  }

  function renderVouchersView() {
    const container = document.getElementById('view-vouchers');
    if (!container) return;

    const codes = Object.keys(App.VOUCHERS);

    container.innerHTML =
      '<div class="spa-view-header">' +
      '<div><h2 id="vouchers-view-heading" class="section-title">Pusat Voucher &amp; Promo TEDUH</h2>' +
      '<p class="section-subtitle">Klaim voucher dan pasang langsung ke ringkasan keranjang Anda.</p></div>' +
      '<button type="button" class="btn btn-soft" data-back-home="1">Kembali ke Beranda</button>' +
      '</div>' +
      '<div class="hero-card">' +
      '<div class="hero-copy">' +
      '<p class="hero-kicker">KODE TERSEDIA: KILAT10 · TEDUHGRATIS · RUMAH35 · QRIS15</p>' +
      '<h3 class="hero-title" style="margin:0;">Klaim Voucher Ekstra, Gabungkan dengan Harga Flash Sale</h3>' +
      '</div>' +
      '<button type="button" id="btn-test-invalid-voucher" class="btn btn-soft">Uji Validasi Voucher Tidak Valid</button>' +
      '</div>' +
      '<div class="voucher-center-grid">' +
      codes.map(function (code) {
        const v = App.VOUCHERS[code];
        const isActive = state.activeVoucherCode === v.code;
        const isClaimed = state.claimedVouchers.has(v.code);
        return '<div class="voucher-promo-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
          '<span class="voucher-tag">' + u.escapeHtml(v.code) + '</span>' +
          '<strong style="color:var(--brand-primary);">' + u.escapeHtml(v.badge) + '</strong>' +
          '</div>' +
          '<p style="margin:0;font-size:0.88rem;color:var(--ink-secondary);">' + u.escapeHtml(v.label) + '</p>' +
          '<button type="button" class="btn ' + (isActive ? 'btn-primary' : 'btn-soft') + ' full-width" data-claim-v="' + u.escapeHtml(v.code) + '">' +
          (isActive ? '✓ Terpasang di Keranjang' : isClaimed ? 'Pasang ke Keranjang' : 'Klaim Voucher') +
          '</button>' +
          '</div>';
      }).join('') +
      '</div>';

    container.querySelector('[data-back-home]').addEventListener('click', function () {
      App.navigateToView('home');
    });

    document.getElementById('btn-test-invalid-voucher').addEventListener('click', function () {
      App.ui.applyVoucherCode('HEMAT99');
      App.ui.openCartDrawer();
      const inp = document.getElementById('voucher-input');
      if (inp) inp.focus();
    });

    container.querySelectorAll('[data-claim-v]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const code = btn.getAttribute('data-claim-v');
        App.ui.applyVoucherCode(code);
        App.ui.showToast('Voucher ' + code + ' dipasang ke keranjang.');
        renderVouchersView();
      });
    });
  }

  let trackingOrderRef = null;

  function openTrackingForOrder(orderRef) {
    trackingOrderRef = orderRef;
    App.navigateToView('tracking');
  }

  function renderTrackingView() {
    const container = document.getElementById('view-tracking');
    if (!container) return;

    const orders = Array.from(state.orders.values())
      .filter(function (o) { return !o.user_id || String(o.user_id) === state.user.userId; })
      .reverse();
    const activeOrder = orders.find(function (o) { return o.order_ref === trackingOrderRef; }) || orders[0] || null;
    let selectedStar = 5;

    if (!activeOrder) {
      container.innerHTML =
        '<div class="spa-view-header">' +
        '<h2 id="tracking-view-heading" class="section-title">Lacak Pengiriman &amp; Ulasan Sesi Lokal</h2>' +
        '<button type="button" class="btn btn-soft" data-back-home="1">Kembali ke Beranda</button>' +
        '</div>' +
        '<div class="empty-state-card">' +
        '<p class="empty-title">Belum Ada Pesanan untuk Dilacak</p>' +
        '<p class="empty-desc">Selesaikan checkout atau pilih pesanan di Riwayat Pesanan untuk melihat timeline pengiriman dan mengirim ulasan sesi lokal.</p>' +
        '<button type="button" class="btn btn-primary" data-back-home="1">Jelajahi Produk</button>' +
        '</div>';
      container.querySelectorAll('[data-back-home]').forEach(function (b) {
        b.addEventListener('click', function () { App.navigateToView('home'); });
      });
      return;
    }

    const resi = activeOrder.resi_no || App.checkout.computeResi(activeOrder.order_ref);
    const addr = activeOrder.address_snapshot;
    const skuKey = activeOrder.sku || String(activeOrder.product_id);
    const existingReviews = state.reviewsByProductId[skuKey] || [];
    const createdStr = new Date(activeOrder.created_at || Date.now()).toLocaleString('id-ID');
    const paidStr = activeOrder.paid_at ? new Date(activeOrder.paid_at).toLocaleString('id-ID') : 'Menunggu konfirmasi';

    container.innerHTML =
      '<div class="spa-view-header">' +
      '<div><h2 id="tracking-view-heading" class="section-title">Lacak Pengiriman · Resi ' + u.escapeHtml(resi) + '</h2>' +
      '<p class="section-subtitle">' + u.escapeHtml(activeOrder.courier_name || 'Reguler Hemat') + ' · Tujuan: ' + u.escapeHtml(addr ? addr.recipient + ' (' + addr.postalCode + ')' : activeOrder.user_id) + '</p></div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
      (activeOrder.status === 'CONFIRMED' ? '<button type="button" id="btn-track-invoice" class="btn btn-soft">Lihat Invoice</button>' : '') +
      '<button type="button" class="btn btn-soft" data-back-home="1">Kembali ke Beranda</button>' +
      '</div>' +
      '</div>' +
      '<div class="tracking-grid">' +
      '<div class="pdp-box">' +
      '<strong>Riwayat Perjalanan Paket</strong>' +
      '<div class="stepper-bar">' +
      '<div class="step-pill done">Dibayar</div>' +
      '<div class="step-pill ' + (activeOrder.status === 'CONFIRMED' ? 'active' : '') + '">Dikemas</div>' +
      '<div class="step-pill">Dikirim</div>' +
      '<div class="step-pill">Selesai</div>' +
      '</div>' +
      '<div class="timeline-list" style="margin-top:8px;">' +
      '<div class="timeline-step"><strong>Antrean Checkout ACID Diterima</strong><span class="card-meta-line">' + u.escapeHtml(createdStr) + ' · Idempotency-Key terverifikasi</span></div>' +
      '<div class="timeline-step"><strong>' + (activeOrder.status === 'CONFIRMED' ? 'Pembayaran Lunas &amp; Sedang Dikemas' : 'Status: ' + u.escapeHtml(activeOrder.status)) + '</strong><span class="card-meta-line">' + u.escapeHtml(paidStr) + (activeOrder.double_box ? ' · Kemasan Dobel Kardus Aktif' : '') + '</span></div>' +
      '</div>' +
      '</div>' +
      '<div class="pdp-box">' +
      '<strong>Tulis Ulasan Sesi Lokal</strong>' +
      '<span class="card-meta-line">Produk: ' + u.escapeHtml(activeOrder.product_name || 'Produk #' + activeOrder.product_id) + ' · Tersimpan di sesi browser Anda</span>' +
      '<div class="star-btn-row" role="group" aria-label="Pilih Rating Bintang">' +
      [1, 2, 3, 4, 5].map(function (st) {
        return '<button type="button" class="star-btn' + (st <= selectedStar ? ' active' : '') + '" data-star="' + st + '" aria-label="Beri ' + st + ' bintang">★</button>';
      }).join('') +
      '</div>' +
      '<div class="field-group"><label for="local-review-text" class="field-label">Tulis Pengalaman Anda</label><textarea id="local-review-text" class="form-textarea" placeholder="Ceritakan pengalaman menerima paket ini..."></textarea></div>' +
      '<button type="button" id="btn-submit-local-review" class="btn btn-primary">Kirim Ulasan</button>' +
      (existingReviews.length > 0
        ? '<div style="border-top:1px solid var(--border-subtle);padding-top:8px;display:grid;gap:6px;">' +
          '<strong style="font-size:0.82rem;">Ulasan Sesi Lokal Tersimpan (' + existingReviews.length + ')</strong>' +
          existingReviews.map(function (rv) {
            return '<div style="font-size:0.82rem;"><strong>' + u.escapeHtml(rv.userId) + ' (' + rv.rating + '/5)</strong>: ' + u.escapeHtml(rv.text) + '</div>';
          }).join('') +
          '</div>'
        : '') +
      '</div>' +
      '</div>';

    container.querySelector('[data-back-home]').addEventListener('click', function () {
      App.navigateToView('home');
    });

    const invBtn = document.getElementById('btn-track-invoice');
    if (invBtn) {
      invBtn.addEventListener('click', function () {
        App.checkout.openInvoiceModal(activeOrder, invBtn);
      });
    }

    const starBtns = container.querySelectorAll('[data-star]');
    starBtns.forEach(function (sb) {
      sb.addEventListener('click', function () {
        selectedStar = Number(sb.getAttribute('data-star') || 5);
        starBtns.forEach(function (other) {
          other.classList.toggle('active', Number(other.getAttribute('data-star')) <= selectedStar);
        });
      });
    });

    document.getElementById('btn-submit-local-review').addEventListener('click', function () {
      const txt = document.getElementById('local-review-text').value.trim();
      if (!txt) {
        App.ui.showToast('Harap tulis pengalaman Anda sebelum mengirim ulasan.', { error: true });
        return;
      }
      if (!state.reviewsByProductId[skuKey]) state.reviewsByProductId[skuKey] = [];
      state.reviewsByProductId[skuKey].push({
        userId: state.user.userId,
        rating: selectedStar,
        text: txt,
        createdAt: new Date().toISOString(),
      });
      u.saveReviews();
      App.ui.showToast('Ulasan sesi lokal disimpan di perangkat Anda.');
      renderTrackingView();
    });
  }

  function renderAccountPopover() {
    const body = document.getElementById('account-popover-body');
    if (!body) return;
    body.innerHTML =
      '<div><strong>' + u.escapeHtml(state.user.userId) + '</strong>' +
      '<p class="card-meta-line" style="margin:2px 0 0;">' + (state.user.verified ? 'Terverifikasi OTP Sesi Lokal' : state.user.isGuest ? 'Sesi Tamu' : 'Akun Pembeli Aktif') + '</p></div>' +
      '<div class="card-meta-line">' + state.orders.size + ' Pesanan · ' + state.claimedVouchers.size + ' Voucher · ' + (state.stockReminders.size + state.upcomingReminders.size) + ' Pengingat</div>' +
      '<div style="display:grid;gap:8px;">' +
      '<button type="button" id="pop-open-account" class="btn btn-primary full-width">Buka Halaman Akun &amp; Pengaturan</button>' +
      '<button type="button" id="pop-open-upcoming" class="btn btn-soft full-width">Pengingat Sesi 18:00 WIB</button>' +
      '</div>';

    document.getElementById('pop-open-account').addEventListener('click', function () {
      toggleAccountPopover(false);
      App.navigateToView('account');
    });
    document.getElementById('pop-open-upcoming').addEventListener('click', function () {
      toggleAccountPopover(false);
      App.navigateToView('upcoming');
    });
  }

  function toggleAccountPopover(forceState) {
    const btn = document.getElementById('btn-account-toggle');
    const pop = document.getElementById('account-popover');
    if (!btn || !pop) return;
    const isOpen = typeof forceState === 'boolean' ? forceState : pop.classList.contains('hidden');
    if (isOpen) renderAccountPopover();
    pop.classList.toggle('hidden', !isOpen);
    btn.setAttribute('aria-expanded', String(isOpen));
  }

  function renderAccountView() {
    const container = document.getElementById('view-account');
    if (!container) return;

    const currentTheme = document.documentElement.getAttribute('data-theme') || 'light';
    const remCount = state.stockReminders.size + state.upcomingReminders.size;

    container.innerHTML =
      '<div class="spa-view-header">' +
      '<div><h2 id="account-view-heading" class="section-title">Akun, Pengingat &amp; Pengaturan</h2>' +
      '<p class="section-subtitle">Kelola sesi akun pembeli, pengingat flash sale, tema Dark Conservatory, dan alamat tersimpan.</p></div>' +
      '<button type="button" class="btn btn-soft" data-back-home="1">Kembali ke Beranda</button>' +
      '</div>' +
      '<div class="pdp-box">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">' +
      '<div><strong style="font-size:1.1rem;">' + u.escapeHtml(state.user.userId) + '</strong><p class="card-meta-line" style="margin:2px 0 0;">' + state.orders.size + ' Pesanan · ' + state.claimedVouchers.size + ' Voucher · ' + remCount + ' Pengingat</p></div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
      '<a href="/monitor.html" class="btn btn-soft">Monitor Sistem</a>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="pdp-specs-grid">' +
      '<div class="pdp-box">' +
      '<strong>Pengingat &amp; Preferensi Tema</strong>' +
      '<label class="switch-control" for="acc-sw-1800"><input id="acc-sw-1800" type="checkbox"' + (state.prefs.auto1800Reminder ? ' checked' : '') + ' /><span class="switch-track" aria-hidden="true"></span><span class="switch-label">Pengingat otomatis sebelum sesi 18:00 WIB</span></label>' +
      '<label class="switch-control" for="acc-sw-stock"><input id="acc-sw-stock" type="checkbox"' + (state.prefs.stockAlertEnabled ? ' checked' : '') + ' /><span class="switch-track" aria-hidden="true"></span><span class="switch-label">Notifikasi stok kembali tersedia</span></label>' +
      '<label class="switch-control" for="acc-sw-dark"><input id="acc-sw-dark" type="checkbox"' + (currentTheme === 'dark' ? ' checked' : '') + ' /><span class="switch-track" aria-hidden="true"></span><span class="switch-label">Aktifkan Tema Dark Conservatory Mode</span></label>' +
      '<label class="switch-control" for="acc-sw-autodark"><input id="acc-sw-autodark" type="checkbox"' + (state.prefs.autoDarkMode ? ' checked' : '') + ' /><span class="switch-track" aria-hidden="true"></span><span class="switch-label">Ikuti mode gelap perangkat otomatis</span></label>' +
      '</div>' +
      '<div class="pdp-box">' +
      '<strong>Alamat Pengiriman Tersimpan</strong>' +
      state.addresses.map(function (a) {
        const sel = a.id === state.selectedAddressId;
        return '<label class="radio-card' + (sel ? ' selected' : '') + '">' +
          '<span class="radio-card-left">' +
          '<input type="radio" name="acc-addr-sel" value="' + u.escapeHtml(a.id) + '"' + (sel ? ' checked' : '') + ' />' +
          '<span><strong>' + u.escapeHtml(a.recipient) + '</strong><br/><span class="card-meta-line">' + u.escapeHtml(a.street) + ', ' + u.escapeHtml(a.postalCode) + '</span></span>' +
          '</span>' +
          '</label>';
      }).join('') +
      '</div>' +
      '</div>';

    container.querySelector('[data-back-home]').addEventListener('click', function () {
      App.navigateToView('home');
    });
    document.getElementById('acc-sw-1800').addEventListener('change', function (e) {
      state.prefs.auto1800Reminder = e.target.checked;
      u.saveReminders();
      u.savePrefs();
    });
    document.getElementById('acc-sw-stock').addEventListener('change', function (e) {
      state.prefs.stockAlertEnabled = e.target.checked;
      u.savePrefs();
    });
    document.getElementById('acc-sw-dark').addEventListener('change', function (e) {
      if (typeof App.applyTheme === 'function') App.applyTheme(e.target.checked ? 'dark' : 'light');
    });
    document.getElementById('acc-sw-autodark').addEventListener('change', function (e) {
      state.prefs.autoDarkMode = e.target.checked;
      u.savePrefs();
    });
    container.querySelectorAll('input[name="acc-addr-sel"]').forEach(function (r) {
      r.addEventListener('change', function () {
        state.selectedAddressId = r.value;
        u.saveAddresses();
        renderAccountView();
      });
    });
  }

  App.screens = {
    initSplash: initSplash,
    renderSearchDirectoryView: renderSearchDirectoryView,
    renderUpcomingView: renderUpcomingView,
    renderVouchersView: renderVouchersView,
    openTrackingForOrder: openTrackingForOrder,
    renderTrackingView: renderTrackingView,
    renderAccountPopover: renderAccountPopover,
    toggleAccountPopover: toggleAccountPopover,
    renderAccountView: renderAccountView,
  };
  App.openTrackingForOrder = openTrackingForOrder;
})(window);
