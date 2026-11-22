# Flash Sale E-Commerce — Autonomous `/goal` Implementation Plan (Codex · C0–C6)

> **Execution mode:** **ONE GOAL, ALL CHECKPOINTS C0–C6, NO APPROVAL BETWEEN CHECKPOINTS.** **Status:** LOCAL RUN RECORDED. See [final acceptance](../results/checkpoints/FINAL_ACCEPTANCE.md). **Baseline:** **the source code already present in Codex's current local project directory**. Do not look up, inspect, or migrate from any previous Flash Sale directory, GitHub repository, or uploaded archive. **Environment:** one Windows laptop with Docker Desktop; localhost only. **User-confirmed starting condition:** containers and volumes of the previous Flash Sale project were already removed, and the current project is in a different directory. **Document baseline:** revised P1–P5 specifications and P1 DRP in the current workspace/package. **Implementation approach:** preserve useful existing local code, refactor progressively; do not rebuild the UI unnecessarily.

**Purpose.** This is the single source of execution instructions for Codex to implement **all seven checkpoints, numbered 0–6, in one `/goal` execution**. It defines scope, file inventory, technical contracts, migration rules, acceptance tests, evidence, and boundaries. It is a **plan, not evidence that anything has been implemented or tested**. The architecture specifications govern behavior; where a technical detail is not fixed, Codex should determine the smallest justified change, document the decision, and test it.

## How to run this file with Codex `/goal`

**This document is the complete work specification for a SINGLE autonomous implementation goal.** The user has already authorized implementing checkpoints C0 through C6 in sequence during the same `/goal` session. **Do not ask for permission to move from C0 to C1, C1 to C2, etc.** At each checkpoint, run its acceptance checks, save a factual result and then automatically continue to the next checkpoint. An exit gate is a *validation and evidence gate*, **not an approval gate**.

Paste a request like the following into Codex (adapt the workspace path only):

```text
/goal Implement the entire Flash Sale E-Commerce rebuild in THIS CURRENT LOCAL PROJECT DIRECTORY, following FLASHSALE_IMPLEMENTATION_CHECKPOINTS.md and the revised P1–P5 architecture/DRP documents. Complete C0, C1, C2, C3, C4, C5 and C6 in one autonomous run, in order, with no approval pauses between checkpoints. Treat the existing files in this directory as the ONLY implementation baseline; do not inspect the previous Flash Sale directory, fetch the former GitHub repo, or require the original tar.gz archive. The user has already removed old Flash Sale Docker containers and volumes. Preserve the current project's frontend design, eight products and MinIO origin; implement the agreed database, checkout, scaling, DR and CDN. Test, repair and retest where safe; write checkpoint reports and a final evidence-backed acceptance matrix. Do not commit or push. You may provision and later destroy only clearly identified disposable test containers/volumes created for this run; never delete the current project's source, backups, existing user data, or other Docker resources. Perform DR fault injection ONLY in fresh isolated synthetic-data test deployments, and report any blocked tests honestly. Continue through all checkpoints unless continuing would create a genuine safety risk.

```

### Autonomous execution and failure-handling rules

1. **Input and source of truth:** Start by reading this entire Markdown file, the revised P1–P5 DOCX specifications, initial P1 DRP, editable diagrams (if readable), and **the implementation files in the current Codex working directory**. Do not search previous directories, download GitHub code, or require the uploaded archive. Locate real files before editing; update the file map if paths differ. Where DOCX tooling is unavailable, use text extraction when available and explicitly record what could not be inspected.
2. **Run C0 → C6 without checkpoint-level confirmation:** For each checkpoint, inspect → implement → test → fix → retest → record evidence and PASS/PARTIAL/FAIL/BLOCKED → proceed automatically. Do not ask the user to write “continue” and do not stop after preparing a plan or completing only C0.
3. **Preserve business correctness:** If C1's atomic-order, stock, or idempotency tests fail, treat the checkout path as **not ready**. Fix if possible before running dependent transaction or DR tests. Safe downstream code changes and test preparation may proceed, but never claim downstream acceptance until prerequisites pass.
4. **Handle environmental blockers without faking evidence:** If Docker Desktop, k6, database services, filesystem permissions, or CPU/RAM prevent executing a test, retry a bounded number of times, record the observed error, mark that test BLOCKED, and continue with independent implementation, static checks, scripted tests or documentation. Never fabricate screenshots, stress results, cache statuses, RTO/RPO, measured TPS, or successful integration.
5. **Keep checkpoint reports even when continuing:** Write one checkpoint report under `results/checkpoints/C0.md` through `C6.md` and a final `results/checkpoints/FINAL_ACCEPTANCE.md`. Include observed commands, results, changed files, data isolation, deviations, and evidence paths. Update the tracker at the end. A partial checkpoint is not the end of the `/goal` run unless a real safety blocker requires stopping all edits.
6. **Do not edit GitHub or push:** Work only in the user's local copy. Do not create remote branches, open PRs, or push. Do not commit locally unless explicitly authorized. Keep a reviewable diff and offer commands for manual commit later.
7. **Current-project data safety:** The previous project's containers and volumes are already gone, so do not waste time searching for or preserving them. Protect the **current** project's source, existing `.env` secrets, any present dumps, MinIO objects, and any newly created non-disposable data. Do not require the old `.tar.gz` archive. Never use broad `docker system prune`, `docker volume prune`, uncontrolled `rm -rf`, or an unscoped database drop. A scoped `docker compose down -v` is allowed **only** for a verified disposable test Compose project created in this run, never for the main current-project stack.
8. **Precisely scoped disposable DR tests are permitted within this goal:** For mandatory DR-T01/DR-T02, create an isolated Compose project during this run with synthetic data, uniquely identified containers and volumes, and clear Compose ownership labels; verify identity/ownership and a valid backup before failure injection. Then force-remove the designated **disposable** primary and restore into a fresh **disposable** volume. Record target ID, project name, preflight proof, T0/T1, and integrity results. This never authorizes deleting the current main project's database, asset data, or unrelated Docker resources. If target identity or test isolation cannot be proven, mark the injection BLOCKED and continue safe work.
9. **Secrets and network isolation:** Do not expose credentials in reports or commits; sanitize samples. Use localhost-only published ports and non-conflicting names. Do not touch unrelated service endpoints or contact external infrastructure. Use bounded CPU, RAM, disk and process counts; avoid exhausting the laptop during 1,000-VU tests. If load testing affects host stability, stop that test safely and record an environmental limit.
10. **Preserve the visual frontend and meaningful baseline assets:** Maintain responsiveness, eight products and images, and usable components. Do not introduce a new JS framework. Seed demo users; remove mandatory buyer login, real payment, CVV/card handling, and old queue-based purchase acknowledgements.
11. **Authoritative PostgreSQL transactions:** A cart must be one transaction and one order with all items, committed on the primary; no negative stock, overselling, duplicate committed logical orders, or inconsistent idempotency retries. Read replicas may serve the catalog but do not determine checkout success.
12. **P2–P5 are distinct deliverables:** Preserve a reproducible P2 five-container deployment and separate P3/P4/P5 overlays/profiles, plus a documented final combined stack. Do not let extra P5 services silently appear in the P2 baseline test.
13. **Treat numerical targets as targets:** RTO ≤300s, RPO ≤60s, scaling thresholds, one-million-user scenario and cache performance are not proved until measured. Separate business rejections (`409`), throttling (`429`), unexpected 5xx and network timeouts.
14. **Prefer minimal justified adaptations:** Redis, RabbitMQ and worker code can be retained as archived/nonactive source until the direct PostgreSQL implementation passes, but must not remain the authoritative purchase path. Keep MinIO as P5 origin and the useful `/api/` paths.
15. **At completion:** Provide a final summary covering **ALL C0–C6**, what is implemented, what ran, exact PASS/FAIL/PARTIAL/BLOCKED outcomes, known deviations, measured metrics, manual Windows/Docker commands for unrun tests, evidence file paths, and an unpushed diff summary. Do not declare the goal fully done if material acceptance tests remain blocked.

