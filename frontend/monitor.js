'use strict';

const $ = (id) => document.getElementById(id);
const text = (id, value) => { $(id).textContent = value ?? '—'; };
const read = async (path) => {
  const response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  return { response, data: await response.json() };
};

let busy = false;
let interval;
async function poll() {
  if (busy) return;
  busy = true;
  try {
    const outcomes = await Promise.allSettled([
      read('/api/health'), read('/api/products'), read('/api/monitor/summary'),
    ]);
    const [health, catalog, summary] = outcomes.map((result) => result.status === 'fulfilled' ? result.value : null);
    text('writer-status', health?.response.ok && health.data.writable ? 'Checkout siap' : 'Checkout tidak tersedia');
    text('backend', health?.response.headers.get('x-backend-id'));
    text('read-source', catalog?.response.headers.get('x-read-from'));
    text('replay-lag', catalog?.response.headers.get('x-replay-lag-bytes'));
    text('standby-count', summary?.data.standbys?.length);
    text('standby-states', summary?.data.standbys?.map((row) =>
      row.application_name + ' · ' + row.state + ' · ' + (row.lag_bytes ?? '—') + ' B').join('\n'));
    for (const field of ['orders', 'items', 'negative_stock', 'stock_mismatches', 'duplicate_keys', 'invalid_orders']) {
      text(field, summary?.data.inventory?.[field]);
    }
    const rows = Array.isArray(catalog?.data) ? catalog.data : [];
    $('products').replaceChildren(...rows.map((product) => {
      const row = document.createElement('tr');
      for (const value of [product.sku, product.name, product.stock, product.initial_stock]) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.appendChild(cell);
      }
      return row;
    }));
    const first = rows[0]?.image_path;
    if (first) {
      const asset = await fetch(first, { cache: 'no-store', signal: AbortSignal.timeout(5000) }).catch(() => null);
      text('asset-source', !asset ? 'Tidak tersedia' : !asset.ok ? 'HTTP ' + asset.status :
        [asset.headers.get('x-edge-id') || 'Express', asset.headers.get('x-cache-status')].filter(Boolean).join(' · '));
    }
    text('last-poll', new Date().toLocaleTimeString('id-ID'));
  } finally {
    busy = false;
  }
}

$('refresh').addEventListener('click', poll);
$('poll').addEventListener('change', () => {
  clearInterval(interval);
  if ($('poll').checked) interval = setInterval(poll, 5000);
});
$('theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  $('theme').setAttribute('aria-pressed', String(next === 'dark'));
});
$('k6-file').addEventListener('change', async (event) => {
  try {
    const file = event.target.files[0];
    if (!file || file.size > 8 * 1024 * 1024) throw new Error('Pilih ringkasan JSON hingga 8 MB.');
    const { metrics } = JSON.parse(await file.text());
    const names = ['http_reqs', 'http_req_duration', 'technical_error', 'checkout_commits', 'asset_error', 'cache_hit'];
    const results = names.filter((name) => metrics?.[name]).map((name) => [name, metrics[name].values || metrics[name]]);
    if (!results.length) throw new Error('Ringkasan k6 tidak memiliki metrik yang dikenal.');
    text('k6-output', JSON.stringify(Object.fromEntries(results), null, 2));
  } catch (error) { text('k6-output', error.message); }
});

poll();
interval = setInterval(poll, 5000);
