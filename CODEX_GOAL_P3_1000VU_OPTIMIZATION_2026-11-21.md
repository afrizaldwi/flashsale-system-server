# Flash Sale E-Commerce — Codex `/goal`: P3 Reliable 1,000-VU Recovery Cycle

**Goal ID:** `P3-1000VU-R2`  
**Prepared:** 21 November 2026  
**Starting evidence:** `results/engineering-cycle-20261121-c5bea330/` from the uploaded post-C0–C10 project snapshot  
**Scope:** P3 performance, load generation correctness, session traffic, ingress/network, PostgreSQL checkout, autoscaling, regression gates  
**Execution:** one Codex Goal-mode run with checkpoints **R0–R8**  
**Output:** source changes and **technical Markdown** evidence. **Do not edit DOCX reports.**  
**Status:** prospective implementation plan, **not** a passed benchmark or an implementation result.

## Copy-and-run Codex invocation

Place this file in the **root of the existing Flash-sale_E-Commerce repository**, or provide Codex the exact path where you copied it, then use:

```text
/goal Read CODEX_GOAL_P3_1000VU_OPTIMIZATION_2026-11-21.md in full and execute checkpoints R0–R8 in the CURRENT Flash-sale_E-Commerce workspace. This is a focused follow-up to C0–C10, not a repeat of that cycle. Diagnose the severe authenticated 1,000-VU technical errors before choosing fixes. Preserve the unmodified historical stress workload as a mandatory control. Implement and validate the smallest effective changes, with matched 60-second k6 trials and database integrity audits. Do not fake a pass by lowering request rates, weakening the workload, broadening success criteria, silently excluding login failures, treating HTTP 202/429 as committed orders, or dropping the last-stock concurrency checks. Use ONLY isolated disposable Docker Compose projects with synthetic data. Preserve all existing protected containers, volumes, networks, backup/WAL/DR evidence and MinIO assets. Do not modify P1/P2/P4/P5 default behavior unless required to correct a demonstrated regression; test those areas after changes. Do not touch DOCX, commit, push, modify GitHub or other repos. Update Markdown evidence in the existing docs/**/Revisi folders and results/p3/p3-1000vu-r2-<run-id>/. Attempt every safe checkpoint, and report PASS/PARTIAL/FAIL/BLOCKED truthfully. If an experiment fails, revert it as default and continue to the next independent checkpoint.
```

---

## 1. Goal and hard boundaries

The lecturer's P3 assignment includes stress testing at **10, 100, 500 and 1,000 virtual users**, with a defensible explanation of the exact read/catalog and POST/checkout endpoints, concurrency, autoscaling, database bottlenecks and stock correctness. The implementation already runs a wider test ladder, but the latest 1,000-VU gate is **NOT MET**.

**Primary objective:** make a real, session-protected **1,000-active-VU flash-sale simulation** reliable on the user's one-host Docker Desktop environment, while completing and auditing a meaningful number of committed checkouts. Preserve the distinct, previously failing **historical worst-case** as a regression/control. Clearly distinguish “1,000 concurrently active VUs” from “1,000 checkout commits/s” or “one million users.”

**Never change the interpretation of success midway through the experiment.** There are two separately reported test cohorts:

- **H — Historical strict control:** 1,000 **constant VUs**, 60-second measured interval, 10% catalog / 90% POST checkout, two-product carts, zero think time, two backend replicas, first-use demo login inside the measured flow, no admission queue, identical seed/cart distribution and source/config hashes. Also execute a 10-VU functional stress smoke and repeat 100/250/500/750 VUs for progression. Preserve this as-is or write a byte-for-byte functionally equivalent fixed copy under a historical versioned filename. If a new run changes any dimension, it is a new cohort, NOT a matched comparison. All failures including login, HTTP 503 and transport remain visible. No hidden resets/warmups.
- **F — Realistic 1,000-VU flash-sale candidate:** still **1,000 simultaneously active VUs** for a **full 60-second measurement**, but use a separately declared scenario with browser-like pacing, product browsing, session reuse and explicit buyer/login arrivals. Test at least one 70:30 catalog/checkout mix and one 90:10 browsing-heavy mix, plus a high-contention SKU scenario. A 90% checkout stress arm remains important and must not disappear. Record request arrivals and actual commits/s. Establish its own targets in advance and show results alongside cohort H, never substitute F for H.

