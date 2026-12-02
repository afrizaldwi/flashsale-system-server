# TEDUH Flash Sale E-Commerce — Elastic Multi-Site Sharded Architecture (Revision 2)

TEDUH is a local Docker Desktop implementation of an **Elastic Multi-Site Sharded Flash Sale E-Commerce** platform (Cloud Computing — Kelompok 1, Sistem Informasi, UIN Sunan Ampel Surabaya). It preserves the full 8-SKU flash sale storefront (`940` total stock units), seeded buyer identities with read-only delivery address snapshots, atomic 1–8 line multi-item cart checkout, simulated payments (`QRIS`, `VA`, `E_WALLET`), PostgreSQL decimal pricing, and same-origin versioned assets.

> **Historical Legacy Manifests:** Historical single-primary files ([docker-compose.legacy-single-primary.yml](docker-compose.legacy-single-primary.yml), `docker-compose.p3.yml`, `docker-compose.p4.yml`, `docker-compose.p5.yml`) are retained **strictly as historical evidence**. The promoted default architecture in `docker-compose.yml` uses Revision 2 multi-site sharding with **3 default shards (`a, b, c`)**, configurable `min=2` and resource-bounded `max=4+`.
>
> **Single Physical Host Boundary:** Simulated `site-j`, `site-s`, and `recovery` zones run on a single Windows 11 Docker Desktop WSL2 host with separate Compose service labels, networks, and named volumes. They validate distributed logic, fencing, replication, and isolation, **not** true physical geographic disaster independence.

---

## Architecture Overview (`N = 3` Default = `31` Containers)

- **Global Entry:** `global-router` (`nginx:1.28-alpine`, `127.0.0.1:8080`, `backlog=4096`, `keepalive 256`) routes health-aware traffic between `ingress-j` (Site J) and `ingress-s` (Site S).
- **Stateless App Tier:** `backend-j` and `backend-s` (`2+2` default, `1–4` per site scalable) run `SHARDING_MODE=multisite`, caching `topology-manifest.json` (`250ms` + instant reload) without querying a central DB registry on the checkout hot path.
- **Database Sharding Tier (`a, b, c` + dynamic `d..n`):**
  - **PostgreSQL 16 + Synchronous Standby:** `pg-a-j` (**Pri A**) ↔ `pg-a-s`, `pg-b-s` (**Pri B**) ↔ `pg-b-j`, `pg-c-j` (**Pri C**) ↔ `pg-c-s` (`FIRST 1` synchronous streaming replication in `PROTECTED` mode).
  - **Per-Site Pgpool-II v4.6:** `pool-{shard}-{j,s}` (`num_init_children=64`, `max_pool=2`) separates `teduh-writer` (primary) from `teduh-catalog` (eligible standby). Autonomous Pgpool failover is disabled in favor of fenced coordinator authority.
  - **Ownership & Idempotency:** Fixed `4,096` virtual buckets map buyer ownership `(buyer_id * 37) mod 4096` and raw UUID key bindings `uint32_be(sha256(uuid)) mod 4096`, with disjoint `10^12` per-shard order sequences and escrowed stock conservation.
- **Session & Catalog Cache:** Shared replicated `redis-session-{j,s}` monitored by 3 Sentinels (`j, s, r`, quorum `2`) + disposable per-site `redis-cache-{j,s}` (`500 ms` TTL, single-flight coalescing, graceful `BYPASS` fallback).
- **Dual-Origin Assets & CDN:** Independent origins `minio-j` and `minio-s` populated with SHA-256 verification by `asset-admin`, fronted by bidirectional `edge-j` and `edge-s` Nginx caches (`5m` TTL, `100m` LRU) and Express fallback.
- **Recovery / Control Zone (`teduh.site=recovery`):** `recovery-backup` (physical `pg_basebackup`, `pg_dump -Fc`, continuous WAL `/recovery-wal`, SHA-256 cut manifests) + external controllers ([ha-coordinator.cjs](scripts/multisite/ha-coordinator.cjs), [db-scaler.cjs](scripts/multisite/db-scaler.cjs), [live-migration.cjs](scripts/multisite/live-migration.cjs), [backend-scaler.cjs](scripts/multisite/backend-scaler.cjs), [backup-manager.cjs](scripts/multisite/backup-manager.cjs)).

---

## Default Startup (Promoted Revision 2 Multi-Site Stack)

1. Copy `.env.example` (or `.env.multisite.example`) to `.env.multisite.local` and set strong local credentials for PostgreSQL, Redis, and MinIO. Keep `SESSION_SYNTHETIC_BUYERS=no` for clean storefront use.
2. Validate config and start the default 3-shard deployment:

