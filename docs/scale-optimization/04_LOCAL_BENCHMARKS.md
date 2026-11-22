# Local performance validation

Fresh fixtures used the same ingress, two backends, one primary with standby, seeded stock, two-item cross carts and 200 ms think time. The baseline arm used the historical 60-second script. The three short engineering arms used 15-second holds to screen five levels and repeated the 1,000-VU heavy workload. They are short burst tests. Hot and uniform arms each use one item per cart. The minute arms repeat the 1,000-VU heavy workload for 60 seconds. Minute-backoff waits 1–2 additional seconds after overload and changes offered traffic. The optional event-arrival profile uses a scaled triangular wave; EVENT_VISITORS, EVENT_SECONDS, EVENT_SAMPLE, EVENT_PEAK_FACTOR and REQUESTS_PER_VISITOR control its integral and peak. Each arrival run targeted 300 scaled visitor sessions with two requests each. The original opt-in cache runs exposed a handler parameter error and produced catalog failures. Both corrected runs verified live HIT headers and returned zero technical errors. The largest physical test used 1,000 VUs.

The technical gate is <5% of observed HTTP outcomes. Intentional 429 and documented business rejections are counted separately. The queue target is at most five seconds from durable admission to worker start, including the maximum. Waiting-room time is additional. Browser-equivalent async polling adds HTTP requests to the denominator. Compare committed orders/s, admission rejections and terminal status together. Sync rates use unique HTTP 201 receipts over k6 elapsed time. Queue rates use DB commits during the first 15 seconds (60 for minute arms) from the first recorded ticket; late finishes appear in the terminal count. These observation windows and closed-loop client behavior limit direct throughput comparisons.

