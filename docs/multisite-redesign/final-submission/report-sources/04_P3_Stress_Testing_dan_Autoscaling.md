# Laporan Pertemuan 3 — Stress Testing dan Autoscaling

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan, Metodologi Transaksional Jujur, & Pemisahan Data/Control Plane

Laporan Pertemuan 3 menyajikan evaluasi menyeluruh terhadap **autoscaling stateless backend, optimasi jalur tulis database (pemisahan pool kunci + 1-RTT CTE), skalabilitas terkontrol `2 vs 3 vs 4` shard, daemon elastisitas otonom (`db-scaler.cjs`), tangga beban `10–1,000 VU` beserta telemetri komponen, pengujian empiris berskala 1 juta pengunjung/permintaan, serta pemodelan kapasitas bersyarat menuju 1.000.000 pengguna**.

Semua skenario beban dijalankan pada **`tests/multisite/multisite-bench.js`** dan **`tests/multisite/q1-million-bench.js`** dengan transaksi nyata (`POST /api/session/demo-login`, `GET /api/products`, `/assets/*`, dan `POST /api/flashsale/checkout` ber-header unik UUIDv4 `Idempotency-Key`), serta **memisahkan tegas latensi sukses `201 CREATED` (`coSucc p95`)** dari penolakan cepat bisnis (`409`) maupun replay (`200`), agar penolakan cepat tidak menyamarkan antrean tulis DB.

![Gambar 3.1 Pemisahan Data Plane (Nginx) dan Control Plane (Controller Host Eksternal) Pada Uji Beban](../evidence/diagram_15_Ringkas_P3_Autoscaling.png)

*Pemisahan data plane dan control plane, penyeimbang beban Nginx resolver 5 detik, serta kontroler elastisitas eksternal di host.*

## 2. Autoscaling Backend Stateless vs Database Write Bottleneck

Eksperimen membuktikan bahwa menskalakan container Express backend hanya menyelesaikan kemacetan apabila *bottleneck* terletak pada komputasi aplikasi:
1. **Beban CPU-Bound / Katalog (`40` konkuren):** Peningkatan `backend-j/s` dari **`2+2 -> 3+3`** menaikkan throughput **`+81,1%` RPS**, dan kontainer baru tersambung otomatis via Nginx `resolve valid=5s` tanpa memutus sesi Redis.
2. **Beban Saturasi Tulis Database (`1,000 VU`):** Saat *bottleneck* sudah berada pada kunci baris (*row lock*) dan antrean disk PostgreSQL, menaikkan replika backend `2+2 -> 3+3` **malah menurunkan order terkonfirmasi sebesar `-9,2%` (`5,900 -> 5,357` order)** karena memperbanyak antrean Pgpool dan *context switching* PostgreSQL.

## 3. Optimasi Write-Path & Eksperimen Terkontrol `2 vs 3 vs 4` Shard

Pemrofilan komponen membuktikan sumber latensi terbesar pada jalur *cross-shard* (~`66,7%` transaksi saat `3` shard) berasal dari 5 round-trip *key-binding* yang berebutan slot dengan pool penulis. Perbaikan arsitektur—memisahkan **`keyPools`** dari **`writerPools`** (pada uji baseline `4`/`6`, lalu pada konfigurasi Compose terkini di-tuning menjadi default `writer=10`, `key=8`, `catalog=6`) dan memadatkan prapengesahan menjadi **1-RTT CTE SQL**—memberikan lonjakan besar pada uji standar `500 VU` (`40/60` multi-item):

![Gambar 3.2 Pemrofilan Komponen & Kinerja Optimasi Write-Path vs Pra-Optimasi (500 VU)](../evidence/chart_6_r2_cand4a_profile.png)

- **Throughput `500 VU`:** Throughput jendela aktif k6 meningkat **`+21,32%`** (`187,39 -> 227,34` `conf/s`), sedangkan throughput *wall-clock* runner meningkat **`+22,18%`** (`178.89 -> 218.56 conf/s`, `p95` membaik, **`0,00%` tech error**).
- **Pemangkasan Latensi Internal:** Waktu rata-rata transaksi **cross-shard** turun **`1,724,58 -> 926,00 ms`**, dan **same-shard** turun **`970,58 -> 508,62 ms`**.