```powershell
node scripts/multisite/stack.cjs config
node scripts/multisite/stack.cjs up        # starts containers, recovery-backup scheduler, and db-scaler daemon (use --no-daemon to skip)
node scripts/multisite/stack.cjs ps        # shows containers plus db-scaler daemon & scheduled backup state
docker compose --env-file .env.multisite.local -p teduh-multisite -f docker-compose.yml -f .multisite-runtime/teduh-multisite/docker-compose.shards.generated.yml --profile asset-ops run --rm asset-admin upload
node scripts/multisite/bootstrap-shards.cjs --open-window
```

3. Open Storefront at `http://127.0.0.1:8080` and Monitoring Dashboard at `http://127.0.0.1:8080/monitor.html`.

Direct Compose equivalent (after `node scripts/multisite/stack.cjs init`):
```powershell
docker compose --env-file .env.multisite.local -p teduh-multisite -f docker-compose.yml -f .multisite-runtime/teduh-multisite/docker-compose.shards.generated.yml ps
```

---

## Configuring `N`, Controller Policy & Resource Budgets

Set these environment variables in `.env.multisite.local` before initialization or scaling:
- **Shard bounds:** `TEDUH_INITIAL_SHARDS=3` (`2..N`), `TEDUH_MIN_SHARDS=2`, `TEDUH_MAX_SHARDS=4` (tested up to `4` live / `6` manifest on `15.48 GiB` Docker VM; `>64` shards expands `bucketCount` from `4,096` to `65,536`).
- **Backend bounds:** `TEDUH_BACKEND_COUNT_J=2`, `TEDUH_BACKEND_COUNT_S=2` (`backend-scaler.cjs` scales `1..6` per site).
- **DB Scaling Policy (`scripts/multisite/db-scaler.cjs`):**
  - `SCALER_DB_CPU_HIGH_PCT=25`, `SCALER_DB_CONN_HIGH_RATIO=0.12`, `SCALER_ORDERS_PER_SEC_HIGH=6`, `SCALER_TX_LAT_HIGH_MS=25`, `SCALER_LOCK_WAIT_HIGH=2`, `SCALER_SKEW_HIGH_RATIO=1.65` (multi-signal gated; refuses `CPU_ONLY` or `BACKEND_SATURATION`).
  - `SCALER_OUT_TICKS=2`, `SCALER_IN_TICKS=3`, `SCALER_COOLDOWN_MS=6000`, `SCALER_RAM_BUDGET_MB=5200`.

### Operations & Verification Commands

| Operation | Command |
|---|---|
| Inspect cluster scaler decision | `node scripts/multisite/db-scaler.cjs observe` |
| Execute dry-run / live scaler step | `node scripts/multisite/db-scaler.cjs step --dry-run` |
| Scale backends (`J`, `S`) | `node scripts/multisite/backend-scaler.cjs 3 3` |
| Simulate site failover / failback | `node scripts/multisite/ha-coordinator.cjs failover-site site-j` / `recover-site site-j` |
| Create & verify backup cut | `node scripts/multisite/backup-manager.cjs create manual` |
| Browser E2E regression | `$env:BRAVE_BIN='C:\Program Files\Google\Chrome\Application\chrome.exe'; node tests/e2e/run-e2e.js --base-url=http://127.0.0.1:8080` |
| Run isolated DR verification (`teduh-ms-dr`) | `$env:NODE_PATH='backend/node_modules'; node scripts/multisite/verify-c11-dr.cjs` |
| Run scalability benchmark ladder (`10..1000` VU) | `node scripts/multisite/verify-c10-bench.cjs` |

---

## Documentation & Deliverables (`docs/multisite-redesign/`)

- **Governing Specs (`01`–`11`):** Architecture, Sharding, Topology, HA/Fencing, DRP, Scaling, Acceptance, Checkpoint Ledger ([08](docs/multisite-redesign/08_IMPLEMENTATION_CHECKPOINTS.md)), Traceability ([09](docs/multisite-redesign/09_LECTURER_REQUIREMENTS_TRACEABILITY.md)), Capacity Model ([10](docs/multisite-redesign/10_ONE_MILLION_CAPACITY_MODEL.md)).
- **Checkpoint Evidence (`C0`–`C13`):** [docs/multisite-redesign/checkpoint-evidence/](docs/multisite-redesign/checkpoint-evidence/) and [FINAL_CHECKPOINT_MATRIX.md](docs/multisite-redesign/checkpoint-evidence/FINAL_CHECKPOINT_MATRIX.md).
- **Indonesian Academic Reports (`P1–P6`):** [docs/multisite-redesign/reports/](docs/multisite-redesign/reports/) (Markdown & styled `.docx`).
- **Editable Draw.io Diagrams:** [docs/multisite-redesign/diagrams/TEDUH_MULTI_SITE.drawio](docs/multisite-redesign/diagrams/TEDUH_MULTI_SITE.drawio) + standalone `P1–P5` diagrams.
