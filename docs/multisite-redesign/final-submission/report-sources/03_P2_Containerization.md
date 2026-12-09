# Laporan Pertemuan 2 — Containerization

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Realisasi Arsitektur ke Orkestrasi Docker Compose Multi-Site

Pertemuan 2 menerjemahkan rancangan Pertemuan 1 ke dalam definisi kontainer nyata di **`docker-compose.yml`** bersama manifes shard dinamis **`docker-compose.shards.generated.yml`**. Seluruh layanan berjalan di namespace proyek terisolasi **`teduh-multisite`** sehingga tidak menyentuh proyek lain di host (`rapid-mind` `6` kontainer dan `manajemen-kost` `4` kontainer tetap utuh pada status `exited`).

![Gambar 2.1 Topologi Kontainerisasi 31 Kontainer, 11 Jaringan Terisolasi, & Volume Persisten](../evidence/diagram_14_Ringkas_P2_Containerization.png)

*Topologi orkestrasi Docker Compose multi-situs (`31` kontainer default), jaringan app/data terpisah, dan volume persisten.*

## 2. Segmentasi `11` Jaringan Terisolasi & Inventaris `31` Kontainer

Setiap domain kegagalan dipisahkan melalui subnet bridge Docker (`11` segmen jaringan) sehingga uji isolasi maupun failover berjalan akurat tanpa kebocoran antar-proyek.

**Tabel 2.1 — Inventaris Resmi `31` Kontainer Panjang-Umur (Default `3` Shard)**

| Lapisan Layanan | Situs Site J | Situs Site S | Zona Recovery / Global | Jumlah Kontainer |
|---|---|---|---|---|
| **Reverse Proxy Publik & WAF** | — | — | `global-router` (`nginx:1.28-alpine`) | **`1` Kontainer** |
| **Ingress & Rate-Limit Per Situs** | `ingress-j` | `ingress-s` | — | **`2` Kontainer** |
| **Stateless Node.js API** | `backend-j` (`2` awal, `1–6`) | `backend-s` (`2` awal, `1–6`) | — | **`4` Kontainer** |
| **Pgpool-II 4.6.1 Router** | `pool-{a,b,c}-j` (`3` instans) | `pool-{a,b,c}-s` (`3` instans) | — | **`6` Kontainer** |
| **PostgreSQL 16 Shard** | `pg-a-j` (Pri), `pg-b-j` (Sync), `pg-c-j` (Pri) | `pg-a-s` (Sync), `pg-b-s` (Pri), `pg-c-s` (Sync) | — | **`6` Kontainer** |
| **Redis Session + Sentinel** | `redis-session-j`, `redis-sentinel-j` | `redis-session-s`, `redis-sentinel-s` | `redis-sentinel-r` | **`5` Kontainer** |
| **Redis Catalog Cache** | `redis-cache-j` (`tmpfs`, `--requirepass`) | `redis-cache-s` (`tmpfs`, `--requirepass`) | — | **`2` Kontainer** |
| **MinIO + Nginx Edge CDN** | `minio-j`, `edge-j` | `minio-s`, `edge-s` | `asset-admin` (`profile: asset-ops`) | **`4` Kontainer** *(+1 on-demand)* |
| **Scheduled Recovery** | — | — | `recovery-backup` (`30s` dump) | **`1` Kontainer** |
| **TOTAL (`31` Kontainer)** | **`14` Kontainer** | **`14` Kontainer** | **`3` Kontainer** | **`31` Kontainer Aktif** |

### 2.1 Pembagian Data Shard & Alokasi CPU/RAM Shard di Docker, serta Histori Login Redis

