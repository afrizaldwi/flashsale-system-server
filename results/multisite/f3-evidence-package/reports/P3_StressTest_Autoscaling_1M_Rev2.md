# Laporan Praktikum Pertemuan 3 — Skalabilitas Shard R1, Audit R3 `10–1000 VU` & Model Kapasitas R5 (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 3 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Surabaya)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Klasifikasi C10:** **`PARTIAL`** (Kualifikasi sub-1s hingga **`200 VU` / `240.56 conf/s`**; `0%–3.72%` err, `50/50` race, audit SQL 100% lulus)

---

## Bab III (P3) — Eksperimen Skalabilitas Database (`2 vs 3 vs 4` Shard), Audit R3 (`10–1000 VU`), Autoscaling Otonom & Model 1 Juta Pengguna R5

### 3.1 Eksperimen Terkontrol `2 vs 3 vs 4` Shard (`R1`) & Siklus Daemon Otonom Kontinu
Untuk membuktikan perilaku penskalaan *database* secara jujur pada kondisi yang sepadan (`500 VU`, `C-standard 40/60 multi-item`, `30s`, total stok `37,600` unit disebar merata, `12,000` pembeli sintetik, `2+2` backend, `PROTECTED` sync), dijalankan 6 pengujian matriks pada anggaran sumber daya **teragregasi tetap (`2,688 MiB / 7.2 vCPU` total PG)** dan **inkremental (`448m` per node PG)** ([r1-summary.json](../../../results/multisite/r1-scalability/r1-summary.json)):

| Run ID | Mode Budget | N | PG Limit (RAM / vCPU) | Conf | Conf/s (Wall/k6) | coSucc p95 | cat p95 | WAL Sync/Tx | Same/Cross (ms) | Err % |
|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| `r1-inc-n3` | incremental_budget | 3 | `448m / uncapped` | 6,669 | 191.4 / 209.3 | 3,121.7 | 235.2 | 4.01 ms | 1119 / 2100 | 2.09% |
| `r1-fixed-n3` | fixed_budget | 3 | `448m / 1.2 vCPU` | 7,421 | 218.6 / 232.7 | 2,848.3 | 145.1 | 3.78 ms | 1174 / 2231 | 1.91% |
| `r1-inc-n4` | incremental_budget | 4 | `448m / uncapped` | 7,168 | 202.8 / 228.5 | 2,813.2 | 201.9 | 4.68 ms | 862 / 1521 | 2.21% |
| `r1-fixed-n4` | fixed_budget | 4 | `336m / 0.9 vCPU` | 7,388 | 206.5 / 232.9 | 2,899.6 | 173.4 | 4.67 ms | 987 / 1824 | 2.32% |
| `r1-inc-n2` | incremental_budget | 2 | `448m / uncapped` | 7,191 | 216.4 / 228.2 | 3,329.7 | 154.6 | 3.11 ms | 1333 / 2625 | 2.89% |
| `r1-fixed-n2` | fixed_budget | 2 | `672m / 1.8 vCPU` | 7,519 | 226.4 / 236.8 | 3,151.0 | 79.3 | 2.91 ms | 426 / 730 | 2.25% |

