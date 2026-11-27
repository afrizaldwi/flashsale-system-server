import http from 'k6/http';
import exec from 'k6/execution';
import { randomSeed, sleep } from 'k6';
import { Counter, Gauge, Rate, Trend } from 'k6/metrics';

const base = __ENV.BASE_URL || 'http://127.0.0.1:8080';
// Profiles per 07_ACCEPTANCE_CRITERIA.md:
//   browse | workload-a (95/5) | c-standard (40/60 multi-item) | checkout-heavy (20/80 multi-item)
//   c-hot | c-hot-skew | h-strict (10/90 zero-think strict) | standard (legacy 80/20)
const profile = __ENV.PROFILE || 'c-standard';
const duration = __ENV.DURATION || '30s';
const rampSec = Number(__ENV.RAMP_SECONDS || 0);
const vus = Number(__ENV.VUS || 100);
const readPercent = __ENV.READ_PERCENT !== undefined
  ? Number(__ENV.READ_PERCENT)
  : profile === 'browse'
    ? 100
    : profile === 'workload-a'
      ? 95
      : profile === 'c-standard' || profile === 'c-hot' || profile === 'c-hot-skew'
        ? 40
        : profile === 'checkout-heavy'
          ? 20
          : profile === 'write-heavy' || profile === 'h-strict'
            ? 10
            : 80;
const thinkMs = Number(__ENV.THINK_MS !== undefined ? __ENV.THINK_MS : (profile === 'h-strict' ? 0 : 250));
const seed = Number(__ENV.WORKLOAD_SEED || 20261125);
const strictRetryPct = Number(__ENV.STRICT_RETRY_PCT || 15);
const strictConflictPct = Number(__ENV.STRICT_CONFLICT_PCT || 5);
const buyerCount = Math.max(1000, Number(__ENV.BUYER_COUNT || 3000));
const shardCount = Math.max(2, Number(__ENV.SHARD_COUNT || 3));
const multiItemMode = __ENV.MULTI_ITEM === 'no'
  ? false
  : ['c-standard', 'checkout-heavy', 'workload-a', 'c-hot', 'c-hot-skew'].includes(profile);

const reqTotal = new Counter('ms_requests');
const catalogReqs = new Counter('ms_catalog_requests');
const checkoutAttempts = new Counter('ms_checkout_attempts');
const offeredValidCheckouts = new Counter('ms_offered_valid_checkouts');
const loginReqs = new Counter('ms_login_requests');
const created = new Counter('ms_checkout_created');
const replay = new Counter('ms_checkout_replay');
const bizSoldOut = new Counter('ms_biz_sold_out');
const bizLocalStock = new Counter('ms_biz_local_stock');
const bizUserLimit = new Counter('ms_biz_user_limit');
const bizConflict = new Counter('ms_biz_conflict');
const bizSaleClosed = new Counter('ms_biz_sale_closed');

const techErrRate = new Rate('ms_technical_error');
const err502 = new Counter('ms_err_502');
const err504 = new Counter('ms_err_504');
const err503Db = new Counter('ms_err_503_db');
const err503Session = new Counter('ms_err_503_session');
const err503Mig = new Counter('ms_err_503_migrating');
const err503Other = new Counter('ms_err_503_other');
const err500 = new Counter('ms_err_5xx_other');
const errRefused = new Counter('ms_err_refused');
const errTimeout = new Counter('ms_err_timeout');
const errTransportOther = new Counter('ms_err_transport_other');
const errUnexpected4xx = new Counter('ms_err_4xx_unexpected');

const catalogWall = new Trend('ms_catalog_ms', true);
const checkoutWall = new Trend('ms_checkout_ms', true);
const checkoutSuccessWall = new Trend('ms_checkout_success_ms', true);
const checkoutRejectWall = new Trend('ms_checkout_reject_ms', true);
const checkoutReplayWall = new Trend('ms_checkout_replay_ms', true);
const loginWall = new Trend('ms_login_ms', true);
const observedVusGauge = new Gauge('ms_observed_vus');

http.setResponseCallback(http.expectedStatuses(200, 201, 409));

