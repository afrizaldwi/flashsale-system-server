# P3 R3 adoption decision

**P3 remains PARTIAL.** The priority matrix completed both seeds at 10, 100, 500 and 1,000 active VUs in 120-second measured runs. The envelope that passed both repetitions was A fixed at all four tiers, C fixed at 100 VUs, and C automatic at 100, 500 and 1,000 VUs. Every C automatic trial stayed at two backends.

| 1,000-VU priority pair | Confirmed orders/s, seeds 131 / 137 | Checkout p95 | Checkout p99 | Verdict |
|---|---:|---:|---:|---|
| A fixed, 90:10 | 31.06 / 30.98 | 40.6 / 32.0 ms | 203.6 / 128.0 ms | Both passed |
| C fixed, 40:60 | 175.80 / 184.62 | 1,502 / 183 ms | 1,647.2 / 389.9 ms | Seed 131 missed latency |
| C automatic, 40:60 | 184.30 / 184.70 | 140 / 170 ms | 334.5 / 580.4 ms | Both passed at two backends |

C fixed also missed the latency gate on seed 131 at 500 VUs. The 10-VU C seed 137 measured 63.24% checkout against a 57–63% band in both modes. In the separate instrumented placement pair, fixed C at 1,000 VUs failed through both Windows and the private network. These results limit the acceptance claim to the recorded passing repetitions. The archived R2 90%-checkout profile D and the R3 strict H result remain documented saturation points.

| Candidate | Decision | Measurement |
|---|---|---|
| Five writer connections per backend and synchronous single-primary checkout | Retain as the default | The control passed the functional regressions and resource preservation checks. |
| Ten writer connections per backend | Reject | At 1,000 VUs checkout p95 rose from 1,104 to 1,581 ms and 153 pool-acquisition timeouts appeared across checkout and login, despite PostgreSQL connection headroom. |
| Guarded checkout SQL | Retain for opted-in synthetic fixtures. Reject default and 1,000-VU adoption. | One fewer SQL command. At 500 VUs p95 improved in both 60-second pairs. At 1,000 VUs the two guarded p95 values were 1,666 and 1,630 ms, and confirmation was 91.07% and 92.86% against 95%. |
| Automatic 2–6 backend policy | Retain CPU, DB, lock, topology and DR guards | Two CPU-only lifecycles scaled 2→3→2 and the SIGTERM drain passed. Checkout-heavy comparisons measured two-replica service. |
| P3 workload and diagnostic additions | Adopt for synthetic testing | Profile C generation, independent writer audits and structured fixture failures are usable with the tested fixture. |

The checkout default keeps five writer connections and the existing timeouts. The guarded-write and inline-receipt flags are off in the default R3 configuration.

[All priority pairs](R11.md) · [Candidate evidence](R13.md) · [Placement limits](R14.md) · [Regressions and preservation](R16.md) · [Archived R2 decision](../Revisi_P3_R2_2026-11-22/evidence/FINAL_DECISION.md)
