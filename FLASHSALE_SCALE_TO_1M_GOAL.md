# Flash Sale E-Commerce — Scale Optimization Goal
## 1 Million Total Visitors + Architecture for 1 Million Concurrent Users

**Purpose:** Prepare the existing Flash Sale E-Commerce project for a measured improvement at 1,000 concurrent virtual users (VUs), while defining a credible horizontally scalable architecture for 1 million simultaneous active users and 1 million total visitors per flash-sale event.

**Execution mode:** One autonomous Codex `/goal` run.

**Project scope:** Meetings P1–P5 only. Do not plan or implement work for meetings after P5.

**Environment constraint:** The implementation and experiments must run locally using Docker on the user's laptop. Do not provision remote servers, cloud accounts, external databases, or remote storage. A million-concurrent-user capacity claim must be supported by an explicit architecture and capacity model, not by pretending that one laptop has physically tested one million clients.

---

# 1. Required reading and source of truth

Before changing code, inspect:

1. `FLASHSALE_IMPLEMENTATION_CHECKPOINTS.md`
2. `FLASHSALE_P3_WRITE_SCALING_GOAL.md` if present
3. The latest P1–P5 architecture and DRP documents under `docs/`
4. The five existing practicum reports under `docs/reports/` if present
5. The latest reports under `docs/implementation-review/`
6. The Stage A/C experiment reports under `docs/experiments/p3-write-scaling/`
7. Current source code, migrations, Docker Compose files, k6 scripts, tests, and current persistent deployment.

Use the current local project as the source of truth. Historical reports are evidence of what was previously tested; do not silently rewrite historical measurements.

## Historical findings that must remain visible

The latest Stage A/C comparison recorded:

| Checkout-heavy workload | Stage A single writer | Stage C two writers |
|---|---:|---:|
| 100 VUs | 273.23 orders/s; 0.16% errors | 50.19 orders/s; 14.78% errors |
| 500 VUs | 264.73 orders/s; 15.49% errors | 49.30 orders/s; 74.61% errors |
| 1,000 VUs | 267.39 orders/s; 47.52% errors | 37.60 orders/s; 84.17% errors |

The Stage C experiment preserved tested transaction correctness but reduced throughput in all eight matched workloads. Keep Stage C experimental. Do not promote its two-writer/two-phase-commit implementation to the persistent deployment.

The current persistent architecture remains the single-primary PostgreSQL deployment with read replicas, existing backend services, Nginx, MinIO, and two CDN edges.

Historical P4 evidence also includes acknowledged orders missing after backup restoration. Preserve those results and do not claim lossless recovery.

---

# 2. Capacity objectives and terminology

Treat the two user targets as separate objectives.

## Objective A — 1 million total visitors per flash-sale event

The system architecture and capacity model must support 1,000,000 unique visitors over a defined event duration. Codex must not assume that all visitors are concurrent or that all visitors check out.

Create a parameterized event model with at least:

- Total unique visitors: 1,000,000.
- Event duration: configurable.
- Peak simultaneous active-user fraction: configurable.
- Requests per active user per second: configurable.
- Product-browsing share: configurable.
- Checkout-attempt share: configurable.
- Conversion rate: configurable.
- Average cart line count: configurable.
- Retry rate: configurable.

Do not invent a real conversion rate or peak concurrency percentage. Provide sensitivity scenarios and label every assumption.

## Objective B — architecture capable of 1 million simultaneous active users

Design a horizontally scalable logical architecture for 1,000,000 simultaneous active users.

This is an **architecture and capacity-planning objective**, not a claim that the local laptop can run one million concurrent clients.

The design must explain:

- How traffic enters the system.
- How browsing is served without reaching PostgreSQL for every request.
- How users are admitted to checkout at a rate the write path can sustain.
- How checkout commands are durably accepted and processed.
- How inventory remains correct for hot products.
- How backend, queue, cache, and database partitions scale.
- How failure, retries, duplicate delivery, and recovery work.
- Which components are locally simulated and which are only represented in the scale-out architecture.

## Workload profiles

Create configurable, clearly labeled workload profiles:

1. **Browse-dominant:** 95% catalog/read requests and 5% checkout attempts.
2. **Mixed:** 90% catalog/read requests and 10% checkout attempts.
3. **Checkout-heavy stress:** 10% catalog/read requests and 90% checkout attempts, preserving the historical P3 workload.
4. **Hot-SKU stress:** configurable share of checkout attempts concentrated on one or a small number of products.
5. **Event-arrival model:** one million total visitors over a configurable event duration, with a configurable peak.