Pada eksperimen terkontrol **`2 vs 3 vs 4` shard** (`500 VU`, stok awal `940` unit & workload identik), penambahan shard meredakan antrean lock per shard (*checkout p95* membaik pada variasi skala inkremental per shard: **`3,329,74 -> 3,121,69 -> 2,813,19 ms`**), tetapi **waktu `WAL fsync` disk justru memanjang (`2,91 -> 4,01 -> 4,67 ms/commit`; dan `3,11 -> 4,68 ms` pada variasi inkremental)** karena seluruh database masih berbagi **satu perangkat SSD fisik (`sdd`)**.

![Gambar 3.3 Perbandingan Skalabilitas Terkontrol 2, 3, dan 4 Shard (Anggaran Tetap vs Inkremental)](../evidence/chart_5_r1_shard_scaling.png)

## 4. Elastisitas Database Otonom (`db-scaler.cjs`)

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

### 4.1 Penanganan Data Saat Scale-Out & Pengembalian Data Saat Scale-In (`live-migration.cjs`)

- **Apakah data dihapus saat Scale-Out?** **Tidak hilang.** Ketika `rebalanceOnScaleOut` membuat **`Shard D`**, sistem terlebih dahulu **menyalin (*copy/upsert*)** seluruh data milik bucket yang dipindahkan (`users`, `orders`, `order_items`, `buyer_quota`, `buyer_buckets`, `key_buckets`, `key_bindings`, beserta alokasi stok produk) dari shard sumber (`A/B/C`) ke `Shard D`. Setelah data di `Shard D` terverifikasi dan `topology-manifest.json` memindahkan kepemilikan bucket ke `Shard D`, barulah baris lama bucket tersebut di shard sumber dibersihkan (`DELETE FROM ...`) agar tidak terjadi duplikasi data antar-shard.
- **Bagaimana mengembalikan datanya saat Scale-In?** Ketika beban turun dan `scaleInRetireShard` menonaktifkan `Shard D`, data di `Shard D` **tidak langsung dihapus**. Seluruh bucket, pesanan, kuota pembeli, dan sisa stok produk di `Shard D` **dimigrasikan kembali secara *live*** ke shard A/B/C terlebih dahulu, diverifikasi konservasi stok & jumlah order (`auditOk`), baru kemudian `Shard D` masuk status `retired` dan kontainernya dihentikan.

- **Operasional Daemon Persisten & Siklus Otomatis:** Peluncuran terpisah Windows (`win32_wmi_detached`) dilengkapi validasi command line PID, kunci eksekusi, dan penghentian bersih. Dalam verifikasi terpisah pada fixture skala, daemon eksternal PID `32984` lulus pemeriksaan *stale-PID cleanup* & blokir ganda, otomatis mengeksekusi **`SCALE_OUT 3 -> 4`** saat beban live mencapai **`97,97%` DB CPU & `233,09` orders/detik** (`4.920` total order, `0` selisih stok), lalu otomatis **`SCALE_IN 4 -> 3`** saat jeda (`auditOk: true`). *(Saat runtime default aktif sekarang, `stack.cjs ps` menjaga PID **`27664`** terus berdetak `running: true`.)*

## 5. Tangga Konkurensi `10–1,000 VU`, Telemetri Komponen, & Penetapan Jujur `PARTIAL`

> [!IMPORTANT]
> **`200 VU` merupakan tingkat concurrency steady-state tertinggi yang telah diuji dan memenuhi target `<= 1.000 ms` pada workload checkout intensif (`40%` baca / `60%` checkout multi-item).** Angka tersebut bukanlah batas mutlak mesin ataupun jaminan kondisi *cold-start*. Sebaliknya, pada **1,000 VU tanpa pembatasan (unthrottled)**, uji dinyatakan **PARTIAL secara jujur** karena `coSucc p95` melewati ambang `1.000 ms` akibat saturasi disk tunggal `sdd`.

**Tabel 3.1 — Matriks Terukur Tangga Kinerja (`< 1 ms` LAN Lokal, `3` Shard)**

