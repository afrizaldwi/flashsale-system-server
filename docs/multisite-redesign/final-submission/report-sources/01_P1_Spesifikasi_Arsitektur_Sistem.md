# Laporan Pertemuan 1 — Spesifikasi Arsitektur Sistem

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — `Cand 4a`)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan, Konteks Bisnis, dan Penolakan Global Single-Primary

Dokumen pertama Pertemuan 1 ini menetapkan **spesifikasi arsitektur lengkap sistem** (`P1–P5`) untuk platform e-commerce flash sale **TEDUH** (`Revision 2 — Elastic Multi-Site Sharding`, konfigurasi **`Cand 4a`**). Sesuai kritik kuliah oleh **Pak Yasin**, perancangan infrastruktur awan tidak boleh dimulai dari sekadar memilih daftar perangkat atau memperbanyak replika secara buta, melainkan berangkat dari **kebutuhan proses bisnis transaksional** serta identifikasi titik sumbatan tulis (*write bottleneck*) maupun *single point of failure*.

Secara spesifik, arsitektur ini menolak rancangan lama *global single-primary database* karena seluruh transaksi penulisan keranjang multi-item akan mengantre pada satu node induk tunggal meski backend Express maupun read replica diperbanyak. Sebagai solusi terdistribusi, penulisan dipecah menjadi **shard database independen (`A, B, C` secara default, minimum `2`, dapat bertambah elastis menjadi `4` ke atas)** yang disebar bersilang di dua domain kegagalan logis (**Jakarta** dan **Surabaya**) ditambah **Recovery & Control Zone** di luar jalur request HTTP.

## 2. Alur Bisnis End-to-End & Ruang Lingkup Fungsional Terverifikasi

Setiap pengunjung dan pembeli melewati delapan tahapan proses bisnis dari penjelajahan katalog hingga penerimaan faktur ber-ID unik global:

![Gambar 1.1 Alur Proses Bisnis End-to-End Pelanggan Flash Sale TEDUH](../evidence/diagram_02_Proses_Bisnis_Pengguna.png)

**Tabel 1.1 — Batasan Ruang Lingkup Fungsional Pertemuan 1 & Alasan Desain**

| Domain Bisnis | Perilaku Implementasi Terverifikasi | Alasan Pembatasan Ruang Lingkup P1 |
|---|---|---|
| **Identitas & Sesi** | Login demo via `POST /api/session/demo-login` (`Alya`, `Bima`, `Citra`, + akun uji) disimpan terpusat pada cluster Redis Sentinel **`teduh-sessions`** | Memfokuskan demonstrasi pada ketahanan sesi terdistribusi lintas kontainer backend & lintas situs tanpa kompleksitas OAuth/OIDC produksi. |
| **Alamat Pengiriman** | Ditampilkan sebagai **read-only snapshot** (`default_address` dari shard pemilik pembeli, dibekukan permanen ke kolom `orders.delivery_address`) | Menjawab lingkup awal P1 agar modul profil CRUD terpisah tidak mengaburkan fokus komputasi awan sekaligus menjamin historis faktur tidak berubah bila profil diubah. |
| **Pembayaran Simulasi** | Pilihan `QRIS`, `BANK_TRANSFER`, dan `E_WALLET` (`SIMULATED_PAID`), dengan **harga & subtotal dihitung otoritatif oleh PostgreSQL** | Menghindari ketergantungan gateway eksternal sambil menjaga validasi harga sisi server (*tamper-proof*). |
| **Pasokan Inventori Kanonik** | **`8` SKU berjumlah tepat `940` unit** dipartisi hak disjoin ke shard aktif (`A: 315`, `B: 314`, `C: 311` saat `N=3`) | Menjamin hukum kekekalan pasokan global (`Supply = Spendable + Sold + InFlight`) dengan `0` *oversell* di balapan konkuren. |
| **Semantik Respons Jujur** | Wajib header `Idempotency-Key` UUIDv4 mentah; membedakan **`201 CREATED`**, **`200 DUPLICATE`**, **`409 LOCAL_STOCK_UNAVAILABLE`**, **`409 SOLD_OUT`**, dan **`409 IDEMPOTENCY_CONFLICT`** | Memberi umpan balik akurat kepada pengguna saat shard lokal kehabisan hak stok dibanding habis global maupun konflik pemakaian kunci. |

## 3. Arsitektur Master Kanonik & Lapisan Komponen (`31` Kontainer, `5.50 GiB`)

Diagram arsitektur master lengkap berikut menjadi kontrak desain tunggal yang berlaku seragam di seluruh pertemuan **P1 sampai P5**:

