# CODEX GOAL --- P3 R4: Database Write Scalability and Buyer-Affinity Inventory Sharding

**Date:** 22 November 2026\
**Project:** Flash Sale E-Commerce --- Cloud Computing, Group 1\
**Execution:** Codex Goal mode\
**Cycle:** R4, following R3 R9--R17\
**Primary objective:** Address the lecturer's explicit
database-scalability criticism while preserving the P1--P5 business
invariants and the R3 single-primary baseline.

------------------------------------------------------------------------

## 0. Mandatory document-location convention

The user's current canonical R3 revision documents are in:

`docs/Revisi_P3_R3_2026_11-22 - 1/`

Recursively inspect this exact folder before implementation. It is the
current documentation baseline. Do not assume it has the same internal
file layout as an earlier ZIP or earlier folder name. If the exact
folder is absent, inspect `docs/` and report the mismatch; do not
silently substitute an older revision.

For this R4 cycle:

-   Write all new technical Markdown directly under
    `docs/Revisi_P3_R4_2026_11-22/`.
-   Do not create nested revision folders under
    `docs/implementation-review/`, `docs/scale-optimization/`, or other
    locations.
-   Keep raw test output, JSON, CSV, logs, plots, manifests and fixture
    evidence under a unique
    `results/p3/p3-database-scalability-r4-20261122-<unique-suffix>/`
    directory.
-   Do not edit or overwrite the R3 folder, R2 folder, historical
    experiment folders, old DOCX files, or previous evidence.
-   Do not edit DOCX. ChatGPT will revise academic DOCX and architecture
    documents after reviewing the R4 evidence.
-   If the R4 documentation folder already exists, preserve its contents
    and use non-colliding filenames or a uniquely numbered R4 attempt
    folder.

## 1. Mission

The project has already demonstrated 1,000 active VUs for specific
workloads, but the database write path remains the main unresolved
scalability concern.

The lecturer's supplied transcript explicitly challenges the
architecture on these points:

1.  Why the application backend scales while the database write capacity
    does not.
2.  Whether one PostgreSQL primary can serve the required concurrent
    connection and transaction demand.
3.  Whether adding many read replicas creates a replication and resource
    burden on the primary.
4.  How the system could support a very large customer population,
    including a one-million-customer scenario.
5.  How the architecture scales out when demand rises and scales in
    safely when demand falls.
6.  Whether the actual user journey and data flow are represented in the
    architecture and stress tests.

The lecturer's figures (for example, a primary with roughly 256
connections and a hypothetical 1,000 replicas) are illustrative
statements in the discussion, not universal PostgreSQL limits. Measure
this project's actual `max_connections`, connection budgets, WAL
throughput, replica lag, CPU, memory, and host limits. Do not repeat
illustrative numbers as measured facts.

**The single-primary deployment must remain the control configuration,
not be assumed to be the final scalable architecture.** R2/R3 retained
it because alternatives had not demonstrated a better combination of
throughput, correctness and recovery. R4 must revisit database write
scalability using evidence, including a materially different sharding
candidate.

### R4 must do all of the following

-   Reproduce and explain the R3 bottlenecks without changing the
    acceptance gates.
-   Close the R3 workload-mix and diagnostic gaps where technically
    possible.
-   Audit prior write-scaling, queue and 2PC experiments so they are not
    repeated.
-   Evaluate a new candidate: **buyer-affinity write sharding with
    per-shard escrowed inventory allocations**.
-   Implement that candidate only in an isolated experimental fixture
    and only if its design gate passes.
-   Benchmark it against the unchanged single-primary control.
-   Prove multi-item atomicity, idempotency, stock conservation, quota
    correctness, recovery and safe shard ownership.
-   Produce a defensible one-million-visitor and one-million-active-user
    capacity model. Do not run one million VUs on the laptop or claim a
    million-user benchmark.
-   Keep P1, P2, P4 and P5 stable. Do not promote any experimental
    architecture into the default deployment without all adoption gates
    passing.

## 2. Source-of-truth files and historical evidence

Read the current R3 revision folder first, then inspect these existing
project sources and historical reports. Discover actual paths if a minor
filename difference exists; never invent a path.

### R3 acceptance and diagnostics

-   `results/p3/p3-1000vu-r3-20261122/FINAL_DECISION.md`
-   `results/p3/p3-1000vu-r3-20261122/trials/compiled.json`
-   `results/p3/p3-1000vu-r3-20261122/plots/trials.csv`
-   `results/p3/p3-1000vu-r3-20261122/diagnostics/R13-matched-candidates.json`
-   `results/p3/p3-1000vu-r3-20261122/diagnostics/R14-placement.json`
-   `results/p3/p3-1000vu-r3-20261122/diagnostics/R15-controller-comparison.json`
-   `results/p3/p3-1000vu-r3-20261122/diagnostics/R16-regression-verification.json`
-   `docs/Revisi_P3_R3_2026_11-22 - 1/R9.md` through `R17.md`,
    `ADOPTION_DECISION.md`, `ERROR_ATTRIBUTION.md`, `TRIALS.md`,
    `F_ACCEPTANCE_POLICY.md`, and `LECTURER_DEMO.md` (use actual names
    in the current folder).

