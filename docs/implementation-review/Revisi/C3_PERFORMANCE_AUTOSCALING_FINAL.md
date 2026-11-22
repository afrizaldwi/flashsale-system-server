# C3 Performance and Autoscaling

**Status: PARTIAL.** The retained build completed 32 core and eight supporting trials. Twenty-three core trials passed and nine failed the unchanged 5% technical-error threshold. Six supporting trials passed. Both P3-T09 arms failed the error threshold. The separate checkout experiment and its retest are recorded below. [Original matrix and diagnostics](../../results/checkpoints/C3.md) · [Retained-build trial metrics](../../results/full/fs-rebuild-review-20261121-042956-full/p3-trials.csv)

## Automatic scaling with measured CPU load

The isolated fixture sent requests directly to each original backend for 75 seconds. The fixture endpoint ran CPU-bound work without querying PostgreSQL. In the extended run it served 295 synthetic requests with zero failures. Average Docker CPU per backend ranged from 185.9% to 216.0% in the qualifying samples, where 100% represents one logical CPU. The Docker VM used at most 41.1% CPU during those samples, and PostgreSQL had three sampled connections and zero lock waiters. The controller used the existing 75% threshold and headroom safeguards. It requested 2→3 after 39.378 seconds of qualifying samples. The third backend was healthy 5.495 seconds after the request, and ingress verified traffic to all three after 9.751 seconds. [Controller and routing log](../../results/p3/fs-rebuild-20261121-075339-idle-cpu-demo/controller.ndjson) · [Workload events](../../results/p3/fs-rebuild-20261121-075339-idle-cpu-demo/events.ndjson)

The controller emitted one scale-out request. CPU still measured 150.9% at one sample in the 60-second scale-out cooldown. The exact cooldown boundaries were exercised in the policy tests. The controller requested 3→2 after 189.637 seconds of qualifying idle samples and 212.124 seconds after the prior resize became ready, satisfying the 180-second idle window and 120-second scale-in cooldown. Ingress verified the final two backends 6.998 seconds later. During the transition one probe lacked a backend identity, then the check stabilized. The fixture recorded zero orders and zero stock or order violations. It exited 0 and verified zero remaining test containers, volumes and networks. [Policy tests](../../results/p6/demo-final-unit.tap) · [Final membership and teardown](../../results/p3/fs-rebuild-20261121-075339-idle-cpu-demo/events.ndjson)

Two earlier attempts sent the CPU workload through ingress. Health or catalog probes failed during sustained load, so the controller reset the pressure window and kept its current size. The first direct-to-backend attempt scaled out and routed to all three, but a CPU sample above 25% reset the 180-second idle window. The original observation deadline elapsed before scale-in. The extended run allows for that variance while retaining the same thresholds and cooldowns. [First ingress attempt](../../results/p3/fs-rebuild-20261121-074214-cpu-demo/controller.ndjson) · [Second ingress attempt](../../results/p3/fs-rebuild-20261121-074515-retry-cpu-demo/controller.ndjson) · [Shorter loopback attempt](../../results/p3/fs-rebuild-20261121-074759-loopback-cpu-demo/controller.ndjson)

## Live two-to-six lifecycle

The authorized isolated fixture passed the operator-driven sequence 2→3→4→5→6→5→4→3→2. The peak was nine containers. Nginx exposed all six healthy backend identities at peak, and ingress membership remained stable after each resize. Four retiring backends logged successful SIGTERM drain in 2–3 ms. From the first verified two-backend state, the verified six-backend state was reached in 40.137 seconds. Returning from six to two took 27.939 seconds.

During the resizes, 455 distinct two-item checkouts each returned a new receipt and one identical same-key replay. The writer held exactly 455 orders and 910 items, with zero negative stock, stock-conservation mismatches, duplicate keys or invalid orders. The deliberate lifecycle exercise used the normal Compose resize command. The 75% CPU threshold, sustained windows and cooldowns remained unchanged. [Live lifecycle and checkout events](../../results/p3/fs-rebuild-20261121-065427-acceptance-full/events.ndjson) · [Policy and cooldown tests](../../results/p6/final-acceptance-policy-and-dr.tap)

## Final load diagnosis