A `1,000 VUs initialized` metric alone is insufficient. Verify actual active-VU execution, duration, measured work, requests, responses, errors, completed orders and stock audits.

### Engineering acceptance criteria

For each candidate cohort, run **at least two independent matched 60-second repetitions** (prefer three) after reset to an identical synthetic fixture:

1. All business invariants pass: zero negative stock, oversell, duplicate confirmed order, incorrect cart, partial multi-item order, payment mismatch or idempotency mismatch.
2. **Technical error rate < 5%**, with separate full-flow, login, catalog, checkout, transport and backend error metrics. No technical errors may be excluded from the full-flow report.
3. Show **committed new orders/s** and confirmed-order audit, not just attempted or accepted/s. The reliability improvement must not depend on silently dropping most checkouts: as an initial throughput floor, require **≥ 180 new committed orders/s on a 90%-checkout 1,000-VU arm**, and nonregression against a *matched* valid baseline. This is a predeclared engineering floor derived from the previous 180.29/180.40 commits/s strict control, not a lecturer-defined minimum. If the realistic mix has much fewer checkout attempts, use an explicitly documented throughput/attempt-capacity comparison instead of applying an inappropriate 180/s floor; do not declare strict H passed using a lower-checkout F arm.
4. Track p50/p95/p99 end-to-end checkout response time and completed checkout latency. Avoid a major latency regression against matched baselines; if one occurs, mark `PARTIAL` and justify it.
5. Report 429/202/pending/replay/SOLD_OUT separately. **429 is a rejected/deferred attempt, 202 is not a completed order**, and neither counts toward the committed-throughput requirement. If an admission mechanism is tested, report rejection rate, retry eligibility, eventual completion, queue depth, age and full drain; do not allow unlimited or concealed rejection to manufacture low technical errors.
6. k6, Nginx, backend, Redis session, PostgreSQL and host bottlenecks must be distinguishable. Unexplained TCP refusals cannot be relabeled as “database saturated.”
7. P1 session/checkout, P2 containerization, P4 backup/recovery and P5 CDN correctness remain intact, and no persistent resource is changed.
8. CPU autoscaler demonstrates **2→3 (or more)→2** on a bounded workload, with policy logs proving why scale-in is requested and eventual completion. It must never scale during locked DR/fault-injection activity.

If these conditions are not met, report **PARTIAL/FAIL** and the highest repeatably passing tier. Do NOT invent “1,000 VU PASS.”

---

## 2. Verified facts from the latest project ZIP — baseline, not assumptions

Read the source in the CURRENT workspace and reconcile any differences. The uploaded ZIP contained:

- `results/engineering-cycle-20261121-c5bea330/FINAL_ACCEPTANCE.md`, `C3.md`, `C4.md`, `C6.md`, `measurements.json`, `matched-comparison.json`, and `metrics/` raw evidence.
- `tests/stress-test.js`, `tests/cycle-load.ps1`, `tests/scale-load.js`, `tests/load-fixture.sql`, `tests/cycle-profile.yml`.
- `backend/src/config/session-store.js`, `backend/src/config/db.js`, `backend/src/api/server.js`, `backend/src/api/checkout.js`, `nginx/lb.conf`, `scripts/scale-backends.cjs`.
- `docker-compose.yml`, the P3 overlays and 1000-VU compare scripts archived in `results/engineering-cycle-20261121-c5bea330/commands/`.

### Historical strict measured acceptance ladder

| VU | Technical error repeat 1 | Repeat 2 | New commits/s repeat 1 | Repeat 2 |
|---:|---:|---:|---:|---:|
| 100 | 0.00% | 0.00% | 250.77 | 273.82 |
| 250 | 1.72% | 6.61% | 280.26 | 302.88 |
| 500 | 56.53% | 57.39% | 305.72 | 319.74 |
| 750 | 75.02% | 87.49% | 271.35 | 216.75 |
| 1,000 | 93.85% | 93.48% | 180.29 | 180.40 |

