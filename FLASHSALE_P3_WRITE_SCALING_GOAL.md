# Flash Sale E-Commerce — P3 Write Scaling Goal (Stage A → Stage C)

**Status:** Implementation work order / experimental architecture addendum, NOT evidence of completion  
**Target:** Current local `Flash-sale_E-Commerce` project (Windows 11, Docker Desktop, Node.js/Express, PostgreSQL 16, k6)  
**Execution:** ONE autonomous Codex `/goal` run; run Stage A and then Stage C; **skip Stage B entirely**  
**Baseline reference:** ZIP `Flash-sale_E-Commerce(3).zip` reviewed on 2026-11-21. Codex must re-inspect its actual local working tree and prefer newer local changes if any.  
**Scope:** Investigate and improve write throughput, then implement and test **isolated horizontal write sharding**. Do not silently replace the currently working single-writer deployment.

## 0. Read first and establish authority

Read, in this order:

1. `docs/FLASHSALE_IMPLEMENTATION_CHECKPOINTS.md` (existing C0–C6 plan)
2. `docs/P1_Spesifikasi_Arsitektur_FlashSale_v2.3.docx` and `docs/P1_DRP_Awal_FlashSale_v2.3.docx`
3. `docs/P2_Spesifikasi_Arsitektur_FlashSale_v1.2.docx`
4. `docs/P3_Spesifikasi_Arsitektur_FlashSale_v1.2.docx`
5. `docs/P4_Spesifikasi_Arsitektur_FlashSale_v1.2.docx`
6. `docs/P5_Spesifikasi_Arsitektur_FlashSale_v1.2.docx`
7. `docs/implementation-review/C3_PERFORMANCE_AUTOSCALING_FINAL.md`, `C4_DISASTER_RECOVERY_FINAL.md`, `C6_FINAL_ACCEPTANCE.md`, `REMAINING_ISSUES.md`
8. `docs/FLASHSALE_IMPLEMENTATION_v2.4.md` if present; inspect its status before treating it as binding
9. `docs/reports/*.docx` if provided. **These are historical snapshots of P1–P5 testing; read for comparison only. Do not rewrite them as if new sharding tests had already succeeded.**
10. Actual local code and Compose definitions. There is no need to open an earlier repository or obtain an original archive.

Priority of authority: lecturer requirements and business correctness > latest agreed architecture and DRP > this **new Stage C experiment addendum** > outdated implementation notes. When an experiment intentionally departs from the established single-primary design, label the departure in a new *addendum* and keep the baseline design reproducible. Stage C is a **proposed experiment**, not already approved as the new production/DR topology.

### Evidence-backed starting point — verify, don't assume

- Checkout: `backend/src/api/checkout.js` performs one all-or-nothing PostgreSQL transaction using `users`, `products`, `orders`, `order_items`, deterministic product locking, unique UUID idempotency keys, and per-user purchase limits.
- Database: `backend/src/config/db.js` defines one writer pool (max **5 connections per backend** in the reviewed source) and optional read-replica pools. Confirm actual limits before tuning.
- Core schema: `database/init.sql`, `database/schema.sql`, `database/audit.sql`.
- P2 topology: `docker-compose.yml` with one PostgreSQL writer and permanent standby. P3 read replicas: `docker-compose.p3.yml`.
- Relevant traffic suite: `tests/stress-test.js`; controller and fixture: `tests/final-c3.cjs`, `scripts/scale-backends.cjs`, `scripts/scale-readers.cjs`, `scripts/p3-fixture.cjs`.
- Previously reported checkout-heavy tests: 100 VUs passed at 0% technical errors; many 500/1,000-VU trials exceeded the internal 5% threshold; the earlier six-backend 1,000-VU/90%-checkout trial recorded **71.76% technical errors**. These are **historical**, not the result of this goal.
- Working automatic backend scaling 2→3→2 at a 75% CPU policy and operator-driven 2→6→2 has already been demonstrated. **Do not spend the goal reimplementing this.**
- P4 forced primary deletion during active checkout, backup restoration, standby promotion and P5 two-edge CDN are already demonstrated. **Do not weaken or casually modify these.**

## 1. Non-negotiable invariants

