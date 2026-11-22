# R3 documentation audit — 22 November 2026

## Executive decision

**P3 remains PARTIAL.** R3 completed R9–R17 and produced a 51-trial catalog. The two 1,000-active-VU priority configurations that passed both seeds are A fixed (90:10) and C automatic (40:60). C automatic remained at two backend members throughout; no scale-out occurred. C fixed missed p95 in one seed at 500 and 1,000 VU. Both C modes missed the 10-VU mix gate on seed 137. Historical strict H failed.

## 1. Priority workload matrix

| Profile / mode | VU | Orders/s, seed 131 / 137 | Checkout p95 ms | Pair verdict |
|---|---:|---:|---:|---|
| A fixed 90:10 | 10 | 0.34 / 0.31 | 22.0 / 29.2 | PASS |
| A fixed 90:10 | 100 | 3.29 / 3.22 | 47.6 / 26.75 | PASS |
| A fixed 90:10 | 500 | 15.70 / 15.62 | 26 / 26 | PASS |
| A fixed 90:10 | 1,000 | 31.06 / 30.98 | 40.6 / 32 | PASS |
| C fixed 40:60 | 10 | 1.89 / 1.95 | 44 / 45.35 | FAIL: seed 137 mix |
| C fixed 40:60 | 100 | 18.63 / 18.63 | 35 / 28 | PASS |
| C fixed 40:60 | 500 | 90.92 / 92.72 | 1,018 / 35 | FAIL: seed 131 latency |
| C fixed 40:60 | 1,000 | 175.80 / 184.62 | 1,502 / 183 | FAIL: seed 131 latency |
| C automatic 2–6 | 10 | 1.89 / 1.95 | 44.1 / 45.05 | FAIL: seed 137 mix |
| C automatic 2–6 | 100 | 18.63 / 18.63 | 23 / 23 | PASS |
| C automatic 2–6 | 500 | 92.82 / 92.73 | 33 / 31 | PASS |
| C automatic 2–6 | 1,000 | 184.30 / 184.70 | 140 / 170 | PASS |

The R11 priority matrix consists of 24 independent 120-second measurements. A fixed passed both seeds at every tier. C automatic passed both seeds at 100/500/1,000 but not the 10-VU seed-137 mix. C fixed passed only the 100-VU pair; seed 131 failed latency at 500 and 1,000. The R10 C smoke at 10 VU passed, but it is a separate smoke seed/run and does not override the R11 pair gate.

## 2. 1,000-VU headline result

- A fixed 90:10: 31.06 / 30.98 confirmed orders/s; p95 40.6 / 32 ms; p99 203.6 / 128 ms; zero technical errors.
- C automatic 40:60: 184.30 / 184.70 confirmed orders/s; p95 140 / 170 ms; p99 334.5 / 580.4 ms; technical error 0.04% / 0%.
- C automatic stayed at two backend members in all eight C-auto matrix runs. Peak CPU was below the 75% scale-out threshold. The result must not be attributed to backend scale-out.

## 3. Failure boundaries

### Historical strict H

At 1,000 VU, H recorded 55,127 HTTP attempts, 88.50% technical errors, 57.82 orders/s and checkout p95 2,137.8 ms. There were 27,304 TCP dial refusals before Nginx: 24,479 login and 2,825 catalog attempts. Nginx logged 27,823 requests. After requests reached the app, there were 19,034 checkout HTTP 503s matching writer-pool acquisition failures, plus 1,548 login 503s.

### Paced C placement pair

Both 1,000-VU, 120-second arms had zero refused dials:
- Windows published loopback: 2,808 HTTP 503 (2,754 checkout and 54 login), all pool acquisition timeouts; p95 1,699.3 ms; 119.31 orders/s.
- Private Docker network: 2,842 HTTP 503 (2,819 checkout and 23 login), all pool acquisition timeouts; p95 1,675 ms; 117.28 orders/s.

This proves the paced C server-side pool failure is not explained by the Windows published-port path. The exact component responsible for strict-H Windows dial refusals remains unidentified.

## 4. PostgreSQL writer-pool and SQL decisions

R12 distributed 1,000-VU C measured writer-pool p95 586.1 ms, 21 peak waiters, product-lock query p95 85.6 ms and transaction occupancy p95 110.2 ms. The concentrated hot-cart private arm measured pool p95 1,495.9 ms, 136 peak waiters, product-lock p95 143 ms and transaction occupancy p95 154.5 ms. All 328 DB 503s in that hot-cart run were pool acquisition timeouts; PostgreSQL sampled blocked locks.

