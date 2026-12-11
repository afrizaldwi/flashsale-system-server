# Pertemuan 1 — Spesifikasi Arsitektur Sistem & Disaster Recovery Plan (DRP)

## 1.1 Spesifikasi Arsitektur Multi-Site Active-Active

Sistem Flash-Sale E-Commerce TEDUH dibangun di atas arsitektur **Multi-Site Active-Active Elastis** yang memisahkan infrastruktur menjadi tiga domain kegagalan logis: **Site J**, **Site S**, dan **Zona Recovery & Control Plane**.

![Gambar 1.1 Arsitektur Master Lengkap Multi-Site TEDUH (Sumber: TEDUH_Arsitektur_Final.drawio)](../evidence/diagram_TEDUH_Arsitektur_Final.png)

Komponen inti pada jalur request dan data meliputi:
1. **Lapisan Tepi (`global-router` + `ingress-j` / `ingress-s`):** Reverse proxy Nginx `1.28-alpine` (`:8080`) yang menjalankan WAF ringan, Honeypot Trap, *real-IP rate limiting* (`limit_req`), serta penyeimbangan beban round-robin dengan retry pasif antar-situs (`proxy_next_upstream error timeout http_502 non_idempotent`).
2. **Lapisan Aplikasi (`backend-j` & `backend-s`):** Layanan Node.js Express *stateless* (`2` replika awal per situs, dapat melar menjadi `2–6`) yang bertugas sebagai **Shard Router O(1)** atas `4.096` virtual bucket serta pengontrol CDN Edge.
3. **Lapisan Sesi & Katalog (`redis-session-{j,s}` + `redis-sentinel-{j,s,r}` & `redis-cache-{j,s}`):** Redis Session ber-quorum `2/3` Sentinel (`teduh-sessions`) untuk replikasi login lintas situs, terpisah dari Redis Cache katalog (`tmpfs`, `--requirepass`).
4. **Lapisan Database Sharded (`pg-{a,b,c}-{j,s}` + `pool-{a,b,c}-{j,s}`):** Tiga shard aktif (`a`, `b`, `c`) dengan pasangan Primary–Standby bersilang lintas situs (`A` & `C` Primary di `Site J`; `B` Primary di `Site S`) dan `Pgpool-II 4.6` untuk pemisahan R/W serta *connection pooling*.
5. **Lapisan CDN & Aset (`edge-{j,s}` + `minio-{j,s}`):** CDN Nginx LRU (`256m`) di belakang backend dengan dual-origin MinIO berverifikasi manifest SHA-256 (`28` aset).

## 1.2 Rancangan Disaster Recovery Plan (DRP Pertemuan 4 yang Dapat Dijalankan)

Rancangan DRP difokuskan pada skenario kegagalan yang dapat dieksekusi dan diverifikasi langsung pada Pertemuan 4:

**Tabel 1.1 — Skenario DRP Operasional, Mekanisme, & Target SLA**

| Skenario Kegagalan | Mekanisme Pertahanan & Pemulihan | Target RTO / RPO | Verifikasi Operasional |
|---|---|---|---|
| **Henti Penuh `Site J` atau `Site S`** | Replikasi sinkron **`SyncRep FIRST 1` (`PROTECTED`)** menjamin transaksi tercatat di kedua situs sebelum `201 CREATED`; saat 1 situs padam, koordinator melakukan *fencing* (`.fenced`), mempromosikan Standby (`pg_promote`), membuka mode `DEGRADED`, lalu memulihkan situs yang bangkit via **`pg_rewind`** menuju `PROTECTED`. | **RTO <= 300s**, **RPO = 0s** | Uji simetris `Site J <-> Site S` + tolak boot primary lama (**`exit 78`**). |
| **Pemisahan Jaringan / Split-Brain** | Berkas penanda `.fenced` pada volume PostgreSQL menolak node primary lama melakukan boot tulis (`FENCING REFUSAL`, `exit 78`) hingga menjalani sinkronisasi `pg_rewind`. | **`0` Split-Brain Write** | Pengujian `docker compose run pg-a-j` saat ter-fence menghasilkan `exit 78`. |
| **Hilangnya Sesi Login Saat Situs Padam** | Redis Sentinel (`redis-sentinel-{j,s,r}`, quorum `2/3`) mempromosikan replika sesi yang tersisa sehingga token login tetap valid lintas situs. | **Sesi Tetap Hidup** | Request `/api/session/me` & checkout lanjutan tetap sukses setelah failover. |
| **Backup Periodik Zona Recovery** | Kontainer `recovery-backup` menjalankan backup terjadwal tiap **`30 detik`** menggunakan `pg_dump -Fc` ke `.multisite-recovery/<project>/scheduled/` dengan retensi *sliding window* **`4`** snapshot terbaru (`latest.json`) disertai arsip WAL kontinu (`/recovery-wal`). | **Interval `30s`**, **Retensi `4`**, `RPO <= 60s` | Validasi `pg_restore --list` (`tocEntries: 91`) & digest `sha256` tiap `30s`. |