### Checkpoint gate policy for a single goal

| Situation | Required behavior in the same run |
|---|---|
| Gate passes | Mark PASS with evidence; proceed automatically |
| Test fails but cause is fixable | Fix and retest; proceed after recording final result |
| Environment prevents test | Mark BLOCKED; continue independent implementation and verification; explain how user can run later |
| Dependent correctness prerequisite fails | Do not execute misleading dependent tests; fix or mark them BLOCKED while continuing unrelated code work |
| An action targets current-project real data or non-disposable volumes | **Do not destroy it**; redesign as fresh synthetic disposable project or mark BLOCKED |
| Isolation/target identity cannot be verified | Do not inject failure or delete data; preserve the project and report BLOCKED |
| Current working tree or user data cannot be protected | Stop destructive actions, report the safety blocker, and preserve existing files |

---

## 0. Authoritative decisions and project boundaries

| Decision | Binding implementation contract |
|---|---|
| System | Flash Sale E-Commerce; Node.js/Express API; HTML/CSS/vanilla JS frontend; PostgreSQL 16; Docker Compose; Nginx ingress |
| User journey | Catalog → multi-product cart → seeded demo user → server address (read-only) → simulated payment choice → single atomic checkout → confirmation/history |
| Database | `users`, `products`, `orders`, `order_items`; one writable PostgreSQL primary; one permanent standby R1; optional R2/R3 for P3 |
| Existing content | Keep eight products and meaningful columns: SKU, description, image_path, sale windows, max_per_user, price, initial_stock, stock; preserve product WebP images and frontend look |
| Checkout | One cart = one order = one DB transaction; unique UUID v4 `Idempotency-Key`; payload hash prevents reusing a key with different contents; deterministic item lock order |
| Public frontend/API | One host origin, typically `http://127.0.0.1:8080` from P2 onward; keep existing `/api/` routes where practical |
| Catalog reads | Healthy, sufficiently caught-up PostgreSQL standby; fallback to primary with observable header/logging |
| Checkout writes | Always primary; no Redis reservation, queue-based success ACK, or asynchronous order worker in the authoritative purchase path |
| P2 containers | Nginx ingress (1) + Express backend (2) + PostgreSQL primary (1) + standby (1) = **5 containers** |
| P3 scaling | Express backends min 2 max 6, automatically; PostgreSQL read replicas 1–3 with R1 permanent and optional R2/R3; no multi-writer |
| P4 | DR-T01 manual standby promotion + DR-T02 mandatory forced primary-container deletion during k6 checkout and validated restore into fresh volume; independent transaction ledger |
| Backup | `pg_dump` custom `.dump` + `.sha256` + `.meta.json` in host bind mount, **initial configurable 15-second cadence** adopted from uploaded baseline; interval does not guarantee RPO |
| P5 origin | **Keep MinIO**, one S3-compatible object origin; two separate Nginx cache edges; one Nginx ingress; single public `/assets/...` URL path |
| Static baseline | Before P5, Express serves image bytes for `/assets/...`; at P5, same public URL routes to edge and MinIO on MISS, without changing files or frontend URL |
| Constraints | Single Windows Docker host, no cloud, no second machine, no off-site backup, no true geographic CDN or real physical-site disaster recovery |
| Architecture success | Prove requirements with screenshots, config, test results; no claims based solely on design documents |

### Canonical API contract (target; some endpoints do not yet exist)

| Method / path | Purpose and data source | Notes |
|---|---|---|
| `GET /api/products` | Products with `image_url` or `image_path`; replica with primary fallback | Report source/lag; final checkout rechecks primary |
| `POST /api/flashsale/checkout` | Atomic cart checkout on primary | Request JSON below; response after COMMIT |
| `GET /api/flashsale/orders/:idempotencyKey` | Order detail with `items[]` from primary | Preserve baseline URL form for frontend compatibility |
| `GET /api/flashsale/orders?user_id=...` | History of seeded demo user from primary | Return each order with items, not one order per item |
| `GET /api/health` | Full transactional readiness incl. writable primary | 503 when checkout unavailable |
| `GET /api/live` | Process alive | Can be 200 during DB outage |
| `GET /api/ready` | Safe routing readiness / partial degradation | Document precise semantics; not equivalent to `/api/health` |
| `GET /api/stats` | Authoritative business invariant audit on primary | New route if absent; administrative/diagnostic not checkout source |
| `GET /api/monitor/summary` | Metrics for existing monitoring UI | Adapt to PostgreSQL/scale counts; do not claim queue metrics |
| `GET /api/time` | Optional time synchronization | Retain if useful for countdown |
| `GET /assets/...` | Actual identical asset bytes | Pre-CDN Express, post-CDN edge → MinIO |

