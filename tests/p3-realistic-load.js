import http from 'k6/http';
import exec from 'k6/execution';
import { randomSeed, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const base = __ENV.BASE_URL;
const vus = Number(__ENV.VUS);
const seconds = Number(__ENV.SECONDS);
const readPercent = Number(__ENV.READ_PERCENT);
const seed = Number(__ENV.WORKLOAD_SEED);
const cart = __ENV.CART_PROFILE;
const setupSeconds = 20;
const intakeSeconds = 8;
const maxAttempts = 3;
const terminal = 'terminal';
const privateIngress = __ENV.P3_PRIVATE_FIXTURE === 'yes' && base === 'http://nginx-ingress:80';
if ((!privateIngress && !/^http:\/\/127\.0\.0\.1:\d+$/.test(base || '')) ||
    !Number.isInteger(vus) || vus < 1 || vus > 1000 ||
    !Number.isInteger(seconds) || seconds < 10 || seconds > 180 ||
    ![10,40,70,90].includes(readPercent) || !['standard','hot'].includes(cart) ||
    !Number.isSafeInteger(seed)) throw new Error('Invalid realistic fixture configuration');

const operations = ['login','session_check','catalog','checkout'];
const outcomes = ['ok','created','replay','sold_out','user_limit','sale_closed','pending','throttled',
  'unauthorized','forbidden','http_502','db_503','redis_503','other_503','http_504','other_5xx',
  'http_4xx','other_http','refused','timeout','other_transport','invalid_identity'];
const success = new Set(['ok','created','replay','sold_out','user_limit','sale_closed']);
const requests = new Counter('r2_requests');
const errors = new Rate('r2_error');
const created = new Counter('r2_created');
const withinWindow = new Counter('r2_created_before_cutoff');
const chosen = new Counter('r2_actions');
const wall = new Trend('r2_wall_ms', true);
const orderLatency = new Trend('r2_checkout_end_to_end_ms', true);
const completedLatency = new Trend('r2_confirmed_ms', true);
const attempts = new Counter('r2_login_attempts');
const terminals = new Counter('r2_terminal_auth');
const blocked = new Counter('r2_auth_blocked_checkouts');
const wait = new Trend('r2_auth_wait_ms', true);
const recent = new Counter('r2_vu_turns');
const thresholds = { r2_error: ['rate<0.05'] };
for (const operation of operations) {
  thresholds['r2_error{operation:' + operation + '}'] = ['rate>=0'];
  thresholds['r2_wall_ms{operation:' + operation + '}'] = ['p(95)>=0'];
  for (const phase of ['pre_event','event']) {
    thresholds['r2_requests{operation:' + operation + ',phase:' + phase + '}'] = ['count>=0'];
    thresholds['r2_error{operation:' + operation + ',phase:' + phase + '}'] = ['rate>=0'];
  }
  for (const outcome of outcomes) {
    thresholds['r2_requests{operation:' + operation + ',outcome:' + outcome + '}'] = ['count>=0'];
  }
}
for (const kind of ['initial','retry','relogin']) thresholds['r2_login_attempts{auth:' + kind + '}'] = ['count>=0'];
for (const operation of ['checkout','catalog']) thresholds['r2_actions{operation:' + operation + '}'] = ['count>=0'];
export const options = {
  noCookiesReset: true,
  scenarios: { traffic: { executor: 'constant-vus', vus,
    duration: (setupSeconds + seconds) + 's', gracefulStop: '5s' } },
  thresholds,
  summaryTrendStats: ['avg','min','med','p(95)','p(99)','max'],
};
http.setResponseCallback(http.expectedStatuses(200, 201, 409));

let auth = 'initial';
let authAttempts = 0;
let episodes = 1;
let nextAttempt = 0;
let expired = false;

function classify(response, operation, user) {
  if (response.status === 0) {
    if (response.error_code === 1212) return 'refused';
    if ([1050,1211].includes(response.error_code) || /timeout|timed out|deadline exceeded/i.test(response.error || '')) return 'timeout';
    return 'other_transport';
  }
  if (response.status === 429) return 'throttled';
  if (response.status === 202) return 'pending';
  if (response.status === 401) return 'unauthorized';
  if (response.status === 403) return 'forbidden';
  if ([502,504].includes(response.status)) return 'http_' + response.status;
  let body;
  if (operation !== 'catalog' || response.status === 503) {
    try { body = response.json(); } catch {}
  }
  if (response.status === 503) {
    if (body?.code === 'DB_UNAVAILABLE') return 'db_503';
    if (body?.code === 'SESSION_UNAVAILABLE') return 'redis_503';
    return 'other_503';
  }
  if (response.status >= 500) return 'other_5xx';
  if (response.status === 200 && operation === 'catalog') return 'ok';
  if (response.status === 200 && ['login','session_check'].includes(operation)) {
    return body?.id === user && http.cookieJar().cookiesForURL(base).flash_demo ? 'ok' : 'invalid_identity';
  }
  if (operation === 'checkout') {
    if (response.status === 201 && body?.code === 'CREATED' && body.order?.status === 'CONFIRMED') return 'created';
    if (response.status === 200 && body?.code === 'DUPLICATE' && body.order?.status === 'CONFIRMED') return 'replay';
    if (response.status === 409 && ['SOLD_OUT','USER_LIMIT','SALE_CLOSED'].includes(body?.code)) return body.code.toLowerCase();
  }
  return response.status >= 400 && response.status < 500 ? 'http_4xx' : 'other_http';
}
function eventStart() { return exec.scenario.startTime + setupSeconds * 1000; }
function phase(at) { return at < eventStart() ? 'pre_event' : 'event'; }
function record(response, operation, user, began) {
  const outcome = classify(response,operation,user);
  const tags = { operation, outcome, phase:phase(began), error_code:String(response.error_code || 0),
    status:String(response.status), bucket:String(Math.floor((began - eventStart()) / 5000)) };
  const dbFailure = response.headers['X-Fixture-Db-Failure'];
  if (outcome === 'db_503' && /^[a-z][a-z_]{1,40}$/.test(dbFailure || '')) tags.reason = dbFailure;
  requests.add(1,tags);
  errors.add(!success.has(outcome),tags);
  wall.add(Date.now() - began,{operation});
  if (outcome === 'created') {
    created.add(1);
    withinWindow.add(Number(Date.now() < eventStart() + seconds * 1000));
  }
  return outcome;
}
function sleepUntil(at) { sleep(Math.max(0,(at - Date.now()) / 1000)); }

function authenticate(user, deadline, verify) {
  if (auth === 'authenticated' && (expired || !http.cookieJar().cookiesForURL(base).flash_demo)) {
    expired = false;
    authAttempts = 0;
    if (episodes === 2) {
      auth = terminal;
      terminals.add(1,{phase:phase(Date.now()),cause:'expired_again'});
    } else {
      episodes += 1;
      auth = 'initial';
      nextAttempt = Date.now() + 500;
    }
  }
  while (auth !== 'authenticated' && auth !== terminal) {
    if (nextAttempt >= deadline || Date.now() >= deadline) break;
    const before = Date.now();
    if (auth === 'retry-wait') {
      sleepUntil(nextAttempt);
      wait.add(Date.now() - before);
    } else {
      sleepUntil(nextAttempt);
    }
    if (Date.now() >= deadline) break;
    authAttempts += 1;
    const began = Date.now();
    const response = http.post(base + '/api/session/demo-login',JSON.stringify({user_id:user}),{
      headers:{'Content-Type':'application/json'}, tags:{operation:'login'}, timeout:'3s',
    });
    const result = record(response,'login',user,began);
    const kind = authAttempts > 1 ? 'retry' : episodes === 1 ? 'initial' : 'relogin';
    attempts.add(1,{auth:kind,outcome:result,phase:phase(began),vu:String(exec.vu.idInTest)});
    if (result === 'ok') {
      let validated = true;
      if (verify) {
        const started = Date.now();
        const identity = http.get(base + '/api/session/me',{tags:{operation:'session_check'},timeout:'3s'});
        validated = record(identity,'session_check',user,started) === 'ok';
      }
      if (validated) { auth = 'authenticated'; return true; }
      http.cookieJar().clear(base);
    }
    if (authAttempts >= maxAttempts || ['http_4xx','forbidden','invalid_identity'].includes(result)) {
      auth = terminal;
      terminals.add(1,{phase:phase(Date.now()),cause:result === 'ok' ? 'session_validation' : result});
    } else {
      auth = 'retry-wait';
      nextAttempt = Date.now() + Math.min(2000,500 * 2 ** (authAttempts - 1)) * (0.75 + Math.random() * 0.5);
    }
  }
  return auth === 'authenticated';
}
export default function () {
  const vu = exec.vu.idInTest;
  const buyer = 1000 + vu % 1000;
  const preauthenticated = (vu - 1) / vus < 0.8;
  const measuredAt = eventStart();
  const cutoff = measuredAt + seconds * 1000;
  if (exec.vu.iterationInScenario === 0) {
    randomSeed(seed + vu);
    if (preauthenticated) {
      sleepUntil(exec.scenario.startTime + setupSeconds * 800 * (vu - 1) / Math.ceil(0.8 * vus));
      authenticate(buyer,measuredAt,true);
    }
    sleepUntil(measuredAt + Math.random() * 1500);
  }
  if (Date.now() >= cutoff) { sleep(0.1); return; }
  const browsing = Math.random() * 100 < readPercent;
  const op = browsing ? 'catalog' : 'checkout';
  const began = Date.now();
  chosen.add(1,{operation:op});
  recent.add(1,{vu:String(vu),bucket:String(Math.floor((began - measuredAt) / 5000))});
  if (browsing) {
    const response = http.get(base + '/api/products',{tags:{operation:op},timeout:'10s'});
    record(response,op,buyer,began);
  } else {
    if (!preauthenticated && auth === 'initial' && authAttempts === 0 && episodes === 1) {
      const arrivalAt = measuredAt + intakeSeconds * 1000 * ((vu - 1) / vus - 0.8) / 0.2;
      sleepUntil(Math.min(arrivalAt,cutoff));
    }
    if (authenticate(buyer,cutoff,false) && Date.now() < cutoff) {
      const first = 1 + vu % 8;
      const items = (cart === 'hot' ? [1,4] : [first,1 + (vu + 3) % 8]).map(product_id => ({product_id,quantity:1}));
      const started = Date.now();
      const response = http.post(base + '/api/flashsale/checkout',JSON.stringify({user_id:buyer,payment_method:'QRIS',items}),{
        tags:{operation:op},timeout:'10s',headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},
      });
      const result = record(response,op,buyer,started);
      const elapsed = Date.now() - began;
      orderLatency.add(elapsed);
      if (result === 'created' || result === 'replay') completedLatency.add(elapsed);
      if (result === 'unauthorized') expired = true;
    } else {
      blocked.add(1,{reason:auth});
    }
  }
  sleep(2.75 + Math.random());
}
