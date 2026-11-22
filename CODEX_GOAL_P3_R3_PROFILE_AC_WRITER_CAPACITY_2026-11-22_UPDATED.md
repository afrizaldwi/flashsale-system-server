# CODEX GOAL --- P3 R3: Complete Profile A/C and Improve Writer Capacity

**Date:** 22 November 2026\
**Project:** Flash Sale E-Commerce --- Cloud Computing, Group 1\
**Execution mode:** Codex Goal mode\
**Scope:** P3 performance acceptance only; preserve P1, P2, P4 and P5.

------------------------------------------------------------------------

## Document location convention --- mandatory

The user's current revision documents are stored directly under:

`docs/Revisi_P3_R2_2026_11-22/`

Treat that folder as the latest documentation baseline for this run.
Recursively inspect its contents before implementation; do not assume
that reports, architecture documents, charts, or audit notes are in
nested `reports/`, `architecture/`, or `audit/` folders.

For this R3 cycle, place **all new or revised documentation files
produced by Codex** directly under:

`docs/Revisi_P3_R3_2026_11-22/`

This includes technical Markdown such as root-cause analysis, benchmark
results, adoption decisions, lecturer demo notes, and the R3 README. Do
not place new revision documents under
`docs/implementation-review/Revisi/`, `docs/scale-optimization/Revisi/`,
or other nested revision locations. Keep machine-generated trial
evidence, logs, JSON/CSV, and plots under the new
`results/p3/p3-1000vu-r3-.../` evidence folder. Do not modify DOCX; the
academic DOCX revision will be prepared after this cycle from the
measured evidence.

Never overwrite the R2 revision folder. If the R3 documentation folder
already exists, inspect it and preserve its contents; use non-colliding
filenames or a clearly numbered R3 attempt folder rather than silently
replacing files.

------------------------------------------------------------------------

## 0. Mission

Continue from the completed R0--R8 cycle. The goal is to close the
remaining P3 design-coverage gaps and improve the actual single-primary
checkout path without weakening correctness, silently reducing offered
load, or adopting previously rejected architectures.

The current result is **P3 PARTIAL**, not PASS.

The next cycle must:

1.  Complete the P3 architecture's priority workload profiles A and C
    across the required 10/100/500/1,000 VU tiers.
2.  Compare fixed and automatic backend behavior for profile C.
3.  Instrument and reduce PostgreSQL writer-pool acquisition waits and
    transaction/row-lock occupancy.
4.  Separate Windows published-port failures from application/database
    capacity measurements.
5.  Preserve the existing single-primary transactional design unless a
    new candidate proves correctness, recovery safety and repeatable
    performance improvement.

Do not start by adding database writers, a queue, or another ingress.
Diagnose first.

## 1. Source of truth and current baseline

Read these files before modifying anything:

-   `results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/FINAL_DECISION.md`
-   `results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/R0.md` through `R8.md`
-   `results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/R6.md`
-   `results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/R7.md`
-   `results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/R8.md`
-   `results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/diagnostics/ERROR_ATTRIBUTION.md`
    (if the exact path differs, use the actual R2 folder path)
-   `results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/baseline/F_ACCEPTANCE_POLICY.md`
    (if the exact path differs, use the actual R2 folder path)
-   Recursively inspect **`docs/Revisi_P3_R2_2026_11-22/`**. This is the
    current canonical folder for the latest R2 revision documents.
    Locate and read the P3 architecture specification v1.4, P3 practicum
    report addendum, P4 regression addendum, master implementation v2.6,
    audit summary, README, and any supporting evidence placed there. Do
    not assume the package's internal subfolder layout; inventory the
    actual files.
-   If the detailed R2 technical Markdown files are not present in that
    folder, inspect the older `docs/implementation-review/Revisi/` and
    `docs/scale-optimization/Revisi/` locations as secondary references
    only. Do not treat an older document as newer than the R2 folder.
-   Read the P3 architecture specification from
    `docs/Revisi_P3_R2_2026_11-22/` as the current academic/design
    baseline. Inspect DOCX if needed, but do not edit any DOCX.
