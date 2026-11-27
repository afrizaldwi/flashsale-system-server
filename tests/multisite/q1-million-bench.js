import http from 'k6/http';
import exec from 'k6/execution';
import { sleep } from 'k6';
import { Counter, Gauge, Rate, Trend } from 'k6/metrics';

const base = __ENV.BASE_URL || 'http://127.0.0.1:18080';
const mode = __ENV.Q1_MODE || 't1_requests'; // probe | t1_requests | t2_visitors | t3_arrival | t4_overload | scarce_940 | scarce_940_arrival
const targetCount = Number(__ENV.TARGET_COUNT || 1000000);
const vus = Number(__ENV.VUS || 160);
const maxVus = Number(__ENV.MAX_VUS || 700);
const arrivalRate = Number(__ENV.ARRIVAL_RATE || 400);
const arrivalTimeUnit = __ENV.ARRIVAL_TIME_UNIT || '1s';
const duration = __ENV.DURATION || '30s';
const deadlineMs = Number(__ENV.DEADLINE_MS || 600000);
const maxDuration = __ENV.MAX_DURATION || '20m';
const buyerCount = Number(__ENV.BUYER_COUNT || 15000);
const shardCount = Number(__ENV.SHARD_COUNT || 3);

const ASSETS = [
  '/assets/product-images/phone-x-v1.webp',
  '/assets/product-images/laptop-pro-v1.webp',
  '/assets/product-images/headset-v1.webp',
  '/assets/product-images/panci-sage-v1.webp',
  '/assets/product-images/toples-bambu-v1.webp',
  '/assets/product-images/lampu-taman-v1.webp',
  '/assets/product-images/selimut-daun-v1.webp',
  '/assets/product-images/bantal-linen-v1.webp',
  '/assets/branding/logo-v1.svg',
  '/assets/banners/sale-v1.webp',
];

const reqTotal = new Counter('q1_http_requests');
const catalogReqs = new Counter('q1_catalog_requests');
const assetReqs = new Counter('q1_asset_requests');
const loginReqs = new Counter('q1_login_requests');
const loginOk = new Counter('q1_login_ok');
const checkoutAttempts = new Counter('q1_checkout_attempts');
const offeredValidCheckouts = new Counter('q1_offered_valid_checkouts');
const checkoutCreated = new Counter('q1_checkout_created');
const bizRejects = new Counter('q1_biz_rejects');
const bizSoldOut = new Counter('q1_biz_sold_out');
const bizLocalStock = new Counter('q1_biz_local_stock');
const bizUserLimit = new Counter('q1_biz_user_limit');
const visitorsStarted = new Counter('q1_visitors_started');
const visitorsCompleted = new Counter('q1_visitors_completed');
const visitorsFailed = new Counter('q1_visitors_failed');
const preDeadlineCompleted = new Counter('q1_pre_deadline_completed');
const postDeadlineCompleted = new Counter('q1_post_deadline_completed');
const visitorOutOfRange = new Counter('q1_visitor_id_out_of_range');
const visBucketCounts = Array.from({ length: 10 }, (_, b) => new Counter(`q1_vis_bucket_${b}`));
const techErrRate = new Rate('q1_technical_error');
const err5xx = new Counter('q1_err_5xx');
const errTransport = new Counter('q1_err_transport');
const errUnexpected = new Counter('q1_err_unexpected');

const catalogMs = new Trend('q1_catalog_ms', true);
const assetMs = new Trend('q1_asset_ms', true);
const loginMs = new Trend('q1_login_ms', true);
const checkoutSuccessMs = new Trend('q1_checkout_success_ms', true);
const journeyMs = new Trend('q1_visitor_journey_ms', true);
const recoveryDrainErrRate = new Rate('q1_recovery_drain_error');
const vusGauge = new Gauge('q1_observed_vus');

http.setResponseCallback(http.expectedStatuses(200, 201, 409));

function buildOptions() {
  if (mode === 't1_requests' || mode === 't2_visitors' || mode === 'probe') {
    return {
      noCookiesReset: false,
      scenarios: {
        q1_work: {
          executor: 'shared-iterations',
          vus,
          iterations: targetCount,
          maxDuration,
          gracefulStop: '15s',
        },
      },
      summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
    };
  }
  if (mode === 't3_arrival' || mode === 'scarce_940_arrival') {
    return {
      noCookiesReset: false,
      scenarios: {
        q1_work: {
          executor: 'constant-arrival-rate',
          rate: arrivalRate,
          timeUnit: arrivalTimeUnit,
          duration,
          preAllocatedVUs: Math.min(vus, maxVus),
          maxVUs: maxVus,
          gracefulStop: '15s',
        },
      },
      summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
    };
  }
  if (mode === 't4_overload') {
    return {
      noCookiesReset: true,
      scenarios: {
        q1_work: {
          executor: 'ramping-vus',
          startVUs: 100,
          stages: [
            { duration: '15s', target: 500 },
            { duration: '20s', target: 1000 },
            { duration: '20s', target: 1250 },
            { duration: '20s', target: 1500 },
            { duration: '15s', target: 100 },
          ],
          gracefulRampDown: '10s',
          gracefulStop: '10s',
        },
      },
      summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
    };
  }
  // scarce_940 burst
  return {
    noCookiesReset: true,
    scenarios: {
      q1_work: {
        executor: 'constant-vus',
        vus,
        duration,
        gracefulStop: '5s',
      },
    },
    summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  };
}