| Skenario Pengujian | Concurrency & Beban | K6 `conf/s` | Wall `conf/s` | `coSucc p95` (ms) | `cat p95` (ms) | Tech Err % | Status Gate (`<= 1,000 ms`) |
|---|---|---:|---:|---:|---:|---:|---|
| **Tangga `200 VU` (Hangat)** | `200 VU` (~`34,4s` hangat) | **`240.56`** | **`234.79`** | **`737.47`** | `81.90` | **`0.00%`** | **LOLOS** (`8,285/8,484` = `97,65%`) |
| **Uji Ulang `200 VU` (Dingin Awal)** | `200 VU` (run dingin awal) | `176.93` | `162.04` | **`1230.78`** | `172.68` | `0.00%` | Ekor *cold-start* `> 1s` (`82,2%` CPU) |
| **Uji Ulang `200 VU` (Hangat Ulang)** | `200 VU` (2 run hangat ulang) | `213,28 / 220,95` | `203,35 / 214,19` | **`898,04 / 814,78`** | `24,8–33,6` | **`0.00%`** | **LOLOS HANGAT** (`7,371` & `7,681` order) |
| **Uji Batas `225 VU`** | `225 VU` / `30s` | `222.18` | `207.37` | **`1049.31`** | `106.23` | `0.00%` | **TIDAK LOLOS** (`> 1.000 ms`) |
| **Uji Batas `250 VU`** | `250 VU` / `30s` | `210.76` | `195.80` | **`1311.25`** | `131.60` | `0.00%` | **TIDAK LOLOS** (`> 1.000 ms`) |
| **Beban Baca Murni `1,000 VU`** | `1,000 VU` / `30s` (`100%` baca) | — (`2354.8 rps`) | — | — | **`384.51`** | `0.00%` | **LOLOS BACA** |
| **Uji Beban `1,000 VU` Campuran** | `1,000 VU` / `60s` (`40/60`) | **`195.88`** | **`188.84`** | **`6628.65`** | `157.21` | **`1.06%`** | **`PARTIAL`** (`13,105/13,846 = 94,65% < 95%`, `auditOk: true`) |
| **Uji Ulang `1,000 VU` & Hot-Skew `80%`** | `1,000 VU` (ulang & skew `80%`) | `176,1–195,9` | `173,3–191,8` | `4,877–7,303` | `97,1–171,3` | `0,88–2,99%` | Sub-95% rasio konfirmasi (`673` `503` pada ulang; `1,471` tolak bisnis jujur pada skew) |
| **Balapan `50 vs 500` & Rate-Limit `429`** | Balapan `50` unit / `limit_req 429` | — / `147.51` | — | — / `5658.11` | — / `218.38` | `0%` / `37,02%` | Race: `50` sukses / `450` `409` / `0` oversell; Rate-limit: `14,010` `429` (`5,508` order) |

![Gambar 3.4 Tangga Konkurensi 10-1,000 VU & Penilaian Rate-Limiting Tepi](../evidence/chart_7_r3_ladder_waiting_room.png)

![Gambar 3.5 Telemetri Komponen: Penolakan Kandidat Lanjutan & Bukti Bottleneck SSD sdd](../evidence/chart_10_f1_telemetry_bottleneck.png)

Tiga kandidat optimasi lanjutan (penyesuaian pool tambahan, pengurangan round-trip parsial pada key shard, dan *group commit WAL*) **ditolak** karena memicu `3,72%` error atau menaikkan latensi lantai `200 VU` di atas `1.000 ms` (`1,038,5 ms` dan `1,207,3 ms`), sehingga konfigurasi dasar saat ini tetap dipertahankan.

- **Perlindungan Beban Tepi & Anti-Avalanche (WAF, Real-IP Rate Limit, & Circuit Breaker):** Pada konfigurasi terkini, `global-router` meneruskan `X-Forwarded-For $remote_addr` & `X-Real-IP $remote_addr` serta memblokir lalu lintas scanner/payload berbahaya via WAF sebelum menyentuh ingress. Di `site-ingress.conf.template`, `set_real_ip_from` memastikan `limit_req` (`RATE_LIMIT_CHECKOUT`, `RATE_LIMIT_LOGIN`, `RATE_LIMIT_API`) dihitung per IP asli pengguna, bukan terakumulasi pada IP tunggal `global-router`. Selain itu, backend menerapkan *circuit breaker* (`CIRCUIT_BREAKER_POOL_THRESHOLD=5`) yang langsung mengembalikan `503 Retry-After: 2` ketika pool DB jenuh guna mencegah *avalanche effect*.