Transisi ketahanan klaster mengikuti mesin status berurut: **`PROTECTED -> FENCING -> DEGRADED -> REPROTECTING -> PROTECTED`**.

**Prosedur Operasional DRP yang Dijalankan pada Pertemuan 4:**
1. **Deteksi & Isolasi (*Fencing*):** Ketika seluruh kontainer pada satu situs (`Site J` atau `Site S`) padam, situs lawan mendeteksi hilangnya *heartbeat* lalu menulis penanda `.fenced` pada volume primary lama untuk mencegah *split-brain* apabila situs lama menyala mendadak.
2. **Promosi Layanan Lintas Situs:** Standby PostgreSQL pada situs yang bertahan dipromosikan menjadi primary baru (`pg_ctl promote`), replika Redis Session dilepas menjadi mandiri (`REPLICAOF NO ONE`) dengan kuorum Sentinel `2/3`, dan `Pgpool-II` serta `global-router` diarahkan ke situs aktif sehingga layanan tetap berjalan pada mode **`DEGRADED`** tanpa kehilangan transaksi (`RPO = 0`).
3. **Pemulihan & Failback (`pg_rewind`):** Setelah situs yang padam kembali daring, skrip pemulihan menjalankan `pg_rewind` untuk menyinkronkan timeline WAL terhadap primary aktif, menghapus penanda `.fenced` setelah sinkron, dan mengembalikan klaster ke mode **`PROTECTED`**.

---

# Pertemuan 2 — Kontainerisasi & Topologi Multi-Site

Orkestrasi sistem berjalan menggunakan **Docker Compose** (bukan Docker Swarm, karena penempatan *primary–standby* shard, IP subnet terisolasi, *SyncRep*, dan *live bucket migration* memerlukan kontrol topologi presisi per node) dibantu daemon/worker Node.js (`db-scaler.cjs` dan container `recovery-backup`).

**Tabel 2.1 — Inventaris Resmi `31` Kontainer Default (`3` Shard Aktif)**

| Lapisan Layanan | Situs `Site J` | Situs `Site S` | Zona Recovery / Global | Total Kontainer |
|---|---|---|---|---|
| **Global Router (Reverse Proxy & WAF)** | — | — | `global-router` (`nginx:1.28-alpine`) | **`1` Kontainer** |
| **Ingress & Rate-Limit Per Situs** | `ingress-j` | `ingress-s` | — | **`2` Kontainer** |
| **Backend Express (Stateless)** | `backend-j-1`, `backend-j-2` (`2–6`) | `backend-s-1`, `backend-s-2` (`2–6`) | — | **`4` Kontainer** |
| **Router Pgpool-II 4.6** | `pool-a-j`, `pool-b-j`, `pool-c-j` | `pool-a-s`, `pool-b-s`, `pool-c-s` | — | **`6` Kontainer** |
| **Database PostgreSQL 16** | `pg-a-j` (Pri), `pg-b-j` (Sync), `pg-c-j` (Pri) | `pg-a-s` (Sync), `pg-b-s` (Pri), `pg-c-s` (Sync) | — | **`6` Kontainer** |
| **Redis Session & Sentinel** | `redis-session-j`, `redis-sentinel-j` | `redis-session-s`, `redis-sentinel-s` | `redis-sentinel-r` | **`5` Kontainer** |
| **Redis Catalog Cache** | `redis-cache-j` | `redis-cache-s` | — | **`2` Kontainer** |
| **MinIO Origin & CDN Edge** | `minio-j`, `edge-j` | `minio-s`, `edge-s` | `asset-admin` (on-demand) | **`4` Kontainer** |
| **Scheduled Backup Worker** | — | — | `recovery-backup` (`30s` loop) | **`1` Kontainer** |
| **TOTAL AKTIF** | **`14` Kontainer** | **`14` Kontainer** | **`3` Kontainer** | **`31` Kontainer** |