export const options = buildOptions();

function recordOp(res, kind, inDrain = false) {
  reqTotal.add(1);
  if (kind === 'catalog') catalogMs.add(res.timings.duration);
  else if (kind === 'asset') assetMs.add(res.timings.duration);
  else if (kind === 'login') loginMs.add(res.timings.duration);

  if (res.status === 0) {
    techErrRate.add(true);
    if (inDrain) recoveryDrainErrRate.add(true);
    errTransport.add(1);
    return false;
  }
  if (res.status >= 500) {
    techErrRate.add(true);
    if (inDrain) recoveryDrainErrRate.add(true);
    err5xx.add(1);
    return false;
  }
  if (kind === 'catalog' || kind === 'asset') {
    const ok = res.status === 200;
    techErrRate.add(!ok);
    if (inDrain) recoveryDrainErrRate.add(!ok);
    if (!ok) errUnexpected.add(1);
    return ok;
  }
  if (kind === 'login') {
    const ok = res.status === 200 && Boolean(http.cookieJar().cookiesForURL(base).flash_demo);
    techErrRate.add(!ok);
    if (inDrain) recoveryDrainErrRate.add(!ok);
    if (ok) loginOk.add(1);
    else errUnexpected.add(1);
    return ok;
  }

  let body = null;
  try { body = res.json(); } catch {}
  if (res.status === 201 && body?.code === 'CREATED') {
    checkoutCreated.add(1);
    checkoutSuccessMs.add(res.timings.duration);
    techErrRate.add(false);
    if (inDrain) recoveryDrainErrRate.add(false);
    return true;
  }
  if (res.status === 409) {
    bizRejects.add(1);
    const c = body?.code;
    if (c === 'SOLD_OUT') bizSoldOut.add(1);
    else if (c === 'LOCAL_STOCK_UNAVAILABLE') bizLocalStock.add(1);
    else if (c === 'USER_LIMIT') bizUserLimit.add(1);
    techErrRate.add(false);
    if (inDrain) recoveryDrainErrRate.add(false);
    return true;
  }
  techErrRate.add(true);
  if (inDrain) recoveryDrainErrRate.add(true);
  errUnexpected.add(1);
  return false;
}

function doCheckout(buyerId, idx, inDrain = false, singleUnit = false) {
  const loginRes = http.post(
    `${base}/api/session/demo-login`,
    JSON.stringify({ user_id: buyerId }),
    { headers: { 'Content-Type': 'application/json', 'X-Visitor-Id': `v4-${idx}` }, tags: { operation: 'login' }, timeout: '8s' },
  );
  loginReqs.add(1);
  if (!recordOp(loginRes, 'login', inDrain)) return false;

  const skuA = 1 + (idx % 8);
  const skuB = 1 + ((skuA + 2) % 8);
  const items = (singleUnit || idx % 3 === 0)
    ? [{ product_id: skuA, quantity: 1 }]
    : [{ product_id: skuA, quantity: 1 }, { product_id: skuB, quantity: 1 }];
  checkoutAttempts.add(1);
  offeredValidCheckouts.add(1);
  const coRes = http.post(
    `${base}/api/flashsale/checkout`,
    JSON.stringify({ user_id: buyerId, payment_method: 'QRIS', items }),
    {
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
        'X-Visitor-Id': `v4-${idx}`,
      },
      tags: { operation: 'checkout' },
      timeout: '10s',
    },
  );
  return recordOp(coRes, 'checkout', inDrain);
}

let vuCoSeq = 0;

