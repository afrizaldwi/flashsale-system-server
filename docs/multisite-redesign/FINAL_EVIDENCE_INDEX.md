# Final Evidence Index — TEDUH Elastic Multi-Site Flash Sale E-Commerce

Dokumen ini memetakan setiap klaim arsitektural, hasil eksperimen, diagram, grafik, dan tangkapan layar pada ke-6 laporan akademik resmi (`5` Pertemuan: `P1 Arsitektur`, `P1 DRP`, `P2`, `P3`, `P4`, `P5`) serta ledger akhir (`Q0–Q7`, `Z0–Z7`, `R0–R6`, `F1–F3`) tepat ke artefak primer pada repositori lokal.  
**Kebijakan Kejujuran:** Item yang tidak terukur atau tidak tersedia dicantumkan secara eksplisit pada Bagian 6.

---

## 1. Spesifikasi, Ledger & Tata Kelola Dokumen

| Kategori | File | Peran & Verifikasi Terkini |
|---|---|---|
| Spesifikasi & ADR | [01_ARCHITECTURE_SPECIFICATION.md](01_ARCHITECTURE_SPECIFICATION.md) | `ADR-01` s/d `ADR-14` Revision 2 (`Cand 4a`) |
| Desain Sharding | [02_DATABASE_SHARDING_DESIGN.md](02_DATABASE_SHARDING_DESIGN.md) | Buket `4,096`, sekuens `10^12`, `key_bindings`, dua fase transfer stok |
| Topologi & Envelope | [03_MULTI_SITE_TOPOLOGY.md](03_MULTI_SITE_TOPOLOGY.md) | `31` kontainer (`5,632 MiB` / `5.50 GiB` batas Compose), `11` jaringan, `num_init_children=64` |
| HA & DRP Blueprint | [04_HIGH_AVAILABILITY_DESIGN.md](04_HIGH_AVAILABILITY_DESIGN.md), [05_DISASTER_RECOVERY_PLAN.md](05_DISASTER_RECOVERY_PLAN.md) | State machine `.fenced` (`exit 78`), `DR-S01..S09`, target `RTO<=300s`, `RPO<=60s` |
| Elastisitas & Gate | [06_SCALING_STRATEGY.md](06_SCALING_STRATEGY.md), [07_ACCEPTANCE_CRITERIA.md](07_ACCEPTANCE_CRITERIA.md) | Negative gates, ambang `C0–C13` asli yang tidak diperlemah |
| Kapasitas 1 Juta User | [10_ONE_MILLION_CAPACITY_MODEL.md](10_ONE_MILLION_CAPACITY_MODEL.md) | Kalibrasi `20 VU @ 16ms WAN`, audit pool `14 * B_site`, `96/191/4,227` shard |
| Ledger Eksekusi | [08_IMPLEMENTATION_CHECKPOINTS.md](08_IMPLEMENTATION_CHECKPOINTS.md), [FINAL_REVERIFICATION_LEDGER.md](FINAL_REVERIFICATION_LEDGER.md), [R0_R6_AUDIT_LEDGER.md](R0_R6_AUDIT_LEDGER.md), [FINALIZATION_LEDGER.md](FINALIZATION_LEDGER.md) | Status `C0–C13`, audit `R0–R6`/`F1–F3`, & **Audit Koreksi Verifikasi Akhir `V0–V7`** |
| Matriks Verifikasi | [FINAL_CHECKPOINT_MATRIX.md](checkpoint-evidence/FINAL_CHECKPOINT_MATRIX.md) | Konsolidasi status `C0–C9, C11–C13 = PASS`, `C10 / G9 / F1 = PARTIAL` |
| Panduan Demo & Sidang | [FINAL_DEMO_RUNBOOK.md](FINAL_DEMO_RUNBOOK.md), [FINAL_ORAL_DEFENSE_GUIDE.md](FINAL_ORAL_DEFENSE_GUIDE.md), [FINAL_REPORT_CONSISTENCY_MATRIX.md](FINAL_REPORT_CONSISTENCY_MATRIX.md) | Operasional live demo, `>=60` Q&A lisan, rekonsiliasi lintas laporan |

---