- **Temuan Fisik Kritis (`pg_stat_wal`):** Menambah shard secara nyata mendistribusikan jumlah pesanan & kepadatan kunci baris (`~3,817 → ~2,483 → ~1,867` orders/shard) dan menurunkan `checkoutSuccess p95` pada profil inkremental (`3,329.74 → 3,121.69 → 2,813.19 ms`). Namun total `conf/s` pada **satu laptop** tertahan di kisaran **`209–237 conf/s` (`N=2, 3, 4`)** karena seluruh node PG berbagi satu disk NVMe/VHDX (`mean wal_sync_time/commit` naik seiring antrean fsync paralel: `3.11 ms` di `N=2` → `4.01 ms` di `N=3` → `4.68 ms` di `N=4`). Ini membuktikan secara empiris mengapa produksi skala besar mewajibkan node fisik & IOPS terpisah per shard, sekaligus mengonfirmasi penemuan historis `Cand 3b` bahwa penambahan backend `2+2 → 3+3` di atas saturasi DB hanya menurunkan throughput **`-9.2%`** (`5,900 → 5,357` orders).
- **Daemon Autoscaling Kontinu (`db-scaler.cjs daemon`):** Berbeda dari pemanggilan manual *step-by-step*, [r1-autonomous-lifecycle.json](../../../results/multisite/r1-scalability/r1-autonomous-lifecycle.json) memverifikasi daemon polling otomatis mendeteksi tekanan beban live `250 VU`, memicu **`SCALE_OUT` otonom `3 → 4` (`shard d`)** + migrasi bucket & stok, memproses **pesanan live di shard `d`** (`shardDProcessedOrdersDelta: 7`), lalu pada kondisi idle otomatis mengeksekusi **`SCALE_IN` `4 → 3` (`['a','b','c']`)** dengan audit SQL bersih (`auditOk: true`).

![Grafik Eksperimen Skalabilitas R1 2 vs 3 vs 4 Shard](evidence/chart_5_r1_shard_scaling.png)

### 3.2 Matriks Penerimaan `R3 / C10` (`10–1000 VU`, Multi-Item `40/60` & Pemisahan Latensi Sukses vs Penolakan)
Seluruh uji mematuhi definisi `07_ACCEPTANCE_CRITERIA.md` (`Workload A` `95/5`, `C-standard` `40/60` multi-item, `checkout-heavy` `20/80`, `c-hot`, `c-hot-skew` 80:20, `h-strict` `10/90` `0 ms`, serta pengulangan `>= 2 × 60s` di `1,000 VU`) dengan pemisahan metrik latensi sukses `201` (`checkoutSuccess`) vs penolakan bisnis `409` (`checkoutReject`) ([r3-summary.json](../../../results/multisite/r3-c10/r3-summary.json)):