The original `/api/auth/token`, buyer auth headers, and `/api/flashsale/orders/:key/pay` represent behavior **to remove from the customer journey**, not prerequisites for checkout. Codex should map all callers before retiring them. Keep operational diagnostics only when their semantics remain accurate.

**Canonical checkout request example** (illustrative IDs only):

```http
POST /api/flashsale/checkout
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000
Content-Type: application/json

{
  "user_id": 1,
  "payment_method": "QRIS",
  "items": [
    {"product_id": 1, "quantity": 1},
    {"product_id": 3, "quantity": 2}
  ]
}
```

For a newly committed order, use a documented success response (`201 CREATED` recommended), with `order.id`, `order.items`, total, status `CONFIRMED`, payment method, and the server-side delivery address snapshot. For identical retries, return the **same logical order** without modifying stock (`200 DUPLICATE` recommended). For the same key with a different normalized payload, return `409 IDEMPOTENCY_CONFLICT`. For insufficient stock, return `409 SOLD_OUT`. Invalid user/product/method/quantity is a `4xx` input error; DB unavailable is `503`, not a successful purchase. A lost response after COMMIT may be resolved by a repeat request using the same key.

Calculate the idempotency request hash from a **canonical normalized** representation (sorted product IDs, quantities, user ID, payment method and any actually authoritative fields). Reject duplicate product IDs or canonicalize them deterministically; do not permit clients to supply authoritative price/stock/address values. Define and test a bounded maximum items/quantities limit. Use `NUMERIC`/integer currency-safe arithmetic, not floating-point trust from the client. The primary DB owns authoritative product prices and all stock decrement operations.

---

## Checkpoint 0 — Inventory the current local project and establish safe test isolation

**Goal:** Inspect the project **already open in Codex**, record a baseline manifest/reversible starting state, identify sensitive/runtime files, and prepare isolated disposable environments for subsequent testing. **Do not clone, download, search for, or re-extract the previous Flash Sale project.** The user confirmed that the former project is in another directory and its Docker containers/volumes were already removed.

### Source inventory to verify

- Root: `docker-compose.yml`, `.env.example`, `.env` (sensitive; never disclose), `README.md`, `FLASH_SALE_SYSTEM_SPEC.md`.
- Backend: `backend/src/api/server.js`, `backend/src/config/{db,redis,rabbitmq,auth}.js`, `backend/src/workers/{orderWorker,syncWorker,reconcile}.js`, `backend/src/lua/reserve_stock.lua`, `backend/Dockerfile`, `backend/package.json`.
- Database: `database/init.sql`, `database/audit.sql`.
- Frontend: `frontend/index.html`, `frontend/app.js`, `frontend/storefront-{state,checkout,ui,screens}.js`, `frontend/styles.css`, other existing CSS, seed images and logo.
- Infrastructure: `nginx/lb.conf`, `nginx/cdn.conf`, `scripts/{backup,recover,init-minio}.sh`.
- Tests: `tests/stress-test.js`, `tests/cdn-stress-test.js`, `tests/e2e/`.
- Backup: any `backups/*.dump`, `backups/*.sha256`, current-project database volumes or MinIO objects **if present**; do not assume old-project resources exist.

### Tasks

- [ ] Confirm the terminal's **current working directory** is the intended Flash Sale project and inspect its actual files. Do not inspect the old project path or GitHub to locate a baseline.
- [ ] Record a sanitized source-file manifest and SHA-256 hashes of key local files, or `git status` / `git diff` if local Git metadata already exists. Optionally create a local snapshot **within a dedicated backup directory outside the editing target**; no old archive is required.
- [ ] Inspect local source for symlinks, suspicious scripts, embedded secrets, and oversized dependency folders. Do not copy `.env` secrets into reports or include dumps in version control.
- [ ] Record current Compose services, local ports, local volumes **if any**, routes, database tables, and test commands; do not execute startup scripts with unknown side effects.
- [ ] Prepare safe sample environment files and `.gitignore` for dumps, ledgers, logs and local secrets, using placeholders rather than real secrets.
- [ ] Use a clearly scoped Compose project name for the current application's development stack; for DR create a **distinct disposable test project** with synthetic data. Since the old project containers/volumes were removed, no old-project cleanup or recovery is required.
- [ ] Preserve or archive only legacy components **present in this current source tree** (Redis/RabbitMQ/worker files) so they can be reviewed during migration. Do not fetch them from elsewhere.
- [ ] Run static JS syntax checks; run existing tests only after understanding their side effects. Their results are not evidence of meeting the revised architecture.
- [ ] Ensure this Markdown plan and P1–P5 documents are visible to Codex in the working directory (or a known neighboring docs directory); record approved deviations in checkpoint reports.

### Commands (illustrative; run on local Windows PowerShell with project-specific paths)

```powershell
Get-Location
Get-ChildItem -Force
# If this directory already contains a Git repository, inspect its working tree (read-only):
if (Test-Path .git) { git status --short }
# Inspect current-project backup files if any, without deleting them:
if (Test-Path .\backups) { Get-ChildItem .\backups -File }
# Before Docker changes, validate the intended Compose file:
docker compose -p flashsale-rebuild-p2 config --quiet
# For destructive DR tests use a SEPARATE project, e.g. flashsale-dr-test-<unique-id>.
```

### Exit gate C0

- Current working directory verified; baseline source manifest or local snapshot recorded.
- Secrets excluded from reports/commits; current-project volumes (if any) inventoried and DR test project isolation identified.
- Baseline mismatch/reuse matrix established; no unrelated or destructive cleanup performed.
- Report **C0 PASS only after evidence**. **Default state: PENDING**.