### Current implementation to inspect

-   `backend/src/api/checkout.js`
-   `backend/src/api/server.js`
-   `backend/src/config/db.js`
-   `backend/src/api/sharded-checkout.js`
-   `backend/src/api/shard-sessions.js`
-   `backend/src/api/shard-audit.js`
-   `database/init.sql`
-   `database/sharding/identity.sql`
-   `database/sharding/inventory.sql`
-   `database/sharding/coordinator.sql`
-   `docker-compose.yml`
-   `docker-compose.p3.yml`
-   `docker-compose.p3-write-shards.yml`
-   `nginx/lb.conf`
-   `scripts/scale-backends.cjs`
-   `scripts/scale-readers.cjs`
-   `scripts/scale-capacity.cjs`
-   `tests/p3-realistic-load.js`
-   `tests/stress-test.js`
-   `tests/write-shard-checks.cjs`
-   existing checkout, P1/P2/P4/P5 and database-audit tests.

### Earlier write-scaling experiments --- read before designing anything new

Inspect the existing historical reports and raw evidence. Do not repeat
the same experiment under a new name.

-   `docs/experiments/p3-write-scaling/00_BASELINE_AND_SAFETY.md`
-   `docs/experiments/p3-write-scaling/01_STAGE_A_DIAGNOSIS_AND_RESULTS.md`
-   `docs/experiments/p3-write-scaling/02_STAGE_C_ARCHITECTURE_AND_2PC_PROTOCOL.md`
-   `docs/experiments/p3-write-scaling/03_STAGE_C_CORRECTNESS_AND_FAULT_TESTS.md`
-   `docs/experiments/p3-write-scaling/04_PERFORMANCE_COMPARISON.md`
-   `docs/experiments/p3-write-scaling/05_P4_DRP_IMPACT_AND_LIMITATIONS.md`
-   `docs/experiments/p3-write-scaling/06_ADOPTION_DECISION_AND_REMAINING_ISSUES.md`
-   `docs/scale-optimization/00_BASELINE_AND_CAPACITY_MODEL.md`
-   `docs/scale-optimization/01_SINGLE_PRIMARY_OPTIMIZATION.md`
-   `docs/scale-optimization/02_WAITING_ROOM_AND_QUEUE.md`
-   `docs/scale-optimization/03_INVENTORY_PARTITIONING_DECISION.md`
-   `docs/scale-optimization/04_LOCAL_BENCHMARKS.md`
-   `docs/scale-optimization/05_ONE_MILLION_USER_ARCHITECTURE.md`
-   `docs/scale-optimization/06_REGRESSION_AND_DR.md`
-   `docs/scale-optimization/07_ADOPTION_DECISION.md`
-   `docs/scale-optimization/REMAINING_ISSUES.md`
-   the matching raw files under `results/p3-write-scaling/` and
    `results/scale-optimization/`.

## 3. R3 baseline facts that must remain visible

### 3.1 R3 priority workload matrix

  --------------------------------------------------------------------------
  Profile / mode 10 VU          100 VU         500 VU         1,000 VU
  -------------- -------------- -------------- -------------- --------------
  A fixed, 90:10 PASS           PASS           PASS           PASS

  C fixed, 40:60 FAIL: seed-137 PASS           FAIL: seed-131 FAIL: seed-131
                 mix                           p95            p95

  C automatic,   FAIL: seed-137 PASS           PASS           PASS
  40:60          mix                                          
  --------------------------------------------------------------------------

At 1,000 VUs:

-   A fixed: 31.06 / 30.98 confirmed orders/s; checkout p95 40.6 / 32
    ms; p99 203.6 / 128 ms; zero technical errors.
-   C automatic: 184.30 / 184.70 confirmed orders/s; p95 140 / 170 ms;
    p99 334.5 / 580.4 ms; technical errors 0.04% / 0%.
-   C automatic remained at **two backends** in all eight C-auto matrix
    trials. There was no scale-out request. Do not attribute this pass
    to horizontal backend scaling.
-   C fixed seed 131 had p95 1,502 ms at 1,000 VUs and 1,018 ms at 500
    VUs. Seed 137 passed those tiers.
-   Both C modes missed the 10-VU mix gate on seed 137: observed
    checkout share was 63.24% against a 57--63% band.

### 3.2 R3 server-side and transport diagnosis

-   Strict historical H at 1,000 VUs recorded 27,304 TCP dial refusals
    before Nginx, 88.50% technical errors, 57.82 confirmed orders/s and
    checkout p95 2,137.8 ms.
-   H also recorded 19,034 checkout HTTP 503 responses matching
    writer-pool acquisition failures after requests reached the
    application.
