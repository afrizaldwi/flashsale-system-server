# C5 CDN Regression Verification

**Status: PARTIAL.** Real CDN behavior passed. Seven of eight matched asset benchmark cells met the 5% error gate. The 1,000-VU direct Express arm exceeded it. The Nginx CDN and MinIO configuration was preserved. [Run phases](../../results/full/fs-rebuild-review-20261121-042956-full/phases.ndjson)

The live deployment retest fetched the 18 manifest assets three times through the persistent ingress, with all 54 SHA-256 checks passing. Each existing edge returned 9 real MISS and 18 real HIT responses. The ingress, MinIO, both edge container IDs and the origin/cache volume names matched before and after the backend refresh. [Persistent CDN and deployment evidence](../../results/p6/persistent-20261121-070958/events.ndjson)

The original evidence validated the same 18 asset paths and hashes through direct Express and through the CDN. At 1,000 VUs the dual-edge arm delivered 4,309.40 requests/s, 81.77 ms p95 and 1.44% technical errors. Separate fixture evidence covers TTL expiry, degraded origin service, eviction and fresh MinIO origin recovery. [Historical C5 evidence](../../results/checkpoints/C5.md)

| VUs | Direct Express req/s | Direct p95 | Direct errors | Dual-edge req/s | Edge p95 | Edge errors |
|---:|---:|---:|---:|---:|---:|---:|
| 10 | 46.21 | 25.67 ms | 0.00% | 48.63 | 5.82 ms | 0.00% |
| 100 | 382.55 | 190.35 ms | 0.00% | 481.34 | 16.08 ms | 0.00% |
| 500 | 497.41 | 1,193.40 ms | 3.45% | 1,647.99 | 253.70 ms | 0.59% |
| 1,000 | 360.71 | 4,662.62 ms | 15.29% | 2,111.15 | 550.76 ms | 4.41% |

The recheck verified all 18 asset hashes. Both edges produced MISS and HIT and warmed all manifest objects. At 1,000 VUs the edge hit rate was 95.59%. The test verified eight assets through the surviving edge, HTTP 502 when both edges stopped, and two recovered edge identities. Checkout alongside CDN traffic committed 894 orders with 36.11 ms p95 and both k6 workloads met their thresholds. The combined backup produced a verified 1,214,987-byte dump. The run tracked 52 origin fetches and 726,250 origin bytes. Totals include warmup and probes.

The control and edge tests used the same asset paths and duration on one shared host. The post-implementation edge result was slower than the historical sample. [New CDN observations](../../results/full/fs-rebuild-review-20261121-042956-full/cdn.ndjson)

## Cache expiry and origin recovery retest

The focused run reused the existing local fixture images. It ran each Nginx edge in turn alongside MinIO, with a peak of two containers. Each edge returned `MISS`, `HIT`, and `EXPIRED` with identical WebP bytes and HTTP 200 under the three-second test TTL. When the isolated MinIO origin stopped, those same bytes returned as `STALE` with HTTP 200, while an uncached request returned HTTP 504. The v1 and v2 URLs returned distinct expected hashes on both edges.

The asset job restored 19 objects into a fresh recovery bucket and verified the stored hashes. An independent check recalculated all 19 host snapshot hashes. In the 1 MiB cache case, the oldest of the 75 test objects returned a fresh `MISS` with HTTP 200 and matching bytes. Teardown and a separate Docker label query both found zero containers, volumes and networks for the fixture. These component results supplement the previous simultaneous dual-edge ingress benchmark. [Focused evidence summary](../../results/p5/fs-rebuild-review-20261121-061557-p5-edge/2026-11-20T23-15-57-288Z/regression-summary.json) · [Raw events](../../results/p5/fs-rebuild-review-20261121-061557-p5-edge/2026-11-20T23-15-57-288Z/evidence.ndjson)


## Static-asset scope audit after lecturer review

The current CDN route covers `/assets/` only. In `frontend/index.html`, the product logo and image paths use `/assets/...`, but stylesheets (`/styles.css`, `/storefront-views.css`, `/storefront-print.css`) and application scripts (`/storefront-state.js`, `/storefront-ui.js`, `/storefront-checkout.js`, `/storefront-screens.js`, `/app.js`) use root paths. The active `nginx/lb.conf` serves those root paths from the ingress static root; only the included `/assets/` location is routed to `asset_edges` in P5 mode.

Therefore, the existing P5 cache evidence proves product images, banners and branding assets through the two edges, but it does **not** prove that CSS and JavaScript are delivered through the CDN. This is an implementation-scope gap relative to the lecturer's broader request to identify and route the static assets used by the storefront. The next P5 revision should move versioned CSS/JS (and fonts if present) behind the edge route, verify content hashes and cache states, and retest cold/warm cache plus edge/origin failures. Do not claim this expansion is already implemented.

## Cycle c5bea330

The P1 suite completed the real database-backed buyer journey at 320/390/834 px, including a dropped response, retry, invoice and page refresh. The unit-only invocation reported 18 pass, 0 fail, 2 skips; the live checkout invocation reported 3 pass. Compose validation returned zero for seven configurations. T01/T02/T03 recovered their final audited receipts, and both edges served all 28 manifest objects. P3 remains below acceptance. The read-only persistent health/static checks, fixture failures and file-change inventory are in results/engineering-cycle-20261121-c5bea330.