---

## Checkpoint 1 — P1 business foundation: schema, atomic cart checkout, frontend adaptation

**Goal:** Keep the existing visual interface and eight seeded products while replacing queue-based single-item checkout with **one atomic multi-item PostgreSQL transaction**.

### Files to examine/change

| File(s) | Required work |
|---|---|
| `database/init.sql` | Migrate to four-table target. Retain original products' SKU, descriptions, prices, images, flash-sale times and max_per_user. Add seeded demo users/default_address, order header and order items. |
| `database/audit.sql` | Calculate stock consumed from confirmed `order_items` grouped by product; check duplicates, null relations, inconsistent totals. |
| `backend/src/api/server.js` | Replace `/api/flashsale/checkout` queue/Redis flow with synchronous transaction, adapt catalog/order-history endpoints, add diagnostic health/stats endpoints. |
| `backend/src/config/db.js` | Connection pools separated for eventual primary vs standby; bounded pool budgets. P1 may use primary only until P2. |
| `backend/src/config/{redis,rabbitmq,auth}.js`, `backend/src/workers/*`, Lua | Remove dependencies from the active checkout path; retain archived code for rollback until replacement verified. |
| `frontend/storefront-checkout.js` | One POST for entire selected cart, one idempotency key per logical cart, atomic success/failure UI, no queued payment modal. |
| `frontend/storefront-state.js`, `frontend/app.js`, `frontend/storefront-ui.js`, `frontend/storefront-screens.js` | Demo user state, server-sourced read-only address, 3 payment methods; preserve look and cart persistence. Remove login/OTP/card/CVV and actual pay action. |
| `frontend/seed-images/`, `frontend/logo.svg` | Keep original assets; establish Express GET `/assets/...` baseline using byte-identical files before P5. |
| `tests/e2e/*` | Update assumptions: single cart = single order; statuses, user/method, idempotency, stock correctness. |

### Required relational model (minimum)

- `users(id PK, name, default_address)` — seeded demo identities, no customer authentication needed. Existing string-like demo IDs may be mapped to integer IDs by a tested migration; do not leave unvalidated free-form buyers.
- `products(id PK, sku UNIQUE, name, description, price NUMERIC, image_path, initial_stock, stock, max_per_user, sale_start_at, sale_end_at, updated_at)` — preserve all existing useful fields and enforce `stock >= 0`, `price >= 0`.
- `orders(id PK, user_id FK, idempotency_key UUID UNIQUE, request_hash, delivery_address, payment_method, total_amount NUMERIC, status, created_at)` — single header for multiple items; confirmed simulation after commit. Additional fields only when justified.
- `order_items(id PK, order_id FK, product_id FK, quantity > 0, unit_price NUMERIC >= 0, UNIQUE(order_id,product_id))` — price snapshot; optional line total, computed rather than trusted from client.

**Transaction algorithm (must be implemented and tested):**

1. Validate JSON shape, unique/normalized item IDs, seeded user existence, payment enum, product availability window, request key UUID and cart limits.
2. Derive canonical `request_hash`; acquire idempotency guard on primary (database unique constraint with transaction-aware serialization). Same key+same hash returns existing order; same key+different hash returns conflict.
3. `BEGIN`; obtain consistent product rows in **deterministic ascending product ID order** to avoid deadlocks; validate sale period, per-user limit and remaining quantity using authoritative primary data.
4. Atomically decrement all eligible stock; any failed row causes **ROLLBACK of the entire cart**, not a partial sale.
5. Insert one order and all `order_items`, with primary-sourced prices and address snapshot, correct totals, and payment method.
6. `COMMIT` before reporting confirmed success. Keep locks short; handle DB connection failure and rollback safely.
7. Implement idempotent retry after lost response; audit can reconstruct committed orders without replaying extra decrements.

**Business-invariant tests:**

- [ ] Two products in one request produce exactly **one** order and two order_items.
- [ ] If the second product is sold out, neither product stock decreases and no partial order remains.
- [ ] High concurrency on final unit yields ≤ available confirmed quantity, no negative stock, no duplicate idempotency records.
- [ ] Exact retry returns same order; conflicting reuse is rejected.
- [ ] Price/total, payment method, address snapshot, order history, and seeded user are correct.
- [ ] Product `max_per_user` behavior specified and enforced (test multiple orders across same user).
- [ ] Frontend layout, catalog graphics and cart controls remain functional on mobile/desktop.
- [ ] Routes retain agreed `/api/` prefix. No checkout requires customer token or card data.
- [ ] No user data, address, payment/card data or credentials unnecessarily written to public logs.

### Exit gate C1

Unit, integration and browser tests pass for complete-cart atomicity, retries, status codes, inventory equation (`initial_stock - stock = SUM(confirmed order_items.quantity)` in no-restock dataset), and UI. P1 screenshots are collected. **Do not run dependent production-like scaling or DR acceptance tests until C1 correctness passes; continue safe independent code preparation during the same `/goal` session if C1 cannot yet pass.**

---

## Checkpoint 2 — P2 five-container deployment, primary/standby and routing

**Goal:** Deliver exactly five running application/database containers in the core P2 deployment, with stateful PostgreSQL primary/standby replication and one public ingress.

### Service topology

```text
Browser :8080
    |
Nginx ingress (1, serves HTML/CSS/JS)
    | API round-robin
Express backend service (2 identical instances; no container_name)
    |                                      |
PostgreSQL PRIMARY (1 writer)  ---WAL---> PostgreSQL R1 STANDBY (read-only)
    ^                                      ^
    +-------- backend checkout -----------+-- backend catalog read/fallback
```