These are **authenticated** full-flow measurements. The 1,000-VU first run reported 13,154 HTTP 503 operation responses and 19,584 refused connections; **zero stock/order invariant violations** were recorded. In the same run, k6 reported approximately 226,684 total HTTP requests over ~61.5 seconds and 225,684 scenario iterations. These request counts are not “one request per one of 1,000 users.”

### Matched inline receipt experiment

| Candidate | New commits/s | Technical error |
|---|---:|---:|
| Control seed 131 | 77.02 | 84.57% |
| Inline seed 131 | 117.29 | 80.47% |
| Inline seed 137 | 114.45 | 81.80% |
| Control seed 137 | 82.50 | 84.35% |

Inline receipts improved committed throughput but **did not** meet the error gate; `CHECKOUT_INLINE_RECEIPT` must remain **off by default** until a new verified adoption decision. All 201 responses matched DB order counts in these runs.

### Code-level observations to investigate immediately

1. `tests/stress-test.js`: when a checkout VU has no cookie, it calls `POST /api/session/demo-login` at the beginning of an iteration, then returns on failure. On the next iteration it tries again. Repeated failed logins can create a **self-amplifying login attempt storm** under high concurrency. Test this hypothesis: do not yet assert it explains every failure.
2. `backend/src/config/session-store.js`: demo login validates the buyer via `pool.query('SELECT id,name FROM users WHERE id=$1', [id])`, using the same PostgreSQL writer pool as transactional checkout. Redis stores the resulting session. Thus an overloaded writer pool can interfere with login.
3. `backend/src/config/db.js`: writer `pg.Pool` defaults to max **5 connections per backend**, `connectionTimeoutMillis=1500`, `statement_timeout=3000`, `lock_timeout=2000`. These can produce pool-wait 503 at high load, but increasing the pool cap alone previously produced tradeoffs.
4. `backend/src/api/checkout.js`: row/advisory lock, quota queries and writes share the writer transaction. Contention on a small SKU distribution remains possible even with consistent stock.
5. `nginx/lb.conf`: upstream `backend:3000` with Docker DNS resolution, keepalive 24, and proxy timeouts. The host is Windows/Docker Desktop; k6 `1212` is connection refused. Do not assume the refusal happened at PostgreSQL.
6. The C3 record says the 1,000-VU load generator and the Docker application ran on the same laptop, and the exact cause of TCP refusals remained unresolved.
7. `scripts/scale-backends.cjs` currently gates both scale-out and scale-in on `safe`, including DB locks, connection pressure and aggregate CPU. The CPU-only demo reached 3 replicas but did not return to 2 within 420 seconds. Determine whether its policy is over-constraining safe **scale-in**, as opposed to scale-out.

**Priority inference to test, not a confirmed root cause:** login failure amplification + writer pool contention + local ingress/network overload form a plausible feedback cycle. PostgreSQL row locks and login/checkout coupling are distinct from client-side refused TCP connections.

---

## 3. Safety and implementation rules

- **No code changes until R0/R1 profiling confirms what must change.** Do not blindly add services or repeat Stage C write sharding, PostgreSQL-backed queue or old failed 2PC experiment. Product-owned partitions were rejected at the C5 design gate because consistent cross-owner recovery was not proved; that decision stands.
- No performance or acceptance work against the persistent local Compose project. Use **unique disposable Compose project names**, synthetic data/secrets, named volumes owned by that project, private network and loopback-only host ports. Verify exact `com.docker.compose.project` and service labels, volume membership and attachment before seed/reset or teardown.
- Never run `docker system prune`, `docker volume prune`, broad removal, or `docker compose down -v` for the protected project. Only tear down a proven disposable fixture created during this goal.
- Never change/migrate persistent database contents, backup/WAL files, MinIO objects or original reports. Do not modify any unrelated repository.
- Use current local project source. Preserve previous `docs/**/Revisi` folders and historical results, without replacing them with claims of new tests.
- **Do not edit DOCX**. Codex updates Markdown technical evidence; ChatGPT will update DOCX after the next ZIP is uploaded.
- No commit, push, GitHub modification or PR.
- No secrets, raw session cookies, private user addresses or passwords in artifacts. Synthetic fixture receipts may use redacted IDs.
- Limit 1,000-VU trials to one at a time. Stop safely on disk, memory, process or VM-resource pressure. If a whole-host saturation is proven, record it; do not claim application capacity from an uncalibrated local load generator.
- Do not relax Nginx/k6/PostgreSQL timeouts merely to change errors into long waits. If changing a timeout experimentally, independently measure service time, request completion, backend resource pressure and client wait, and report it as a separate cohort.