| Arm | Trial | HTTP/s | Technical % | Committed/s | Final orders | Admission 429 | Business 409 | Checkout API p95 ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| base | checkout-100 | 340.11 | 0.00 | 305.75 | 18442 | 0 | 0 | 223.02 |
| base | checkout-500 | 351.97 | 2.06 | 309.36 | 19061 | 0 | 0 | 1506.56 |
| base | checkout-1000 | 625.41 | 49.06 | 256.58 | 15839 | 0 | 0 | 1574.33 |
| base | balanced-100 | 467.12 | 0.00 | 279.90 | 16854 | 0 | 0 | 40.48 |
| base | hot-100 | 163.81 | 0.26 | 146.38 | 8869 | 0 | 0 | 1043.94 |
| base | limited-hot-100 | 471.64 | 0.00 | 0.83 | 50 | 0 | 25581 | 39.89 |
| base | browse-100 | 482.03 | 0.00 | 49.08 | 2955 | 0 | 0 | 39.10 |
| base | mixed-100 | 475.60 | 0.00 | 142.46 | 8577 | 0 | 0 | 46.28 |
| control | checkout-100 | 391.79 | 0.00 | 351.26 | 5383 | 0 | 0 | 171.40 |
| control | checkout-250 | 401.82 | 0.18 | 361.80 | 5650 | 0 | 0 | 569.70 |
| control | checkout-500 | 394.16 | 4.50 | 338.21 | 5507 | 0 | 0 | 1473.45 |
| control | checkout-750 | 489.65 | 21.60 | 338.67 | 5619 | 0 | 0 | 1550.34 |
| control | checkout-1000 | 632.01 | 43.11 | 302.92 | 5081 | 0 | 0 | 1572.52 |
| control | hot-1000 | 628.26 | 66.87 | 152.55 | 2551 | 0 | 0 | 1585.90 |
| control | browse-1000 | 1470.32 | 4.92 | 71.88 | 1124 | 0 | 0 | 171.62 |
| control | mixed-1000 | 1264.95 | 7.60 | 115.49 | 1836 | 0 | 0 | 1016.13 |
| control | repeat-1000 | 643.16 | 44.40 | 301.22 | 5044 | 0 | 0 | 1567.41 |
| opt | checkout-100 | 411.02 | 0.00 | 370.20 | 5659 | 0 | 0 | 121.51 |
| opt | checkout-250 | 397.64 | 0.35 | 355.98 | 5615 | 0 | 0 | 640.87 |
| opt | checkout-500 | 383.40 | 4.44 | 332.10 | 5399 | 0 | 0 | 1454.47 |
| opt | checkout-750 | 489.30 | 21.95 | 337.03 | 5580 | 0 | 0 | 1550.83 |
| opt | checkout-1000 | 628.60 | 43.75 | 295.95 | 4952 | 0 | 0 | 1588.92 |
| opt | hot-1000 | 640.08 | 67.93 | 149.11 | 2498 | 0 | 0 | 1582.50 |
| opt | uniform-1000 | 675.90 | 19.82 | 480.39 | 8030 | 0 | 0 | 1529.88 |
| opt | browse-1000 | 1444.63 | 5.48 | 73.48 | 1151 | 0 | 0 | 166.70 |
| opt | mixed-1000 | 1299.45 | 5.64 | 122.67 | 1946 | 0 | 0 | 889.50 |
| opt | repeat-1000 | 669.77 | 45.73 | 304.40 | 5092 | 0 | 0 | 1563.26 |
| queue | checkout-100 | 194.16 | 0.00 | 89.20 | 1338 | 275 | 0 | 53.94 |
| queue | checkout-250 | 646.25 | 0.24 | 158.40 | 2380 | 5056 | 0 | 47.34 |
| queue | checkout-500 | 1845.87 | 1.13 | 29.73 | 486 | 25730 | 0 | 90.01 |
| queue | checkout-750 | 2137.99 | 1.66 | 11.40 | 218 | 30841 | 0 | 70.64 |
| queue | checkout-1000 | 2161.46 | 3.10 | 11.27 | 233 | 31589 | 0 | 102.39 |
| queue | hot-1000 | 2315.81 | 3.56 | 10.60 | 210 | 32594 | 0 | 74.10 |
| queue | uniform-1000 | 2182.83 | 4.33 | 11.33 | 210 | 30558 | 0 | 190.98 |
| queue | browse-1000 | 1334.32 | 4.05 | 45.20 | 680 | 362 | 0 | 172.11 |
| queue | mixed-1000 | 1341.46 | 6.02 | 42.27 | 655 | 1272 | 0 | 172.67 |
| queue | repeat-1000 | 2163.64 | 4.76 | 10.60 | 193 | 30648 | 0 | 151.14 |
| minute-opt | minute-1000 | 624.66 | 38.58 | 324.40 | 20024 | 0 | 0 | 1562.72 |
| minute-queue | minute-1000 | 2295.94 | 1.54 | 5.88 | 609 | 120583 | 0 | 61.78 |
| minute-backoff | minute-1000 | 802.63 | 2.19 | 122.97 | 7378 | 29972 | 0 | 56.01 |
| event-control | event-arrival | 57.58 | 0.00 | 6.05 | 63 | 0 | 0 | 18.42 |
| event-opt | event-arrival | 57.31 | 91.97 | 4.60 | 48 | 0 | 0 | 38.22 |
| event-queue | event-arrival | 60.43 | 84.42 | 3.27 | 49 | 0 | 0 | 20.00 |
| eventfix-opt | event-arrival | 57.37 | 0.00 | 5.76 | 60 | 0 | 0 | 59.17 |
| eventfix-queue | event-arrival | 61.17 | 0.00 | 3.53 | 53 | 0 | 0 | 47.30 |


Queue enqueued and terminal totals include drain. 202/s covers immediate PENDING replies. Later admissions from the waiting room also count in durable enqueue totals. Each client ticket is cross-checked against stored keys. Oldest age and depth are sampled; a peak between samples can be higher. The dwell maxima include every completed command.

