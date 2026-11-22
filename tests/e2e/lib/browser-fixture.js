'use strict';
const { createServer, request: upstreamRequest } = require('node:http');
const { readFile, readdir } = require('node:fs/promises');
const { resolve, sep, extname } = require('node:path');
const assert = require('node:assert/strict');

async function startBrowserFixture(backendOrigin) {
  const frontend = resolve('frontend');
  const backend = backendOrigin ? new URL(backendOrigin) : null;
  if (backend) assert.match(backend.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const products = backend ? [] : (await readdir(resolve(frontend, 'seed-images'))).sort().map((file, index) => ({
    id: index + 1, sku: 'FIXTURE-' + (index + 1), name: file.replace('.webp', ''),
    price: '20000.00', initial_stock: 10, stock: 10, max_per_user: 2,
    image_path: '/assets/product-images/' + file.replace('.webp', '-v1.webp'),
    sale_start_at: new Date(Date.now() - 60000), sale_end_at: new Date(Date.now() + 86400000),
  }));
  const users = [
    { id: 1, name: 'Alya Demo', default_address: 'Jl. Taman Demo 1' },
    { id: 2, name: 'Bima Demo', default_address: 'Jl. Kebun Demo 2' },
    { id: 3, name: 'Citra Demo', default_address: 'Jl. Daun Demo 3' },
  ];
  const orders = new Map();
  const sessions = new Map();
  const manifest = (await readFile(resolve(frontend,'asset-manifest.sha256'),'utf8')).trim().split(/\r?\n/);
  const bundles = new Map(manifest.map(line=>line.split(' ')).filter(row=>row[2].startsWith('bundle/')).map(row=>['/assets/'+row[2],'/'+row[1]]));
  const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
    '.webp': 'image/webp', '.svg': 'image/svg+xml' };
  const server = createServer((request, response) => route(request, response).catch((error) => {
    response.writeHead(500).end();
    console.error(error.message);
  }));
  async function route(request, response) {
    const url = new URL(request.url, 'http://127.0.0.1');
    const json = (status, body) => {
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    };
    const pathname = url.pathname;
    if (backend && (pathname.startsWith('/api/') || pathname.startsWith('/assets/'))) {
      const upstream = upstreamRequest(backend, {
        path: pathname + url.search, method: request.method, headers: request.headers,
      }, (reply) => {
        response.writeHead(reply.statusCode, reply.headers);
        reply.pipe(response);
      });
      upstream.setTimeout(10000, () => upstream.destroy(new Error('Fixture upstream timeout')));
      upstream.on('error', () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      request.pipe(upstream);
      return;
    }
    const sessionKey=(request.headers.cookie || '').split('; ').find(x=>x.startsWith('demo_test='))?.slice(10);
    if (pathname === '/api/session/demo-login') {
      const chunks=[];
      for await(const chunk of request) chunks.push(chunk);
      const user=users.find(row=>row.id===JSON.parse(Buffer.concat(chunks)).user_id);
      if(!user) return json(400,{code:'INVALID_USER'});
      const token=require('node:crypto').randomUUID();
      sessions.set(token,user);
      response.setHeader('Set-Cookie','demo_test='+token+'; Path=/; HttpOnly; SameSite=Lax');
      return json(200,{id:user.id,name:user.name});
    }
    if(pathname==='/api/session/me') return json(sessions.has(sessionKey)?200:401,sessions.get(sessionKey)||{});
    if(pathname==='/api/session/logout'){sessions.delete(sessionKey);return json(200,{})}
    if(pathname.startsWith('/api/flashsale/')&&!sessions.has(sessionKey)) return json(401,{});
    if (pathname === '/api/products') return json(200, products);
    if (pathname === '/api/users') return json(200, users);
    if (pathname === '/api/time') return json(200, { epoch_ms: Date.now() });
    if (pathname === '/api/health') return json(200, { writable: true });
    if (pathname === '/api/monitor/summary') return json(200, { standbys: [], inventory: { orders: orders.size } });
    if (pathname === '/api/flashsale/orders') return json(200, [...orders.values()]
      .map((row) => row.order).filter((order) => String(order.user_id) === url.searchParams.get('user_id')));
    if (pathname === '/api/flashsale/checkout' && request.method === 'POST') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const key = request.headers['idempotency-key'];
      const body = Buffer.concat(chunks).toString();
      if (orders.has(key)) {
        const prior = orders.get(key);
        assert.equal(body, prior.body);
        return json(200, { code: 'DUPLICATE', order: prior.order });
      }
      assert.match(key, /^[0-9a-f-]{36}$/);
      const payload = JSON.parse(body);
      assert.equal(payload.items.length, 2);
      const user = users.find((row) => row.id === payload.user_id);
      const order = { id: String(orders.size + 1), idempotency_key: key,
        user_id: user.id, user_name: user.name, delivery_address: user.default_address,
        payment_method: payload.payment_method, total_amount: '40000.00', status: 'CONFIRMED',
        created_at: new Date(), items: payload.items.map((item) => ({ ...item,
          name: products[item.product_id - 1].name, unit_price: '20000.00' })) };
      orders.set(key, { body, order });
      return json(201, { code: 'CREATED', order });
    }
    let file = pathname === '/' ? '/release/index.html' : pathname === '/monitor.html' ? '/release/monitor.html' : bundles.get(pathname) || pathname;
    file = file.replace(/^\/assets\/product-images\/([a-z0-9-]+)-v1\.webp$/, '/seed-images/$1.webp')
      .replace('/assets/branding/logo-v1.svg', '/logo.svg');
    const absolute = resolve(frontend, '.' + file);
    if (!absolute.startsWith(frontend + sep) || !mime[extname(absolute)]) return response.writeHead(404).end();
    const content = await readFile(absolute).catch(() => null);
    if (!content) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': mime[extname(absolute)] }).end(content);
  }
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { base: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise((done) => server.close(done)) };
}
module.exports = { startBrowserFixture };
