# F acceptance policy

Declared before the first F 60-second trial. F uses real cookies and one fixed 60-second measured event. Twenty seconds before the event, up to 80% of VUs log in at staggered times and verify `/api/session/me`. Remaining shoppers can browse and enter the buyer flow over the first eight seconds of the event. Each active VU waits 2.75–3.75 seconds after choosing and executing an action. The two-item distributed carts map onto eight synthetic products. The hot arm contends on two common products. Seeds 131 and 137 are separate repetitions using the same starting fixture data.

| Profile | Planned catalog to checkout mix | Checkout floor |
| --- | --- | --- |
| F mixed | 70:30 | At least 75% of the checkout attempts indicated by the 3.25-second mean think time and at least 95% of chosen checkout actions confirmed before cutoff |
| F browsing | 90:10 | Same checkout-attempt and confirmation floors |
| F hot | 70:30, same two products for all buyers | Same checkout-attempt and confirmation floors |
| F checkout-heavy | 10:90 | Same floors plus at least 180 new confirmed orders/s completed within the 60-second window |

Every accepted run must have below 5% technical errors across all HTTP requests, including pre-event login and identity verification, and below 5% among measured event requests. The observed checkout-choice share must be within 3 percentage points of the planned share. Late completions, login-blocked checkout choices, 202, 429, and business rejects are visible. 202 and 429 contribute zero confirmed orders and count toward F technical failures. The fixture starts with 500,000 units per SKU. Zero cart, stock, total, payment, buyer, address, and idempotency mismatches are required. The independent post-run writer audit must reconcile with HTTP 201 counts. Target checkout end-to-end p95 is at most 1 s and confirmed p95 is also reported. The displayed comparison with H keeps the different workload and denominator visible. F also compares repeat latency and measured attempt capacity within its own profile. Two passing repetitions are needed at a tier.

The active-VU verification uses sampled k6 VU count, the raw per-VU turn census and work distributed across the twelve measured five-second buckets. A fixed allocation by itself is insufficient. Throughput for the F gate uses only new HTTP 201 completions before cutoff, confirmed against the post-run database audit that also includes any grace-period completions.