-   `backend/src/api/checkout.js`
-   `backend/src/config/db.js`
-   `scripts/scale-backends.cjs`
-   `tests/final-c3.cjs`
-   `tests/p3-realistic-load.js`
-   `tests/stress-test.js`
-   `tests/load-fixture.sql`
-   `nginx/lb.conf`
-   `docker-compose.yml` and `docker-compose.p3.yml`

The R2 result folder is:

`results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/`

If the archive/repository path has a minor spelling difference, discover
the actual folder by listing `results/p3`; do not invent or rename
existing evidence.

### 1.1 R2 facts that must remain visible

At 1,000 active VUs:

  -----------------------------------------------------------------------
  Profile           Technical       Confirmed Checkout p95 ms Result
              error, seed 131        orders/s                 
                        / 137                                 
  ----------- --------------- --------------- --------------- -----------
  H strict,   85.47% / 96.88%  119.88 / 87.52 1,683.54 /      FAIL
  10:90                                       1,728.43\*      
  GET:POST,                                                   
  zero think                                                  

  F A, 90:10    3.84% / 0.00%   29.32 / 30.62 350.20 / 392.75 PASS

  F B, 70:30    0.00% / 0.00%   91.68 / 91.32 649.00 / 615.05 PASS

  F hot cart,   0.40% / 1.96%   79.68 / 70.05 1,594.80 /      FAIL
  70:30                                       1,816.00        

  F D, 10:90   5.49% / 13.48% 190.85 / 160.27 1,586.00 /      FAIL
                                              1,642.00        
  -----------------------------------------------------------------------

`*` H p95 is checkout HTTP duration; F p95 is end-to-end checkout
duration. Do not compare them as identical metrics.

The R2 cycle did **not** run profile C (40:60). The P3 architecture
prioritizes profile A and C at all required tiers. F B passed its paired
ladder at 100/250/500/750/1,000 VUs; the 10-VU F B case was a single
smoke trial, not a pair. F A has only the paired 1,000-VU result in R2.

R2 also established:

-   Matched Windows-to-published-Nginx diagnostics: 18,212 TCP dial
    refusals.
-   Matched k6 run inside the private Docker network: zero TCP dial
    refusals.
-   The exact Windows forwarding/listener component is not identified.
-   Private-network load still produced 5,252 checkout `DB_UNAVAILABLE`
    responses.
-   Backend logs captured 4,629 checkout writer-pool acquisition
    timeouts; one pool sample showed 499 waiters.
-   PostgreSQL showed tuple and transaction-ID waits.
-   Bounded session establishment reduced retry amplification, but the
    contribution of pacing, pre-authentication, bounded retries and
    variance was not isolated individually.
-   CPU-only autoscaling completed 2→3→2 twice. A separate SIGTERM test
    preserved an in-flight checkout.
-   R7 passed P1, P2, P4 and P5 regressions.
-   All 29 full-minute H/F trials reconciled HTTP 201 with PostgreSQL
    and had zero audited integrity violations.
-   The checkout implementation itself was unchanged:
    `backend/src/api/checkout.js`, `backend/src/api/server.js`,
    `tests/stress-test.js`, `nginx/lb.conf`, and
    `tests/load-fixture.sql` retained their prior hashes.
-   R2 changed `scripts/scale-backends.cjs` and `tests/final-c3.cjs`,
    and added `tests/p3-realistic-load.js`.

Do not describe the R2 paced profiles as proof that checkout SQL was
optimized.

## 2. Governing assignment requirements

The P3 architecture defines:

  ----------------------------------------------------------------------
  Profile              GET catalog     POST checkout Purpose
  -------------- ----------------- ----------------- -------------------
  A ---                        90%               10% Replica/read
  Read-heavy                                         throughput
  pre-sale                                           

  B --- Mixed                  70%               30% Read/write
                                                     interference

  C --- Opening                40%               60% Write surge and
  rush                                               popular-SKU
                                                     contention

  D --- Write                  10%               90% Primary/admission
  saturation                                         limit
  ----------------------------------------------------------------------