| Trial | HTTP 202/s | DB enqueue/s | Submission errors % | Enqueued | Confirmed | Rejected | Expired | Dead | Missing tickets | Queue p50/p95/p99/max s | Processing p50/p95/p99/max s | Max room s | Sample peak depth | Sample max oldest s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|---:|---:|
| queue/checkout-100 | 81.95 | 89.20 | 0.00 | 1338 | 1338 | 0 | 0 | 0 | 0 | 0.01 / 0.04 / 0.04 / 0.05 | 0.01 / 0.02 / 0.03 / 0.06 | 0.00 | 1 | 0.01 |
| queue/checkout-250 | 144.68 | 158.53 | 0.31 | 2380 | 2380 | 0 | 0 | 0 | 0 | 0.01 / 0.07 / 0.12 / 0.15 | 0.01 / 0.02 / 0.03 / 0.05 | 0.00 | 2 | 0.01 |
| queue/checkout-500 | 29.78 | 32.40 | 1.17 | 486 | 486 | 0 | 0 | 0 | 0 | 0.39 / 1.55 / 2.19 / 2.24 | 0.03 / 0.12 / 0.25 / 0.35 | 0.00 | 25 | 1.77 |
| queue/checkout-750 | 13.15 | 14.20 | 1.65 | 218 | 218 | 0 | 0 | 0 | 0 | 1.07 / 2.76 / 2.90 / 2.94 | 0.07 / 0.22 / 0.29 / 0.30 | 0.00 | 25 | 2.70 |
| queue/checkout-1000 | 13.70 | 13.07 | 3.00 | 233 | 233 | 0 | 0 | 0 | 0 | 0.71 / 2.28 / 2.40 / 2.43 | 0.08 / 0.23 / 0.27 / 0.31 | 0.00 | 18 | 1.41 |
| queue/hot-1000 | 12.75 | 13.80 | 3.56 | 210 | 210 | 0 | 0 | 0 | 0 | 1.57 / 3.09 / 3.36 / 3.43 | 0.10 / 0.25 / 0.34 / 0.43 | 0.00 | 25 | 2.20 |
| queue/uniform-1000 | 12.70 | 13.60 | 4.41 | 210 | 210 | 0 | 0 | 0 | 0 | 0.97 / 2.19 / 2.43 / 2.45 | 0.08 / 0.22 / 0.32 / 0.42 | 0.00 | 20 | 1.58 |
| queue/browse-1000 | 41.52 | 45.33 | 4.32 | 680 | 680 | 0 | 0 | 0 | 0 | 0.02 / 0.05 / 0.08 / 0.10 | 0.03 / 0.05 / 0.07 / 0.15 | 0.00 | 2 | 0.05 |
| queue/mixed-1000 | 40.17 | 43.60 | 6.37 | 655 | 655 | 0 | 0 | 0 | 0 | 0.41 / 0.80 / 0.94 / 0.96 | 0.03 / 0.06 / 0.08 / 0.14 | 0.00 | 33 | 0.96 |
| queue/repeat-1000 | 11.60 | 12.60 | 4.02 | 193 | 193 | 0 | 0 | 0 | 0 | 0.54 / 2.52 / 2.78 / 2.89 | 0.08 / 0.25 / 0.36 / 0.49 | 0.00 | 16 | 1.73 |
| minute-queue/minute-1000 | 5.66 | 5.88 | 0.96 | 609 | 609 | 0 | 0 | 0 | 0 | 0.59 / 6.44 / 7.26 / 7.40 | 0.06 / 0.20 / 0.25 / 0.40 | 31.68 | 46 | 6.20 |
| minute-backoff/minute-1000 | 118.70 | 122.97 | 2.57 | 7378 | 7378 | 0 | 0 | 0 | 0 | 0.02 / 0.09 / 0.12 / 0.27 | 0.01 / 0.02 / 0.02 / 0.15 | 0.00 | 6 | 0.04 |
| event-queue/event-arrival | 4.71 | 3.27 | 0.00 | 49 | 49 | 0 | 0 | 0 | 0 | 0.02 / 0.06 / 0.07 / 0.07 | 0.01 / 0.01 / 0.02 / 0.02 | 0.00 | 0 | 0.00 |
| eventfix-queue/event-arrival | 5.09 | 3.53 | 0.00 | 53 | 53 | 0 | 0 | 0 | 0 | 0.02 / 0.04 / 0.05 / 0.05 | 0.01 / 0.03 / 0.03 / 0.03 | 0.00 | 0 | 0.00 |


