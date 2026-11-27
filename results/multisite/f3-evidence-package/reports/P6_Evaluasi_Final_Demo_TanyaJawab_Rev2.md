# Laporan Praktikum Pertemuan 6 — Evaluasi Final As-Built R0–R6, Ketertelusuran, Demo & Tanya Jawab Sidang (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 6 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Surabaya)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Dokumen Matriks & Audit:** [FINAL_CHECKPOINT_MATRIX.md](../checkpoint-evidence/FINAL_CHECKPOINT_MATRIX.md) · [R0_R6_AUDIT_LEDGER.md](../R0_R6_AUDIT_LEDGER.md)

---

## Bab VI (P6) — Matriks Evaluasi Final `C0–C13` + `R0–R5`, Ketertelusuran Dosen, Panduan Demo & Tanya Jawab Sidang

### 6.1 Klasifikasi Penerimaan Keseluruhan & Rekonsiliasi Post-Audit (`R0–R6`)
- **Status Keseluruhan Proyek:** **`PARTIAL`** *(dipertahankan jujur sesuai gerbang ketat `07_ACCEPTANCE_CRITERIA.md`: seluruh kebenaran transaksi, atomisitas stok, fencing, DR dual-site WAL replay, backup terjadwal, CDN, dan autoscaling otonom **LULUS 100%**, namun latensi ekor `checkout p95 <= 1,000 ms` pada beban tulis konstan `1,000 VU` di satu host laptop belum terpenuhi).*

| Checkpoint / Audit | Status | Temuan Kunci Terukur & Artefak |
|---|---|---|
| **C0–C7** | **PASS** | Baseline aman `81109fa`, 10 kontainer protected (`rapid-mind`, `manajemen-kost`) utuh, `31` kontainer sehat (`N=3`), `15/15` Pgpool R/W split, Redis Sentinel `6,528 ms`, MinIO `28/28` SHA-256, Jakarta/Surabaya `.fenced` (`exit 78`) & `pg_rewind`. |
| **C8 + R1** | **PASS** | `2 vs 3 vs 4` shard terkontrol (fixed `2,688 MiB / 7.2 vCPU` & incremental `448m`) membuktikan penurunan `coSucc p95` (`3,330 → 2,813 ms`) & pembatasan IOPS disk tunggal (`3.11 → 4.68 ms` WAL fsync); **daemon kontinu `db-scaler.cjs daemon`** otomatis scale `3→4` (`shard d`), melayani order live di `d`, lalu kembali `4→3`. |
| **C9 + R2 (`Cand 4a`)** | **PASS** | Koalesensi SQL `11→6` RTT, `Cand 4a` memisahkan **`keyPools=4`** + **1-RTT CTE `reserveKeyExternal`** (`+22.2%` `500 VU` throughput `187.4 → 227.3 conf/s`, `crossShard 1,724.6 → 926.0 ms`), `rebalanceSkewedStock()` & 4 crash idempotensi lintas-shard lulus `0` error. |
| **C10 + R3 + F1** | **`PARTIAL`** | Tangga `10–1000 VU` & F1 telemetri: kualifikasi **`<= 1,000 ms` tercapai sampai `200 VU` (`240.56 conf/s`, `737.47 ms p95` R3; `814.8–898.0 ms` warm F1; `225 VU = 1,049.3 ms`)**; `50 vs 500` race **`50/50`** (`0` oversell); CDN **`1,349 req/s` (`p95=902 ms`)**; **`Cand 4a` dipertahankan** vs `F1-C1/C2/C3` (`1,000 VU × 60s = 13,105 orders`, `195.88/s`, `1.06%` err). |
| **C11 + R4** | **PASS** | `15/15` C11 + **7/7 skenario R4 baru** (`ALL-BE-DOWN 8s`, `NET-ISOLATE 63s / exit 78`, crash `provision/retire`, restore langsung dari scheduled dump `a.dump 29s`, dual-copy shard `a` WAL `PASS 29s RPO=0s` vs `DR-S07` cut-only `FAIL`, & **2× penghancuran penuh kedua situs `2,582` & `2,969` orders dalam `103s`/`105s` RTO, `0s` RPO**). |
| **C12 + R5 + F2** | **PASS** | Tangga F2 **`16 ms` WAN SyncRep (`20 VU = 35.82 conf/s`, `p95 = 163.29 ms <= 1s` -> `9.55/s/shard` aman)** + audit pool (`14×B_site` Pgpool, butuh PgBouncer) merekalibrasi model 1M: **`96` shard** (1M event), **`191` shard** (waiting room), **`4,227` shard** (unthrottled) + 5 rekonsiliasi eksak. |
| **C13 + R6 + F3** | **PASS*** | Stack bersih `N=3`, `940` unit, `stack.cjs up` otomatis menjalankan **`recovery-backup` & `db-scaler.cjs daemon`**, E2E Chromium, unit test + integrasi `verify-c4.cjs`, paket bukti portabel bebas-rahasia, diagram `.drawio`, chart F1–F2, laporan `P1–P6` + Master (`PARTIAL` `C10` dipertahankan jujur). |

### 6.2 Bukti Antarmuka Live Storefront, Checkout, Mobile & Monitor

![Dialog Checkout Multi-Item TEDUH](evidence/ui_checkout_modal.png)

![Invoice Konfirmasi Pesanan PostgreSQL](evidence/ui_invoice_receipt.png)

![Tampilan Mobile Storefront 393x852](evidence/ui_mobile_storefront.png)

