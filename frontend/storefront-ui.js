'use strict';

(function (global) {
  const App = global.TeduhApp;
  const state = App.state;
  const u = App.utils;

  const BACKGROUND_IDS = ['top-header', 'buyer-config-bar', 'main-workspace', 'site-footer', 'mobile-bottom-nav'];

  function setBackgroundInert(isInert) {
    document.querySelectorAll('#main-workspace, .site-footer, .mobile-bottom-nav').forEach(function (el) {
      if (isInert) {
        el.setAttribute('aria-hidden', 'true');
        el.inert = true;
      } else {
        el.removeAttribute('aria-hidden');
        el.inert = false;
      }
    });
  }

  function getFocusableElements(container) {
    if (!container) return [];
    const selector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(container.querySelectorAll(selector)).filter(function (el) {
      return el.offsetParent !== null && !el.hasAttribute('hidden');
    });
  }

  function trapFocusKeydown(e, container) {
    if (e.key !== 'Tab') return;
    const items = getFocusableElements(container);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || !container.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !container.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    }
  }

  function openModal(title, triggerEl) {
    state.lastFocusedTrigger = triggerEl || document.activeElement;
    const backdrop = document.getElementById('teduh-modal-backdrop');
    const titleEl = document.getElementById('modal-title');
    const closeBtn = document.getElementById('btn-close-modal');
    titleEl.textContent = title;
    backdrop.classList.remove('hidden');
    setBackgroundInert(true);
    closeBtn.focus();
  }

  function closeModal() {
    const backdrop = document.getElementById('teduh-modal-backdrop');
    const bodyEl = document.getElementById('modal-body');
    backdrop.classList.add('hidden');
    bodyEl.innerHTML = '';
    setBackgroundInert(false);
    if (state.lastFocusedTrigger && typeof state.lastFocusedTrigger.focus === 'function') {
      state.lastFocusedTrigger.focus();
    }
  }

  function showToast(message, options) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const opts = options || {};
    const toast = document.createElement('div');
    toast.className = 'toast-item' + (opts.error ? ' toast-error' : '');

    const msgSpan = document.createElement('span');
    msgSpan.textContent = message;
    toast.appendChild(msgSpan);

    if (opts.undoLabel && typeof opts.onUndo === 'function') {
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'toast-undo-btn';
      undoBtn.textContent = opts.undoLabel;
      undoBtn.addEventListener('click', function () {
        opts.onUndo();
        toast.remove();
      });
      toast.appendChild(undoBtn);
    }

    container.appendChild(toast);
    setTimeout(function () {
      if (toast.parentNode) toast.remove();
    }, opts.durationMs || 5000);
  }

  function openCartDrawer() {
    const sidebar = document.getElementById('cart-sidebar');
    const backdrop = document.getElementById('cart-drawer-backdrop');
    if (!sidebar) return;
    sidebar.classList.add('drawer-open');
    if (backdrop) backdrop.classList.remove('hidden');
    const closeBtn = document.getElementById('btn-close-cart-drawer');
    if (closeBtn && window.innerWidth <= 1080) {
      closeBtn.focus();
    }
  }

  function closeCartDrawer() {
    const sidebar = document.getElementById('cart-sidebar');
    const backdrop = document.getElementById('cart-drawer-backdrop');
    if (sidebar) sidebar.classList.remove('drawer-open');
    if (backdrop) backdrop.classList.add('hidden');
  }

  function renderFilterDrawerContent() {
    const body = document.getElementById('filter-drawer-body');
    if (!body) return;
    const counts = u.getCategory9Counts();
    const fd = state.filterDrawer;

    const sortOptions = [
      { key: 'featured', label: 'Kurasi Utama' },
      { key: 'discount-desc', label: 'Diskon Terbesar' },
      { key: 'price-asc', label: 'Harga Termurah' },
      { key: 'price-desc', label: 'Harga Tertinggi' },
      { key: 'reserved-desc', label: 'Paling Banyak Dipesan' },
      { key: 'stock-asc', label: 'Stok Menipis' },
    ];

    const discOptions = [
      { val: 0, label: 'Semua Diskon' },
      { val: 25, label: 'Diskon >= 25%' },
      { val: 30, label: 'Diskon >= 30%' },
    ];

    const previewCount = u.getFilteredProducts().length;

    body.innerHTML =
      '<div class="filter-section">' +
      '<p class="filter-section-title">Urutkan (Pilih 1)</p>' +
      '<div class="category-pills">' +
      sortOptions.map(function (s) {
        const act = state.sortMode === s.key;
        return '<button type="button" class="cat-pill' + (act ? ' active' : '') + '" data-drawer-sort="' + u.escapeHtml(s.key) + '" aria-pressed="' + act + '">' + u.escapeHtml(s.label) + '</button>';
      }).join('') +
      '</div>' +
      '</div>' +
      '<div class="filter-section">' +
      '<p class="filter-section-title">Kategori (Multi-Select 9 Katalog)</p>' +
      '<div class="category-pills">' +
      App.CATEGORIES_9.map(function (cat) {
        const act = fd.categories9.indexOf(cat.key) !== -1;
        return '<button type="button" class="cat-pill' + (act ? ' active' : '') + '" data-drawer-cat="' + u.escapeHtml(cat.key) + '" aria-pressed="' + act + '">' + u.escapeHtml(cat.label) + ' (' + (counts[cat.key] || 0) + ')</button>';
      }).join('') +
      '</div>' +
      '</div>' +
      '<div class="filter-section">' +
      '<p class="filter-section-title">Minimal Diskon</p>' +
      '<div class="category-pills">' +
      discOptions.map(function (d) {
        const act = fd.minDiscount === d.val;
        return '<button type="button" class="cat-pill' + (act ? ' active' : '') + '" data-drawer-disc="' + d.val + '" aria-pressed="' + act + '">' + u.escapeHtml(d.label) + '</button>';
      }).join('') +
      '</div>' +
      '</div>' +
      '<div class="filter-section">' +
      '<p class="filter-section-title">Rentang Harga (Rp)</p>' +
      '<div class="price-range-grid">' +
      '<div class="field-group"><label for="filter-price-min" class="field-label">Harga Minimal</label><input id="filter-price-min" type="number" min="0" step="10000" class="form-input" placeholder="0" value="' + u.escapeHtml(fd.priceMin) + '" /></div>' +
      '<div class="field-group"><label for="filter-price-max" class="field-label">Harga Maksimal</label><input id="filter-price-max" type="number" min="0" step="10000" class="form-input" placeholder="10000000" value="' + u.escapeHtml(fd.priceMax) + '" /></div>' +
      '</div>' +
      '</div>' +
      '<div class="filter-section">' +
      '<label class="switch-control" for="drawer-avail-switch"><input id="drawer-avail-switch" type="checkbox"' + (state.availableOnly ? ' checked' : '') + ' /><span class="switch-track" aria-hidden="true"></span><span class="switch-label">Hanya produk tersedia</span></label>' +
      '<label class="switch-control" for="drawer-kilat-switch"><input id="drawer-kilat-switch" type="checkbox"' + (fd.kilat10Only ? ' checked' : '') + ' /><span class="switch-track" aria-hidden="true"></span><span class="switch-label">Berlaku Voucher KILAT10 (min. Rp150.000)</span></label>' +
      '</div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;padding-top:8px;border-top:1px solid var(--border-subtle);">' +
      '<button type="button" id="btn-drawer-reset" class="btn btn-soft">Reset Semua</button>' +
      '<button type="button" id="btn-drawer-apply" class="btn btn-primary">Terapkan Filter (' + previewCount + ')</button>' +
      '</div>';

    body.querySelectorAll('[data-drawer-sort]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.sortMode = btn.getAttribute('data-drawer-sort') || 'featured';
        const sel = document.getElementById('sort-select');
        if (sel) sel.value = state.sortMode;
        renderFilterDrawerContent();
      });
    });

    body.querySelectorAll('[data-drawer-cat]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const key = btn.getAttribute('data-drawer-cat');
        const idx = fd.categories9.indexOf(key);
        if (idx === -1) fd.categories9.push(key);
        else fd.categories9.splice(idx, 1);
        renderFilterDrawerContent();
      });
    });

    body.querySelectorAll('[data-drawer-disc]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        fd.minDiscount = Number(btn.getAttribute('data-drawer-disc') || 0);
        renderFilterDrawerContent();
      });
    });

    const minInp = document.getElementById('filter-price-min');
    const maxInp = document.getElementById('filter-price-max');
    if (minInp) {
      minInp.addEventListener('input', function () {
        fd.priceMin = minInp.value;
        const applyBtn = document.getElementById('btn-drawer-apply');
        if (applyBtn) applyBtn.textContent = 'Terapkan Filter (' + u.getFilteredProducts().length + ')';
      });
    }
    if (maxInp) {
      maxInp.addEventListener('input', function () {
        fd.priceMax = maxInp.value;
        const applyBtn = document.getElementById('btn-drawer-apply');
        if (applyBtn) applyBtn.textContent = 'Terapkan Filter (' + u.getFilteredProducts().length + ')';
      });
    }

    const availSw = document.getElementById('drawer-avail-switch');
    if (availSw) {
      availSw.addEventListener('change', function () {
        state.availableOnly = availSw.checked;
        const mainSw = document.getElementById('toggle-available-only');
        if (mainSw) mainSw.checked = state.availableOnly;
        renderFilterDrawerContent();
      });
    }

    const kilatSw = document.getElementById('drawer-kilat-switch');
    if (kilatSw) {
      kilatSw.addEventListener('change', function () {
        fd.kilat10Only = kilatSw.checked;
        renderFilterDrawerContent();
      });
    }

    document.getElementById('btn-drawer-reset').addEventListener('click', function () {
      resetAllFilters();
      renderFilterDrawerContent();
    });

    document.getElementById('btn-drawer-apply').addEventListener('click', function () {
      closeFilterDrawer();
      renderCatalog();
    });
  }

  function openFilterDrawer(triggerEl) {
    state.lastFocusedTrigger = triggerEl || document.activeElement;
    const backdrop = document.getElementById('filter-drawer-backdrop');
    if (!backdrop) return;
    renderFilterDrawerContent();
    backdrop.classList.remove('hidden');
    setBackgroundInert(true);
    const closeBtn = document.getElementById('btn-close-filter');
    if (closeBtn) closeBtn.focus();
  }

  function closeFilterDrawer() {
    const backdrop = document.getElementById('filter-drawer-backdrop');
    if (backdrop) backdrop.classList.add('hidden');
    setBackgroundInert(false);
    if (state.lastFocusedTrigger && typeof state.lastFocusedTrigger.focus === 'function') {
      state.lastFocusedTrigger.focus();
    }
  }

  function resetAllFilters() {
    state.activeCategory = 'ALL';
    state.activeSessionFilter = 'all';
    state.searchQuery = '';
    state.availableOnly = false;
    state.sortMode = 'featured';
    state.filterDrawer.categories9 = [];
    state.filterDrawer.minDiscount = 0;
    state.filterDrawer.priceMin = '';
    state.filterDrawer.priceMax = '';
    state.filterDrawer.kilat10Only = false;

    const searchInp = document.getElementById('catalog-search');
    const toggleAvail = document.getElementById('toggle-available-only');
    const sortSel = document.getElementById('sort-select');
    if (searchInp) searchInp.value = '';
    if (toggleAvail) toggleAvail.checked = false;
    if (sortSel) sortSel.value = 'featured';
    if (typeof App.syncFilterPillStates === 'function') {
      App.syncFilterPillStates();
    }
    renderCatalog();
  }

  function renderActiveFilterSummary() {
    const bar = document.getElementById('active-filter-summary');
    if (!bar) return;
    const chips = [];
    if (state.activeCategory !== 'ALL') chips.push('Kategori: ' + state.activeCategory);
    if (state.filterDrawer.categories9.length > 0) {
      const labels = state.filterDrawer.categories9.map(function (k) {
        const found = App.CATEGORIES_9.find(function (c) { return c.key === k; });
        return found ? found.label : k;
      });
      chips.push('Katalog: ' + labels.join(', '));
    }
    if (state.activeSessionFilter !== 'all') chips.push('Sesi: ' + state.activeSessionFilter);
    if (state.availableOnly) chips.push('Tersedia saja');
    if (state.filterDrawer.minDiscount > 0) chips.push('Diskon >= ' + state.filterDrawer.minDiscount + '%');
    if (state.filterDrawer.priceMin) chips.push('Min ' + u.formatRupiah(state.filterDrawer.priceMin));
    if (state.filterDrawer.priceMax) chips.push('Maks ' + u.formatRupiah(state.filterDrawer.priceMax));
    if (state.filterDrawer.kilat10Only) chips.push('Syarat KILAT10');
    if (state.searchQuery) chips.push('Cari: "' + state.searchQuery + '"');

    if (chips.length === 0) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }

    bar.classList.remove('hidden');
    bar.innerHTML =
      '<div class="filter-summary-chips">' +
      '<strong>Filter Aktif:</strong>' +
      chips.map(function (c) { return '<span class="filter-chip-active">' + u.escapeHtml(c) + '</span>'; }).join('') +
      '</div>' +
      '<button type="button" id="btn-clear-summary-filters" class="btn btn-soft">Atur Ulang Filter</button>';

    document.getElementById('btn-clear-summary-filters').addEventListener('click', resetAllFilters);
  }

  function renderStockReminderBanner() {
    const banner = document.getElementById('stock-reminder-banner');
    if (!banner) return;
    if (state.stockReminders.size === 0) {
      banner.classList.add('hidden');
      banner.textContent = '';
      return;
    }
    const names = [];
    state.stockReminders.forEach(function (pid) {
      const prod = state.products.find(function (p) { return p.id === pid; });
      if (prod) names.push(prod.name);
    });
    if (names.length === 0) {
      banner.classList.add('hidden');
      return;
    }
    banner.classList.remove('hidden');
    banner.textContent = 'PENGINGAT STOK AKTIF (TERSIMPAN): ' + names.join(', ') + '. Anda akan diberitahu saat kuota dikembalikan.';
  }

  function renderCatalog() {
    const grid = document.getElementById('product-grid');
    if (!grid) return;

    renderActiveFilterSummary();
    renderStockReminderBanner();

    if (state.isLoadingProducts && state.products.length === 0) {
      grid.setAttribute('aria-busy', 'true');
      grid.innerHTML =
        '<p class="sr-only">Memuat kurasi produk...</p>' +
        [1, 2, 3, 4].map(function () {
          return '<div class="skeleton-card" aria-hidden="true"><div class="sk-media"></div><div class="sk-line sk-w80"></div><div class="sk-line sk-w50"></div><div class="sk-line sk-w40"></div><div class="sk-btn"></div></div>';
        }).join('');
      return;
    }

    grid.setAttribute('aria-busy', 'false');

    if (state.products.length === 0 && (state.isOffline || state.networkError)) {
      grid.innerHTML =
        '<div class="empty-state-card" style="grid-column:1/-1;">' +
        '<p class="empty-title">Jaringan Sedang Tidak Stabil</p>' +
        '<p class="empty-desc">Keranjang, alamat, pengingat, dan riwayat pesanan tersimpan aman di perangkat Anda. Silakan muat ulang kurasi.</p>' +
        '<button type="button" class="btn btn-primary" id="btn-retry-offline">Muat Ulang Kurasi</button>' +
        '</div>';
      const retryBtn = document.getElementById('btn-retry-offline');
      if (retryBtn) {
        retryBtn.addEventListener('click', function () {
          if (typeof App.refreshAll === 'function') App.refreshAll();
        });
      }
      return;
    }

    const filtered = u.getFilteredProducts();
    if (filtered.length === 0) {
      grid.innerHTML =
        '<div class="empty-state-card" style="grid-column:1/-1;">' +
        '<p class="empty-title">Produk Tidak Ditemukan</p>' +
        '<p class="empty-desc">Tidak ada kurasi flash sale yang cocok dengan kombinasi filter atau kategori Anda saat ini.</p>' +
        '<button type="button" class="btn btn-primary" id="btn-reset-filters">Atur Ulang Filter</button>' +
        '</div>';
      const resetBtn = document.getElementById('btn-reset-filters');
      if (resetBtn) resetBtn.addEventListener('click', resetAllFilters);
      return;
    }

    grid.innerHTML = '';
    filtered.forEach(function (product, idx) {
      const stock = Number(product.stock);
      const initialStock = Math.max(1, Number(product.initial_stock || stock || 1));
      const reservedCount = Math.max(0, initialStock - stock);
      const stockRatio = Math.min(100, Math.max(0, Math.round((stock / initialStock) * 100)));
      const isSoldOut = stock <= 0;
      const isLowStock = stock > 0 && stock <= 50;
      const isEnded = u.isProductSaleEnded(product);
      const discountPct = u.computeDiscountPercent(product);
      const origPrice = u.computeReferenceOriginalPrice(product);

      const card = document.createElement('article');
      card.className = 'product-card';

      const mediaWrap = document.createElement('div');
      mediaWrap.className = 'card-media-wrap';

      const img = document.createElement('img');
      img.src = u.resolveCdnImageUrl(product.image_path);
      img.alt = product.name;
      img.width = 640;
      img.height = 480;
      if (idx === 0) img.setAttribute('fetchpriority', 'high');
      else img.loading = 'lazy';
      img.addEventListener('error', function () {
        const fallback = u.resolveLocalFallbackUrl(product.image_path);
        if (!img.src.endsWith(fallback)) img.src = fallback;
      });
      mediaWrap.appendChild(img);

      const topBar = document.createElement('div');
      topBar.className = 'card-badges-top';
      const leftBadges = document.createElement('div');
      leftBadges.className = 'card-badges-left';

      if (isEnded) {
        const normBadge = document.createElement('span');
        normBadge.className = 'badge-pill badge-normal-price';
        normBadge.textContent = 'HARGA NORMAL';
        leftBadges.appendChild(normBadge);
      } else {
        if (isLowStock) {
          const urgBadge = document.createElement('span');
          urgBadge.className = 'badge-pill badge-urgency';
          urgBadge.textContent = 'SISA ' + stock + ' UNIT';
          leftBadges.appendChild(urgBadge);
        }
        const discBadge = document.createElement('span');
        discBadge.className = 'badge-pill badge-discount';
        discBadge.textContent = '-' + discountPct + '%';
        leftBadges.appendChild(discBadge);
      }

      const wishBtn = document.createElement('button');
      wishBtn.type = 'button';
      wishBtn.className = 'btn-wish';
      const wished = state.wishlist.has(product.id);
      wishBtn.setAttribute('aria-pressed', String(wished));
      wishBtn.setAttribute('aria-label', 'Simpan produk ke favorit');
      wishBtn.textContent = wished ? '♥' : '♡';
      wishBtn.addEventListener('click', function () {
        if (state.wishlist.has(product.id)) state.wishlist.delete(product.id);
        else state.wishlist.add(product.id);
        u.saveWishlist();
        renderCatalog();
      });

      topBar.appendChild(leftBadges);
      topBar.appendChild(wishBtn);
      mediaWrap.appendChild(topBar);

      if (isSoldOut) {
        const soldOverlay = document.createElement('div');
        soldOverlay.className = 'soldout-overlay';
        const soldPill = document.createElement('span');
        soldPill.className = 'soldout-pill';
        soldPill.textContent = 'STOK HABIS';
        soldOverlay.appendChild(soldPill);
        mediaWrap.appendChild(soldOverlay);
      }

      const titleBtn = document.createElement('button');
      titleBtn.type = 'button';
      titleBtn.className = 'card-title-btn';
      titleBtn.textContent = product.name;
      titleBtn.addEventListener('click', function () {
        openProductDetailModal(product, titleBtn);
      });

      const priceBlock = document.createElement('div');
      priceBlock.className = 'card-price-block';
      const curSpan = document.createElement('span');
      curSpan.className = 'price-current';
      curSpan.textContent = u.formatRupiah(isEnded ? origPrice : product.price);
      priceBlock.appendChild(curSpan);
      if (!isEnded) {
        const origSpan = document.createElement('span');
        origSpan.className = 'price-original';
        origSpan.textContent = u.formatRupiah(origPrice);
        priceBlock.appendChild(origSpan);
      }

      const metaLine = document.createElement('div');
      metaLine.className = 'card-meta-line';
      metaLine.textContent = product.sku + ' · Terpesan ' + reservedCount + ' dari ' + initialStock + ' unit';

      const progTrack = document.createElement('div');
      progTrack.className = 'progress-track';
      const progFill = document.createElement('div');
      progFill.className = 'progress-fill ' + (isLowStock || isSoldOut ? 'terracotta' : 'moss');
      progFill.style.width = (isSoldOut ? 0 : Math.max(8, stockRatio)) + '%';
      progTrack.appendChild(progFill);

      const stockRow = document.createElement('div');
      stockRow.className = 'card-stock-row';
      const leftSpan = document.createElement('span');
      leftSpan.className = isSoldOut || isLowStock ? 'stock-urgency-text' : 'stock-normal-text';
      leftSpan.textContent = isEnded
        ? 'Kembali ke harga reguler'
        : isSoldOut
          ? 'Kuota sesi habis'
          : isLowStock
            ? 'Tersisa ' + stock + ' unit'
            : 'Sisa ' + stock + ' unit';
      const rightSpan = document.createElement('span');
      rightSpan.className = 'stock-limit-text';
      rightSpan.textContent = 'Maks ' + product.max_per_user + '/akun';
      stockRow.appendChild(leftSpan);
      stockRow.appendChild(rightSpan);

      const actions = document.createElement('div');
      actions.className = 'card-actions';

      if (isSoldOut) {
        const remindBtn = document.createElement('button');
        remindBtn.type = 'button';
        const reminded = state.stockReminders.has(product.id);
        remindBtn.className = 'btn ' + (reminded ? 'btn-primary' : 'btn-soft') + ' full-width';
        remindBtn.style.gridColumn = '1 / -1';
        remindBtn.textContent = reminded ? '✓ Pengingat Aktif' : 'Notifikasi Saya';
        remindBtn.addEventListener('click', function () {
          if (state.stockReminders.has(product.id)) {
            state.stockReminders.delete(product.id);
          } else {
            state.stockReminders.add(product.id);
            showToast('Pengingat stok disimpan untuk ' + product.name + '.');
          }
          u.saveReminders();
          renderCatalog();
        });
        actions.appendChild(remindBtn);
      } else if (isEnded) {
        const endedBtn = document.createElement('button');
        endedBtn.type = 'button';
        endedBtn.className = 'btn btn-soft full-width';
        endedBtn.style.gridColumn = '1 / -1';
        endedBtn.disabled = true;
        endedBtn.textContent = 'Sesi berakhir';
        actions.appendChild(endedBtn);
      } else {
        const inCart = state.cart.has(product.id);
        const addCartBtn = document.createElement('button');
        addCartBtn.type = 'button';
        addCartBtn.className = 'btn ' + (inCart ? 'btn-primary' : 'btn-soft');
        addCartBtn.textContent = inCart ? '✓ Di Keranjang' : '+ Keranjang';
        addCartBtn.addEventListener('click', function () {
          addToCart(product, 1, 'Sage Matte');
        });

        const buyNowBtn = document.createElement('button');
        buyNowBtn.type = 'button';
        buyNowBtn.className = 'btn btn-primary';
        buyNowBtn.disabled = state.inFlightCheckout;
        buyNowBtn.textContent = 'Beli Kilat';
        buyNowBtn.addEventListener('click', function () {
          App.openCheckoutWizard(buyNowBtn, product);
        });

        actions.appendChild(addCartBtn);
        actions.appendChild(buyNowBtn);
      }

      card.appendChild(mediaWrap);
      card.appendChild(titleBtn);
      card.appendChild(priceBlock);
      card.appendChild(metaLine);
      card.appendChild(progTrack);
      card.appendChild(stockRow);
      card.appendChild(actions);
      grid.appendChild(card);
    });
  }

  function addToCart(product, qtyToAdd, variant) {
    const existing = state.cart.get(product.id);
    const currentQty = existing ? existing.quantity : 0;
    const maxAllowed = Math.min(Number(product.max_per_user || 1), Math.max(1, Number(product.stock || 1)));
    const nextQty = Math.min(maxAllowed, currentQty + qtyToAdd);
    if (nextQty <= 0) return;

    state.cart.set(product.id, {
      productId: product.id,
      quantity: nextQty,
      variant: variant || (existing && existing.variant) || 'Sage Matte',
      selected: existing ? existing.selected !== false : true,
    });

    u.saveCart();
    renderCatalog();
    renderCart();
    showToast(product.name + ' ditambahkan ke keranjang.');
  }

  function removeCartItemWithUndo(productId) {
    const removed = state.cart.get(productId);
    if (!removed) return;
    state.cart.delete(productId);
    u.saveCart();
    renderCatalog();
    renderCart();

    showToast('1 produk dihapus dari keranjang', {
      undoLabel: 'Urungkan',
      durationMs: 5000,
      onUndo: function () {
        state.cart.set(productId, removed);
        u.saveCart();
        renderCatalog();
        renderCart();
      },
    });
  }

  function changeCartQty(productId, delta) {
    const entry = state.cart.get(productId);
    if (!entry) return;
    const product = state.products.find(function (p) { return p.id === productId; });
    const maxAllowed = product ? Math.min(Number(product.max_per_user || 1), Math.max(1, Number(product.stock || 1))) : 2;
    const nextQty = entry.quantity + delta;
    if (nextQty <= 0) {
      removeCartItemWithUndo(productId);
      return;
    }
    if (nextQty <= maxAllowed) {
      entry.quantity = nextQty;
      state.cart.set(productId, entry);
      u.saveCart();
      renderCatalog();
      renderCart();
    }
  }

  function calculateCartSummary() {
    let totalUnitsAll = 0;
    let selectedUnits = 0;
    let subtotal = 0;
    let selectedItems = 0;

    state.cart.forEach(function (entry) {
      const product = state.products.find(function (p) { return p.id === entry.productId; });
      if (product) {
        totalUnitsAll += entry.quantity;
        if (entry.selected !== false) {
          selectedItems += 1;
          selectedUnits += entry.quantity;
          subtotal += Number(product.price) * entry.quantity;
        }
      }
    });

    return { totalUnitsAll, totalUnits: selectedUnits, selectedItems, subtotal, total: subtotal };
  }

  function renderCart() {
    const summary = calculateCartSummary();
    const elHeaderCount = document.getElementById('header-cart-count');
    const elTitleCount = document.getElementById('cart-count-title');
    const elSummaryCount = document.getElementById('summary-item-count');
    const elSub = document.getElementById('summary-subtotal');
    const elTotal = document.getElementById('summary-total');
    const elBtnAmount = document.getElementById('btn-checkout-amount');
    const elBtnCheckout = document.getElementById('btn-checkout-cart');
    const elSelectBar = document.getElementById('cart-select-bar');
    const elSelectAll = document.getElementById('cart-select-all');
    const elSelectAllLabel = document.getElementById('cart-select-all-label');
    const elList = document.getElementById('cart-items-list');

    if (elHeaderCount) elHeaderCount.textContent = String(summary.totalUnitsAll);
    if (elTitleCount) elTitleCount.textContent = String(summary.totalUnitsAll);
    if (elSummaryCount) elSummaryCount.textContent = String(summary.totalUnits);
    if (elSub) elSub.textContent = u.formatRupiah(summary.subtotal);
    if (elTotal) elTotal.textContent = u.formatRupiah(summary.total);
    if (elBtnAmount) elBtnAmount.textContent = u.formatRupiah(summary.total);
    if (elBtnCheckout) elBtnCheckout.disabled = summary.totalUnits === 0 || state.inFlightCheckout;

    const cartEntries = Array.from(state.cart.values());
    if (elSelectBar) elSelectBar.classList.toggle('hidden', cartEntries.length === 0);
    if (elSelectAll && elSelectAllLabel) {
      const checkedCount = cartEntries.filter(function (e) { return e.selected !== false; }).length;
      elSelectAll.checked = cartEntries.length > 0 && checkedCount === cartEntries.length;
      elSelectAllLabel.textContent = 'Pilih Semua (' + checkedCount + ' dari ' + cartEntries.length + ')';
    }

    if (!elList) return;

    if (cartEntries.length === 0) {
      const recs = state.products.filter(function (p) { return Number(p.stock) > 0 && !u.isProductSaleEnded(p); }).slice(0, 3);
      elList.innerHTML =
        '<div class="empty-state-card">' +
        '<p class="empty-title">Keranjang Masih Kosong</p>' +
        '<p class="empty-desc">Temukan kurasi produk rumah, elektronik, dan gaya hidup berdiskon spesial hari ini.</p>' +
        '<button type="button" id="btn-empty-explore" class="btn btn-primary">Jelajahi Flash-Sale</button>' +
        (recs.length > 0
          ? '<div class="curated-recs-grid">' +
            '<p class="field-label" style="margin:6px 0 0;">Rekomendasi Kurasi Flash Sale Hari Ini:</p>' +
            recs.map(function (r) {
              return '<div class="curated-rec-row">' +
                '<div class="curated-rec-copy"><strong class="curated-rec-name">' + u.escapeHtml(r.name) + '</strong><span style="font-size:0.76rem;color:var(--brand-primary);font-weight:700;">' + u.escapeHtml(u.formatRupiah(r.price)) + '</span></div>' +
                '<button type="button" class="btn btn-soft" data-rec-add="' + r.id + '">+ Keranjang</button>' +
                '</div>';
            }).join('') +
            '</div>'
          : '') +
        '</div>';

      const exploreBtn = document.getElementById('btn-empty-explore');
      if (exploreBtn) {
        exploreBtn.addEventListener('click', function () {
          closeCartDrawer();
          if (typeof App.navigateToView === 'function') App.navigateToView('home');
        });
      }
      elList.querySelectorAll('[data-rec-add]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          const pid = Number(btn.getAttribute('data-rec-add'));
          const prod = state.products.find(function (p) { return p.id === pid; });
          if (prod) addToCart(prod, 1, 'Sage Matte');
        });
      });
      return;
    }

    elList.innerHTML = '';
    cartEntries.forEach(function (entry) {
      const product = state.products.find(function (p) { return p.id === entry.productId; });
      if (!product) return;

      const item = document.createElement('div');
      item.className = 'cart-item';

      const checkLabel = document.createElement('label');
      checkLabel.className = 'checkbox-label';
      checkLabel.setAttribute('aria-label', 'Pilih ' + product.name);
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'cart-item-check';
      cb.checked = entry.selected !== false;
      cb.addEventListener('change', function () {
        entry.selected = cb.checked;
        state.cart.set(entry.productId, entry);
        u.saveCart();
        renderCart();
      });
      checkLabel.appendChild(cb);

      const thumb = document.createElement('img');
      thumb.className = 'cart-item-thumb';
      thumb.src = u.resolveCdnImageUrl(product.image_path);
      thumb.alt = product.name;
      thumb.width = 52;
      thumb.height = 52;
      thumb.addEventListener('error', function () {
        thumb.src = u.resolveLocalFallbackUrl(product.image_path);
      });

      const content = document.createElement('div');
      content.className = 'cart-item-content';

      const topRow = document.createElement('div');
      topRow.className = 'cart-item-top-row';

      const title = document.createElement('p');
      title.className = 'cart-item-title';
      title.textContent = product.name;

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'btn-qty-delete';
      btnDel.setAttribute('aria-label', 'Hapus ' + product.name);
      btnDel.textContent = '✕';
      btnDel.addEventListener('click', function () {
        removeCartItemWithUndo(product.id);
      });

      topRow.appendChild(title);
      topRow.appendChild(btnDel);

      const meta = document.createElement('div');
      meta.className = 'cart-item-meta';
      meta.textContent = 'Varian: ' + entry.variant + ' · Sisa ' + product.stock + ' unit';

      const bottom = document.createElement('div');
      bottom.className = 'cart-item-bottom';

      const price = document.createElement('span');
      price.className = 'cart-item-price';
      price.textContent = u.formatRupiah(Number(product.price) * entry.quantity);

      const stepper = document.createElement('div');
      stepper.className = 'qty-stepper';

      const btnDec = document.createElement('button');
      btnDec.type = 'button';
      btnDec.className = 'btn-qty';
      btnDec.setAttribute('aria-label', 'Kurangi jumlah ' + product.name);
      btnDec.textContent = '−';
      btnDec.addEventListener('click', function () {
        changeCartQty(product.id, -1);
      });

      const qtyVal = document.createElement('span');
      qtyVal.className = 'qty-value';
      qtyVal.textContent = String(entry.quantity);

      const btnInc = document.createElement('button');
      btnInc.type = 'button';
      btnInc.className = 'btn-qty';
      btnInc.setAttribute('aria-label', 'Tambah jumlah ' + product.name);
      btnInc.textContent = '+';
      btnInc.disabled = entry.quantity >= Math.min(Number(product.max_per_user), Number(product.stock));
      btnInc.addEventListener('click', function () {
        changeCartQty(product.id, 1);
      });

      stepper.appendChild(btnDec);
      stepper.appendChild(qtyVal);
      stepper.appendChild(btnInc);

      bottom.appendChild(price);
      bottom.appendChild(stepper);

      content.appendChild(topRow);
      content.appendChild(meta);
      content.appendChild(bottom);

      item.appendChild(checkLabel);
      item.appendChild(thumb);
      item.appendChild(content);
      elList.appendChild(item);
    });
  }

  function applyVoucherCode(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    state.activeVoucherCode = code;
    if (code && App.VOUCHERS[code]) {
      state.claimedVouchers.add(code);
    }
    u.saveVouchers();

    const btnClaim = document.getElementById('btn-claim-kilat10');
    const isKilat = code === 'KILAT10';
    if (btnClaim) {
      btnClaim.classList.toggle('active', isKilat);
      btnClaim.setAttribute('aria-pressed', String(isKilat));
      btnClaim.textContent = isKilat ? '✓ Disimpan' : 'Simpan KILAT10';
    }
    renderCart();
  }

  function openProductDetailModal(product, triggerEl) {
    openModal('TEDUH · Kurasi ' + product.sku, triggerEl);
    const body = document.getElementById('modal-body');
    const origPrice = u.computeReferenceOriginalPrice(product);
    const discountPct = u.computeDiscountPercent(product);
    const stock = Number(product.stock);
    const initialStock = Math.max(1, Number(product.initial_stock || stock || 1));
    const reservedCount = Math.max(0, initialStock - stock);
    const isEnded = u.isProductSaleEnded(product);
    const maxQty = Math.max(1, Math.min(Number(product.max_per_user || 1), Math.max(1, stock)));
    const catObj = App.CATEGORIES_9.find(function (c) { return c.key === u.inferCategory9(product); });
    const reviews = state.reviewsByProductId[product.sku] || [];

    let selectedVariant = App.VARIANTS[0];
    let selectedQty = 1;
    let activeThumb = 0;

    function renderPdp() {
      const imgUrl = u.resolveCdnImageUrl(product.image_path);
      const fallbackUrl = u.resolveLocalFallbackUrl(product.image_path);

      body.innerHTML =
        '<p class="card-meta-line" style="margin:0;">Beranda / ' + u.escapeHtml(catObj ? catObj.label : 'Kurasi') + ' / ' + u.escapeHtml(product.name) + '</p>' +
        '<div class="pdp-grid">' +
        '<div>' +
        '<div class="card-media-wrap" style="border:1px solid var(--border-subtle);">' +
        '<img id="modal-prod-img" src="' + u.escapeHtml(imgUrl) + '" alt="' + u.escapeHtml(product.name) + '" width="640" height="480" />' +
        '</div>' +
        '<div class="pdp-thumb-row">' +
        App.VARIANTS.map(function (v, idx) {
          return '<button type="button" class="pdp-thumb-btn' + (activeThumb === idx ? ' active' : '') + '" data-pdp-thumb="' + idx + '">' +
            '<img src="' + u.escapeHtml(imgUrl) + '" alt="" width="36" height="36" />' +
            '<span>' + (idx + 1) + '/3 · ' + u.escapeHtml(v) + '</span>' +
            '</button>';
        }).join('') +
        '</div>' +
        '</div>' +
        '<div style="display:grid;gap:12px;">' +
        '<span class="badge-pill badge-discount" style="justify-self:start;">' + (isEnded ? 'HARGA NORMAL' : 'HEMAT ' + discountPct + '%') + ' · ' + u.escapeHtml(product.sku) + '</span>' +
        '<h3 style="margin:0;font-size:1.25rem;">' + u.escapeHtml(product.name) + '</h3>' +
        '<p style="margin:0;color:var(--ink-secondary);font-size:0.9rem;">' + u.escapeHtml(product.description || '') + '</p>' +
        '<div class="card-price-block">' +
        '<span class="price-current" style="font-size:1.35rem;">' + u.escapeHtml(u.formatRupiah(isEnded ? origPrice : product.price)) + '</span>' +
        (!isEnded ? '<span class="price-original">' + u.escapeHtml(u.formatRupiah(origPrice)) + '</span>' : '') +
        '</div>' +
        '<div class="shipping-progress-box">' +
        '<strong>Terpesan ' + reservedCount + ' dari ' + initialStock + ' unit · Tersisa ' + stock + ' unit</strong>' +
        '<div style="font-size:0.8rem;color:var(--ink-secondary);margin-top:2px;">Batas maks. ' + product.max_per_user + ' unit/akun · Kunci stok checkout 10 menit</div>' +
        '</div>' +
        '<div>' +
        '<p class="field-label" style="margin:0 0 6px;">Pilih Varian Warna:</p>' +
        '<div class="variant-chips">' +
        App.VARIANTS.map(function (v) {
          const act = selectedVariant === v;
          return '<button type="button" class="variant-chip' + (act ? ' active' : '') + '" data-pdp-var="' + u.escapeHtml(v) + '" aria-pressed="' + act + '">' + u.escapeHtml(v) + '</button>';
        }).join('') +
        '</div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
        '<span class="field-label">Jumlah Pembelian:</span>' +
        '<div class="qty-stepper">' +
        '<button type="button" id="pdp-qty-dec" class="btn-qty" aria-label="Kurangi jumlah"' + (selectedQty <= 1 ? ' disabled' : '') + '>-</button>' +
        '<span id="pdp-qty-val" class="qty-value" data-qty="' + selectedQty + '">' + selectedQty + '</span>' +
        '<button type="button" id="pdp-qty-inc" class="btn-qty" aria-label="Tambah jumlah"' + (selectedQty >= maxQty ? ' disabled' : '') + '>+</button>' +
        '</div>' +
        '</div>' +
        '<div style="display:flex;gap:10px;flex-wrap:wrap;">' +
        '<button type="button" class="btn btn-soft" id="modal-btn-add-cart"' + (stock <= 0 || isEnded ? ' disabled' : '') + '>+ Keranjang</button>' +
        '<button type="button" class="btn btn-primary" id="modal-btn-buy-now"' + (stock <= 0 || isEnded ? ' disabled' : '') + '>Beli Sekarang</button>' +
        '</div>' +
        '</div>' +
        '</div>' +
        '<div class="pdp-specs-grid">' +
        '<div class="pdp-box">' +
        '<strong>Spesifikasi Produk</strong>' +
        '<span class="card-meta-line">SKU Resmi: ' + u.escapeHtml(product.sku) + '</span>' +
        '<span class="card-meta-line">Kuota Sesi: ' + initialStock + ' unit (Maks ' + product.max_per_user + '/akun)</span>' +
        '<span class="card-meta-line">Pengiriman: Gudang TEDUH, Jakarta</span>' +
        '</div>' +
        '<div class="pdp-box">' +
        '<strong>Ulasan Sesi Lokal (Tersimpan di Perangkat Anda)</strong>' +
        (reviews.length === 0
          ? '<span class="card-meta-line">Belum ada ulasan lokal untuk SKU ini. Kirim ulasan melalui menu Lacak Pesanan setelah pembayaran lunas.</span>'
          : reviews.map(function (rv) {
              return '<div style="border-top:1px solid var(--border-subtle);padding-top:6px;">' +
                '<strong style="font-size:0.8rem;">' + u.escapeHtml(rv.userId) + ' · ' + rv.rating + '/5 Bintang</strong>' +
                '<p style="margin:2px 0 0;font-size:0.8rem;color:var(--ink-secondary);">' + u.escapeHtml(rv.text) + '</p>' +
                '</div>';
            }).join('')) +
        '</div>' +
        '</div>';

      const modalImg = document.getElementById('modal-prod-img');
      if (modalImg) {
        modalImg.addEventListener('error', function () {
          modalImg.src = fallbackUrl;
        });
      }
      body.querySelectorAll('img').forEach(function (im) {
        im.addEventListener('error', function () { im.src = fallbackUrl; });
      });

      body.querySelectorAll('[data-pdp-thumb]').forEach(function (tb) {
        tb.addEventListener('click', function () {
          activeThumb = Number(tb.getAttribute('data-pdp-thumb') || 0);
          selectedVariant = App.VARIANTS[activeThumb] || App.VARIANTS[0];
          renderPdp();
        });
      });

      body.querySelectorAll('[data-pdp-var]').forEach(function (vb) {
        vb.addEventListener('click', function () {
          selectedVariant = vb.getAttribute('data-pdp-var') || App.VARIANTS[0];
          activeThumb = Math.max(0, App.VARIANTS.indexOf(selectedVariant));
          renderPdp();
        });
      });

      document.getElementById('pdp-qty-dec').addEventListener('click', function () {
        if (selectedQty > 1) {
          selectedQty -= 1;
          renderPdp();
        }
      });

      document.getElementById('pdp-qty-inc').addEventListener('click', function () {
        if (selectedQty < maxQty) {
          selectedQty += 1;
          renderPdp();
        }
      });

      document.getElementById('modal-btn-add-cart').addEventListener('click', function () {
        addToCart(product, selectedQty, selectedVariant);
        closeModal();
      });

      document.getElementById('modal-btn-buy-now').addEventListener('click', function () {
        state.cart.set(product.id, {
          productId: product.id,
          quantity: selectedQty,
          variant: selectedVariant,
          selected: true,
        });
        u.saveCart();
        renderCart();
        closeModal();
        if (typeof App.openCheckoutWizard === 'function') {
          App.openCheckoutWizard(triggerEl);
        }
      });
    }

    renderPdp();
  }

  App.ui = {
    openModal: openModal,
    closeModal: closeModal,
    trapFocusKeydown: trapFocusKeydown,
    showToast: showToast,
    openCartDrawer: openCartDrawer,
    closeCartDrawer: closeCartDrawer,
    openFilterDrawer: openFilterDrawer,
    closeFilterDrawer: closeFilterDrawer,
    resetAllFilters: resetAllFilters,
    renderCatalog: renderCatalog,
    renderCart: renderCart,
    addToCart: addToCart,
    applyVoucherCode: applyVoucherCode,
    calculateCartSummary: calculateCartSummary,
    openProductDetailModal: openProductDetailModal,
  };
})(window);