- Compose P2 should define `nginx-ingress`, scalable `backend` service, `db-primary`, and `db-standby` (four service *definitions*, five containers at backend scale=2).
- Use separate app-facing and DB networks; DB ports need not be published to host. Frontend served by ingress; Express serves image bytes via `/assets/...` only until P5.
- Two **distinct** PostgreSQL named volumes. Initialize R1 through physical base backup/streaming replication, not by mounting primary's live data directory twice.
- Preserve persistent orders after recreating container. Do not mistake a successful `pg_isready` for a verified writable/standby database role.
- Bounded connection pools: budget based on max backend instances, primary limit, replica pools and operator reserve. Verify `max_connections`, idle pool behavior, and reconnection after role change.
- Nginx dynamic backend discovery: use supported current Nginx OSS mechanism or a rigorously tested upstream regeneration/reload scheme. Do not hardcode changing backend IP addresses. Confirm actual round-robin via `X-Backend-Id` or equivalent.
- Health semantics: `/api/live` process live; `/api/ready` may remain healthy for allowed degraded read mode; `/api/health` returns 503 for unavailable checkout. Do **not** blindly retry a non-idempotent POST at ingress; rely on client key+server uniqueness.
- Catalog reads from standby R1 if healthy and replay lag acceptable; fallback to primary with evidence (`X-Read-From` or logs). Order-after-checkout reads from primary.

### File focus

`docker-compose.yml`, new overlay files as needed, `backend/Dockerfile`, `backend/src/config/db.js`, `backend/src/api/server.js`, `nginx/lb.conf`, `database/` initialization scripts, `.env.example`, backend graceful shutdown/lifecycle hooks, `README.md`.

### Tests / screenshots

- [ ] `docker compose config --quiet`; 5 containers and only intended ports, no Redis/RabbitMQ/MinIO/edge in P2 deployment.
- [ ] Both backend IDs observed in ingress API traffic; one backend failure does not interrupt all API requests.
- [ ] `pg_is_in_recovery()` is false on primary, true on standby; streaming status and lag recorded.
- [ ] GET `/api/products` reads from standby, fallback to primary after standby failure; checkout/order GET use primary.
- [ ] Product images `/assets/...` still originate from Express; frontend served by Nginx; no hardcoded port 8081.
- [ ] Database files survive safe container recreate (volume remains), with order data unchanged.
- [ ] Explicitly report single Nginx and single Docker host as remaining single points of failure.

### Exit gate C2

P2 healthy five-container topology and runbook + screenshots exist, app functionality C1 intact, no fabricated automatic primary failover. Proceed only after role/fallback/volume evidence is checked.

---

## Checkpoint 3 — P3 autoscaling, k6 stress tests and capacity analysis

**Goal:** Demonstrate **which subsystem actually scales**, whether scaling improves performance, how DB replicas are safely provisioned, and where the primary write bottleneck remains.

### Backend scaling controller

- [ ] Minimum 2, maximum 6 identical Express instances. Control plane is outside customer request path, uses Docker/Compose and runtime metrics, not an HTTP proxy.
- [ ] Default *proposal* for experiments: sample every 5 s; scale out if backend CPU ≥75% sustained 30 s; scale in CPU ≤25% for 180 s; cooldowns 60 s out / 120 s in; step one instance. Tune only with documented evidence; CPU alone is insufficient.
- [ ] Include queueing/latency/5xx/DB lock/connection guardrails, host CPU/memory guardrails, startup grace, scale-in drain and availability checks.
- [ ] Verify new instances appear in Nginx routing and removed ones stop receiving requests. Record trigger, request, container-ready, routing-ready, and drain durations.

### PostgreSQL read replica control

- [ ] R1 permanent, R2/R3 optional; independently managed data volumes and replication identity; max three healthy standby replicas, exactly one writer.
- [ ] Scale-out requires sustained catalog pressure (candidate: replica CPU ≥70% **and** catalog p95 ≥250 ms over 45 s), healthy primary, sufficient disk/memory, WAL/catchup readiness and explicit eligible-read pool membership. These are hypotheses, not proven targets.
- [ ] New R2/R3 physical standby initialization, unique replication resources, max WAL sender/slot budget, catchup and eligibility check are all tested. Starting a blank PostgreSQL container does **not** count as replica scaling.
- [ ] On scale-in: remove from read routing, drain active connections, stop optional standby, manage WAL slot/retention safely. Never scale in R1. Freeze scaling during DR and after primary loss.
- [ ] Compare **reactive** provisioning with **proactive** startup before scheduled sale; document the slower replica initialization lifecycle.
- [ ] Test catalog fallback to primary if all standbys unavailable and explicitly limit load; no checkout writes routed to standby.

### Required k6 workload matrix

The four classroom VU tiers are **10, 100, 500, and 1,000 VUs**, each running for **1–3 minutes** per required scenario (document chosen exact duration and why). Four illustrative **API request ratios** (not industry statistics): browsing 90:10, mixed 70:30, opening 40:60, checkout saturation 10:90 (`GET /api/products` : `POST /api/flashsale/checkout`). A checkout is one logical order request containing `items[]`, not one POST per cart item.

| Test | Fixed vs scaled? | Traffic | Evidence |
|---|---|---|---|
| P3-T01 | Fixed 2 backends / R1 | 10–1,000 VUs, baseline | endpoint p95, throughput, error, CPU |
| P3-T02 | Backend auto 2–6 | Same read-heavy load | backend count timeline and marginal gains |
| P3-T03 | R1 vs R1+R2 vs R1+R2+R3 | Catalog-heavy | read throughput, p95, CPU/IO and replication cost |
| P3-T04 | Fixed vs scaled | Mixed 70:30 | effect on catalog and write paths |
| P3-T05 | Fixed vs scaled | Opening rush 40:60 | scale reaction time, write contention |
| P3-T06 | Fixed vs scaled | Checkout-heavy 10:90 | primary saturation vs backend scaling |
| P3-T07 | High stock / limited stock | Concurrent checkout | valid SOLD_OUT vs technical errors, stock proof |
| P3-T08 | Analytical, not executed at 1M | One million visitors/10 min | demand-vs-measured-capacity model |
| P3-T09 | Proactive vs reactive | Scheduled read surge | replica readiness lag and effect |
| P3-T10 | Instance/standby failure under load | Resilience | routing fallback, 5xx timestamps |
| P3-T11 | Burst arrival-rate model | Short peak | offered load vs processed load |
| P3-T12 | Same logical checkout retried | duplicate/idempotency | one order only, consistent ACK |

