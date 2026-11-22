'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const { assertServiceScope, assertIngressBinding, backendReaderHosts } = require('../scripts/scaling-scope.cjs');
const { launchBrowser } = require('./e2e/lib/cdp');
const { openStorefront } = require('./e2e/lib/ui');

const [docker, output] = process.argv.slice(2);
assert(docker && /^results\/p6\/persistent-[a-z0-9-]+$/.test(output));
const project = 'flashsale-rebuild';
const origin = 'http://127.0.0.1:8080';
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(?:COMPOSE_|FLASH_)/i.test(key)) delete env[key];
}
env.COMPOSE_PROFILES = '';
const prefix = ['compose', '--env-file', '.env.local', '-p', project, '-f', 'docker-compose.yml',
  '-f', 'docker-compose.p3.yml', '-f', 'docker-compose.p4.yml', '-f', 'docker-compose.p5.yml'];
const run = promisify(execFile);
const cli = async (...args) => (await run(docker, args, { env, timeout: 180000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
const dc = (...args) => cli(...prefix, ...args);
const lines = value => value.split(/\r?\n/).filter(Boolean);
const hash = value => createHash('sha256').update(value).digest('hex');
const request = (route, options = {}) => fetch(origin + route, { ...options, signal: AbortSignal.timeout(5000) });
function record(event, details = {}) {
  const row = JSON.stringify({ at: new Date().toISOString(), event, ...details });
  fs.appendFileSync(path.join(output, 'events.ndjson'), row + '\n');
  console.log(row);
}
async function service(name) {
  const ids = lines(await dc('ps', '-q', name));
  assert(ids.length);
  const data = JSON.parse(await cli('inspect', ...ids));
  assertServiceScope(data, project, name, process.cwd());
  return data;
}
const sql = query => dc('exec', '-T', 'db-primary', 'psql', '-XqAt', '-U', 'postgres', '-d', 'flashsale_db',
  '-v', 'ON_ERROR_STOP=1', '-c', query);
const fingerprint = () => sql(`SELECT json_build_object(
  'products', (SELECT md5(jsonb_agg(to_jsonb(p) ORDER BY id)::text) FROM products p),
  'users', (SELECT md5(jsonb_agg(to_jsonb(u) ORDER BY id)::text) FROM users u),
  'orders', (SELECT md5(jsonb_agg(to_jsonb(o) ORDER BY id)::text) FROM orders o),
  'items', (SELECT md5(jsonb_agg(to_jsonb(i) ORDER BY order_id, product_id)::text) FROM order_items i))`);

async function preservedResources() {
  const entries = await Promise.all(['db-primary', 'db-standby', 'minio', 'nginx-ingress', 'cdn-edge-1', 'cdn-edge-2']
    .map(async name => {
      const [container] = await service(name);
      return [name, { id: container.Id, volumes: container.Mounts.filter(mount => mount.Type === 'volume').map(mount => mount.Name).sort() }];
    }));
  const dump = 'backups/backup_20261120_130108.dump';
  const backup = { file: dump, bytes: fs.statSync(dump).size, sha256: hash(fs.readFileSync(dump)) };
  assert.equal(backup.sha256, fs.readFileSync(dump + '.sha256', 'utf8').split(/\s+/)[0].toLowerCase());
  return { containers: Object.fromEntries(entries), backup };
}

async function imageEvidence(backends) {
  const source = ['api/server.js', 'api/checkout.js', 'config/db.js'];
  const local = Object.fromEntries(source.map(name => [name, hash(fs.readFileSync('backend/src/' + name))]));
  const current = await Promise.all(backends.map(async backend => {
    const files = lines(await cli('exec', backend.Id, 'sha256sum', ...source.map(name => '/app/src/' + name)));
    return { id: backend.Id, image: backend.Image, hashes: Object.fromEntries(source.map((name, i) => [name, files[i].split(/\s+/)[0]])) };
  }));
  return { local, current, sourceMatches: current.every(row => source.every(name => row.hashes[name] === local[name])) };
}

async function verifyRoutes(backends) {
  const expected = new Set(backends.map(container => container.Config.Hostname));
  const seen = new Set();
  for (let step = 0; step < 48; step++) {
    const response = await request('/api/products');
    if (response.ok) {
      const backend = response.headers.get('x-backend-id');
      const source = response.headers.get('x-read-from');
      if (expected.has(backend) && source === 'db-standby') {
        assert.equal((await response.json()).length, 8);
        seen.add(backend);
        if (seen.size === expected.size) break;
      }
    }
    await wait(250);
  }
  assert.deepEqual([...seen].sort(), [...expected].sort());
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).writable, true);
  const monitoring = await request('/api/monitor/summary');
  assert.equal(monitoring.status, 200);
  const { standbys, inventory } = await monitoring.json();
  assert(standbys.some(reader => reader.application_name === 'r1' && reader.state === 'streaming'));
  for (const flag of ['negative_stock', 'stock_mismatches', 'duplicate_keys', 'invalid_orders']) assert.equal(inventory[flag], '0');
  record('routing_and_integrity', { backends: [...seen], readers: standbys, inventory });
}

async function verifyCheckoutWithoutInventoryChanges() {
  const existing = JSON.parse(await sql(`
    SELECT coalesce((SELECT json_build_object('key',idempotency_key,'orderId',id::text,'user_id',user_id,
       'payment_method',payment_method,'items',(SELECT json_agg(json_build_object('product_id',product_id,'quantity',quantity))
          FROM order_items WHERE order_id=orders.id))
       FROM orders WHERE user_id BETWEEN 1 AND 3 ORDER BY id DESC LIMIT 1),'null'::json)`));
  assert(existing?.items?.length, 'An existing demo receipt is required for non-mutating idempotency verification');
  const post = (key, body) => request('/api/flashsale/checkout', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body) });
  const receipt = { user_id: existing.user_id, payment_method: existing.payment_method, items: existing.items };
  const results = await Promise.all(Array.from({ length: 6 }, () => post(existing.key, receipt)));
  const replies = [];
  for (const result of results) {
    assert.equal(result.status, 200);
    const data = await result.json();
    assert.equal(data.code, 'DUPLICATE');
    assert.equal(data.order.id, existing.orderId);
    replies.push(data);
  }
  assert(replies.every(reply => JSON.stringify(reply) === JSON.stringify(replies[0])));
  assert.equal(await sql('SELECT count(*) FROM products WHERE id=2147483647'), '0');
  const multi = { ...receipt, items: [{ product_id: 1, quantity: 1 }, { product_id: 2147483647, quantity: 1 }] };
  const conflict = await post(existing.key, multi);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, 'IDEMPOTENCY_CONFLICT');
  const failure = await post(randomUUID(), multi);
  assert.equal(failure.status, 400);
  assert.equal((await failure.json()).code, 'INVALID_PRODUCT');
  record('persistent_checkout', { identicalExistingReplays: replies.length, originalItems: existing.items.length,
    conflictStatus: conflict.status, rejectedMultiItemStatus: failure.status });
}