---

## 4. Checkpoint R0 — Snapshot, safety and historical baseline reconstruction

**Objective:** identify exact current state; prepare a reproducible, protected baseline.

1. Read this goal and relevant C3/C4/C6 reports and source above. Read current docs under existing `Revisi`/`revisi` case-preserving paths; do not create duplicate nested `revisi/revisi` directories.
2. Run `git status` only if `.git` exists; if absent, use source hashes and say Git commit provenance is unavailable.
3. Record the current resource inventory, Docker Desktop limits, Windows host platform, available RAM/CPU and k6/Node/PostgreSQL versions.
4. Record current Compose service/volume/network labels and verified protected resource IDs. Fail closed when target ownership cannot be established.
5. Create `results/p3/p3-1000vu-r2-<run-id>/` with `R0.md` through `R8.md`, `FINAL_DECISION.md`, `baseline/`, `trials/`, `diagnostics/`, `plots/` and `commands/` as needed.
6. Verify that the historical scripts/config/hashes are archived unchanged, including raw C6 evidence. Run harmless static/unit tests first.
7. Create a fresh disposable fixture through the existing safe helpers in `tests/cycle-load.ps1` and `tests/cycle-profile.yml`; do not reuse the older fixture or raw credentials.
8. Validate session, checkout, buyer ownership, idempotent replay and the last-unit stock test before any load changes.

**Exit:** source/evidence/path map, protected-resource fingerprints, safe fixture and baseline metrics available. If something differs from the uploaded snapshot, record the exact diff and adjust the plan from actual source.

---

## 5. Checkpoint R1 — Prove where the 1,000-VU failures originate

**Objective:** classify every failed request and locate the component issuing/refusing it.

### Instrument the load generator

- Record **login attempts, successful logins, login HTTP 503, login 4xx, login transport refusal/timeouts**, per VU and by time window.
- Record catalog and checkout attempts, 201 commits, 200 idempotent replays, 409 business outcomes, 429, 202, 502/503/504, other unexpected responses, transport errors with k6 error code, p50/p95/p99 per operation.
- Every technical error must have a named operation and failure class; include errors that occurred **before checkout** in the full-flow denominator.
- Track first-login success vs re-login attempts; distinguish a legitimately expired session from repeated failed establishment. Count actual VUs active and iterations completed, not just configured `vus_max`.
- Use time-bucketed logs/counters, not unlimited per-request `console.log`; avoid making the load generator the bottleneck. Preserve the historical unmodified test for matched reproduction.
- Inspect and verify k6 cookie-jar semantics (`noCookiesReset`) and avoid wrong assumptions about per-VU session reuse.

### Instrument service boundaries

- Nginx: request/response counts by path/status, `$request_time`, `$upstream_response_time`, upstream connection failures, listener connection counters and configured worker limits. Keep sensitive paths/bodies out of logs.
- Express: route-specific active/queued requests and median/p95 latency, writer pool total/idle/waiting, login query times, session Redis latency, checkout lock/transaction phases, and error type.
- PostgreSQL: active sessions, wait_event, blocked locks/transaction IDs, CPU/IO/WAL, replication lag, connections and transaction duration.
- Windows/Docker/k6: loopback connection/refusal counters, socket/ephemeral-port pressure, k6 CPU/memory, Docker VM constraints, container CPU/memory and accept queue or connection backlog as supported. Note instrumentation unavailable on Windows rather than fabricating it.

### Experiments (separate, comparable, fresh synthetic fixtures)