Untuk menjaga isolasi *fault domain* sekaligus mendukung komunikasi lintas situs, jaringan kontainer dipisahkan ke dalam segmen privat per situs (`j-app`, `j-data`, `j-assets`, `s-app`, `s-data`, `s-assets`) dan segmen lintas situs (`global-ingress`, `xsite-db`, `xsite-session`, `xsite-assets`, `recovery-net`). Pada konfigurasi dua perangkat fisik (`teduh-2host`), seluruh trafik lintas host antar-situs (`xsite-db`, `xsite-session`, `xsite-assets`) diteruskan melalui kontainer *ambassador* `alpine/socat` sehingga topologi port `Pgpool`, `PostgreSQL`, `Redis Sentinel`, dan `MinIO` tetap identik tanpa mengubah logika aplikasi.

---

# Pertemuan 3 — Stress Testing `10–1,000 VU` & Autoscaling

## 3.1 Mekanisme Autoscaling Backend & Database (`db-scaler.cjs` + `watch`)

Daemon `db-scaler.cjs` bersama `backend-scaler.cjs` memantau metrik multi-sinyal setiap 5 detik (CPU PostgreSQL, rasio koneksi Pgpool, *orders/s*, latensi probe transaksi, *lock waits*, dan CPU backend) dan dapat dipantau secara *real-time* lewat **`node scripts/multisite/db-scaler.cjs watch`**:
- **Backend Scale-Out/In:** Saat CPU backend melewati ambang atas (`>= 75%`) namun DB belum jenuh (`<= 1` sinyal DB tinggi), replika `backend-j/s` bertambah otomatis (`2 -> 6` per situs).
- **Database Auto-Sharding (`3 -> 4`):** Hanya dipicu apabila `>= 2` sinyal DB tinggi terpenuhi secara berkelanjutan (*sustained ticks*) sehingga mencegah skala palsu akibat lonjakan CPU sesaat.

## 3.2 Hasil Uji Beban Live Tangga `10–1,000 VU` (`tests/multisite/multisite-bench.js`)

Pengujian dijalankan langsung terhadap klaster `teduh-multisite` (`3` shard aktif `a, b, c`) menggunakan skrip `scripts/multisite/bench-runner.cjs` dan generator `k6` (`tests/multisite/multisite-bench.js`) dengan rincian skenario sebagai berikut:
- **Target & Data Uji:** Gateway tunggal `http://127.0.0.1:8080`, `15.000` akun pembeli sintetis (`BUYER_COUNT=15000`), `seed=20261211`, dan reset kondisi awal sebelum tiap tahap (`--reset`).
- **Eksekutor & Tahapan Beban (`ramping-vus`):** Setiap tingkat VU dijalankan sebagai tahap terpisah yang naik bertahap selama `rampSeconds` (`2–6 detik`) lalu ditahan konstan selama `15–25 detik` (ditambah `gracefulRampDown`/`gracefulStop` `5 detik`):
  1. **Profil `c-standard` (`10`, `50`, `100`, `200`, `500`, `1.000 VU`):** mensimulasikan campuran realistis **`40%` baca katalog** (`GET /api/products`) dan **`60%` alur transaksi checkout multi-item** (`POST /api/session/demo-login` saat sesi belum aktif/berubah, lalu `POST /api/flashsale/checkout` dengan header `Idempotency-Key` UUID acak dan `1–2` SKU per keranjang) dengan jeda *think time* `250 ms` (±40% jitter, yakni `150–350 ms`).
  2. **Profil `browse` (`1.000 VU`):** mensimulasikan lonjakan pembaca katalog penuh (**`100%` `GET /api/products`**, `think time` `250 ms`) selama `ramp 4s + 15s`.

![Gambar 3.1 Hasil Empiris Throughput dan Latensi Tangga Beban 10–1,000 VU](../evidence/chart_v6_10_1000vu.png)

