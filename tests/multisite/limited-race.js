import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter, Rate } from 'k6/metrics';

const base = __ENV.BASE_URL || 'http://127.0.0.1:8080';
const sku = Number(__ENV.RACE_SKU || 2); // default SKU 2 = 50 total seeded stock across 3 shards (17+17+16)
const vus = Number(__ENV.VUS || 50);
const itersPerVu = Number(__ENV.ITERS_PER_VU || 10);

const commits = new Counter('race_commits');
const soldOut = new Counter('race_sold_out');
const localUnavail = new Counter('race_local_stock_unavail');
const userLimit = new Counter('race_user_limit');
const techErr = new Rate('race_tech_error');

http.setResponseCallback(http.expectedStatuses(200, 201, 409));

export const options = {
  noCookiesReset: true,
  scenarios: {
    race: {
      executor: 'per-vu-iterations',
      vus,
      iterations: itersPerVu,
      maxDuration: '60s',
    },
  },
  thresholds: {
    race_tech_error: ['rate==0'],
  },
};

export default function () {
  const buyer = 1000 + (exec.vu.idInTest - 1) * itersPerVu + exec.vu.iterationInScenario;
  const login = http.post(base + '/api/session/demo-login', JSON.stringify({ user_id: buyer }), {
    headers: { 'Content-Type': 'application/json' },
    timeout: '10s',
  });
  if (login.status !== 200) {
    techErr.add(true);
    return;
  }

  const res = http.post(
    base + '/api/flashsale/checkout',
    JSON.stringify({ user_id: buyer, payment_method: 'QRIS', items: [{ product_id: sku, quantity: 1 }] }),
    { headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, timeout: '10s' },
  );
  let body = {};
  try { body = res.json() || {}; } catch {}

  const okCreated = res.status === 201 && body.code === 'CREATED';
  const isSoldOut = res.status === 409 && body.code === 'SOLD_OUT';
  const isLocalUnavail = res.status === 409 && body.code === 'LOCAL_STOCK_UNAVAILABLE';
  const isUserLimit = res.status === 409 && body.code === 'USER_LIMIT';

  commits.add(okCreated ? 1 : 0);
  soldOut.add(isSoldOut ? 1 : 0);
  localUnavail.add(isLocalUnavail ? 1 : 0);
  userLimit.add(isUserLimit ? 1 : 0);
  const valid = okCreated || isSoldOut || isLocalUnavail || isUserLimit;
  techErr.add(!valid);
  check(res, { 'race outcome invariant valid': () => valid });
}
