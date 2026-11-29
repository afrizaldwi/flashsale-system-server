# Laporan Pertemuan 1 — Spesifikasi Arsitektur Sistem

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan dan Konteks Arsitektur

Dokumen pertama Pertemuan 1 ini menetapkan **spesifikasi arsitektur lengkap sistem** lintas lima pertemuan praktikum untuk platform e-commerce flash sale **TEDUH** (arsitektur *Elastic Multi-Site Sharding*). Sesuai arahan kuliah oleh **Pak Yasin**, perancangan infrastruktur awan tidak dimulai dari sekadar memilih daftar perangkat atau memperbanyak replika secara buta, melainkan berangkat dari **kebutuhan proses bisnis transaksional** serta identifikasi titik sumbatan tulis (*write bottleneck*) dan *single point of failure*.

Arsitektur ini menolak rancangan lama *global single-primary database* karena seluruh transaksi penulisan keranjang multi-item akan mengantre pada satu node induk tunggal meski jumlah backend maupun replika baca diperbanyak. Sebagai solusi terdistribusi, penulisan dipecah menjadi **shard database independen (default `3` shard aktif, minimum `2`, dapat bertambah elastis menjadi `4` ke atas)** yang disebar bersilang di dua domain kegagalan logis (**Jakarta** dan **Surabaya**) ditambah **Zona Recovery & Control Plane** di luar jalur request HTTP.

---

## 2. Diagram Arsitektur Tiap Pertemuan

Bagian ini merangkum evolusi arsitektur sistem pada kelima pertemuan praktikum dalam format diagram blok ringkas yang selaras dengan implementasi aktual `teduh-multisite`.

### 2.1 Pertemuan 1 — Planning & Application Setup

![Gambar 1.1 Arsitektur Logis Aplikasi TEDUH, Sesi Terpusat, Sharding PostgreSQL & Rencana DRP](../evidence/diagram_13_Ringkas_P1_Arsitektur.png)

*Arsitektur logis aplikasi TEDUH, sesi demo terpusat pada Redis Sentinel, sharding transaksi PostgreSQL, dan rencana cadangan DRP.*

### 2.2 Pertemuan 2 — Containerization

![Gambar 1.2 Topologi Kontainerisasi 31 Kontainer, 11 Jaringan Terisolasi, Pgpool-II & Volume Persisten](../evidence/diagram_14_Ringkas_P2_Containerization.png)

*Topologi orkestrasi Docker Compose multi-situs (`31` kontainer default), segmentasi jaringan app/data/recovery, serta volume persisten.*

### 2.3 Pertemuan 3 — Stress Testing & Autoscaling

![Gambar 1.3 Pemisahan Data Plane (Nginx) dan Control Plane (Controller Host Eksternal)](../evidence/diagram_15_Ringkas_P3_Autoscaling.png)

*Pemisahan data plane dan control plane, penyeimbang beban Nginx dengan resolusi DNS 5 detik, serta kontroler elastisitas eksternal di host.*

### 2.4 Pertemuan 4 — Disaster Recovery Test & Restore

![Gambar 1.4 Alur Backup Fisik/Logis, Arsip WAL Kontinu, Fencing & Rekonsiliasi ACK](../evidence/diagram_16_Ringkas_P4_Disaster_Recovery.png)

*Backup fisik dan logis, arsip WAL kontinu, fencing anti split-brain, pemulihan ke volume kosong, dan rekonsiliasi pengakuan transaksi.*

### 2.5 Pertemuan 5 — File Management & Content Delivery Network (CDN)

![Gambar 1.5 Pemisahan Jalur API dan Aset, Dual-Origin MinIO, Dua Edge Cache & Fallback Express](../evidence/diagram_17_Ringkas_P5_CDN.png)

*Pemisahan jalur `/api/` dan `/assets/`, dual-origin object storage MinIO, dua edge cache Nginx LRU, serta fallback darurat ke Express.*

---

## 3. Arsitektur Aplikasi, Kontrak Bisnis, & Pemisahan Kontroler

Setiap pengunjung dan pembeli melewati alur bisnis penuh dari penjelajahan katalog hingga penerimaan struk transaksi bernomor unik global:

**Tabel 1.1 — Batasan Ruang Lingkup Fungsional & Kontrak Transaksional**

| Domain Bisnis | Perilaku Implementasi Terverifikasi | Alasan Desain & Ruang Lingkup |
|---|---|---|
| **Identitas & Sesi** | Login demo via `POST /api/session/demo-login` (`Alya`, `Bima`, `Citra`, + akun uji) disimpan terpusat pada cluster Redis Sentinel `teduh-sessions` | Memfokuskan pembuktian pada ketahanan sesi terdistribusi lintas kontainer dan lintas situs tanpa kompleksitas OAuth eksternal. |
| **Alamat Pengiriman** | Ditampilkan sebagai **read-only snapshot** (`default_address` dari shard pemilik pembeli, dibekukan permanen ke kolom `orders.delivery_address`) | Menjaga fokus komputasi awan sekaligus menjamin riwayat faktur tidak berubah bila profil diubah. |
| **Pembayaran Simulasi** | Pilihan `QRIS`, `BANK_TRANSFER`, dan `E_WALLET` (`SIMULATED_PAID`), dengan **harga & subtotal dihitung otoritatif oleh PostgreSQL** | Menghindari ketergantungan gateway pembayaran eksternal sambil memastikan validasi harga sisi server aman. |
| **Pasokan Inventori Kanonik** | **`8` SKU berjumlah tepat `940` unit** dipartisi hak stok terpisah (*disjoin*) ke shard aktif | Menjamin hukum kekekalan pasokan global (`Supply = Spendable + Sold + InFlight`) dengan `0` *oversell* di balapan konkuren. |
| **Semantik Respons Jujur** | Wajib header `Idempotency-Key` UUIDv4 mentah; membedakan `201 CREATED`, `200 DUPLICATE`, `409 LOCAL_STOCK_UNAVAILABLE`, `409 SOLD_OUT`, dan `409 IDEMPOTENCY_CONFLICT` | Memberi umpan balik akurat saat stok shard lokal habis dibanding habis global maupun konflik pemakaian kunci. |

