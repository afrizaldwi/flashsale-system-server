# Adoption decision and acceptance matrix

**Retain the single-primary deployment. Keep Stage C as an experimental overlay.** The isolated protocol kept the tested multi-item carts atomic across crash and retry, but this checkout path did not gain write throughput. At 100 VUs the balanced-owner case fell from 255.91 to 94.36 orders/s. The checkout-heavy cross-owner case fell from 273.23 to 50.19 orders/s and missed the internal error gate at all three tiers. The high-stock hot SKU still serializes on its only owner. The order coordinator, per-SKU fences, and prepare/commit work remain part of the cost of every distributed checkout. [Matched benchmark and resource comparison](04_PERFORMANCE_COMPARISON.md)

| Gate | Status | Evidence |
|---|---|---|
| G0 | PASS | Current source, official specifications and historical reports reviewed. Initial persistent identity and baseline fixture scope recorded. [Baseline and safety](00_BASELINE_AND_SAFETY.md) |
| A1 | PASS | Sampled phase, wait, transport and resource data reproduce the writer bottleneck. [Stage A results](01_STAGE_A_DIAGNOSIS_AND_RESULTS.md) |
| A2 | PASS | Retained baseline writer behavior after rejecting unsupported tuning. The observed dominant wait and prior pool experiments support the decision. |
| A3 | PARTIAL | Fresh matched 100/500/1,000-VU results and correctness audits froze Stage A. The 500- and 1,000-VU cases still exceed the 5% target. |
| C1 | PASS | Persisted product ownership, bounded 2PC, immutable decisions, recovery fencing and visibility constraints documented before implementation. [Protocol design](02_STAGE_C_ARCHITECTURE_AND_2PC_PROTOCOL.md) |
| C2 | PASS | Separate PostgreSQL system IDs and volumes, both independent writers accepted assigned inventory writes, wrong-owner write rejected. [Correctness evidence](03_STAGE_C_CORRECTNESS_AND_FAULT_TESTS.md) |
| C3 | PASS | Cross-owner carts use one durable receipt. All five injected crash windows converged with the recorded commit or abort and the appropriate non-confirming or replay responses. |
| C4 | PASS | Fault cases SC-01 through SC-17 passed in the isolated fixture. All final and workload-ending audits had zero unresolved preparations or violations. Baseline compatibility SC-18 is tracked in G6. |
| C5 | PARTIAL | Eight matched workloads, raw samples, resource-normalized comparison and charts completed. Stage C met the error target in four and failed it in four. It showed no throughput advantage. |
| G6 | PASS | Baseline checkout, browser, writer and standby behavior, autoscaling policy, DR execution and CDN checks passed their regression assertions. The known DR-T02 acknowledgement gap persists. The label audit found zero disposable containers, volumes and networks and matched persistent container, image and volume identities. [Regression results](../../../results/p3-write-scaling/baseline-regression/runs.ndjson) · [Persistence and teardown](../../../results/p3-write-scaling/safety-after.json) |

## Baseline regression

| Meeting | Verified result |
|---|---|
| P1 | Three API checks and one browser test passed. Limited stock produced 50 successful orders and 450 expected `SOLD_OUT` outcomes. The final audit found zero integrity violations across 53 orders and 56 items. [Checkout and browser transcript](../../../results/p3-write-scaling/baseline-regression/p1-p2.txt) |
| P2 | Both healthy backends received traffic again after restart. Catalog routing verified primary fallback, degraded standby reads during writer loss, and standby use after restoration. The retained app still serves eight products through both backend IDs. [Baseline routing regression](../../../results/p3-write-scaling/fs-write-20261121-111349-repeat-a/events.ndjson) |
| P3 | Fresh load tests measured the original fixed-backend architecture. Current policy, resource guards, membership and locking tests ran within the Node suite. It reported 17 passes, zero failures and two fixture-dependent skips. [Policy and unit transcript](../../../results/p3-write-scaling/baseline-regression/current-unit.tap) |
| P4 | Standby promotion and dump restore independently returned a new checkout and rebuilt standby streaming. Timing targets were met in both. Restore left 24 of 39 acknowledged orders missing in the new isolated regression. [P4 results and impact](05_P4_DRP_IMPACT_AND_LIMITATIONS.md) |
| P5 | Both independent edges served byte-verified MISS/HIT, expired and stale content. The test restored isolated origin assets and verified the cache capacity behavior. A first invocation lacked fixture-specific MinIO images. Building those local tags and rerunning passed. Persistent ingress verified both edge identities and the original asset checksum. [CDN smoke transcript](../../../results/p3-write-scaling/baseline-regression/p5-retry.txt) |

The first attempt to launch the baseline regression stopped at the workstation's PowerShell execution policy before starting any containers. A process-scoped override allowed the existing checkout script to run. Baseline and experimental fixtures used the same laptop sequentially. Stage B was skipped.

The single-host experiment does not establish general scale-out on physically independent PostgreSQL hosts. Its coordinator is a failure domain, and independent catalog readers can see different branch visibility during an in-doubt commit. Backups, compatible distributed recovery cuts and fencing across separate node failovers would need their own operational validation before adoption. The existing P4 evidence continues to describe the retained broader deployment. [P4 impact and limitations](05_P4_DRP_IMPACT_AND_LIMITATIONS.md)
