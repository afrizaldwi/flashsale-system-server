# Laporan Praktikum Pertemuan 4 — Disaster Recovery, Fencing, Backup Terjadwal & Dual-Site Reconstruction R4 (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 4 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Surabaya)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Diagram Editable:** [P4_Disaster_Recovery_AsBuilt.drawio](../diagrams/P4_Disaster_Recovery_AsBuilt.drawio)

---

## Bab IV (P4) — Disaster Recovery Lintas Situs, Fencing, WAL Replay, Backup Terjadwal & Rekonstruksi Total Kedua Situs (`C7, C11 & R4`)

### 4.1 Mesin State Ketahanan & Kontrol Negatif `DR-S07` vs Pemulihan WAL `R4`
Siklus pemulihan mengikuti transisi resmi `PROTECTED → FENCING → DEGRADED (exit 78 + .fenced) → REPROTECTING (pg_rewind) → PROTECTED`. Di samping `15/15` skenario `C11` (`teduh-ms-dr`: Jakarta failover `48.5s`, Surabaya `46.1s`, `DR-S09` `262s`, serta kontrol negatif `DR-S07` cut-only tanpa WAL replay yang menghasilkan **`rpoBoundaryAge = 117s > 60s` [`RPO FAIL`]**), audit lanjutan **R4** ([r4-dr-verification.json](../../../results/multisite/r4-dr/r4-dr-verification.json)) mengeksekusi **7 pengujian destruktif tambahan** pada proyek terisolasi `teduh-ms-r4` (port `18809`):

| Skenario R4 Baru | Kondisi Gangguan & Pemulihan Teruji | Metrik & Audit Terukur (`PASS`) |
|---|---|---|
| **`DR-R4-ALL-BE-DOWN`** | Matikan seluruh replika `backend-j-1 & backend-j-2` bersamaan | **`RTO = 8s`**, Surabaya menangani 100% trafik (**`54/54` ACK**, `0` hilang) |
| **`DR-R4-NET-ISOLATE`** | Putus total **seluruh 37 edge jaringan Docker** situs Jakarta | **`Failover RTO = 63s`**, `pg-a-j` ditolak **`exit 78`**, `pg_rewind` pulih, **`240/240` ACK (`0` hilang)** |
| **`DR-R4-CRASH-PROV-RETIRE`** | Injeksi crash kontroler di fase `sync_init` (`provisionShard`) & `drained_buckets` (`scaleInRetireShard`) | Keduanya dilanjutkan mulus oleh `resumePendingMigration()`, shard akhir `['a','b','c']`, **`auditOk: true`** |
| **`DR-R4-SCHED-RESTORE`** | Hancurkan volume `pg-a-j/s`, pulihkan langsung dari **`/recovery/scheduled/sched-20261126T084024Z/a.dump`** | **`RTO = 29s`**, **`100/100`** order shard `a` pulih, stream standby `PROTECTED`, `auditOk: true` |
| **`DR-R4-SHARD-PAIR-WAL-PASS`** | Hancurkan kedua salinan DB shard `a` lalu pulihkan **dengan WAL replay (`walReplay: true`)** | **`RTO = 29s`**, **`RPO = 0s`**, order pasca-cut `1000000000119` pulih utuh (kontras positif atas `DR-S07` cut-only `FAIL`) |
| **`DR-R4-DUAL-SITE-FULL-1`** | **Penghancuran total kedua situs** (volume DB, MinIO, Redis session/sentinel, cache, & ingress) pd `2,582` orders | **`RTO = 103s <= 300s`**, **`RPO = 0s`**, `2,582` orders & `64` WAL pasca-cut pulih (`0` missing, `0` corrupt), MinIO SHA-256 restored (`200 OK`), replay `200 DUPLICATE` |
| **`DR-R4-DUAL-SITE-FULL-2`** | Pengulangan **penghancuran total kedua situs ke-2** pd histori lebih besar (**`2,969`** orders) | **`RTO = 105s <= 300s`**, **`RPO = 0s`**, **`2,969`** orders & `63` WAL pulih (**`0` missing, `0` duplikat**), `liveCheckout = 201`, `auditOk: true` |

![Diagram Pemulihan Bencana Multi-Site P4 As-Built](evidence/diagram_P4_Disaster_Recovery_AsBuilt.png)

![Grafik Pemulihan Bencana R4 vs Kontrol Negatif DR-S07](evidence/chart_8_r4_dr_complete.png)

### 4.2 Bukti Screenshot Live Siklus Outage Jakarta → Surabaya (`DEGRADED`) → Failback (`PROTECTED`)

![Dashboard Monitor Sebelum Gangguan (PROTECTED Jakarta-Surabaya)](evidence/dr_01_protected_pre_outage.png)

![Dashboard Monitor Saat Outage Jakarta (Surabaya Aktif Menjawab)](evidence/dr_02_jakarta_outage_degraded.png)

![Dashboard Monitor Pasca-Failback pg_rewind ke Mode PROTECTED](evidence/dr_03_post_recovery_protected.png)

