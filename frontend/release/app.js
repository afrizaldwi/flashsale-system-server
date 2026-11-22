'use strict';

(function (global) {
  const App = global.TeduhApp;
  const state = App.state;
  const u = App.utils;

  const elClock = document.getElementById('server-clock');
  const elOffset = document.getElementById('clock-offset');
  const elApiPill = document.getElementById('api-status-pill');
  const elUserInput = document.getElementById('user-id-input');
  const elUserInitials = document.getElementById('user-avatar-initials');
  const elUserDisplayName = document.getElementById('user-display-name');
  const elBtnTheme = document.getElementById('btn-theme-toggle');
  const elThemeLabel = document.getElementById('theme-toggle-label');
  const elBtnAccountToggle = document.getElementById('btn-account-toggle');
  const elCatalogFeedback = document.getElementById('catalog-feedback');

  function showAlert(el, kind, message) {
    if (!el) return;
    el.className = 'alert-banner ' + kind;
    el.textContent = message;
  }

  function hideAlert(el) {
    if (!el) return;
    el.className = 'alert-banner hidden';
    el.textContent = '';
  }

  async function loadDemoUsers() {
    try {
      const response = await fetch('/api/users');
      if (!response.ok) throw new Error('HTTP ' + response.status);
      state.demoUsers = await response.json();
      elUserInput.replaceChildren(...state.demoUsers.map((user) => new Option(user.name, user.id)));
      const me = await fetch('/api/session/me');
      const identity = me.ok ? await me.json() : null;
      elUserInput.prepend(new Option('Pilih akun untuk login', ''));
      elUserInput.value = identity ? String(identity.id) : '';
      if (identity) updateDemoUser(identity);
      else clearBuyer();
    } catch {
      clearBuyer();
      elUserInput.replaceChildren(new Option('Akun demo belum tersedia', ''));
    }
  }

  function clearBuyer() {
    state.user = {userId:'',displayName:'Tamu'};
    state.orders.clear();
    state.addresses = [];
    elUserDisplayName.textContent = 'Tamu';
    elUserInitials.textContent = '?';
    App.checkout.renderOrders();
    App.checkout.renderPending();
  }

  async function switchBuyer() {
    elUserInput.disabled = true;
    try {
      const id = Number(elUserInput.value);
      const response = await fetch('/api/session/' + (id ? 'demo-login' : 'logout'), {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user_id:id})
      });
      if (!response.ok) throw Error('Session unavailable');
      if (id) {
        const me = await fetch('/api/session/me');
        if (!me.ok) throw Error('Session unavailable');
        updateDemoUser(await me.json());
      }
      else clearBuyer();
    } catch {
      clearBuyer();
      elUserInput.value = '';
      App.ui.showToast('Sesi belum tersedia. Coba login kembali.',{error:true});
    } finally { elUserInput.disabled = false; }
  }

  function updateDemoUser(identity) {
    const selected = state.demoUsers.find((user) => String(user.id) === elUserInput.value);
    if (!selected || selected.id !== identity.id) return;
    selected.default_address = identity.default_address;
    const changed = state.user.userId !== String(selected.id);
    state.user = { userId: String(selected.id), displayName: selected.name };
    state.addresses = [{ id: 'server', label: 'Alamat demo', recipient: selected.name,
      street: selected.default_address, postalCode: '' }];
    state.selectedAddressId = 'server';
    elUserInitials.textContent = selected.name.slice(0, 2).toUpperCase();
    elUserDisplayName.textContent = selected.name;
    u.saveUser();
    if (changed) state.orders.clear();
    App.checkout.renderPending();
    App.checkout.renderOrders();
    App.checkout.syncOrdersFromServer();
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const isDark = theme === 'dark';
    if (elBtnTheme) elBtnTheme.setAttribute('aria-pressed', String(isDark));
    if (elThemeLabel) elThemeLabel.textContent = isDark ? 'Mode Terang' : 'Mode Malam';
    try {
      localStorage.setItem(App.STORAGE_KEYS.theme, theme);
    } catch {
      // Ignore storage error
    }
    if (state.activeView === 'account') App.screens.renderAccountView();
  }

  function updateOfflineBanner() {
    const banner = document.getElementById('offline-status-banner');
    if (!banner) return;
    banner.classList.toggle('hidden', !state.isOffline);
  }

  async function syncServerTime() {
    try {
      const t0 = Date.now();
      const res = await fetch('/api/time', { cache: 'no-store' });
      const t1 = Date.now();
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const midpoint = Math.round((t0 + t1) / 2);
      state.serverTimeOffsetMs = Number(data.epoch_ms) - midpoint;
      if (elOffset) elOffset.textContent = (state.serverTimeOffsetMs >= 0 ? '+' : '') + state.serverTimeOffsetMs + ' ms';
    } catch {
      if (elOffset) elOffset.textContent = 'lokal';
    }
  }

  async function checkHealth() {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      const data = await res.json();
      state.isOffline = false;
      updateOfflineBanner();
      if (res.ok && data.writable) {
        elApiPill.className = 'telemetry-pill ok';
        elApiPill.textContent = 'PostgreSQL · Checkout siap';
      } else {
        elApiPill.className = 'telemetry-pill degraded';
        elApiPill.textContent = 'Checkout tidak tersedia (' + res.status + ')';
      }
    } catch {
      state.isOffline = true;
      updateOfflineBanner();
      elApiPill.className = 'telemetry-pill degraded';
      elApiPill.textContent = 'Koneksi Terputus Sementara';
    }
  }

  function updateCategoryAndSessionCounts() {
    let activeCount = 0;
    let lowCount = 0;
    let soldoutCount = 0;
    let rumahCount = 0;
    let elekCount = 0;
    let tekstilCount = 0;

    state.products.forEach(function (p) {
      const st = Number(p.stock);
      if (st > 0) activeCount += 1;
      if (st > 0 && st <= 50) lowCount += 1;
      if (st <= 0) soldoutCount += 1;

      const cat = u.inferCategory(p);
      if (cat === 'RUMAH') rumahCount += 1;
      else if (cat === 'ELEKTRONIK') elekCount += 1;
      else tekstilCount += 1;
    });

    document.getElementById('count-session-active').textContent = String(activeCount);
    document.getElementById('count-session-upcoming').textContent = String(Math.min(4, state.products.length));
    document.getElementById('count-session-low').textContent = String(lowCount);
    document.getElementById('count-session-soldout').textContent = String(soldoutCount);

    document.getElementById('cat-count-all').textContent = String(state.products.length);
    document.getElementById('cat-count-rumah').textContent = String(rumahCount);
    document.getElementById('cat-count-elektronik').textContent = String(elekCount);
    document.getElementById('cat-count-tekstil').textContent = String(tekstilCount);
  }

  async function loadProducts() {
    state.isLoadingProducts = true;
    if (state.products.length === 0) App.ui.renderCatalog();

    try {
      const res = await fetch('/api/products', { cache: 'no-store' });
      const data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.message || 'Status HTTP ' + res.status);

      state.products = Array.isArray(data) ? data : [];
      state.isLoadingProducts = false;
      state.networkError = '';
      state.isOffline = false;
      updateOfflineBanner();
      hideAlert(elCatalogFeedback);

      updateCategoryAndSessionCounts();
      App.ui.renderCatalog();
      App.ui.renderCart();
      tickClockAndCountdown();
    } catch (err) {
      state.isLoadingProducts = false;
      state.networkError = err.message;
      state.isOffline = true;
      updateOfflineBanner();
      showAlert(elCatalogFeedback, 'error', 'Jaringan atau layanan katalog sedang dalam pemulihan: ' + err.message);
      App.ui.renderCatalog();
    }
  }

  function tickClockAndCountdown() {
    const nowMs = u.getServerNowMs();
    if (elClock) elClock.textContent = new Date(nowMs).toLocaleTimeString('id-ID', { hour12: false });

    let targetEndMs = nowMs + 7200 * 1000;
    if (state.products.length > 0) {
      const firstEnd = new Date(state.products[0].sale_end_at).getTime();
      if (!Number.isNaN(firstEnd)) targetEndMs = firstEnd;
    }

    const diffSec = state.activeSessionFilter === 'ended' ? 0 : Math.max(0, Math.floor((targetEndMs - nowMs) / 1000));
    const hrs = String(Math.floor(diffSec / 3600)).padStart(2, '0');
    const mins = String(Math.floor((diffSec % 3600) / 60)).padStart(2, '0');
    const secs = String(diffSec % 60).padStart(2, '0');

    document.getElementById('cd-hours').textContent = hrs;
    document.getElementById('cd-minutes').textContent = mins;
    document.getElementById('cd-seconds').textContent = secs;

    const endedBanner = document.getElementById('session-ended-banner');
    const heroStatus = document.getElementById('hero-session-status');
    const sessionEnded = (state.products.length > 0 && diffSec === 0) || state.activeSessionFilter === 'ended';
    if (endedBanner) endedBanner.classList.toggle('hidden', !sessionEnded);
    if (heroStatus) {
      heroStatus.textContent = sessionEnded
        ? 'SESI TELAH BERAKHIR (00:00:00) · KEMBALI KE HARGA NORMAL'
        : 'SEDANG BERLANGSUNG · BATAS KUOTA FLASH SALE';
    }
  }

  function syncFilterPillStates() {
    document.querySelectorAll('[data-category]').forEach(function (btn) {
      const isAct = btn.getAttribute('data-category') === state.activeCategory;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', String(isAct));
    });

    document.querySelectorAll('[data-session-filter]').forEach(function (btn) {
      const isAct = btn.getAttribute('data-session-filter') === state.activeSessionFilter;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });

    document.querySelectorAll('[data-order-filter]').forEach(function (btn) {
      const isAct = btn.getAttribute('data-order-filter') === state.activeOrderFilter;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', String(isAct));
    });
  }

  function navigateToView(viewName) {
    if (App.ui && typeof App.ui.closeModal === 'function') {
      const modalBackdrop = document.getElementById('teduh-modal-backdrop');
      if (modalBackdrop && !modalBackdrop.classList.contains('hidden')) {
        App.ui.closeModal();
      }
    }
    if (viewName === 'orders') {
      viewName = 'home';
      setTimeout(function () {
        const ordersSec = document.getElementById('orders-history-section');
        if (ordersSec) ordersSec.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    }

    state.activeView = viewName;
    const views = ['home', 'search', 'upcoming', 'vouchers', 'tracking', 'account'];
    views.forEach(function (v) {
      const el = document.getElementById('view-' + v);
      if (el) el.classList.toggle('hidden', v !== viewName);
    });

    if (viewName === 'search') App.screens.renderSearchDirectoryView();
    if (viewName === 'upcoming') App.screens.renderUpcomingView();
    if (viewName === 'vouchers') App.screens.renderVouchersView();
    if (viewName === 'tracking') App.screens.renderTrackingView();
    if (viewName === 'account') App.screens.renderAccountView();

    document.querySelectorAll('.mob-nav-item').forEach(function (item) {
      const key = item.getAttribute('data-mob-nav');
      const match =
        (key === 'home' && viewName === 'home') ||
        (key === 'cat' && viewName === 'search') ||
        (key === 'account' && viewName === 'account');
      item.classList.toggle('active', match);
    });
  }

  function refreshAll() {
    syncServerTime();
    checkHealth();
    loadProducts();
  }

  function wireEvents() {
    elBtnTheme.addEventListener('click', function () {
      const cur = document.documentElement.getAttribute('data-theme') || 'light';
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });

    elBtnAccountToggle.addEventListener('click', function () {
      App.screens.toggleAccountPopover();
    });

    document.addEventListener('click', function (e) {
      const anchor = document.querySelector('.account-menu-anchor');
      if (anchor && !anchor.contains(e.target)) {
        App.screens.toggleAccountPopover(false);
      }
    });

    elUserInput.addEventListener('change', switchBuyer);

    document.getElementById('btn-refresh-products').addEventListener('click', refreshAll);
    document.getElementById('btn-offline-reconnect').addEventListener('click', refreshAll);

    document.getElementById('catalog-search').addEventListener('input', function (e) {
      state.searchQuery = e.target.value.trim().toLowerCase();
      if (state.activeView !== 'home') navigateToView('home');
      App.ui.renderCatalog();
    });

    document.getElementById('toggle-available-only').addEventListener('change', function (e) {
      state.availableOnly = e.target.checked;
      App.ui.renderCatalog();
    });

    document.getElementById('sort-select').addEventListener('change', function (e) {
      state.sortMode = e.target.value;
      App.ui.renderCatalog();
    });

    document.getElementById('btn-open-filter').addEventListener('click', function (e) {
      App.ui.openFilterDrawer(e.currentTarget);
    });

    document.getElementById('btn-close-filter').addEventListener('click', App.ui.closeFilterDrawer);
    document.getElementById('filter-drawer-backdrop').addEventListener('click', function (e) {
      if (e.target.id === 'filter-drawer-backdrop') App.ui.closeFilterDrawer();
    });

    document.getElementById('btn-claim-kilat10').addEventListener('click', function () {
      App.ui.applyVoucherCode(state.activeVoucherCode === 'KILAT10' ? '' : 'KILAT10');
    });

    document.getElementById('btn-open-vouchers').addEventListener('click', function () {
      navigateToView('vouchers');
    });

    document.getElementById('btn-all-categories').addEventListener('click', function () {
      navigateToView('search');
    });

    document.getElementById('cart-select-all').addEventListener('change', function (e) {
      const checked = e.target.checked;
      state.cart.forEach(function (entry, pid) {
        entry.selected = checked;
        state.cart.set(pid, entry);
      });
      u.saveCart();
      App.ui.renderCart();
    });

    document.getElementById('btn-checkout-cart').addEventListener('click', function (e) {
      App.openCheckoutWizard(e.currentTarget);
    });

    document.getElementById('header-cart-btn').addEventListener('click', function (e) {
      if (window.innerWidth <= 1080) {
        e.preventDefault();
        App.ui.openCartDrawer();
      }
    });

    document.getElementById('btn-close-cart-drawer').addEventListener('click', App.ui.closeCartDrawer);
    document.getElementById('cart-drawer-backdrop').addEventListener('click', App.ui.closeCartDrawer);

    document.querySelectorAll('[data-nav-view]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        const view = btn.getAttribute('data-nav-view');
        if (view && view !== 'orders') e.preventDefault();
        navigateToView(view || 'home');
      });
    });

    document.querySelectorAll('[data-category]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.activeCategory = btn.getAttribute('data-category') || 'ALL';
        state.filterDrawer.categories9 = [];
        syncFilterPillStates();
        App.ui.renderCatalog();
      });
    });

    document.querySelectorAll('[data-session-filter]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const key = btn.getAttribute('data-session-filter') || 'all';
        if (key === 'upcoming') {
          navigateToView('upcoming');
          return;
        }
        state.activeSessionFilter = key;
        syncFilterPillStates();
        tickClockAndCountdown();
        App.ui.renderCatalog();
      });
    });

    document.querySelectorAll('[data-order-filter]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.activeOrderFilter = btn.getAttribute('data-order-filter') || 'ALL';
        syncFilterPillStates();
        App.checkout.renderOrders();
      });
    });

    document.querySelectorAll('.mob-nav-item').forEach(function (item) {
      item.addEventListener('click', function () {
        const target = item.getAttribute('data-mob-nav');
        if (target === 'home') {
          App.ui.closeCartDrawer();
          navigateToView('home');
        } else if (target === 'cat') {
          App.ui.closeCartDrawer();
          navigateToView('search');
        } else if (target === 'cart') {
          App.ui.openCartDrawer();
        } else if (target === 'orders') {
          App.ui.closeCartDrawer();
          navigateToView('orders');
        } else if (target === 'account') {
          App.ui.closeCartDrawer();
          navigateToView('account');
        }
      });
    });

    document.getElementById('btn-close-modal').addEventListener('click', App.ui.closeModal);
    document.getElementById('teduh-modal-backdrop').addEventListener('click', function (e) {
      if (e.target.id === 'teduh-modal-backdrop') App.ui.closeModal();
    });

    document.addEventListener('keydown', function (e) {
      const modalBackdrop = document.getElementById('teduh-modal-backdrop');
      const filterBackdrop = document.getElementById('filter-drawer-backdrop');
      const splash = document.getElementById('splash-overlay');

      if (!modalBackdrop.classList.contains('hidden')) {
        if (e.key === 'Escape') {
          App.ui.closeModal();
        } else {
          App.ui.trapFocusKeydown(e, modalBackdrop.querySelector('.modal-card'));
        }
        return;
      }

      if (!filterBackdrop.classList.contains('hidden')) {
        if (e.key === 'Escape') {
          App.ui.closeFilterDrawer();
        } else {
          App.ui.trapFocusKeydown(e, document.getElementById('filter-drawer-panel'));
        }
        return;
      }

      if (e.key === 'Escape') {
        App.screens.toggleAccountPopover(false);
        App.ui.closeCartDrawer();
        if (splash && !splash.classList.contains('hidden')) {
          document.getElementById('btn-skip-splash').click();
        }
      }
    });

    window.addEventListener('online', function () {
      state.isOffline = false;
      updateOfflineBanner();
      refreshAll();
      App.ui.showToast('Koneksi kembali aktif. Memuat ulang katalog...');
    });

    window.addEventListener('offline', function () {
      state.isOffline = true;
      updateOfflineBanner();
      App.ui.renderCatalog();
    });
  }

  App.applyTheme = applyTheme;

  App.syncFilterPillStates = syncFilterPillStates;
  App.navigateToView = navigateToView;
  App.loadProducts = loadProducts;
  App.refreshAll = refreshAll;

  async function init() {
    u.hydrateAllState();
    applyTheme(u.resolveInitialTheme());
    App.ui.applyVoucherCode(state.activeVoucherCode);
    App.checkout.renderOrders();
    App.screens.initSplash();
    wireEvents();
    updateOfflineBanner();

    tickClockAndCountdown();
    await Promise.all([syncServerTime(), checkHealth(), loadProducts(), loadDemoUsers()]);
    tickClockAndCountdown();

    setInterval(tickClockAndCountdown, 1000);
    setInterval(checkHealth, 10000);
    setInterval(syncServerTime, 30000);
  }

  init();
})(window);