The P3 design prioritizes A and C at all tiers. The required VU levels
are 10, 100, 500 and 1,000; each run must last 1--3 minutes. The design
recommends a 120-second hold with warm-up and cooldown recorded
separately.

The test must distinguish:

-   `GET /api/products` --- read router, eligible standby with primary
    fallback.
-   `POST /api/flashsale/checkout` --- atomic multi-item transaction on
    the primary.
-   `GET /api/flashsale/orders/:idempotencyKey` --- read-after-write
    verification.
-   `GET /api/live`, `/api/ready`, `/api/health`, and `/api/stats` ---
    diagnostics/readiness.

Report requests/s, confirmed orders/s, p50/p95/p99, technical errors,
409 business outcomes, 429, timeouts/refusals, first error time, backend
count, CPU/memory, pool wait, PostgreSQL lock waits, WAL and replica
lag. Keep business rejects separate from technical failures.

A 1,000-VU result is not 1,000 requests/s. Do not infer one million-user
capacity from this laptop benchmark.

## 3. Non-negotiable constraints

-   Do not commit, push, create branches, or modify GitHub.
-   Do not modify DOCX files. ChatGPT will update the academic reports
    after this cycle.
-   Do not overwrite or delete R0--R8 evidence.
-   Do not use persistent user PostgreSQL/MinIO volumes for destructive
    tests.
-   Use unique disposable Compose project names, ports, volumes,
    networks, and backup/WAL paths.
-   Preserve all protected container, volume, network, backup, WAL,
    MinIO and DOCX fingerprints.
-   Do not print, copy into evidence, or expose `.env`, `.env.local`,
    passwords, tokens or other secrets.
-   Do not package `node_modules` in the handoff ZIP.
-   Never claim a test passed because the generator achieved a VU
    setting; verify active VUs and per-VU work.
-   Never claim a workload passed by lowering VUs, shortening the
    measured interval below 60 seconds, changing its GET:POST ratio,
    increasing think time without declaring a new profile, excluding
    login errors, ignoring 429, or counting 202 as a committed order.
-   Keep H (historical strict) as a separate regression workload. Do not
    use it as the only definition of the lecturer's P3 acceptance.
-   Keep F (paced realistic) separate from H. Do not call H/F a matched
    before/after comparison.
-   Keep single-primary synchronous checkout as the control. No
    multi-writer, Stage C 2PC, product-owned partition,
    PostgreSQL-backed queue, waiting-room queue, or new admission
    rejection is adopted in this cycle.
-   Do not re-enable `CHECKOUT_INLINE_RECEIPT`; R2 and earlier matched
    tests rejected it.
-   Do not change Nginx passive-upstream defaults; the R2 candidate
    increased dial refusals.
-   Do not increase pool limits or timeout settings without a measured
    connection budget and a matched experiment.
-   Do not weaken the autoscaler DB/lock safety guards to force
    scale-out.

## 4. Checkpoints

### R9 --- Intake, baseline and scope lock

1.  Verify current source hashes for checkout, DB config, Nginx, seed,
    k6 scripts, autoscaler and R2 additions.
2.  Record Windows, Docker Desktop VM, Node, PostgreSQL and k6 versions.
3.  Verify Docker protected inventory before any fixture starts.
4.  Inspect the R2 evidence and confirm the baseline facts above.
5.  Create a new unique evidence folder, preferably
    `results/p3/p3-1000vu-r3-20261122/`; if it exists, use a unique
    suffix.
6.  Record the exact project, port, Compose files, backend count, DB
    pool cap, database max connections and memory/CPU limits.

**Gate:** no implementation change until intake and resource custody are
verified.

### R10 --- Extend the realistic workload with profile C

1.  Inspect `tests/p3-realistic-load.js` and
    `results/p3/.../commands/run-load.cjs`.
2.  Extend accepted `READ_PERCENT` values to include `40`, without
    changing existing 10/70/90 semantics.