| Run ID | VU / Dur | Profil | RPS | Conf (Valid%) | Conf/s | cat p95 | coSucc p50 / p95 | coRej p95 | 409 | Err % |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| `r3-ladder-10vu` | 10 / 30s | `c-standard` | 41.4 | 736 (100.0%) | 21.5 | 18.8 | 24 / 49 | — | 0 | 0.00% |
| `r3-ladder-100vu` | 100 / 30s | `c-standard` | 308.1 | 5,732 (100.0%) | 167.0 | 147.7 | 73 / 342 | — | 0 | 0.00% |
| `r3-ladder-200vu` | 200 / 30s | `c-standard` | 462.0 | 8,285 (97.7%) | 240.6 | 81.9 | 241 / 737 | 619 | 199 | 0.00% |
| `r3-ladder-300vu` | 300 / 30s | `c-standard` | 460.2 | 8,366 (97.3%) | 238.5 | 69.6 | 591 / 1,316 | 1,218 | 236 | 0.00% |
| `r3-ladder-500vu` | 500 / 30s | `c-standard` | 451.0 | 8,283 (96.9%) | 234.7 | 85.7 | 1,127 / 2,964 | 3,179 | 262 | 0.00% |
| `r3-1000vu-browse-r1` | 1000 / 60s | `browse` | 2,354.8 | 0 (—) | 0.0 | 384.5 | — | — | 0 | 0.00% |
| `r3-1000vu-browse-r2` | 1000 / 60s | `browse` | 2,525.8 | 0 (—) | 0.0 | 351.3 | — | — | 0 | 0.00% |
| `r3-1000vu-workload-a-r1` | 1000 / 60s | `workload-a` | 1,865.0 | 6,178 (100.0%) | 95.5 | 566.3 | 541 / 1,500 | — | 0 | 0.00% |
| `r3-1000vu-workload-a-r2` | 1000 / 60s | `workload-a` | 1,631.9 | 5,479 (100.0%) | 84.5 | 707.3 | 561 / 1,833 | — | 0 | 0.00% |
| `r3-1000vu-cstd-r1` | 1000 / 60s | `c-standard` | 437.4 | 15,827 (98.0%) | 235.7 | 114.1 | 3,103 / 5,583 | 5,073 | 307 | 0.03% |
| `r3-1000vu-cstd-r2` | 1000 / 60s | `c-standard` | 338.2 | 11,886 (94.6%) | 172.3 | 250.7 | 4,172 / 7,303 | — | 0 | 2.99% |
| `r3-1000vu-cstd-r3` | 1000 / 60s | `c-standard` | 529.6 | 4,141 (100.0%) | 62.1 | 407.1 | 356 / 1,495 | 210 | 1 | 80.44% |
| `r3-1000vu-coheavy-r1` | 1000 / 60s | `checkout-heavy` | 262.9 | 11,712 (96.5%) | 172.3 | 250.2 | 4,231 / 7,395 | — | 0 | 2.64% |
| `r3-1000vu-coheavy-r2` | 1000 / 60s | `checkout-heavy` | 260.5 | 12,225 (98.0%) | 181.3 | 191.0 | 4,240 / 6,907 | — | 0 | 1.51% |
| `r3-1000vu-chot-r1` | 1000 / 60s | `c-hot` | 489.9 | 12,854 (99.2%) | 188.3 | 51.2 | 2,943 / 5,354 | 4,678 | 36 | 0.31% |
| `r3-1000vu-chot-r2` | 1000 / 60s | `c-hot` | 527.9 | 13,652 (98.5%) | 201.1 | 43.9 | 2,437 / 5,759 | 4,316 | 161 | 0.17% |
| `r3-1000vu-chotskew-r1` | 1000 / 60s | `c-hot-skew` | 413.6 | 13,217 (88.7%) | 195.4 | 43.0 | 3,615 / 4,527 | 4,463 | 1,471 | 0.88% |
| `r3-1000vu-chotskew-r2` | 1000 / 60s | `c-hot-skew` | 408.2 | 13,226 (89.2%) | 194.1 | 38.9 | 3,686 / 4,524 | 4,510 | 1,471 | 0.53% |
| `r3-1000vu-hstrict-r1` | 1000 / 60s | `h-strict` | 390.1 | 17,594 (99.9%) | 259.6 | 182.0 | 2,768 / 4,558 | 5,997 | 868 | 2.60% |
| `r3-1000vu-hstrict-r2` | 1000 / 60s | `h-strict` | 307.8 | 13,555 (98.8%) | 200.3 | 378.3 | 3,230 / 6,022 | 7,148 | 652 | 3.72% |
| `r3-1000vu-hstrict-r3` | 1000 / 60s | `h-strict` | 600.1 | 3,932 (98.3%) | 59.3 | 234.6 | 300 / 731 | 479 | 281 | 86.05% |
| `r3-500vu-seeded-940` | 500 / 30s | `c-standard` | 247.0 | 724 (12.4%) | 18.7 | 1967.6 | 1,970 / 5,743 | 3,788 | 5,112 | 0.21% |

