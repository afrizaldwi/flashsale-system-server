# 06 — Elasticity and bottleneck-driven scaling
## Scaling dimensions
| Tier | Scale out | Scale in / constraints |
|---|---|---|
| App | 2 backends per site initially; evaluate 1–6/site according to actual headroom | drain inflight requests, remove routing, then stop; keep ≥1 healthy/site in normal mode |
| PG reads | additional eligible replicas if read demand justifies; warm before route | withdraw then stop; never remove required cross-site standby; track WAL fan-out |
| PG writes | automatically add an independent group with copy at each site, Pgpool endpoints, allocate buckets and rights | fence/drain, migrate ownership + key bindings, transfer rights and audit; no blind autoscale container count |
| Redis | bound cache memory, distribute site caches, measure hit ratio | eviction of cache only, never evict session silently; session HA policy distinct |
| CDN | add/cache edge by region and disk/network pressure | drain routes, disposable cache; origin data durable independently |

Use existing external autoscaling controller as control-plane process, not an HTTP hop. Preserve CPU 75% sustained trigger as historical requirement/comparison if applicable; add queue, latency, request rate and downstream guardrails. Initial candidate: sample every 5s, evaluate 3 consecutive samples, cooldown 30s, scale-in after ≥60s low load and drained requests; calibrate with tests, not mandatory optimal values. Do not scale app when DB or disk saturated without evidence of benefit. Avoid oscillation; record action reason, requested/observed counts, identities routed, cooldown and headroom. In degraded site mode surviving app tier may scale within budget; report admission and failure constraints. Manual lifecycle operations are useful as development primitives only. The final mandatory gate requires metric-driven automatic provisioning, migration, redistribution and retirement without manual action between transitions.

## Diagnostic sequence
1. Reproduce current sharded R4 evidence only in an isolated fixture if feasible; historical baseline is not target/fallback. Capture request trace stages: ingress wait, Redis session, buyer route, binding reserve, pool wait, fence, quota/stock lock, SQL, commit sync wait, receipt serialization. Attribute HTTP 502/no live upstreams using ingress log and health events, not speculation.
2. Establish new two-site sharded baseline at 10/100/500/1000 VUs; run direct backend vs ingress control for diagnosis only; official tests use public ingress. Collect CPU, RSS, disk IO/space, network, connection counts per endpoint/DB, WAL flush/replay, lock waits and generator dropped iterations. Profile with telemetry overhead measured.
3. Tune bounded pool settings, app concurrency, transaction round trips, hot-stock buckets, route cache, cache miss coalescing and preallocated inventory. Keep transaction semantics identical. Benchmark one change at a time, matched seeds, no result cherry-picking. Compare protected and degraded modes separately; never disable durability to pass normal gate.
4. Test fixed total resource budget (3 vs 4 shards) and increased total resource budget; compare offered load and completed work, not simply max replicas. Record host saturation and per-group throughput, include skewed and hot SKU. Show automatic 3→4→3→2 and restoration to default 3 ownership/rights audit independently of performance. Test per-site app scale-out and scale-in with observable routing.
5. Measure surviving site capacity and identify overload threshold. Admission may bound system harm, but queued/rejected/timeout work is not confirmed. Report goodput and completion ratio. Do not hide technical errors by reclassifying overload as business sold-out.

## Evidence / stop rules
Preserve raw k6 summary/NDJSON, commands, git diff/hash, config (redacted), resource logs, pool/replication and scaling events, independent audit. No unsafe test resets, no changes to old persistent DB. Each candidate must pass correctness before performance trials; failed candidate retained as evidence and rolled back only to last working *distributed* candidate, never global single primary. If local host cannot reach performance gate, report FAIL/PARTIAL with measured ceiling and bottleneck, not a fabricated pass. Keep finite run budgets and stop on unsafe resource exhaustion or repeated unproductive trials; continue independent checkpoints if safe.

## Database scaling controller — required implementation
Run outside the request path; separate observation, decision and execution modules. Inputs: per-group primary CPU, memory, connections, pool waits, checkout p95/p99, attempted and confirmed rates, lock waits, sync wait/lag, disk I/O and WAL, buyer/key skew, inventory distribution, site health, generator health and host resource headroom. Track EWMA/windowed metrics and reason codes; no scale-out on CPU alone or single hot row without a credible redistribution plan. Identify ingress, shared disk, replica lag, cache or binding bottleneck separately. Scale-out must actually relieve a partitionable bottleneck; otherwise log suppression and diagnose.

| Policy | Starting candidate (calibrate, log changes) |
|---|---|
| initial/min/max | 3 / 2 / configurable, initial local cap 4; 5–6 optional after preflight |
| sampling | 5 s, rolling windows, require fresh complete telemetry |
| out trigger | 6 consecutive samples (30 s) showing shard pressure, e.g. CPU ≥75% plus queue/latency pressure OR sustained pool/lock pressure with skew and capacity evidence |
| in trigger | ≥180 s sustained low load, projected remaining group AND surviving-site utilization ≤65%, no pending work |
| cooldown | ≥120 s after verified topology change; longer than measured settling time if needed |
| step | one whole shard group; serialize with DR, backups/cuts and other topology changes |
| guardrails | protected replication, verified manifests/backups, adequate CPU/RAM/disk/WAL and generator headroom, bounded moves, no open ambiguous transaction/transfer |

These are proposed thresholds, not measured optima or grading facts. Record actual parameters before trials. Do not shorten thresholds or manufacture saturation to claim default-policy success; calibrated positive/negative tests may be separately labeled.

### Scale-out transaction lifecycle
Observe sustained demand → verify headroom and redistribution plan → reserve unique group identity → generate and start only new group services → verify role, protected standby, pools, backup/WAL and probes → assign empty buckets and migrate occupied buyer/key buckets in bounded fenced batches → transfer inventory rights → publish versioned routing → verify real new commits and all invariants → record action and cooldown. New group readiness alone is not scale-out success. Measure time until traffic, workload split, migration unavailability and gain versus matched fixed topology.

### Scale-in transaction lifecycle
Observe sustained low load → project surviving capacity and choose retirement candidate → stop new assignments → fence/drain and migrate all buyer/key buckets and state, transfer spendable rights → independently audit and reconcile receipts/bindings/rights → verify final backup/WAL and tombstone → withdraw routing, stop only retired group endpoints/DBs, preserve volumes → verify remaining groups and cooldown. Never drop below two; never delete volumes as part of automatic scale-in. Return to default three for the final run.

If guardrails fail, log `SUPPRESSED` or `BLOCKED` with measurements rather than unsafe scale. Test default policy end-to-end under real sustained demand and low load; if hardware cannot safely trigger it, retain honest failed/blocked gate even if calibrated controller tests pass. Test stale telemetry, resource cap, cooldown, minimum, network partition, interrupted migration and controller restart. Use deterministic dry-run and bounded isolated fixture execution. Compare 3 vs 4 with fixed and increased budgets, and include skew, hot carts, binding pressure, per-group goodput, reconfiguration time and surviving-site load. No promise of linear speedup on one host.