**Tabel 1.2 — Pemisahan Jalur Data (Data Plane) dan Kontrol (Control Plane)**

| Komponen | Posisi | Tanggung Jawab Utama |
|---|---|---|
| **Global Router & Ingress Nginx** | *Data Plane* / Jalur Request | Menerima trafik HTTP `:8080`, menjalankan **WAF ringan & Honeypot** di tepi terluar, menimpa `X-Forwarded-For` / `X-Real-IP` dengan `$remote_addr`, menerapkan *rate limiting* per IP asli, membagi request `/api/` via round-robin dengan failover pasif, serta membelokkan `/assets/` ke edge CDN. |
| **Express Backend (`backend-j/s`)** | *Stateless Compute* | Menghitung rute shard `O(1)` di memori (`(buyer_id * 37) % 4096` dan `SHA-256(key) % 4096`), memisahkan pool penulis/kunci/katalog, menerapkan *circuit breaker* pool DB, memvalidasi token operator (`X-Monitor-Token`) pada `/api/admin/*`, serta memvalidasi sesi ke Redis Sentinel (`AUTH_SECRET`). |
| **Host Controller (`db-scaler` & `backend-scaler`)** | *Control Plane* / Proses Host | Memantau CPU DB, rasio koneksi, antrean kunci, latensi probe, dan status DR, lalu memicu penskalaan kontainer atau migrasi shard di luar jalur request HTTP. |
| **Batas Kontroler** | Bukan Proxy HTTP | Request pengguna tidak pernah melewati kontroler; proses *basebackup* atau migrasi shard tidak memblokir thread Nginx. |

---

## 4. Keputusan Desain Database, Keamanan Edge, DRP, CDN, & Batasan Jujur

- **Database Partitioned & SyncRep:** Setiap shard memiliki Pgpool-II dengan *read/write split* (`num_init_children = 64`), Primary PostgreSQL 16 sebagai penulis tunggal per shard, dan Sync Standby di situs pasangan (`synchronous_commit = on`, `FIRST 1`) agar transaksi `201 CREATED` terjamin lintas situs sebelum diakui. Backend terhubung menggunakan peran *least-privilege* `teduh_app` (`FLASH_APP_DB_USER`), dengan dukungan batas waktu pembayaran `PAYMENT_TIMEOUT_SECONDS=300` (`PENDING -> CONFIRMED / EXPIRED`).
- **Pemisahan Pool, Circuit Breaker, & Optimasi Write-Path:** Jalur kunci idempotensi lintas shard dipisahkan ke pool khusus (`keyPools`, default Compose `8`) di luar pool penulis (`writerPools`, default Compose `10`) dengan kueri 1-RTT CTE sehingga memangkas waktu eksekusi lintas shard secara signifikan. Backend juga dilengkapi *circuit breaker* (`CIRCUIT_BREAKER_POOL_THRESHOLD=5`) yang menolak checkout dengan `503` saat pool DB jenuh untuk mencegah *avalanche effect*.
- **Keamanan Berlapis (WAF, Honeypot, Rate-Limit Real-IP, & Proteksi Cache):** `global-router.conf` memblokir User-Agent scanner (`sqlmap`, `nikto`, `nmap`, dll.) dan pola SQLi/XSS/Path Traversal serta menyediakan endpoint *honeypot* (`/.env`, `/.git`, `/wp-login.php`, dll.) yang mengembalikan `403 JSON` dan mencatat `SECURITY_EVENT` ke `stderr`. `site-ingress.conf.template` mengekstrak IP asli via `set_real_ip_from` agar `limit_req` berlaku per pengguna. Selain itu, `AUTH_SECRET` wajib seragam antar instans, `/api/admin/*` wajib menyertakan `X-Monitor-Token` (`MONITOR_OPERATOR_TOKEN`), dan `redis-cache-{j,s}` diproteksi kata sandi (`FLASH_CACHE_REDIS_PASSWORD`).
- **Keterbatasan Jujur Lingkungan Lokal:** Seluruh domain Jakarta, Surabaya, dan Zona Recovery tetap berjalan di atas **1 host lokal (single-node Docker)** dengan `1` `global-router` dan `1` `recovery-backup`. Detail risiko bencana, target `RTO/RPO`, *hard fencing*, dan SLA bulanan disajikan pada laporan Pertemuan 1 terpisah (**`02_P1_Disaster_Recovery_Plan.docx`**).
