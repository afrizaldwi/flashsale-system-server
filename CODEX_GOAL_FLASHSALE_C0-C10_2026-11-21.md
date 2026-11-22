# Flash Sale E-Commerce — Comprehensive Codex `/goal` Engineering Plan

**Plan version:** 1.0  
**Prepared:** 21 November 2026  
**Project:** Cloud Computing Practicum — Flash Sale E-Commerce, Group
1  
**Execution environment:** Existing local Windows 11 project, Docker
Desktop, Docker Compose, Codex `/goal`  
**Execution mode:** One autonomous `/goal` run covering C0–C10, with
evidence gates and no user approval pause between ordinary checkpoints  
**Scope:** Redis-backed demo sessions, realistic checkout flow, checkout
performance, experimental PostgreSQL write partitioning, 1,000-VU
acceptance, DRP/PITR, CDN expansion, one-million-user capacity model,
P1–P5 regression  
**Important:** This is an implementation plan. It is not evidence that
any checkpoint has been implemented or passed.

------------------------------------------------------------------------

## 0. Exact instruction for Codex

This file is the authoritative execution specification for the next
engineering cycle.

Run the entire sequence C0 through C10 in the **current Codex workspace
and current Flash Sale repository**. Do not stop after producing a plan
or completing C0. Do not ask the user to approve each checkpoint. At
each checkpoint, inspect the current source, implement the smallest
justified change, run the specified checks, repair fixable failures,
record the result and proceed to the next independent checkpoint.

Use the following invocation in Codex Goal mode, adjusting only the path
if this file is stored elsewhere:

``` text
/goal Execute the complete C0–C10 engineering cycle defined in docs/implementation-review/revisi/CODEX_GOAL_FLASHSALE_C0-C10_2026-11-21.md in this current Flash-sale_E-Commerce workspace. Read the entire goal file first. The current local repository is the only implementation baseline. Inspect the revised documentation in the user's revisi subfolders and the current source before editing. Complete all safe checkpoints in order without asking for approval between checkpoints. Preserve the existing persistent deployment, Docker volumes, backups, MinIO objects, historical evidence and original documents. Use isolated disposable Compose projects and synthetic data for destructive tests. Do not commit, push, access GitHub, modify another repository, or print secrets. Codex must update technical Markdown evidence under the relevant docs/**/revisi folders and results for this engineering cycle; do not edit DOCX practicum reports. The user will review and commit manually. Do not adopt an optimization unless it passes correctness, performance and recovery gates. If the new partitioning candidate is not demonstrably better and correct, reject it and retain the single-primary baseline. Continue independent work when a test is blocked, and report every PASS/PARTIAL/FAIL/BLOCKED result honestly.
```

### 0.1 Execution contract

1.  Read this entire file before running commands or editing files.

2.  Treat the source currently present in the Codex workspace as
    authoritative. The uploaded ZIP and revised documentation are audit
    references, not a reason to replace the current local source.

3.  Locate the user's revised files by their filenames. The user has
    placed revised documents in separate `revisi` subfolders, for
    example:

    - `docs/reports/revisi/`
    - `docs/implementation-review/revisi/`
    - `docs/scale-optimization/revisi/`
    - `docs/diagrams/revisi/`
    - and a `docs/revisi/` folder for revised top-level architecture
      Markdown/DOCX where applicable.

    Do not assume every folder exists or that every file has the same
    exact relative path. Search by exact filename, report the resolved
    path map in C0, and preserve the original files.

4.  The revised P3/P4/P5 DOCX reports and P1 architecture DOCX are for
    later academic-document synchronization. **Do not edit or regenerate
    DOCX files during this Codex goal.** Codex updates technical
    Markdown, source, tests, Compose files and actual evidence only. The
    user will upload the post-implementation ZIP; ChatGPT will then
    revise the DOCX reports from the actual results.

5.  The user's previous `docs/FLASHSALE_IMPLEMENTATION_CHECKPOINTS.md`
    is an older C0–C6 plan. Read it for history and reusable
    constraints, but this C0–C10 file supersedes it for the present
    cycle. Do not execute both plans separately.

6.  `FLASHSALE_P3_WRITE_SCALING_GOAL.md` and
    `FLASHSALE_SCALE_TO_1M_GOAL.md` are historical experiment
    specifications. Read them to understand previous work, but do not
    repeat their rejected SQL, queue or generic 2PC experiments
    unchanged.

7.  The user's current decision is to implement a minimal Redis-backed
    demo session. It is not a full production identity provider and must
    not be represented as one.

8.  The single-primary PostgreSQL topology remains the local
    correctness/performance baseline. It is **not** accepted as the
    final write-scalable architecture for one million simultaneous
    active users.

9.  The previous generic
    two-writer/central-coordinator/`PREPARE TRANSACTION` Stage C
    implementation is rejected as the default. A materially different
    product-owned partition candidate may be investigated; it is not
    pre-approved for adoption.

10. The user uses Codex locally and will review/push changes manually.
    Never commit, push, create remote branches, open PRs, or edit
    GitHub.

11. Do not modify unrelated repositories or use another Flash Sale
    directory as a source of code.

12. Do not invent benchmark results, screenshots, RTO/RPO values, cache
    results, diagrams or test passes.

### 0.2 Single-goal execution and failure handling

For every checkpoint:

**Inspect → decide → implement → test → repair → retest → record →
continue.**

- If the gate passes, mark `PASS` and continue.
- If an implementation is correct but misses a performance threshold,
  mark `PARTIAL` or `FAIL` as appropriate, preserve the evidence and
  continue with independent checkpoints.
- If the design is not technically safe or cannot preserve required
  business invariants, do not force implementation. Record the rejected
  design, explain why, preserve the baseline and continue.
- If Docker, k6, Windows, memory, disk, permissions or another
  environment issue blocks a test, retry only a bounded number of times.
  Record the exact observed error, mark that test `BLOCKED`, and
  continue with safe independent work.
- Do not mark a dependent test `PASS` if its prerequisite failed. It may
  be `BLOCKED` or `NOT RUN`.
- Do not stop the whole goal for an ordinary failed benchmark. Stop only
  if continuing would risk user data, persistent Docker resources,
  secrets or the host.
- No checkpoint-level user approval is required. Architectural adoption
  is controlled by evidence gates in this file, not by silently
  promoting every experiment.

------------------------------------------------------------------------

# 1. Project scope and practicum requirements

The system is a local Flash Sale E-Commerce application for Cloud
Computing Practicum Group 1. It must remain aligned with all five
practicum meetings.

## P1 — Planning and application

- Consistent architecture and database design.
- Working frontend and backend.
- Product catalog, product detail, cart, multi-item checkout, inventory
  control and order history.
- Demonstrable buyer identity/session behavior.
- Delivery-address selection and a clearly labelled simulated payment
  flow.
- Initial DRP with RTO and RPO targets.

## P2 — Containerization

- Dockerfiles and Docker Compose.
- Persistent database volumes.
- Explicit inter-container communication.
- Nginx ingress/load balancing.
- PostgreSQL primary and standby.
- Redis session service once implemented.
- Clear separation between the P2 core topology and P3/P4/P5 overlays.

## P3 — Stress testing and scalability

- k6 tests for read/catalog and POST checkout behavior.
- Workload tiers at 100, 250, 500, 750 and 1,000 VUs.
- Historical comparison at 1,000 VUs, 60 seconds, 90% checkout, 10%
  catalog and two-product carts.
- Throughput, latency, technical errors, database pool/lock pressure and
  host/load-generator saturation.
- No overselling, duplicate confirmed orders or partial multi-item
  orders.
- Explain backend scaling and database write scaling separately.

## P4 — Disaster Recovery

- Automated database backups.
- Assigned Group 1 DR scenario: force-delete the PostgreSQL primary
  while k6 checkout traffic is active.
- Restore from a verified recovery point.
- Demonstrate standby promotion and backup-based recovery.
- Measure actual RTO and time-based RPO.
- Reconcile acknowledged orders and inventory after recovery.

Governing targets:

- **RTO ≤ 300 seconds**
- **RPO ≤ 60 seconds**

These remain objectives, not assumed achievements.

## P5 — File management and CDN

- MinIO object storage.
- Two Nginx CDN/edge cache nodes.
- Product images, branding, banners and other static files.
- Extend CDN delivery to versioned CSS and JavaScript if the audit
  confirms they still bypass the CDN.
- Test HIT, MISS, EXPIRED, eviction, edge failure, origin failure and
  recovery.
- Compare direct-origin/application delivery with CDN delivery under
  matched conditions.

## Local-only constraint

All implementation and execution tests run on the user's single Windows
laptop with Docker Desktop.

Do not depend on:

