# Audit P3 R2 --- 22 November 2026

## Executive decision

**P3 remains PARTIAL.** The latest cycle demonstrated 1,000 active VUs
twice for two paced profiles: A (90:10 catalog/checkout) and B (70:30).
Profile C (40:60), which the P3 architecture prioritizes together with A
at all tiers, was not tested. Profile D (10:90), hot-cart, and the
unchanged historical strict workload failed.

## 1. What passed and failed

  -----------------------------------------------------------------------
  1,000-VU         Error seed   Confirmed new Checkout p95 ms Verdict
  profile             131/137        orders/s                 
  ----------- --------------- --------------- --------------- -----------
  H strict,   85.47% / 96.88%  119.88 / 87.52       1683.54 / FAIL
  10:90                                             1728.43\* 
  GET:POST,                                                   
  zero think                                                  

  F A, 90:10    3.84% / 0.00%   29.32 / 30.62 350.20 / 392.75 PASS

  F B, 70:30    0.00% / 0.00%   91.68 / 91.32 649.00 / 615.05 PASS

  F hot,        0.40% / 1.96%   79.68 / 70.05       1594.80 / FAIL
  70:30, two                                          1816.00 
  hot SKUs                                                    

  F D, 10:90   5.49% / 13.48% 190.85 / 160.27       1586.00 / FAIL
                                                      1642.00 
  -----------------------------------------------------------------------

\*H p95 is checkout HTTP duration; F p95 is end-to-end checkout
duration. They are not strictly comparable.

F mixed had paired passes at 100/250/500/750/1,000; the 10-VU tier was a
single smoke trial. H strict's highest repeatably passing tier was 250
VUs. F A only had paired 1,000-VU trials in this cycle; the full A
ladder is still needed.

## 2. Design coverage gap

P3 architecture defines: - A Read-heavy pre-sale: 90% GET / 10% POST. -
B Mixed: 70% GET / 30% POST. - C Opening rush: 40% GET / 60% POST. - D
Write saturation: 10% GET / 90% POST.

The design prioritizes A and C at all tiers. R2 covered A at 1,000, B
across the ladder, and D at 1,000, plus a hot-cart variant. It did not
run C 40:60. Therefore, the two 1,000-VU PASS profiles do not complete
the full P3 acceptance matrix.

## 3. Root-cause evidence

-   Matched 15-second Windows-to-published-Nginx diagnostic: 18,212 TCP
    dial refusals.
-   Matched k6 run inside private Docker network: zero TCP dial
    refusals.
-   The exact Windows forwarding/listener component was not identified.
-   Private-network run still showed 5,252 checkout DB_UNAVAILABLE
    responses.
-   Backend captured 4,629 checkout writer-pool acquisition timeouts;
    one pool sample showed 499 waiters.
-   PostgreSQL showed tuple and transaction-ID lock waits.
-   Historical login retries amplified failures. F bounded login to at
    most three calls per session episode.
-   The contribution of pacing, pre-authentication, bounded retries and
    run variance was not isolated individually.

The matched source hashes confirm `backend/src/api/checkout.js`,
`backend/src/api/server.js`, `tests/stress-test.js`, `nginx/lb.conf` and
`tests/load-fixture.sql` were unchanged. Existing code changes were
`scripts/scale-backends.cjs` and `tests/final-c3.cjs`;
`tests/p3-realistic-load.js` was added. This cycle did not optimize
checkout SQL/code.

## 4. Autoscaling and regressions

CPU-only autoscaling completed 2→3→2 twice. Freeze guards and SIGTERM
in-flight checkout drain passed. However, at 250 checkout VUs, fixed
2/3/automatic yielded 166.41/159.76/168.78 orders/s with
4.02%/3.44%/9.22% errors; the controller suppressed scale-out due
DB/lock guards. This does not demonstrate a write-throughput gain from
adding backends.

Fresh R7 regression passed P1, P2, P4 and P5. P4 independent R7 runs: -
T01: RTO 15.782 s, receipt boundary age 0.025 s, 0/84 missing before
replay, 471/471 final. - T02: RTO 26.636 s, 2.745 s, 30/87 gap before
replay, 352/352 final after replay. - T03: RTO 24.435 s, 1.547 s, 18/78
gap before replay, 370/370 final after replay.

All 29 full-minute H/F trials reconciled HTTP 201 responses to
PostgreSQL and had zero audited integrity violations. Eleven disposable
Compose projects left zero fixture containers, volumes and networks.
Protected Docker fingerprints and archived file hashes matched. No
commit/push/GitHub mutation occurred.

## 5. Adoption

Keep single-primary synchronous checkout and default Nginx ingress.
Reject inline receipt and passive-upstream marking. Do not adopt queue,
admission or database write partitioning from these results. Use F as a
reproducible paced workload for the profiles it actually tests; retain H
as a distinct strict worst-case regression. Do not claim all 1,000-VU
profiles pass.

## 6. Next engineering scope

1.  Run profile A and profile C across 10/100/500/1,000 VUs, with
    one-to-three-minute holds.
2.  Compare fixed and automatic backend behavior on profile C with
    matched seed, dataset, duration and resource limits.
3.  Investigate writer-pool acquisition wait and PostgreSQL
    lock/transaction occupancy before changing pool size.
4.  Keep Windows published-port and private Docker-network benchmark
    results separate; the latter diagnoses server-side capacity, while
    the former includes host-port forwarding.
5.  Keep transaction correctness, order confirmation, HTTP error, 409
    business outcomes, 429, p95/p99 and database audit separate.

## Primary evidence

`results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/FINAL_DECISION.md`;
`R0.md`--`R8.md`; `diagnostics/ERROR_ATTRIBUTION.md`; `R6.md`; `R7.md`;
`R8.md`; `baseline/F_ACCEPTANCE_POLICY.md`; `trials/TRIALS.md`;
`trials/compiled.json`;
`docs/implementation-review/Revisi/P3_1000VU_R2_ROOT_CAUSE.md`;
`P3_1000VU_R2_RESULTS.md`; `P3_1000VU_R2_ADOPTION_DECISION.md`.