Capture requests per second, successful orders/s, p50/p95/p99 per endpoint, unexpected technical 5xx/timeouts, expected 409, rate-limit 429, first unexpected error timestamp, backend count, replica count, CPU/memory/disk, primary lock waits/connections, replica lag, accepted vs rejected checkout, and stock-integrity audit. **Do not interpret 1,000 VUs as 1,000 RPS.** k6 generator consumes local resources; note colocated-test limitations.

### 1M demand analysis (illustrative assumptions only)

- One million *visits* within 600 s ≈ **1,667 arrivals/s**.
- At two catalog GET per visit ≈ **3,333 read requests/s average**.
- At 10% checkout attempts over 600 s ≈ **167 checkout attempts/s average**.
- If 100,000 checkout attempts occur in 60 s ≈ **1,667 POST/s burst**.
- Contrast these *required rates* with **measured** throughput/p95/errors from local tests and provide a capacity gap. Analyze 10 failure modes and mitigations: Nginx ingress saturation, backend CPU, catalog-read saturation, primary writes, hot-stock row lock contention, DB connection exhaustion, WAL lag/replica fanout, overselling, retry storms, and shared-host resource contention. Do not claim the one-laptop deployment can serve 1M concurrent users.

### Files / exit gate C3

Work mainly in `tests/stress-test.js` (refactor), new k6 variants, controller scripts and metrics, `backend/src/config/db.js`, `nginx/lb.conf`, Compose overlays, report templates. Gate: reproducible 10/100/500/1000 VU results, actual scale behavior, DBA replication eligibility, and written bottleneck evidence. If hardware prevents specific tests, report blocked/incomplete—not PASS.

---

## Checkpoint 4 — P4 backup, DR-T01 promotion, DR-T02 restore and transaction auditing

**Goal:** Fulfill the lecturer-assigned primary-deletion DR Test while preserving separate operational standby failover, objective RTO/RPO measurement, and acknowledged-order integrity.

### Backup job

- [ ] Adapt `scripts/backup.sh`: scheduled `pg_dump --format=custom` to a host-mounted directory **outside all DB volumes**, preferably 15-second initial cadence configurable by environment; ensure overlapping runs are prevented and duration/jitter are logged.
- [ ] Publish backups atomically with `.dump`, `.sha256`, `.meta.json` (include snapshot start, completion, DB identity, schema/source, archive version and size). Verify `pg_restore --list`, hash, and test-restorability; never select partial/latest-in-progress files.
- [ ] Define safe retention for complete validated sets, fallback to previous backup, and fresh-volume restore path. Do not delete any current-project backup that was not created as disposable synthetic test data.
- [ ] State explicitly: even 15 s dump frequency **does not guarantee** RPO ≤60s; asynchronous WAL may also have data loss on failover.

### DR-T01 — failover (not a substitute for mandatory restore)

1. Healthy primary, R1 and any R2/R3; start checkout workload and external ACK ledger.
2. Identify and verify the exact primary container ID in the fresh disposable project created for this `/goal`; confirm Compose ownership labels, synthetic data, backups and containment. No additional checkpoint approval is required for this strictly isolated disposable injection; existing-resource targets remain forbidden.
3. Forcibly fail primary; **fence** old instance and disable auto-restart as writable. Suspend backend/DB scaling controllers.
4. Inspect WAL/replay progress of candidates; promote an eligible standby **manually**, not by static R1 numbering.
5. Repoint/reconnect backend pools, verify `pg_is_in_recovery()=false` on new writer and only one writable primary; old primary cannot rejoin writable.
6. New real checkout + full audit; calculate observed RTO/RPO, missing ACK and partial failures; then rebuild standby capacity.

### DR-T02 — mandatory lecturer scenario: forced primary-container deletion + backup restore

1. Use a **separate disposable Compose project and volumes**, validated dump and independent ledger. Preserve any real current-project backups and files.
2. Start sustained k6 **`POST /api/flashsale/checkout`** with multi-item payloads; log every confirmed order's key, order ID, item quantities, ACK timestamp and response classification to host-side append-only file.
3. Record baseline stock and current validated backup before injection. Verify the primary container ID, attached data volume(s), Compose labels, synthetic dataset and project name all belong exclusively to the fresh disposable test stack created by this run; if any condition fails, mark the injection BLOCKED and do not alter the target.
4. Force-remove the **primary container** while checkout traffic is active. Record injection timestamp, first failures, and T0 (confirmed transactional outage according to DRP).
5. Isolate the original primary volume from this test. **Do not** simply restart old container on intact data; **do not** promote standby as the recovery source in DR-T02.
6. Create a **fresh** primary data volume and restore the selected verified `.dump`. Record checksum, snapshot boundary, restore logs, and isolation evidence.
7. Repoint backend to the new writer, ensure safe replication/fencing, new successful real checkout, and full consistency audit. T1 is only after documented business recovery condition is met.
8. Audit acknowledged orders missing **before any replay/reconciliation**. If reconciliation is designed, run it separately and preserve pre-replay RPO evidence; never erase original loss.
9. Restore standby redundancy and controller readiness; generate a separate incident report with RTO, RPO, status PASS/FAIL/NOT VERIFIED, logs and screenshots.

### Business integrity audit and timing

- `T0`: confirmed transactional outage (two consecutive failed full-service checks as agreed), **also log actual injection timestamp** to avoid hiding detection delay.
- `T1`: new checkout succeeds and mandatory transactional audit passes; record time redundancy returns separately.
- `RTO = T1 - T0`, target **≤300 s**; label actual test duration. Do not claim success before evidence.
- `RPO` requires a verified recoverable transaction boundary, actual backup snapshot time, and missing acknowledged-order analysis, target **≤60 s**; distinguish last backup completion from snapshot start.
- Audit: `stock >= 0`, `initial_stock - stock == SUM(confirmed order_items.quantity)` without restock/cancel; uniqueness of idempotency_key, no partially committed orders, correct items and totals, check acknowledged vs recovered ledger.
- A successful DB consistency check **alone** does not prove acknowledged orders were preserved. A missing ACK may mean actual transaction loss; report the count and timestamps.
- Include failure scenarios backend 1 down, both backends down, ingress down, one standby down, primary down, all DB nodes down, simulated Docker stack loss. These do not prove physical-host disaster resilience.

