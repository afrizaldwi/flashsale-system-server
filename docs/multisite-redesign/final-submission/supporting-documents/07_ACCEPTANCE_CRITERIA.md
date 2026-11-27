# 07 — Acceptance gates and measurement policy
## Required workload coverage
Use k6 via global ingress, same synthetic fixture, buyer identities mapped across shards and key buckets; fresh equivalent seed per run, stock sufficient for capacity runs and scarce for correctness tests. Record actual offered mix, duration, pacing, request/iteration rates, active VUs, generator limits and dropped iterations. Existing R4 profiles A/C/H and seeds 131/137 may be reused with verified contracts. Preserve prior methodology when comparing; new topology must include demo login/session, browsing, selecting cart, checkout, simulated payment and receipt/history. Payment is simulated within checkout; do not pretend separate real gateway exists. Product detail may be UI selection if no separate API; document actual routes. k6 does not render a browser; asset requests must be explicit in CDN scenarios. Browser E2E separately verifies UI.

| Workload | Proposed mix / conditions | Purpose |
|---|---|---|
| Browse | 100% catalog + explicit assets | cache/CDN capacity |
| A / pre-sale | ~90–99% read, remainder checkout, paced | expected read-heavy phase |
| C-standard | ~40:60 read/checkout, realistic multi-item carts and think time | transaction-heavy business flow |
| C-hot | same pace, same hot SKU/multi-item carts | contention |
| C-hot-skew | same workload, 80:20 buyer distribution | skew and shard imbalance |
| H-strict | ~10:90 or checkout-only zero-think, report separately | saturation ceiling, no fake success |
| Stock race | 1 unit/10 attempts; 50 units/500 attempts; multi-item atomic failure, cross-group retries | business correctness |
| Site outage | accepted paced workload with both buyer and UUID partitions, inject site loss | continuity/recovery |

Run 10/100/500/1000 VU ladder. At least two matched 60-second measured repetitions after warmup per required 1,000-VU profile (A, C-standard, C-hot and C-hot-skew); include sustained longer trial (e.g. 5 min) when feasible, and explicit strict stress arm. Do not quietly reduce offered load, pacing or stock to pass. Target 1,000 VU stable across required paced profiles; strict arm also target same gates but report separate result, do not imply strict pass from paced pass. Use prior gate <5% technical errors, checkout p95 ≤1000 ms, ≥95% confirmed new logical sufficient-stock checkouts within measured window; preferred <1% technical error, not a grading requirement. Record p99, time to first error, throughput, goodput, resource peak and saturation. Full-flow technical error denominator all attempted requests; logical completion denominator unique offered valid sufficient-stock checkout keys (include dropped/offered work separately; report both); HTTP 201 new commits reconcile to authoritative order ledger, HTTP 200 replay distinct; expected sold-out/invalid/quota cases separately reported; local rights shortage is a business availability failure, not global sold-out or completion; 202/429 neither confirmation nor hidden from completion. Technical 5xx, transport, timeout and unexpected statuses counted. Do not let retries inflate new orders. Explicit bounded retry and deadlines. If test generator bottleneck prevents offered workload, result invalid/BLOCKED, not PASS.

## Gates
| ID | Mandatory pass evidence |
|---|---|
| G0 | exact local source hash/status and existing evidence inventory; no unauthorized destructive change |
| G1 | new design/ADR and editable diagram agree, unresolved choices recorded; no global writer |
| G2 | both logical sites healthy, per-site labels/networks/volumes, three default writer groups (configurable min 2, max 4+) and both cross-site copies verified |
| G3 | routing and Pgpool actual primary/eligible standby probes; no accidental writer query on standby; pool cap under load |
| G4 | cart atomicity, stock rights conservation, global key conflict, same-key replay, buyer quota, globally unique receipt, version/epoch fencing, transfer recovery; zero violations |
| G5 | Redis session survives backend loss, site failover and documented re-login case; bounded cache fallback, TTL/invalidation and hit metrics |
| G6 | dual verified origin copies, edges HIT/MISS/EXPIRED, origin/edge failover, version and hash checks |
| G7 | site loss and return, no split brain, protected/degraded transitions explicit and independent backups |
| G8 | observed backend scale-out/in and safe automatic metric-driven shard lifecycle 3→4→3→2→3; measured read replica policy; no blind remapping |
| G9 | repeatable 1,000-VU paced gates, strict saturation results and honest limitations; measured throughput and capacity attribution |
| G10 | DR-S01–S09 + component cases; RTO/RPO measured per fault, zero lost protected ACKs for single-site loss, no invariant violations; required backup restore under load |
| G11 | one-million concurrent + total visitors model with assumptions, calibrated rates, skew, replication and failover capacity; not production proof |
| G12 | P1–P6 Indonesian docs, drawio editable and as-built, raw evidence links, correct statuses, final demo and oral defense |

A checkpoint passes only with direct evidence; `PARTIAL` means some gates met; `FAIL` measured violation; `BLOCKED` missing prerequisites. A planned test, lint, component mock or screenshot alone is not integrated runtime proof. Final overall status PASS only when all mandatory gates pass; otherwise explicitly PARTIAL/FAIL with remaining work. No automatic downgrade of user requirements.