**Tabel 3.1 — Matriks Hasil Live Uji Beban `10–1,000 VU` (`results/multisite/final-v6/summary.json`)**

| Tingkat Beban & Profil | `k6 RPS` | `k6 Conf/s` | `Wall Conf/s` | Order Tercipta | `Catalog p95` (ms) | `coSucc p50` (ms) | `coSucc p95` (ms) | `Tech Err / 429` | Audit Integritas |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 10 VU (`c-standard`) | 40.76 | **20.32** | 17.90 | 352 | 28.55 | 27.41 | **59.63** | 0.28% | **PASS** (`auditOk: true`) |
| 50 VU (`c-standard`) | 187.88 | **96.75** | 86.58 | 1,774 | 55.12 | 35.35 | **116.83** | 0.06% | **PASS** (`auditOk: true`) |
| 100 VU (`c-standard`) | 275.40 | **140.19** | 133.83 | 2,592 | 164.47 | 137.38 | **433.16** | 0.41% | **PASS** (`auditOk: true`) |
| 200 VU (`c-standard`) | 521.11 | **189.64** | 181.60 | 4,644 | 136.17 | 198.24 | **824.04** | 15.17% | **PASS** (`auditOk: true`) |
| 500 VU (`c-standard`) | 1137.65 | **112.56** | 104.18 | 2,898 | 331.81 | 526.87 | **1932.34** | 41.73% | **PASS** (`auditOk: true`) |
| 1,000 VU (`c-standard`) | 1641.97 | **59.41** | 51.49 | 1,915 | 572.74 | 1010.47 | **3417.55** | 48.92% | **PASS** (`auditOk: true`) |
| 1,000 VU (`browse`) | 2614.57 | — | — | 0 | 402.12 | — | — | 59.15% | **PASS** (`auditOk: true`) |

**Tabel 3.2 — Rincian Durasi, Volume Request & Titik Kemunculan Technical Error (`results/multisite/final-v6/v6-*.json`)**

| Tahap Beban | Durasi (`ramp + sustain`) | Total Request | HTTP `429` (Rate-Limit) | HTTP `503` (Backend/DB) | HTTP `504` (Timeout GW) | Client Timeout | Total `Tech Err` |
|---|---|---:|---:|---:|---:|---:|---:|
| 10 VU (`c-standard`) | ramp 2s + 15s (~19.7s) | 706 | 0 | 0 | 2 | 0 | **0.28%** |
| 50 VU (`c-standard`) | ramp 3s + 15s (~20.5s) | 3,445 | 0 | 0 | 2 | 0 | **0.06%** |
| 100 VU (`c-standard`) | ramp 3s + 15s (~19.4s) | 5,092 | 0 | 19 | 2 | 0 | **0.41%** |
| 200 VU (`c-standard`) | ramp 4s + 20s (~25.6s) | 12,761 | 1,405 | 528 | 3 | 0 | **15.17%** |
| 500 VU (`c-standard`) | ramp 5s + 20s (~27.8s) | 29,290 | 9,696 | 2,523 | 3 | 0 | **41.73%** |
| 1,000 VU (`c-standard`) | ramp 6s + 25s (~37.2s) | 52,926 | 20,951 | 4,705 | 4 | 230 | **48.92%** |
| 1,000 VU (`browse`) | ramp 4s + 15s (~24.1s) | 50,580 | 29,914 | 0 | 2 | 0 | **59.15%** |

