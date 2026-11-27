# Finalization & Closure Ledger (`Z0–Z7`) — TEDUH Elastic Multi-Site Flash Sale E-Commerce

- **Project Identity:** TEDUH Flash Sale E-Commerce — Cloud Computing, Kelompok 1, Program Studi Sistem Informasi, UIN Sunan Ampel Surabaya, Semester 5 (Dosen Pengampu: Pak Yasin).
- **Historical Git Baseline:** `master` @ `81109fa05755ca1690746e04592b43ed0bfff215` (all work local; **no commits, no push, no PRs, no changes to protected `rapid-mind` / `manajemen-kost` or `backups/*.dump`**).
- **Host / Docker Envelope:** Windows 11, Intel Core i5-12450HX, 32 GB physical RAM, Docker Desktop WSL2 allocated `12` logical processors / `15.48 GiB` RAM.

---

## Checkpoint Summary Matrix

| Checkpoint | Status | Start UTC | End UTC | Primary Deliverable / Verification Link |
|---|---|---|---|---|
| **Z0** | **PASS** | `2026-11-26T13:34:17Z` | `2026-11-26T13:38:00Z` | `z0-sha256-inventory.json` (`repo: results/multisite/z0-inventory/z0-sha256-inventory.json`) |
| **Z1** | **PARTIAL (`C10`)** | `2026-11-26T13:38:00Z` | `2026-11-26T13:40:00Z` | `C10.md` (`repo: docs/multisite-redesign/checkpoint-evidence/C10.md`) · [f1-summary.json](../evidence/f1-summary.json) |
| **Z2** | **PASS** | `2026-11-26T13:38:00Z` | `2026-11-26T13:40:00Z` | [10_ONE_MILLION_CAPACITY_MODEL.md](10_ONE_MILLION_CAPACITY_MODEL.md) · [f2-1m-model.json](../evidence/f2-1m-model.json) |
| **Z3** | **PASS** | `2026-11-26T13:38:00Z` | `2026-11-26T13:41:00Z` | `C11.md` (`repo: docs/multisite-redesign/checkpoint-evidence/C11.md`) · [r4-dr-verification.json](../evidence/r4-dr-verification.json) |
| **Z4** | **PASS** | `2026-11-26T13:41:00Z` | `2026-11-26T13:49:12Z` | [TEDUH_MULTI_SITE.drawio](../diagrams/TEDUH_MULTI_SITE.drawio) · 12 rendered PNGs (`diagram_01`–`diagram_12`) inspected cleanly |
| **Z5** | **PASS** | `2026-11-26T13:49:12Z` | `2026-11-26T13:51:28Z` | Unit (`1/3`), `verify-c4`, Chrome E2E (`4.92s`), `db-scaler` daemon audit, `verify-c13-final`, & [FINAL_DEMO_RUNBOOK.md](FINAL_DEMO_RUNBOOK.md) |
| **Z6** | **PASS** | `2026-11-26T13:51:28Z` | `2026-11-26T14:02:36Z` | [01–06 Reports (.docx)](../reports/) · [Oral Defense Guide](FINAL_ORAL_DEFENSE_GUIDE.md) · [Evidence Index](FINAL_EVIDENCE_INDEX.md) · [Consistency Matrix](FINAL_REPORT_CONSISTENCY_MATRIX.md) |
| **Z7** | **PASS** | `2026-11-26T14:02:36Z` | `2026-11-26T14:10:00Z` | Word COM PDF inspection (37 total pages across `01–06`, `0` blank/broken pages), [final-submission/](../README.md), & `TEDUH_MultiSite_Final_Submission.zip` (`repo: docs/multisite-redesign/TEDUH_MultiSite_Final_Submission.zip`) |

---

## Z0 — Current Implementation & Evidence Inventory (`PASS`)
- **Started / Ended UTC:** `2026-11-26T13:34:17Z` -> `2026-11-26T13:38:00Z`
- **Source Baseline & Hashes:** `HEAD = 81109fa05755ca1690746e04592b43ed0bfff215`, `10` modified tracked files, **`774` non-secret project/evidence files** hashed via SHA-256 into `results/multisite/z0-inventory/z0-sha256-inventory.json` (excluding `.env*` secrets, `node_modules`, `__pycache__`, `.dump`, `.k6.json`, `.ndjson`, and temporary render directories).
- **Executed Verification & Live Findings:**
  - `docker ps -a`: **`31/31` `teduh-multisite-*` containers running `(healthy)`**; **`10/10` protected containers** (`6` `rapid-mind-*`, `kost-nginx`, `laravel-api`, `kost-db`, `frontend`) untouched in `exited` state.
  - PostgreSQL shards `a, b, c`: all 3 report `streaming|sync` (`pg-a-j -> pg-a-s`, `pg-b-s -> pg-b-j`, `pg-c-j -> pg-c-s`), `db-scaler.cjs observe` shows `PROTECTED`, `standbyFenced: false`, `replLagBytes: 0`.
  - Pgpool-II (`pool-{a,b,c}-{j,s}`): `port = 5432`, `process_management_mode = dynamic` (`num_init_children = 64`, `min_spare_children = 12`, `max_spare_children = 24`, `max_pool = 2`), `SHOW pool_nodes` shows both primary (`up|primary`) and standby (`up|standby`).
  - Redis Sentinel (`redis-sentinel-{j,s,r}`): master name **`teduh-sessions`**, `CKQUORUM: OK 3 usable Sentinels`, active master `172.24.0.4:6379`.
  - Storefront & Audit (`/api/health`, `/api/stats`): `writable: true`, `orders: 1`, `items: 2`, `spendableTotal: 938`, `soldTotal: 2`, `negative_stock: 0`, `stock_mismatches: 0` (exact post-E2E canonical conservation from `940` initial rights).
  - Scheduled backups: `.multisite-recovery/teduh-multisite/scheduled/latest.json` (`sched-20261126T133443Z`, `activeBackedUp: 3, verified: 3`).
- **Discovered Discrepancy & Correction:** Cleaned stale temporary `results/multisite/tmp-drawio-html/` directory; confirmed `db-scaler` daemon spawned by prior closed tool shell terminated on subshell exit (requires interactive shell or daemon keeper; documented for Z5). Confirms student team names `Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho` exist in `docs/P1_..._v2.3.docx` while individual NIMs do not appear in repository files (explicit editable NIM placeholders to be preserved).