## 6. Pengujian Empiris Skala 1 Juta & Audit Reproduksibilitas

Untuk membedakan secara jujur **eksekusi beban bervolume 1 juta** dari **pencapaian tepat 1.000.000 pengunjung dalam tenggat waktu keras (`600 s` / `20 menit`)** di atas satu host laptop, bagian ini menyandingkan pengujian awal dengan pengujian ulang teraudit:

![Gambar 3.6 Audit Reproduksibilitas Pengujian 1 Juta & Beban Operasional (3 -> 4 Shard Otonom)](../evidence/chart_11_q1_million_tests.png)

**Tabel 3.2 — Matriks Terukur Uji Skala 1 Juta, Beban Operasional, Stok `940`, & Commit-in-Doubt**

| Eksperimen Skala 1 Juta | Konfigurasi & Jadwal Kedatangan | Reqs (`RPS`) | Pengunjung Selesai (`Pre-Deadline`) vs Drop | `coSucc p95` / Err % | Pencapaian Target & Integritas |
|---|---|---|---|---|---|
| **`1M` HTTP Requests (Awal)** | `160 VU`, `70/20/5/5` (`583.56s`) | **`1,049,982`** (`1,808.04/s`) | `1,000,000` iterasi; **`49,923`** order; `0` drop | **`868.95 ms`** / `0.01%` | **Tercapai `1,05M` req**, `auditOk: true` |
| **`1M` Pengunjung Unik (Awal)** | `200 VU` unik (`1%` beli; `527.02s`) | **`1,119,987`** (`2,136.96/s`) | `1.000.000` mulai / **`999,958` selesai** (`42` fail) | **`902.46 ms`** / `0.00%` | Run awal tinggi; `42` `5xx`, `auditOk: true` |
| **`1M` Pengunjung Ulang (Batas `20m`)** | `200 VU`, ID deterministik (`1204.6s`) | `844,901` (`703.8/s`) | **`754,375` (`0` gagal, checksum partisi tepat)**; **`245,625` drop batas `20m`** | **`713.54 ms`** / **`0.00%`** | **PARTIAL (Variansi Host)** — bukti jujur batas `20m` |
| **Kedatangan `1,667/s` (Awal)** | `1,667/s × 600s` (`maxVUs=800`, tanpa backup) | `1,111,330` (`1,852.17/s`) | `992,258` / `1,000,200` jadwal (**`7,943` drop**); `9,923` order | **`113.7 ms`** / `0.00%` | Belum tembus penuh `1M/600s` (`99,21%`) |
| **Kedatangan Eksak `5.000/3s` (`1.000.000`)** | Tepat **`5,000/3s × 600s = 1,000,000`** (`maxVUs=1,100`) | `376,583` (`619.7/s`) | **`281,930` `<=600s`** (`282,658` tot); **`657,274` drop** | `2,539.85 ms` / `15.95%` | **TIDAK capai `1M` dlm `600s`** (`auditOk: true`, `0` corrupt) |
| **Kedatangan `5.000/3s` + Backup & Scaler** | Sama (`5,000/3s × 600s`) + backup `30s` + daemon scaler | `390,813` (`642.8/s`) | **`318,981` `<=600s`**; `647,586` drop; **`3,201` order** | `2,300.97 ms` / `8.38%` | **Otonom `3->4`** (`789` order di shard baru, `3` dump `verified=4`) |
| **Lonjakan Overload `1,500 VU`** | Ramp `100->1,500->100 VU` (`94.76s`) | `56,996` | `19,714` HTTP / **`19,721` DB** (**`7` timeout commit-doubt**) | `5,700.26 ms` / `2.61% -> 0%` | Degradasi terkendali + pulih drain, `auditOk: true` |
| **Stok Langka `940` (`600/s × 15s`)** | `600/s × 15s` ke pasokan kanonik **`940` unit** | `6,790` (`419.4/s`) | **`290` order sukses** + **`656` tolak `409`** (`628` `SOLD_OUT`, `28` `LOCAL`) | `1,386.74 ms` / `10.85%` | **`0` oversell**, konfirmasi atomik stok langka |
| **Bukti Rekonsiliasi Commit-in-Doubt** | **`5/5` pemutusan paksa TCP `25 ms`** di tengah commit + retry UUID | `5` percobaan | **`5/5` ter-commit diam di DB (`+1`)** -> retry key sama membalas **`200 DUPLICATE`** | Idempoten eksak | **`100%` single-debit terjaga** (`0` kunci ganda) |

