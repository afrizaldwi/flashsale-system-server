# Stage A single-writer diagnosis

Stage A retains the five-connection pool on each of two backends, 1.5-second acquisition timeout, two-second PostgreSQL lock timeout, and three-second statement timeout. The default checkout transaction and business error codes stay in place. The experiment adds optional timing samples, not a new admission policy or a database tuning profile.

## Initial high-stock measurement

Each trial ran k6 for 60 seconds through one fixture ingress and two fixed backends. The 10:90 workload sent 10% catalog requests and 90% checkouts, with one cart of two products per checkout. Synthetic buyers and 500,000 units per product prevented an early sold-out run. The generator slept 200 ms after each request. The technical error rate excludes the documented business 409 responses and reports HTTP 429 separately. The gate is under 5%.

| VUs | Technical errors | Committed orders/s | Checkout p95 | Writer-pool timeouts | TCP refusals |
|---:|---:|---:|---:|---:|---:|
| 100 | 0.16% | 273.23 | 458.82 ms | 30 | 0 |
| 500 | 15.49% | 264.73 | 1,549.60 ms | 3,195 | 169 |
| 1,000 | 47.52% | 267.39 | 1,568.77 ms | 17,201 | 1,071 |

At each tier the backend pool-timeout count exactly matched HTTP 503. Docker sampled up to eight writer lock waits with a 100-connection server limit. The 500-VU sample of committed requests averaged 1,183.82 ms acquiring a pool connection, 25.53 ms in the ordered product-lock query, 1.51 ms for sale and quota, and 1.39 ms fetching the receipt. The product-lock phase includes a database round trip. PostgreSQL's explicit lock wait samples verify actual contention. Nginx's network namespace reported zero listener overflows and drops for these runs. The TCP refusal origin remains unresolved. Stock conservation, nonnegative stock and order invariants passed in all three trials. [Initial run with raw resource and query phase evidence](../../../results/p3-write-scaling/fs-write-20261121-110421-initial-a/analysis.json)

At 100 VUs, the balanced single-item 40:60 trial recorded 255.91 orders/s and 185.29 ms checkout p95, and the read-heavy 90:10 trial recorded 47.99 orders/s and 34.81 ms checkout p95. The high-stock hot-SKU 10:90 trial recorded 164.72 orders/s with nine sampled lock waiters. All three had zero technical errors. The 50-unit hot-SKU fixture committed exactly 50 orders and classified 24,967 attempts as business rejections, with zero technical errors. No trial in this group recorded an HTTP 429.

## Optimization decision

Throughput stayed near 265–273 commits/s as concurrency increased, while the fraction waiting past the connection deadline rose. Moving a roughly 1.4 ms receipt query out of the transaction offers little scope in this measured profile. Increasing timeouts would let callers wait longer for the same serialized writes. Increasing pool size would admit more concurrent lock contenders, and the earlier paired pool experiment exceeded the 5% limit with both pool caps. Changing rejection codes would change the measured outcome mix. These results support retaining the existing behavior for the Stage C reference. [Earlier pool comparison](../../implementation-review/C3_PERFORMANCE_AUTOSCALING_FINAL.md#writer-pool-size-comparison)

The raw PostgreSQL samples include active wait categories, ungranted locks, table changes and WAL lag. `track_io_timing` was off, so `blk_read_time` and `blk_write_time` cannot establish latency. The raw Docker resource samples include cumulative disk I/O, CPU and memory. The analysis reports endpoint p50/p95/p99 and sampled deltas.

## Frozen reference and repeat

The initial 100-VU mixed 70:30 cross-product trial measured 127.66 orders/s, 0.10% technical errors and 380.35 ms checkout p95. A second fresh fixture proved two-item receipt and deterministic replay, conflict and quota enforcement, invalid cart, invalid payment, missing product, closed sale, last-unit conservation, backend restart, standby fallback, degraded reads during writer loss and a new HTTP 201 after the writer returned. Its live regression audit verified 3 orders and 6 lines with every violation counter zero. The existing Node suites reported 17 passes and 2 fixture-dependent skips separately. [Regression timeline](../../../results/p3-write-scaling/fs-write-20261121-111349-repeat-a/events.ndjson) · [Unit transcript](../../../results/p3-write-scaling/stage-a-unit.tap)

| Repeat VUs, 10:90 | Technical errors | Orders/s | Checkout p95 | Pool timeouts |
|---:|---:|---:|---:|---:|
| 100 | 0.00% | 277.47 | 279.99 ms | 0 |
| 500 | 17.22% | 238.84 | 1,557.92 ms | 3,232 |
| 1,000 | 57.57% | 202.77 | 1,590.26 ms | 20,771 |

The repeat held the same checkout code, data, 60-second duration and resource limits. The run-to-run range is part of the comparison, particularly at 1,000 VUs. Both fixtures exited cleanly after the deliberate k6 threshold failures and recorded zero remaining containers, volumes and networks. Stage A's correctness gate passed and the higher-load performance gate remains partial. The Stage A baseline uses the original single-writer behavior with measurement enabled in the fixture only. Its S0 and S1 results therefore form a repeatability comparison of one configuration. [Repeat JSON](../../../results/p3-write-scaling/fs-write-20261121-111349-repeat-a/analysis.json)