1. 100 and 250 VU short control reproduction; escalate to 500 then 1,000 only after safe resource checks.
2. **Login only** at controlled arrivals, with exact successful/failed counts, no checkout.
3. **Checkout with already valid sessions** using actual demo-login endpoint and cookie persistence, without bypassing authentication. Distinguish measured transaction window from measured login setup; record setup failures separately.
4. Catalog-only and checkout-only.
5. Direct backend loopback (existing profile overlay) versus Nginx ingress, matched VU/arrival rate, without changing the target code.
6. A paced constant-VU test versus zero-think control to estimate request-rate saturation; don't call the paced result a strict-control pass.
7. At least one hot-SKU and one distributed-SKU run.
8. If host-originated connection refusals dominate, compare a **container-network k6 generator** against Windows-host k6 with clearly labeled different placement and identical application fixture. Do not assume containerized k6 is equivalent without measuring CPU/VM contention.

**Deliverable:** `diagnostics/ERROR_ATTRIBUTION.md` with error counts/rates by operation, route, connection point, time bucket, likely bottleneck, evidence and confidence. Separate established causation from hypotheses. **Exit:** no blanket attribution of 1212 or login 503 to row locks.

---

## 6. Checkpoint R2 — Fix session-establishment amplification without bypassing identity

**Objective:** ensure login traffic is a bounded part of the event rather than an uncontrolled retry loop. Do this only after R1 evidence.

1. Implement an explicit per-VU **authentication state machine** in the **new candidate k6 script**: initial, authenticated, retry-wait, terminal failure. A login failure must not trigger an immediate new request on every fast iteration.
2. Use a bounded retry count and bounded exponential backoff with jitter. Count every failed login and total wait. If retries are exhausted, report terminal authentication failure, not a silently skipped VU. Keep all failed requests in full-flow error accounting.
3. For the realistic F cohort, implement **documented gradual buyer arrival** and pre-event login when appropriate for already-authenticated shoppers. The script must still execute real demo-login and validate Redis-backed cookies. A different session preconditioning model is a **different test cohort**.
4. Keep the **H historical workload script unchanged**, including its original login feedback, to demonstrate the difference transparently.
5. If R1 proves login's `SELECT users` on the checkout writer pool is a substantial bottleneck, evaluate minimally invasive isolation: a bounded read-only identity-validation path for seeded demo users, a small separate login pool, or a carefully bounded positive lookup cache. Any cache must be loaded/validated from authoritative DB data, have explicit TTL/invalidation, reject unknown users, preserve isolation and never permit forged `user_id`. Do not simply trust a browser-supplied buyer ID.
6. Measure Redis session latency; do not relocate order or inventory writes into Redis. Redis outage must still fail closed for protected operations.
7. Regression tests: cookie continuity across two backends, same cookie after one backend dies, expired/invalid token handling, Redis down, cross-buyer forgery denied, new login after logout, load ramp metrics.

**Exit:** in the F workload, login attempts and retries are bounded and independently reported; session integrity is unchanged. No claim of strict H improvement merely from changing its load shape.

---

## 7. Checkpoint R3 — Fix refused connections / ingress capacity with measured evidence

**Objective:** eliminate or sharply reduce transport errors only after locating their source.

1. Determine whether 1212 appears on Windows localhost → Docker published port, inside the Docker network to Nginx, or upstream Nginx → Express; correlate k6 failure timestamps with ingress access/error logs and backend counts.
2. Check k6 connection reuse, HTTP keep-alive and cookie handling; Nginx listen/worker limits, proxy upstream connection reuse and DNS reload policy; Docker port publishing and Windows port/socket limits. Test only changes supported by measurements.
3. Compare host k6 and containerized k6 only as a topology diagnostic. Do not make the test disappear by moving the load generator and call that a production fix.
4. Preserve response semantics and auth cookie headers through Nginx. If adjusting `worker_connections`, listen backlog, `keepalive` or upstream pool settings, maintain an auditable before/after configuration and matched trial.
5. If host networking itself cannot sustain the requested open-loop arrival rate, document the concrete measured limit and show the best **closed-loop 1,000-VU** realistic test separately. Do not conflate a generator limitation with application correctness.
6. Never turn 503 into 200 or “success” without an actual committed order.

**Exit:** specific root cause or bounded uncertainty for 1212 is documented, with before/after transport-error counts.