**Kesimpulan Jujur Uji 1 Juta:** Pengujian berulang membuktikan batas variansi host lokal dan saturasi antrean sehingga target eksak `1.000.000` pengunjung di bawah `600 detik` belum tercapai konsisten pada 1 laptop (`PARTIAL` dipertahankan). Sebaliknya, integritas database (`0` oversell pada stok langka `940`, **`5/5` rekonsiliasi commit-in-doubt**, dan **`SCALE_OUT 3->4` + backup terjadwal `30s`** di tengah beban) berjalan `100%` bersih (`auditOk: true`).

## 7. Model Kapasitas Bersyarat 1.000.000 Pengguna (`16 ms` WAN SyncRep)

![Gambar 3.7 Tangga Kualifikasi 16 ms WAN SyncRep & Pemodelan Cluster Berskala 1 Juta Pengguna](../evidence/chart_9_r5_wan_1m_model.png)

> [!CAUTION]
> **Keterbatasan Model Skala Penuh:** Angka sizing di bawah ini adalah **estimasi kapasitas bersyarat; belum divalidasi melalui deployment nyata pada skala tersebut**. Uji `100 VU` @ `16 ms` WAN baru berjalan `1` kali (*single-trial*), kapasitas login `150 req/s/backend` adalah asumsi analitik, dan tanpa arsitektur berbasis *cell* + PgBouncer di depan lapisan pooling, membuka `3` `pg.Pool` per shard per backend akan melampaui batas koneksi Pgpool (`num_init_children = 64`).

Dengan menyuntikkan RTT WAN realistis **`16 ms` pada replikasi sinkron**, jangkar teruji sub-1-detik berada pada **`20 VU` (`35,82 conf/s`, `coSucc p95 = 163,29 ms <= 1,000 ms`, `0,00%` error)** atau **`9,55 confirmed orders/detik/shard`** (utilisasi aman `80%` & margin `1,30×`):

**Tabel 3.3 — Estimasi Bersyarat Kebutuhan Cluster Menuju 1.000.000 Pengguna**

| Skenario Populasi `1.000.000` | Beban Puncak Asumsi | Estimasi Shard Wajib (`@9,55/s`) | Estimasi Backend Total (`J+S`) | Min Buket Power-of-2 Usulan | Catatan & Kondisi Implementasi |
|---|---|---|---|---|---|
| **1M Pengunjung Event `10` Menit** | `500` conf/s (`20,000` read/s) | **`96`** (`[69, 152]`) | **`60`** (`30+30`) | **`8,192`** | Estimasi bersyarat; perlu multi-node NVMe terpisah & *upstream proxy multiplexing*. |
| **1M Concurrent + Proposed Waiting Room** | **`1,000`** conf/s (cap token edge) | **`191`** (`[138, 304]`) | **`430`** (`215+215`) | **`16,384`** | **Catatan:** `limit_req` (`429`) pada Nginx saat ini hanyalah rate-limiter, *belum* FIFO *waiting room* penuh. |
| **1M Concurrent Tanpa Batas (`5s` pacing)** | `20,000` conf/s | **`4,227`** (`[2.831, 6.639]`) | **`944`** (`472+472`) | **`524,288`** | Memicu `11,970,864` objek `pg.Pool` tanpa *cell routing* -> rancangan bersyarat. |
| **1M Bot Agresif (`0,25s` think time)** | `240,560` conf/s | **`57,962`** (`[34.935, 89.610]`) | **`8,114`** (`4.057+4.057`) | **`4,194,304`** | Tidak layak secara ekonomis -> membuktikan perlunya *Edge WAF, Rate-Limit, & Waiting Room*. |