### File focus / exit gate C4

Refactor `scripts/{backup,recover}.sh`, add or update DR orchestration and ledger/audit tools, P4 k6 workload, Compose disposable DR overlays, PostgreSQL replication/fencing config, incident report. Gate: **both** DR-T01 and DR-T02 executed with distinct evidence and measured objective outcomes, even if targets fail; never declare PASS if required backup restore was replaced by promotion.

---

## Checkpoint 5 — P5 MinIO origin, two CDN cache edges, fair before/after benchmarks

**Goal:** Keep the existing MinIO origin and real Nginx `proxy_cache`, extend to two independent edge instances with the same ingress, and demonstrate genuine edge caching/performance.

### File/architecture decisions

- Preserve `scripts/init-minio.sh`, `frontend/seed-images/`, logo and existing MinIO volume. Adapt scripts to upload **versioned** product images, banners and branding (e.g. `product-images/<name>-v2.webp`, `banners/...`, `branding/...`) into a clearly identified public-read object bucket, with admin-only write and manifest/hash.
- MinIO runs as **one origin** (object store, persistent volume). Do not replace it with a static Nginx file origin. Add `cdn-edge-1` and `cdn-edge-2` as genuine Nginx reverse-proxy caches with **separate cache volumes**. Both retrieve the original object via correct internal MinIO bucket path and Content-Type metadata.
- Browser traffic uses the **same** `http://127.0.0.1:8080/assets/...` path. Nginx ingress forwards to one healthy edge. `frontend/storefront-state.js` currently builds `:8081` URLs: replace with same-origin `/assets/...`; no browser dependency on internal MinIO credentials or direct 8081.
- The **pre-CDN control** must serve the **same image bytes via Express** at `/assets/...`; the after-CDN route serves those bytes via Edge → MinIO on MISS. Comparing GET `/api/products` to an image is invalid. Do not compare cache edge to raw MinIO and call that before-CDN Express baseline.
- Reuse `nginx/cdn.conf` real `proxy_cache_path`, `proxy_cache`, `proxy_cache_valid`, `$upstream_cache_status`, and `proxy_cache_use_stale` where justified. Initial demonstrator: TTL **5 minutes**, `max_size=100m` per edge, inactive **30 minutes**, `proxy_cache_lock` and unique edge identity header. Real `HIT/MISS/EXPIRED/STALE/...` only; never hardcode `X-Cache-Status: HIT`.
- A two-edge warm-cache benchmark must warm **both edges**; requests may MISS separately. Record origin GET request counts, bytes, cache hit ratios and cache capacity/evictions.
- Origin failure: previously cached assets may remain available according to tested stale policies, while uncached files fail. Both-edge failure: test a documented GET-only ingress fallback to MinIO if configured; measure degraded performance, don't promise zero failed requests.
- MinIO original objects and manifest are **outside** PostgreSQL pg_dump. Define separate origin asset snapshot/restore for the P5 file-recovery test. One laptop remains a common failure domain.

### Required P5 tests (minimum)

| Test | Condition | Required result/evidence |
|---|---|---|
| CDN-T01 | Express before CDN | Same URL/bytes, baseline RPS, p95, errors, backend CPU |
| CDN-T02 | Cold cache Edge 1 & 2 | Actual MISS per edge and logged MinIO GET |
| CDN-T03 | Warm cache Edge 1 & 2 | Actual HIT ratio, RPS, p95, reduction in MinIO GET |
| CDN-T04 | TTL expiry | EXPIRED/revalidation/MISS as actually observed, not assumed |
| CDN-T05 | Edge 1 fails | Edge 2 takes eligible asset requests; report 5xx during transition |
| CDN-T06 | MinIO origin down | Cached content availability; uncached failure handling |
| CDN-T07 | Versioned asset update | v2 URL returns new bytes; v1 remains stable until retirable |
| CDN-T08 | Cache capacity/eviction | Disk use, evictions, new MISS and source object retained |
| CDN-T09 | 10, 100, 500, 1000 VUs | Same files before/after with controlled duration, throughput and errors |
| CDN-T10 | Assets during checkout | Report checkout latency and primary lock/CPU contention separately |
| CDN-T11 | Both edges fail | GET-only origin fallback or documented outage, measured |
| CDN-T12 | Asset origin snapshot/restore | File hash/manifest, version consistency, bucket recovery |

Do not claim CDN improves checkout DB TPS without measurements. Static asset delivery reduces origin/Express file requests but the shared Docker host still has finite bandwidth, CPU and storage. One million visits are **an analytical model**, not tested CDN geographic scale.

### File focus / exit gate C5

`docker-compose.p5.yml`/Compose overlays, `nginx/cdn.conf`, `nginx/lb.conf`, `scripts/init-minio.sh`, new upload/snapshot scripts, `frontend/storefront-state.js`, `tests/cdn-stress-test.js`, k6 report tooling, asset manifest. Gate: both edges cache independently, MinIO original objects verified, consistent public URLs, failure tests and **valid** before/after asset benchmarks with real cache status.

---

## Checkpoint 6 — Integration verification, doc synchronization, evidence and handoff

**Goal:** Verify all requirements together, ensure no regression of P1–P5 business invariants, and produce factual evidence and final documentation.

### Required complete checks