---

## 8. Checkpoint R4 — Improve the PostgreSQL checkout bottleneck conservatively

**Objective:** reduce writer-pool wait and hot-row lock occupancy while retaining one authoritative writer and all invariants.

1. Profile checkout phase latency and lock waits under the exact current SQL. Analyze the existing SQL/CTE, advisory lock and quota check, using synthetic `EXPLAIN (ANALYZE, BUFFERS)` evidence.
2. Confirm whether DB writer pool wait originates from login query contention, checkout transaction duration, wait-for-row-lock, WAL synchronization or additional round trips. Do not change pool cap before identifying this.
3. Test one isolated optimization at a time: pool-aware admission with bounded waiting, lookup separation (only for safe demo identity reads), SQL round-trip reduction, transaction shortening, quota query/index changes, controlled connection budget and profile-driven autoscaling limits. A PgBouncer experiment is permitted only if a measured benefit is plausible and its transaction pooling semantics preserve the existing advisory-lock/transaction behavior.
4. Reevaluate existing `CHECKOUT_INLINE_RECEIPT` **only** as a properly matched candidate now that login and networking interference is measured. It remains OFF in default deployments unless it meets this goal's complete gate.
5. Do not scale the primary by blindly raising `max_connections`, increase backend replicas blindly, set statement/lock timeouts arbitrarily high or eliminate locks that enforce correctness.
6. Do not introduce generic two-writer Stage C, PostgreSQL-backed waiting-room queue or unfinished product-owned sharding to solve this cycle.
7. After every change, execute original checkout tests, 50-unit/500-contender test, identical idempotency-key replay, differing payload conflict, multi-item all-or-nothing, receipt/payment/address ownership, and post-load SQL audit.
8. Benchmark against matched control at 100, 250 and 500 VUs before advancing to 1,000. Track technical errors and committed orders/s simultaneously.

**Exit:** retain only changes that improve a matched result without breaking correctness or producing severe latency/recovery regression. Reject weak candidates and preserve their evidence.

---

## 9. Checkpoint R5 — Autoscaler scale-in regression

**Objective:** fix 2→3→2 automatic lifecycle without making scale-out unsafe.

1. Reproduce the latest C3 failure, using the CPU-only fixture `tests/final-c3.cjs` and actual current controller policy in `scripts/scale-backends.cjs`.
2. Log `hotSince`, `idleSince`, `lastAction`, CPU/cooldown windows, and each exact blocker (`state.connections`, `state.locks`, `maxMemory`, host headroom, catalog latency, topology lock, DR freeze). Diagnose which guard prevents the 3→2 decision.
3. Distinguish conditions for **scale-out** from conditions for **scale-in**; they need not use the same `safe` conjunction. Scale-in must still ensure no in-flight checkout is silently dropped: implement/test draining, readiness removal and an orderly backend shutdown, or document a safe policy that prevents contraction until requests finish.
4. Preserve scale-out safeguards to avoid amplifying PostgreSQL lock/pool pressure. Never scale during DR topology locks or while a writer is unsafe.
5. Run CPU-only 2→3→2 twice with bounded observation; run a separate real authenticated checkout workload to show which controller decision is reached, even if no scale-out is appropriate.
6. Compare fixed 2, fixed 3, optional fixed 4/6 and automatic backend counts under matched workloads to prove whether auto scaling changes real checkout capacity. Record actual count over time and routing identities.

**Exit:** automatic scale-in demonstrated in at least two successful isolated lifecycles; if not, status PARTIAL, and do not claim autoscaling is accepted.

---

## 10. Checkpoint R6 — Full 1,000-VU acceptance matrix

**Objective:** validate new behavior with raw evidence and repeatability.

### Mandatory tiers

**H historical strict cohort**: preserve its original script and all parameters; run a separate 10-VU smoke and the 100, 250, 500, 750, 1,000-VU acceptance ladder; **60 seconds** per measurement; **two matched repetitions**. Do not run all 1,000-VU tests at the same time. Stop for safety if host is unstable; mark remaining `BLOCKED` instead of inventing results.