The ingress ran automatic worker selection with 1,024 connections per worker and no request- or connection-rate limiter in its effective API configuration. The application admits checkout work into a five-client writer pool per backend and reports acquisition failures as HTTP 503 after its existing 1.5-second wait. In the two-backend fixed 1,000-VU 10:90 trial, 26,368 writer-pool acquisition timeouts exactly matched 26,368 HTTP 503 responses. The writer reached ten sampled clients against PostgreSQL's 100-connection maximum, with up to eight lock waiters. This establishes a checkout pool and writer-serialization bottleneck in the tested configuration.

In that fixed trial k6 counted 1,624 refused connections separately from HTTP 503. The automatic trial saw 11,781 TCP refusals and 172 transport timeouts. The fixture ingress TCP counters showed no listener overflows, listener drops, request-queue drops or backlog drops in either arm. A read-only inspection of the fixture's ingress logs through the subsequent 500-VU run found no worker-connection, open-file or upstream-connect limit errors. A Windows sample confirmed a listening host endpoint. The endpoint refusing the TCP connection could not be localized further from these observations. [Effective ingress config](../../results/p3/fs-rebuild-20261121-065427-acceptance-full/nginx-effective.txt) · [Host and ingress sample](../../results/p3/fs-rebuild-20261121-065427-acceptance-full/ingress-and-host-diagnostics.json)

The evidence supports retaining the existing admission and resource limits for this verification. The earlier pool-size experiment increased database lock waits, and converting overload responses into a separate throttling category would change the result interpretation without improving committed-order throughput.

All nine previously failing matrix cells ran for 60 seconds at their original VU counts and traffic mixes. The table compares them with the immediately preceding retained matrix. One lower-load control and one fixed six-backend arm ran with the same fixture and threshold.

| Trial | Previous technical errors | Final technical errors | Final checkout commits/s |
|---|---:|---:|---:|
| Fixed 10:90, 100 VUs | — | **0.00%** | 144.03 |
| Fixed 10:90, 500 VUs | 6.59% | 47.42% | 127.17 |
| Auto 10:90, 500 VUs | 14.74% | 54.61% | 103.69 |
| Fixed 10:90, 1,000 VUs | 63.93% | 79.35% | 63.41 |
| Auto 10:90, 1,000 VUs | 68.25% | 76.00% | 113.91 |
| Fixed 40:60, 500 VUs | 7.44% | 15.33% | 159.21 |
| Auto 40:60, 500 VUs | 5.38% | 16.83% | 156.23 |
| Fixed 40:60, 1,000 VUs | 28.30% | 45.05% | 101.73 |
| Auto 40:60, 1,000 VUs | 27.95% | 45.34% | 99.70 |
| Fixed 70:30, 1,000 VUs | 5.26% | 21.08% | 80.58 |
| Fixed six backends, 10:90, 1,000 VUs | — | 71.76% | 119.64 |

The control is the highest passing checkout-heavy tier measured in this focused retest. The nine previously failing cells and the six-backend arm all missed 5%. Six backends increased commits compared with the two-backend fixed run, and lock waiters increased from eight to 28. The sampled Docker VM peaked at 58.5% CPU and 10.3% memory. These results show a throughput limit for the shared-writer configuration under this workload. They leave the hardware's absolute capacity unresolved. The focused run used the VM-headroom policy for automatic trials, so the comparison with older trials also reflects a different controller host guard and normal run variability.

Across four automatic trials, 9 of 16 valid controller samples reached at least 75% backend CPU, and 13 of 16 hit the five-lock guard. Ten probes were suppressed. No automatic resize was requested. Every workload finished with zero inventory or order invariant violations. A final Docker label query verified zero fixture containers, volumes and networks. [Final workload metrics, policy counts, and integrity audits](../../results/p3/fs-rebuild-20261121-065427-acceptance-full/benchmark-summary.json) · [Windows host process sample](../../results/p3/fs-rebuild-20261121-065427-acceptance-full/windows-host-confirmed-sample.json)