- **Kapasitas Kualifikasi Maksimum (`coSucc p95 <= 1,000 ms`):** Terpetakan presisi pada **`200 VU`** (`C-standard 40/60`): **`240.56 conf/s` (`8,285` orders)**, **`coSucc p95 = 737.47 ms`**, `cat p95 = 81.90 ms`, dan **`0.00%` error**. Pada `300 VU`, throughput datar di `238.48 conf/s` sedangkan `coSucc p95` menembus batas SLA menjadi **`1,316.14 ms`** (berlanjut ke `2,964.11 ms` pada `500 VU`).
- **Uji Balapan Stok Terbatas (`50 vs 500` & `940` unit):** Balapan simultan `500` pembeli pada `SKU 6` (`50` unit terpartisi) mencatat tepat **`50` order konfirmasi**, **`450` penolakan `409`**, **`0` error `5xx`**, dan **`0` stok negatif** (`auditOk: true`). Uji `r3-500vu-seeded-940` mencatat `724` order multi-item + `5,112` penolakan bisnis bersih (`0.21%` err teknis).
- **Eksperimen Terpisah Edge Waiting-Room (`r3-waiting-room.json`):** Pembatasan laju di `global-router` (`limit_req rate=160r/s burst=40 -> HTTP 429`) menolak **`14,010`** lonjakan antrean sambil menjaga bacaan katalog di **`218.38 ms p95`** dan menerima `5,508` order (`136.98 conf/s`), namun *login/browse* `1,000 VU` tetap berbagi 4 kontainer Node sehingga `coSucc p95` berada di `5,658.11 ms` (`admittedCheckoutMeets1000msGate: false`) — membuktikan antrean *waiting room* produksi harus diisolasi sebelum aplikasi utama.
- **Vonis Jujur `C10 / G9` = `PARTIAL`:** Pengulangan `r1/r2` pada seluruh profil wajib menunjukkan bacaan katalog & `error rate < 5%` (`0.00%–3.72%` di run bersih; pengulangan ke-3 ekstra `cstd-r3`/`hstrict-r3` yang memicu `TIME_WAIT`/NAT `ECONNREFUSED` Windows pada konektor host `127.0.0.1:8080` juga didokumentasikan transparan), sementara `checkoutSuccess p95 <= 1,000 ms` **tidak tercapai pada `1,000 VU` write-saturation di satu host laptop** (`1,500–7,395 ms`).
- **Diagnosis Bottleneck & Eksperimen Terbatas `F1` (`Cand 4a` Dipertahankan):**
  - Pengambilan sampel `pg_stat_wal`, `pg_stat_activity`, `/proc/diskstats`, dan *pool snapshot* Node pada `f1-baseline-cand4a-1000vu` (`7,916` orders, `211.05 conf/s`, `coSucc p95 = 5,832.99 ms`, `sdd ioMs = 33,388 ms`, `walBuffersFull = 7,181`) membuktikan batas saturasi dipicu kombinasi: antrean disk NVMe VHDX tunggal (`~80–87%` sibuk walau di `200 VU`), rantai *row lock* `Lock:tuple` + `Lock:transactionid` pada 8 SKU, serta CPU Windows (`78.8%–92.0%`).
  - Tiga kandidat terukur dievaluasi (`F1-C1` pemisahan pool `199.39/s`, `login p95` turun `6.7×` tapi `503` naik `3.72%` karena `Lock:tuple` `116→310`; `F1-C2` 1-RTT CTE memotong `coSucc p95` `-16.6%` ke `4,864.7 ms` tapi mendorong `200-VU p95 > 1,000 ms`; `F1-C3` *group commit* memotong `sdd` write `-20.5%` & `walBuffersFull -> 0` namun memburukkan `200-VU p95` ke `1,207 ms`). Karena itu seluruh PG GUC dikembalikan ke default aman dan **`Cand 4a` dipertahankan** (`f1-cand4a-1000vu-60s`: **`13,105`** orders / `13,846` offered [`94.65%`], **`195.88` k6 / `188.84` wall `conf/s`**, `coSucc p95 = 6,628.65 ms`, `err = 1.06%`; `200 VU` warm `r2/r3` **`898.0 / 814.8 ms`** sementara `225 / 250 VU` = **`1,049.3 / 1,311.2 ms` > `1s`**).

![Grafik Tangga Kapasitas R3 dan Perbandingan Profil 1000 VU](evidence/chart_7_r3_ladder_waiting_room.png)

![Grafik Telemetri Mendalam F1 Cand 4a vs Kandidat Optimasi](evidence/chart_10_f1_telemetry_bottleneck.png)

![Diagram Elastisitas Shard dan Backup Kompatibel P3](evidence/diagram_P3_Elasticity_Backup_AsBuilt.png)