1. **Pembagian Data & Resource CPU/RAM per Shard di Docker (`scripts/multisite/topology.cjs`):**
   - Seluruh data pembeli & transaksi dipartisi ke **`4.096` virtual bucket** (`buyer_bucket = (user_id * 37) % 4096`) pada tabel `users`, `orders`, `order_items`, `buyer_quota`, `buyer_buckets`, `key_buckets`, `key_bindings`, serta kuota stok produk `catalogSupply`. Pada konfigurasi default `3` shard: **Shard A** memegang `1.366` bucket (`Primary: Site J`, `Standby: Site S`), **Shard B** `1.365` bucket (`Primary: Site S`, `Standby: Site J`), dan **Shard C** `1.365` bucket (`Primary: Site J`, `Standby: Site S`).
   - **Alokasi CPU & RAM Kontainer Shard di Docker:** Setiap node PostgreSQL (`pg-{a,b,c,d}-{j,s}`) dibatasi **`mem_limit: 1024m`** (`TEDUH_PG_MEM_LIMIT`) dan secara default memakai **CPU host bersama (*shared host CPU* tanpa cap keras)** atau dapat dikunci eksplisit via `TEDUH_PG_CPUS` / `manifest.pgCpus` (`cpus: <N>` di `topology.cjs` baris 118–120). Setiap kontainer router `Pgpool-II` (`pool-{a,b,c,d}-{j,s}`) dialokasikan **`mem_limit: 256m`** dengan *shared host CPU*.
2. **Redis Sesi & Histori Login Pengguna (`backend/src/config/session-store.js`):**
   - Sesi login aktif disimpan sebagai `demo:session:<sha256(token)>` dengan `TTL = 3600s` (`SESSION_TTL_SECONDS`) di **Redis Session (`teduh-sessions`)** yang direplikasi `redis-session-j -> redis-session-s` dengan **Redis Sentinel (quorum 2/3)**.
   - Selain sesi aktif, setiap login pada `POST /api/session/demo-login` juga mencatat **histori login pengguna** (`user_id`, `name`, `site`, `at`) ke struktur list Redis **`demo:login_history`** (`LPUSH` + `LTRIM 0 199`) yang dapat diperiksa kapan saja melalui endpoint **`GET /api/session/history`**.

Cuplikan aktual **`docker-compose.yml`** memperlihatkan kebijakan *healthcheck* `/api/ready`, *graceful stop*, serta pengamanan Redis cache dengan kata sandi (`--requirepass`):

```yaml
x-backend-common: &backend-common
  build: ./backend
  image: teduh-backend:multisite
  stop_grace_period: 12s
  restart: "no"
  healthcheck:
    test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
    interval: 3s
    timeout: 2s
    retries: 20
```

## 3. Orkestrasi Sharding PostgreSQL, Pgpool-II Dynamic Split, & Penguatan Keamanan

Setiap situs terhubung ke `3` kontainer Pgpool-II (`process_management_mode = 'dynamic'`, `num_init_children = 64`, `min_spare_children = 12`, `max_spare_children = 24`, `max_pool = 2` pada `infra/pgpool/entrypoint.sh`) yang mengarahkan penulisan ke Primary shard dan pembacaan katalog ke Sync Standby terdekat. Di sisi Node.js (`backend/src/api/multisite-shard-router.js`), pemetaan dilakukan `O(1)` tanpa kueri ke tabel pusat (sedangkan pada `docker-compose.yml` & `.env.multisite.example`, nilai pool baku di-override menjadi `writer=10`, `key=8`, `catalog=6`):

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

- **Penguatan Keamanan Kontainer & Edge (`global-router`, `ingress-{j,s}`, & `backend-{j,s}`):** `global-router` menjalankan penyaringan WAF (blokir scanner UA & pola SQLi/XSS/path traversal) dan endpoint *honeypot* dengan keluaran `403 JSON` serta log `SECURITY_EVENT` ke `stderr`, sekaligus meneruskan `X-Forwarded-For $remote_addr` & `X-Real-IP $remote_addr` agar anti-spoofing. `ingress-{j,s}` menerapkan `set_real_ip_from` + `limit_req` per IP asli pembeli. Di sisi backend, `AUTH_SECRET` wajib diset seragam, `/api/admin/*` dilindungi `X-Monitor-Token` (`MONITOR_OPERATOR_TOKEN`), koneksi DB memakai user *least-privilege* `teduh_app` (`FLASH_APP_DB_USER`), `redis-cache-{j,s}` diproteksi `--requirepass`, serta *circuit breaker* (`CIRCUIT_BREAKER_POOL_THRESHOLD=5`) dan batas pembayaran `PAYMENT_TIMEOUT_SECONDS=300` (`EXPIRED`) diaktifkan.

