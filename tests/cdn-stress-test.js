import http from 'k6/http';
import { Counter, Rate } from 'k6/metrics';
import { sleep } from 'k6';
import exec from 'k6/execution';

const base = __ENV.BASE_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base || '')) throw new Error('Use a loopback fixture URL');
const assets = open('../frontend/asset-manifest.sha256').trim().split(/\r?\n/).map(row=>row.split(' ')[2])
  .filter(key=>key.includes('-v1.') || key.startsWith('bundle/'));
const cache = new Counter('cache_responses');
const hit = new Rate('cache_hit');
const technical = new Rate('asset_error');
export const options = {
  vus: Number(__ENV.VUS || 10),
  duration: __ENV.DURATION || '20s',
  gracefulStop: '4s',
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: { asset_error: ['rate<0.05'] },
};

export default function () {
  const asset = assets[(exec.vu.idInTest + exec.vu.iterationInScenario) % assets.length];
  const response = http.get(base + '/assets/' + asset, { timeout: '10s' });
  const status = response.headers['X-Cache-Status'] || 'EXPRESS';
  cache.add(1, { status });
  hit.add(status === 'HIT');
  const mime = asset.endsWith('.js') ? 'javascript' : asset.endsWith('.css') ? 'text/css' : asset.endsWith('.svg') ? 'image/svg+xml' : 'image/webp';
  technical.add(response.status !== 200 || !String(response.headers['Content-Type']).includes(mime));
  sleep(0.2);
}