-   R14 paced C placement arms had zero refused dials through both
    Windows published ingress and private Docker networking, but both
    reproduced writer-pool acquisition timeouts:
    -   Windows published: 2,808 HTTP 503, p95 1,699.3 ms, 119.31
        orders/s.
    -   Private Docker: 2,842 HTTP 503, p95 1,675 ms, 117.28 orders/s.
-   R12 distributed C at 1,000 VUs measured writer-pool acquisition p95
    586.1 ms and 21 peak waiters. Hot-cart private C measured pool p95
    1,495.9 ms and 136 peak waiters. The hot-cart run's 328 DB 503s were
    all pool-acquisition timeouts.
-   R3 pool cap 5 outperformed cap 10. At 1,000 VUs, cap 5 measured
    173.31 orders/s and checkout p95 1,104.3 ms; cap 10 measured 165.07
    orders/s, p95 1,581 ms and 153 acquisition timeouts. Retain five as
    the control.
-   Guarded SQL improved both 500-VU repeated trials but both 1,000-VU
    repetitions failed latency and confirmation gates. Keep it opt-in
    for synthetic fixtures only.
-   CPU lifecycle 2→3→2 passed twice; SIGTERM preserved an in-flight
    checkout. C automatic did not scale out because CPU stayed below
    threshold and database/lock guards remained active.

### 3.3 Earlier database architecture experiments that are already completed

Do not re-run these unchanged:

**Stage C product-owned 2PC sharding** - The experimental topology
already exists: coordinator PostgreSQL plus two independent writable
inventory owners, even/odd SKU ownership, durable claims/fences/markers,
prepared transactions, recovery worker and
`tests/write-shard-checks.cjs`. - Correctness/fault cases SC-01 through
SC-17 passed in the isolated fixture, including cross-owner multi-item
checkout and five crash windows. - It did not improve throughput. In the
10:90 cross-owner workload, Stage A single-primary produced 273.23 /
264.73 / 267.39 orders/s at 100 / 500 / 1,000 VUs; Stage C produced
50.19 / 49.30 / 37.60 orders/s and technical errors 14.78% / 74.61% /
84.17%. - Keep this design as a historical experimental reference. Do
not simply enable it or repeat the same 2PC comparison.

**Waiting-room / PostgreSQL queue** - It reduced technical error
percentages but admitted large volumes of 429 and did not improve
confirmed order throughput sufficiently. - The minute backoff run
produced 122.97 confirmed orders/s, 2.19% technical errors and 29,972
HTTP 429; this was below the fresh synchronous control. - Do not
re-adopt or re-run the same queue candidate. A queue does not create
database write capacity by itself.

**Single-primary SQL optimization** - `CHECKOUT_OPTIMIZED` reduced one
SQL round trip. The one-minute 1,000-VU run reached 324.40 orders/s but
still had 38.58% technical errors. - R3 guarded SQL helped at 500 VUs
but failed 1,000-VU latency and confirmation gates. - Do not claim the
SQL flag solves write scalability.

**Pool increase** - Pool cap 10 was worse than cap 5. Do not increase
writer pools or timeouts without a new measured connection and lock
budget.

**One-million-user model** - An earlier model exists in
`docs/scale-optimization/05_ONE_MILLION_USER_ARCHITECTURE.md` and
`scripts/scale-capacity.cjs`. - Audit its assumptions and preserve its
distinction between one million visitors over a time window and one
million simultaneously active users. Treat all unit rates, partition
counts, queue counts, cache hit ratios and storage estimates as
hypotheses until independently measured. Do not present a calculated
partition count as a benchmark result.

## 4. Candidate architecture to evaluate --- buyer-affinity sharding with escrowed inventory

The new candidate is materially different from the rejected
product-owner 2PC design.

### 4.1 Candidate concept

-   Assign each buyer to one stable write shard using a deterministic
    buyer-to-virtual-bucket mapping.
-   Every request for a buyer's orders, idempotency keys, purchase quota
    and checkout is routed to that buyer's shard.
-   Each shard contains the product metadata needed for local checkout
    and an **exclusive local allocation of stock rights** for each SKU.
-   The sum of stock rights allocated to all shards for each SKU must
    never exceed the global authoritative stock.
-   A multi-item cart for one buyer is processed entirely within that
    buyer's shard using one ordinary local PostgreSQL ACID transaction.
    It must not need cross-shard 2PC for the normal checkout path.
-   Because each shard has a separate stock allocation for each SKU,
    contention on a popular SKU can be spread across independent
    writers, subject to allocation and buyer distribution.
-   The catalog may aggregate stock across shards for display, but
    checkout always validates and decrements only the buyer's assigned
    shard allocation. A stale catalog display must never authorize a
    purchase.
-   Keep a stable virtual-bucket map and ownership epoch. Do not use a
    naïve `hash(user_id) % current_shard_count` mapping that remaps
    every buyer when shard count changes.
-   A buyer's quota and idempotency authority must remain on exactly one
    shard at a time. Routing changes require a fenced migration/drain
    process that cannot allow the same buyer to write on old and new
    shards concurrently.