## 4. Verifikasi Kontainer, Integritas Atomik, Sesi Redis Sentinel, & Runtime Final

**Tabel 2.2 — Hasil Terukur Uji Fungsional Kontainer & Integritas Storefront**

| Aspek Pengujian | Skenario yang Dijalankan | Hasil Faktual Tercatat | Status |
|---|---|---|---|
| **Pgpool Read/Write Split & Failover** | Cek alamat server tujuan `teduh-catalog` vs `teduh-writer` + uji failover standby + burst `60` klien | **`15/15` kueri katalog ke Standby**, **`15/15` kueri writer ke Primary**; seluruh shard berstatus `streaming/sync`; `pcp_attach_node` pulih bersih; `0` error burst | **PASS** |
| **Checkout Atomik & Idempotensi** | `10` retry paralel memakai `Idempotency-Key` sama, konflik lintas pembeli/shard, batas kuota user, & balapan unit terakhir | Retry menghasilkan **`1` `201 CREATED` + `9` `200 DUPLICATE`** (`2000000000001`); seluruh konflik `409` tepat; konservasi penuh **`940` unit (`0` oversell)** | **PASS** |
| **Redis Sentinel HA & Cache Stampede** | Henti mendadak 1 backend, henti master `redis-session-j`, & `20` request katalog paralel saat cache kosong | **`0` putus sesi** (`teduh-sessions`, kuorum `3/3` Sentinel failover **`6,528 ms`**); `1` SQL MISS + `19` hit terkoalesensi; mode `BYPASS` aktif saat Redis cache dimatikan | **PASS** |
| **Startup Daemon, Chrome E2E, & Audit Akhir** | Pengaktifan baku `stack.cjs up` (`31` kontainer sehat + peluncur daemon persisten Windows), unit test, Chrome E2E `:8080`, & audit SQL final | **`31/31` kontainer `(healthy)`**, **`dbScalerDaemon.running: true` (PID `27664`)**, unit test **`13 pass / 2 skipped`**, Chrome E2E **`PASS`**, `orders=0, spendable=80000, sold=0, mismatches=0`, backup terjadwal terverifikasi `3` shard, **`10/10` kontainer terlindung `exited` utuh** | **PASS** |

- **Alur Startup & Shutdown Terkendali (`scripts/multisite/stack.cjs`):** Perintah `node scripts/multisite/stack.cjs up` memvalidasi topologi `3` shard, mengangkat `31` kontainer dengan gate `--wait`, lalu meluncurkan daemon kontroler via `Invoke-CimMethod Win32_Process Create` agar tetap berjalan lintas subshell bersama pembersihan *stale PID* dan blokir instans ganda.

## 5. Bukti Antarmuka Nyata Storefront & Dashboard Monitor (`:8080`)

![Gambar 2.2 Storefront TEDUH Tampilan Desktop Memuat 8 Produk & URL Aset CDN](../evidence/ui_desktop_storefront.png)

![Gambar 2.3 Storefront TEDUH Responsif Mobile Mempertahankan Tata Letak Katalog & Keranjang](../evidence/ui_mobile_storefront.png)

![Gambar 2.4 Modal Checkout Alamat Snapshot Read-Only & Simulasi Pembayaran](../evidence/ui_checkout_modal.png)

![Gambar 2.5 Bukti Pembayaran UUID Ter-namespace Shard Pasca Konfirmasi 201 CREATED](../evidence/ui_invoice_receipt.png)

![Gambar 2.6 Dashboard Observabilitas Multi-Site Realtime Per Shard, Sesi & Status DR](../evidence/ui_monitor_dashboard.png)
