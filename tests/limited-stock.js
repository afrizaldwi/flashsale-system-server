import http from 'k6/http';
import { Counter } from 'k6/metrics';
import exec from 'k6/execution';
import { check, sleep } from 'k6';

const base = __ENV.BASE_URL;
if (!/^http:\/\/127\.0\.0\.1:18\d{3}$/.test(base || '')) throw new Error('Use a dedicated loopback fixture');
const committed = new Counter('limited_stock_commits');
const soldOut = new Counter('limited_stock_sold_out');

export const options = {
  scenarios: { checkout: { executor: 'per-vu-iterations', vus: 50, iterations: 10, maxDuration: '60s' } },
  thresholds: {
    checks: ['rate==1'],
    iterations: ['count==500'],
    limited_stock_commits: ['count==50'],
    limited_stock_sold_out: ['count==450'],
  },
};

export default function () {
  const user = 1000 + (exec.vu.idInTest - 1) * 10 + exec.vu.iterationInScenario;
  const login=http.post(base+'/api/session/demo-login',JSON.stringify({user_id:user}),{headers:{'Content-Type':'application/json'}});
  if (!check(login,{'demo login succeeded':r=>r.status===200})) return;
  const res = http.post(base + '/api/flashsale/checkout', JSON.stringify({
    user_id: user, payment_method: 'QRIS', items: [{ product_id: 4, quantity: 1 }],
  }), { headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() } });
  const order = res.status === 201 && res.json('code') === 'CREATED';
  const rejected = res.status === 409 && res.json('code') === 'SOLD_OUT';
  committed.add(order ? 1 : 0);
  soldOut.add(rejected ? 1 : 0);
  check(res, { 'committed or legitimate sold-out': () => order || rejected });
  sleep(0.02);
}