- Cloud-hosted databases.
- Remote backup services.
- External object storage accounts.
- A second physical computer.
- Actual multi-region deployment.

Independent Docker networks, services and volumes can simulate selected
container-level failures. They do **not** create independent physical
failure domains. A laptop, disk or site failure can destroy all local
containers and host-mounted backups.

------------------------------------------------------------------------

# 2. Verified starting state and historical evidence

The following facts were established from the supplied project snapshot
and revised technical records. C0 must verify that the current workspace
still matches them before relying on them.

## 2.1 Current local architecture

The default `docker-compose.yml` contains:

- `nginx-ingress`
- a scalable Express `backend` service, default two replicas
- `db-primary`
- `db-standby`

The five-container core is two backend replicas plus ingress and two
PostgreSQL containers.

The database design is:

- one authoritative PostgreSQL primary for writes;
- asynchronous R1 standby;
- optional P3 R2/R3 read replicas;
- catalog reads may use an eligible replica;
- checkout and authoritative inventory mutations use the writer.

Nginx routes `/api/` to the backend pool and currently routes static
frontend content from its mounted frontend directory. `/assets/` has a
separate direct/CDN routing path depending on the Compose overlay.

The current backend is Express with `pg`. `backend/package.json` already
includes `redis` v4 and `amqplib`, but a package dependency is not proof
that a service is active.

## 2.2 Existing Redis code is not a shared session implementation

The current source includes:

- `backend/src/config/redis.js`
- `backend/src/config/auth.js`
- Redis reservation/worker-related code
- a Redis client dependency.

`backend/src/config/redis.js` is used by existing queue/worker or
reservation experiments. It is not an implemented shared login-session
store in the active default Compose topology.

`backend/src/config/auth.js` contains HMAC token helpers and cookie
parsing, but the active checkout path still accepts a `user_id` in the
request body. Do not assume this is equivalent to a Redis-backed
server-side session.

Do not blindly reuse the queue Redis client or its key space for buyer
sessions. Implement a clearly separated session-store module and a
separately configured session Redis connection/service or an equally
well-justified isolated namespace and failure policy. Prefer a dedicated
`redis-session` Compose service so session availability is not
accidentally coupled to the rejected PostgreSQL-backed queue experiment.

## 2.3 Existing checkout behavior

The current `backend/src/api/checkout.js`:

- validates a UUID idempotency key;
- normalizes and sorts cart items by product ID;
- starts one PostgreSQL transaction;
- acquires a transaction-scoped advisory lock for the idempotency key;
- locks product rows in ascending ID order;
- validates sale window, stock and per-user purchase limit;
- inserts the order header and all line items;
- decrements inventory within the same transaction;
- commits or rolls back as one unit;
- supports same-key replay and rejects same-key/different-payload
  conflicts.

This is the correctness baseline. Do not weaken it to increase
throughput.

The current database schema has `users.default_address`,
`orders.delivery_address`, `orders.payment_method`,
`orders.total_amount` and `orders.status`. The current schema limits
order status to `CONFIRMED`. The current checkout uses the default
address and stores a payment method. The frontend already contains
multi-step checkout/payment UI elements, but the backend's persisted
payment lifecycle and address selection are incomplete or need
verification. Audit the complete path before changing it; do not rebuild
the existing frontend unnecessarily.

## 2.4 Current P3 results — retain exact context

The latest focused C3 record reports the following full-topology
results. In the traffic mix notation below, the first number is
catalog/read share and the second is checkout share.

| Trial                     |   VUs | Technical errors | Checkout commits/s |
|---------------------------|------:|-----------------:|-------------------:|
| Fixed 10:90               |   100 |            0.00% |             144.03 |
| Fixed 10:90               |   500 |           47.42% |             127.17 |
| Auto 10:90                |   500 |           54.61% |             103.69 |
| Fixed 10:90               | 1,000 |           79.35% |              63.41 |
| Auto 10:90                | 1,000 |           76.00% |             113.91 |
| Fixed 40:60               |   500 |           15.33% |             159.21 |
| Auto 40:60                |   500 |           16.83% |             156.23 |
| Fixed 40:60               | 1,000 |           45.05% |             101.73 |
| Auto 40:60                | 1,000 |           45.34% |              99.70 |
| Fixed 70:30               | 1,000 |           21.08% |              80.58 |
| Fixed six backends, 10:90 | 1,000 |           71.76% |             119.64 |

In the fixed two-backend 1,000-VU 10:90 run, 26,368 writer-pool
acquisition timeouts matched 26,368 HTTP 503 responses. The writer pool
has a five-client cap per backend. The run sampled up to eight lock
waiters. The fixed six-backend arm sampled up to 28 lock waiters. k6
also observed refused TCP connections separately; their underlying
source was not conclusively localized.

The automatic controller's 2→3→2 lifecycle passed on an isolated
CPU-bound endpoint that did not query PostgreSQL. The operator-driven
2–6–2 lifecycle also passed with checkout/replay integrity checks. These
demonstrate controller/lifecycle functionality, not that CPU autoscaling
solves checkout saturation. The checkout-heavy automatic trials did not
request a resize under the database safeguards.

A one-backend pool-size experiment at 500 VUs improved average committed
throughput from 189.65 to 223.88 orders/s when the writer pool cap
changed from five to ten, and reduced average technical errors from
27.80% to 14.91%. However, checkout p95 rose from 1,555.31 ms to
1,605.91 ms and lock waits increased. Both ten-connection runs still
failed the 5% technical-error gate. Do not simply increase the default
pool cap.

Historical Stage A/Stage C matched write-scaling results:

| VUs   | Stage A initial | Stage A repeat | Stage C generic two-writer/2PC |
|-------|----------------:|---------------:|-------------------------------:|
| 100   |          273.23 |         277.47 |                 50.19 orders/s |
| 500   |          264.73 |         238.84 |                 49.30 orders/s |
| 1,000 |          267.39 |         202.77 |                 37.60 orders/s |

Stage C reduced throughput in every matched tier. Its isolated
correctness/fault suite passed 17 cases and eight workload-ending audits
covering 22,977 orders and 37,373 line items with no recorded
inventory/order invariant violation or unresolved prepared transaction.
That correctness result does not compensate for its performance failure.

The previous SQL and PostgreSQL-backed queue experiments are also
historical, separate workloads:

- fresh single-primary baseline: 256.58 orders/s, 49.06% technical
  errors;
- optional SQL optimization: 324.40 orders/s, 38.58% technical errors;
- standard PostgreSQL-backed queue: 5.88 committed orders/s, 1.54%
  technical errors, 120,583 HTTP 429;
- queue with Retry-After/jitter: 122.97 committed orders/s, 2.19%
  technical errors, 29,972 HTTP 429.

A 202/PENDING response is not a committed order. A 429 is an admission
rejection, not a completed checkout. The PostgreSQL-backed queue is not
adopted as the default.

Do not merge results from different fixtures, workload mixes, topology,
test duration or host policies into one comparison table.

## 2.5 Current P4 results — retain all runs separately

| Test                                 |      RTO | Snapshot/boundary age | Missing acknowledged orders |
|--------------------------------------|---------:|----------------------:|----------------------------:|
| Latest 3-VU DR-T01 standby promotion | 13.062 s |               4.253 s |                      0 / 60 |
| Latest 3-VU DR-T02 dump restore      | 20.799 s |               8.129 s |                     36 / 57 |
| Separate 12-VU DR-T02 dump restore   | 19.030 s |               8.924 s |                   175 / 303 |

Earlier observations, including 27/42 missing acknowledgements and the
older 12.564-second / 15.123-second recovery pair, must remain
historical and separate.

The current backup script `scripts/backup.sh` creates periodic
custom-format `pg_dump` backups, SHA-256 checksums and metadata. The
Compose default cadence is 15 seconds. `scripts/recover.sh` verifies the
dump/checksum/manifest and restores into a fresh database volume.

Continuous WAL archiving and PostgreSQL PITR are not currently
configured. The acknowledgement ledger does not yet contain all
information needed to reconstruct every missing order; the existing
audit includes an address digest rather than a complete address
snapshot. No complete acknowledgement reconciliation was run for the
latest missing-order results.

RTO timing compliance is not proof of complete order recovery. A missing
acknowledged order is a business-integrity failure even if the snapshot
boundary is within 60 seconds.

## 2.6 Current P5 results

The P5 topology contains MinIO and two independent Nginx cache edges.
The current CDN route covers `/assets/`. CSS and JavaScript remain
served through ingress static paths and are not yet delivered by the
CDN.

Existing cache parameters include:

- two edge nodes;
- 100 MB cache per edge;
- five-minute cache TTL;
- 30-minute inactive expiry;
- MinIO origin.