### 4.2 Escrow inventory rights and transfers

The experiment must define:

-   How initial stock is divided across shards.
-   How the global available stock is computed.
-   What happens when one shard runs out while another still has unused
    stock.
-   How stock rights can be transferred without creating or losing
    units.
-   How an interrupted transfer is resumed exactly once.
-   How the transfer owner/epoch is fenced against stale writers.
-   How inventory is audited across all shards and in-flight transfers.

A transfer must have a unique durable ID and idempotent state
transitions. A safe minimum model is:

1.  Debit rights from the donor and durably record the transfer in the
    same donor transaction.
2.  Credit the recipient exactly once using the transfer ID.
3.  Mark the transfer complete only after recipient evidence is
    verified.
4.  Reconcile unfinished transfers after interruption.
5.  Never make the same units spendable on both donor and recipient
    simultaneously.

If this protocol cannot be made correct and recoverable within the
available scope, do not implement a shortcut. Document the failed design
gate and retain the single-primary control.

### 4.3 Important limitations to evaluate

-   Buyer affinity may produce skew if buyer distribution is uneven.
-   A hot SKU may still overload a shard if most buyers map to one
    shard.
-   Uneven stock allocations may produce false `SOLD_OUT` while another
    shard has spare rights.
-   Catalog aggregation adds read fan-out and may be stale.
-   Rebalancing buyer buckets and inventory rights is a stateful
    operation, not a simple CPU autoscaling action.
-   Each shard becomes a separate failure and backup/recovery domain.
-   A local laptop with all shards in one Docker VM cannot prove
    multi-host linear scale-out.

Do not assume this candidate is better. It is a hypothesis that must
pass correctness, recovery and matched performance gates.

## 5. Non-negotiable constraints

-   Do not commit, push, create branches, or modify GitHub.
-   Do not modify DOCX. ChatGPT will handle academic document updates.
-   Do not overwrite or delete R2/R3 documents, old Stage C, queue,
    scale-optimization or prior result folders.
-   Do not run destructive tests against persistent P1--P5 PostgreSQL or
    MinIO volumes.
-   Use unique disposable Compose project names, ports, volumes,
    networks, database identities and backup/WAL paths.
-   Capture protected Docker/container/volume/network and file
    fingerprints before starting. Re-verify them after teardown.
-   Do not print or copy `.env`, `.env.local`, passwords, tokens,
    private keys or real customer data into evidence.
-   Do not include `node_modules`, `.env`, `.env.local`, database dumps
    or raw secrets in review archives.
-   Do not use the lecturer's illustrative 256-connection figure as a
    fixed PostgreSQL limit. Query and report the actual setting and
    usable connection budget.
-   Do not call a read replica a write-scaling solution. Read replicas
    distribute eligible reads; they do not accept the primary's writes.
-   Do not call PgBouncer or a connection pooler a write-sharding
    solution. It may reduce connection overhead, not increase the
    execution capacity of a hot single writer.
-   Do not weaken the 5% technical-error, 1-second checkout p95,
    confirmation, active-VU, workload-mix or integrity gates to
    manufacture a pass.
-   Do not count HTTP 202, WAITING, PENDING, HTTP 429 or queue admission
    as a confirmed order.
-   Keep 409 business outcomes separate from technical errors.
-   Do not change workload mix, duration, VUs, retries, think time or
    client behavior without naming a new profile and reporting the
    difference.
-   Do not force autoscaling by lowering CPU thresholds or disabling
    database/lock/DR safety guards.
-   Do not adopt the new sharding candidate by default simply because
    its code works in a fixture.

## 6. Checkpoints R18--R28

### R18 --- Intake, custody and baseline lock

1.  Verify the current repository root and inspect the exact canonical
    R3 folder `docs/Revisi_P3_R3_2026_11-22 - 1/`.
2.  Read R3 R9--R17, R3 adoption, the earlier write-scaling reports,
    queue reports, 2PC reports and one-million model.
3.  Record Git status if Git metadata exists; do not commit.
4.  Record SHA-256 for checkout, DB config, sharding modules, Compose,
    Nginx, k6 scripts, SQL schemas, autoscaler and relevant docs.
5.  Record Windows, Docker Desktop VM, Docker Engine, Compose, Node,
    PostgreSQL, k6 and available resource versions.
6.  Snapshot protected Docker inventories, volumes, networks, MinIO
    fingerprint, backup/WAL paths and all protected DOCX hashes.
7.  Create a unique R4 evidence directory and a fixture allowlist.
8.  Record actual `max_connections`, `max_prepared_transactions`, pool
    caps, read pools, number of backend instances, DB memory/CPU limits,
    WAL settings and replica configuration.

**Gate:** No implementation or destructive fixture operation until the
repository, source hashes, protected inventory and disposable resource
scope are verified.

### R19 --- Lecturer requirement traceability and end-to-end workload audit

Create a requirement-to-implementation matrix using the supplied lecture
discussion:

