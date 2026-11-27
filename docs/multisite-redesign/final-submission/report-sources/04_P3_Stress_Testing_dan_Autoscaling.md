# Laporan Pertemuan 3 — Stress Testing dan Autoscaling

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — `Cand 4a`)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan, Metodologi Transaksional Jujur, & Arsitektur Master

Laporan Pertemuan 3 menyajikan evaluasi menyeluruh terhadap **autoscaling stateless backend, optimasi write-path database `Cand 4a`, skalabilitas terkontrol `2 vs 3 vs 4` shard, daemon elastisitas otonom (`db-scaler.cjs`), tangga beban `10–1,000 VU` + telemetri `F1`, pengujian empiris berskala 1 juta volume/kedatangan (`Q1`), serta pemodelan kapasitas bersyarat 1.000.000 pengguna (`F2 / Z2`)**.

Semua skenario beban dijalankan pada **`tests/multisite/multisite-bench.js`** dan **`tests/multisite/q1-million-bench.js`** dengan transaksi nyata (`POST /api/session/demo-login`, `GET /api/products`, `/assets/*`, dan `POST /api/flashsale/checkout` ber-header unik UUIDv4 `Idempotency-Key`), serta **memisahkan tegas latensi sukses `201 CREATED` (`coSucc p95`)** dari penolakan cepat bisnis (`409`) maupun replay (`200`), agar penolakan cepat tidak menyamarkan hambatan antrean tulis DB.