Existing tests cover cache MISS/HIT/EXPIRED, edge loss, origin behavior
and object integrity. The latest paired P5 benchmark passed seven of
eight trials; the 1,000-VU dual-edge arm delivered 2,111 requests/s, p95
550.76 ms and 4.41% errors, while the direct Express arm had 15.29%
errors. Keep this result scoped to that exact benchmark.

Both edge nodes failing currently causes an ingress 502; automatic
direct-origin fallback is not implemented.

## 2.7 Existing experimental code that must not be confused with accepted production paths

Inspect, preserve and classify:

- `docker-compose.c1.yml` — isolated fixture, not the default P2
  topology.
- `docker-compose.p3-write-shards.yml` — previous Stage C fixture with a
  central coordinator and prepared transactions.
- `backend/src/api/sharded-checkout.js`
- `backend/src/api/shard-sessions.js`
- `backend/src/api/shard-audit.js`
- `database/sharding/`
- `tests/write-shard-checks.cjs`
- `tests/scale-faults.cjs`
- `tests/compare-write-scaling.cjs`
- `FLASHSALE_P3_WRITE_SCALING_GOAL.md`
- `FLASHSALE_SCALE_TO_1M_GOAL.md`

The generic Stage C prepared-transaction design must remain available as
historical comparison, but must not be silently reused or promoted as
the new candidate.

------------------------------------------------------------------------

# 3. Non-negotiable system invariants

Every implementation and experiment must preserve these requirements.

## 3.1 Checkout and inventory

1.  One logical checkout creates at most one confirmed order for a given
    idempotency key.
2.  Same-key/same-payload retries return the original outcome.
3.  Same-key/different-payload requests return a conflict.
4.  No negative stock.
5.  No overselling.
6.  No duplicate confirmed order.
7.  No partial multi-item confirmed order.
8.  All item prices and order totals are derived from authoritative
    server/database data, never trusted from the browser.
9.  Per-user product limits remain enforced.
10. A lost response after commit can be resolved safely with the
    original idempotency key.
11. Business outcomes such as `SOLD_OUT`, `SALE_CLOSED` and `USER_LIMIT`
    are measured separately from technical errors.
12. `202 PENDING`, a queue acceptance or a ticket is never counted as a
    committed order.

## 3.2 Session and identity

1.  The browser cannot choose an arbitrary buyer identity on every
    protected request.
2.  The server derives the authenticated demo buyer from a validated
    session.
3.  Backend 1 and Backend 2 use the same session store.
4.  Loss of one backend does not invalidate a valid Redis session.
5.  Redis session loss or unavailability must fail closed for protected
    operations; do not silently trust `user_id` from the request
    body/query.
6.  Session state is not authoritative order, payment or inventory
    state.
7.  The demo login is explicitly labelled as a local demonstration, not
    production-grade password authentication.

## 3.3 Database partitioning

1.  Every SKU has exactly one authoritative write owner at a time.
2.  No two shards may concurrently mutate the same SKU inventory.
3.  Ownership changes must be fenced by an epoch/version or an
    equivalently safe mechanism.
4.  Reservations, commits, aborts, retries and compensation are
    idempotent.
5.  No customer receives a confirmed-order acknowledgement until the
    complete business transaction is durably committed across every
    required inventory owner and the order receipt is recoverable.
6.  In-doubt operations must be recoverable and reconciled.
7.  A reservation must not be released by an unsafe blind TTL while a
    valid commit decision may exist.
8.  Cross-shard multi-item checkout must have a documented
    all-or-nothing terminal outcome. Temporary hidden reservations may
    exist during coordination, but no partial confirmed order may be
    visible.
9.  Do not use `PREPARE TRANSACTION` or the rejected generic Stage C 2PC
    protocol under a new name and call it a new architecture.
10. If no materially different and correct partition design can be
    justified, retain the single-primary baseline and document the
    candidate as rejected/not adopted.

## 3.4 DR and recovery

1.  Old primary fencing must prevent split-brain writes.
2.  A restored database must be initialized in a new, explicitly
    disposable volume for destructive tests.
3.  Backup manifests, checksums, system identifiers, WAL continuity and
    restore point must be verified.
4.  RTO is measured from confirmed outage (T0) to successful end-to-end
    checkout (T1), not merely container start.
5.  Time-based RPO is measured using actual transaction/receipt
    timestamps and recovery boundary, not inferred from backup interval
    alone.
6.  Missing acknowledged orders, uncertain commits, pending commands,
    duplicate keys and stock differences are separately counted.
7.  No missing acknowledgement may be hidden by reporting only a recent
    snapshot boundary.
8.  Local host-mounted backup/WAL storage does not protect against
    physical laptop/disk loss.

## 3.5 Evidence and reporting

1.  Preserve all historical measurements and raw logs.
2.  Every result must identify topology, fixture, workload, VUs,
    duration, mix, cart size, host policy and run ID.
3.  Never compare unmatched runs as if they were controlled experiments.
4.  Separate measured, inferred, proposed and blocked claims.
5.  Never fabricate screenshots or terminal output.
6.  Sanitize secrets, cookies, session tokens, passwords, user addresses
    and other sensitive data from logs/reports.
7.  Do not write the practicum DOCX reports during this Codex goal.
    Update technical Markdown only.

------------------------------------------------------------------------

# 4. Checkpoint sequence and dependencies

| Checkpoint | Main outcome                                                             | Depends on                        |
|------------|--------------------------------------------------------------------------|-----------------------------------|
| C0         | Verified baseline, path map, safety and reproducible test plan           | —                                 |
| C1         | Redis-backed demo session and backend failover continuity                | C0                                |
| C2         | Address/payment workflow audit and minimal end-to-end completion         | C1                                |
| C3         | Observability and repeatable performance profiling                       | C0                                |
| C4         | Improved single-primary checkout path, still the baseline                | C3                                |
| C5         | New product-owned write-partition candidate, or evidence-based rejection | C3, C4                            |
| C6         | Matched 1,000-VU acceptance and baseline/candidate comparison            | C1–C5                             |
| C7         | WAL/PITR, durable recovery, acknowledgement reconciliation and DR tests  | C0, C4; C5 if candidate is viable |
| C8         | Expanded CDN asset delivery and failure tests                            | C0                                |
| C9         | Revalidated one-million-user architecture and capacity model             | C3–C8                             |
| C10        | Complete P1–P5 regression, final adoption and evidence handoff           | C1–C9                             |

C3 and C8 may be developed independently after C0 if another checkpoint
is blocked. Do not violate the dependency of a test on a failed
correctness prerequisite.

------------------------------------------------------------------------

# 5. Checkpoint C0 — Baseline, documentation map and safe isolation

## Objective

Establish exactly what exists in the current Codex workspace, identify
the user's revised documentation folders, preserve the current
persistent deployment and create a reproducible baseline before changing
source.

## Required inspection

1.  Read this goal file completely.
2.  Inspect the current repository root and `git status`.
3.  Locate and read the revised technical Markdown files by filename in
    the user's `revisi` folders. At minimum locate:
    - `FLASHSALE_IMPLEMENTATION_v2.4.md`
    - `ARCHITECTURE_REVIEW_ADDENDUM_v2.4.md`
    - `C3_PERFORMANCE_AUTOSCALING_FINAL.md`
    - `C4_DISASTER_RECOVERY_FINAL.md`
    - `C5_REGRESSION_VERIFICATION.md`
    - `C6_FINAL_ACCEPTANCE.md`
    - `REMAINING_ISSUES.md`
    - `03_INVENTORY_PARTITIONING_DECISION.md`
    - `05_ONE_MILLION_USER_ARCHITECTURE.md`
    - `07_ADOPTION_DECISION.md`
    - `REVISION_README.md`
4.  Locate the revised P1/P3/P4/P5 DOCX files for reference only. Do not
    edit them.
5.  Inspect:
    - `docker-compose.yml`
    - `docker-compose.p3.yml`
    - `docker-compose.p4.yml`
    - `docker-compose.p5.yml`
    - `docker-compose.c1.yml`
    - `docker-compose.p3-write-shards.yml`
    - `backend/package.json`
    - `backend/src/api/server.js`
    - `backend/src/api/checkout.js`
    - `backend/src/config/db.js`
    - `backend/src/config/auth.js`
    - `backend/src/config/redis.js`
    - `backend/src/api/sharded-checkout.js`
    - `backend/src/api/shard-sessions.js`
    - `database/schema.sql`
    - `database/replica.sh`
    - `database/replication-init.sh`
    - `scripts/backup.sh`
    - `scripts/recover.sh`
    - `scripts/dr-ack-audit.cjs`
    - `scripts/scale-backends.cjs`
    - `nginx/lb.conf`
    - `nginx/assets-direct.conf`
    - `nginx/assets-cdn.conf`
    - `nginx/cdn.conf`
    - `nginx/edge-upstream.conf`
    - `frontend/index.html`
    - frontend checkout/state/screen files
    - current k6, unit, integration and browser tests.
