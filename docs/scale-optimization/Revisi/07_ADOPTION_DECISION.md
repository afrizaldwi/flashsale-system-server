# Adoption decision — retain the baseline, continue scale-out research

**Decision date: 21 November 2026.** Retain the existing single-primary deployment as the local correctness baseline. Do not adopt the optional SQL flag, PostgreSQL-backed waiting-room queue, or Stage C generic two-writer/2PC implementation as the default checkout path.

This decision does **not** assert that one global writer is the final architecture for one million simultaneous active users. It preserves a reproducible reference while a different product-owned partitioning strategy is investigated.

## Matched write-partition comparison

| 90% checkout, two-item cross-shard cart | Stage A initial | Stage A repeat | Stage C two-writer/2PC |
|---|---:|---:|---:|
| 100 VUs | 273.23 orders/s; 0.16% errors | 277.47 orders/s; 0.00% errors | 50.19 orders/s; 14.78% errors |
| 500 VUs | 264.73 orders/s; 15.49% errors | 238.84 orders/s; 17.22% errors | 49.30 orders/s; 74.61% errors |
| 1,000 VUs | 267.39 orders/s; 47.52% errors | 202.77 orders/s; 57.57% errors | 37.60 orders/s; 84.17% errors |

Stage C preserved the tested correctness/fault cases and audited 22,977 orders / 37,373 line items without invariant violations, but it reduced throughput in every matched cross-shard checkout-heavy tier. It is therefore not adopted.

## SQL and queue comparison

| 1,000 VU / 60 s, 90% checkout | Committed orders/s | Technical errors | HTTP 429 | Decision |
|---|---:|---:|---:|---|
| Fresh single-primary baseline | 256.58 | 49.06% | 0 | Reference, fails performance gate |
| Optional SQL optimization | 324.40 | 38.58% | 0 | Not adopted; one run improved throughput but failed error gate and repeatability evidence is insufficient |
| PostgreSQL-backed queue, standard pacing | 5.88 | 1.54% | 120,583 | Not adopted; high rejection/defer volume and max queue wait 7.40 s |
| Queue with Retry-After + jitter | 122.97 | 2.19% | 29,972 | Not adopted; committed throughput below half of baseline despite better queue dwell |

A 202/PENDING response is durable admission, not a confirmed order. A 429 is intentional admission rejection, not a successful checkout. The queue stores durable commands in PostgreSQL, increasing load on the database being protected.

## Default deployment and future direction

The production/default local Compose topology remains two stateless backends, one PostgreSQL primary, asynchronous R1 standby, optional R2/R3 readers, Nginx ingress, MinIO and two Nginx CDN edges. The 75% backend CPU controller and 2–6 lifecycle remain, but its checkout-heavy safeguards did not request a resize during the measured pressure cases.

For one million simultaneous active users, a single writer is not accepted as a sufficient final capacity design. A new experiment may test product-owned partitions with one writer per disjoint SKU set, durable reservation/compensation, stable idempotency, fencing and a separate decision/receipt ledger. The cross-shard cart protocol must be simpler or materially more efficient than the rejected 2PC implementation and must pass both matched throughput and DR gates.

The PostgreSQL-backed queue and generic Stage C coordinator remain experimental/rejected. Do not add them to the persistent deployment. Preserve all historical benchmarks and the single-primary rollback baseline.

## Cycle c5bea330

RETAINED AS BASELINE: one PostgreSQL writer and transactional checkout. NOT ADOPTED: inline receipt candidate. It improved short low-load throughput but failed the 1,000-VU gate. NOT ADOPTED: proposed product-owned partitions. No safe multi-owner recovery cut or performance result was demonstrated. Legacy Stage C, queue and SQL lookup experiments remain outside the default path. The single-host results provide no production partition sizing.

## Matched 1,000-VU checkout comparison

All four 60-second trials used the same image, workload and seed-file hashes, 10% catalog, two-line carts, zero think time and two backends. After warmup, each trial started with 500,000 units per SKU and zero orders. The runtime receipt flag and paired seeds were checked in each container configuration and evidence bundle.

| Receipt path | Seed | New commits/s | Technical errors | Checkout p95 ms | HTTP 201 / database orders |
|---|---:|---:|---:|---:|---:|
| control-1 | 131 | 77.02 | 84.57% | 1772.22 | 4739 / 4739 |
| inline-1 | 131 | 117.29 | 80.47% | 1680.15 | 7219 / 7219 |
| inline-2 | 137 | 114.45 | 81.80% | 1719.48 | 7051 / 7051 |
| control-2 | 137 | 82.50 | 84.35% | 1711.55 | 5079 / 5079 |

Inline receipt construction increased committed throughput in both seed pairs. Technical errors still exceeded 80% in both candidate trials. Neither path passed the 5% gate. Every HTTP 201 matched the database order count, every order had its canonical cart and all four invariant counters were zero. Retain the existing single-primary checkout and leave inline receipts disabled by default. The highest tier passing twice in the baseline ladder was 100 VUs. See matched-comparison.json and commands/matched-1000.ps1.txt in results/engineering-cycle-20261121-c5bea330.

## R2 follow-up — 22 November 2026

Retain the single writer and leave inline, queue, partition and ingress candidates off by default. The R2 inline screen increased throughput at 100, 250 and 500 VUs, with 60.86% technical error on the 500-VU candidate. Two paced 1,000-active-VU profiles passed as separate workload findings. The strict and checkout-heavy results leave writer and ingress constraints open. [R2 adoption decision](../../implementation-review/Revisi/P3_1000VU_R2_ADOPTION_DECISION.md)