## 2. Artefak Data Mentah & Telemetri (`results/multisite/`)

| Topik / Fase | Path Artefak Utama | Temuan Kunci Terukur |
|---|---|---|
| **Z0 Inventory & Preflight** | [z0-sha256-inventory.json](../../results/multisite/z0-inventory/z0-sha256-inventory.json), `results/multisite/c0-preflight/` | `774` file di-hash SHA-256; `10/10` kontainer protected utuh; `backups/*.dump` cocok hash |
| **C3–C7 Fungsional, HA & CDN** | `results/multisite/c3-pgpool/`, `c4-checkout/`, `c5-redis/`, `c6-cdn/`, `c7-ha/` | `15/15` Pgpool split, `6,528 ms` failover Sentinel, `43.6s`/`37.4s` site outage RTO |
| **C8 / R1 Skalabilitas & Daemon** | [r1-summary.json](../../results/multisite/r1-scalability/r1-summary.json), [r1-autonomous-lifecycle.json](../../results/multisite/r1-scalability/r1-autonomous-lifecycle.json) | `2 vs 3 vs 4` shard (`p95 3,330->2,813 ms` inc, SSD WAL `3.11->4.68 ms`), daemon `3->4->3` (`7` order di shard `d`) |
| **C9 / R2 Optimasi Write-Path** | [r2-optimization.json](../../results/multisite/r2-opt/r2-optimization.json), [r2-verification.json](../../results/multisite/r2-opt/r2-verification.json) | `Cand 4a` (`+22.2%` @ `500 VU`, `187.39->227.34 conf/s`), rebalance `409->201`, `4/4` crash recovery |
| **C10 / R3 Ladder & Profil 1000-VU** | [r3-summary.json](../../results/multisite/r3-c10/r3-summary.json) | Sub-1s LAN ceiling **`200 VU`** (`737.47 ms p95`, `240.56 conf/s`); `225 VU = 1,049.31 ms`; `50vs500` `50/50`; waiting room `429` |
| **F1 Deep Telemetry (`Cand 4a`)** | [f1-summary.json](../../results/multisite/f1-perf/f1-summary.json), [f1-cand4a-1000vu-60s.json](../../results/multisite/f1-perf/f1-cand4a-1000vu-60s.json) | `13,105` orders / `13,846` offered (`94.65%`), `195.88` k6 / `188.84` wall `conf/s`, `coSucc p95 = 6,628.65 ms`, `1.06%` err; disk `sdd ~80–87%` |
| **C11 / R4 / V1–V3 Disaster Recovery** | [r4-dr-v2-verification.json](../../results/multisite/r4-dr-v2/r4-dr-v2-verification.json) + `ledgers/cycle1..2/*.ndjson` + [c11-dr-verification.json](../../results/multisite/c11-dr/c11-dr-verification.json) | `7/7` V2 strict R4 PASS; `2×` dual-site wipes `175.13s` (`2,543+70=2,613` pre-replay ACKs) & `183.76s` (`3,037+70=3,107` pre-replay ACKs), `0` lost (`temporalRpoBound 17.02s/11.79s`), `DR-S07` `117s RPO FAIL` |
| **C12 / R5 / F2 & Q1/V4 Kapasitas 1M** | [f2-1m-model.json](../../results/multisite/f2-capacity/f2-1m-model.json), [q1-summary.json](../../results/multisite/q1-million/q1-summary.json), [v4-summary.json](../../results/multisite/q1-million-v4/v4-summary.json) | `20 VU @ 16ms` WAN `9.55/s/shard` -> `96/191/4,227` shards; Q1 + V4 repeats (`T2` `754k/20m`, `T3` `5000/3s` base & ops-overhead + `3->4` scale, `940` scarcity, `5/5` commit-in-doubt `200 DUPLICATE`) |
| **V5 Daemon & C13 Penerimaan Akhir** | [v5-daemon-scale.json](../../results/multisite/v5-daemon/v5-daemon-scale.json), [c13-acceptance.json](../../results/multisite/c13-final/c13-acceptance.json) | `win32_wmi_detached` pid `23140` persistent (`running: true`), `3->4->3` scale, Chrome E2E pass, `31` kontainer, `28/28` MinIO SHA-256 |