The original full run failed six of 32 cells at the unchanged 5% technical-error gate. At fixed 10:90 and 1,000 VUs, 20,538 HTTP 5xx and 1,335 transport failures made up the 60.08% technical error rate. The two-container diagnostic recorded all five writer-pool connections busy, up to 432 waiting callers, five checkout pool-acquisition timeouts and 278 transport failures at 500 VUs. The previous full-run controller also sampled six or seven database lock waiters in the 1,000-VU checkout-heavy arm. These signals support diagnosing writer contention and connection queueing first. The historic 5xx responses lack backend failure categories, so their exact database causes cannot be counted retrospectively.

The historical autoscale logs have 139 successful samples and 12 suppressed probes. Of 25 samples at or above 75% average backend CPU, 21 also hit the old 300% aggregate CPU budget. Forty-eight samples hit the five-lock guard. The 300% hard cap also prevents a standard 4→5 transition at a 75% mean because four backends at that mean already total 300%. Local mode now uses sampled Docker VM CPU and memory headroom. The isolated matrix retains the original 300% fixture budget for comparison and records database guardrails.

## Changes under test

- Catalog requests share a primary WAL position sample per process for 250 ms. A standby must still report recovery mode. Lag is checked against the newer of the sampled writer position and the standby's received WAL. An unavailable writer sample yields explicitly degraded reads. A stale sample is never substituted on error.
- The standby role and lag check precedes the product query. A PostgreSQL Read Committed query sees the snapshot taken when that query starts. Reading products and sampling replay within one statement could pair an older catalog snapshot with a newer replay position. [PostgreSQL transaction isolation](https://www.postgresql.org/docs/16/transaction-iso.html)
- Checkout evaluates cumulative per-user quantities and database time in one SQL query. The query still runs after acquiring the ordered product locks. Pool sizes, business checks, checkout atomicity, and the 75% CPU scale-out threshold were retained.
- The full runner resets orders, line items and stock before each core cell and each arm of the reader comparison. The reset checks the disposable writer's Compose identity, synthetic buyer population, high-stock seed and order scope first.
- The backend controller supports the persistent project with `node scripts/scale-backends.cjs --local`. Both controllers verify project, service labels, workspace identity and the loopback port on the configured deployment. The backend controller checks every instance's reader configuration and carries the live reader list into a scale request. The local reader controller reports placement and headroom in read-only mode. Both live observations saw two backends and R1, and the persistent container IDs remained unchanged. [Backend dry run](../../results/p3/post-implementation-shared-scope-backends.ndjson) · [Reader observation](../../results/p3/post-implementation-local-reader.ndjson) · [Container identity audit](../../results/p3/post-implementation-shared-scope-audit.json)

The matrix uses 60-second holds at 10, 100, 500 and 1,000 VUs across four traffic mixes. Direct comparisons report each endpoint separately. A 1,000-VU result measures concurrency on the shared host. The million-visit scenario remains an analytical demand estimate.

## First post-implementation comparison

| Core cell | Historical errors | New errors | New checkout commits/s |
|---|---:|---:|---:|
| Fixed 70:30, 1,000 VUs | 2.72% | 5.26% | 222.80 |
| Fixed 40:60, 500 VUs | 1.22% | 7.44% | 261.62 |
| Auto 40:60, 500 VUs | 2.30% | 5.38% | 276.93 |
| Fixed 40:60, 1,000 VUs | 20.48% | 28.30% | 230.09 |
| Auto 40:60, 1,000 VUs | 30.08% | 27.95% | 230.36 |
| Fixed 10:90, 500 VUs | 21.83% | 6.59% | 284.12 |
| Auto 10:90, 500 VUs | 32.02% | 14.74% | 240.14 |
| Fixed 10:90, 1,000 VUs | 60.08% | 63.93% | 164.67 |
| Auto 10:90, 1,000 VUs | 59.10% | 68.25% | 132.18 |

All six previously failing cells were rerun and still crossed the threshold. Checkout-heavy performance improved at 500 VUs and regressed at 1,000 VUs. The old runner accumulated orders. One observation per cell and a co-located k6 generator also limit causal comparisons. All 16 auto arms completed without a scale-out request. The fixed 70:30 case at 1,000 VUs had up to seven writer lock waiters and 218 callers waiting in one backend pool. The automatic 10:90 case reached 454 queued callers.

Summing the raw five-second application counters identifies pool acquisition as the dominant HTTP failure in the checkout-heavy cells. Fixed 10:90 at 1,000 VUs recorded **22,444 checkout pool-acquisition timeouts**, the same total as its 22,444 client HTTP 5xx responses. The auto counterpart recorded **22,788** such timeouts against 23,986 client HTTP 5xx responses. The previous extraction counted populated counter intervals. Application and client capture windows differ, so these cross-checks do not provide request-by-request attribution. They also leave the 1,893 and 1,460 respective transport failures outside the pool-timeout attribution. [Corrected writer-pool counts](../../results/p3/post-implementation-writer-contention.json) · [Benchmark image identity](../../results/full/fs-rebuild-review-20261121-042956-full/backend-image.json)

[Technical error chart](../../results/full/fs-rebuild-review-20261121-042956-full/technical-errors.png) · [Checkout p95 chart](../../results/full/fs-rebuild-review-20261121-042956-full/checkout-p95.png) · [Throughput chart](../../results/full/fs-rebuild-review-20261121-042956-full/throughput.png) · [Historical policy counts](../../results/p3/post-implementation-historical-policy.json)

## Focused checkout experiment

The experiment projected the receipt from the batched write query to save a read under lock. All six focused cells failed and had higher technical-error rates than the retained build. The experiment was reverted. The run also changed the k6 diagnostics and used the Docker VM headroom guard and a lower fixture replica ceiling. The observed results establish no performance benefit from retaining the query change.

| Core cell | Retained build errors | Experimental build errors | Experimental checkout commits/s |
|---|---:|---:|---:|
| Fixed 40:60, 1,000 VUs | 28.30% | 49.16% | 82.67 |
| Auto 40:60, 1,000 VUs | 27.95% | 47.50% | 85.88 |
| Fixed 10:90, 500 VUs | 6.59% | 28.83% | 184.07 |
| Auto 10:90, 500 VUs | 14.74% | 31.07% | 180.63 |
| Fixed 10:90, 1,000 VUs | 63.93% | 75.06% | 95.10 |
| Auto 10:90, 1,000 VUs | 68.25% | 70.70% | 128.21 |

In the fixed 10:90, 1,000-VU experiment, 25,569 of 25,570 HTTP 5xx were HTTP 503, and the backend intervals recorded 24,831 checkout pool-acquisition timeouts. One response was a gateway error. k6 recorded 2,351 separate transport failures, none classified as transport timeouts. The reactive and prewarmed reader arms again exceeded 5%, with 8.19% and 6.46% respectively. Both fault arms passed with zero measured technical errors. The focused run audited 9,611 orders and 19,222 items with zero business invariant violations and removed its test resources. [Focused measurements](../../results/full/fs-rebuild-review-followup-20261121-052801-full/p3-trials.csv) · [Focused writer-pool counts](../../results/p3/post-implementation-followup-writer-contention.json) · [Focused runner phases](../../results/full/fs-rebuild-review-followup-20261121-052801-full/phases.ndjson)

Every logged status-zero sample from the fixed and automatic 10:90 trials at 1,000 VUs and both T09 arms carried k6 code 1212. The four logs contain 676, 725, 529 and 777 such events respectively. k6 identifies the code as a refused TCP connection attempt. These are first-unexpected events per virtual user. The cause of the refusals and the code distribution across all transport failures remain unresolved. [k6 error codes](https://grafana.com/docs/k6/latest/javascript-api/error-codes/) · [Fixed 10:90 event log](../../results/p3/fs-rebuild-review-followup-20261121-052801-full/2026-11-20T22-28-17-479Z/fixed-10-1000-events.ndjson)

The k6 script now counts all connection refusals independently of HTTP failures and transport timeouts. A closed loopback port produced ten refusals and zero timeouts. An unresponsive loopback listener produced one timeout and zero refusals. Both intentional fault tests crossed the technical-error gate and had no HTTP 5xx responses. [Counter verification](../../results/p3/post-implementation-transport-metrics/classification.json)

## Writer pool size comparison

Four 60-second, 500-VU runs reused one Express backend and one PostgreSQL writer, with a 10:90 catalog/checkout mix. The pool sizes ran in the order 5, 10, 10 and 5, with synthetic state reset before each run. The candidate passed all three live checkout contract tests, and all four load-run inventory audits found zero violations.

| Run order | Writer pool cap | Technical errors | Checkout commits/s | Checkout pool timeouts | Peak sampled writer lock waiters |
|---|---:|---:|---:|---:|---:|
| 1 | 5 | 23.52% | 200.60 | 3,529 | 3 |
| 2 | 10 | 15.47% | 221.12 | 2,249 | 7 |
| 3 | 10 | 14.36% | 226.64 | 1,993 | 7 |
| 4 | 5 | 32.08% | 178.70 | 4,889 | 3 |

The higher pool cap improved average checkout throughput from 189.65 to 223.88 commits/s and reduced average technical errors from 27.80% to 14.91%. Average checkout p95 rose from 1,555.31 to 1,605.91 ms, and lock waits increased. Both candidate runs still exceeded 5%. The five-connection default remains in place because increasing it would also multiply the live writer connection budget and the one-backend result does not establish a safe benefit across 2–6 backends. The first attempt failed to capture the k6 process exit status. The corrected retry completed all four trials, and both disposable projects verified cleanup. [Pool comparison](../../results/p3/fs-rebuild-review-pool-retry-20261121-062235-final-c1/comparison.json) · [Initial attempt](../../results/p3/fs-rebuild-review-pool-20261121-061951-final-c1/phases.ndjson)

## Checkout lookup comparison

A separate candidate combined the idempotency lookup and buyer-address lookup after the existing advisory lock. The fixture reused one Express and one PostgreSQL container for four 60-second trials at 500 VUs and a 10:90 catalog/checkout mix. It reset synthetic orders and stock before every trial. The candidate passed all three live checkout tests, including equivalent retries and last-unit contention.

| Run order | Checkout lookup | Technical errors | Checkout commits/s | Checkout p95 | Pool acquisition timeouts |
|---|---|---:|---:|---:|---:|
| 1 | Retained | 26.30% | 192.74 | 1,550.94 ms | 4,015 |
| 2 | Combined candidate | 32.81% | 174.76 | 1,585.57 ms | 5,001 |
| 3 | Combined candidate | 21.13% | 205.31 | 1,547.86 ms | 3,332 |
| 4 | Retained | 37.67% | 162.68 | 1,565.58 ms | 5,801 |

The candidate averaged 26.97% technical errors and 190.04 checkout commits/s, versus 31.99% and 177.71 for the retained build. The per-run results overlapped, all four runs exceeded 5%, and the candidate's average checkout p95 was slightly higher. The evidence did not justify adopting the candidate. All four inventory audits passed. The running deployment and checkout source were kept on the retained path. [Comparison summary](../../results/p3/fs-rebuild-review-lookup-20261121-060318-final-c1/comparison.json) · [Live candidate checks](../../results/p3/fs-rebuild-review-lookup-20261121-060318-final-c1/candidate-checkout.tap) · [Fixture phases and teardown](../../results/p3/fs-rebuild-review-lookup-20261121-060318-final-c1/phases.ndjson)

## Replica comparison and lifecycle

| 1,000-VU, 90-second P3-T09 arm | Serving standby set | Requests/s | Catalog p95 | Technical errors |
|---|---|---:|---:|---:|
| Reactive | R1 throughout | 738.79 | 1,716.19 ms | 6.28% |
| Prewarmed | R1 and R2 | 725.33 | 1,563.55 ms | 5.02% |

The reactive controller made 11 valid samples without requesting a change. Its separately observed sample maxima reached 86.3% reader CPU and 1,975.81 ms catalog p95. This did not produce a sustained trigger. Prewarming made R2 eligible in 12.462 seconds, and withdrawing it took 6.891 seconds before the fixture returned to R1-only service. Both workloads exceeded the error gate. Lower catalog p95 in this pair came with lower total request throughput, and the run does not establish an automatic reactive scale-out.

Separately, R1/R2/R3 reached streaming and all three appeared in catalog headers after 10.649 seconds, with zero sampled replay lag at provisioning. The 100-VU two- and three-reader trials completed with zero technical errors. The fixture withdrew R3 and then R2 from routing. [Reader and workload timeline](../../results/p3/fs-rebuild-review-20261121-042956-full/2026-11-20T21-30-09-758Z/runs.ndjson)

The final two-container freshness regression paused WAL replay and generated 3,973,528 bytes of lag, above the 1,048,576-byte threshold. Catalog traffic moved to the primary, and checkout committed there while the paused standby still had zero orders. Routing returned to the caught-up standby in 1,006 ms, and the order appeared there. During the writer outage the standby served all eight products in degraded mode and checkout returned HTTP 503. Stopping the standby instead restored primary catalog fallback. The first attempt missed the initial standby source and tore down. The retry retained probe diagnostics, passed all assertions and verified zero fixture resources. [Initial attempt](../../results/p3/fs-rebuild-review-20261121-055155-reader.txt) · [Successful freshness regression](../../results/p3/fs-rebuild-review-retry-20261121-055358-reader.txt)

**P3-T10 passed.** Both 100-VU fault trials proved catalog routing, committed checkout and recovered membership. The backend-stop arm recorded 2,606 commits and zero technical errors. The standby-stop arm recorded 2,556 commits and 17 HTTP 5xx in the trial, for 0.068% technical errors. Both measured zero transport errors. The 50-iterations/s arrival trial achieved 49.84 requests/s with zero technical errors. Calibrated scale-in routed only the two retained backends under 10 VUs with no technical errors. The fixture deliberately used a 100% idle ceiling for this check. Natural scale-out under the standard 75% policy remains unobserved.

The controller decision tests cover the configured 2–6 bounds and cooldowns. The isolated live lifecycle verified the full operator-driven 2–6 range. Production-threshold automatic scale-out is assessed independently in the load trials. The earlier database contention evidence did not establish that more application instances would clear the checkout bottleneck.

The reader controller now checks writer disk headroom before provisioning and verifies the complete backend reader membership before stopping an old standby. The latest runtime verification for this change is read-only. The live one-to-three provisioning measurements above predate these guard changes.

## Dedicated WAL connection experiment

Four 60-second component trials used 1,000 VUs with a 90:10 catalog/checkout mix. PostgreSQL primary and standby ran in two containers. Express ran directly on Windows. The candidate kept the role-and-lag query before the product query and gave the sampled writer WAL query one dedicated connection. The trial runner checked equal stable fields across all eight products, preserved string prices, and verified checkout and stock invariants after each run.

| Writer WAL sample | Runs under 5% | Mean technical errors | Mean request rate | Mean catalog p95 | Mean checkout commits/s |
|---|---:|---:|---:|---:|---:|
| Existing shared pool | 2/2 | 1.74% | 524.73 req/s | 2,253.47 ms | 52.23 |
| Dedicated connection | 2/2 | 2.30% | 494.56 req/s | 2,334.77 ms | 49.00 |

The candidate passed WAL lag withdrawal, catch-up, degraded reads during writer loss, and primary fallback during standby loss. It did not improve the paired throughput or error results, so the shared pool remains in use. The direct host backend recorded connection refusals in three runs. This shows that refused connections also occurred without the Docker ingress path; their underlying cause remains unresolved. The first attempt stopped on a comparison of naturally changing product timestamps. The corrected retry validated the timestamp format separately and completed all four trials and five freshness checks. Both disposable projects verified cleanup. These component runs leave the full-ingress T09 result unchanged. [Comparison and freshness checks](../../results/p3/fs-rebuild-review-wal-probe-retry-20261121-063402-reader/comparison.json) · [Initial attempt](../../results/p3/fs-rebuild-review-wal-probe-20261121-063223-reader/phases.ndjson)


## Separate write-scaling experiment — Stage A versus Stage C (21 November 2026)

This is a separate isolated experiment and is **not part of the original 32-cell C3 matrix**. Stage A uses the retained single-writer checkout path with two backends and one standby. Stage C uses two PostgreSQL inventory owners plus an order/decision coordinator and a distributed prepare/commit protocol. The matched 10:90 workload uses two-item cross-owner carts and 60-second runs.

| VUs | Stage A initial orders/s | Stage A repeat orders/s | Stage C orders/s | Stage A initial errors | Stage A repeat errors | Stage C errors |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 273.23 | 277.47 | 50.19 | 0.16% | 0.00% | 14.78% |
| 500 | 264.73 | 238.84 | 49.30 | 15.49% | 17.22% | 74.61% |
| 1,000 | 267.39 | 202.77 | 37.60 | 47.52% | 57.57% | 84.17% |

Stage C reduced committed throughput by 81.6%, 81.4% and 85.9% respectively against the initial Stage A run. Its 100-VU high-stock hot-SKU case recorded 43.23 orders/s and 17.44% errors versus 164.72 orders/s and 0.00% errors in Stage A. Four of eight matched Stage C workloads passed the 5% error gate; all three heavy cross-cart cases and the high-stock hot-SKU case failed it.

Stage C did demonstrate correctness in its isolated fixture: 17 protocol/correctness/fault cases passed; eight workload-ending audits covered 22,977 orders and 37,373 line items with zero negative stock, stock-conservation mismatch, duplicate key, invalid order, participant/quota mismatch, pending claim, SKU fence or unresolved prepared transaction. This is useful protocol evidence, but it does not offset the measured performance regression or establish multi-host durability.

The result rejects this **specific generic two-writer + coordinator + 2PC implementation** as the default deployment. It does not prove that all product-owned partitioning is impossible. A different partition/ownership and cross-shard reservation design would need a new protocol, explicit failure-state analysis and matched benchmark before adoption. [Stage A diagnosis](../experiments/p3-write-scaling/01_STAGE_A_DIAGNOSIS_AND_RESULTS.md) · [Stage C fault tests](../experiments/p3-write-scaling/03_STAGE_C_CORRECTNESS_AND_FAULT_TESTS.md) · [Matched comparison](../experiments/p3-write-scaling/04_PERFORMANCE_COMPARISON.md)

## SQL and waiting-room experiments — separate 1,000-VU minute tests

The scale-optimization campaign used a 60-second 1,000-VU workload with 90% checkout, 10% catalog and two-item carts. These minute tests are separate from the C3 full-topology matrix and from Stage A/Stage C matched runs.

| Configuration | Committed orders/s | Technical errors | HTTP 429 | Additional observation |
|---|---:|---:|---:|---|
| Historical Stage A | 267.39 | 47.52% | 0 | Earlier C3-era baseline |
| Fresh single-primary baseline | 256.58 | 49.06% | 0 | Same minute workload campaign |
| Optional SQL optimization | 324.40 | 38.58% | 0 | Higher throughput in this run, but still fails the error gate and was not adopted |
| PostgreSQL-backed queue, standard pacing | 5.88 | 1.54% | 120,583 | 609 terminal orders after drain; queue p95 6.44 s, max 7.40 s |
| Queue with Retry-After and jitter | 122.97 | 2.19% | 29,972 | 7,378 commits in measurement minute; queue p95 0.09 s, max 0.27 s |

HTTP 202/PENDING represents durable admission, not a confirmed order. It must not be counted as a successful purchase. The queue reduced technical errors partly by rejecting/defering substantial request volume. Even with backoff, committed throughput remained below half of the fresh synchronous baseline. The PostgreSQL-backed queue also consumes resources on the database whose load it is intended to protect. It remains experimental and is not the default checkout path. [Full benchmark matrix](../scale-optimization/04_LOCAL_BENCHMARKS.md) · [Adoption decision](../scale-optimization/07_ADOPTION_DECISION.md)

The optional SQL optimization is not adopted as a default either: one minute run improved throughput, but the technical-error rate remained 38.58% and the shorter matched repeats did not establish a consistent improvement. The existing single-primary SQL path remains the correctness baseline while the next experiment investigates different write ownership and admission designs.

## Hot-SKU contention

In the 1,000-VU optimization campaign, optimized synchronous checkout measured 480.39 orders/s for a uniform/distributed SKU workload and 149.11 orders/s for a hot-SKU workload. The queue measured 11.33 and 10.60 orders/s respectively. This indicates that concentrating demand on one SKU remains a serialization point; adding unrelated database partitions cannot increase the capacity of the one owner of that hot SKU. Stock escrow or disjoint stock allocation remains a research option, not an adopted implementation.

## Interpretation for the one-million-user objectives

The current capacity model distinguishes one million total visitors over an event from one million simultaneous active users. Under the base assumptions, one million visitors over a 60-minute event produce about 278 mean arrivals/s, 100,000 peak active users, 50,000 peak logical requests/s and 5,000 checkout attempts/s. The separate one-million-simultaneous-user base case produces 500,000 logical requests/s and 50,000 new checkout attempts/s; retries and status polling raise the illustrative edge/API budget to about 630,000 requests/s.

These are modeled demands, not local measurements. The assumed per-database-partition, per-worker and per-queue capacities in the model are unverified inputs. The resulting counts (for example 308 database partitions in the base simultaneous-user model) are sensitivity calculations, not production sizing recommendations. The largest physical local test remains 1,000 VUs. [Capacity model and diagrams](../scale-optimization/05_ONE_MILLION_USER_ARCHITECTURE.md)

## Current adoption position

The single-primary PostgreSQL deployment remains the **local correctness/performance baseline**, not a claim that one global writer is a sufficient final architecture for one million simultaneous users. The generic Stage C 2PC implementation and PostgreSQL-backed queue are not adopted because of their measured throughput and error trade-offs. A new product-owned partitioning approach may be evaluated, but it must preserve one authoritative writer per disjoint SKU partition, atomic business-level multi-item checkout, idempotency, durable decision recovery and reconciliation. No new writer architecture is accepted until matched benchmarks and failure tests pass.

## Cycle c5bea330

The C4 matched short comparison showed higher committed throughput for inline receipt generation at 100 VUs. Both 1,000-VU baseline trials and both later candidate trials exceeded the 5% technical-error target. Baseline produced 180.29 and 180.40 new commits/s. The later candidate produced 127.20 and 135.27. The builds and diagnostic collection differ between the long arms. The highest repeatedly passing control tier was 100 VUs. Authenticated workload errors include session establishment. Links to raw measurements, load-generator and writer samples are in results/engineering-cycle-20261121-c5bea330/C6.md.

## Fixed and automatic replica trials

Each arm ran for 60 seconds with a 0.2-second think time. Names give the catalog percentage and VUs. The six-backend arm used a fixed replica count. The primary acceptance cohort used zero think time.

| Mode and workload | New commits/s | Technical errors | Checkout p95 ms |
|---|---:|---:|---:|
| fixed-10-100 | 158.46 | 0% | 729.0 |
| fixed-10-500 | 128.44 | 71.98% | 1666.4 |
| auto-10-500 | 138.80 | 65.98% | 1638.1 |
| fixed-10-1000 | 114.62 | 84.38% | 1695.9 |
| auto-10-1000 | 103.03 | 83.49% | 1711.7 |
| fixed-40-500 | 137.69 | 21.78% | 1629.9 |
| auto-40-500 | 108.37 | 27.75% | 1680.6 |
| fixed-40-1000 | 70.97 | 56.92% | 1733.7 |
| auto-40-1000 | 74.02 | 69.20% | 1702.5 |
| fixed-70-1000 | 63.62 | 38.99% | 1805.2 |
| fixed-six-10-1000 | 106.98 | 81.78% | 1798.0 |

Operator scaling 2 to 6 to 2 registered 457 attempts, 456 verified keys and one failed assertion. The writer recorded 456 orders and 912 items with zero invariant violations. CPU scaling reached three replicas from two and failed to return to two within 420 seconds. Raw events are in results/p3/fs-rebuild-c5bea330-acceptance-full/events.ndjson.

## R2 evidence — 22 November 2026

The matched 1,000-VU host/private-network diagnostic recorded 18,212 and zero TCP dial refusals, respectively. PostgreSQL 503s remained inside the Docker network. Backend phase and pool samples identify checkout pool-acquisition timeouts under row-lock contention. The 60-second H ladder still failed twice at 1,000 VUs. [R2 root cause](P3_1000VU_R2_ROOT_CAUSE.md), [R2 acceptance](P3_1000VU_R2_RESULTS.md)

Two isolated CPU-only trials completed 2→3→2 under the original controller thresholds. A paired guard probe emitted only freeze events while a topology lock or DR freeze file was held. The historic scale-in failure’s longest uninterrupted eligible window was 93.455 seconds of the required 180. In the separate authenticated 250-VU comparison, automatic mode stayed at two replicas. Six of seven samples triggered the PostgreSQL lock blocker. Fixed three observed 159.76 new orders/s versus 166.41 at fixed two. [Controller and replica evidence](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/R5.md)