1. **One cart = one logical order.** Multi-item checkout either succeeds entirely or does not report success. No silently partial purchase and no separate order per cart item.
2. No stock below zero, overselling, duplicate logical orders, incorrect prices, incorrect total, or per-user limit bypass under concurrency.
3. `Idempotency-Key` may not be reused with a different canonical request. Retries, ambiguous network failures and controller restarts must converge to the same logical outcome, never a second purchase.
4. A successful HTTP 201/200 checkout acknowledgment must only be issued **after every involved durable participant is committed and the result can be reconstructed**. `202`, `503`, or `409 IN_PROGRESS` is **not** a confirmed purchase; use explicit, documented semantics and `Retry-After` where appropriate.
5. Preserve seed users, eight products, SKU and image references, cart interface, simulated payment methods, current `/api/` contracts, history and monitoring wherever compatible. Do not add mandatory login or a real payment gateway.
6. Existing single-writer P1–P5 stack and its persistent data/volumes must remain available and unchanged unless safe, independently tested Stage A code changes are deliberately applied. No automatic migration or destructive manipulation of persisted orders.
7. Every experimental database, backup, container, port, network and volume must be in a uniquely named **disposable** Compose project, normally ports **18000–18999** if available. Show ownership labels and project ID before removal. No `docker system prune`, wildcard deletion, or any destructive action targeting the persistent deployment.
8. Do not lower the 75% backend CPU policy or change the 5% internal error acceptance criterion merely to claim success. Separate `409` stock/sale-limit rejections, `429` throttles, unexpected 5xx, timeouts and connection refusals.
9. Honest performance attribution: more PostgreSQL writers may improve throughput **for independent products**, but do not eliminate hot-row serialization on the **same** product. With a single Windows laptop, more containers do not create more physical resources.
10. Never push to, create a branch in, or commit to GitHub. Work only in the current local directory. No real customer data or secrets in test results.

## 2. Overall execution sequence — single `/goal`

Proceed autonomously without requesting approval between safe tasks:

| Gate | Work | Required decision before progressing |
|---|---|---|
| G0 | Inspect local source, docs, test tools, Docker state, and source snapshots | Capture clean baseline and prove test isolation |
| A1 | Profile current one-writer checkout path | Establish measured root cause and repeatable workload |
| A2 | Implement only justified single-writer write-path improvements | Preserve correctness and run A regression tests |
| A3 | Repeat baseline performance matrix, document observed optimum and limits | Freeze measured Stage A configuration for fair Stage C comparison |
| C1 | Design product-owned write shards + distributed coordination | Produce design and failure-state table BEFORE altering checkout logic |
| C2 | Implement two independent PostgreSQL writable shards in a **separate Compose overlay** | Both nodes genuinely accept writes for assigned product IDs; no fake replicas |
| C3 | Implement durable distributed atomic cart and recovery path | Cross-shard correctness gates pass |
| C4 | Test failures, idempotency, DR interactions and integrity | Fail closed if unresolved distributed commit decisions remain |
| C5 | Compare Stage A and Stage C under matched scenarios | Report tradeoffs and an evidence-based adoption recommendation |
| G6 | Regression, documentation addenda, reproducibility, teardown, final summary | Keep production single-writer until explicit sign-off and verified DR design |

**NO STAGE B / vertical PostgreSQL CPU-RAM scaling experiment.** Do not implement it or substitute it as the main result. Existing hardware quotas may be measured for fairness, but not marketed as Stage B.

If Stage A finds an unavoidable correctness failure or Stage C cannot safely preserve the all-or-nothing multi-item contract, do not implement a false-success shortcut. Leave Stage C experimental and mark its unmet gates PARTIAL/FAIL/BLOCKED while finishing independent evidence and documentation.

---

## 3. Stage A — investigate and optimize the existing single writer

### A1. Establish trustworthy measurements