### 3.3 Pengukuran Latensi WAN SyncRep (`F2` Kualifikasi `16 ms`) & Rekalkulasi Model `1.000.000` Pengguna
Model `10_ONE_MILLION_CAPACITY_MODEL.md` ([f2-1m-model.json](../../../results/multisite/f2-capacity/f2-1m-model.json)) direkalibrasi pada jangkar **sub-`1,000 ms` teruji di `16 ms` WAN RTT** melalui tangga `teduh-wan-proxy` (`10, 20, 35, 50, 75, 100 VU`, `PROTECTED streaming|sync`):
- **Kualifikasi `16 ms` WAN RTT (`20 VU`, `f2-wan16ms-20vu`):** **`837` orders**, **`35.82 conf/s` (`11.94/s/shard` puncak → `9.55/s/shard` aman @ utilisasi `80%`)**, **`coSucc p95 = 163.29 ms <= 1,000 ms`**, `0.00%` err (`35–100 VU` = `1,131–2,542 ms > 1s`).
- **Ukuran Pool Tepat (`multisite-shard-router.js:104-119`) & Ukuran Backend Gabungan (`Read + Checkout + Login`):** Tiap backend membuka `14 × N_shards` koneksi ke Pgpool situsnya (`14 × B_site` per endpoint Pgpool; `(6+4) × B_total` permintaan primary lintas dua situs → mewajibkan **PgBouncer *transaction pooling*** saat klaster membesar di atas default lokal). Ukuran backend ikut menghitung beban `POST /checkout` & `/demo-login`, bukan hanya katalog `GET /api/products`.

| Skenario Analitis (`@ 9.55/s/shard` `16ms WAN`) | Parameter Beban (`R / W / L`) | App (`J+S`) | Shard (`N`) | Rentang Sensitivitas | Buckets | WAL Cross-Site (`Window Storage`) | 1 Situs Bertahan |
|---|---|---:|---:|---|---:|---:|---|
| **`S1`: 1M Event Visitors** (`10m`) | `20k rps / 500/s / 500/s` | `60` | **`96`** | `[69, 152]` | `16,384` | `9.61 Mbps` (`1,602.75 MiB`) | `248 vCPU / 68 GiB` |
| **`S2`: 1M Conc. + Waiting Rm** | `180k rps / 1k/s / 2.5k/s` | `430` | **`191`** | `[138, 304]` | `32,768` | `19.22 Mbps` (`3,205.49 MiB`) | `679 vCPU / 191 GiB` |
| **`S3`: 1M Conc. Unthrottled** (`5s`) | `180k rps / 20k/s / 10k/s` | `944` | **`4,227`** | `[2831, 6639]` | `65,536` | `384.32 Mbps` (`32,054.9 MiB`) | `9,866 vCPU / 2,557 GiB` |
| **`S4`: 1M Conc. Bots (`0.25s`)** | `976k rps / 240.6k/s / 40k/s` | `8,114` | **`57,962`** | `[34935, 89610]` | `65,536` | `4,622.6 Mbps` (`77,111.27 MiB`) | `132,385 vCPU / 34,127 GiB` |

Ekspansi di atas `64` shard (`4,096 → 16,384 / 65,536` virtual bucket via **Zero-Remap Power-of-Two Split**) dan *distributed Redis waiting room* diklasifikasikan sebagai **protokol desain produksi yang diusulkan**, sedangkan `limit_req` Nginx (`HTTP 429`) diklasifikasikan sebagai **rate-limiting teruji**. Seluruh 5 rekonsiliasi angka (`187.39→227.34` vs `+22.2%`, `8,285` over `~34.44s` vs `30s` hold, `2.91` fixed vs `3.11 ms` inc, `60/s/shard` LAN vs `9.55/s/shard` WAN, dan `91` checkout `503`) tercatat lengkap di [10_ONE_MILLION_CAPACITY_MODEL.md](../10_ONE_MILLION_CAPACITY_MODEL.md).

![Grafik Dampak RTT WAN F2 dan Ukuran Klaster 1 Juta Pengguna](evidence/chart_9_r5_wan_1m_model.png)