6.  Inspect prior goal files and identify their already-tested/rejected
    ideas. Do not repeat unchanged experiments.
7.  Inspect existing Docker containers, networks, volumes, Compose
    project labels and backup directories **read-only**. Do not stop,
    recreate, prune or delete anything during C0.
8.  Inspect `.env`, `.env.local` and `.env.example` only as needed for
    variable names/validity. Never print their values. Do not copy
    secrets into logs or reports.
9.  Inspect the actual scripts in `package.json` and test commands; do
    not assume that `npm test` exists.
10. Run safe, non-destructive static/unit checks and a read-only health
    check against the existing deployment only if it is already running.
    Do not run a destructive checkout against persistent data.

## Baseline artifacts

Create a unique run directory such as:

``` text
results/engineering-cycle-20261121-<run-id>/
  C0.md
  baseline/
    repository-status.txt
    source-file-hashes.txt
    compose-config-validation.txt
    docker-resource-inventory-sanitized.json
    test-baseline.txt
    documentation-path-map.md
```

Do not include environment variable values, passwords, tokens or full
private user data.

## C0 exit gate

`PASS` when:

- the active source/topology is identified;
- revised documentation path map is recorded;
- the original/revised files are distinguished;
- existing historical evidence is mapped;
- safe test isolation is defined;
- no persistent resource was changed.

If the working tree differs materially from the supplied audit snapshot,
record the differences and base subsequent work on the current
workspace.

------------------------------------------------------------------------

# 6. Checkpoint C1 — Minimal Redis-backed demo session

## Objective

Implement shared server-side demo sessions so a buyer logged in through
Backend 1 remains recognized when the next request is routed to Backend
2.

This directly addresses the lecturer's
backend-failure/session-continuity question.

## Design constraints

1.  This is a demo identity/session workflow, not a production identity
    provider.
2.  Use only the existing seeded/demo users or synthetic test users
    created in disposable fixtures.
3.  Do not add real passwords, OAuth, external identity providers or
    unnecessary account-management scope.
4.  Use a dedicated session Redis connection/configuration. Do not reuse
    the queue/reservation Redis key space blindly.
5.  Prefer a dedicated Compose service such as `redis-session`; document
    the additional container and update the P2/P1 architecture
    accordingly.
6.  Reuse the existing `redis` npm package where appropriate; avoid
    adding another session framework unless justified.
7.  Use an opaque cryptographically random session token. Store only a
    hash of the token as the Redis key or otherwise ensure raw tokens
    are not persisted/logged.
8.  Use a namespaced key, explicit TTL and configurable
    `SESSION_REDIS_URL` / `SESSION_TTL_SECONDS`.
9.  Cookie requirements:
    - `HttpOnly`
    - `SameSite=Lax` or stricter if compatible
    - `Path=/`
    - `Max-Age` matching the configured TTL
    - `Secure` when served over HTTPS; local HTTP behavior must be
      explicit.
10. Regenerate session identifier at login. Logout deletes the
    server-side session and expires the cookie.
11. Redis failure must fail closed for protected buyer endpoints. Do not
    fall back to trusting `user_id` in JSON/query parameters.
12. `/api/live` should remain a process liveness check. Do not make a
    Redis outage look like a process crash. Report session-store
    readiness separately or expose a clear degraded dependency status.
13. Do not put order, payment or inventory state in Redis.
14. Do not introduce sticky sessions as a requirement. Both backends
    must use the same Redis service.

## Required endpoint behavior

Choose final paths consistent with the existing API, but provide
equivalent functionality to:

- `POST /api/session/demo-login` — accepts an allowed demo user
  identifier, validates the user against PostgreSQL, creates a Redis
  session and sets the cookie.
- `GET /api/session/me` — validates the cookie against Redis and returns
  the current demo buyer identity.
- `POST /api/session/logout` — deletes the Redis session and clears the
  cookie.
- Protected checkout and order-history endpoints — derive buyer identity
  from the validated session. If a legacy `user_id` field remains in the
  body for compatibility, it must match the authenticated identity or be
  ignored safely; it must never override the session identity.

Do not expose all user fields or sensitive details from the login
endpoint.

## Required implementation areas

Inspect and update as needed:

- `backend/src/config/auth.js`
- new `backend/src/config/session-store.js` or equivalently named
  isolated module
- `backend/src/api/server.js`
- `docker-compose.yml`
- backend health/readiness behavior
- frontend buyer/account state and checkout requests
- browser/API test helpers
- `.env.example` and documentation variable lists (never `.env` secret
  values)
- `backend/package.json` only if a real dependency change is required.

Add Redis health checks, bounded connection retry/timeouts and graceful
shutdown. A Redis restart may invalidate sessions; the documented
recovery behavior is to require demo login again, not to affect orders
or inventory.

## Required tests

1.  Demo login with valid seeded buyer.
2.  Invalid/nonexistent buyer rejected.
3.  Session cookie is HttpOnly and has expected attributes.
4.  Session `/me` succeeds on Backend 1.
5.  The same cookie succeeds on Backend 2.
6.  Stop Backend 1 in an isolated test project; route through Nginx and
    prove Backend 2 still recognizes the session.
7.  Logout invalidates the session on both backends.
8.  Expired session is rejected.
9.  Tampered/unknown cookie is rejected.
10. Redis unavailable: protected route returns a controlled
    503/appropriate failure and does not accept body/query identity.
11. Checkout request cannot impersonate another buyer by changing
    `user_id`.
12. Existing checkout idempotency and inventory tests still pass.
13. Browser refresh retains session while Redis is healthy.
14. No session token or cookie appears in logs/artifacts.

## C1 exit gate

`PASS` only when shared session continuity across both backends and
backend failure is demonstrated in an isolated Compose fixture, and
buyer identity is enforced server-side.

If Redis is unavailable and protected operations fail closed, that is
correct degraded behavior. Do not claim session continuity if only
stateless HMAC verification or frontend local storage is being used.

------------------------------------------------------------------------

# 7. Checkpoint C2 — Realistic buyer, address and simulated payment workflow

## Objective

Align the actual application flow with the lecturer's expected
e-commerce process without replacing the existing visual design or
weakening the atomic checkout contract.

Expected user journey:

1.  Open storefront and browse products.
2.  Open product details.
3.  Add one or more products to cart.
4.  Proceed to checkout as the selected demo buyer.
5.  Select or confirm a delivery address.
6.  Review the cart and server-derived total.
7.  Select a simulated payment method.
8.  Enter/confirm only safe simulated transfer/payment details where
    applicable.
9.  Submit the checkout/payment simulation.
10. See the final order receipt and order history.

## First task: audit before implementation

The current frontend already has checkout/payment UI and e2e tests refer
to a “Simulasikan Pembayaran Berhasil” action. Do not assume the entire
flow is missing.

Trace the actual browser interaction, API requests, database writes and
order status. Record which steps are already functional and which are
only local UI state.

The current schema uses `users.default_address`,
`orders.delivery_address`, `orders.payment_method`,
`orders.total_amount` and a `CONFIRMED`-only status constraint. The
current backend checkout stores a default address and payment method.
Any extension must be additive and migration-safe.

## Address behavior

If address selection is not fully persisted:

- add a minimal user-address model/table or a clearly justified
  equivalent;
- backfill seeded demo users from `users.default_address` in an
  idempotent migration;
- allow a demo buyer to choose only an address belonging to their
  authenticated session;
- snapshot the selected address into the order at checkout so later
  address edits do not rewrite old orders;
- keep server-side validation and transaction consistency.

Do not trust an arbitrary address string sent by the browser without
validating ownership.

## Payment simulation behavior

If payment details are only frontend state, implement the smallest
server-persisted simulation that meets the lecturer's demonstration
requirement.

- No real payment gateway.
- No real card PAN, CVV, bank credentials or financial secrets.
- Use safe synthetic bank/provider/reference values.
- Amount must be calculated by the server from authoritative order data.
- The simulation must be idempotent and associated with the
  order/idempotency key.
- Clearly label all payment output as simulated.
- Do not silently change order status semantics. If adding a payment
  state machine, document the states and transitions first and prove
  that stock/order invariants remain correct.
- Prefer a single well-defined transaction boundary for
  order/stock/payment-intent data where appropriate. If payment
  confirmation is a second operation, make it idempotent and ensure
  retries cannot duplicate payment records or stock deductions.
- Preserve the existing payment methods unless tests or lecturer
  requirements justify a change.

## Required tests

- Full browser journey at 320, 390 and 834 px viewports using the
  existing browser test harness.