export const options = {
  noCookiesReset: true,
  scenarios: __ENV.ARRIVAL_RATE
    ? {
        traffic: {
          executor: 'constant-arrival-rate',
          rate: Number(__ENV.ARRIVAL_RATE),
          timeUnit: '1s',
          duration,
          preAllocatedVUs: Math.min(vus, 300),
          maxVUs: Math.max(vus, 100),
          gracefulStop: '5s',
        },
      }
    : {
        traffic: rampSec > 0
          ? {
              executor: 'ramping-vus',
              startVUs: Math.min(20, vus),
              stages: [
                { duration: `${rampSec}s`, target: vus },
                { duration, target: vus },
              ],
              gracefulRampDown: '5s',
              gracefulStop: '5s',
            }
          : {
              executor: 'constant-vus',
              vus,
              duration,
              gracefulStop: '5s',
            },
      },
  summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    ms_technical_error: ['rate<0.90'],
    ms_catalog_ms: ['p(95)>=0'],
    ms_checkout_ms: ['p(95)>=0'],
  },
};

function classifyAndRecord(res, op, allowConflict409 = false) {
  reqTotal.add(1);
  if (op === 'catalog') catalogWall.add(res.timings.duration);
  else if (op === 'checkout') checkoutWall.add(res.timings.duration);
  else if (op === 'login') loginWall.add(res.timings.duration);

  if (res.status === 0) {
    techErrRate.add(true);
    if (res.error_code === 1212) errRefused.add(1);
    else if ([1050, 1211].includes(res.error_code) || /timeout|timed out/i.test(res.error || '')) errTimeout.add(1);
    else errTransportOther.add(1);
    return 'transport_err';
  }

  let body = null;
  if (op !== 'catalog' || res.status >= 400) {
    try { body = res.json(); } catch {}
  }

  if (res.status === 502) { err502.add(1); techErrRate.add(true); return '502'; }
  if (res.status === 504) { err504.add(1); techErrRate.add(true); return '504'; }
  if (res.status === 503) {
    techErrRate.add(true);
    if (body?.code === 'DB_UNAVAILABLE' || body?.code === 'CHECKOUT_IN_DOUBT' || body?.code === 'SHARD_UNAVAILABLE') err503Db.add(1);
    else if (body?.code === 'SESSION_UNAVAILABLE') err503Session.add(1);
    else if (body?.code === 'SHARD_MIGRATING') err503Mig.add(1);
    else err503Other.add(1);
    return '503';
  }
  if (res.status >= 500) { err500.add(1); techErrRate.add(true); return '5xx'; }

  if (op === 'catalog') {
    const ok = res.status === 200;
    techErrRate.add(!ok);
    if (!ok) errUnexpected4xx.add(1);
    return ok ? 'ok' : '4xx';
  }

  if (op === 'login') {
    const ok = res.status === 200 && Boolean(http.cookieJar().cookiesForURL(base).flash_demo);
    techErrRate.add(!ok);
    if (!ok) errUnexpected4xx.add(1);
    return ok ? 'ok' : '4xx';
  }

  // Checkout outcome classification with separated timing histograms
  if (res.status === 201 && body?.code === 'CREATED') {
    created.add(1);
    checkoutSuccessWall.add(res.timings.duration);
    techErrRate.add(false);
    return 'created';
  }
  if (res.status === 200 && body?.code === 'DUPLICATE') {
    replay.add(1);
    checkoutReplayWall.add(res.timings.duration);
    techErrRate.add(false);
    return 'replay';
  }
  if (res.status === 409) {
    checkoutRejectWall.add(res.timings.duration);
    const c = body?.code;
    if (c === 'SOLD_OUT') { bizSoldOut.add(1); techErrRate.add(false); return 'sold_out'; }
    if (c === 'LOCAL_STOCK_UNAVAILABLE') { bizLocalStock.add(1); techErrRate.add(false); return 'local_stock'; }
    if (c === 'USER_LIMIT') { bizUserLimit.add(1); techErrRate.add(false); return 'user_limit'; }
    if (c === 'SALE_CLOSED') { bizSaleClosed.add(1); techErrRate.add(false); return 'sale_closed'; }
    if (c === 'IDEMPOTENCY_CONFLICT' && allowConflict409) { bizConflict.add(1); techErrRate.add(false); return 'conflict'; }
  }
  errUnexpected4xx.add(1);
  techErrRate.add(true);
  return 'unexpected_' + res.status;
}

let lastKey = null;
let lastBody = null;
let loggedUserId = null;
let vuCheckoutSeq = 0;
const coPerBuyer = Number(__ENV.CHECKOUTS_PER_BUYER || (profile === 'c-hot' ? 1 : 4));