These are test profiles, not claims about real-world conversion or visitor behavior. Keep the historical 90%-checkout workload so results remain comparable.

---

# 3. Architecture direction

Do not add components merely to make the diagram look more scalable. Each component must have a measurable purpose and a failure/recovery story.

## 3.1 Read path

Retain and improve the existing read path:

- CDN: retain MinIO as origin and both Nginx caching edges.
- Product catalog: use cache-first reads where correctness permits.
- Redis: evaluate it for catalog caching, short-lived admission state, and rate limiting.
- PostgreSQL read replicas: retain for eligible read-only queries.
- Replication freshness: preserve explicit freshness guarantees and avoid a primary round-trip on every catalog request if a safe sampled-health mechanism is possible.
- Cache invalidation: product price, stock display, and campaign changes must have explicit invalidation/TTL behavior.
- Never use a stale cache value as the authoritative checkout stock decision.

## 3.2 Traffic admission and virtual waiting room

Design a waiting-room/admission layer that prevents an unlimited burst of checkout work from reaching the database simultaneously.

Requirements:

- Signed or otherwise tamper-resistant admission token.
- Stable request/user identity and idempotency.
- Queue position or admission status.
- Configurable admission rate and concurrency limit.
- Jittered polling or an efficient status mechanism; do not create a tight polling loop.
- Expiration and abandoned-session handling.
- Explicit overload response when the waiting-room capacity is exhausted.
- Metrics for admitted, queued, rejected, expired, and completed requests.
- Admission control must not falsely report a queued request as a confirmed order.

For the local prototype, implement only the smallest reliable waiting-room mechanism that can be tested on the laptop. The million-user design must describe how this state is partitioned and horizontally scaled.

## 3.3 Durable checkout processing

Evaluate one durable message broker/queue that fits the existing codebase. Do not add multiple overlapping brokers.

Possible choices include RabbitMQ or Redis Streams. Inspect current dependencies and operational complexity, choose one, and document why.

Requirements:

- A checkout request may be accepted as `PENDING` only after durable enqueue confirmation.
- A request must have a stable idempotency key and correlation ID.
- Consumers must be idempotent because delivery may be repeated.
- A message is acknowledged only after the database transaction has committed and the result is durably recorded.
- Failed messages must have bounded retries and a dead-letter/recovery path.
- Queue depth, oldest-message age, enqueue latency, processing latency, retry count, and dead-letter count must be observable.
- Queue backlog must be bounded. When the bound is reached, reject or defer new work explicitly rather than allowing unbounded memory/disk growth.
- A queued/pending request must never be represented as a successful purchase.
- Preserve a compatible API path where practical. If the checkout response changes to asynchronous `202 Accepted`, document the response contract and update the frontend to show pending/confirmed/rejected status.

Use a transactional outbox or an equivalently justified mechanism where needed to avoid losing a checkout command between database state changes and message publication. Do not introduce an outbox without explaining its write amplification and recovery behavior.

## 3.4 Bounded checkout workers

Workers must process checkout at a controlled rate based on measured database capacity.

Requirements:

- Configurable global and per-worker concurrency.
- Backpressure from database pool wait time, lock wait, CPU, and queue age.
- Avoid one independent oversized pool per backend.
- Do not scale workers solely because CPU is high if PostgreSQL is already saturated.
- Separate intentional admission rejection, sold-out rejection, business validation rejection, and technical failure.
- Measure actual committed orders/s separately from queued requests/s and HTTP acceptance rate.

## 3.5 Inventory correctness and hot-SKU contention

First optimize the current single-primary transaction path:

- Inspect the actual checkout SQL and transaction boundaries.
- Use atomic conditional stock updates or an equivalently safe locking strategy.
- Lock products in deterministic order for multi-item carts.
- Keep the transaction short.
- Avoid unnecessary SQL round trips.
- Preserve server-authoritative prices.
- Preserve all-or-nothing business behavior for multi-item carts.
- Preserve idempotency and nonnegative inventory.
- Do not weaken isolation or remove stock constraints merely to improve throughput.

Then investigate whether hot-SKU contention justifies a more advanced design.

