# Predeclared A/C gate

Profiles A and C use 90:10 and 40:60 catalog-to-checkout choices with the R2 two-item cart distribution. Each main trial has 120 measured seconds, 20 separate pre-event seconds, the existing 5-second graceful stop and 2.75–3.75 seconds of think time. Seeds 131 and 137 are independent runs with the same logical PostgreSQL and Redis start state.

Retain R2 thresholds for both profiles. Require technical errors below 5% for all HTTP including pre-event login and verification, and below 5% in measured event requests. Require checkout p95 at most 1 second, observed checkout-choice mix within 3 percentage points, at least 75% of the planned checkout attempt budget derived from VUs and the 3.25-second mean think time, and at least 95% of chosen checkout actions returning 201 before event cutoff. Count 202 and 429 as technical failures with zero confirmed orders. Match all HTTP 201 responses, including eligible grace completions, to the writer count and pass all independent integrity checks.

Verify observed VUs and the per-VU work census across the complete measured event. Require the configured maximum, a turn from every configured VU, coverage of every five-second bucket and at least 95% of configured VUs with work in the first and last buckets. The minimum duration to support an acceptance result is 60 measured seconds. Short candidate and topology trials are diagnostic.

Use fixed two backends for A, and fixed two and automatic 2–6 for C. Keep the automatic controller’s CPU, DB and lock safety thresholds. Separate the Windows path and the matched internal Nginx path, and preserve H as a distinct strict workload.