export default function () {
  const idx = exec.scenario.iterationInTest;
  const vu = exec.vu.idInTest;
  vusGauge.add(exec.instance.vusActive);

  if (mode === 't1_requests') {
    const mod = idx % 20;
    if (mod < 14) {
      catalogReqs.add(1);
      recordOp(http.get(`${base}/api/products`, { tags: { operation: 'catalog' }, timeout: '8s' }), 'catalog');
    } else if (mod < 18) {
      assetReqs.add(1);
      recordOp(http.get(`${base}${ASSETS[idx % ASSETS.length]}`, { tags: { operation: 'asset' }, timeout: '8s' }), 'asset');
    } else if (mod === 18) {
      const uid = 1000 + (idx % buyerCount);
      loginReqs.add(1);
      recordOp(http.post(`${base}/api/session/demo-login`, JSON.stringify({ user_id: uid }), { headers: { 'Content-Type': 'application/json' }, tags: { operation: 'login' }, timeout: '8s' }), 'login');
    } else {
      const uid = 1000 + ((vu - 1 + (Math.floor(idx / 20) * 17)) % buyerCount);
      if (!http.cookieJar().cookiesForURL(base).flash_demo) {
        loginReqs.add(1);
        if (!recordOp(http.post(`${base}/api/session/demo-login`, JSON.stringify({ user_id: uid }), { headers: { 'Content-Type': 'application/json' }, tags: { operation: 'login' }, timeout: '8s' }), 'login')) return;
      }
      const skuA = 1 + (idx % 8);
      checkoutAttempts.add(1);
      offeredValidCheckouts.add(1);
      const coRes = http.post(
        `${base}/api/flashsale/checkout`,
        JSON.stringify({ user_id: uid, payment_method: 'QRIS', items: [{ product_id: skuA, quantity: 1 }] }),
        { headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, tags: { operation: 'checkout' }, timeout: '10s' },
      );
      recordOp(coRes, 'checkout');
    }
    return;
  }

  if (mode === 't2_visitors' || mode === 't3_arrival' || mode === 'probe') {
    const t0 = Date.now();
    visitorsStarted.add(1);
    const visId = `v4-${String(idx).padStart(6, '0')}`;
    if (idx >= 0 && idx < targetCount) {
      const bucketIdx = Math.min(9, Math.floor((idx * 10) / targetCount));
      visBucketCounts[bucketIdx].add(1);
    } else {
      visitorOutOfRange.add(1);
    }

    catalogReqs.add(1);
    let ok = recordOp(http.get(`${base}/api/products`, { headers: { 'X-Visitor-Id': visId }, tags: { operation: 'catalog' }, timeout: '8s' }), 'catalog');

    if (ok && (idx % 10 === 0)) {
      assetReqs.add(1);
      ok = recordOp(http.get(`${base}${ASSETS[idx % ASSETS.length]}`, { headers: { 'X-Visitor-Id': visId }, tags: { operation: 'asset' }, timeout: '8s' }), 'asset') && ok;
    }

    if (ok && (idx % 100 === 0)) {
      const buyerId = 1000 + ((Math.floor(idx / 100)) % buyerCount);
      ok = doCheckout(buyerId, idx) && ok;
    }

    const elapsedFromStart = Date.now() - exec.scenario.startTime;
    journeyMs.add(Date.now() - t0);
    if (ok) {
      visitorsCompleted.add(1);
      if (elapsedFromStart <= deadlineMs) preDeadlineCompleted.add(1);
      else postDeadlineCompleted.add(1);
    } else {
      visitorsFailed.add(1);
    }
    return;
  }

  if (mode === 'scarce_940_arrival') {
    const t0 = Date.now();
    visitorsStarted.add(1);
    const visId = `v4-940-${String(idx).padStart(6, '0')}`;
    catalogReqs.add(1);
    let ok = recordOp(http.get(`${base}/api/products`, { headers: { 'X-Visitor-Id': visId }, tags: { operation: 'catalog' }, timeout: '8s' }), 'catalog');
    if (ok && (idx % 10 === 0)) {
      assetReqs.add(1);
      ok = recordOp(http.get(`${base}${ASSETS[idx % ASSETS.length]}`, { headers: { 'X-Visitor-Id': visId }, tags: { operation: 'asset' }, timeout: '8s' }), 'asset') && ok;
    }
    // 25% of arriving visitors attempt immediate 1-unit flash-sale purchase against the canonical 940-unit stock!
    if (ok && (idx % 4 === 0)) {
      const buyerId = 1000 + ((Math.floor(idx / 4)) % buyerCount);
      ok = doCheckout(buyerId, idx, false, true) && ok;
    }
    journeyMs.add(Date.now() - t0);
    if (ok) visitorsCompleted.add(1);
    else visitorsFailed.add(1);
    return;
  }

  // t4_overload or scarce_940 (C-standard 40/60 checkout mix)
  const elapsedSec = (Date.now() - exec.scenario.startTime) / 1000;
  const inDrain = mode === 't4_overload' && elapsedSec >= 75;
  const browsing = (vuCoSeq % 5) < 2;
  if (browsing) {
    catalogReqs.add(1);
    recordOp(http.get(`${base}/api/products`, { tags: { operation: 'catalog' }, timeout: '10s' }), 'catalog', inDrain);
  } else {
    const uid = 1000 + ((vu - 1 + vuCoSeq * shardCount * 11) % buyerCount);
    doCheckout(uid, idx, inDrain);
  }
  vuCoSeq += 1;
  sleep(mode === 'scarce_940' ? 0.05 : 0.15);
}