- Buyer cannot select another user's address.
- Order preserves address snapshot.
- Server-derived totals cannot be manipulated by the client.
- Payment simulation amount matches the order total.
- Duplicate payment simulation does not duplicate state.
- Payment failure/pending/expiry behavior, if implemented, does not
  leave stock permanently held.
- Checkout remains all-or-nothing and idempotent.
- Order history is visible only to the authenticated buyer.
- Existing visual layout, product imagery, cart and invoice remain
  usable.

## C2 exit gate

`PASS` when the complete lecturer-demonstrable buyer flow is backed by
real API/database behavior, not merely a frontend-only button, and all
checkout invariants remain valid.

If the current implementation already satisfies a sub-requirement,
preserve it and record evidence rather than rewriting it.

------------------------------------------------------------------------

# 8. Checkpoint C3 — Performance instrumentation and root-cause profiling

## Objective

Before optimizing further, make the performance bottlenecks observable
enough to distinguish application pool waiting, PostgreSQL row-lock
contention, network refusal, Nginx limits, load-generator saturation and
Docker host saturation.

## Instrumentation requirements

Reuse and improve existing diagnostic capabilities such as:

- `CHECKOUT_DIAGNOSTICS`
- `CHECKOUT_PROFILE`
- current writer-pool counters
- PostgreSQL monitoring queries
- k6 summaries and event logs
- Nginx effective configuration and connection counters.

Capture at suitable intervals, without generating so much telemetry that
monitoring itself distorts the test:

### Application/backend

- backend identity and replica count;
- request count and response class;
- checkout phase durations;
- writer pool total/idle/waiting counts;
- pool-acquisition wait and timeout count;
- transaction duration;
- idempotency lock wait;
- product row-lock wait;
- commit duration;
- SOLD_OUT, USER_LIMIT and SALE_CLOSED business outcomes;
- 429, 202, 5xx and transport outcomes separately.

Do not log buyer names, session cookies, tokens, addresses or full
payment references.

### PostgreSQL

- active/idle connections;
- connection waiters;
- `pg_stat_activity` wait events;
- lock waiters and lock duration;
- transaction age;
- query plans for checkout statements using synthetic fixture data;
- CPU, memory, disk I/O and WAL generation;
- replication send/write/flush/replay lag;
- checkpoint and autovacuum behavior where relevant.

### Nginx and network

- active/accepted/handled connections;
- reading/writing/waiting connections;
- upstream response time and status;
- connection refusal/reset/timeout classification;
- effective worker and connection configuration;
- listener backlog/drop counters where available.

### Host and load generator

- Windows host CPU/memory;
- Docker Desktop VM CPU/memory;
- per-container CPU/memory;
- disk free space and I/O;
- k6 CPU/memory, dropped iterations and connection errors;
- whether the load generator is saturating before the application.

The previous C3 record found k6 refused TCP connections whose underlying
source was not conclusively localized. Do not claim that this has been
solved until the new instrumentation isolates it.

## Profiling experiments

Use disposable fixtures with synthetic data. Run short diagnostic tests
first:

- direct backend versus Nginx ingress;
- one backend versus two backends;
- fixed versus automatic backend count;
- five versus ten writer connections only as a matched diagnostic
  candidate;
- catalog-only versus checkout-only;
- distributed-SKU versus hot-SKU carts.

Keep each test's topology and resource limits explicit.

## C3 exit gate

`PASS` when the project can produce one coherent run bundle correlating
k6, backend, PostgreSQL, Nginx and host diagnostics, with no secrets and
a reproducible test command.

C3 does not pass merely because a metrics endpoint exists.

------------------------------------------------------------------------

# 9. Checkpoint C4 — Improve the single-primary checkout baseline

## Objective

Improve the existing synchronous checkout path using measured evidence
before deciding that distributed writes are necessary.

The single-primary deployment remains the control group throughout this
checkpoint and the next.

## Required investigation

1.  Read the exact current checkout SQL and transaction boundaries.
2.  Identify every database round trip in a new checkout and in same-key
    replay.
3.  Inspect `EXPLAIN (ANALYZE, BUFFERS)` for relevant reads/queries
    using fixture data.
4.  Verify index coverage for:
    - product ID/inventory locks;
    - order idempotency key;
    - user order history;
    - order item lookups;
    - user-product quota checks.
5.  Measure how long transactions hold product row locks.
6.  Determine whether the advisory idempotency lock or inventory row
    lock is the dominant wait.
7.  Inspect whether the per-user quota query becomes expensive as order
    history grows.
8.  Inspect whether pool wait time is caused by too few connections,
    long transactions, lock contention or all three.
9.  Review the effect of multiple backends on the total connection
    budget.
10. Confirm that the 1,000-VU TCP refusals are not being mislabelled as
    database pool timeouts.

## Candidate improvements to evaluate

Only implement changes supported by the profile:

- atomic conditional stock update patterns;
- reducing database round trips;
- preserving deterministic product lock order;
- shortening transaction duration;
- efficient user quota aggregation/indexing;
- prepared/static SQL where it helps;
- better pool acquisition timeout/backpressure;
- controlled pool sizing;
- PgBouncer only if connection management is a measured bottleneck and
  its transaction/pooling semantics are compatible;
- database-aware autoscaling safeguards based on actual wait/lock
  pressure.

Do not:

- simply increase pool size without a matched test;
- add more backends as the only fix;
- route checkout to a read replica;
- weaken row locks or idempotency;
- adopt the old optional SQL flag without repeatable evidence;
- reintroduce the rejected PostgreSQL-backed queue as the default.

## Matched comparison

For each candidate, compare against the same single-primary baseline
using:

- same image/source hash;
- same database seed and stock;
- same cart distribution;
- same VUs and duration;
- same request mix;
- same host/Docker resource caps;
- same warm-up and measurement window.

Run repeated trials when the laptop permits. Record median and range; do
not cherry-pick the best run.

## C4 exit gate

`PASS` when the best single-primary candidate is reproducible, correct
and better than its matched baseline without unacceptable latency/error
regression.

If no candidate passes, retain the original checkout path and record the
failed attempts. This does not block the partitioning experiment.

------------------------------------------------------------------------

# 10. Checkpoint C5 — New product-owned PostgreSQL write-partition experiment

## Objective

Investigate whether independent PostgreSQL writers can increase write
capacity by owning disjoint product/SKU partitions, without repeating
the rejected generic Stage C coordinator/2PC design.

This is an **experimental isolated topology**, not an automatic
replacement of the default deployment.

## Mandatory design review before implementation

Create an ADR/design note first. Compare at least:

- current single-primary baseline;
- rejected Stage C generic central coordinator + prepared transactions;
- new product-owned partition candidate.

The new design must be materially different. If the proposal still
depends on `PREPARE TRANSACTION` and a central decision coordinator in
the same way as Stage C, reject it before implementation.

## Candidate design constraints

A candidate may use a durable reservation/decision/compensation state
machine, but Codex must prove the design is coherent before implementing
it.

Minimum design contract:

1.  A stable product-owner map assigns each SKU to exactly one writable
    shard.
2.  A single SKU is never mutated by two writers.
3.  Ownership changes require an epoch/fencing mechanism.
4.  Each shard stores durable, idempotent reservation state.
5.  A checkout spanning multiple owners first obtains all required
    reservations.
6.  A durable decision record identifies COMMIT or ABORT for the
    idempotency key.
7.  No partial confirmed order is exposed.
8.  A confirmed order is acknowledged only after all required shard
    state and the canonical order receipt are durable and recoverable.
9.  On ABORT, successful reservations are compensated/released
    idempotently.
10. A recovery worker resolves in-doubt reservations/decisions after
    process or shard failure.
11. A reservation is not blindly expired while a valid COMMIT decision
    may exist.
12. Same-key retries return the same terminal outcome.
13. The design must not create an unbounded central coordinator
    bottleneck. Consider deterministic partitioning of the decision/home
    record by idempotency key or another distributed ownership approach,
    but prove how duplicate keys, order visibility and recovery work.
14. The design must explicitly state the semantics of temporary
    reservations versus a confirmed all-or-nothing order.
15. Any cross-shard order-history read model must not become an
    unmeasured global write bottleneck.

A saga/reservation design provides a business-level all-or-nothing
terminal outcome with temporary hidden reservations and
recovery/compensation. Do not describe it as a single ACID transaction
across independent PostgreSQL servers.

## Existing code to preserve as historical comparison

- `docker-compose.p3-write-shards.yml`
- `backend/src/api/sharded-checkout.js`
- `backend/src/api/shard-sessions.js`
- `backend/src/api/shard-audit.js`
- `database/sharding/`
- existing Stage C fault and benchmark scripts.

