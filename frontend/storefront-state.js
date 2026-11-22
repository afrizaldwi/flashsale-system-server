'use strict';

(function (global) {
  const POLL_INTERVAL_MS = 1000;

  const STORAGE_KEYS = {
    theme: 'teduh_theme',
    user: 'teduh_user_v1',
    cart: 'teduh_cart_v1',
    orders: 'teduh_orders_v1',
    reminders: 'teduh_reminders_v1',
    wishlist: 'teduh_wishlist_v1',
    addresses: 'teduh_addresses_v1',
    vouchers: 'teduh_vouchers_v1',
    prefs: 'teduh_prefs_v1',
    reviews: 'teduh_reviews_v1',
  };

  // TEDUHGRATIS provides Rp20.000 shipping subsidy with Rp150.000 minimum spend
  const VOUCHERS = {
    KILAT10: {
      code: 'KILAT10',
      type: 'discount',
      discount: 20000,
      minSpend: 150000,
      badge: 'Diskon Rp20.000',
      label: 'Ekstra diskon 10% (maks. Rp20.000) untuk min. belanja Rp150.000.',
    },
    TEDUHGRATIS: {
      code: 'TEDUHGRATIS',
      type: 'shipping',
      discount: 20000,
      minSpend: 150000,
      badge: 'Ongkir Rp20.000',
      label: 'Subsidi ongkir hingga Rp20.000 untuk semua layanan. Min. belanja Rp150.000.',
    },
    RUMAH35: {
      code: 'RUMAH35',
      type: 'discount',
      discount: 35000,
      minSpend: 500000,
      badge: 'Potongan Rp35.000',
      label: 'Khusus min. transaksi Rp500.000 per pesanan.',
    },
    QRIS15: {
      code: 'QRIS15',
      type: 'info',
      discount: 0,
      minSpend: 100000,
      badge: 'Promo QRIS / VA',
      label: 'Catatan promo pembayaran menggunakan QRIS Instan atau Virtual Account.',
    },
  };

  const CATEGORIES_9 = [
    { key: 'RUMAH_DAPUR', label: 'Rumah & Dapur', homeGroup: 'RUMAH', desc: 'Peralatan masak dan perlengkapan dapur harian' },
    { key: 'DAPUR_SEDUH', label: 'Dapur & Seduh', homeGroup: 'RUMAH', desc: 'Wadah penyimpanan, toples bambu, dan seduh' },
    { key: 'ELEKTRONIK_RUMAH', label: 'Elektronik Rumah', homeGroup: 'ELEKTRONIK', desc: 'Gawai, laptop kerja, dan audio peredam bising' },
    { key: 'DEKOR_LAMPU', label: 'Dekor & Lampu', homeGroup: 'ELEKTRONIK', desc: 'Pencahayaan taman dan aksen ruang hangat' },
    { key: 'FESYEN_TEKSTIL', label: 'Fesyen & Tekstil', homeGroup: 'TEKSTIL', desc: 'Selimut motif botani dan bantal linen' },
    { key: 'PERAWATAN_DIRI', label: 'Perawatan Diri', homeGroup: 'TEKSTIL', desc: 'Aromaterapi ruang dan perawatan tenang' },
    { key: 'HOBI_TANAMAN', label: 'Hobi & Tanaman', homeGroup: 'RUMAH', desc: 'Pot keramik, alat berkebun, dan aksesori' },
    { key: 'OLAHRAGA_SANTAI', label: 'Olahraga & Santai', homeGroup: 'TEKSTIL', desc: 'Matras dan perlengkapan relaksasi rumah' },
    { key: 'BAYI_HEWAN', label: 'Bayi & Hewan', homeGroup: 'RUMAH', desc: 'Perlengkapan rumah ramah keluarga' },
  ];

  const COURIERS = [
    {
      id: 'reguler',
      name: 'Reguler Hemat (2-3 Hari)',
      desc: 'Estimasi tiba 2-3 hari, mendukung COD',
      cost: 10000,
      supportsCod: true,
    },
    {
      id: 'instan',
      name: 'Instan Kurir (3 Jam Tiba)',
      desc: 'Dikirim hari ini dengan garansi pengantaran cepat',
      cost: 32000,
      supportsCod: false,
    },
    {
      id: 'kargo',
      name: 'Kargo Ekonomis (4-6 Hari)',
      desc: 'Cocok untuk paket rumah tangga dan pecah belah',
      cost: 18000,
      supportsCod: false,
    },
  ];

  const PAYMENT_METHODS = [
    { id: 'QRIS', name: 'QRIS' },
    { id: 'BANK_TRANSFER', name: 'Transfer Bank' },
    { id: 'E_WALLET', name: 'Dompet Digital' },
  ];

  const VARIANTS = ['Sage Matte', 'Terakota', 'Pine Teal'];

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function readStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore private-mode or quota storage errors
    }
  }

  function generateUuidV4() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function formatRupiah(amount) {
    return 'Rp' + Math.max(0, Math.round(Number(amount || 0))).toLocaleString('id-ID');
  }


  const state = {
    serverTimeOffsetMs: 0,
    products: [],
    isLoadingProducts: true,
    isOffline: typeof navigator !== 'undefined' ? navigator.onLine === false : false,
    networkError: '',
    inFlightCheckout: false,
    activeView: 'home',
    activeCategory: 'ALL',
    activeSessionFilter: 'all',
    activeOrderFilter: 'ALL',
    searchQuery: '',
    availableOnly: false,
    sortMode: 'featured',
    filterDrawer: {
      categories9: [],
      minDiscount: 0,
      priceMin: '',
      priceMax: '',
      kilat10Only: false,
    },
    activeVoucherCode: 'KILAT10',
    claimedVouchers: new Set(['KILAT10']),
    cart: new Map(),
    demoUsers: [],
    wishlist: new Set(),
    stockReminders: new Set(),
    upcomingReminders: new Set(),
    orders: new Map(),
    pollTimers: new Map(),
    countdownTimers: new Map(),
    authTokens: new Map(),
    authInFlight: new Map(),
    lastFocusedTrigger: null,
    user: {
      userId: 'nadia-01',
      displayName: 'nadia-01',
      contact: '',
      verified: false,
      isGuest: false,
    },
    prefs: {
      auto1800Reminder: false,
      stockAlertEnabled: true,
      autoDarkMode: false,
    },
    addresses: [
      {
        id: 'addr-default-1',
        label: 'Alamat Utama',
        recipient: 'nadia-01',
        phone: '081284903321',
        region: 'DKI Jakarta, Jakarta Selatan, Kebayoran Baru',
        street: 'Jl. Taman Senopati No. 18',
        postalCode: '12190',
        isPrimary: true,
      },
    ],
    selectedAddressId: 'addr-default-1',
    checkoutDraft: {
      step: 1,
      courierId: 'reguler',
      insurance: true,
      doubleBox: false,
      paymentMethod: 'QRIS',
    },
    reviewsByProductId: {},
  };

  function getServerNowMs() {
    return Date.now() + state.serverTimeOffsetMs;
  }

  function inferCategory(product) {
    const sku = String(product.sku || '').toUpperCase();
    const name = String(product.name || '').toUpperCase();
    if (sku.includes('PHONE') || sku.includes('LAPTOP') || sku.includes('HEADSET') || sku.includes('LAMPU') || name.includes('HEADSET') || name.includes('LAPTOP')) {
      return 'ELEKTRONIK';
    }
    if (sku.includes('SELIMUT') || sku.includes('BANTAL') || name.includes('SELIMUT') || name.includes('BANTAL')) {
      return 'TEKSTIL';
    }
    return 'RUMAH';
  }

  function inferCategory9(product) {
    const sku = String(product.sku || '').toUpperCase();
    if (sku.includes('TOPLES')) return 'DAPUR_SEDUH';
    if (sku.includes('PANCI')) return 'RUMAH_DAPUR';
    if (sku.includes('LAMPU')) return 'DEKOR_LAMPU';
    if (sku.includes('SELIMUT') || sku.includes('BANTAL')) return 'FESYEN_TEKSTIL';
    if (sku.includes('PHONE') || sku.includes('LAPTOP') || sku.includes('HEADSET')) return 'ELEKTRONIK_RUMAH';
    return 'RUMAH_DAPUR';
  }

  function computeReferenceOriginalPrice(product) {
    return Math.round((Number(product.price) * 1.42) / 1000) * 1000;
  }

  function computeDiscountPercent(product) {
    const orig = computeReferenceOriginalPrice(product);
    if (!orig || orig <= product.price) return 30;
    return Math.round(((orig - product.price) / orig) * 100);
  }

  function isProductSaleEnded(product) {
    if (state.activeSessionFilter === 'ended') return true;
    if (!product || !product.sale_end_at) return false;
    const endMs = new Date(product.sale_end_at).getTime();
    return !Number.isNaN(endMs) && getServerNowMs() > endMs;
  }

  function resolveCdnImageUrl(imagePath) {
    const safePath = String(imagePath || '');
    if (!/^\/assets\/product-images\/[a-zA-Z0-9._-]+\.webp$/.test(safePath)) {
      return '/seed-images/panci-sage.webp';
    }
    return safePath;
  }

  function resolveLocalFallbackUrl(imagePath) {
    if (!imagePath) return '/seed-images/panci-sage.webp';
    const parts = imagePath.split('/');
    const fileName = parts[parts.length - 1] || 'panci-sage.webp';
    return '/seed-images/' + fileName.replace(/-v[0-9]+(?=\.webp$)/, '');
  }

  function getCategory9Counts() {
    const counts = {};
    CATEGORIES_9.forEach(function (cat) {
      counts[cat.key] = 0;
    });
    state.products.forEach(function (p) {
      const k = inferCategory9(p);
      counts[k] = (counts[k] || 0) + 1;
    });
    return counts;
  }

  function getFilteredProducts() {
    const fd = state.filterDrawer;
    const minP = fd.priceMin !== '' ? Number(fd.priceMin) : null;
    const maxP = fd.priceMax !== '' ? Number(fd.priceMax) : null;

    const list = state.products
      .filter(function (product) {
        const st = Number(product.stock);
        const price = Number(product.price);
        const disc = computeDiscountPercent(product);

        if (state.availableOnly && st <= 0) return false;
        if (state.activeSessionFilter === 'low' && !(st > 0 && st <= 50)) return false;
        if (state.activeSessionFilter === 'soldout' && st > 0) return false;

        if (fd.categories9.length > 0) {
          if (fd.categories9.indexOf(inferCategory9(product)) === -1) return false;
        } else if (state.activeCategory !== 'ALL') {
          if (inferCategory(product) !== state.activeCategory) return false;
        }

        if (fd.minDiscount > 0 && disc < fd.minDiscount) return false;
        if (minP !== null && !Number.isNaN(minP) && price < minP) return false;
        if (maxP !== null && !Number.isNaN(maxP) && price > maxP) return false;
        if (fd.kilat10Only && price < 150000) return false;

        if (state.searchQuery) {
          const hay = (product.name + ' ' + product.sku + ' ' + (product.description || '')).toLowerCase();
          if (!hay.includes(state.searchQuery)) return false;
        }
        return true;
      })
      .sort(function (a, b) {
        if (state.sortMode === 'price-asc') return Number(a.price) - Number(b.price);
        if (state.sortMode === 'price-desc') return Number(b.price) - Number(a.price);
        if (state.sortMode === 'stock-asc') return Number(a.stock) - Number(b.stock);
        if (state.sortMode === 'discount-desc') return computeDiscountPercent(b) - computeDiscountPercent(a);
        if (state.sortMode === 'reserved-desc') {
          const resA = Math.max(0, Number(a.initial_stock || 0) - Number(a.stock || 0));
          const resB = Math.max(0, Number(b.initial_stock || 0) - Number(b.stock || 0));
          return resB - resA;
        }
        return Number(a.id) - Number(b.id);
      });

    if (list.length === 0 && state.activeSessionFilter === 'soldout' && !state.searchQuery && state.products.length > 0) {
      return [Object.assign({}, state.products[0], { stock: 0 })];
    }
    return list;
  }

  function saveCart() {
    writeStorage(STORAGE_KEYS.cart, Array.from(state.cart.values()));
  }

  function saveOrders() {
    writeStorage(STORAGE_KEYS.orders, Array.from(state.orders.values()));
  }

  function saveReminders() {
    writeStorage(STORAGE_KEYS.reminders, {
      stockIds: Array.from(state.stockReminders),
      upcomingIds: Array.from(state.upcomingReminders),
      auto1800Reminder: state.prefs.auto1800Reminder,
    });
  }

  function saveWishlist() {
    writeStorage(STORAGE_KEYS.wishlist, Array.from(state.wishlist));
  }

  function saveVouchers() {
    writeStorage(STORAGE_KEYS.vouchers, {
      claimed: Array.from(state.claimedVouchers),
      active: state.activeVoucherCode,
    });
  }

  function saveUser() {
    writeStorage(STORAGE_KEYS.user, state.user);
  }

  function saveAddresses() {
    writeStorage(STORAGE_KEYS.addresses, {
      list: state.addresses,
      selectedId: state.selectedAddressId,
    });
  }

  function savePrefs() {
    writeStorage(STORAGE_KEYS.prefs, state.prefs);
  }

  function saveReviews() {
    writeStorage(STORAGE_KEYS.reviews, state.reviewsByProductId);
  }

  function hydrateAllState() {
    const savedUser = readStorage(STORAGE_KEYS.user, null);
    if (savedUser && savedUser.userId) {
      state.user = Object.assign({}, state.user, savedUser);
    }

    const savedCart = readStorage(STORAGE_KEYS.cart, null);
    if (Array.isArray(savedCart)) {
      state.cart.clear();
      savedCart.forEach(function (item) {
        if (item && item.productId) {
          state.cart.set(item.productId, {
            productId: item.productId,
            quantity: Math.max(1, Number(item.quantity || 1)),
            variant: item.variant || 'Sage Matte',
            selected: item.selected !== false,
          });
        }
      });
    }

    const savedOrders = readStorage(STORAGE_KEYS.orders, null);
    if (Array.isArray(savedOrders)) {
      state.orders.clear();
      savedOrders.forEach(function (ord) {
        if (ord && ord.order_ref && (!ord.user_id || ord.user_id === state.user.userId)) {
          state.orders.set(String(ord.order_ref).toLowerCase(), ord);
        }
      });
    }

    const savedReminders = readStorage(STORAGE_KEYS.reminders, null);
    if (savedReminders) {
      if (Array.isArray(savedReminders.stockIds)) {
        state.stockReminders.clear();
        savedReminders.stockIds.forEach(function (id) { state.stockReminders.add(id); });
      }
      if (Array.isArray(savedReminders.upcomingIds)) {
        state.upcomingReminders.clear();
        savedReminders.upcomingIds.forEach(function (id) { state.upcomingReminders.add(id); });
      }
      if (typeof savedReminders.auto1800Reminder === 'boolean') {
        state.prefs.auto1800Reminder = savedReminders.auto1800Reminder;
      }
    }

    const savedWish = readStorage(STORAGE_KEYS.wishlist, null);
    if (Array.isArray(savedWish)) {
      state.wishlist.clear();
      savedWish.forEach(function (id) { state.wishlist.add(id); });
    }

    const savedVouchers = readStorage(STORAGE_KEYS.vouchers, null);
    if (savedVouchers) {
      if (Array.isArray(savedVouchers.claimed)) {
        state.claimedVouchers.clear();
        savedVouchers.claimed.forEach(function (c) { state.claimedVouchers.add(c); });
      }
      if (typeof savedVouchers.active === 'string') {
        state.activeVoucherCode = savedVouchers.active;
      }
    }

    const savedAddresses = readStorage(STORAGE_KEYS.addresses, null);
    if (savedAddresses && Array.isArray(savedAddresses.list) && savedAddresses.list.length > 0) {
      state.addresses = savedAddresses.list;
      state.selectedAddressId = savedAddresses.selectedId || savedAddresses.list[0].id;
    }

    const savedPrefs = readStorage(STORAGE_KEYS.prefs, null);
    if (savedPrefs) {
      state.prefs = Object.assign({}, state.prefs, savedPrefs);
    }

    const savedReviews = readStorage(STORAGE_KEYS.reviews, null);
    if (savedReviews && typeof savedReviews === 'object') {
      state.reviewsByProductId = savedReviews;
    }
  }

  function resetAccountScopedState(nextUserId) {
    const uid = String(nextUserId || state.user.userId || 'guest-01').trim();
    state.pollTimers.forEach(function (timer) {
      clearInterval(timer);
    });
    state.pollTimers.clear();
    state.orders.clear();
    state.cart.clear();
    state.wishlist.clear();
    state.stockReminders.clear();
    state.upcomingReminders.clear();
    state.reviewsByProductId = {};
    state.addresses = [
      {
        id: 'addr-default-1',
        label: 'Alamat Utama',
        recipient: uid,
        phone: '081284903321',
        region: 'DKI Jakarta, Jakarta Selatan, Kebayoran Baru',
        street: 'Jl. Taman Senopati No. 18',
        postalCode: '12190',
        isPrimary: true,
      },
    ];
    state.selectedAddressId = 'addr-default-1';
    state.checkoutDraft.step = 1;
    saveOrders();
    saveCart();
    saveWishlist();
    saveReminders();
    saveAddresses();
    saveReviews();
  }

  function resolveInitialTheme() {
    let saved = '';
    try {
      saved = localStorage.getItem(STORAGE_KEYS.theme) || '';
    } catch {
      saved = '';
    }
    if (saved === 'dark' || saved === 'light') return saved;
    if (state.prefs.autoDarkMode && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
    return 'light';
  }

  global.TeduhApp = {
    POLL_INTERVAL_MS: POLL_INTERVAL_MS,
    STORAGE_KEYS: STORAGE_KEYS,
    VOUCHERS: VOUCHERS,
    CATEGORIES_9: CATEGORIES_9,
    COURIERS: COURIERS,
    PAYMENT_METHODS: PAYMENT_METHODS,
    VARIANTS: VARIANTS,
    state: state,
    utils: {
      readStorage: readStorage,
      writeStorage: writeStorage,
      escapeHtml: escapeHtml,
      generateUuidV4: generateUuidV4,
      formatRupiah: formatRupiah,
      getServerNowMs: getServerNowMs,
      inferCategory: inferCategory,
      inferCategory9: inferCategory9,
      getCategory9Counts: getCategory9Counts,
      computeReferenceOriginalPrice: computeReferenceOriginalPrice,
      computeDiscountPercent: computeDiscountPercent,
      isProductSaleEnded: isProductSaleEnded,
      resolveCdnImageUrl: resolveCdnImageUrl,
      resolveLocalFallbackUrl: resolveLocalFallbackUrl,
      getFilteredProducts: getFilteredProducts,
      saveCart: saveCart,
      saveOrders: saveOrders,
      saveReminders: saveReminders,
      saveWishlist: saveWishlist,
      saveVouchers: saveVouchers,
      saveUser: saveUser,
      saveAddresses: saveAddresses,
      savePrefs: savePrefs,
      saveReviews: saveReviews,
      hydrateAllState: hydrateAllState,
      resolveInitialTheme: resolveInitialTheme,
      resetAccountScopedState: resetAccountScopedState,
    },
  };
})(window);