3.  Add an explicitly named `F-opening-rush` profile for 40:60 GET:POST.
4.  Preserve the R2 session state machine: maximum three login calls per
    episode, bounded jittered retries, real cookie reuse, pre-event
    session verification, and explicit authentication-blocked checkout
    counts.
5.  Preserve the same two-item cart, seeded buyer mapping, idempotency
    key behavior, business response classification, and independent
    writer audit.
6.  Preserve the predeclared F policy: 20-second pre-event phase;
    measured event 60 seconds minimum; 2.75--3.75-second think time;
    active-VU census; observed mix tolerance; technical error \<5%;
    checkout p95 ≤1 second; required checkout attempt/confirmation
    floors; zero integrity violations.
7.  Add unit/smoke coverage proving that 40% read / 60% checkout is
    selected and measured correctly.
8.  Do not change the checkout application to make the test script pass.

**Gate:** a 10-VU smoke must prove the C profile selects the expected
ratio, performs real checkout, classifies responses, and reconciles HTTP
201 with PostgreSQL.

### R11 --- Complete priority workload matrix A and C

Run sequentially, resetting the same disposable fixture to the same data
state before each trial.

**A --- fixed two backends**

-   GET:POST = 90:10.
-   VUs: 10, 100, 500, 1,000.
-   Seeds: 131 and 137.
-   Two independent repetitions per tier.
-   120-second measured hold preferred; 60 seconds is the absolute
    minimum only if a documented host-headroom constraint prevents 120
    seconds.

**C --- fixed two backends**

-   GET:POST = 40:60.
-   VUs: 10, 100, 500, 1,000.
-   Seeds: 131 and 137.
-   Two independent repetitions per tier.
-   Same duration, fixture, think-time, session and audit policy as A.

**C --- automatic backend mode**

-   GET:POST = 40:60.
-   VUs: 10, 100, 500, 1,000.
-   Seeds: 131 and 137.
-   Same duration, dataset, generator placement and request policy.
-   Start from two backends and allow the existing controller to make
    decisions up to its configured maximum.

The intended minimum is 24 full-minute trials (A fixed, C fixed, C
automatic; four tiers; two seeds). Add optional B/D comparisons only if
headroom remains after all priority trials.

For each trial, record:

-   Actual active VUs and per-VU work coverage.
-   Planned and observed GET:POST share.
-   Offered and completed operations.
-   Login success/retry/terminal counts.
-   HTTP status and transport errors by endpoint.
-   New HTTP 201 and PostgreSQL order count.
-   Confirmed new orders/s before cutoff.
-   p50/p95/p99 for catalog and checkout separately.
-   p95 confirmed checkout latency.
-   Backend membership and scale events.
-   Pool and PostgreSQL samples.
-   Stock, cart, price, payment, buyer, address, idempotency and
    canonical request-hash audit.

**Gate:** do not call A/C accepted unless both seeds at the tier pass
the declared technical, latency, confirmation and integrity gates. The C
1,000-VU pair is the central missing deliverable.

### R12 --- Writer-pool and transaction observability

Instrument the existing path without changing transaction behavior
first.

Measure per backend:

-   Pool `totalCount`, `idleCount`, `waitingCount`.
-   Pool acquisition wait duration p50/p95/p99 and timeout count.
-   Time spent in each existing checkout phase: connection acquisition,
    BEGIN, idempotency lock/read, buyer lookup, ordered product locks,
    quota query, writes, COMMIT, and receipt read.
-   Transaction duration and checkout end-to-end duration.
-   Query count and query duration per checkout.
-   Active/idle-in-transaction connection count.

Measure PostgreSQL:

-   `pg_stat_activity` state, wait_event_type, wait_event and
    transaction age.
-   Blocking PID relationships and lock wait duration.
-   Tuple and transaction-ID waits.
-   WAL bytes, write/sync counts and replication lag.
-   CPU, memory, I/O and max_connections headroom.