Candidate: **SKU-owned inventory partitions with stock escrow/allocation**.

If implemented experimentally:

- Every SKU or stock bucket has one authoritative owner.
- Allocated stock across all buckets must never exceed the authoritative total.
- Each partition can consume only its assigned available stock.
- Rebalancing allocations must be safe and auditable.
- Expired/abandoned reservations must release stock exactly once.
- Crashes must not create or lose stock.
- Do not allow two independent writers to decrement the same stock allocation.
- Compare against the optimized single-primary baseline.

Do not repeat the previous generic two-writer design with a global two-phase-commit coordinator unless a benchmark and correctness argument demonstrate that it is necessary. The previous Stage C implementation was slower in every matched workload.

## 3.6 Multi-item checkout semantics

The existing system provides atomic multi-item checkout in one PostgreSQL transaction. Preserve that behavior in the current single-primary deployment.

If an experimental sharded/reservation design is evaluated, explicitly distinguish:

- Database-level ACID atomicity.
- Business-level all-or-nothing order confirmation.
- Temporary stock reservations/holds.
- Compensation/release after partial reservation failure.

A possible business workflow is:

1. Create a durable `PENDING` order attempt.
2. Reserve each required SKU from its authoritative inventory owner.
3. Confirm the order only after every required reservation succeeds.
4. If any reservation fails, release every successful reservation idempotently.
5. Recover interrupted attempts using a durable state machine, outbox/inbox records, and reservation TTLs.
6. Never tell the customer that an order is confirmed before the complete confirmation decision is durable.

Do not claim this is one cross-database ACID transaction. Document the consistency model and crash windows.

---

# 4. Local implementation versus million-user architecture

The project must continue to run locally using Docker Compose. Do not use remote services, cloud accounts, remote databases, or additional physical computers.

## Local implementation target

The next implementation must be testable on the existing laptop and local Docker environment.

- Keep the current single-primary deployment as the rollback baseline.
- Implement the smallest useful waiting-room/queue/worker prototype.
- Keep resource limits configurable.
- Use disposable Compose project names and volumes for destructive tests.
- Do not modify or delete persistent database volumes or backups.
- Do not automatically replace the persistent deployment with an experimental architecture.
- Preserve the existing MinIO and two-edge CDN implementation.

## Million-concurrent architecture target

Create a separate logical scale-out architecture and capacity model with:

- CDN/edge caching and global traffic entry.
- Distributed rate limiting and waiting-room partitions.
- Stateless API fleets across multiple failure domains.
- Horizontally partitioned durable checkout queues.
- Worker pools partitioned by sale/SKU ownership.
- Catalog cache and read replicas.
- Inventory partitions with a clear single-writer ownership rule per SKU/stock bucket.
- Order and transaction-state persistence.
- Distributed observability, tracing, and backpressure.
- Per-partition backup, restore, failover, and reconciliation.
- Explicit failure-domain and regional recovery strategy.

This is a design target only unless the local experiments can prove a narrower claim. Do not state that the laptop has tested one million concurrent users.

---

# 5. Required implementation phases

Execute these phases in order in one autonomous `/goal` run. Do not stop for approval between safe tasks.

## Phase 0 — Audit and reproducible baseline

- Inspect current code, database schema, Compose files, k6 scripts, and latest reports.
- Confirm the current persistent deployment identity and data volumes.
- Reproduce a safe baseline for 100, 500, and 1,000 VUs where local resources permit.
- Preserve historical results separately.
- Record host CPU/memory/disk usage and Docker resource limits.
- Identify whether the generator or application host is saturated.
- Do not run an uncontrolled 1,000-VU test if it risks destabilizing the laptop.

Deliverable: `docs/scale-optimization/00_BASELINE_AND_CAPACITY_MODEL.md`.

## Phase 1 — Single-primary write-path optimization

- Profile pool wait time, transaction duration, lock wait, query count, database CPU, I/O, and successful committed orders/s.
- Inspect and optimize checkout SQL and lock ordering.
- Evaluate bounded connection admission and pool sizing using measured evidence.
- Avoid simply increasing pool size.
- Preserve stock and multi-item checkout correctness.
- Add focused hot-SKU and multi-SKU tests.

Deliverable: `docs/scale-optimization/01_SINGLE_PRIMARY_OPTIMIZATION.md`.

## Phase 2 — Waiting room and durable queue prototype