- Inspect the current code path from Nginx → Express `POST /api/flashsale/checkout` → writer Pool → SQL → response.
- Collect per-request outcome timings: waiting for DB connection, transaction BEGIN, idempotency claim, product lock wait, authorization/user limit, order insert, COMMIT, total request time. Avoid sensitive request logging.
- Capture PostgreSQL wait events, `pg_stat_activity`, `pg_locks`, active connections, `max_connections`, per-table changes, statement durations, actual CPU/memory/disk use and WAL/standby lag when available. Optional `pg_stat_statements` requires explicit initialization; do not assume it is installed.
- Inspect limits already configured in `backend/src/config/db.js` (reviewed writer pool max=5, 1.5s connection-acquisition timeout, 2s lock timeout, 3s statement timeout). Determine whether each limit causes fail-fast overload, or whether increasing one only lengthens queues.
- Explain why some failures are row-lock contention (e.g., popular SKU), some writer-pool timeouts, some ingress or transport refusals, and whether CPU scaling is actually a useful signal under a locked database.
- Establish a repeatable high-stock workload that does not exhaust stock too early; compare with deliberately limited-stock/hot-SKU tests. Keep the business rejection/technical error distinction.
- Run baseline at 100, 500, 1,000 VUs if safe on the host, using the required 1–3 minute duration. At minimum obtain a reproducible 100-VU control, a mid-tier overload reproduction, and an identified high-tier failure limit; record if host limits prevent all cells.
- Consider both fixed and autoscaled backends, but do not rerun the entire 32-case suite unless needed; use targeted scenarios and preserve original test cases.

### A2. Perform targeted improvements only when justified

Choose from evidence-backed fixes, **not** a blanket rewrite:

- Reduce unnecessary DB round trips or queries inside locks while maintaining per-user limits and authoritative prices.
- Avoid holding product row locks while doing unrelated or slow operations.
- Ensure deterministic product lock order and bounded transaction lifetime.
- Evaluate bounded writer pools, global connection budget, a **bounded** checkout admission queue/semaphore, fast rejection as explicit `429`, fair overload behavior, and retry policy without retry storms.
- If introducing a per-backend admission queue, verify overall concurrency remains globally reasonable as the backend count changes; a per-process limit alone multiplies by N backends.
- Verify that lock timeout, statement timeout, and pool timeout changes are based on measured latency and host capacity. Simply changing `1.5s` to `30s` is not a performance fix.
- Preserve HTTP idempotency and business response semantics; prohibit new silent partial commits.
- Validate that catalog read-replica sampling does not compete excessively with the writer under read-heavy load. Do not reintroduce stale-reader checkout decisions.

### A3. Stage A acceptance and evidence

Run concurrency and fault regression:

- Two-item atomic purchase succeeds and appears as one order with two order_items.
- Missing product, sold-out stock, invalid cart, payment choice, sale window, quota breach, and conflicting idempotency key yield documented errors without stock mutation.
- Two same-key concurrent requests commit once; an ambiguous/lost response replay returns the same logical order.
- Hot-product last-unit race sells at most the available quantity.
- Backend fail/restart, primary/reader failover behavior, audit SQL, P5 CDN and persistent setup remain working.
- Compare A-before and A-after under matched workload and unchanged capacity. Include p95/p99, orders/s, technical error %, `429` %, primary CPU/IO and connection/lock wait samples. Report whether optimization helps, hurts, or is inconclusive. Revert experiments with no demonstrated advantage or an integrity regression.

**Gate A:** No known transaction-integrity regressions, benchmark/evidence exists, and the Stage A configuration is frozen as the reference implementation for Stage C. A performance gate can remain unmet (explicit PARTIAL); correctness cannot.

---

## 4. Stage C — controlled HORIZONTAL WRITE SHARDING experiment

### C1. Architecture and partition contract

Use **product-owned sharding** with two independent PostgreSQL writable nodes (**Writer A** and **Writer B**) because the proposed use case is distributing inventory writes for different SKUs. Do not describe a streaming standby as a second writer.

- **Existing single-writer `db-primary` remains the order/coordinator metadata authority in the experimental fixture** (orders, global idempotency claims, durable distributed transaction decisions, order history). It may remain a throughput bottleneck and single failure domain—measure this transparently.
- New **Writer A** owns inventory and user-product quota state for a deterministic subset of product IDs; **Writer B** owns the complementary set. Suggested mapping for seeded data is `product_id % 2`, but make mapping persistent, explicit and documented; confirm each writer owns at least one hot SKU. No live product rebalancing during the tests.
- Keep one public API/ingress, stateless Express backends, two independently writable inventory data volumes, and an isolated catalog-view strategy. Catalog metadata may be copied to the coordinator/read model, but prices/stock/quotas used to authorize a checkout MUST come from the product's authoritative shard.
- Each product ID has exactly one write owner. Never accept writes for the same product on both nodes. Protect against stale mapping, mixed routing, accidental dual-primary, and missing shard membership.
- The coordinator's `orders` and `order_items` schema may remain close to the current one, but physical foreign keys cannot cross independent PostgreSQL nodes; enforce and test referential integrity in the transaction protocol. Do not remove business invariants merely because foreign keys are cross-database.
- Keep the public `POST /api/flashsale/checkout`, receipt lookup/history and catalog URLs where feasible. Default **SHARDING_MODE=off** or equivalent; baseline behavior must remain the default.
- This is an **isolated additional P3 experiment**. Do not silently replace the DR-T01/DR-T02 operating topology or make the lecturer demo depend on these new shards.