![Gambar 1.2 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 (Default N=3, 31 Kontainer)](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

**Tabel 1.2 — Dekomposisi 5 Lapisan Sistem Lintas Pertemuan P1–P5 (Default `N=3`)**

| Lapisan | Layanan Terkait (`docker-compose.yml`) | Peran Kunci & Pemisahan Jalur | Implementasi Lanjutan pada Pertemuan |
|---|---|---|---|
| **1. Routing & Ingress** | `global-router` (`96 MiB`), `ingress-j`, `ingress-s` (`96 MiB` × 2) | Failover kesehatan antarsitus, pemisah `/api/` vs `/assets/`, fallback darurat `@asset_backend_fallback` | P2 (`Containerization`) & P5 (`CDN Edge`) |
| **2. Stateless App & Cache** | `backend-{j,s}` (`4×192m`, scale `1–6`), `redis-session-{j,s}` + `3` Sentinel (`teduh-sessions`), `redis-cache-{j,s}` | Ekspres *stateless*; pool **`Cand 4a`** (`writer=6, key=4, catalog=4` per shard); lookup `O(1)` tanpa DB pusat; cache katalog `500 ms` + coalescing | P2 (`Routing/Sharding`) & P3 (`Stateless Scaling`) |
| **3. Data Partitioned (Pgpool + PG 16)** | `pool-{a,b,c}-{j,s}` (`6×128m`), `pg-{a,b,c}-{j,s}` (`6×448m`), `4.096` buket virtual | Write sharding disjoin (`(buyer_id*37)%4096`), idempotensi berpartisi (`sha256(key)%4096`), `Pgpool R/W split` (`children=64`), **`FIRST 1 SyncRep`** | P2 (`DB Sharding`), P3 (`Elastisitas 3<->4 / 2<->3`), P4 (`HA & Recovery`) |
| **4. Dual-Origin CDN & Storage** | `minio-j`, `minio-s` (`2×256m`), `edge-j`, `edge-s` (`2×64m`), `asset-admin` | **`28` objek WebP/JS/CSS** tervalidasi SHA-256 (`asset-manifest.sha256`), cache edge `100m LRU` (`MISS -> HIT -> EXPIRED`) | P5 (`Content Delivery Network`) |
| **5. Recovery & Control Plane** | `recovery-backup` (`128m`), `redis-sentinel-r` (`32m`), `db-scaler.cjs`, `backend-scaler.cjs`, `ha-coordinator.cjs`, `live-migration.cjs`, `backup-manager.cjs` | Terisolasi **sepenuhnya di luar jalur HTTP**; scheduler dump `30s`, `/recovery-wal`, `topology.lock`, fencing `.fenced` (`exit 78`) | **P1 DRP (Dokumen 2)**, P3 (`db-scaler`), P4 (`DR Test & Restore`) |

## 4. Keputusan Desain Arsitektural (`ADR-01` s/d `ADR-14`)

**Tabel 1.3 — Ringkasan Keputusan Arsitektural & Trade-Off Teknis**

| ID | Keputusan Arsitektural Utama | Alternatif yang Ditolak & Alasan Penolakan |
|---|---|---|
| **ADR-01 & 02** | Dual Active Logical Sites + Zero-Registry Affinity `(buyer_id * 37) % 4096` + default `3` shard elastis (`min 2`) | *Global Single Primary* ditolak karena menjadi hambatan tulis terpusat; lookup shard ke tabel pusat ditolak karena menambah latency hot-path. |
| **ADR-03 & 04** | Escrow hak stok disjoin per shard + partisi global `Idempotency-Key` (`SHA-256 % 4096`) | Distributed **2-Phase Commit (2PC)** tiap checkout ditolak karena kompleksitas lock terdistribusi saat balapan flash sale. |
| **ADR-05 & 06** | Per-shard Pgpool-II `streaming_replication` + `synchronous_commit=on` (`FIRST 1`) | Replikasi asinkron penuh ditolak pada mode `PROTECTED` karena hilangnya transaksi terkonfirmasi saat Primary situs mati (`RPO > 0`). |
| **ADR-07 & 08** | Redis Sentinel **`teduh-sessions`** (`resolve-hostnames no`) + Dual MinIO & Nginx CDN Edge | Sticky session L4 saja ditolak karena sesi gugur saat container backend dimatikan; mengirim gambar melalui Node.js merusak latensi API. |
| **ADR-09 & 10** | Control Plane eksternal (`db-scaler` daemon, `topology.lock`, `.fenced` exit `78`) terpisah dari jalur data Nginx | Penempatan autoscaler di thread LB ditolak karena memblokir request saat `pg_basebackup`; optimisme promosi tanpa fencing memicu *split-brain*. |
| **ADR-11 s/d 14** | Sekuens ID `10^12` per shard, Pgpool `num_init_children = 64` + dynamic children, serta jalur `same-shard 1-TX` & `keyPools (max=4)` | Auto-increment `1,2,3...` global bentrok antarsitus; pool bersama pada R2 menyebabkan antrean lintas-shard sebelum `Cand 4a`. |

## 5. Batasan Jujur Lingkungan Lokal & Pemisahan Dokumen DRP

> [!IMPORTANT]
> **Pengungkapan Lingkup Jujur P1:**
> 1. **Domain Kegagalan Logis di 1 Host Fisik:** Jakarta, Surabaya, dan Recovery Zone berbagi **1 CPU host Windows 11 (`Intel i5-12450HX`, `12` vCPU WSL2), `15.48 GiB` Docker RAM, dan `1` SSD NVMe fisik (`sdd`)**. Ketahanan yang dibuktikan ialah isolasi jaringan, proses kontainer, volume per layanan, dan protokol replikasi — bukan redundansi geografis gedung fisik.
> 2. **Titik Tunggal Lapisan Kontrol Lokal:** Profil Docker lokal menjalankan `1` kontainer `global-router` (`96 MiB`) dan `1` `recovery-backup` (`128 MiB`); deployment produksi nyata memerlukan penyeimbang Multi-AZ dan object storage regional terpisah.
> 3. **Pemisahan Laporan Pertemuan 1:** Spesifikasi terperinci mengenai risiko bencana, skenario kegagalan (`DR-S01..DR-S09`, `DR-C01..DR-C05`), target matematis **RTO/RPO**, arsitektur WAL kontinu, dan strategi *hard fencing* dimuat pada laporan Pertemuan 1 terpisah (**`02_P1_Disaster_Recovery_Plan.docx`**) untuk dieksekusi empiris pada **Pertemuan 4**.