![Gambar 3.1 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 Sebagai Subjek Uji Beban P3](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

## 2. Autoscaling Backend Stateless vs Database Write Bottleneck (`C8.6` & `Cand 3b`)

![Gambar 3.2 Arsitektur Autoscaling Stateless Backend & Dynamic DNS Resolver 5 Detik](../evidence/diagram_07_Autoscaling_Backend_Stateless.png)

Eksperimen membuktikan bahwa menskalakan container Express backend hanya menyelesaikan kemacetan apabila bottleneck terletak pada komputasi aplikasi:
1. **Beban CPU-Bound / Katalog (`C8.6`, `40` konkuren):** Peningkatan `backend-j/s` dari **`2+2 -> 3+3`** menaikkan throughput **`+81,1%` RPS**, dan kontainer baru tersambung otomatis via Nginx `resolve valid=5s` tanpa memutus sesi Redis.
2. **Beban Saturasi Tulis Database (`Cand 3b`, `1,000 VU`):** Saat bottleneck sudah berada pada lock baris dan antrean disk PostgreSQL, menaikkan replika backend `2+2 -> 3+3` **malah menurunkan order terkonfirmasi sebesar `-9,2%` (`5,900 -> 5,357` order)** karena memperbanyak antrean Pgpool dan *context switching* PostgreSQL.

## 3. Optimasi Write-Path `Cand 4a` (R2) & Eksperimen Terkontrol `2 vs 3 vs 4` Shard (R1)

Pemrofilan R2 membuktikan sumber latensi terbesar pada jalur *cross-shard* (~`66,7%` transaksi saat `N=3`) berasal dari 5 RTT *key-binding* yang berebutan slot dengan `writerPools`. Perbaikan **`Candidate 4a` (`Cand 4a`)**—memisahkan **`keyPools (max=4)`** dari **`writerPools (max=6)`** dan memadatkan prapengesahan menjadi **1-RTT CTE SQL**—memberikan lonjakan besar pada uji standar `500 VU` (`40/60` multi-item):

![Gambar 3.3 Pemrofilan Komponen R2 & Kinerja Cand 4a vs Pra-Optimasi (500 VU)](../evidence/chart_6_r2_cand4a_profile.png)

![Gambar 3.4 Ringkasan Siklus Optimasi C9 (Cand 1 -> Cand 3a -> Counterexample Cand 3b)](../evidence/chart_1_c9_optimization.png)

- **Throughput `500 VU` `C-standard`:** Throughput jendela aktif k6 meningkat **`+21,32%`** (`187,39 -> 227,34` `conf/s`), sedangkan throughput *wall-clock* runner meningkat **`+22,18%`** (`178.89 -> 218.56 conf/s`, `p95` membaik, **`0,00%` tech error**; dua definisi jendela pengukuran tersebut dicatat berdampingan sesuai audit Z2/F2).
- **Pemangkasan Latensi Internal:** Waktu rata-rata transaksi **cross-shard** turun **`1,724,58 -> 926,00 ms`**, dan **same-shard** turun **`970,58 -> 508,62 ms`**.

Pada eksperimen R1 terkontrol **`2 vs 3 vs 4` shard** (`500 VU`, stok awal `940` unit & workload identik), penambahan shard meredakan antrean lock per shard (*checkout p95* membaik pada anggaran inkremental `448 MiB`/node: **`3,329,74 -> 3,121,69 -> 2,813,19 ms`**), tetapi **waktu `WAL fsync` disk justru memanjang (`2,91 -> 4,01 -> 4,67 ms/commit`; dan `3,11 -> 4,68 ms` pada variasi inkremental)** karena seluruh database masih berbagi **satu perangkat SSD fisik (`sdd`)**.

![Gambar 3.5 Perbandingan Skalabilitas Terkontrol 2, 3, dan 4 Shard (Anggaran Tetap vs Inkremental)](../evidence/chart_5_r1_shard_scaling.png)

## 4. Elastisitas Database Otonom (`db-scaler.cjs`) & State Machine Migrasi

![Gambar 3.6 Kontroler Elastisitas Otonom db-scaler.cjs (Di Luar Request Path) & Transaksi Migrasi](../evidence/diagram_08_Elastisitas_Database_dan_Migrasi.png)

![Gambar 3.7 Ringkasan Siklus Elastisitas N=3->4->3->2->3 & Uji Bencana DRP](../evidence/chart_4_c8_c11_elasticity_dr.png)

Cuplikan kebijakan evaluasi multi-sinyal pada **`scripts/multisite/db-scaler.cjs`** (`baris 210–232`) menegaskan mengapa autoscaler DB TEDUH tidak pernah memicu skala sembarang dari 1 metrik CPU saja:

```javascript
const signalsHigh = [];
if (ag.maxCpuPct >= policy.dbCpuHighPct) signalsHigh.push(`db_cpu=${ag.maxCpuPct}%`);
if (ag.maxConnRatio >= policy.dbConnHighRatio) signalsHigh.push(`db_conn=${ag.maxConnRatio}`);
if (ag.totalOrdersPerSec >= policy.ordersPerSecHigh) signalsHigh.push(`orders_ps=${ag.totalOrdersPerSec}`);
if (ag.maxProbeMs >= policy.txLatencyHighMs) signalsHigh.push(`tx_lat=${ag.maxProbeMs}ms`);
if (ag.maxLockWaits >= policy.lockWaitHigh) signalsHigh.push(`locks=${ag.maxLockWaits}`);

let bottleneckType = 'NONE';
if (signalsHigh.length >= 2) bottleneckType = 'DB_SATURATION';
else if (ag.backendCpuMax >= policy.backendCpuHighPct && signalsHigh.length <= 1) bottleneckType = 'BACKEND_SATURATION';
else if (signalsHigh.length === 1 && signalsHigh[0].startsWith('db_cpu=')) bottleneckType = 'CPU_ONLY_NOT_DB_SCALE';

if (metrics.drActive) {
  return { action: 'NONE', reason: 'DR_ACTIVE_OR_UNPROTECTED', bottleneckType, signalsHigh, nextHighStreak: 0, nextLowStreak: 0 };
}
```

- **Operasional Otonom `daemon` Persisten (`V5` Diperbaiki):** Pada fase **V5**, cacat siklus hidup lama (`ctx.root` kosong & `detached` child terhenti saat subshell Windows keluar) diperbaiki lewat peluncur terpisah **`win32_wmi_detached`** + pengecekan command line PID + kunci eksekusi `db-scaler.lock.json` + penghentian bersih `db-scaler.stop`. Dalam verifikasi terpisah **`v5-daemon-scale.json`** (`teduh-ms-scale`), daemon eksternal PID `32984` lulus pemeriksaan *stale-PID cleanup* & blokir ganda, otomatis mengeksekusi **`SCALE_OUT 3 -> 4(d)`** saat beban live mencapai **`97,97%` DB CPU & `233,09` orders/detik** (`4.920` total order, `0` selisih stok), lalu otomatis **`SCALE_IN 4 -> 3`** saat jeda (`auditOk: true`), melengkapi uji terdahulu `R1` (`3->4->3`, `7` order pada shard `d`) dan `C8.4` (`3->4->3->2->3`). *(Saat runtime default aktif sekarang, `stack.cjs ps` terkonfirmasi menjaga PID **`23140`** terus berdetak `running: true`.)*

## 5. Tangga Konkurensi `10–1,000 VU`, Telemetri F1, & Penetapan Jujur `C10 = PARTIAL`

> [!IMPORTANT]
> **`200 VU` merupakan tingkat concurrency steady-state tertinggi yang telah diuji dan memenuhi target `<= 1.000 ms` pada workload checkout intensif (`C-standard 40/60`) tersebut.** Angka tersebut bukanlah batas mutlak mesin ataupun jaminan kondisi *cold-start*. Sebaliknya, pada **`1,000 VU` unthrottled**, uji dinyatakan **`PARTIAL` secara jujur** karena `coSucc p95` melewati ambang `1.000 ms` akibat saturasi disk tunggal `sdd`.

**Tabel 3.1 — Matriks Terukur Tangga Kinerja `Cand 4a` (`< 1 ms` LAN Lokal, `3` Shard)**

| Skenario / Run | Concurrency & Beban | K6 `conf/s` | Wall `conf/s` | `coSucc p95` (ms) | `cat p95` (ms) | Tech Err % | Status Gate (`<= 1,000 ms`) |
|---|---|---:|---:|---:|---:|---:|---|
| `r3-ladder-200vu` (`C-std 40/60`) | `200 VU` (~`34,4s` hangat) | **`240.56`** | **`234.79`** | **`737.47`** | `81.90` | **`0.00%`** | **LOLOS** (`8,285/8,484` = `97,65%`) |
| `f1-cand4a-repeat-200vu-r1` | `200 VU` (run dingin awal) | `176.93` | `162.04` | **`1230.78`** | `172.68` | `0.00%` | Ekor *cold-start* `> 1s` (`82,2%` CPU) |
| `f1-cand4a-repeat-200vu-r2 / r3` | `200 VU` (hangat ulang) | `213,28 / 220,95` | `203,35 / 214,19` | **`898,04 / 814,78`** | `24,8–33,6` | **`0.00%`** | **LOLOS HANGAT** (`7,371` & `7,681` order) |
| `f1-cand4a-qual-225vu` | `225 VU` / `30s` | `222.18` | `207.37` | **`1049.31`** | `106.23` | `0.00%` | **TIDAK LOLOS** (`> 1.000 ms`) |
| `f1-cand4a-qual-250vu` | `250 VU` / `30s` | `210.76` | `195.80` | **`1311.25`** | `131.60` | `0.00%` | **TIDAK LOLOS** (`> 1.000 ms`) |
| `r3-1000vu-browse` (`100/0` baca) | `1,000 VU` / `30s` | — (`2354.8 rps`) | — | — | **`384.51`** | `0.00%` | **LOLOS BACA** |
| `f1-cand4a-1000vu-60s` (`C-std 40/60`) | `1,000 VU` / `60s` | **`195.88`** | **`188.84`** | **`6628.65`** | `157.21` | **`1.06%`** | **`PARTIAL`** (`13,105/13,846 = 94,65% < 95%`, `auditOk: true`) |
| `r3-1000vu-cstd-r2` & `chotskew-r1` | `1,000 VU` (uji ulang & skew 80%) | `176,1–195,9` | `173,3–191,8` | `4,877–7,303` | `97,1–171,3` | `0,88–2,99%` | Sub-95% valid ratio (`94,64%` akibat `673` `503` pada `r2`; `88,68%` akibat `1,471` penolakan bisnis jujur pada `skew`) |
| `r3-race-50vs500` & `waiting-room` | Balapan `50` unit / `limit_req 429` | — / `147.51` | — | — / `5658.11` | — / `218.38` | `0%` / `37,02%` | Race: `50` sukses / `450` `409` / `0` oversell; WR: `14,010` `429` + `91` checkout `503` (`5,508` order) |

![Gambar 3.8 Tangga Konkurensi 10-1,000 VU Cand 4a & Penilaian Rate-Limiting Tepi (R3)](../evidence/chart_7_r3_ladder_waiting_room.png)

![Gambar 3.9 Profil Latensi 10-1,000 VU & Perbandingan Beban R3](../evidence/chart_2_c10_ladder_latency.png)

![Gambar 3.10 Telemetri F1: Penolakan Jujur Kandidat F1-C1/C2/C3 & Bukti Bottleneck SSD sdd](../evidence/chart_10_f1_telemetry_bottleneck.png)

Pada fase **F1**, seluruh tiga kandidat lanjutan (**`F1-C1`**, **`F1-C2`** [yang hanya mengurangi SQL round trip `reserveKeyExternal` pada key shard], dan **`F1-C3`** [group commit WAL]) **ditolak** karena memicu `3,72%` error (`F1-C1`) atau menaikkan latensi lantai `200 VU` di atas `1.000 ms` (`1,038,5 ms` dan `1,207,3 ms`), sehingga **`Cand 4a` tetap dipertahankan**. Timestamp tepat kemunculan error `503` pertama di `r3-cstd` dicatat sebagai `Unavailable` karena berkas aliran `.ndjson` mentah tidak disimpan di `.gitignore`.

## 6. Pengujian Empiris Skala 1 Juta & Audit Reproduksibilitas V4 (`Q1` & `V4`)

Untuk membedakan secara jujur **eksekusi beban bervolume 1 juta** dari **pencapaian tepat 1.000.000 pengunjung dalam tenggat waktu keras (`600 s` / `20 menit`)** di atas satu host laptop, bagian ini menyandingkan seri awal **`Q1` (`teduh-ms-q1`)** dengan eksperimen ulang teraudit **`V4` (`teduh-ms-q1-v4`, `v4-summary.json`)**:

![Gambar 3.11 Audit Reproduksibilitas Q1 vs V4 & Beban Operasional (N=3 -> 4 Otonom)](../evidence/chart_11_q1_million_tests.png)

**Tabel 3.2 — Matriks Terukur Q1 Awal vs Uji Ulang V4, Beban Operasional, Stok `940`, & Commit-in-Doubt**

| Eksperimen (`Q1 / V4`) | Konfigurasi & Jadwal Kedatangan | Reqs (`RPS`) | Pengunjung Selesai (`Pre-Deadline`) vs Drop | `coSucc p95` / Err % | Pencapaian Target & Integritas |
|---|---|---:|---|---|---|
| **`Q1 T1` `1M` HTTP Reqs** | `160 VU`, `70/20/5/5` (`583.56s`) | **`1,049,982`** (`1,808.04/s`) | `1,000,000` iterasi; **`49,923`** order; `0` drop | **`868.95 ms`** / `0.01%` | **Tercapai `1,05M` req**, `auditOk: true` |
| **`Q1 T2` Awal (`1M` Vis.)** | `200 VU` unik (`1%` beli; `527.02s`) | **`1,119,987`** (`2,136.96/s`) | `1.000.000` mulai / **`999,958` selesai** (`42` fail) | **`902.46 ms`** / `0.00%` | Run awal tinggi; `42` `5xx`, `auditOk: true` |
| **`V4 T2` Repeat (`20m` Cap)** | `200 VU`, ID deterministik `v4-000000..` (`1204.6s`) | `844,901` (`703.8/s`) | **`754,375` (`0` gagal, checksum partisi tepat)**; **`245,625` drop batas `20m`** | **`713.54 ms`** / **`0.00%`** | **PARTIAL (Variansi Host)** — bukti jujur `20m` cap |
| **`Q1 T3` Awal (`1,667/s`)** | `1,667/s × 600s` (`maxVUs=800`, `backups=no`) | `1,111,330` (`1,852.17/s`) | `992,258` / `1,000,200` jadwal (**`7,943` drop**); `9,923` order | **`113.7 ms`** / `0.00%` | Belum tembus penuh `1M/600s` (`99,21%`) |
| **`V4 T3` Exact (`5.000/3s`)** | Tepat **`5,000/3s × 600s = 1,000,000`** (`maxVUs=1,100`) | `376,583` (`619.7/s`) | **`281,930` `<=600s`** (`282,658` tot); **`657,274` drop** | `2,539.85 ms` / `15.95%` | **TIDAK capai `1M` dlm `600s`** (`auditOk: true`, `0` corrupt) |
| **`V4 T3` Ops Overhead** | Sama (`5,000/3s × 600s`) + **`FLASH_BACKUP=yes (30s)`** + **`db-scaler`** | `390,813` (`642.8/s`) | **`318,981` `<=600s`**; `647,586` drop; **`3,201` order** | `2,300.97 ms` / `8.38%` | **Otonom `3->4(d)`** (`789` order di `d`, `3` dump `verified=4`) |
| **`Q1 T4` Overload `1,500 VU`** | Ramp `100->1,500->100 VU` (`94.76s`) | `56,996` | `19,714` HTTP / **`19,721` DB** (**`7` timeout commit-doubt**) | `5,700.26 ms` / `2.61% -> 0%` | Degradasi terkendali + pulih drain, `auditOk: true` |
| **`V4` Scarcity Arrival `940`** | `600/s × 15s` ke pasokan kanonik **`940` unit** | `6,790` (`419.4/s`) | **`290` order sukses** + **`656` tolak `409`** (`628` `SOLD_OUT`, `28` `LOCAL`) | `1,386.74 ms` / `10.85%` | **`0` oversell**, konfirmasi atomik stok langka |
| **`V4` Commit-in-Doubt Proof** | **`5/5` pemutusan paksa TCP `25 ms`** di tengah commit + retry UUID | `5` percobaan | **`5/5` ter-commit diam di DB (`+1`)** -> retry key sama membalas **`200 DUPLICATE`** | Idempoten eksak | **`100%` single-debit terjaga** (`0` kunci ganda) |

**Kesimpulan Jujur `Q1 + V4`:** Eksperimen membuktikan bahwa meskipun host lokal pernah menuntaskan `1.049.982` HTTP request (`T1`) serta `999.958` (`T2`) / `992.258` (`T3`) di run awal, **pengulangan V4 secara jujur membuktikan batas variansi host lokal dan saturasi antrean sehingga target eksak `1.000.000` pengunjung di bawah `600 detik` belum tercapai konsisten pada 1 laptop (`C10 = PARTIAL` dipertahankan)**. Di sisi positif, integritas database (`0` oversell pada stok langka `940`, **`5/5` rekonsiliasi commit-in-doubt**, dan pemisahan **`SCALE_OUT 3->4` + backup terjadwal `30s`** di tengah beban V4 Ops Overhead) berjalan `100%` bersih (`auditOk: true`).

## 7. Model Kapasitas Bersyarat 1.000.000 Pengguna (`16 ms` WAN SyncRep & Audit Z2/F2)

![Gambar 3.12 Tangga Kualifikasi 16 ms WAN SyncRep & Pemodelan Cluster Berskala 1 Juta Pengguna](../evidence/chart_9_r5_wan_1m_model.png)

> [!CAUTION]
> **Keterbatasan Model Skala Penuh (Koreksi Wajib Z2/Q2):** Angka sizing cluster `S1–S4` di bawah ini adalah **estimasi kapasitas bersyarat; belum divalidasi melalui deployment nyata pada skala tersebut**. Selain itu: (1) uji `100 VU` @ `16 ms` WAN hanya berjalan `1` kali (*single-trial*), sementara `10 VU` mengalami lonjakan awal `1,346,07 ms`; (2) kapasitas login `150 req/s/backend` adalah asumsi analitik scrypt/Redis, bukan hasil stress test terisolasi `/demo-login`; (3) **`multisite-shard-router.js` (`baris 104–119`) membuka `3` objek `pg.Pool` per shard per backend (`14` slot/shard/backend) terhadap Pgpool `num_init_children = 64`**, sehingga melewati skala `S1` (`17,280` objek pool; `420` slot/Pgpool) arsitektur **wajib** memakai arsitektur berbasis *cell* dan **PgBouncer di depan lapisan pooling** (bukan di belakang Pgpool!).

Dengan menyuntikkan RTT WAN realistis **`16 ms` pada `SyncRep FIRST 1` (`teduh-wan-proxy`)**, jangkar teruji sub-1-detik berada pada **`20 VU` (`35,82 conf/s`, `coSucc p95 = 163,29 ms <= 1,000 ms`, `0,00%` error)** atau **`9,55 confirmed orders/detik/shard`** (utilisasi aman `80%` & margin `1,30×`):

**Tabel 3.3 — Estimasi Bersyarat Kebutuhan Cluster `S1–S4` Menuju 1.000.000 Pengguna (`F2 / Z2`)**

| Skenario (`1.000.000` Populasi) | Beban Puncak Asumsi | Estimasi Shard Wajib (`@9,55/s`) | Estimasi Backend Total (`J+S`) | Min Buket Power-of-2 Usulan | Catatan & Kondisi Implementasi |
|---|---|---|---|---|---|
| **`S1`:** 1M Pengunjung Event `10m` | `500` conf/s (`20,000` read/s) | **`96`** (`[69, 152]`) | **`60`** (`30+30`) | **`8,192`** | Estimasi bersyarat; perlu multi-node NVMe terpisah & *upstream proxy multiplexing*. |
| **`S2`:** 1M Concurrent + *Proposed Waiting Room* | **`1,000`** conf/s (cap token edge) | **`191`** (`[138, 304]`) | **`430`** (`215+215`) | **`16,384`** | **Catatan:** `limit_req` (`429`) pada Nginx saat ini hanyalah rate-limiter, *belum* FIFO *waiting room* penuh. |
| **`S3`:** 1M Concurrent Tanpa Batas (`5s` pacing) | `20,000` conf/s | **`4,227`** (`[2.831, 6.639]`) | **`944`** (`472+472`) | **`524,288`** | Memicu `11,970,864` objek `pg.Pool` tanpa *cell routing* -> rancangan bersyarat. |
| **`S4`:** 1M Bot Agresif (`0,25s` think time) | `240,560` conf/s | **`57,962`** (`[34.935, 89.610]`) | **`8,114`** (`4.057+4.057`) | **`4,194,304`** | Tidak layak secara ekonomis -> membuktikan perlunya *Edge WAF, Rate-Limit, & Waiting Room*. |