Expected experimental conceptual route:

```text
Browser/k6 → existing Nginx ingress → Express API (stateless)
                                             |
                                    Durable Checkout Coordinator
                                             |
                     +-----------------------+----------------------+
                     |                       |                      |
               Order/decision DB      Writer A (products)    Writer B (products)
                  existing primary        IDs owned by A         IDs owned by B
                                             ^                      ^
                                             +--- optional standbys +
```

### C2. Why distributed transactions are unavoidable here

A cart may contain product 1 on Writer B and product 2 on Writer A. Charging their stock separately, then inserting an order afterward, is **not atomic**. A partially failed checkout must not consume one product while denying or duplicating the other.

Design and implement **durable transaction coordination**. PostgreSQL 16 supports two-phase transactions via `PREPARE TRANSACTION`, `COMMIT PREPARED` and `ROLLBACK PREPARED`, but those commands require an **external transaction manager** and leave locks held while transactions are prepared. The PostgreSQL documentation explicitly warns against leaving prepared transactions unresolved. Reference: https://www.postgresql.org/docs/16/sql-prepare-transaction.html and https://www.postgresql.org/docs/16/two-phase.html .

Codex must produce a **state machine and crash-consistency proof sketch** before writing transaction code. Do not treat using `PREPARE TRANSACTION` on two connections as sufficient by itself. At minimum:

1. Canonicalize and hash the complete request; durably claim global idempotency key and request hash on the coordinator. Concurrent same-key requests must not start different global transactions.
2. Determine product shard ownership and acquire sorted locks. Validate each item's existence, stock, price, sale window, per-user quota and any product-level business restrictions on the owning writer.
3. Stage authoritative stock and per-user-purchase deltas on participating writers, and stage **one** order header plus all line items on the coordinator as transaction participants.
4. **Prepare all participating PostgreSQL transactions** with unique bounded global transaction IDs. A missing participant or failed PREPARE means no success response. Establish a durable **ABORT** decision and roll back prepared branches when no durable COMMIT decision exists.
5. Only after all required PREPARE acknowledgments, write an immutable **durable global COMMIT decision** outside the prepared branches (using an independently committed coordinator decision record), then execute `COMMIT PREPARED` for every participant, verify outcomes, and mark the global claim completed.
6. Return successful HTTP 201 (first commit) or 200 (same-key retry) **only after all required branches have been committed** and a recoverable receipt is available. A pending/in-doubt transaction is not a confirmed purchase.
7. Provide bounded recovery that inspects the decision log **and** each node's `pg_prepared_xacts`. If COMMIT is durably decided, finish committing remaining branches; if ABORT is durably decided, roll back remaining prepared branches. If no decision exists, resolve conservatively under one exclusive, fenced recovery coordinator—never guess from timeout or a missing HTTP response.
8. Handle crash/restart in all windows: before any PREPARE, after some PREPAREs, after all PREPAREs but before durable decision, after COMMIT decision but before all participants commit, after all commits but before HTTP response. A replay must converge to one outcome.
9. Ensure prepared transactions, locks, abandoned claims and stale coordinator leases have **bounded observability and safe recovery**. Fail closed if the log and database state disagree or the coordinator state is unavailable.
10. Record an explicit limitation: distributed commits across nodes are not necessarily **simultaneously visible** to independent catalog readers while branches finish. Prevent issuing a confirmed receipt until all participants finish, expose in-doubt state, and prevent subsequent conflicting checkout of locked/in-doubt SKUs. Do not claim global serializable read snapshots without implementing and proving them.

Possible coordinator implementation choices include a durable PostgreSQL-backed state/decision log and an exclusive recovery worker. Avoid in-memory-only state, success ACK on enqueue, optimistic two-step updates with compensation masquerading as atomicity, or any automated cleanup that silently rolls back an already committed global decision.