-   Browse/view product.
-   Select product and quantity.
-   Buyer identity/session continuity across backends.
-   Multi-item checkout with user, address and payment method data.
-   Server-authoritative price and stock validation.
-   Simulated payment outcome and receipt.
-   Correct SOLD_OUT behavior and no overselling.
-   Distinct read and write endpoints and measured workload mix.
-   Backend load balancing and the actual balancing algorithm.
-   Backend scale-out/scale-in controller, metrics source and guard
    reasons.
-   Database write scaling, read scaling and replication topology.
-   CDN asset scope, edge roles, cache HIT/MISS/expiry/capacity and
    fallback.
-   DR behavior for ingress, all backends, primary, standby, individual
    shards and physical-host loss.
-   One coherent P1--P5 architecture diagram matching actual Compose and
    code.

Audit the existing k6 script against the real journey. The current
checkout includes payment-method simulation and address snapshot, but do
not assume that a distinct transfer-confirmation endpoint exists. Record
exactly which operations the script performs and which are represented
only as fields in the checkout request. Do not invent a real payment
gateway.

If the lecturer's requested payment simulation needs a distinct POST
step, first inspect the existing application contract and decide whether
adding it is justified. Preserve the one-order/multi-item atomicity and
do not create a fake payment endpoint solely to increase request count.

**Gate:** A traceability matrix identifies each requirement as
implemented/tested, partially represented, missing, or out of scope. No
unverified claim is called complete.

### R20 --- Reproduce R3 gaps and correct workload measurement

Use fresh disposable fixtures and the same source image for matched
controls.

1.  Re-run a bounded 10-VU C 40:60 smoke with seeds 131 and 137.
2.  If the random operation selector causes the 63.24% observed mix,
    implement a deterministic/stratified operation schedule that
    preserves the intended 40:60 ratio over the declared measurement
    window. Do not widen the ±3-point mix tolerance. Verify the
    resulting operation counts and per-VU work.
3.  Repeat fixed C at 500 and 1,000 VUs with at least three independent
    seeds or repetitions to characterize the p95 variance. Keep the same
    dataset, backend count, client placement, duration and acceptance
    policy.
4.  Run strict H at 1,000 VUs through the private Docker network, and a
    matched Windows published-port arm if host headroom permits. This is
    the missing comparison; do not infer H's private-network result from
    paced C.
5.  Record Nginx received requests, client dial refusals, HTTP statuses,
    backend pool wait, PostgreSQL lock waits and generator CPU for both
    placements.
6.  Preserve A fixed and C automatic R3 passing results as the control
    baseline; do not rerun them unnecessarily unless required for a
    matched comparison.
7.  Confirm all HTTP 201s against the independent PostgreSQL audit.

**Gate:** The 10-VU mix issue is either corrected without relaxing the
policy or proven to be a measurement-design limitation. H placement
attribution is explicit. Fixed-C variance has a time-correlated resource
and database explanation or remains honestly unresolved.

### R21 --- Database capacity model and architecture alternatives

Measure the current single-primary capacity before changing it:

-   Backend and database CPU/memory by container.
-   Writer-pool total/idle/waiting and acquisition p50/p95/p99.
-   Transaction occupancy and each checkout phase.
-   PostgreSQL active/idle/idle-in-transaction connections.
-   Lock waits, blockers, hot SKU wait time, tuple and transaction-ID
    waits.
-   SQL latency, query count, rows scanned, indexes and execution plans.
-   WAL bytes/s, WAL sender/receiver activity, replication lag and
    standby resource use.
-   Nginx and host/VM network limits.
-   Aggregate app connection budget across min/max backend counts and
    read pools.

Compare architecture options in a decision matrix:

**Option A --- Single primary with measured connection management** -
Existing five-connection control. - PgBouncer or another pooler only if
the measurements identify connection churn or backend pool fan-out as a
material cause. - Query/transaction improvements only when phase timing
identifies avoidable work. - Clearly state that this remains one write
authority.

**Option B --- Existing product-owner 2PC Stage C** - Treat the existing
implementation and failed throughput results as the reference. - Do not
re-run unchanged. - Identify why claim/fence/prepare/finalize work
caused the measured overhead. - Keep its correctness and crash-recovery
tests as historical evidence.

**Option C --- Buyer-affinity plus escrowed stock allocations** -
Evaluate the candidate in Section 4. - Normal multi-item checkout must
remain a local ACID transaction on one buyer shard. - The per-SKU rights
allocation must be conserved across shards. - A stock transfer must be
idempotent and recoverable.

**Option D --- Waiting room / queue** - Preserve the historical rejected
results. - Explain that buffering or rejecting requests does not
increase the database's commit capacity. - Do not re-implement the same
queue.

**Option E --- More read replicas** - Measure catalog read benefit and
WAL/replication cost. - Explicitly separate read scaling from write
scaling. - Do not propose hundreds of replicas without a measured
fan-out design.