| Arm | Trial | Profile samples | Pool p95 ms | Product-lock query p95 ms | Sample transaction p95 ms | Last lock waiters | Last DB CPU | DB memory | Cumulative DB block I/O | TCP refusals | HTTP 503 |
|---|---|---:|---:|---:|---:|---:|---:|---|---|---:|---:|
| base | checkout-1000 | 504 | 1500.64 | 91.00 | 105.75 | 6 | 150.90% | 82.4MiB / 512MiB | 0B / 685MB | 1171 | 17768 |
| control | checkout-1000 | 153 | 1499.96 | 67.18 | 81.99 | 0 | 60.23% | 71.55MiB / 512MiB | 0B / 401MB | 930 | 3640 |
| control | hot-1000 | 81 | 1500.01 | 91.29 | 98.32 | 9 | 0.03% | 71.42MiB / 512MiB | 0B / 425MB | 894 | 6131 |
| control | repeat-1000 | 155 | 1500.09 | 72.69 | 82.07 | 0 | 30.16% | 73.38MiB / 512MiB | 0B / 518MB | 1059 | 3723 |
| opt | checkout-1000 | 158 | 1499.40 | 69.09 | 80.65 | 1 | 65.58% | 54.91MiB / 512MiB | 0B / 199MB | 819 | 3783 |
| opt | hot-1000 | 79 | 1500.66 | 146.88 | 155.73 | 2 | 33.22% | 55MiB / 512MiB | 0B / 223MB | 991 | 6293 |
| opt | uniform-1000 | 255 | 1499.24 | 22.99 | 41.00 | 0 | 0.03% | 55.05MiB / 512MiB | 0B / 300MB | 1042 | 1197 |
| opt | repeat-1000 | 162 | 1500.07 | 68.56 | 83.50 | 0 | 39.14% | 57.04MiB / 512MiB | 0B / 395MB | 1511 | 3613 |
| queue | checkout-1000 | 7 | 0.14 | 25.47 | 246.81 | 0 | 16.44% | 73.59MiB / 512MiB | 0B / 253MB | 1090 | 48 |
| queue | hot-1000 | 7 | 22.77 | 74.38 | 280.76 | 0 | 14.00% | 73.32MiB / 512MiB | 0B / 264MB | 1347 | 13 |
| queue | uniform-1000 | 6 | 1.46 | 18.82 | 234.19 | 0 | 15.95% | 73.07MiB / 512MiB | 0B / 275MB | 1560 | 4 |
| queue | repeat-1000 | 6 | 0.02 | 14.37 | 245.34 | 0 | 12.31% | 74.36MiB / 512MiB | 0B / 326MB | 1439 | 274 |

Each load ended with a database inventory audit. Full API percentiles, business outcomes, retries, queue age, generator logs and container samples are in [benchmark details](../../results/scale-optimization/benchmark-details.json) and the per-fixture events, k6 JSON and writer NDJSON under results/p3-write-scaling/fs-write-scale1m-1121-*-a. PostgreSQL block I/O counters are cumulative. The product-lock query includes its round trip. Sample transaction duration excludes the pool and includes commit.

## Host attribution at 1,000 VUs

During the 60-second optimized synchronous trial, k6 consumed 0.52–0.66 logical CPUs across sampled intervals. The queue trial consumed 1.48–1.79, and the backoff trial 0.69–0.83. Sampled Docker VM CPU peaked at 41.4%, 50.0% and 43.3%, respectively. These measurements rule out exhaustion of all 12 logical CPUs by k6. They cannot assign each TCP refusal to the generator, host forwarding, ingress or backend. PostgreSQL lock samples and pool waits locate contention in the synchronous path. The queued path spent much of its HTTP capacity returning 429. Sustained admission and completed work fell despite spare aggregate CPU.

The minute queue trial recorded 1338 refused connections and 871 HTTP 503 responses. With backoff it recorded 1092 refusals and zero HTTP 503. Submission-only technical error rates were 0.96% and 2.57%, respectively. The regular queue accepted 609 commands over the run including drain, with 353 commits during the first minute. The backoff arm accepted and committed 7378 in its measurement minute. No business rejection occurred in those high-stock fixtures. A separate last-unit test forced the SOLD_OUT branch.

The sampled event profile targeted 300 visitor sessions in each fixture. The control completed 300 with no dropped arrivals. The corrected optimized arm completed 299 and dropped one; the corrected queue arm completed 292 and dropped eight. All emitted HTTP outcomes in those corrected trials passed the technical checks. Dropped arrivals are reported separately from HTTP error rate.
