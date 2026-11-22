# P3 1,000-VU R2 results — 22 November 2026

**P3 remains PARTIAL.** Two realistic profiles met the 1,000-active-VU acceptance criteria. The zero-think historical control, hot-cart profile and paced 90%-checkout profile failed their repeated gates.

| Profile at 1,000 active VUs | Verdict | Technical error, seeds 131 / 137 | Confirmed new orders/s | Checkout p95 ms |
| --- | --- | ---: | ---: | ---: |
| H strict, 90% checkout, zero think time | FAIL | 85.47% / 96.88% | 119.88 / 87.52 | 1,683.54 / 1,728.43 |
| F mixed, 70:30 catalog/checkout | PASS | 0.00% / 0.00% | 91.68 / 91.32 | 649.00 / 615.05 |
| F browsing-heavy, 90:10 catalog/checkout | PASS | 3.84% / 0.00% | 29.32 / 30.62 | 350.20 / 392.75 |
| F hot, 70:30 with one shared two-SKU cart | FAIL | 0.40% / 1.96% | 79.68 / 70.05 | 1,594.80 / 1,816.00 |
| F checkout-heavy, 10:90 catalog/checkout | FAIL | 5.49% / 13.48% | 190.85 / 160.27 | 1,586.00 / 1,642.00 |

All pairs ran for 60 measured seconds, with one trial at a time. The highest repeatably passing strict tier was 250 VUs in this rerun, compared with 100 VUs in the archived ladder. The strict 500, 750 and 1,000 tiers failed twice. The paced mixed ladder passed twice at each tier from 100 to 1,000. The single 10-VU paced smoke and both 10-VU strict smokes completed. [R6 matrix](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/R6.md), [historical acceptance](../../../results/engineering-cycle-20261121-c5bea330/C6.md)

F started with 20 seconds of declared pre-event session activity and used 2.75–3.75 seconds of think time. The 70:30 pair selected 5,501 and 5,480 checkout actions and posted all of them. It completed 5,501 and 5,479 orders before cutoff, with one grace-period confirmation in the second run. The first browsing arm had 778 gateway 502s across catalog, login and checkout, including 28 failed login requests. It recorded 21 checkout choices blocked on authentication. It still confirmed 1,759 of 1,850 chosen checkouts within the window, or 95.08%, and cleared the predeclared 95% floor. The second browsing arm confirmed 1,837 of 1,846, or 99.51%. [Predeclared F gate](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/baseline/F_ACCEPTANCE_POLICY.md), [compiled metrics](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/compiled.json)

All ten 1,000-VU runs had exact HTTP 201 and writer-order agreement and zero invariant violations in the post-run audits. Cart lines, canonical request hash, bought quantities, prices, address snapshots, payment state, and stock conservation were checked. F throughput counts confirmations before the cutoff. H retains the archive’s k6 elapsed-time calculation, which can include grace. H and F error denominators and latency definitions follow their own methods. [Trial records](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/TRIALS.md), [plot data](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/plots/trials.csv)
