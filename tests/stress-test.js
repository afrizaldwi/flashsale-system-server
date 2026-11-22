import http from 'k6/http';
import { randomSeed, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';
import { sha256 } from 'k6/crypto';
import exec from 'k6/execution';

const base = __ENV.BASE_URL || 'http://127.0.0.1:18272';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('Use a loopback fixture URL');
const readPercent = Number(__ENV.READ_PERCENT || 90);
const cartProfile = __ENV.CART_PROFILE || 'standard';
if (!['standard', 'balanced', 'hot', 'cross'].includes(cartProfile)) throw new Error('Unknown cart profile');
const ack = new Counter('checkout_commits');
const attempts = new Counter('checkout_attempts');
const catalogRequests = new Counter('catalog_requests');
const replays = new Counter('checkout_replays');
const pendingCommands = new Counter('checkout_pending');
const loginAttempts = new Counter('session_logins');
const loginFailures = new Counter('session_login_failures');
const business = new Counter('business_rejections');
const throttle = new Counter('throttles');
const technical = new Rate('technical_error');
const transport = new Counter('transport_errors');
const timeouts = new Counter('transport_timeouts');
const refusals = new Counter('transport_connection_refused');
const serverErrors = new Counter('server_errors');
const gatewayErrors = new Counter('gateway_errors');
const unavailableErrors = new Counter('service_unavailable_errors');
const unexpectedHttp = new Counter('unexpected_non_5xx_http');
let firstError = false;
const phases = {
  duration: __ENV.DURATION || '60s',
  gracefulStop: '5s',
};
export const options = {
  noCookiesReset: true,
  scenarios: { traffic: __ENV.ARRIVAL_RATE ? { ...phases, executor: 'constant-arrival-rate',
    rate: Number(__ENV.ARRIVAL_RATE), timeUnit: '1s', preAllocatedVUs: 25, maxVUs: 250 } :
    { ...phases, executor: 'constant-vus', vus: Number(__ENV.VUS || 10) } },
  summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    'http_req_duration{operation:catalog}': ['p(95)>=0'],
    'http_req_duration{operation:checkout}': ['p(95)>=0'],
    technical_error: ['rate<0.05'],
  },
};
http.setResponseCallback(http.expectedStatuses(200, 201, 409, 429));

export default function () {
  if (__ENV.WORKLOAD_SEED && exec.vu.iterationInScenario === 0) randomSeed(Number(__ENV.WORKLOAD_SEED) + exec.vu.idInTest);
  const browsing = Math.random() * 100 < readPercent;
  const operation = browsing ? 'catalog' : 'checkout';
  const userId = 1000 + exec.vu.idInTest % 1000;
  if (!browsing && !http.cookieJar().cookiesForURL(base).flash_demo) {
    const login = http.post(base + '/api/session/demo-login', JSON.stringify({user_id:userId}), {
      headers:{'Content-Type':'application/json'}, tags:{operation:'login'}
    });
    loginAttempts.add(1);
    loginFailures.add(Number(login.status !== 200));
    if (login.status !== 200) {technical.add(true); return;}
  }
  const first = 1 + exec.vu.idInTest % 8;
  const ids = cartProfile === 'hot' ? [1] : cartProfile === 'balanced' ? [first] :
    [first, 1 + (exec.vu.idInTest + 3) % 8];
  const items = ids.map((product_id) => ({ product_id, quantity: 1 }));
  const key = crypto.randomUUID();
  const tags = { operation };
  attempts.add(Number(!browsing));
  catalogRequests.add(Number(browsing));
  const response = browsing ? http.get(base + '/api/products', { tags, timeout: '10s' }) :
    http.post(base + '/api/flashsale/checkout', JSON.stringify({ user_id: userId, payment_method: 'QRIS', items }),
      { tags, timeout: '10s', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key } });
  let result = {};
  if (!browsing && [200, 201, 409].includes(response.status)) {
    try { result = response.json() || {}; } catch {}
  }
  const expected = browsing ? response.status === 200 :
    ([200, 201].includes(response.status) && result.order?.status === 'CONFIRMED') ||
    (response.status === 409 && ['SOLD_OUT', 'SALE_CLOSED', 'USER_LIMIT'].includes(result.code));
  replays.add(Number(!browsing && response.status===200 && result.code==='DUPLICATE'));
  pendingCommands.add(Number(!browsing && response.status===202));
  technical.add(!expected && response.status !== 429, tags);
  ack.add(!browsing && response.status === 201 && expected ? 1 : 0);
  business.add(!browsing && response.status === 409 && expected ? 1 : 0, { reason: result.code || 'other' });
  throttle.add(response.status === 429 ? 1 : 0);
  const noResponse = response.status === 0;
  const refused = noResponse && response.error_code === 1212;
  const timedOut = noResponse && !refused && ([1050, 1211].includes(response.error_code) ||
    /timeout|timed out|deadline exceeded/i.test(response.error || ''));
  transport.add(noResponse ? 1 : 0);
  timeouts.add(timedOut ? 1 : 0);
  refusals.add(refused ? 1 : 0);
  serverErrors.add(response.status >= 500 ? 1 : 0);
  gatewayErrors.add([502, 504].includes(response.status) ? 1 : 0);
  unavailableErrors.add(response.status === 503 ? 1 : 0);
  unexpectedHttp.add(response.status > 0 && response.status < 500 && !expected && response.status !== 429 ? 1 : 0);
  if (__ENV.LEDGER && !browsing) {
    const order = result.order;
    const snapshot = typeof order?.delivery_address === 'string' && Array.isArray(order.items) ? {
      userId: order.user_id, paymentMethod: order.payment_method, totalAmount: order.total_amount,
      requestHash:sha256(JSON.stringify({user_id:userId,payment_method:'QRIS',items:items.slice().sort((a,b)=>a.product_id-b.product_id)}),'hex'),
      status: order.status, paymentSimulation:order.payment_simulation, syntheticAddressId:order.delivery_address === 'Synthetic test address' ? 'load-fixture-v1' : undefined, addressSha256: sha256(order.delivery_address, 'hex'),
      items: order.items.map(({ product_id, quantity, unit_price }) => ({ product_id, quantity, unit_price })),
    } : undefined;
    console.log(JSON.stringify({ kind: 'checkout', at: new Date().toISOString(), key, items,
      orderId: order?.id, status: response.status, code: result.code, snapshot }));
  } else if (!expected && response.status !== 429 && (!firstError || __ENV.LOG_FAULTS === 'yes')) {
    firstError = true;
    console.log(JSON.stringify({ kind: 'unexpected', at: new Date().toISOString(), status: response.status, operation,
      errorCode: response.error_code }));
  }
  sleep(Number(__ENV.THINK_SECONDS || 0.2));
}
