# Decision: retain the existing single-primary deployment

Reject promotion of the queue prototype and the standalone SQL flag for this deployment. Keep Stage C experimental. The customer-visible success criterion requires a durable confirmed order with all cart lines. The 60-second 1,000-VU comparison found:

| 90% checkout, 1,000 VUs | Commit/s | Technical errors | HTTP 429 | Queue p95 / maximum |
|---|---:|---:|---:|---:|
| Historical Stage A | 267.39 | 47.52% | 0 | synchronous |
| Fresh single-primary baseline | 256.58 | 49.06% | 0 | synchronous |
| Optimized single-primary | 324.40 | 38.58% | 0 | synchronous |
| Queue with standard client pacing | 5.88 | 1.54% | 120,583 | 6.44 / 7.40 s |
| Queue with jitter after Retry-After | 122.97 | 2.19% | 29,972 | 0.090 / 0.270 s |

The queue met the <5% HTTP technical-error target in both minute trials. The standard client missed the five-second maximum queue-wait target. With backoff, demand changed and throughput still fell below half of the fresh synchronous control. Waiting-room dwell reached 31.68 seconds before admission in the standard trial. Of 609 eventual commits, only 353 finished in the first minute. With backoff, all 7,378 finished in the measurement window. Neither trial lost a recorded client ticket during normal drain. The 15-second matrix and repeat also show why a low HTTP error percentage alone cannot justify adoption.

One optimized SQL run improved throughput over the fresh baseline, but two 15-second heavy comparisons showed overlapping throughput and error rates for the old and optimized paths. The change saves one database round trip per new order. This evidence does not establish a reproducible improvement sufficient to change the persistent deployment. The queued hot-SKU test was admission-limited; retain one stock authority per product. The isolated legacy two-writer comparison lost throughput in all eight historical pairs.

Worker interruption, idempotent replay, stock conservation and replay from a restored snapshot were demonstrated. The new restore drill independently identified a command accepted after the snapshot that the backup omitted. Recovery after promoting a fenced standby and recovery after restoring a backup have different acknowledged-data boundaries. End-to-end lossless P4 recovery is unproven.

The million-visitor and million-active-user objectives have a parameterized model and five architectural diagrams in report 05. All partition, cache hit, regional recovery and per-lane capacity assumptions require independent validation. The largest physical load test here was 1,000 VUs.

The feature flags and additional database schema belong to disposable fixtures. Selection of PostgreSQL as the durable queue reused the existing transaction and backup boundary. The application, queue and generator share one host. Of particular relevance to follow-up work are the large admission-rejection volume, worker and HTTP process competition, the unresolved source of refused TCP connections, and post-snapshot acknowledgement loss.


The final Docker audit verified the original primary and standby container IDs and their mount identities, identical before/after backup SHA-256 values, and eight running persistent services. All experiment project labels had zero remaining containers, networks and volumes. Only backend image tags with a matching experiment project and service label were removed. The complete path and checksum inventory is in results/scale-optimization/files.tsv. The directory supplied for this run has no Git metadata; source inventory refers to files edited and generated during this run.