**Gate:** Produce an evidence-backed architecture comparison and a
proposed R4 ADR. The ADR must explain the chosen candidate, why
alternatives were rejected, cross-shard cart semantics, quota ownership,
stock rights, failure recovery and expected bottleneck. If no safe
candidate is viable, stop before implementation and report that result.

### R22 --- Candidate design review and implementation gate

Before coding the new candidate, write a detailed technical design in
`docs/Revisi_P3_R4_2026_11-22/` covering:

-   Buyer-to-virtual-bucket-to-shard routing.
-   Stable ownership epochs and migration/drain behavior.
-   Product metadata versioning.
-   Per-SKU stock-right allocation.
-   Buyer/product quota and idempotency ownership.
-   Single-shard multi-item checkout transaction.
-   Global catalog stock aggregation and stale-read semantics.
-   Stock-right transfer state machine and ledger.
-   Shard failure, recovery and fail-closed behavior.
-   Backup/WAL/receipt strategy per shard.
-   Connection budgets and autoscaling implications.
-   API compatibility with the current frontend and P1--P5 tests.

Required invariants:

1.  For each SKU, total spendable rights plus in-flight transfer rights
    equals the authoritative global quantity; no right can be spent
    twice.
2.  No shard can sell more than its allocated rights.
3.  All requests for one buyer resolve to one active shard epoch.
4.  The same buyer cannot bypass `max_per_user` by reaching another
    shard.
5.  A cart's lines commit together on one shard or none commit.
6.  Same idempotency key and same canonical payload returns the same
    order.
7.  Same key with a different payload returns conflict.
8.  The final successful checkout response follows durable local COMMIT.
9.  A stale owner cannot continue writing after migration or failover.
10. An unfinished stock transfer is reconciled exactly once and cannot
    create or destroy inventory.

**Gate:** Do not implement until the design shows how all ten invariants
are enforced and independently audited. If the candidate requires
cross-shard 2PC for normal checkout, explain why buyer affinity failed
to avoid it and re-evaluate the design.

### R23 --- Implement isolated buyer-affinity/escrow proof of concept

Only after R22 passes:

1.  Add a dedicated Compose overlay with at least two independent
    PostgreSQL writer shards and unique volumes/network/project labels.
2.  Use synthetic fixture identities and passwords; do not reuse
    persistent production/local credentials.
3.  Keep the existing single-primary Compose and default application
    path unchanged.
4.  Implement a stable virtual-bucket map for buyers. Do not use
    modulo-by-live-shard-count routing.
5.  Give each shard local rows for all sale SKUs with disjoint allocated
    stock rights. Ensure the total rights across shards equal the
    fixture's initial stock.
6.  Route all orders, quotas and idempotency for a buyer to the same
    shard.
7.  Keep catalog product metadata versioned and stock aggregation
    observable.
8.  Implement durable stock transfers only if the R22 design gate proves
    the transfer ledger and recovery semantics.
9.  Add an explicit experimental feature flag and startup validation so
    the experimental topology cannot start against the normal P1--P5
    project or persistent volumes.
10. Instrument per-shard request count, orders/s, pool waits,
    transaction duration, hot-row waits, allocated/available rights,
    transfer state and ownership epoch.

Do not silently modify the default `docker-compose.yml`,
`docker-compose.p3.yml`, or the default `CHECKOUT_MODE`.

**Gate:** The isolated fixture starts with two independently identified
writable shards, stable buyer mapping, correct rights totals and no
connection to persistent project volumes.

### R24 --- Candidate correctness, concurrency and fault tests

Run deterministic automated tests before performance tests.

**Checkout correctness** - Single-item and multi-item cart on one buyer
shard. - Multi-item cart containing several SKUs whose stock rights
exist on the buyer's shard. - Same user concurrently checks out from
different backend instances; all requests route to the same shard. -
Equivalent idempotent retries and lost-response replay. - Same
key/different payload conflict. - Buyer/product quota race. - One cart
line sold out: whole cart rolls back. - Closed sale, invalid user,
invalid product, invalid payment method and invalid address. - Price and
payment totals come from authoritative server-side data.

**Stock-right conservation** - Initial allocation sums to the global
stock for every SKU. - Concurrent attempts across all shards never
oversell. - One shard exhausted while another has rights. - Rights
transfer donor-to-recipient with unique transfer ID. - Crash after donor
debit but before recipient credit. - Crash after recipient credit but
before transfer completion. - Duplicate transfer replay. -
Donor/recipient outage and stale ownership epoch. - Final rights plus
sold units reconcile exactly to initial stock.

**Ownership and migration** - Same buyer cannot write on two shards
simultaneously. - Route epoch change fences old owner before new owner
becomes active. - Drain and migration preserve order history,
idempotency and quota. - Scale-in refuses to remove a shard while it
owns active buyers, stock rights or unfinished transfers.