**Analisis Teknis Hasil & Titik Awal Kemunculan Error (`10–1,000 VU`):**
1. **Tahap `10–50 VU` (`0–20,5 detik`, `706` s.d. `3.445` request) — Bersih Tanpa `429` & `503`:** Seluruh alur transaksi berjalan mulus (`coSucc p95` `59,63 ms` pada `10 VU` dan `116,83 ms` pada `50 VU`; `0` `429`, `0` `503`, `0` timeout). Hanya tercatat `2` HTTP `504` (`0,28%` dan `0,06%`) pada saat transisi DNS/upstream awal di `ingress-j-1`, dengan tingkat sukses checkout mencapai `99,72%–99,89%`.
2. **Mulai Munculnya `503` Ringan — Tahap `100 VU` (`19,4 detik`, `5.092` request, `275,40 RPS`):** Mulai muncul **`19` HTTP `503`** (`err503Other`, plus `2` `504` = `0,41%` dari `5.092` request) saat beban melampaui `~275 RPS`, sedangkan *rate-limiter* `429` masih **`0`** dan `99,27%` (`2.592/2.611`) checkout tetap sukses dengan `coSucc p95 = 433,16 ms`.
3. **Titik Infleksi Lonjakan Technical Error — Tahap `200 VU` (`25,6 detik`, `12.761` request, `521,11 RPS`):** Technical error melonjak tajam dari `0,41%` menjadi **`15,17%`** (`1.936` dari `12.761` request) ketika laju menembus `~521 RPS` (melewati ambang `>5.000` request pada tahap sebelumnya). Mayoritas berasal dari **`1.405` HTTP `429`** (*rate-limiter* Nginx karena seluruh 200 VU berasal dari satu IP penguji `127.0.0.1`) dan **`528` HTTP `503`** (antrean backend saat CPU `backend-s-2` menyentuh `95,22%`), namun latensi transaksi sukses masih di bawah target (`coSucc p95 = 824,04 ms`) dengan puncak throughput **`189,64 orders/detik`** (`4.644` order) dan `0` *client timeout*.
4. **Saturasi Berat & Kemunculan Client Timeout — Tahap `500–1.000 VU` (`27,8–37,2 detik`, `29.290–52.926` request):** Pada **`500 VU`** (`1.137,65 RPS`), technical error naik menjadi **`41,73%`** (`9.696` `429`, `2.522` `503`, `1` `503 DB`, `3` `504`, `0` timeout). **Client timeout (`errTimeout`) baru mulai muncul pertama kali pada tahap `1.000 VU c-standard`** (`37,2 detik`, `52.926` request, `1.641,97 RPS`) sebanyak **`230` request** (`0,43%`) di samping `20.951` `429` dan `4.704` `503` saat CPU kedua backend `backend-s-1/2` jenuh di `~104–105%`. Sementara pada **`1.000 VU browse`** (`2.614,57 RPS`, `50.580` request), **`59,15%`** penolakan hampir seluruhnya berupa **`29.914` HTTP `429`** di lapisan Nginx (`0` `503`, `0` timeout).
5. **Integritas Data 100% Terjaga:** Pada seluruh **`7/7`** skenario pengujian (`10 VU` hingga `1,000 VU`), fungsi audit pasca-beban menyatakan **`auditOk: true`** (`0` stok negatif, `0` duplikasi ID/kunci, `0` pelanggaran kepemilikan shard).

---

# Pertemuan 4 — Uji Disaster Recovery & Backup Otomatis

## 4.1 Hasil Uji Failover Simetris Live (`scripts/multisite/verify-c7.cjs`)

Pengujian DR dijalankan langsung terhadap klaster `teduh-multisite` dengan mensimulasikan **padam total pada `Site J`** lalu **padam total simetris pada `Site S`**, lengkap dengan uji tolak node ter-fence (`exit 78`) dan pemulihan otomatis `pg_rewind`:

**Tabel 4.1 — Hasil Live Uji Disaster Recovery (`results/multisite/c7-ha/c7-verification.json`)**

| Tahap Uji DR Live | Gangguan & Aksi Pemulihan | Waktu Terukur (RTO) | Durabilitas & Hasil Verifikasi |
|---|---|---|---|
| **1. Henti Penuh `Site J`** | Seluruh layanan `Site J` dimatikan saat order aktif berjalan → fencing & promosi `pg-a-s`, `pg-c-s` di `Site S` | **`46,952 ms` (`46.95s`)** | **`3/3` order DEGRADED sukses (`201`)** via `Site S` & `/` (`RPO = 0s`). |
| **2. Uji Split-Brain (`.fenced`)** | Mencoba menyalakan kembali kontainer primary lama `pg-a-j` sebelum *rewind* | Langsung Ditolak | **`exit code 78` (`FENCING REFUSAL`)** — 0 split-brain write. |
| **3. Failback `Site J` (`pg_rewind`)** | Rejoin seluruh shard `a, b, c` di `Site J` via `pg_rewind` + switchover primary asal | **`109,515 ms` (`109.52s`)** | Status kembali **`PROTECTED`**; `2/2` order pasca-pemulihan sukses `PROTECTED`; **0 order hilang di Shard A**. |
| **4. Henti Penuh `Site S` (Simetris)** | Seluruh layanan `Site S` dimatikan → promosi `pg-b-j` di `Site J` + Sentinel quorum | **`45,944 ms` (`45.94s`)** | **`3/3` order DEGRADED sukses (`201`)** melalui `Site J`. |
| **5. Failback `Site S` (`pg_rewind`)** | Rejoin shard `a, b, c` di `Site S` via `pg_rewind` + pulih `6/6` Pgpool (`2/2 UP`) | **`83,691 ms` (`83.69s`)** | Audit akhir: **`11/11` order utuh**, `0` duplikat, `0` selisih stok, `681` entri jurnal. |

