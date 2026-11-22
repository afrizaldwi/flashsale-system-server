# Inventory write-partitioning decision — 21 November 2026

## Decision

**Retain the single-primary deployment as the current local baseline. Do not promote the tested Stage C two-writer/2PC implementation. Keep a different product-owned write-partition design open for a new, evidence-gated experiment.**

This is not a claim that one global PostgreSQL writer is sufficient for one million simultaneous users. It is a decision not to adopt a specific alternative that performed worse in matched local tests.

## Why the single primary remains the baseline

The current application has one authoritative PostgreSQL writer. Its transaction locks product rows deterministically, validates stock and per-user limits, and commits the order header, all line items and stock changes atomically. This is the reference for correctness, idempotency and recovery comparison.

## Evidence from Stage A and Stage C

| Workload | Stage A initial | Stage A repeat | Stage C two-writer/2PC | Stage C technical errors |
|---|---:|---:|---:|---:|
| 100 VU, 10:90 cross-shard cart | 273.23 orders/s | 277.47 orders/s | 50.19 orders/s | 14.78% |
| 500 VU, 10:90 cross-shard cart | 264.73 orders/s | 238.84 orders/s | 49.30 orders/s | 74.61% |
| 1,000 VU, 10:90 cross-shard cart | 267.39 orders/s | 202.77 orders/s | 37.60 orders/s | 84.17% |

Stage C reduced throughput by 81.6%, 81.4% and 85.9% versus the initial Stage A reference. The coordinator claim/fence path, prepare/finalize work and per-SKU serialization added cost. The high-stock hot-SKU result also fell from 164.72 to 43.23 orders/s at 100 VUs.

Stage C did pass its isolated correctness/fault protocol tests: 17 cases and eight workload-ending audits covering 22,977 orders and 37,373 line items found no inventory/order invariant violation or unresolved prepared transaction. Correctness success does not compensate for the performance failure.

## What this decision does and does not mean

- **Retained:** one primary as the default local implementation and baseline for future comparisons.
- **Rejected:** the tested generic two-inventory-writer + central coordinator + 2PC protocol as the default deployment.
- **Not rejected in principle:** database partitioning where each shard is the sole writer for a disjoint SKU ownership set.
- **Not yet accepted:** any cross-shard multi-item checkout protocol, queue, stock escrow, or multi-host recovery design.

## Requirements for a new partitioning experiment

1. Define a stable SKU ownership map and one authoritative writer per SKU partition.
2. Explain how a multi-item cart spanning owners achieves business-level all-or-nothing behavior without unbounded distributed lock/prepare overhead.
3. Persist reservation/commit/abort decisions and make every operation idempotent.
4. Recover coordinator and owner failures without losing an acknowledged order or leaving permanent stock holds.
5. Fence stale owners and version ownership epochs.
6. Match Stage A workload, dataset, VU count, duration, cart shape and host limits; report orders/s, latency, technical errors, stock and order audits.
7. Run DR tests against the exact candidate topology before any adoption decision.

The product-owned reservation/compensation approach in `05_ONE_MILLION_USER_ARCHITECTURE.md` is a candidate to investigate, not an approved implementation. Do not simply repeat the rejected 2PC design under a new name.

## Decision for cycle c5bea330

Retain the transactional primary. A candidate would hash each idempotency key to a replicated decision home and fence each SKU owner by epoch. Consider an owner that restarts from an earlier backup after the home has durably committed. Releasing the hold on timeout can sell the same unit twice. Reapplying the decision can debit stock twice if the finalization marker and stock came from different recovery boundaries. The current recovery tools select one database manifest and cannot certify a consistent decision/participant cut. The candidate therefore fails the recovery design prerequisite before implementation. The Stage C prepared-transaction fixture remains a historical comparator. There is no measured speed ratio or fault-suite result for the proposed design.