Do not overwrite these files to disguise the rejected Stage C result.
Implement the new candidate behind a distinct mode/overlay/schema
namespace, for example `SHARDING_MODE=reservation` and a new Compose
overlay. The exact name may differ if documented.

## Required fault-injection matrix

Use a disposable project with synthetic fixture identity and uniquely
named volumes. Inject failure:

1.  before any reservation;
2.  after first shard reservation;
3.  after all reservations but before the durable decision;
4.  immediately after durable COMMIT decision;
5.  after first shard finalization;
6.  after all shard finalization but before HTTP response;
7.  during compensation;
8.  while recovery worker is stopped;
9.  while one inventory shard is unavailable;
10. during retry with the same key;
11. with the same key and a different payload;
12. with stale owner epoch/fencing data;
13. with two carts competing for the final stock unit;
14. with a multi-item cart where one item is sold out;
15. with hot-SKU and distributed-SKU workloads.

After every failure, audit:

- stock never negative;
- stock conservation;
- exactly one terminal outcome per idempotency key;
- no duplicate confirmed order;
- no partial confirmed order;
- no permanent reservation leak;
- no unresolved decision after recovery deadline;
- all confirmed order lines match the canonical cart;
- no stale owner can write.

## Benchmark comparison

Compare the candidate to the optimized single-primary baseline:

- 100, 500 and 1,000 VUs at minimum;
- historical 10:90 catalog/checkout mix;
- two-product carts;
- same-shard and cross-shard carts;
- hot-SKU and distributed-SKU traffic;
- 60-second measured period;
- repeated matched runs where resources permit.

Report:

- committed orders/s, not reservation attempts/s;
- p50/p95/p99;
- technical errors;
- business rejections;
- pending/in-doubt operations;
- compensation count and time;
- queue/reservation dwell if applicable;
- database CPU/memory/IO/WAL/locks;
- host saturation;
- full post-load integrity audit.

## C5 adoption gate

Adopt the candidate only if all are true:

- it is materially different from the rejected Stage C design;
- every fault test reaches a correct terminal state;
- there are zero stock/order invariant violations;
- there are no unresolved in-doubt operations after the recovery window;
- same-key replay is correct;
- 1,000-VU performance improves materially over the optimized
  single-primary baseline;
- technical errors meet the 5% target in the required workload;
- recovery and DR behavior are at least as defensible as the baseline;
- the additional operational complexity is justified.

If any correctness gate fails, reject the candidate. If it is correct
but slower or not repeatably better, do not adopt it. Keep it isolated
and record `REJECTED` or `NOT ADOPTED`. Continue with the single-primary
baseline.

------------------------------------------------------------------------

# 11. Checkpoint C6 — 1,000-VU performance acceptance

## Objective

Establish a repeatable, meaningful 1,000-VU result for the best correct
implementation. The system must complete real orders; it must not appear
healthy merely by returning 429 or 202.

## Workload tiers

Run:

- 100 VUs
- 250 VUs
- 500 VUs
- 750 VUs
- 1,000 VUs

Historical comparison workload:

- 60-second measured period;
- 10% catalog/read and 90% checkout;
- two-product carts;
- seeded synthetic buyers;
- deterministic stock reset between runs.

Also run:

- browsing-heavy 90:10 catalog/checkout;
- mixed 40:60 catalog/checkout;
- hot-SKU checkout;
- distributed-SKU checkout;
- realistic authenticated session requests after C1.

Use a warm-up period distinct from the measurement period. Record exact
script and fixture hashes. Run at least two matched repeats where laptop
capacity permits; prefer three. If host saturation makes repeat testing
unsafe, stop and record the limit.

## Required metric separation

Report separately:

- logical requests/s;
- catalog requests/s;
- checkout attempts/s;
- accepted commands/s if an admission layer exists;
- HTTP 201 new committed orders;
- HTTP 200 idempotent replays;
- HTTP 202 pending commands;
- HTTP 429 admission rejections;
- business outcomes (`SOLD_OUT`, `USER_LIMIT`, `SALE_CLOSED`);
- unexpected HTTP 5xx;
- transport refusals/timeouts;
- p50/p95/p99 latency;
- committed orders/s;
- oldest pending/reservation age;
- queue depth and drain time;
- post-run stock/order audit.

Do not count 202, 429 or a reservation as a successful committed order.

## Required internal acceptance gates

For the primary 1,000-VU historical workload:

1.  Technical error rate below 5%.
2.  429 reported separately and not hidden inside a success rate.
3.  No artificial admission policy that makes committed throughput
    collapse.
4.  Actual committed orders/s reported.
5.  No negative inventory or stock-conservation mismatch.
6.  No duplicate confirmed order.
7.  Multi-item checkout all-or-nothing.
8.  Idempotent retry after lost response.
9.  No unresolved reservation/command after the defined recovery/drain
    window.
10. Queue/reservation wait, if present, must be bounded and measured;
    retain the previously proposed five-second queue-wait objective only
    if an actual queue is adopted.
11. k6 and Docker host saturation measured and reported.

The 5% threshold is an internal engineering gate, not a claim that the
lecturer specified that exact percentage.

A 1,000-VU pass on one laptop does not establish million-user capacity.
It demonstrates only the specified local workload under the measured
host limits.

## C6 exit gate

`PASS` only when the best correct deployment passes the 1,000-VU
error/integrity gates in repeated matched runs. Otherwise mark `PARTIAL`
and state the highest tier that passed.

------------------------------------------------------------------------

# 12. Checkpoint C7 — WAL archiving, PITR and acknowledged-order recovery

## Objective

Improve P4 recovery beyond periodic logical dumps and demonstrate that
acknowledged transactions can be recovered or explicitly reconciled.

## Current limitations to fix

- `scripts/backup.sh` currently creates periodic custom-format
  `pg_dump`, SHA-256 and metadata.
- Compose currently defaults the logical backup cadence to 15 seconds.
- Continuous WAL archiving is not configured.
- PITR is not configured.
- The latest dump-restore tests recovered within RTO but missed
  acknowledged orders.
- The existing acknowledgement ledger does not contain a complete
  canonical address snapshot and no full reconciliation was run.
- Backup/WAL storage remains on the same physical host.

Keep the logical dump as a backup layer unless evidence justifies
removing it. Add physical base backup and WAL archive capability.

## Required design

1.  Configure PostgreSQL WAL archiving in the isolated P4 topology.
2.  Use a dedicated host-mounted archive path distinct from PostgreSQL
    data volumes.
3.  Ensure archive writes are atomic, idempotent and verifiable.
4.  Record system identifier, timeline, base-backup ID, start/end time,
    start/end LSN, archive segment names and checksums.
5.  Use `pg_basebackup` or an equivalent PostgreSQL-supported physical
    base-backup procedure.
6.  Verify the base backup with `pg_verifybackup` where supported by the
    selected PostgreSQL image.
7.  Verify WAL continuity from the base backup to the target recovery
    point.
8.  Configure `restore_command`, recovery signal and a controlled PITR
    target.
9.  Preserve timeline history and do not silently restore to an
    unrelated timeline.
10. Keep backup retention and disk-usage controls explicit. Never delete
    the last known-good base backup or required WAL segments.
11. Test restore into a fresh disposable volume.
12. Maintain the current logical dump/checksum/manifest as an additional
    recovery option.

## Replication durability experiment

Evaluate asynchronous versus synchronous replication.

The current standby is identified as `r1` through the replica
application name. Test whether synchronous replication using an explicit
`synchronous_standby_names` configuration and an appropriate
`synchronous_commit` policy can protect acknowledged writes from
primary-container loss.

Measure:

- checkout latency and throughput;
- behavior when R1 is healthy;
- behavior when R1 is unavailable;
- behavior during network interruption;
- promotion safety;
- old-primary fencing;
- acknowledged-order recovery.

Do not enable synchronous replication in the persistent/default
deployment until the candidate has been measured and its
standby-loss/write-availability policy is documented. Do not silently
fail open to asynchronous writes while claiming the same RPO guarantee.

## Acknowledgement ledger and reconciliation

Create an independent, append-only test receipt ledger outside the
disposable PostgreSQL primary volume. For synthetic test data, retain
enough canonical information to verify/reconstruct the exact
acknowledged order:

- idempotency key;
- order ID when returned;
- acknowledgement timestamp;
- buyer ID;
- product IDs and quantities;
- unit prices and total;
- delivery-address snapshot or deterministic synthetic address identity;
- payment method and simulated payment state;
- request hash.

Flush the ledger durably before treating the test record as complete. Do
not log real user addresses or secrets.

Distinguish:

1.  HTTP 201/confirmed order acknowledgement;
2.  HTTP 200 idempotent replay;
3.  HTTP 202 pending/admitted command;
4.  a DB commit where the client response was lost/unknown;
5.  business rejection.