// Precompute genuine shard-a buyers (bucket % shardCount === 0) for accurate c-hot-skew
const hotShardBuyers = [];
for (let id = 1000; id < 1000 + buyerCount; id++) {
  if (((id * 37) % 4096) % shardCount === 0) hotShardBuyers.push(id);
}

function pickBuyerId(vu) {
  const buyerEpoch = Math.floor(vuCheckoutSeq / Math.max(1, coPerBuyer));
  if (profile === 'c-hot-skew' && hotShardBuyers.length > 0) {
    const hitHotShard = (vu % 10) < 8;
    if (hitHotShard) {
      return hotShardBuyers[(vu - 1 + buyerEpoch * vus) % hotShardBuyers.length];
    }
  }
  // Hold buyer identity across coPerBuyer distinct-SKU checkouts so quota & login overhead stay realistic
  return 1000 + ((vu - 1 + buyerEpoch * vus) % buyerCount);
}

function buildCartItems(vu, seq) {
  const coIdx = seq % 4;
  if (profile === 'c-hot') {
    const sku = Math.random() < 0.8 ? 1 : 2 + ((vu + seq) % 7);
    return [{ product_id: sku, quantity: 1 }];
  }
  if (!multiItemMode) {
    return [{ product_id: 1 + ((vu + seq) % 8), quantity: 1 }];
  }
  // Distinct non-repeating SKU pairs per buyer across their 4 checkouts so quota (max_per_user=1..2) is respected cleanly
  const a = 1 + ((coIdx * 2 + (vu % 2)) % 8);
  const b = 1 + ((a + 2) % 8);
  return (seq % 3 === 0) ? [{ product_id: a, quantity: 1 }] : [{ product_id: a, quantity: 1 }, { product_id: b, quantity: 1 }];
}

export default function () {
  const vu = exec.vu.idInTest;
  const iter = exec.vu.iterationInScenario;
  if (iter === 0) {
    randomSeed(seed + vu);
  }
  observedVusGauge.add(exec.instance.vusActive);

  const browsing = Math.random() * 100 < readPercent;
  const userId = pickBuyerId(vu);

  if (browsing) {
    catalogReqs.add(1);
    const res = http.get(base + '/api/products', { tags: { operation: 'catalog' }, timeout: '10s' });
    classifyAndRecord(res, 'catalog');
  } else {
    if (!http.cookieJar().cookiesForURL(base).flash_demo || loggedUserId !== userId) {
      loginReqs.add(1);
      const login = http.post(base + '/api/session/demo-login', JSON.stringify({ user_id: userId }), {
        headers: { 'Content-Type': 'application/json' },
        tags: { operation: 'login' },
        timeout: '8s',
      });
      const lr = classifyAndRecord(login, 'login');
      if (lr !== 'ok') {
        if (thinkMs > 0) sleep(thinkMs / 1000);
        return;
      }
      loggedUserId = userId;
    }

    let key = crypto.randomUUID();
    let payloadObj = null;
    let allowConflict = false;
    let isValidOffered = true;

    if (profile === 'h-strict' && lastKey && Math.random() * 100 < strictRetryPct) {
      key = lastKey;
      payloadObj = lastBody;
      isValidOffered = false;
    } else if (profile === 'h-strict' && lastKey && Math.random() * 100 < strictConflictPct) {
      key = lastKey;
      payloadObj = { user_id: userId, payment_method: 'E_WALLET', items: [{ product_id: 2, quantity: 1 }] };
      allowConflict = true;
      isValidOffered = false;
    } else {
      const items = buildCartItems(vu, vuCheckoutSeq);
      payloadObj = { user_id: userId, payment_method: 'QRIS', items };
      lastKey = key;
      lastBody = payloadObj;
      vuCheckoutSeq += 1;
    }

    checkoutAttempts.add(1);
    if (isValidOffered) offeredValidCheckouts.add(1);
    const res = http.post(base + '/api/flashsale/checkout', JSON.stringify(payloadObj), {
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      tags: { operation: 'checkout' },
      timeout: '10s',
    });
    const outcome = classifyAndRecord(res, 'checkout', allowConflict);
    if (outcome === 'unexpected_401') {
      http.cookieJar().clear(base);
      loggedUserId = null;
    }
  }

  if (thinkMs > 0) {
    sleep((thinkMs * (0.6 + Math.random() * 0.8)) / 1000);
  }
}