- Select one broker/queue and justify it.
- Implement queue acceptance, pending status, idempotency, retries, dead-letter handling, bounded backlog, and observable processing.
- Implement bounded workers and database-aware backpressure.
- Update frontend checkout status handling without redesigning the storefront.
- Ensure queued requests are not counted as committed orders.
- Test worker crashes, duplicate delivery, broker restart, queue-full behavior, and retry recovery.

Deliverable: `docs/scale-optimization/02_WAITING_ROOM_AND_QUEUE.md`.

## Phase 3 — Hot-SKU and inventory strategy

- Measure whether hot-SKU row locking remains the main bottleneck after Phases 1–2.
- If justified, prototype stock escrow or SKU-owned inventory partitions in an isolated environment.
- Do not automatically adopt the previous Stage C two-writer coordinator.
- Preserve multi-item all-or-nothing business semantics and document any reservation workflow.
- If the more complex strategy does not improve measured throughput, reject it and retain the simpler design.

Deliverable: `docs/scale-optimization/03_INVENTORY_PARTITIONING_DECISION.md`.

## Phase 4 — Local performance validation

Run matched workloads against:

1. Historical single-primary baseline.
2. Optimized single-primary.
3. Optimized single-primary plus waiting room/queue/workers.
4. Optional hot-SKU partition/escrow prototype, only if implemented.

Use configurable workload profiles from Section 2.

Test 100, 250, 500, 750, and 1,000 VUs when host resources permit. Keep the historical 90%-checkout workload for comparison.

Report separately:

- HTTP requests/s.
- Checkout requests accepted/s.
- Queue enqueue rate.
- Queue depth and oldest-message age.
- Successfully committed orders/s.
- Business rejections (sold out, invalid request).
- Intentional admission rejections.
- Technical errors and timeouts.
- p50/p95/p99 API latency.
- p50/p95/p99 queue wait and processing latency.
- Database pool wait, lock wait, transaction duration, CPU, memory, and I/O.
- Inventory and order integrity.

The immediate engineering target is to make the 1,000-VU local scenario materially more reliable, aiming for under 5% technical errors where hardware permits. Do not hide queue growth or long queue wait to achieve this threshold. Define a separate maximum queue-wait target and report it.

Do not claim success if the test only returns HTTP 202 while orders remain indefinitely queued.

Deliverable: `docs/scale-optimization/04_LOCAL_BENCHMARKS.md`.

## Phase 5 — Million-user capacity model and architecture

Produce a parameterized model for:

- 1,000,000 total event visitors.
- 1,000,000 simultaneous active users.
- Peak active-user percentage.
- Event duration.
- Average requests per active user per second.
- Read/write mix.
- Checkout conversion and retry rates.
- Average cart size.
- Peak requests/s and checkout-attempts/s.
- Required queue admission/processing rate.
- Required worker throughput.
- Cache hit ratio assumptions.
- Database partition count and per-partition throughput assumptions.
- Storage, network, and retention assumptions.

Use formulas and sensitivity scenarios. Clearly label every assumption and unknown. Do not invent benchmark-derived capacity values.

Provide:
- Logical architecture diagram.
- Request-flow diagram.
- Checkout state machine.
- Inventory ownership/partition diagram.
- Failure/recovery diagram.
- Capacity model with low/base/high scenarios.
- Component-by-component horizontal scaling strategy.
- Failure domains and DR approach.

Explicitly state that one million concurrent users have not been physically tested on the local laptop.

Deliverable: `docs/scale-optimization/05_ONE_MILLION_USER_ARCHITECTURE.md`.

## Phase 6 — P1–P5 regression, DR, and final decision

- Run existing unit and integration suites.
- Verify catalog, cart, checkout, idempotency, sold-out handling, stock invariants, read replicas, CDN, and frontend.
- Test queue/broker outage and recovery.
- Test worker crash and redelivery.
- Test database outage and recovery.
- Test backup/restore for every new durable component or clearly mark unverified items.
- Do not claim P4 compliance if accepted checkout commands or transaction decisions are lost.
- Preserve historical P4 missing-acknowledgement results.
- Keep the current single-primary deployment as default unless a candidate architecture passes correctness, recovery, and performance gates.
- Update P1/P3/P4 documents only where the final architecture actually changes.
- P2/P5 should be changed only if implementation evidence requires it.
- Keep all scope within P1–P5.