async function verifyCdn() {
  const manifest = lines(fs.readFileSync('frontend/asset-manifest.sha256', 'utf8'));
  const assets = manifest.map(line => {
    const [expected, , location] = line.split(' ');
    return { expected, location };
  });
  const edges = new Set((await Promise.all(['cdn-edge-1', 'cdn-edge-2'].map(service))).flat().map(edge => edge.Config.Hostname));
  const observed = {};
  for (let pass = 0; pass < 3; pass++) {
    for (const asset of assets) {
      const response = await request('/assets/' + asset.location);
      assert.equal(response.status, 200);
      assert.equal(hash(Buffer.from(await response.arrayBuffer())), asset.expected);
      const edge = response.headers.get('x-edge-id');
      const status = response.headers.get('x-cache-status');
      assert(edges.has(edge) && status);
      observed[edge] ||= {};
      observed[edge][status] = (observed[edge][status] || 0) + 1;
    }
  }
  assert(Object.keys(observed).length === edges.size && [...edges].every(edge => observed[edge].HIT > 0));
  record('cdn', { manifestAssets: assets.length, observed });
}

async function verifyBrowser() {
  const browser = await launchBrowser();
  try {
    await openStorefront(browser, origin);
    await browser.waitFor(() => [...document.querySelectorAll('.product-card img')]
      .filter(image => image.complete && image.naturalWidth > 0).length === 8);
    await browser.setViewport({ width: 320, height: 800, mobile: true, touch: true });
    await browser.evaluate(() => document.querySelector('#header-cart-btn').click());
    await browser.waitFor(() => document.querySelectorAll('.drawer-open [data-rec-add]').length === 3);
    assert(await browser.evaluate(() => {
      const list = document.querySelector('#cart-items-list');
      return list.scrollWidth <= list.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1;
    }));
    const screenshot = await browser.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(output, 'storefront-320.png'), Buffer.from(screenshot.data, 'base64'));
    record('browser', { productsWithImages: 8, recommendations: 3, width: 320 });
    await browser.setViewport('desktop');
    await browser.evaluate(() => {
      document.querySelector('#btn-close-cart-drawer').click();
      const user = document.querySelector('#user-id-input');
      user.value = '3';
      user.dispatchEvent(new Event('change', { bubbles: true }));
      for (const card of [...document.querySelectorAll('.product-card')].slice(0, 2)) {
        [...card.querySelectorAll('button')].find(button => button.textContent.includes('+ Keranjang')).click();
      }
      document.querySelector('#header-cart-btn').click();
      document.querySelector('#btn-checkout-cart').click();
    });
    await browser.waitFor(() => !!document.querySelector('#btn-submit-checkout'));
    const payment = await browser.evaluate(() => {
      const options = [...document.querySelectorAll('[name="checkout-pay"]')];
      options.find(option => option.value === 'QRIS').click();
      return { methods: options.map(option => option.value),
        selected: options.find(option => option.checked).value,
        items: document.querySelectorAll('#modal-body .order-card').length };
    });
    assert.equal(payment.items, 2);
    assert.equal(payment.selected, 'QRIS');
    assert.equal(payment.methods.length, 3);
    const preview = await browser.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(output, 'payment-preview.png'), Buffer.from(preview.data, 'base64'));
    record('simulated_payment_preview', { ...payment, submitted: false });
  } finally {
    await browser.close();
  }
}