Keep diagnostic sampling bounded so the collector does not become the
dominant workload. Use synthetic IDs only. Never record secrets or real
customer data.

**Gate:** produce a time-correlated diagnosis showing whether each
failure is pool acquisition, connection establishment, SQL execution,
row-lock wait, statement timeout, or host/network transport.

### R13 --- Controlled connection-pool and SQL optimization

First calculate the total connection budget:

`maximum backend instances × writer pool cap + reader pools + health/monitoring/admin reserve`

Inspect PostgreSQL `max_connections`, reserved slots and all active
services. Current code permits `CHECKOUT_FIXTURE_POOL` values 5 or 10;
R2 used five writer connections per backend.

1.  Compare the current five-connection baseline with ten only if the
    aggregate connection budget is safe.
2.  Do not exceed the supported cap without a separate reviewed change.
3.  Keep pool acquisition timeout, statement timeout and lock timeout
    unchanged during the first comparison.
4.  Compare same seed, profile C, tier, duration, backend count,
    generator placement and dataset.
5.  If a higher cap increases lock waits, p95 or errors, reject it even
    if raw throughput rises.
6.  Review `backend/src/api/checkout.js` transaction sequence and the
    actual SQL plans under realistic data.
7.  Identify whether avoidable sequential round trips or long
    transaction occupancy can be reduced while preserving:
    -   stable idempotency semantics;
    -   payload-hash conflict detection;
    -   deterministic ascending product lock order;
    -   atomic multi-item stock/order/payment write;
    -   buyer/address ownership;
    -   quota and sale-window validation;
    -   rollback on any failed item;
    -   receipt reconstruction and P4 ledger recovery.
8.  Propose a candidate design before implementation. Implement only one
    candidate at a time behind a test-only feature flag.
9.  Run the complete unit, property, concurrency, last-stock and
    lost-response retry tests before load testing.
10. Run matched 100/500/1,000-VU screens, then full repeated
    60--120-second profile C trials only if the screen is promising.
11. Keep `CHECKOUT_INLINE_RECEIPT` disabled. Do not use a queue, 202
    pending path, 429 rejection, sharding or multiple writers to make
    error rates look lower.

**Adoption gate:** a candidate must improve repeated confirmed orders/s
and/or p95 under profile C while keeping technical errors below 5%,
meeting confirmation floors and producing zero integrity violations. A
throughput-only improvement with error/latency failure is rejected.

### R14 --- Separate host-port and application-capacity measurements

Run the same bounded diagnostic profile through two client placements:

1.  Windows k6 → published loopback Nginx port.
2.  k6 container → private Docker network → the same Nginx ingress.

Keep application image, Nginx configuration, backend count, DB state,
seed, VUs, duration, workload mix and client behavior equal.

Report separately:

-   k6 TCP dial refusals and timeouts;
-   Nginx received request count and upstream status;
-   502/503/504;
-   DB_UNAVAILABLE and pool acquisition timeout;
-   confirmed orders/s and latency;
-   Windows and Docker VM CPU/memory;
-   generator CPU/memory and achieved VUs.

The private-network test still passes through Nginx; it only bypasses
the Windows-to-published-port boundary. Do not claim it proves the
Windows published-port path works. Do not claim the Windows refusal is a
specific Docker component unless a native trace proves it.

**Gate:** a matched report identifies which failures occur before Nginx
and which occur inside the application/database.

### R15 --- Fixed-versus-automatic comparison and safe scale-in

Use the C 40:60 workload and compare:

-   Fixed two backends.
-   Automatic two-to-six backend policy.

Keep the current CPU thresholds, dwell periods, cooldowns, topology
lock, DR freeze and database/lock guard unchanged. Record scale
requested, blocked reason, ready time, routed membership, drain time and
final membership.

If database lock or connection guards suppress scale-out, report the
suppression as an intentional policy outcome. Do not force scale-out by
disabling safeguards. If CPU-bound tests are needed to prove controller
lifecycle, keep them separate from checkout-heavy results.