After restore:

- compare every acknowledged receipt with the recovered DB;
- detect missing, mismatched and duplicate records;
- reconcile only using the exact original idempotency key and canonical
  payload;
- replay in deterministic order when safe;
- never silently create a different order or change its price/address;
- if inventory cannot be reconciled without violating stock invariants,
  quarantine the case and report it rather than overselling;
- report every missing or unverified acknowledgement.

An independent test ledger on the same laptop protects against a
database-container/volume-level test failure only to the extent that the
host-mounted file survives. It does not protect against total host/disk
loss.

## Required DR scenarios

### DR-T01 — Primary failure and standby promotion

- Use an isolated disposable project.
- Start a checkout workload.
- Record acknowledged orders in the independent ledger.
- Confirm T0 using the agreed consecutive outage probes.
- Fence/stop the old primary.
- Verify standby received/flushed/replayed WAL state.
- Promote standby.
- Reconnect backends and routing.
- Verify a new end-to-end checkout (T1).
- Reconcile every acknowledged receipt.
- Rebuild/reseed a replacement standby from the promoted writer.
- Audit stock and order invariants.

### DR-T02 — Mandatory forced-primary-deletion and backup/WAL restore

- Start the specified checkout workload.
- Force-remove only the identified disposable primary container.
- Retain its disposable volume until evidence collection is complete.
- Restore from a verified base backup plus WAL to a new disposable
  volume.
- Recover to the explicitly selected target.
- Reconnect backend and routing.
- Verify new checkout (T1).
- Reconcile every acknowledged order and uncertain request.
- Audit stock, duplicate keys, order lines and inventory conservation.

### DR-T03 — Primary and standby unavailable

- Stop/remove both identified disposable database containers.
- Preserve the host-mounted base backup and WAL archive.
- Restore into a new disposable volume.
- Rebuild the database service and backend connectivity.
- Verify checkout and all business invariants.
- State clearly that this is a container/volume failure simulation on
  one host, not a physical-site disaster test.

### Additional component failures

Test backend loss, Nginx ingress loss and Redis session loss separately.
Confirm that session loss requires re-login if necessary but does not
corrupt committed orders or inventory.

## RTO/RPO calculation

- T0: first confirmed application outage under the predefined probe
  rule.
- T1: first successful end-to-end checkout returning a valid receipt and
  passing the immediate integrity check.
- RTO = T1 − T0.
- Time-based RPO: use transaction/receipt timestamps, last contiguous
  recovered transaction and failure timestamp. State the exact recovery
  boundary and any uncertainty.
- Also report missing acknowledged orders and missing accepted pending
  commands as separate business-impact metrics.

## C7 exit gate

`PASS` only when:

- WAL/base backup is verified;
- PITR restore works into a new volume;
- DR-T01 and DR-T02 run in isolated fixtures;
- old-primary fencing is demonstrated;
- RTO ≤300 seconds;
- time-based RPO ≤60 seconds;
- acknowledged-order reconciliation has no unexplained
  missing/mismatched records;
- no stock/order invariants are violated.

If a target fails, report `PARTIAL`/`FAIL`; do not change the target to
fit the result.

------------------------------------------------------------------------

# 13. Checkpoint C8 — CDN expansion and failure behavior

## Objective

Complete P5 static asset delivery and ensure the architecture reflects
the actual data path.

## Initial audit

Verify which files currently travel through:

- Nginx ingress static directory;
- Express `/assets/` routes;
- MinIO origin;
- CDN edge 1;
- CDN edge 2.

The current route covers `/assets/`. CSS and JavaScript currently remain
on ingress static paths.

## Required implementation

If the audit confirms the gap:

1.  Extend the asset manifest to include CSS, JavaScript and any
    required fonts.
2.  Use versioned/fingerprinted asset names or another safe
    cache-invalidation strategy.
3.  Update HTML references to the CDN-served asset paths.
4.  Upload the complete manifest to MinIO.
5.  Ensure correct MIME types.
6.  Use long-lived immutable caching only for versioned assets.
7.  Keep HTML and API responses out of long-lived CDN caching.
8.  Preserve a safe rollback/direct-origin path.
9.  Ensure assets do not require an unexpected browser port or manual
    port change.
10. Keep MinIO credentials private and do not publish its admin port.

## Failure tests

- Cold MISS then warm HIT.
- EXPIRED refresh.
- Cache eviction when capacity is reached.
- Origin temporarily unavailable with a warm cache.
- Edge 1 unavailable.
- Edge 2 unavailable.
- Both edges unavailable.
- Origin restoration and cache refresh.
- Stale asset prevention after a new frontend release.
- SHA-256 verification of every required asset.

Evaluate direct-origin fallback when both edges fail. Implement it only
if routing can be configured without creating a loop or exposing MinIO
publicly. If not implemented, document the precise 502/degraded
behavior.

## Benchmark

Compare direct Express/ingress asset delivery with CDN delivery under
the same VUs, asset list, warm-up, duration and host constraints. Report
request rate, p95/p99, errors, cache HIT/MISS/EXPIRED, bytes served and
origin request reduction.

## C8 exit gate

`PASS` when every required static asset is served through the intended
CDN route, cache/failure behavior is verified and the direct/CDN
comparison is reproducible.

------------------------------------------------------------------------

# 14. Checkpoint C9 — Revalidate the one-million-user architecture

## Objective

Produce a credible design and sensitivity model for both:

- one million total visitors over a flash-sale event;
- one million simultaneous active users.

Do not claim that the local laptop has tested either scenario.

## Keep the scenarios separate

### Objective A — one million total visitors

Illustrative base assumptions from the prior model:

- one-hour event;
- 1,000,000 unique visitors;
- 10% peak active fraction;
- 0.5 logical requests per active user per second;
- 10% checkout attempts.

The prior arithmetic estimated:

- approximately 278 mean visitor arrivals per second;
- 100,000 peak active users;
- 50,000 peak logical requests per second;
- 5,000 new checkout attempts per second.

### Objective B — one million simultaneous active users

Illustrative base assumptions:

- 1,000,000 simultaneous active users;
- 0.5 logical requests/user/second;
- 10% checkout traffic;
- additional retry and polling traffic.

The prior arithmetic estimated:

- 500,000 logical requests/second;
- 50,000 new checkout attempts/second;
- approximately 630,000 requests/second including the stated
  retry/polling assumptions.

Recalculate all arithmetic and expose every assumption. Do not silently
reuse the numbers if an assumption changes.

## Capacity sensitivity

The previous model used assumed unit capacities:

- 250 whole-command equivalents/second per database partition;
- 25 commands/second per worker lane;
- 2,000 commands/second per queue partition;
- 65% target utilization.

These are unmeasured inputs. The prior derived counts of 308 database
partitions, 3,077 worker lanes and 39 queue partitions are sensitivity
calculations only. They are not recommended production sizing.

Create low/base/high sensitivity cases. Clearly label each input:

- measured locally;
- assumed;
- derived mathematically;
- proposed for future multi-host validation.

Do not invent regional throughput, partition capacity, cache-hit ratio,
network bandwidth or failover performance.

## Architecture content

The future multi-host design should explain:

- regional ingress and edge/CDN;
- stateless API services;
- shared session or signed identity;
- distributed admission/rate limiting;
- durable queue only if independently justified;
- bounded checkout workers;
- product-aware inventory ownership;
- one writer per disjoint inventory partition;
- read/write separation;
- catalog caching;
- order/decision/receipt storage;
- per-partition replication and failover;
- backup/WAL/PITR;
- reconciliation and idempotent replay;
- observability and capacity management;
- failure domains and recovery boundaries.

For every component, state:

- responsibility;
- data owned;
- scaling dimension;
- bottleneck/failure mode;
- consistency/durability requirement;
- recovery procedure;
- whether implemented locally, tested locally, modeled or future
  proposal.

Do not present one global primary with unlimited read replicas as a
complete one-million-user write architecture. Do not present the
rejected generic Stage C 2PC design as accepted.

## C9 exit gate

`PASS` when the two visitor scenarios are mathematically consistent,
assumptions are traceable, the design explains write ownership and
recovery, and local implementation is clearly separated from future
multi-host proposals.

------------------------------------------------------------------------

# 15. Checkpoint C10 — Complete P1–P5 regression and final adoption decision

## Objective

Verify that performance, sessions, business flow, DR and CDN changes
have not broken the original practicum deliverables.

## Required regression

### P1

- product catalog/detail;
- cart;
- multi-item checkout;
- delivery-address selection/snapshot;
- demo session login/logout;
- session continuity;
- simulated payment;
- order history;
- idempotency;
- stock invariants.

### P2