async function main() {
  fs.mkdirSync(output);
  assertIngressBinding((await service('nginx-ingress'))[0], 8080);
  const before = await preservedResources();
  const startingFingerprint = await fingerprint();
  const initial = await service('backend');
  assert.equal(initial.length, 2);
  assert.deepEqual(backendReaderHosts(initial), ['db-standby']);
  const initialImage = await imageEvidence(initial);
  record('image_before', initialImage);
  if (!initialImage.sourceMatches) {
    if (env.PERSISTENT_SMOKE_ONLY === 'yes') throw new Error('Persistent backend source is stale');
    await dc('build', 'backend');
    const [image] = JSON.parse(await cli('image', 'inspect', project + '-backend'));
    await dc('up', '-d', '--no-deps', '--no-build', '--force-recreate', '--wait', '--scale', 'backend=2', 'backend');
    const running = await service('backend');
    assert(running.every(container => container.Image === image.Id));
    record('recreated_backends', { oldIds: initial.map(container => container.Id),
      runningIds: running.map(container => container.Id), builtImage: image.Id });
  }
  const backends = await service('backend');
  const [taggedImage] = JSON.parse(await cli('image', 'inspect', project + '-backend'));
  assert(backends.every(container => container.Image === taggedImage.Id));
  const finalImage = await imageEvidence(backends);
  assert(finalImage.sourceMatches);
  record('image_after', finalImage);
  try {
    for (const [check, verify] of [
      ['routing', () => verifyRoutes(backends)], ['checkout', verifyCheckoutWithoutInventoryChanges],
      ['cdn', verifyCdn], ['browser', verifyBrowser],
    ]) {
      try { await verify(); } catch (error) {
        record('verification_error', { check, message: error.message.split('\n')[0] });
        process.exitCode = 1;
      }
    }
  } finally {
    const after = await preservedResources();
    assert.deepEqual(after, before);
    assert.equal(await fingerprint(), startingFingerprint, 'Persistent database changed during verification');
    record('persistent_preservation', { nonBackendContainers: Object.keys(after.containers),
      volumes: [...new Set(Object.values(after.containers).flatMap(container => container.volumes))].sort(),
      backupUnchanged: true, databaseFingerprintsUnchanged: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