![Gambar 4.1 Pra-Padam: Seluruh Shard PROTECTED streaming|sync Antara Site J dan Site S](../evidence/dr_01_protected_pre_outage.png)

![Gambar 4.2 Saat Insiden Site J Padam Total (DEGRADED): Site S Mengambil Alih Seluruh Trafik, Sesi & Aset](../evidence/dr_02_site-j_outage_degraded.png)

![Gambar 4.3 Pasca Failback: pg_rewind Berhasil & Seluruh Shard Kembali Ke Status PROTECTED](../evidence/dr_03_post_recovery_protected.png)

## 4.2 Bukti Backup Terjadwal Otomatis (`recovery-backup`, Retensi `4` Sliding Window)

Inspeksi langsung pada `.multisite-recovery/teduh-multisite/scheduled/latest.json` membuktikan kontainer `recovery-backup` aktif membuat cadangan logis per shard setiap **`30 detik`** dan menjaga tepat **`4`** folder snapshot terbaru di disk (folder tertua otomatis dihapus sesudah snapshot baru terverifikasi):
- **ID Snapshot Terakhir:** `sched-20261211T080904Z` (`2026-12-11T08:09:05Z`)
- **Status Verifikasi `pg_restore --list`:** `activeBackedUp = 3`, `verified = 3`, `skippedOrFailed = 0` (`91` entri TOC pada masing-masing `a.dump`, `b.dump`, `c.dump`, dilengkapi checksum `sha256` dan penanda `lastArchivedWal`).
- **Keterkaitan dengan Failover:** Saat 1 situs mati, layanan tidak menunggu proses restore dump karena seluruh transaksi terlindungi secara sinkron oleh `SyncRep FIRST 1`; backup terjadwal `30 detik` beserta `/recovery-wal` berperan sebagai cadangan pemulihan total apabila kedua situs hilang bersamaan.

---

# Pertemuan 5 — Content Delivery Network (CDN) & Dual-Origin MinIO

Arsitektur CDN menerapkan **Opsi A (CDN Edge di belakang backend Express)** agar seluruh jalur aset `/assets/*` tetap terpantau dan memiliki mekanisme failover bertingkat tanpa menyentuh PostgreSQL:
- **Alur Normal & Whitelist Ketat:** `global-router -> ingress-{j,s} -> backend-{j,s} -> edge-{j,s} (Nginx LRU cache 256m, TTL 5m) -> minio-{j,s} (28 aset terverifikasi SHA-256)`. Pada `cdn-edge.conf.template`, hanya metode `GET` yang diizinkan untuk ekstensi `.webp`, `.svg`, serta berkas *bundle* ber-hash (`/assets/bundle/*.[a-f0-9]{16}.(js|css)`).
- **Siklus Cache & Stale-Serving:** Permintaan awal menghasilkan `X-Cache-Status: MISS/EXPIRED` lalu `HIT` pada permintaan berikutnya (`proxy_cache_lock on` mencegah *thundering herd* ke MinIO). Saat origin sibuk atau mengalami gangguan sesaat (`500/502/503/504`/timeout), Edge tetap dapat menyajikan cache lama lewat `proxy_cache_use_stale`.

**Tabel 5.1 — Konfigurasi Edge Cache & Matriks Failover CDN Berlapis (`cdn-edge.conf.template` & `server.js`)**