- Compose configuration validation;
- core containers and service communication;
- persistent database volumes;
- Nginx routing;
- backend readiness/liveness;
- PostgreSQL primary/standby;
- Redis session service;
- explicit topology/overlay documentation.

### P3

- fixed and automatic backend tests;
- scaling controller policy;
- reader routing and lag withdrawal;
- workload matrix;
- 1,000-VU acceptance;
- database partition comparison if candidate exists;
- post-load inventory/order audits.

### P4

- backup automation;
- checksum/manifest validation;
- base backup and WAL archive;
- PITR;
- T01/T02/T03;
- RTO/RPO;
- acknowledged-order reconciliation;
- stock/order integrity.

### P5

- MinIO;
- two CDN edges;
- image/branding/banner/CSS/JS delivery;
- cache states;
- origin and edge failures;
- asset hash verification;
- direct/CDN benchmark.

### General

- full unit suite;
- integration suite;
- browser/e2e suite;
- Compose config validation;
- no accidental secret exposure;
- no changes to unrelated repositories;
- persistent data fingerprints unchanged unless an explicitly approved
  migration was performed;
- no disposable resources remain after tests.

## Final adoption decision

For every candidate, record one of:

- `ADOPTED`
- `RETAINED AS BASELINE`
- `NOT ADOPTED`
- `REJECTED`
- `BLOCKED`
- `DEFERRED`

The final report must answer:

1.  Which checkout implementation is the best correct measured result?
2.  Did it pass the 1,000-VU technical-error gate?
3.  What was the highest passing VU tier?
4.  Did product-owned partitioning outperform the optimized
    single-primary baseline?
5.  Did Redis session continuity survive backend failure?
6.  Did address/payment flow become end-to-end and server-persisted?
7.  Did PITR recover acknowledged transactions?
8.  What were actual RTO and time-based RPO?
9.  Did CDN cover all intended static assets?
10. What remains only a million-user design proposal?

------------------------------------------------------------------------

# 16. Test isolation, Docker safety and data protection

These rules apply to every checkpoint.

## 16.1 Persistent deployment is protected

Never:

- run destructive DR injection against the user's persistent database;
- delete or recreate persistent database volumes;
- delete MinIO origin/cache volumes;
- delete the user's backup folder;
- run `docker system prune`;
- run `docker volume prune`;
- use broad `rm -rf`;
- drop a database without verified disposable fixture identity;
- run `docker compose down -v` against the persistent main Compose
  project;
- overwrite `.env` or `.env.local`;
- print passwords, cookies, tokens or connection strings.

## 16.2 Disposable project requirements

For every destructive/load/DR/partition fixture:

1.  Generate a unique Compose project name for this run.
2.  Use synthetic credentials and synthetic data.
3.  Use uniquely named volumes and networks through the Compose project
    prefix.
4.  Use loopback-only host port mappings.
5.  Record the project name and fixture ID.
6.  Inspect Docker labels and verify `com.docker.compose.project` and
    service labels before fault injection.
7.  Verify the target container ID belongs to that exact disposable
    project.
8.  Verify a known-good backup exists before destructive restore tests.
9.  Keep the disposable project isolated from the persistent project's
    networks/volumes.
10. After evidence collection, remove only resources whose labels match
    the exact disposable project.
11. Verify zero remaining containers, volumes and networks for that
    project.
12. If ownership cannot be proven, do not delete or inject failure; mark
    the test `BLOCKED`.

A scoped `docker compose down -v` is allowed only for a verified
disposable project created by this run. It is never allowed for the main
persistent project.

## 16.3 Resource limits

The user's laptop and Docker Desktop share finite CPU, RAM and disk. Do
not run multiple 1,000-VU tests concurrently. Run tiers progressively.
Stop safely if host memory, disk or responsiveness approaches an unsafe
limit. Record the limit rather than fabricating a pass.

------------------------------------------------------------------------

# 17. Documentation and evidence output contract

The user has intentionally retained original documents and placed
revised documents in separate `revisi` subfolders. Continue that
convention.

## 17.1 Codex must update technical Markdown only

Use or create the following locations, resolving actual folder names
during C0:

``` text
docs/
  revisi/
    FLASHSALE_IMPLEMENTATION_v2.4.md
    ARCHITECTURE_REVIEW_ADDENDUM_v2.4.md
  implementation-review/
    revisi/
      C3_PERFORMANCE_AUTOSCALING_FINAL.md
      C4_DISASTER_RECOVERY_FINAL.md
      C5_REGRESSION_VERIFICATION.md
      C6_FINAL_ACCEPTANCE.md
      REMAINING_ISSUES.md
      CHANGE_SUMMARY.md
      LECTURER_DEMO_CHECKLIST.md
  scale-optimization/
    revisi/
      03_INVENTORY_PARTITIONING_DECISION.md
      05_ONE_MILLION_USER_ARCHITECTURE.md
      07_ADOPTION_DECISION.md
  diagrams/
    revisi/
      current-topology.drawio
      candidate-write-partitioning.drawio
      recovery-flow.drawio
      cdn-flow.drawio
  reports/
    revisi/
      [Existing revised DOCX files — reference only; DO NOT EDIT in this goal]
```

If the user's actual paths differ, use the existing path convention and
record the resolved map. Do not create duplicate `revisi/revisi`
nesting.

## 17.2 Engineering-cycle evidence

Create one unique result directory:

``` text
results/engineering-cycle-20261121-<run-id>/
  C0.md
  C1.md
  C2.md
  C3.md
  C4.md
  C5.md
  C6.md
  C7.md
  C8.md
  C9.md
  C10.md
  FINAL_ACCEPTANCE.md
  commands/
  metrics/
  diagnostics/
  integrity/
  dr/
  cdn/
  screenshots/
```

Only create evidence folders/files that are actually used. Never add
fabricated screenshots. Keep raw benchmark data in the existing results
convention if that is already established; do not duplicate huge files
without reason.

## 17.3 Required content in each checkpoint report

Every `C<n>.md` must include:

- checkpoint objective;
- source files inspected;
- files changed;
- design decision and rationale;
- exact commands executed;
- test names and counts;
- measured outputs;
- PASS/PARTIAL/FAIL/BLOCKED status;
- data/fixture isolation proof;
- known deviations;
- evidence file paths;
- remaining issues;
- next checkpoint dependencies.

## 17.4 Required final acceptance report

`FINAL_ACCEPTANCE.md` must include:

- a C0–C10 status table;
- P1–P5 status table;
- before/after matched benchmark table;
- single-primary versus partition candidate comparison;
- session failover evidence;
- checkout correctness results;
- DR-T01/T02/T03 RTO/RPO and acknowledgement reconciliation;
- CDN asset coverage and benchmark;
- million-user assumptions and limitations;
- adopted/rejected decisions;
- unresolved issues;
- exact manual commands for tests that could not run;
- sanitized local diff summary;
- confirmation that no commit/push occurred;
- confirmation that persistent volumes/backups were preserved;
- confirmation that disposable test resources were removed or a precise
  reason why not.

## 17.5 Do not update DOCX reports yet

The P1/P3/P4/P5 revised DOCX files remain the current academic-document
revision. Codex must not edit them during implementation.

After the user uploads the post-implementation project ZIP, ChatGPT
will:

1.  audit the actual changed source and test results;
2.  inspect Codex's updated Markdown evidence;
3.  revise the DOCX practicum reports;
4.  synchronize the architecture documents and diagrams;
5.  preserve old reports and historical measurements.

------------------------------------------------------------------------

# 18. Definition of done

The engineering cycle is complete only when Codex has attempted every
safe checkpoint C0–C10 and produced a truthful final status.

A checkpoint can be `PARTIAL`, `FAIL`, `BLOCKED`, `REJECTED` or
`NOT ADOPTED`; the overall project must not be called fully accepted if
a material acceptance gate remains unmet.

The desired outcomes are:

1.  Shared Redis-backed demo session continuity across backend replicas.
2.  A complete, demonstrable and server-persisted buyer checkout flow.
3.  A measured explanation of the current bottlenecks.
4.  An improved single-primary checkout baseline.
5.  A materially different product-owned write-partition candidate
    tested against that baseline, or an evidence-based rejection.
6.  A reliable 1,000-VU local result if the laptop can support it.
7.  WAL archiving and PITR with verified recovery and acknowledged-order
    reconciliation.
8.  CDN delivery for the intended static asset set.
9.  A mathematically consistent architecture for one million total
    visitors and a separate one million simultaneous active users.
10. Consistency between actual source, Docker topology, tests, technical
    Markdown, architecture diagrams and the lecturer's P1–P5
    requirements.

**The objective is not to maximize the number of services or containers.
It is to demonstrate measurable throughput, transaction correctness,
recoverability and an architecture whose components and trade-offs can
be explained and defended.**
