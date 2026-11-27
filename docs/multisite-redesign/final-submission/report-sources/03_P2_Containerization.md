# Laporan Pertemuan 2 — Containerization

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — `Cand 4a`)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Realisasi Arsitektur Pertemuan 1 ke Orkestrasi Docker Compose Multi-Site

Pertemuan 2 menerjemahkan langsung spesifikasi Pertemuan 1 ke dalam definisi kontainer nyata di **`docker-compose.yml`** yang dipadukan dengan manifes shard dinamis **`docker-compose.shards.generated.yml`** hasil generator `topology.cjs`. Seluruh layanan dijalankan di dalam namespace proyek terisolasi **`teduh-multisite`** sehingga menjamin tidak menyentuh sedikit pun proyek terlindung mahasiswa sebelumnya (**`rapid-mind` `6` kontainer** dan **`manajemen-kost` `4` kontainer** yang diverifikasi tetap utuh pada state `exited`).

![Gambar 2.1 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 (Implementasi Kontainer Default N=3)](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

## 2. Segmentasi `11` Jaringan Terisolasi & Inventaris `31` Kontainer (`5,632 MiB`)

Setiap domain kegagalan dipisahkan secara eksplisit melalui subnet bridge Docker sehingga kebocoran akses maupun uji pemadaman jaringan (`DR-R4-NET-ISOLATE`) berjalan akurat tanpa mengganggu host.

![Gambar 2.2 Segmentasi 11 Jaringan Docker & Envelope Memori Default 5,632 MiB (5.50 GiB)](../evidence/diagram_03_Container_Docker_dan_Jaringan.png)

**Tabel 2.1 — Inventaris Resmi `31` Kontainer Panjang-Umur (`N=3`) & Batas RAM Compose**

| Lapisan Layanan | Situs Jakarta | Situs Surabaya | Zona Recovery / Global | Batas RAM Compose (`docker-compose.yml`) |
|---|---|---|---|---|
| **Reverse Proxy Publik** | — | — | `global-router` (`nginx:1.28-alpine`) | `1 × 96 MiB` = **`96 MiB`** |
| **Ingress Per Situs** | `ingress-j` | `ingress-s` | — | `2 × 96 MiB` = **`192 MiB`** |
| **Stateless Node.js API** | `backend-j` (`2` awal, `1–6`) | `backend-s` (`2` awal, `1–6`) | — | `4 × 192 MiB` = **`768 MiB`** |
| **Pgpool-II 4.6.1 Router** | `pool-{a,b,c}-j` (`3` instans) | `pool-{a,b,c}-s` (`3` instans) | — | `6 × 128 MiB` = **`768 MiB`** |
| **PostgreSQL 16 Shard** | `pg-a-j` (Pri), `pg-b-j` (Sync), `pg-c-j` (Pri) | `pg-a-s` (Sync), `pg-b-s` (Pri), `pg-c-s` (Sync) | — | `6 × 448 MiB` = **`2,688 MiB`** |
| **Redis Session + Sentinel** | `redis-session-j`, `redis-sentinel-j` | `redis-session-s`, `redis-sentinel-s` | `redis-sentinel-r` | `2×64m` + `3×32m` = **`224 MiB`** |
| **Redis Catalog Cache** | `redis-cache-j` (`tmpfs`) | `redis-cache-s` (`tmpfs`) | — | `2 × 64 MiB` = **`128 MiB`** |
| **MinIO + Nginx Edge CDN** | `minio-j` (`256m`), `edge-j` (`64m`) | `minio-s` (`256m`), `edge-s` (`64m`) | `asset-admin` (`profile: asset-ops`) | `2×256m` + `2×64m` = **`640 MiB`** |
| **Scheduled Recovery** | — | — | `recovery-backup` (`30s` dump) | `1 × 128 MiB` = **`128 MiB`** |
| **TOTAL (`31` Kontainer)** | **`14` Kontainer** | **`14` Kontainer** | **`3` Kontainer** | **`5,632 MiB` (`5.50 GiB` = `35,5%` dari `15.48 GiB` VM RAM)** |

Berikut cuplikan konfigurasi aktual dari **`docker-compose.yml`** (`baris 1–12` dan `51–75`) yang membuktikan pembatasan memori, kebijakan healthcheck HTTP siap-layani (`/api/ready` & `/_global/live`), serta isolasi label domain kegagalan:

```yaml
x-backend-common: &backend-common
  build: ./backend
  image: teduh-backend:multisite
  mem_limit: 192m
  stop_grace_period: 12s
  restart: "no"
  healthcheck:
    test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
    interval: 3s
    timeout: 2s
    retries: 20
```

## 3. Orkestrasi Sharding PostgreSQL, Pgpool-II Dynamic Split, & Pool `Cand 4a`

Di lapisan database, tidak ada satu server pun yang merangkap semua penulisan. Setiap situs berbicara ke 3 kontainer **`pool-<shard>-<site>`** (`process_management_mode = 'dynamic'`, `num_init_children = 64`, `min_spare_children = 12`, `max_spare_children = 24`, `max_pool = 2` sesuai **`infra/pgpool/entrypoint.sh`**) yang mengarahkan **`teduh-writer`** ke node Primary shard dan **`teduh-catalog`** ke Standby sinkron terdekat (`delay_threshold = 1048576`). Di sisi aplikasi (**`backend/src/api/multisite-shard-router.js` baris 104–174**), rute dihitung deterministik `O(1)` di memori Node.js tanpa memukul tabel pusat:

```javascript
const writerMax = Number(process.env.MULTISITE_WRITER_POOL_MAX || 6);
const keyMax = Number(process.env.MULTISITE_KEY_POOL_MAX || 4);
const catalogMax = Number(process.env.MULTISITE_CATALOG_POOL_MAX || 4);

function buyerBucketOf(buyerId, m = loadManifest()) {
  const n = Number(buyerId);
  if (!Number.isSafeInteger(n) || n <= 0) throw new CheckoutError(400, 'INVALID_USER');
  return (n * 37) % bucketCountOf(m); // Afinitas O(1) pembeli -> shard pemilik
}

function keyBucketOf(rawUuid, m = loadManifest()) {
  const norm = String(rawUuid || '').trim().toLowerCase();
  const digest = createHash('sha256').update(norm).digest();
  return digest.readUInt32BE(0) % bucketCountOf(m); // Partisi global Idempotency-Key
}
```

![Gambar 2.3 Topologi Database Write Sharding 4.096 Buket, SyncRep FIRST 1, & Pgpool-II R/W Split](../evidence/diagram_04_Sharding_Replikasi_Pgpool.png)

![Gambar 2.4 Jalur Checkout Atomik Cand 4a: Same-Shard Single TX vs Cross-Shard 1-RTT CTE](../evidence/diagram_05_Transaksi_Checkout_Idempotensi.png)

Sementara pasokan awal kanonik (`8` SKU = **`940` unit**) dibagi menjadi hak eksklusif per shard dan dijaga kekekalannya dengan protokol transfer asinkron dua fase:

![Gambar 2.5 Konservasi Hak Stok Disjoin 940 Unit & Protokol Transfer Dua Fase](../evidence/diagram_06_Escrow_Stok_dan_Redistribusi.png)

## 4. Verifikasi Kontainer, Fungsional Atomik, Sesi Redis Sentinel, & Runtime Final (`Q5`)

Seluruh mekanisme inti kontainer telah diverifikasi end-to-end baik pada fase **`C3–C5`** maupun pemeriksaan runtime final pasca-eksekusi **Q1 (`verify-c4.cjs`, unit test, Chrome E2E, & `verify-c13-final.cjs`)**:

**Tabel 2.2 — Hasil Terukur Uji Fungsional Kontainer & Integritas Storefront (`C3–C5` & `Q5`)**

| Suite / Uji Kontainer | Skenario Terukur yang Dijalankan | Hasil Faktual Tercatat | Status |
|---|---|---|---|
| **C3 Pgpool R/W Split (`verify-c3.cjs`)** | `SELECT inet_server_addr()` atas `teduh-catalog` vs `teduh-writer` + failover standby + burst `60` klien | **`15/15` kueri katalog ke Standby**, **`15/15` kueri writer ke Primary**; `streaming/sync` pada shard `a,b,c`; `pcp_attach_node` pulih; `0` error burst | **PASS** |
| **C4 & Q5 `verify-c4.cjs`** | `10` retry paralel `Idempotency-Key` sama, `409` konflik lintas-pembeli/shard, `USER_LIMIT`, `LOCAL_STOCK_UNAVAILABLE` vs `SOLD_OUT`, & balapan unit terakhir | Retry menghasilkan **`1` `201 CREATED` + `9` `200 DUPLICATE`** (`2000000000001`); seluruh konflik **`409`** exact; konservasi penuh **`940` unit (`0` oversell)** | **PASS** |
| **C5 Redis Sentinel HA (`c5-verification.json`)** | Henti mendadak `backend-j-1`, henti master `redis-session-j`, & `20` req katalog paralel (`stampede`) | **`0` putus sesi** (`teduh-sessions`, quorum `3/3` Sentinel failover **`6,528 ms`**); `1` SQL MISS + `19` COALESCED; mode `BYPASS` aktif saat Redis cache dimatikan | **PASS** |
| **V5 Chrome E2E & Stack Akhir (`verify-c13-final.cjs`)** | Pengaktifan baku `stack.cjs up` (`31` kontainer sehat + daemon WMI persisten), unit test + Chrome E2E (`teduh-ms-scale` + `:8080`) & audit SQL final | **`31/31` kontainer `(healthy)`**, **`dbScalerDaemon.running: true` (PID `23140`)**, unit test **`13 pass / 2 skipped`** (guard mutasi live `checkout` + `12/12` `dr-ack-audit`), Chrome E2E **`PASS`**, `orders=1, spendable=938, sold=2, mismatches=0`, scheduler `verified: 3` (`sched-20261127T000916Z`), **`10/10` kontainer terlindung `exited` utuh** | **PASS** |

- **Alur Startup & Shutdown Terkendali (`scripts/multisite/stack.cjs`):** Perintah `node scripts/multisite/stack.cjs up` memvalidasi topologi `N=3`, mengangkat `31` kontainer dengan gate `--wait`, lalu meluncurkan **`db-scaler.cjs daemon`** via `Invoke-CimMethod Win32_Process Create` (`method: win32_wmi_detached`) agar tetap berjalan lintas-subshell bersama *stale-PID cleanup* dan pencegahan instans ganda. Sebaliknya, `stack.cjs down` / `daemon-stop` menulis berkas sinyal `db-scaler.stop` agar daemon flush log `daemon_stop` dengan bersih sebelum menghentikan kontainer.

## 5. Bukti Antarmuka Nyata Storefront & Dashboard Monitor (`:8080`)

![Gambar 2.6 Storefront TEDUH Tampilan Desktop Memuat 8 Produk & URL Aset CDN](../evidence/ui_desktop_storefront.png)

![Gambar 2.7 Storefront TEDUH Responsif Mobile Mempertahankan Tata Letak Katalog & Keranjang](../evidence/ui_mobile_storefront.png)

![Gambar 2.8 Modal Checkout Alamat Snapshot Read-Only (Sesuai Lingkup P1) & Simulasi Pembayaran](../evidence/ui_checkout_modal.png)

![Gambar 2.9 Bukti Pembayaran UUID Ter-namespace Shard Pasca Konfirmasi 201 CREATED](../evidence/ui_invoice_receipt.png)

![Gambar 2.10 Dashboard Observabilitas Multi-Site Realtime Per Shard, Sesi & Status DR](../evidence/ui_monitor_dashboard.png)