Deliverables:
- `docs/scale-optimization/06_REGRESSION_AND_DR.md`
- `docs/scale-optimization/07_ADOPTION_DECISION.md`
- `docs/scale-optimization/REMAINING_ISSUES.md`

---

# 6. Mandatory correctness gates

No performance improvement is acceptable if it breaks business correctness.

Tests must cover:

1. No negative stock.
2. No duplicate confirmed order for the same idempotency key.
3. Multi-item checkout either confirms all required items or confirms none.
4. A sold-out product cannot be oversold.
5. A queued request is not reported as a confirmed order.
6. Duplicate queue delivery does not duplicate an order.
7. Worker crash after DB commit but before message acknowledgement is safe.
8. Worker crash before DB commit does not lose the accepted command.
9. Queue/broker restart does not silently discard accepted commands.
10. Expired reservations are released exactly once.
11. Retry and compensation are idempotent.
12. Database failover does not create conflicting writers.
13. Restore preserves the documented recovery boundary and exposes missing acknowledgements.
14. Queue backlog and oldest-message age are bounded/observable.
15. Existing P1–P5 regression tests remain valid.

If any mandatory correctness test fails, do not promote that experimental architecture.

---

# 7. Acceptance criteria

## Local 1,000-VU objective

A candidate is considered an improvement only if:

- Technical error rate is measured separately from intentional business/admission rejections.
- Successfully committed orders/s improve or remain stable while technical errors materially decrease.
- Queue wait and oldest-message age remain within the explicitly documented target.
- Queue backlog does not grow without bound.
- No accepted checkout command disappears.
- All correctness tests pass.
- Results are reproducible across matched runs.

The internal 5% technical-error target remains visible. Do not weaken it to force PASS. If laptop resource limits prevent meeting it, document the actual limit and identify whether the load generator, application, broker, or database is saturated.

## One-million-user objective

Acceptance requires a complete, internally consistent capacity model and scale-out architecture. It does **not** permit a claim of physically verified one-million-concurrent-user performance.

The report must distinguish:

- Implemented locally.
- Tested locally.
- Modeled analytically.
- Proposed for multi-host/cloud deployment but not implemented or tested.

## Adoption decision

Keep the existing single-primary deployment as the default unless the new design:

- Passes every mandatory correctness gate.
- Demonstrates materially better measured throughput or reliability.
- Has a verified recovery procedure.
- Has acceptable queue latency and bounded backlog.
- Passes P1–P5 regression tests.

A more complex design that is slower or less recoverable must be rejected.

---

# 8. Safety and execution rules

- Run the full plan autonomously in one Codex `/goal`.
- Do not ask for approval between safe phases.
- Do not modify GitHub, commit, or push.
- Do not inspect or modify unrelated repositories.
- Do not delete or recreate persistent database volumes.
- Use unique disposable Docker Compose project names for experiments.
- Destructive tests must target only disposable fixtures created by this goal.
- Preserve existing backups and record checksums before/after tests.
- Do not overwrite historical benchmark reports.
- Do not silently change the approved P1–P5 business requirements.
- Do not reintroduce the rejected Stage C architecture as production.
- Do not install multiple overlapping brokers.
- Do not claim one million concurrent users were tested.
- Do not count queued/accepted requests as successful orders.
- Do not hide queue growth, high latency, technical errors, or missing acknowledgements.
- If a task is blocked by local hardware, continue safe independent tasks and document the blocker.
- At the end, remove only disposable resources created by this goal and verify their cleanup.

# 9. Final response required from Codex

At completion, report:

1. What changed in the code.
2. Which queue/broker was selected and why.
3. Stage A single-primary benchmark versus the new queue-based design.
4. Whether 1,000 VUs met the technical-error and queue-wait targets.
5. Whether hot-SKU partitioning was needed and whether it helped.
6. Correctness and failure-test results.
7. P1–P5 regression results.
8. The one-million-total-visitor capacity model.
9. The one-million-concurrent-user architecture and its unverified assumptions.
10. Whether the original single-primary deployment remains the default.
11. Exact files changed and generated evidence paths.
12. Remaining risks and a truthful acceptance verdict.

**Start with Phase 0. Execute Phases 1–6 in order. Preserve the working deployment and make adoption decisions from measured evidence, not from architectural complexity or assumed scalability.**