- [ ] Re-read revised DOCX documents, initial P1 DRP and editable diagrams. Update any filenames, API paths, actual Compose service names and environment variables to match tested implementation (do not silently change RTO/RPO objectives or essential process rules).
- [ ] Run static checks, unit/integration/e2e, database migration/seed reproducibility, Compose configuration and actual Docker smoke testing.
- [ ] Verify all frontend flows: catalog images, eight seeded products, multi-item cart, demo identity/address, simulated payment, one order, history, invoice/confirmation, mobile layout. No mandatory login, real card/CVV or payment gateway.
- [ ] Verify no stock below zero, no duplicate logical order from same key, no partial-cart commit, retry safety; audit source is primary.
- [ ] Verify P2 5-container profile, read standby/fallback, backend round-robin and persistent DB volume.
- [ ] Verify P3 10/100/500/1000 VU tests (1–3 min), four request mixes, DB replica lifecycle, backend scaling logs, correct error classification, 10 bottlenecks with measured constraints, analytical 1M model.
- [ ] Verify P4 two distinct DR tests, backup triplets and fresh-volume restore, non-rewritten ACK ledger, actual T0/T1/RTO/RPO and failure cases.
- [ ] Verify P5 MinIO, asset upload, 2 independent real cache edges, same-origin `/assets` URLs, before/after bytes and metrics, HIT/MISS/TTL/eviction/edge failover.
- [ ] Check only intended localhost port(s) exposed. No credentials or binary dumps in repository; add safe sample env and README instructions.
- [ ] Prepare per-meeting screenshots, commands, logs, sanitized metrics/JSON, versioned DOCX, editable Draw.io, and commit-ready change summary. **Do not push without user approval.**

### Evidence conventions

Use suggested relative output directories (adapt as needed): `results/p1/`, `results/p2/`, `results/p3/`, `results/p4/`, `results/p5/`, and `docs/evidence/`. Store only sanitized reports; exclude secrets and raw personally identifiable data. Each result includes UTC+local timestamp, exact command, Compose project, revision/build identifier, environment, test scenario, objective, observed result, evidence path, PASS/FAIL/BLOCKED. A screenshot is evidence of a state, not a substitute for an automated assertion.

### Exit gate C6

All required acceptance tests are **executed and honestly reported**. Any unmet objective (especially RTO/RPO, replicas, 1,000 VUs, CDN failure) is labeled FAIL or BLOCKED with corrective action. Documents, diagrams and code describe the same architecture, and all Git operations remain under the user’s later manual control; do not push or commit as part of this goal.

---

## Dependency graph and execution order

```text
C0 (local baseline inventory & safe test isolation)
  -> C1 (transaction/schema/UI) 
     -> C2 (5-container primary/standby)
        -> C3 (k6, autoscaling, replica lifecycle)
           -> C4 (backup, promotion, mandatory restore)
              -> C5 (MinIO 2-edge CDN)
                 -> C6 (all-in-one verification and documentation)
```

**Checkpoint gates remain sequential validation checkpoints in one autonomous run; no user confirmation is needed between them. Keep local changes reviewable without making commits unless separately authorized.** Retest C1's business invariants after every infrastructure change. P5 may reuse existing MinIO scripts early for asset preparation without activating extra containers in P2.

## Checkpoint progress tracker

| Checkpoint | Status | Evidence required before PASS |
|---|---|---|
| C0 — Local baseline & test isolation | [PASS](../FlashSale_Original_vs_Current_Source_Audit.md) | Supplied SHA-256 source comparison, local inventory and isolated test-project boundaries |
| C1 — P1 business foundation | [PASS](../results/checkpoints/C1.md) | Atomic multi-item tests, UI screenshots, updated schema and audit |
| C2 — P2 containerization | [PASS](../results/checkpoints/C2.md) | 5 services instances, role/replication, persistence and routing proofs |
| C3 — P3 stress/scaling | [PARTIAL](implementation-review/C3_PERFORMANCE_AUTOSCALING_FINAL.md) | k6 tiers, scaling timeline, DBA replication metrics, 1M capacity model |
| C4 — P4 disaster recovery | [PARTIAL](implementation-review/C4_DISASTER_RECOVERY_FINAL.md) | Independent DR-T01/DR-T02, measured RTO/RPO, integrity ledger |
| C5 — P5 CDN | [PARTIAL](implementation-review/C5_REGRESSION_VERIFICATION.md) | MinIO origin, 2 cache edges, true cache states, valid benchmarks |
| C6 — Final acceptance | [PARTIAL](implementation-review/C6_FINAL_ACCEPTANCE.md) | Full regression report, synchronized docs, evidence index |

**Do not set PASS based on writing code or completing a design document alone. A BLOCKED result at one checkpoint does not end this single `/goal` run unless continued work would threaten the baseline.**

## Codex checkpoint report template (write to disk; do not stop the `/goal`)

```markdown
### Checkpoint Cn — [title]
**Status:** PASS / PARTIAL / FAIL / BLOCKED
**Files changed:** [paths; include migrations and docs]
**Architecture decisions:** [what was preserved, changed, or intentionally deferred]
**Commands actually executed:** [exact commands]
**Tests and observed results:** [pass/fail counts, metrics, limitations]
**Acceptance criteria:** [one row per criterion with evidence link/path]
**Data and safety:** [current-project real data preserved? disposable test volumes scoped? secrets omitted?]
**Known risks/deviations:** [no invented success]
**Next action:** [automatically continue to the next checkpoint; if scoped test deletion is unsafe, mark BLOCKED and proceed with safe work]
```

## Document inventory and source-of-truth rule

The revised package contains:

- `P1_Spesifikasi_Arsitektur_FlashSale_v2.3.docx`
- `P1_DRP_Awal_FlashSale_v2.3.docx`
- `P2_Spesifikasi_Arsitektur_FlashSale_v1.2.docx`
- `P3_Spesifikasi_Arsitektur_FlashSale_v1.2.docx`
- `P4_Spesifikasi_Arsitektur_FlashSale_v1.2.docx`
- `P5_Spesifikasi_Arsitektur_FlashSale_v1.2.docx`
- `Audit_Adaptasi_Baseline_FlashSale_v1.0.docx` (reference comparison; actual current local files govern implementation)
- Five editable Draw.io diagram files, including unified evolution.

If code and design disagree, **first classify** the issue: (A) mandatory lecturer requirement, (B) core business/consistency invariant, (C) implementation choice, or (D) test parameter. Never weaken A or B to fit legacy code; for C/D, change the document or code using the simplest testable option, and record the reasoning. For this project, keeping MinIO as origin, eight product metadata rows, the UI styling and existing `/api/` routes are **approved C-level adaptations**. Single-transaction checkout, PostgreSQL replication, actual backup restoration and genuine CDN caching remain **A/B-level requirements**.