**Safety:** Enable `max_prepared_transactions` **only in the isolated Stage C fixture** with a bounded, justified nonzero value and matching standby/recovery configuration where applicable; keep idle prepared transactions visible and clean them up via the documented recovery protocol. PostgreSQL defaults may not permit PREPARE at all. Verify this before coding.

### C3. Schema and code changes — additive, scoped, feature-flagged

Potential files to **inspect and adapt** (create related modules if cleaner):

| Existing file or path | Expected adaptation |
|---|---|
| `backend/src/api/checkout.js` | Keep baseline path intact; add a feature-flagged `checkoutSharded()` delegation, shared validation, canonical hash and receipt mapping |
| `backend/src/config/db.js` | Add bounded pools per writer and coordinator; deterministic shard routing; per-node role/health checks; preserve P2/P3 reader path |
| `backend/src/api/server.js` | Same public checkout API; report sharding mode only in diagnostics; do not expose credentials or raw SQL |
| `database/init.sql`, `database/schema.sql`, `database/audit.sql` | Do not alter baseline schema destructively. Add `database/sharding/` migrations, inventory ownership map, quota state, global decisions and cross-shard audit queries |
| `docker-compose.yml`, `docker-compose.p3.yml` | Leave baseline behavior unchanged; add `docker-compose.p3-write-shards.yml` or a dedicated fixture overlay |
| `scripts/p3-fixture.cjs`, `scripts/scaling-scope.cjs` | Build scoped fixture startup, ownership checks, resource ceilings and safe teardown for Stage C |
| `tests/stress-test.js`, `tests/checkout.test.cjs` | Add sharded mode and matched workload tests without changing historical k6 benchmarks |
| `docs/implementation-review/` | Preserve historical PASS/PARTIAL evidence; publish new additive P3 experiment results |

Do not introduce Citus or another dependency automatically. Prefer PostgreSQL 16 capabilities already available locally. If a supported external transaction manager is required, document its operational cost and obtain correctness tests before relying on it. Do not assume a stock Postgres primary/standby provides multi-primary conflict resolution.

### C4. Required correctness / failure-injection matrix

Every test uses disposable unique Docker resources and synthetic data. Verify cleanup only of test-owned resources.

| ID | Scenario | Acceptance |
|---|---|---|
| SC-01 | Single-item checkout owned by A; repeat on B | Exactly one order, correct price/stock |
| SC-02 | Two-item cart with both SKUs on same shard | Atomic order; retry idempotent |
| SC-03 | Two-item cart split A+B | Both inventory decrements and order commit, or none; one receipt |
| SC-04 | One shard has insufficient stock | No stock change on other shard; no confirmed partial order |
| SC-05 | Two concurrent identical idempotency keys | One logical order, same final response; no duplicated decrement |
| SC-06 | Same key, different payload | Explicit conflict, no additional order/stock change |
| SC-07 | Last-unit race on one hot SKU | No overselling or negative stock |
| SC-08 | Per-user quota with concurrent checkouts on both shards | No quota bypass |
| SC-09 | Crash before any PREPARE | No committed partial purchase |
| SC-10 | Crash after preparing first shard but before preparing second | Recovery resolves prepared transaction; no partial confirmed order |
| SC-11 | Crash after all PREPAREs but before COMMIT decision | Recovery resolves deterministically; no incorrect ACK |
| SC-12 | Crash after durable COMMIT decision, before last shard COMMIT PREPARED | Recovery finishes intended COMMIT; same-key retry converges |
| SC-13 | Crash after all commits but before response | Retry returns one existing confirmed order |
| SC-14 | Shard writer outage during checkout | Fail closed; no success without all durable commits |
| SC-15 | Coordinator outage / exclusive recovery-worker restart | No contradictory decisions; queued in-doubt transactions inspected and resolved |
| SC-16 | Cross-shard audit after stress | Zero negatives, zero duplicate keys, zero partial orders, correct total/inventory conservation |
| SC-17 | Catalog and history read after write/failover | Read routing and receipt views consistent with documented freshness limits |
| SC-18 | Existing P1–P5 regression in baseline mode | No backend/replica/DR/CDN regression |