**F realistic active-VU cohort**: a 10-VU smoke and at least two repeats at 100/250/500/750/1,000 with declared user arrival, actual authenticated cookies, think time, and catalog/checkout mix. Ensure 1,000 VUs are actually active through the measured 60-second period, not merely preallocated, and distinguish any ramp/preconditioning outside that window. Add a hot-SKU scenario plus one browsing-heavy 90:10 arm and mixed 70:30 arm. A short optional burst may support analysis but cannot replace the 60-second 1,000-VU result.

### Mandatory per-run fields

- Exact run ID, timestamp, source/image, k6 script SHA-256, seed SQL SHA-256, environment policy names (sanitized), fixture owner, frontend/session version, backend count, DB pool cap and writer role.
- Cohort H/F, configured and observed VUs, measurement and warm-up durations, think time, read mix, cart width, product distribution, login arrival and retry policy.
- Login attempted/succeeded/failed, catalog attempted/succeeded/failed, checkout attempted/201 created/200 replay/409 business reject/202 pending/429 reject/5xx, error-code detail, transport refusal/timeouts.
- Full-flow technical_error, transaction-only technical_error, login technical_error, HTTP request failure and connection errors with honest denominators.
- New confirmed orders/s, DB order count, stock conservation, duplicate key count and canonical cart/payment/address audit.
- p50/p95/p99 by operation, end-to-end checkout latency and wait time, pool waiting and DB lock metrics.
- Nginx/k6/backend/PostgreSQL/Redis CPU/memory and network trends, total requests/s and dropped work.
- Trial pass/fail and meaningful throughput floor with evidence; record confidence/variation across repeats.

### Report decision

A full **H-PASS** means historical strict 1,000 VU now meets the defined gates without workload changes. An **F-PASS** means 1,000 active VUs passed the explicitly defined realistic e-commerce profile. **F-PASS cannot relabel H-FAIL as H-PASS.** The academic P3 report must state which profile passed and what its workload was. If neither passes, overall P3 remains PARTIAL.

If a candidate technically passes but rejects most checkouts, or completes nearly no committed transactions, mark NOT ACCEPTED regardless of the low HTTP 5xx rate.

---

## 11. Checkpoint R7 — Preserve P1/P2/P4/P5 and data integrity

Before adopting a performance change, rerun all relevant regression tests in **fresh disposable fixtures**:

- P1: login, session transfer between two backend identities, tampered/expired cookie, Redis outage fail-closed, checkout receipt, payment simulation, address snapshot and buyer ownership; 50-inventory/500-attempt contention; identical-key replay under lost HTTP response.
- P2: Compose config/health, primary+standby read/write roles, backend failover, session continuity, read replica fallback, persistent-volume recreation where safe.
- P3: controller scale-out/scale-in, replica route registration, stable backend drain and measured checkout throughput.
- P4: at minimum DR-T01 and force-delete DR-T02 using existing verified physical backup/WAL/PITR and receipt-ledger replay, with RTO/RPO and acknowledgement reconciliation. If available, also DR-T03. **Do not damage or replace C0–C10 historical evidence.** Any performance optimization that breaks replay or recovery is rejected.
- P5: all 28 CDN asset hashes (including 10 CSS/JS), one/both-edge failure, fallback behavior, file version invalidation and related smoke tests.
- Confirm no old persistent DB/MinIO volumes were modified and no original DOCX hashes changed; do not claim full logical contents match unless pre/post hashes are actually available.

**Exit:** regression status per P1–P5. Reject a faster candidate with any inventory, idempotency, session-identity, DR or CDN regression.

---

## 12. Checkpoint R8 — Final evidence, docs handoff and adoption

### Required output locations

Use the existing case-sensitive `Revisi` or `revisi` layout established in the current repo; do not overwrite the original documents. Create/update:

```text
results/p3/p3-1000vu-r2-<run-id>/
  R0.md ... R8.md
  FINAL_DECISION.md
  diagnostics/ERROR_ATTRIBUTION.md
  baseline/  trials/  plots/  commands/

docs/implementation-review/Revisi/
  P3_1000VU_R2_ROOT_CAUSE.md
  P3_1000VU_R2_RESULTS.md
  P3_1000VU_R2_ADOPTION_DECISION.md
  P3_1000VU_R2_LECTURER_DEMO.md
  C3_PERFORMANCE_AUTOSCALING_FINAL.md           # append dated evidence, preserve history
  C6_FINAL_ACCEPTANCE.md                       # append the new accurate state
  REMAINING_ISSUES.md                           # update only what is now proven

docs/scale-optimization/Revisi/
  07_ADOPTION_DECISION.md                       # append updated decision if changed
```