**Failure/recovery** - Stop one backend during in-flight checkout. -
Stop one writer shard during in-flight checkout. - Restart shard and
reconcile local transaction outcome. - Restore a shard into a fresh
volume from its own backup/WAL. - Reconcile receipts and stock rights
after restore. - Keep unaffected shard service available where the
topology allows it. - No successful response while the relevant shard or
ownership state is uncertain.

**Gate:** Zero stock, quota, duplicate-order, partial-cart, idempotency,
transfer, routing-epoch or recovery violations. Any failure blocks
performance acceptance.

### R25 --- Matched performance comparison

Compare the unchanged R3 single-primary control with the new candidate
on fresh equivalent fixtures.

Profiles: - A 90:10 read/checkout. - C 40:60 opening rush. - H 10:90
strict checkout, clearly labeled as a saturation profile. - Uniform
buyer distribution. - Skewed buyer distribution (for example, 80:20) as
a separate declared scenario. - Uniform SKU selection. - Hot-SKU
selection. - Multi-item carts across multiple SKUs.

Tiers: - 100, 500 and 1,000 VUs for the primary comparison. - 10 VUs
only for workload correctness/mix validation. - Two independent seeds
minimum; three repetitions for any candidate that appears to improve
materially.

Use 60--120-second measured windows, identical think time, generator
placement, data state, app build, resource budgets and endpoint
semantics. Run the generator outside the database containers. Record
actual active VUs and per-VU work.

Metrics: - Offered and completed request/s. - Confirmed orders/s from
database audit. - p50/p95/p99 checkout and catalog latency. - Technical
error percentage, 409 business outcomes and 429 separately. -
Confirmation ratio and work/mix coverage. - Per-shard order throughput
and distribution skew. - Pool acquisition wait, transaction occupancy
and row-lock wait. - CPU, memory, WAL, storage I/O and network. -
Catalog aggregation latency and replica/cache staleness. - Stock rights,
quota, order and receipt audits.

**Adoption gate:** Candidate must produce a repeatable increase in
confirmed orders/s and/or lower p95 under C/hot-SKU workloads, while
maintaining technical errors below 5%, checkout p95 ≤1,000 ms,
confirmation ratio ≥95%, actual active-VU/workload gates and zero
integrity violations. Report p99. A lower HTTP error rate caused by 429,
waiting, pending, reduced offered load or excluded login failures is not
a pass.

If the candidate does not beat the control, reject it. Do not keep it
enabled just because it demonstrates multiple writable PostgreSQL
instances.

### R26 --- Shard scale-out, scale-in and autoscaling behavior

Test stateful database scaling separately from stateless backend
scaling.

-   Add a new shard in the disposable fixture.
-   Assign new virtual buckets to it without changing existing buyer
    ownership.
-   Measure how many new buyers route to it and how traffic distributes.
-   Test controlled movement of a virtual bucket after draining writes
    and advancing the ownership epoch.
-   Test inventory-right transfer and reconciliation during rebalance.
-   Remove a shard only after its buyers, orders, quotas, rights and
    transfers have been safely migrated or retained under an explicit
    ownership rule.
-   Test stale routing and old-writer fencing.
-   Record shard readiness, rebalancing duration, routing change,
    throughput interruption and recovery.

For backend autoscaling: - Preserve current CPU/DB/lock/topology/DR
guards. - Demonstrate CPU-only 2→3→2 lifecycle separately. - During
DB-bound C, show whether adding backend instances increases pool
pressure or improves throughput. - Do not force scale-out by lowering
thresholds. - Report why the controller scaled, stayed fixed or blocked
a decision.

**Gate:** Backend scaling and database shard scaling have separate
measured controls. No replica-count-only capacity claim.

### R27 --- DR and full P1--P5 regression

The new architecture cannot be adopted unless its extra database failure
domains have a credible recovery design.

At minimum: - Each shard's backup/WAL/restore identity and ownership
epoch are recorded independently. - A shard restore cannot accidentally
become another shard's owner. - Buyer routing and stock-right allocation
are reconciled after restore. - In-flight stock transfers are resolved
without duplicate credit or lost rights. - Acknowledged orders are
reconciled against the durable receipt evidence. - A stale primary is
fenced before a restored/promoted shard accepts writes. - If full
multi-shard DR cannot be demonstrated locally, label the architecture
experimental and do not replace the existing P4 default.

Re-run fresh disposable regression fixtures: - P1: session continuity,
Redis fail-closed, buyer/address ownership, atomic multi-item checkout,
idempotency, 500 attempts against 50 units -\> exactly 50 successful and
450 SOLD_OUT. - P2: two backends, primary/standby roles, reader
routing/fallback, backend failure and persistence after primary
recreation. - P3: accepted R4 workload profiles, autoscaler safety,
connection budgets and all database audits. - P4: existing T01/T02/T03
on the retained default topology. If the candidate is being considered
for adoption, run its additional per-shard restore/recovery cases too. -
P5: all 28 versioned assets, 10 CSS/JS bundles, both edges, single-edge
and both-edge failure, Express fallback and checksum verification. -
Verify HTTP 201 counts against the correct authoritative shard databases
and reconcile global stock rights. - Verify protected container, volume,
network, backup/WAL, MinIO and DOCX fingerprints. - Verify zero
disposable resources remain.