For every injected failure, log the exact durable phase, transaction ID, participant states, decision record, observed API status, recoverer's action and final audit. Do not artificially return 201/200 during the uncertain window.

### C5. Benchmark: test whether the shards ACTUALLY help

Do not compare different products, stock levels, think times or request bodies. Use the same k6 generator, frontend route, machine, total host limits, recorded dataset and durations where practical. Because the sharded mode adds more containers, provide **both raw performance and normalized resource-cost comparison**, and disclose when truly equal CPU/memory budgets cannot be attained.

Run at least these comparisons (bounded to avoid exhausting Docker Desktop):

- **S0:** Original unoptimized one-primary design, if historic code/config can be reproduced safely from current source/evidence; otherwise use verified historical measurements and label non-paired.
- **S1:** Stage A optimized single-primary baseline, measured fresh on the same host.
- **S2:** Stage C two inventory-writer shards + durable coordinator, measured fresh with the same data.

Workload dimensions:

1. VUs 100, 500, 1,000 where safe, with 1–3 minutes per required trial; report overload honestly.
2. 90:10 (read:checkout), 70:30, 40:60 and 10:90 profiles where feasible. Preserve lecturer-required metrics; do not overrun the host just to fill a table.
3. Balanced product demand across A/B; **hot-SKU** traffic to one product; and genuinely **cross-shard two-item** carts.
4. Fixed backend count across compared topologies initially; separate autoscaling checks only if needed to explain behavior.
5. Measure HTTP endpoint total latency p50/p95/p99, successful committed orders/s, all technical errors, `429` throttles, business `409`s, per-writer CPU, disk I/O, active connections, lock waits, prepared-transaction count/duration, coordinator wait/decision latency, and transaction recovery counts.
6. Explain whether the coordinator itself becomes the next bottleneck and whether 2PC overhead erases any independent-product gain.
7. Never infer that doubling writers doubles throughput. The same SKU still has one authoritative lock owner; cross-shard carts pay distributed coordination cost.
8. The million-user discussion is a capacity **model/extrapolation based on measured rates**, never a claim of verified million-user concurrency.

Internal 5% technical-error target remains unchanged. This is a project benchmark threshold, not an automatic lecturer requirement. Display complete raw results, including failures. State if Stage C is worse than Stage A, or if results are inconclusive under a single laptop.

**Adoption decision:** Recommend promotion only if correctness tests SC-01–SC-18 (as applicable to the chosen design) pass, recovery has no unresolved prepared transactions, repeatable throughput improvement is demonstrated for the stated workload without intolerable regressions, and the P1–P5 DR and architecture changes are explicitly documented and verified. Otherwise **do not deploy Stage C into `flashsale-rebuild`** and retain the single-primary stack as the demo baseline.

---

## 5. P4 and P5 compatibility — do not silently change their contracts

- The current P1 DRP and P4 tests concern one primary and its standby. Product sharding creates multiple independent writer failure domains. The old RTO/RPO demonstrations **do not automatically transfer** to Stage C.
- For Stage C report a new **experimental DR addendum**: per-writer replication, fencing and backup/restore plans, independent decision-log durability, recovery of prepared transactions after coordinator or shard failure, old-primary failback risks, and business-acknowledgment continuity.
- Do **not** overwrite or discard the historical DR-T02 report showing 175 of 303 missing acknowledged orders (and earlier 27 of 42). They are real prior measurements, not proof of Stage C behavior.
- Keep P5 MinIO origin, Nginx two-edge caching, asset URLs, and test data unchanged. Benchmark Stage C checkout separately from CDN performance.
- Do not rewrite the official P1–P5 DOCX files as if Stage C were the default architecture. Generate a P3 write-scaling design **addendum** and a P4 distributed-recovery **impact assessment** first. Updating official specifications for production adoption is a separate, explicit decision after passing the gates.
- The teacher's question “why not scale the primary/write database?” must be answered from measured results, not by counting database containers.

## 6. Reports and file hygiene

If the user copies the previously generated five DOCX reports, they should be placed at:

```text
docs/reports/
  Laporan_Praktikum_P1_Arsitektur_dan_DRP.docx
  Laporan_Praktikum_P2_Containerization.docx
  Laporan_Praktikum_P3_Stress_Test_Autoscaling.docx
  Laporan_Praktikum_P4_Disaster_Recovery.docx
  Laporan_Praktikum_P5_CDN_File_Management.docx
```

