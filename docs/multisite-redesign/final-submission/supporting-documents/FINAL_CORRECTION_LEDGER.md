# Final Correction, Empirical Capacity & Academic Closure Ledger (`Q0–Q7`)

- **Project:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — Elastic Multi-Site Sharding, `Cand 4a`)
- **Academic Identity:** Mata Kuliah Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5 · Dosen Pengampu: Pak Yasin ([Nama Lengkap & Gelar Dosen])
- **Git Baseline:** `master` @ `81109fa05755ca1690746e04592b43ed0bfff215` (all work local; no commits/push/PRs)
- **Host / Docker Envelope:** Windows 11, Intel Core i5-12450HX, 32 GB RAM, Docker Desktop WSL2 (`12` logical processors, `15.48 GiB` RAM; `C: 20.82 GB free`, `D: 36.26 GB free`)

---

## Checkpoint Summary (`Q0–Q7`)

| Checkpoint | Status | Start UTC | End UTC | Primary Deliverable / Verification Link |
|---|---|---|---|---|
| **Q0** | **PASS** | `2026-11-26T14:34:20Z` | `2026-11-26T14:38:30Z` | `q0-sha256-inventory.json` (`repo: results/multisite/q0-inventory/q0-sha256-inventory.json`) (`5,903` files hashed) · archived pre-Q0 bundle |
| **Q1** | **PASS** | `2026-11-26T14:38:30Z` | `2026-11-26T15:23:55Z` | [q1-summary.json](../evidence/q1-summary.json) (`T1` `1.05M` reqs/`49,923` orders, `T2` `999,958` visitors, `T3` `992,258` in `603.3s` @ `1,667/s`, `T4` `1,500 VU` overload + `940` scarce; all `auditOk: true`) |
| **Q2** | **PASS** | `2026-11-26T15:06:10Z` | `2026-11-26T15:25:06Z` | `C10.md` (`repo: docs/multisite-redesign/checkpoint-evidence/C10.md`) · [10_ONE_MILLION_CAPACITY_MODEL.md](10_ONE_MILLION_CAPACITY_MODEL.md) · [FINAL_CHECKPOINT_MATRIX.md](FINAL_CHECKPOINT_MATRIX.md) (`C10 PARTIAL` preserved, `chart_6` fixed) |
| **Q3** | **PASS** | `2026-11-26T15:06:10Z` | `2026-11-26T15:25:06Z` | `C11.md` (`repo: docs/multisite-redesign/checkpoint-evidence/C11.md`) · [FINAL_REPORT_CONSISTENCY_MATRIX.md](FINAL_REPORT_CONSISTENCY_MATRIX.md) (`preCutOrdersVerified: 0` explained, `DR-S07` `117s` negative control) |
| **Q4** | **PASS** | `2026-11-26T15:06:47Z` | `2026-11-26T15:25:17Z` | [TEDUH_MULTI_SITE.drawio](../diagrams/TEDUH_MULTI_SITE.drawio) (`12` diagrams `diagram_01–12` incl. P1–P5 label fix, `11` charts incl. [chart_11_q1_million_tests.png](../evidence/chart_11_q1_million_tests.png)) |
| **Q5** | **PASS** | `2026-11-26T15:23:55Z` | `2026-11-26T15:27:00Z` | `teduh-ms-q1` removed `-v`; default `teduh-multisite` restored (`31/31` healthy, `1/3` unit, `verify-c4` PASS, Chrome E2E `5,149 ms`, `28/28` MinIO SHA-256, `HIT/HIT`, `daemon` start/tick/stop, `10/10` protected & `backups/*.dump` intact) |
| **Q6** | **PASS** | `2026-11-26T15:27:00Z` | `2026-11-26T15:34:00Z` | **Exact 6 P1–P5 reports** (`5` meetings: `01_P1_Spesifikasi_Arsitektur_Sistem`, `02_P1_Disaster_Recovery_Plan`, `03_P2_Containerization`, `04_P3_Stress_Testing_dan_Autoscaling`, `05_P4_Disaster_Recovery_Test_dan_Restore`, `06_P5_Content_Delivery_Network`, `0` P6 docs) + `6/6` embedded master architecture PNG |
| **Q7** | **PASS** | `2026-11-26T15:31:55Z` | `2026-11-26T15:35:00Z` | Word COM PDF `46`-page visual check (`0` blank/clipped), programmatic `6/6` SHA-256/links check, `MANIFEST.sha256`, & verified portable `TEDUH_MultiSite_Final_Submission.zip` (`repo: docs/multisite-redesign/TEDUH_MultiSite_Final_Submission.zip`) |

---

## Q0 — Current Source, Evidence & Submission Inventory (`PASS`)
- **Started / Ended UTC:** `2026-11-26T14:34:20Z` -> `2026-11-26T14:38:30Z`
- **Source State:** `HEAD = 81109fa05755ca1690746e04592b43ed0bfff215`, `10` modified tracked files, `12` untracked source/docs/script folders/files. Full SHA-256 baseline recorded across **`5,903` non-secret files** in `q0-sha256-inventory.json` (`repo: results/multisite/q0-inventory/q0-sha256-inventory.json`) (excluding `.env` credentials, `node_modules`, `__pycache__`, `.dump`, `.ndjson`, `.log`, `.zip`, `.rar`, `.k6.json`).
- **Discovered Discrepancies from Pre-Q0 Audit:**
  1. **Academic Report Structure Mismatch:** Previous bundle used `P6 Evaluasi Akhir` (`01_Pertemuan_1..06_Pertemuan_6`) and merged P1 Architecture + DRP into 1 document, instead of the mandatory **`5` meetings / `6` reports (`1, 1, 2, 3, 4, 5`)**.
  2. **Master Diagram Coverage:** Previous `build_final_reports.py` embedded `diagram_01_Arsitektur_Master_Lengkap.png` only in P1, rather than all 6 documents (`1/6 -> must be 6/6`).
  3. **Broken Chart Reference:** Previous P3 Markdown/DOCX referenced `chart_6_r2_cand4a_profiling.png` instead of actual [chart_6_r2_cand4a_profile.png](../evidence/chart_6_r2_cand4a_profile.png).
  4. **Missing Empirical 1M Tests:** All 1M scenarios (`S1–S4`) were analytical projections without real empirical 1M HTTP request, 1M cumulative distinct visitor, 10m arrival-rate, or overload experiments.
- **Preservation Actions:** Moved prior pre-Q0 `final-submission/` & `.zip` safely to `docs/multisite-redesign/historical-pre-q0-submission/`; confirmed all `10/10` protected containers (`rapid-mind`, `manajemen-kost`) `exited` and `backups/*.dump` intact.