| Lapisan / Skenario | Mekanisme Pengendali | Parameter / Header Bukti | Perilaku Sistem |
|---|---|---|---|
| **Cache Hit Normal (`edge-j/s`)** | Nginx `proxy_cache cdn_cache` (`levels=1:2`, `inactive=30m`) | `max_size=256m`, `TTL=5m`, `X-Cache-Status: HIT` | Aset statis dilayani langsung dari disk cache Edge tanpa membebani MinIO maupun DB. |
| **Origin MinIO Lokal Padam** | Upstream `object_store` pada Nginx Edge (`max_fails=2`, `fail_timeout=3s`) | `X-Origin-Addr` beralih ke `${PEER_MINIO_HOST}:9000` (`backup`) | Edge otomatis mengambil objek dari MinIO situs lawan via jaringan `xsite-assets`. |
| **Edge Lokal (`edge-j/s`) Padam** | Kontrol CDN di `server.js` (`LOCAL_EDGE_HOST` -> `PEER_EDGE_HOST`) | `AbortSignal.timeout(2500)`, **`X-Asset-Via: backend-><host>`** | Backend otomatis mengalihkan fetch aset ke Edge situs lawan. |
| **Kedua Edge Padam Bersamaan** | Fallback darurat pada backend Express (`server.js`) | **`X-Asset-Fallback: express`** + `asset-manifest.sha256` | Express langsung melayani berkas statis dari `/frontend` dengan integritas manifest terjaga. |

---

# Bab Khusus — Revisi Implementasi & Video Demonstrasi (Bagian 1–5)

- **Link Video Demonstrasi Lengkap (Bagian 1–5):** https://youtu.be/uQQDMLbh8HY?si=_iep-N77pCL4NT70  
  *(Video tersebut memuat penjelasan kode dan demonstrasi langsung seluruh 5 bagian revisi: Bagian 1 Redis Histori Login, Bagian 2 Pembagian Data & CPU/RAM Shard Docker, Bagian 3 Penanganan Data Scale-Out/Scale-In, Bagian 4 Kontrol CDN Backend, serta Bagian 5 Demo Failover Fisik 2 Laptop.)*

## 1. Redis Histori Login Pengguna (`backend/src/config/session-store.js`)
Selain menyimpan token sesi aktif dengan kunci `demo:session:<sha256(token)>` (`TTL = 3.600 detik`, direplikasi `redis-session-j -> redis-session-s` di bawah Redis Sentinel quorum `2/3`), setiap permintaan `POST /api/session/demo-login` kini mencatat **histori login pengguna** ke dalam struktur list Redis **`demo:login_history`**:
- Payload catatan (`loginRecord`) berisi `user_id`, `name`, `site`, dan timestamp ISO (`at`).
- Pencatatan dijalankan dalam satu pipeline transaksi Redis bersama pembuatan token (`tx.lPush('demo:login_history', loginRecord)` + `tx.lTrim('demo:login_history', 0, 199)` sehingga terjaga maksimal 200 entri terbaru).
- Endpoint **`GET /api/session/history`** disediakan untuk membaca riwayat login langsung dari Redis via `lRange('demo:login_history', 0, limit - 1)`.

## 2. Pembagian Data Shard & Ukuran CPU/RAM per Shard di Docker (`scripts/multisite/topology.cjs`)
- **Pembagian Data (`4.096` Virtual Bucket):** Setiap pengguna dan pesanan diarahkan ke shard secara O(1) dengan rumus `buyer_bucket = (user_id * 37) % 4096`. Pada 3 shard aktif saat ini, pembagian bucket terukur merata: **Shard A** memegang **`1,366`** bucket (`Primary: Site J`, `Standby: Site S`), **Shard B** **`1,365`** bucket (`Primary: Site S`, `Standby: Site J`), dan **Shard C** **`1,365`** bucket (`Primary: Site J`, `Standby: Site S`) untuk tabel `users`, `orders`, `order_items`, `buyer_quota`, `buyer_buckets`, `key_buckets`, `key_bindings`, serta alokasi stok `catalogSupply`.
- **Alokasi CPU & RAM per Shard di Docker (`topology.cjs` & `docker-compose.shards.generated.yml`):**
  - Setiap kontainer node PostgreSQL shard (`pg-{a,b,c}-{j,s}`): **`mem_limit: 1024m`** (`1 GiB` per node, terverifikasi `Mem=1073741824` via `docker inspect`) dan **`NanoCpus=0` (*shared host CPU*)** secara default, atau dapat dibatasi eksplisit per shard melalui environment `TEDUH_PG_CPUS`.
  - Setiap kontainer router `Pgpool-II` (`pool-{a,b,c}-{j,s}`): **`mem_limit: 256m`** dengan *shared host CPU*.