![Dashboard Monitor Klaster Multi-Site](evidence/ui_monitor_dashboard.png)

### 6.3 Tanya Jawab Sidang Lisan (Oral Defense — Termasuk Temuan R1–R5)
1. **T: Mengapa tidak cukup menambah replika aplikasi Node.js atau read replica PG saja?**
   - **J:** Read replica hanya mempercepat `GET /api/products`. Di beban tulis tinggi (`C9 Cand 3b`), menaikkan backend `2+2 → 3+3` di atas 3 shard yang sama malah menurunkan confirmed order `-9.2%` karena antrean *row lock* `FOR UPDATE` dan *synchronous WAL flush* menumpuk pada primary yang sama.
2. **T: Mengapa eksperimen R1 `2 vs 3 vs 4` shard di satu laptop tetap memiliki batas ~`210–237 conf/s`?**
   - **J:** Telemetry kernel `pg_stat_wal` membuktikan sharding sukses menurunkan `checkout p95` (`3,330 → 2,813 ms`) dan membelah kepadatan kunci per shard (`3,817 → 1,867` orders/shard), namun seluruh container berbagi **satu disk NVMe VHDX**, sehingga antrean paralel `fsync` per commit naik dari `3.11 ms` (`N=2`) → `4.01 ms` (`N=3`) → `4.68 ms` (`N=4`). Di produksi multi-node ber-IOPS terpisah, kapasitas tulis disk ikut berskala linier bersama `N`.
3. **T: Bagaimana optimasi `Cand 4a` menaikkan throughput `+22.2%` tanpa melonggarkan aturan konsistensi?**
   - **J:** Dengan memisahkan koneksi **`keyPools` (`max=4`)** dari **`writerPools` (`max=6`)** serta menggabungkan 5 kueri pra-pengikatan kunci lintas-shard menjadi **1-RTT CTE (`reserveKeyExternal`)**; transaksi atomik multi-SKU `FOR UPDATE`, kuota `O(1)`, `PROTECTED` sync commit, dan penolakan konflik tetap utuh 100%.
4. **T: Bagaimana mencegah `409 LOCAL_STOCK_UNAVAILABLE` ketika satu shard habis lebih dulu di beban skew `80:20`?**
   - **J:** Penolakan jujur `409 LOCAL_STOCK_UNAVAILABLE` (bukan palsu `SOLD_OUT`) memberi tahu pemanggil bahwa stok di shard lain masih ada, lalu `rebalanceSkewedStock()` di kontroler memindahkan hak stok disjoin antar shard lewat protokol transfer dua fase `shard_tx.transfers` (`verified` di R2: memulihkan `409 → 201 CREATED`).
5. **T: Apa bedanya `DR-S07` cut-only dengan `DR-R4-SHARD-PAIR-WAL-PASS` & `DR-R4-DUAL-SITE-FULL`?**
   - **J:** `DR-S07` adalah kontrol negatif wajib (`walReplay: false`) yang membuktikan restore dari cut fisik tanpa WAL menghasilkan `RPO = 117s > 60s` (`FAIL`). Sebaliknya `DR-R4-SHARD-PAIR-WAL-PASS` (`29s` RTO) dan **dua kali penghancuran penuh kedua situs (`2,582` & `2,969` order, `103s`/`105s` RTO)** memulihkan **100% transaksi (`RPO = 0s`, `0` missing, `0` corrupt)** berkat arsip WAL + restore MinIO terverifikasi SHA-256.
6. **T: Apa dampak latensi jaringan antar-kota (`Jakarta–Surabaya`) terhadap angka shard `1.000.000` user di `R5/F2`?**
   - **J:** Tangga eksperimen langsung `teduh-wan-proxy` di `16 ms` WAN RTT (`PROTECTED`) pada `F2` menemukan jangkar sub-`1,000 ms` berada di **`20 VU` (`35.82 conf/s`, `coSucc p95 = 163.29 ms`, `0.00%` err -> `9.55 conf/s/shard` aman pada utilisasi `80%`)**, sementara `35–100 VU` menembus `1,131–2,542 ms`. Dengan jangkar sub-detik asli dan audit pool `14 × B_site` Pgpool + beban *checkout/login* di Express, model 1M terkoreksi jujur menjadi **`96` shard (`60` backend + PgBouncer)** untuk 1M event visitors (`S1`) dan **`191` shard (`430` backend)** untuk waiting room `1,000 conf/s` (`S2`).
7. **T: Bagaimana memperluas `4,096` virtual bucket di atas `64` shard tanpa merusak pemetaan `orders` live?**
   - **J:** Menggunakan **Power-of-Two Online Split** (`4,096 → 8,192 → 65,536`): pada tahap pemekaran manifes, sub-bucket `b` dan `b+B` dipetakan ke shard pemilik lama yang sama secara zero-downtime sebelum `migrateBuckets` memindahkan setengahnya bertahap ke shard baru.
8. **T: Mengapa status `C10 / G9` tetap dilaporkan `PARTIAL` meski waiting-room telah diuji?**
   - **J:** Kejujuran ilmiah: `07_ACCEPTANCE_CRITERIA.md` menuntut `checkout p95 <= 1,000 ms` pada beban `1,000 VU` tak dibatasi; di satu host laptop hal itu terpenuhi sampai **`200 VU` (`240.56 conf/s`, `737.47 ms p95`)**, sedangkan pada `1,000 VU` write-heavy melampaui `1,000 ms`. Waiting-room dilaporkan terpisah sebagai solusi desain produksi, bukan pengganti metrik unthrottled C10.