Create Markdown charts or CSV/PNG figures from real results; no synthetic benchmark plots or fabricated screenshots. Keep run-level raw logs and `k6 --summary-export` JSON. Record commands and fixture IDs. Preserve old report references for later comparison.

### Final report must explicitly answer

1. What caused the mass failed logins? How many were initial attempts versus feedback retries? How much of the improvement came from workload shape versus server implementation?
2. Where were connection-refused errors generated or what evidence remains missing?
3. What was the limiting PostgreSQL/lock/pool component after session and network fixes?
4. Did the literal historical 1,000-VU H cohort pass twice? If not, how much error remains?
5. Did the realistic F 1,000-active-VU cohort pass twice? What were **actual** successful new orders/s, technical error and p95?
6. Did rejected/sharded/queue candidates remain off? Was inline receipt adopted or rejected based on matched evidence?
7. Did the automatic autoscaler finish 2→3→2 twice without breaking in-flight checkouts?
8. Are stock, order, payment, buyer session and DR reconciliation still correct?
9. Do P1/P2/P4/P5 still pass, and what is the measured impact of any changes on P4 RTO/RPO and CDN?
10. What exact limitations remain due to the Windows laptop and single physical host? What is only proposed for a million-user architecture?

### Adoption logic

- Adopt only changes that pass correctness, yield measurable reliability/throughput improvement, and do not break P4 recovery.
- If H fails but F passes, report **P3: PASS only for the specified realistic 1,000-VU scenario, historical stress: FAIL** — or `PARTIAL` overall if the course's agreed stress profile explicitly requires H. Do not claim the system handles the harsher 90%-checkout zero-think workload.
- If neither passes, keep **P3 PARTIAL** and report the highest repeatably passing VU tier, plus a prioritized next bottleneck. Do not conceal it.
- Keep all P1–P5 prior passing evidence and all failed attempts; no retroactive status fabrication.
- Do not edit DOCX. The user will upload the new ZIP; ChatGPT will update the Indonesian reports and final architecture based on actual Codex Markdown and raw evidence.

### Safe teardown

Inspect exact labels and attachments. Clean up **only** this goal's disposable Compose projects. Verify protected containers, volumes, networks, backups, WAL and MinIO are intact; report names/counts of any remaining fixture resources. Never clean by prefix alone if ownership is ambiguous.

---

## 13. Completion contract

**Execute R0–R8 in one Codex `/goal` run** to the extent safely possible. Do not pause for routine checkpoint approvals. Continue independent work after a blocked test. Avoid endless loops of 1,000-VU runs or random tuning: every change requires a hypothesis, matched test, result, decision and rollback path. Never promise a 1,000-VU pass before the new measured run proves it.

**Principal deliverable:** a reproducible, technically honest answer to the lecturer's 1,000-VU requirement: exact user flow and request mix, actual load applied, proven completed checkout throughput, technical errors, database bottlenecks, stock consistency, scaling behavior, DR stability, and the highest reliably supported concurrency on this laptop.

## Verified official references for the test-method details

- Grafana k6: cookie jars and per-VU state — https://grafana.com/docs/k6/latest/using-k6/cookies/
- Grafana k6: `noCookiesReset`, VU execution options — https://grafana.com/docs/k6/latest/using-k6/k6-options/reference/
- Grafana k6: VU versus arrival-rate executors — https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/
- Grafana k6: error code 1212 is TCP dial refused — https://grafana.com/docs/k6/latest/javascript-api/error-codes/
- Grafana k6: thresholds do not by themselves prove business throughput — https://grafana.com/docs/k6/latest/using-k6/thresholds/
- Grafana k6: load-generator limits — https://grafana.com/docs/k6/latest/testing-guides/running-large-tests/