## 3. Penanganan Data Saat Scale-Out & Pengembaliannya Saat Scale-In (`scripts/multisite/live-migration.cjs`)
- **Saat Scale-Out (`rebalanceOnScaleOut`) — Data Tidak Dihapus:** Ketika `Shard D` dibuat, sistem mengambil irisan bucket secara proporsional lalu memanggil `migrateBuckets` untuk **menyalin (*copy/upsert*)** seluruh data milik bucket tersebut (`users`, `orders`, `order_items`, `buyer_quota`, `buyer_buckets`, `key_bindings`, serta hak stok `transferStockRights`) ke `Shard D` terlebih dahulu. Barulah pada tahap **`finalized`**—sesudah data terverifikasi masuk di `Shard D` dan `topology-manifest.json` memindahkan routing—baris lama bucket tersebut di shard asal dibersihkan agar tidak ada data ganda.
- **Saat Scale-In (`scaleInRetireShard`) — Cara Mengembalikan Data:** Ketika beban turun dan `Shard D` akan dimatikan, data di `Shard D` **tidak langsung dihapus**. Kontainer ditandai `draining`, lalu `scaleInRetireShard` memanggil `migrateBuckets` kembali secara *round-robin* untuk memindahkan seluruh bucket pembeli, order, kuota, dan sisa stok produk dari `Shard D` kembali ke `Shard A, B, dan C`, memverifikasi audit konservasi data, baru kemudian menonaktifkan `Shard D`.

## 4. Kontrol CDN di Backend (`backend/src/api/server.js`)
Kontrol CDN dijalankan langsung di lapisan backend Express (`server.js` baris `20–50`) pada rute `/assets/*`:
- Backend mendefinisikan urutan target Edge `[process.env.LOCAL_EDGE_HOST, process.env.PEER_EDGE_HOST]` dengan batas waktu `AbortSignal.timeout(2500)`.
- Permintaan dicoba ke Edge lokal terlebih dahulu; bila timeout atau gagal (`!upstream.ok`), backend otomatis beralih ke `PEER_EDGE_HOST` lintas situs, meneruskan header cache (`X-Cache-Status`, `X-Edge-Site`, `Cache-Control`, `ETag`), dan menempelkan header jejak **`X-Asset-Via: backend-><host>`**.
- Jika kedua Edge gagal bersamaan, backend mengeksekusi fallback darurat dengan melayani aset langsung dari disk `/frontend` disertai header **`X-Asset-Fallback: express`**.

## 5. Uji Failover Fisik Lintas 2 Laptop (`teduh-2host`)
Bagian kelima dalam video di atas (`https://youtu.be/uQQDMLbh8HY?si=_iep-N77pCL4NT70`) mendemokan langsung skenario failover fisik antar dua perangkat terpisah (`Site J` & `Site S`):
1. **Kondisi Awal (2 Laptop Hidup):** `Site J` dan `Site S` terhubung melalui *ambassador* `alpine/socat`; dilakukan login `Alya Demo` dan pembuatan pesanan pada Shard `a`, `b`, dan `c` dalam mode `PROTECTED` (`SyncRep FIRST 1`).
2. **Simulasi Bencana:** Seluruh layanan `Site J` di Mesin 1 dimatikan.
3. **Promosi Failover di Mesin 2 (`Site S`):** `pg_ctl promote` pada `pg-a-s` & `pg-c-s`, pelepasan `synchronous_standby_names` di `pg-b-s`, promosi `redis-session-s` (`REPLICAOF NO ONE`) & Redis Sentinel, serta pembaruan `topology-manifest.json`, `pool-a/c-s`, dan retry `non_idempotent` di `global-router.conf`.
4. **Pembuktian Akhir di Mesin 2:** Sesi login **`Alya Demo`** tetap bertahan, gambar produk tetap tampil lewat CDN `edge-s`, **`0` data hilang** (`RPO = 0`), dan transaksi checkout baru tetap sukses `201 CREATED`.