### R28 --- One-million-user capacity model, architecture coherence and final decision

**One million is a capacity-planning objective, not a local load-test
target.**

Update the existing model rather than starting from arbitrary numbers.
Present separate scenarios for:

1.  One million visitors over a declared event window.
2.  One million simultaneously active users.
3.  A realistic flash-sale burst with a declared checkout conversion and
    SKU skew.
4.  A high-stress checkout-heavy scenario.

For each scenario declare: - Event duration and arrival distribution. -
Peak active fraction and session duration. - Requests per active user
per second. - Browse/checkout ratio. - Checkout conversion and retry
rate. - Cart line count. - Hot-SKU share and buyer-shard skew. - Catalog
cache hit and tolerated staleness. - Required API RPS, checkout
attempts/s, confirmed orders/s and status polling. - Measured per-shard
sustainable capacity and utilization target. - Number of shards/worker
lanes implied by the measured unit rates. - Storage, WAL, backup,
network and failover overhead. - Headroom and failure-domain
assumptions.

Do not linearly extrapolate 1,000 VU to one million without explaining
the model. Do not report a calculated shard count as a tested result.

Produce one coherent P1--P5 architecture diagram that matches the actual
implementation and clearly distinguishes: - Load balancer from
autoscaling controller. - Stateless backend replicas from stateful
database shards. - Read replicas from write owners. - Buyer routing from
product/SKU stock ownership. - Redis session storage. - CDN edges and
MinIO origin. - Backup/WAL/receipt ledger and DR recovery. - Default
retained topology from experimental candidate topology.

The lecturer specifically requested a consistent architecture across
meetings and an editable diagram that the group can explain. Update the
editable Draw.io source and a rendered diagram only if the actual
code/Compose topology has changed and the new design is proven. Do not
add decorative components or an undefined "host controller."

Create: - `R18.md` through `R28.md` - `R4_ARCHITECTURE_DECISION.md` -
`R4_PERFORMANCE_COMPARISON.md` - `R4_CORRECTNESS_AND_RECOVERY.md` -
`R4_ONE_MILLION_CAPACITY_MODEL.md` - `R4_ADOPTION_DECISION.md` -
`R4_LECTURER_DEMO.md` - `README.md` - raw trial catalog, CSV/JSON,
plots, SHA-256 manifests, preservation report and teardown inventory.

Write all these Markdown documents directly into
`docs/Revisi_P3_R4_2026_11-22/`. Keep raw machine evidence under the R4
results directory.

## 7. Final acceptance rules

R4 is complete only when:

1.  The current R3 baseline and historical write-scaling experiments
    have been audited.
2.  The lecturer's requirements are mapped to actual implementation and
    tests.
3.  The R3 10-VU mix and H private-network diagnostic gaps are addressed
    or explicitly blocked with evidence.
4.  The single-primary control is measured and retained as the
    comparison baseline.
5.  The buyer-affinity/escrow design has a written correctness and
    recovery protocol before implementation.
6.  The candidate passes all stock, quota, idempotency, multi-item
    atomicity, routing, transfer and recovery tests.
7.  The candidate is compared against the control under matched workload
    and resource conditions.
8.  The candidate passes the technical-error, p95, confirmation,
    active-VU and integrity gates to be adopted.
9.  If it fails, it is rejected and remains experimental; the default
    P1--P5 topology is unchanged.
10. P1, P2, P4 and P5 regression tests pass.
11. Protected resources match their intake fingerprints and all
    disposable resources are removed.
12. The one-million-user model is explicit about assumptions and is not
    presented as a physical benchmark.
13. The unified architecture diagram matches code, Compose and measured
    behavior.
14. No DOCX, Git commit, push or GitHub change is made.

## 8. Execution instruction for Codex Goal mode

Read this complete goal file and execute R18--R28 sequentially in one
autonomous Goal-mode run.

Do not ask for approval between safe, non-destructive checkpoints. Stop
before any destructive operation if resource ownership cannot be proven.
Stop before R23 if the buyer-affinity/escrow design gate fails. Do not
force a candidate implementation or adoption merely to complete the
checklist.

Use the existing repository as the only implementation baseline.
Preserve all previous R2/R3, Stage C, queue, scale-optimization, DR, CDN
and benchmark evidence. Keep the default single-primary deployment
unchanged unless every R4 adoption gate passes. Do not commit, push,
create branches or modify GitHub. Do not modify DOCX. Record every
failed test, blocked gate, rejected option and deviation.

At the end, report: - What was implemented. - What was tested and at
which workload/resource configuration. - What passed, failed, or
remained blocked. - Whether buyer-affinity/escrow actually improved
confirmed write throughput. - Whether database scale-out was
demonstrated or only designed. - What can and cannot be claimed about
one million users. - Whether the default architecture changed (it should
remain unchanged unless proven otherwise).
