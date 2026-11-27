'use strict';

(function (global) {
  const App = global.TeduhApp;
  const state = App.state;
  const u = App.utils;
  const html = u.escapeHtml;
  const pendingKey = 'teduh_pending_atomic_checkout_v1';
  let pending = u.readStorage(pendingKey, null);
  const retry = document.getElementById('retry-pending-checkout');

  function pendingBody() {
    try { return pending ? JSON.parse(pending.signature) : null; } catch { return null; }
  }

  function renderPending() {
    retry.classList.toggle('hidden', pendingBody()?.user_id !== Number(state.user.userId));
  }

  function remember(order) {
    const normalized = {
      ...order,
      order_ref: order.idempotency_key,
      invoice_no: 'INV-TEDUH-' + order.id,
      total_price: order.total_amount,
      quantity: order.items.reduce((sum, item) => sum + item.quantity, 0),
      product_name: order.items.map((item) => item.name).join(', '),
    };
    state.orders.set(normalized.order_ref, normalized);
    return normalized;
  }

  async function syncOrdersFromServer() {
    const user = state.user.userId;
    try {
      const response = await fetch('/api/flashsale/orders?user_id=' + encodeURIComponent(user));
      if (!response.ok) return;
      const orders = await response.json();
      if (user !== state.user.userId) return;
      state.orders.clear();
      orders.forEach(remember);
      renderOrders();
    } catch {
      App.ui.showToast('Riwayat belum dapat dimuat.', { error: true });
    }
  }

  function updatePending(value) {
    pending = value;
    u.writeStorage(pendingKey, value);
    renderPending();
  }

  async function sendCart(body, affectsCart) {
    const signature = JSON.stringify(body);
    if (pending && pending.signature !== signature) {
      throw new Error('Selesaikan percobaan pesanan sebelumnya dengan akun, isi keranjang dan metode yang sama.');
    }
    if (!pending) updatePending({ signature, key: crypto.randomUUID(), affectsCart });
    let response = await fetch('/api/flashsale/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': pending.key },
      body: signature,
    });
    let result = await response.json();
    const deadline = Date.now() + 60000;
    while (response.ok && ['WAITING', 'PENDING'].includes(result.state)) {
      const message = result.state === 'WAITING' ? 'Menunggu giliran checkout.' : 'Pesanan sedang diproses.';
      const feedback = document.getElementById('checkout-error');
      if (feedback) { feedback.textContent = message; feedback.classList.remove('hidden'); }
      if (Date.now() >= deadline) throw new Error(message + ' Periksa lagi melalui tombol coba ulang.');
      await new Promise(resolve => setTimeout(resolve, 500 + Math.random() * 750));
      response = await fetch('/api/flashsale/tickets/' + pending.key, {headers:{'X-Ticket-Token':result.token}});
      result = await response.json();
    }
    if (response.ok) return remember(result.order);
    if ([400,409,410].includes(response.status)) updatePending(null);
    throw new Error({
      SOLD_OUT: 'Stok salah satu produk tidak cukup.',
      LOCAL_STOCK_UNAVAILABLE: 'Alokasi stok lokal pada shard akun habis; stok tersedia di shard lain sedang diseimbangkan.',
      USER_LIMIT: 'Jumlah pembelian melampaui batas akun.',
      SALE_CLOSED: 'Sesi salah satu produk sudah tutup.',
    }[result.code] || 'Checkout belum berhasil (' + (result.code || response.status) + ').');
  }

  function openCheckoutWizard(trigger, onlyProduct) {
    if (state.inFlightCheckout) return;
    const selected = [...state.cart.values()].filter((entry) => entry.selected !== false);
    const entries = onlyProduct ? [{ productId: onlyProduct.id, quantity: 1 }] : selected;
    const items = entries.map((entry) => ({ product_id: entry.productId, quantity: entry.quantity }))
      .sort((a, b) => a.product_id - b.product_id);
    const user = state.demoUsers.find((entry) => entry.id === Number(state.user.userId));
    if (!items.length || !user) {
      App.ui.showToast('Pilih produk dan akun demo dari server.', { error: true });
      return;
    }
    const products = new Map(state.products.map((product) => [product.id, product]));
    if (items.some((item) => !products.has(item.product_id))) {
      App.ui.showToast('Muat ulang katalog sebelum checkout.', { error: true });
      return;
    }
    const displayTotal = items.reduce((sum, item) => sum + Number(products.get(item.product_id).price) * item.quantity, 0);
    App.ui.closeCartDrawer();
    App.ui.openModal('TEDUH · Checkout', trigger);
    const body = document.getElementById('modal-body');
    let method = 'QRIS';
    const previous = pendingBody();
    if (previous?.user_id === user.id) method = previous.payment_method;
    body.innerHTML =
      '<div class="stepper-bar"><div class="step-pill done">1. Keranjang</div><div class="step-pill active">2. Checkout</div><div class="step-pill">3. Konfirmasi</div></div>' +
      '<div class="shipping-progress-box"><label><input type="checkbox" id="confirm-address"> Konfirmasi alamat pengiriman</label><strong>' + html(user.name) + '</strong><p>' + html(user.default_address) + '</p></div>' +
      items.map((item) => '<div class="order-card">' + html(products.get(item.product_id).name) + ' × ' + item.quantity + '</div>').join('') +
      '<fieldset><legend>Metode pembayaran simulasi</legend>' + App.PAYMENT_METHODS.map((entry) =>
        '<label class="radio-card"><input type="radio" name="checkout-pay" value="' + entry.id +
        '"' + (entry.id === method ? ' checked' : '') + '> ' + html(entry.name) + '</label>').join('') + '</fieldset>' +
      '<p>Total produk ' + html(u.formatRupiah(displayTotal)) + '</p>' +
      '<p class="alert-banner error hidden" id="checkout-error" role="alert"></p>' +
      '<button type="button" class="btn btn-primary" id="btn-submit-checkout">Simulasikan Pembayaran Berhasil</button>';
    const submit = body.querySelector('#btn-submit-checkout');
    submit.addEventListener('click', async () => {
      if (state.inFlightCheckout) return;
      state.inFlightCheckout = true;
      submit.disabled = true;
      try {
        if (!body.querySelector('#confirm-address').checked) throw Error('Konfirmasi alamat pengiriman terlebih dahulu.');
        const payment_method = body.querySelector('input[name="checkout-pay"]:checked').value;
        await completeCart({ user_id: user.id, address_id: 'default', payment_method, items }, !onlyProduct, trigger);
      } catch (error) {
        const feedback = body.querySelector('#checkout-error');
        if (feedback) {
          feedback.textContent = error.message;
          feedback.classList.remove('hidden');
        }
      } finally {
        state.inFlightCheckout = false;
        submit.disabled = false;
      }
    });
  }

  async function completeCart(body, affectsCart, trigger) {
    const order = await sendCart(body, affectsCart);
    if (pending.affectsCart) {
      for (const item of body.items) {
        const current = state.cart.get(item.product_id);
        if (current?.quantity === item.quantity) state.cart.delete(item.product_id);
      }
      u.saveCart();
      App.ui.renderCart();
    }
    updatePending(null);
    renderOrders();
    App.loadProducts();
    openInvoiceModal(order, trigger);
  }

  retry.addEventListener('click', async () => {
    const body = pendingBody();
    if (state.inFlightCheckout || body?.user_id !== Number(state.user.userId)) return;
    state.inFlightCheckout = retry.disabled = true;
    try {
      await completeCart(body, pending.affectsCart, retry);
    } catch (error) {
      App.ui.showToast(error.message, { error: true });
    } finally {
      state.inFlightCheckout = retry.disabled = false;
    }
  });

  function computeResi(orderRef) {
    return 'TEDUH-' + orderRef.slice(0, 8).toUpperCase();
  }

  function openInvoiceModal(order, trigger) {
    App.ui.openModal('TEDUH · Konfirmasi Pesanan', trigger);
    const body = document.getElementById('modal-body');
    body.innerHTML =
      '<div class="invoice-printable">' +
      '<div class="invoice-banner"><strong>' + html(order.invoice_no) +
      '</strong><span class="status-chip confirmed">SIMULASI TERKONFIRMASI</span></div>' +
      '<p>' + html(order.user_name) + ' · ' + html(order.delivery_address) + '</p>' +
      '<p>' + html([order.payment_method, order.payment_simulation].filter(Boolean).join(' / ')) + ' · ' + html(new Date(order.created_at).toLocaleString('id-ID')) + '</p>' +
      order.items.map((item) => '<div class="order-card"><strong>' + html(item.name) + '</strong><span>' +
        item.quantity + ' × ' + html(u.formatRupiah(item.unit_price)) + '</span></div>').join('') +
      '<p><strong>Total ' + html(u.formatRupiah(order.total_amount)) + '</strong></p></div>' +
      '<button type="button" class="btn btn-primary" id="btn-print-invoice">Cetak Invoice</button>';
    body.querySelector('#btn-print-invoice').addEventListener('click', () => window.print());
  }

  function renderOrders() {
    const list = document.getElementById('orders-list');
    if (!list) return;
    list.replaceChildren();
    const orders = [...state.orders.values()].filter((order) => order.items && order.user_id === Number(state.user.userId))
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    document.getElementById('orders-total-badge').textContent = orders.length;
    if (!orders.length) list.textContent = 'Belum ada pesanan.';
    for (const order of orders) {
      const card = document.createElement('article');
      card.className = 'order-card';
      card.innerHTML = '<div class="order-card-meta"><strong>' + html(order.invoice_no) + '</strong><p>' +
        html(order.product_name) + '</p><span>' + html(u.formatRupiah(order.total_amount)) + '</span></div>' +
        '<button type="button" class="btn btn-soft">Lihat Invoice</button>';
      const button = card.querySelector('button');
      button.addEventListener('click', () => openInvoiceModal(order, button));
      list.appendChild(card);
    }
  }

  App.openCheckoutWizard = openCheckoutWizard;
  App.checkout = { syncOrdersFromServer, renderOrders, openInvoiceModal, computeResi, renderPending };
})(window);
