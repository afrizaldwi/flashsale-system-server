# TEDUH Revision 2 — Portable Final Acceptance Evidence Package (F3)

- **Overall Honest Acceptance Status:** `PARTIAL` (`C0–C9, C11–C13, R0–R6, F2–F3 = PASS`; `C10 / G9 / F1 = PARTIAL` on unthrottled 1,000-VU write-saturation `checkoutSuccess p95 <= 1,000 ms` on one laptop host).
- **Verified Qualifying Throughput:**
  - LAN (<1ms, Cand 4a, N=3): **200 VU** (`240.56 conf/s`, `coSucc p95 = 737.47 ms` R3; `814.8–898.0 ms` warm F1; `225 VU = 1,049.3 ms`).
  - Protected Cross-Site WAN (16ms RTT SyncRep): **20 VU** (`35.82 conf/s`, `coSucc p95 = 163.29 ms`, `0.00%` err -> `9.55 conf/s/shard` safe design capacity).
- **Baseline Commit:** `81109fa05755ca1690746e04592b43ed0bfff215` | **Tracked Diff SHA-256:** `d4d70ab28aa9cb42c5f1d523bcba4a245f648ab7ee388f64b7d4c8bc22ba45cd`
- **Secret Hygiene:** No `.env*` files, no DB/MinIO/Redis passwords, and no host backup `.dump` archives are included.