These are historical report snapshots. Do not edit them automatically. A future P3 revision may append an **“Eksperimen Skalabilitas Write Database (Stage A + C)”** section after test evidence exists, stating whether it replaces or supplements the old P3 comparison. A future P4 revision is required **only if** sharding becomes the adopted operating design.

Write new additive outputs under:

```text
docs/experiments/p3-write-scaling/
  00_BASELINE_AND_SAFETY.md
  01_STAGE_A_DIAGNOSIS_AND_RESULTS.md
  02_STAGE_C_ARCHITECTURE_AND_2PC_PROTOCOL.md
  03_STAGE_C_CORRECTNESS_AND_FAULT_TESTS.md
  04_PERFORMANCE_COMPARISON.md
  05_P4_DRP_IMPACT_AND_LIMITATIONS.md
  06_ADOPTION_DECISION_AND_REMAINING_ISSUES.md
  CHANGE_SUMMARY.md
results/p3-write-scaling/<run-id>/
  ... machine-readable metrics, bounded logs, test commands and charts ...
```

Each result must identify run ID, exact Compose project, endpoint, VUs, duration, stock dataset, scaling state, number of writers, success/error definitions, resource limits, start/end timestamps, code version/working tree identity, and evidence file paths. Do not include passwords, `.env` contents, real addresses, credentials, raw customer PII or unbounded logs. Avoid copying `node_modules`, database dumps or generated result folders into tracked source or reports.

## 7. Final acceptance matrix and goal completion

At the end, provide this matrix with evidence and accurate status PASS / PARTIAL / FAIL / BLOCKED:

| Gate | Required proof |
|---|---|
| G0 | Current code/Compose inspected; disposable fixture and persistent-scope safety checks |
| A1 | Measured single-writer root causes, with query and resource evidence |
| A2 | Targeted, non-regressing optimization or explicit evidence-backed no-change decision |
| A3 | Matched Stage A test results and written baseline |
| C1 | Deterministic product ownership, coordinator and failure-state design |
| C2 | Two genuinely writable inventory nodes with isolated persistent data and correct routing |
| C3 | Atomic mixed-shard cart with durable decision and idempotent recovery |
| C4 | Crash/fault matrix and cross-shard stock/order audits |
| C5 | Matched benchmark comparing single writer versus two writers, including resource cost |
| G6 | Existing P1–P5 regression and zero test-fixture resources left behind; adoption decision |

Completion is **not** defined as making the 1,000-VU error rate look good. It is implementing a technically honest, safe experiment that identifies whether horizontal write scaling benefits this flash-sale workload while preserving the business invariants.

### Operational guardrails

- Work autonomously within the current local project. No remote repos, Git operations, or unrelated directory search.
- No unsupervised destructive operations outside the exact disposable Compose project created by the goal.
- Check Docker/Desktop and k6 availability. If unavailable, complete static implementation/unit tests and mark live checks BLOCKED; never call them PASS.
- Use bounded memory/CPU/disk and load generator runtime. Stop safely if the host becomes unstable.
- Preserve existing persistent `flashsale-rebuild` data, backups, MinIO objects, images and volumes.
- Never erase or edit historical C3/C4/C5 evidence to make new results appear better.
- Automatically proceed Stage A → Stage C without user approval for safe, isolated operations. Stop **only** for material risk to non-disposable data or an action that would alter the persistent topology.
- Do not commit or push. Produce a reviewable local diff and a final concise answer referencing new evidence paths.

### PostgreSQL 16 technical reference (read before Stage C)

- Two-phase transactions: https://www.postgresql.org/docs/16/two-phase.html
- `PREPARE TRANSACTION` and hazards: https://www.postgresql.org/docs/16/sql-prepare-transaction.html
- `pg_prepared_xacts`: https://www.postgresql.org/docs/16/view-pg-prepared-xacts.html
- Commit prepared: https://www.postgresql.org/docs/16/sql-commit-prepared.html
- Rollback prepared: https://www.postgresql.org/docs/16/sql-rollback-prepared.html

**Key warning:** PostgreSQL exposes 2PC primitives; it does not provide our application a distributed coordinator, shard routing, global idempotency, or cross-shard transaction recovery automatically. The implementation must supply and verify those mechanisms.