Repeat the bounded CPU 2→3→2 lifecycle twice and verify that SIGTERM
drain preserves in-flight checkout. Do not use replica count alone as
evidence of capacity improvement.

**Gate:** fixed/automatic comparison is complete, safe scale-in and
drain pass, and any throughput benefit is measured rather than inferred.

### R16 --- Full regression and resource preservation

On fresh disposable fixtures:

-   P1: cross-backend session, Redis fail-closed, buyer/address
    ownership, idempotent replay, 500 attempts against 50 units, exactly
    50 successful and 450 SOLD_OUT.
-   P2: two backends, primary/standby roles, reader routing/fallback,
    backend failure, primary container recreation on the same fixture
    volume.
-   P4: T01/T02/T03 only on disposable projects and volumes; preserve
    base backup/WAL/ledger; report pre-replay ACK gap and post-replay
    final audit separately.
-   P5: all 28 versioned assets, including 10 CSS/JS bundles; both
    edges, single-edge and both-edge failure; Express fallback with
    correct hash.
-   Run unit and integration tests.
-   Verify all 201 responses against PostgreSQL orders and run all
    business invariant queries.
-   Verify protected container IDs, volume IDs, network IDs,
    attachments, backup/WAL hashes, MinIO inventory evidence and DOCX
    hashes.
-   Verify zero disposable fixture containers, volumes and networks
    remain.

Do not delete cached image tags unless proven unused and safe; report
retained tags.

**Gate:** P1/P2/P4/P5 regressions pass and protected resources match the
intake fingerprints.

### R17 --- Final decision and handoff

Create:

-   `results/p3/p3-1000vu-r3-20261122/FINAL_DECISION.md`
-   `R9.md` through `R17.md`
-   complete trial catalog and compiled CSV/JSON
-   error attribution and pool/DB diagnosis
-   plots for errors, orders/s, p95/p99, pool wait and backend count
-   changed-files list and SHA-256 evidence
-   preservation and teardown inventory
-   concise lecturer-facing demo guide
-   adoption decision with accepted/rejected candidates and reasons

Write all new or revised R3 technical Markdown directly under
`docs/Revisi_P3_R3_2026_11-22/` as required by the document location
convention above. Do not create nested revision folders elsewhere and do
not modify DOCX. ChatGPT will update the academic DOCX documents after
reviewing the actual evidence.

## 5. Final acceptance rules

P3 can be upgraded from PARTIAL only if:

1.  Profile A 90:10 and profile C 40:60 are tested at 10/100/500/1,000
    VUs.
2.  Both seeds pass at 1,000 VU for the required priority profiles.
3.  Each accepted trial lasts at least 60 seconds; prefer 120 seconds.
4.  Actual active VUs and per-VU work are verified.
5.  Technical errors are below 5%; 409 business outcomes are separately
    classified.
6.  Checkout p95 meets the predeclared 1-second internal target, and p99
    is reported.
7.  Checkout attempts and confirmations meet the predeclared F policy
    floors.
8.  HTTP 201 counts reconcile exactly with PostgreSQL orders.
9.  All stock, cart, idempotency, payment, buyer, address and canonical
    request audits have zero violations.
10. Fixed-versus-auto behavior is measured on C without disabling
    database safety guards.
11. P1/P2/P4/P5 regression and protected-resource custody pass.

If C 40:60 or any required priority profile fails, P3 remains PARTIAL.
If A/C pass but D 10:90 still fails, report the exact accepted operating
envelope and retain D as a documented saturation boundary. Do not
conceal the failure.

## 6. Execution instruction for Codex

Read this entire goal file, then execute R9--R17 in sequence in one
autonomous Goal-mode run. Do not ask for approval between safe,
non-destructive checkpoints. Stop before any destructive operation if
the disposable project/resource allowlist cannot be proven.

Use the current repository as the only implementation baseline. Preserve
persistent volumes and historical evidence. Do not commit, push, or
modify GitHub. Do not modify DOCX. Record every failed test and rejected
candidate. Never claim success before the measured evidence and
independent database audit support it.