---

## 3. Dua Belas Diagram Kanonik (`Z4`) — Sumber Tunggal Kebenaran

Master editable multi-halaman: [TEDUH_MULTI_SITE.drawio](diagrams/TEDUH_MULTI_SITE.drawio), dibuat oleh [build_z4_diagrams.py](../../scripts/multisite/build_z4_diagrams.py) dan dirender oleh [render_drawio_pngs.py](../../scripts/multisite/render_drawio_pngs.py):

1. [diagram_01_Arsitektur_Master_Lengkap.png](reports/evidence/diagram_01_Arsitektur_Master_Lengkap.png) — Master `N=3`, `31` kontainer (`Cand 4a`, Control Plane eksternal)
2. [diagram_02_Proses_Bisnis_Pengguna.png](reports/evidence/diagram_02_Proses_Bisnis_Pengguna.png) — Proses bisnis pelanggan `8` langkah & semantik hasil
3. [diagram_03_Container_Docker_dan_Jaringan.png](reports/evidence/diagram_03_Container_Docker_dan_Jaringan.png) — Segmentasi `11` jaringan & envelope `5,632 MiB` (`5.50 GiB`)
4. [diagram_04_Sharding_Replikasi_Pgpool.png](reports/evidence/diagram_04_Sharding_Replikasi_Pgpool.png) — Sharding `4,096` buket, Pgpool `R/W split`, batas `64` child
5. [diagram_05_Transaksi_Checkout_Idempotensi.png](reports/evidence/diagram_05_Transaksi_Checkout_Idempotensi.png) — Jalur `same-shard` vs `cross-shard` (`keyPools=4`, `writerPools=6`)
6. [diagram_06_Escrow_Stok_dan_Redistribusi.png](reports/evidence/diagram_06_Escrow_Stok_dan_Redistribusi.png) — Hak disjoin `940` unit & transfer dua fase asinkron
7. [diagram_07_Autoscaling_Backend_Stateless.png](reports/evidence/diagram_07_Autoscaling_Backend_Stateless.png) — `backend-scaler.cjs`, Nginx resolver `5s`, `+81.1%` vs `-9.2%`
8. [diagram_08_Elastisitas_Database_dan_Migrasi.png](reports/evidence/diagram_08_Elastisitas_Database_dan_Migrasi.png) — `db-scaler` daemon, state machine `live-migration`, `3->4->3->2->3`
9. [diagram_09_Arsitektur_DRP_Backup_WAL.png](reports/evidence/diagram_09_Arsitektur_DRP_Backup_WAL.png) — Blueprint DRP P1, zona recovery `/recovery-wal`, `30s` dump loop
10. [diagram_10_Kegagalan_Situs_Fencing_Failback.png](reports/evidence/diagram_10_Kegagalan_Situs_Fencing_Failback.png) — State machine `PROTECTED -> FENCING (exit 78) -> DEGRADED -> REPROTECTING`
11. [diagram_11_Pemulihan_Total_Dual_Site.png](reports/evidence/diagram_11_Pemulihan_Total_Dual_Site.png) — Pemulihan total V2 `175.1s/183.8s` (`2,613` & `3,107` pre-replay ACKs) vs kontrol negatif `DR-S07` (`117s RPO`)
12. [diagram_12_CDN_MinIO_Upload_dan_Delivery.png](reports/evidence/diagram_12_CDN_MinIO_Upload_dan_Delivery.png) — Dual MinIO SHA-256 origin, Edge `100m` LRU `76->36`, `1,349 req/s`

---

## 4. Sepuluh Grafik Kuantitatif (`generate_charts.py`)