Five versus ten writer connections:
- cap 5 at 1,000 VU: 173.31 orders/s, checkout p95 1,104.3 ms, pool acquisition p95 938.8 ms.
- cap 10 at 1,000 VU: 165.07 orders/s, checkout p95 1,581 ms, pool p95 1,418.3 ms and 153 acquisition timeouts.
- Cap 10 increased transaction occupancy p95, peak waiters and blocked-lock observations. Retain cap five.

Guarded SQL:
- reduces success path from nine to eight SQL commands.
- both 500-VU repeated trials improved p95 and passed.
- both 1,000-VU repeated trials failed latency and confirmation ratio: guarded p95 1,666/1,630 ms and confirmation 91.07%/92.86%.
- Keep opt-in for synthetic fixtures only; default off. Inline receipt remains off.

## 5. Autoscaling

CPU-only 2→3→2 lifecycle passed twice and SIGTERM preserved an in-flight two-item checkout. However, C automatic did not issue a scale-out request and remained at two backends. The CPU peak was 71.77%, below 75%; database and lock safety guards remained active. Therefore R3 demonstrates controller lifecycle correctness but does not demonstrate increased write capacity from scaling backends during profile C.

## 6. Functional regression and DR

P1: 20 Node tests passed; Redis fail-closed; 500 attempts against 50 units produced exactly 50 commits and 450 SOLD_OUT; browser checkout and replay passed.
P2: 12 assertions passed, including backend identities, primary/standby roles, read routing/fallback, backend failure and order persistence after primary recreation.
P4 R16:
- T01 RTO 14.403 s, receipt RPO at injection 0.047 s, 0/60 ACK gap, 491/491 final.
- T02 RTO 19.147 s, receipt RPO 1.389 s, 15/57 gap before replay, 15 replayed, 410/410 final.
- T03 RTO 20.526 s, receipt RPO 1.495 s, 15/57 gap before replay, 15 replayed, 428/428 final.
All RTO and receipt RPO timing passed locally. PITR alone did not recover all acknowledged receipts in T02/T03; the ledger replay did. Single-host limitation remains.
P5: 28 versioned assets including 10 CSS/JS, dual edge, single-edge failover and Express fallback after both edges stopped. Mixed run reconciled 921 HTTP 201 to 921 orders.

## 7. Integrity and resource preservation

The 51 load trials are one strict-H run, one R10 smoke, 24 R11 priority trials, three R12 diagnostics, 20 R13 candidate comparisons and two R14 placement arms. The compiled catalog was programmatically checked: all 51 have `created == auditOrders`; no reconciliation mismatch. The R17 handoff reports zero audited invariant violations.

R16 preservation matched 18 protected containers, 27 volumes, 17 networks, 3,287 protected file SHA-256 values including 34 DOCX files, and 18 MinIO object-data files. Ten disposable Compose project scopes had zero containers, volumes or networks after teardown.

## 8. Adoption

Retain single-primary synchronous checkout, five writer connections per backend, default ingress and database/lock autoscaler guards. Do not adopt pool ten, default guarded SQL, inline receipt, queue, multi-writer, write partition or admission rejection from these results. Keep guarded SQL opt-in for synthetic fixtures only. Report the accepted local operating envelope as A fixed and C automatic at the passed tiers; do not state that all P3 tests pass.

## 9. Evidence and documentation notes

Primary evidence:
- `docs/Revisi_P3_R3_2026_11-22/ADOPTION_DECISION.md`
- `R9.md`–`R17.md`, `R11.md`, `R12.md`, `R13.md`, `R14.md`, `R15.md`, `R16.md`, `TRIALS.md`
- `results/p3/p3-1000vu-r3-20261122/FINAL_DECISION.md`
- `trials/compiled.json`, `plots/trials.csv`
- `diagnostics/R14-placement.json`, `diagnostics/R13-matched-candidates.json`
- `baseline/preservation-verification.json`, `baseline/disposable-teardown.json`

Minor editorial defect: `R16.md` repeats the “Protected resources and teardown” section. The generated academic documents use the evidence once; the source R3 checkpoint was not modified.

Security/packaging note: the uploaded ZIP includes `.env`, `.env.local` and `node_modules`. Do not distribute those files in future review archives. Rotate credentials if the environment files contain real or reused credentials.