- [chart_1_c9_optimization.png](reports/evidence/chart_1_c9_optimization.png) · [chart_2_c10_ladder_latency.png](reports/evidence/chart_2_c10_ladder_latency.png) · [chart_3_c10_1000vu_profiles.png](reports/evidence/chart_3_c10_1000vu_profiles.png) · [chart_4_c8_c11_elasticity_dr.png](reports/evidence/chart_4_c8_c11_elasticity_dr.png) · [chart_5_r1_shard_scaling.png](reports/evidence/chart_5_r1_shard_scaling.png) · [chart_6_r2_cand4a_profile.png](reports/evidence/chart_6_r2_cand4a_profile.png) · [chart_7_r3_ladder_waiting_room.png](reports/evidence/chart_7_r3_ladder_waiting_room.png) · [chart_8_r4_dr_complete.png](reports/evidence/chart_8_r4_dr_complete.png) · [chart_9_r5_wan_1m_model.png](reports/evidence/chart_9_r5_wan_1m_model.png) · [chart_10_f1_telemetry_bottleneck.png](reports/evidence/chart_10_f1_telemetry_bottleneck.png).

---

## 5. Tangkapan Layar UI & Live P4 Failover

- **Storefront UI (Desktop, Mobile, Checkout Modal, Invoice Receipt, Monitor):** [ui_desktop_storefront.png](reports/evidence/ui_desktop_storefront.png), [ui_mobile_storefront.png](reports/evidence/ui_mobile_storefront.png), [ui_checkout_modal.png](reports/evidence/ui_checkout_modal.png), [ui_invoice_receipt.png](reports/evidence/ui_invoice_receipt.png), [ui_monitor_dashboard.png](reports/evidence/ui_monitor_dashboard.png).
- **Live P4 Failover & Recovery:** [dr_01_protected_pre_outage.png](reports/evidence/dr_01_protected_pre_outage.png) (`PROTECTED` pra-padam), [dr_02_site-j_outage_degraded.png](reports/evidence/dr_02_site-j_outage_degraded.png) (padam Site J `DEGRADED` Site S melayani sesi & aset), [dr_03_post_recovery_protected.png](reports/evidence/dr_03_post_recovery_protected.png) (`pg_rewind` failback kembali `PROTECTED`).

---

## 6. Daftar Transparan Item Tidak Tersedia / Belum Diukur

1. **NIM Anggota Kelompok & Gelar/NIP Dosen Pengampu:** Nama mahasiswa (`Afrizal, Ardhiansyah, Luthfion, M. Diwan, Erridho`) diverifikasi dari dokumen historis `P1_..._v2.3.docx`; NIM individual dan gelar/NIP lengkap Pak Yasin tidak ada di repositori sehingga dipertahankan sebagai placeholder eksplisit pada sampul.
2. **Time to First Technical Error pada R3 `1,000 VU`:** Tidak tersedia (`Unavailable`) karena aliran log mentah `.k6.json` / `.ndjson` dikecualikan `.gitignore` dan ringkasan agregat menyimpan total `503` per run tanpa timestamp error pertama.
3. **Cacat Verifikator Q3/Z3 (`preCutOrdersVerified: 0`) & Perbaikannya pada `V1–V2`:** Dalam artefak historis `r4-dr-verification.json`, `verify-r4-dr.cjs` lama merekonstruksi baris pre-cut dari SQL tanpa `.snapshot` dan mengabaikan `cmpPre.mismatches` serta menuliskan `rpoSeconds: 0` secara statis. Diperbaiki tuntas pada **V1–V2** ([r4-dr-v2-verification.json](../../results/multisite/r4-dr-v2/r4-dr-v2-verification.json)), yang mengaudit penuh **`2,543 + 70 = 2,613`** & **`3,037 + 70 = 3,107`** pesanan sebelum replay dengan **`0` missing, `0` mismatch, & `temporalRpoBoundSeconds = 17.02s / 11.79s`**.
4. **Uji Single-Trial & Parameter Asumsi di F2 (`1M Model`):** Run `100 VU` @ `16 ms` WAN pada ladder F2 berjalan 1 kali tanpa pengulangan berulang (`20 VU` dipilih sebagai titik lolos sub-1 detik); kapasitas login `expressLoginCapPerBackend = 150 req/s` adalah asumsi analitik berbasis biaya scrypt/Redis, bukan hasil stress test `/demo-login` terisolasi.
5. **Isolasi Fisik Multi-DC & Uji 1 Juta User Nyata:** Seluruh `31` kontainer berbagi `1` host CPU/RAM/SSD lokal (`teduh-multisite`); skala 1 juta user adalah ekstrapolasi terkalibrasi, bukan benchmark 1 juta pengguna aktual.
