# Laporan Pertemuan 5 — Content Delivery Network (CDN)

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — `Cand 4a`)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Peran Lapisan CDN & Penempatan dalam Arsitektur Sistem Lengkap

Laporan ini merupakan laporan resmi **Pertemuan 5 — Content Delivery Network (CDN)**. Menjawab evaluasi perkuliahan **Pak Yasin** mengenai cara kerja backend API terhadap layanan CDN, arsitektur TEDUH secara eksplisit **memisahkan metadata katalog JSON dari pengiriman byte biner gambar produk maupun berkas bundel statis**:
- Pada jalur API **`GET /api/products`**, server Express **hanya** merakit JSON ringan berisi harga, sisa hak stok agregat, dan **URL relatif berversi** (`/assets/product-images/*.webp`, `/assets/branding/logo-v1.svg`, `/assets/banners/sale-v1.webp`). Server backend dan PostgreSQL **sama sekali tidak pernah membaca atau mem-proksi byte gambar dari disk pada hot path reguler**.
- Browser klien selanjutnya mengambil URL `/assets/...` tersebut pada **origin HTTP yang sama (`:8080`)**, lalu `global-router` dan **`ingress-{j,s}`** membelokkannya menuju lapisan **`edge-{j,s}` (Nginx Cache LRU)** yang ditopang dua penyimpanan objek independen **`minio-j` & `minio-s`**.

![Gambar 5.1 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 Memperlihatkan Pemisahan Jalur API vs CDN](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

## 2. Alur Dual-Origin Object Storage MinIO (`SHA-256`) & Edge Caching Layer

![Gambar 5.2 Arsitektur Dual-Origin MinIO (28 Objek SHA-256), Nginx CDN Edge LRU & Failover Lintas Situs](../evidence/diagram_12_CDN_MinIO_Upload_dan_Delivery.png)

1. **Publikasi Kembar & Manifest Kriptografis:** Layanan manajemen sementara **`asset-admin`** mengunggah seluruh **`28` aset statis** (gambar WebP produk, logo SVG, banner, serta bundel JS/CSS bertanda hash 16-hex) secara sinkron ke **`minio-j` (Jakarta)** dan **`minio-s` (Surabaya)**, memverifikasi setiap checksum terhadap **`frontend/asset-manifest.sha256`**, dan menyimpan cadangan snapshot bersih ke Zona Recovery (`.multisite-recovery/<project>/asset-snapshots/`).
2. **Kebijakan Cache Edge Terukur (`infra/multisite/nginx/cdn-edge.conf.template` & `docker-compose.yml`):** Parameter runtime baku disetel ke **`FLASH_CACHE_SIZE=100m`** (`1m` saat uji eviction paksa C6), **`FLASH_CACHE_TTL=5m`**, `inactive=30m`, **`proxy_cache_lock on`** (menyatukan lonjakan dingin paralel ke 1 fetch origin saja), serta **`proxy_cache_use_stale`** saat origin tersendat:

```nginx
proxy_cache_path /var/cache/nginx/cdn levels=1:2 keys_zone=cdn_cache:10m
                 max_size=${FLASH_CACHE_SIZE} inactive=30m use_temp_path=off;

upstream object_store {
    zone object_store 64k;
    server ${LOCAL_MINIO_HOST}:9000 resolve max_fails=2 fail_timeout=3s;
    server ${PEER_MINIO_HOST}:9000 resolve backup max_fails=2 fail_timeout=3s;
    keepalive 16;
}

location ~ "^/assets/((product-images|branding|banners)/[A-Za-z0-9][A-Za-z0-9._-]+\.(webp|svg)|bundle/[a-z-]+\.[a-f0-9]{16}\.(js|css))$" {
    proxy_pass http://object_store$uri;
    proxy_cache cdn_cache;
    proxy_cache_valid 200 ${FLASH_CACHE_TTL};
    proxy_cache_lock on;
    proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
    add_header X-Cache-Status $upstream_cache_status always;
    add_header X-Edge-Site "${SITE_NAME}" always;
}
```

3. **Jaring Pengaman Lapisan Terakhir (`@asset_backend_fallback`):** Pada `site-ingress.conf.template` (`baris 57–73`), apabila baik `edge-j` maupun `edge-s` tidak dapat dijangkau bersamaan (`502/503/504`), blok `error_page 502 503 504 = @asset_backend_fallback` secara otomatis melayani statis dari `/frontend` Express dengan header penanda **`X-Asset-Fallback: express`**.

## 3. Verifikasi Siklus Cache, Eviction LRU, Failover Origin, & Beban `1,000 VU` (`C6`, `R3`, `Q1`, `Q5`)

![Gambar 5.3 Perbandingan Kinerja Profil 1,000 VU: CDN Static Assets (902 ms p95, 0% Error) vs Jalur API Baca & Tulis](../evidence/chart_3_c10_1000vu_profiles.png)

**Tabel 5.1 — Ringkasan Verifikasi Fungsional & Stres CDN MinIO + Nginx Edge (`C6`, `R3`, `Q1`, `Q5`)**

| Pengujian CDN / MinIO | Skenario Terukur yang Dijalankan | Hasil Faktual Tercatat | Status |
|---|---|---|---|
| **Dual Upload & Audit SHA-256 (`C6 & Q5`)** | `asset-admin upload` & pemeriksaan objek di `minio-j` dan `minio-s` pasca restorasi Q1 | **`28/28`** (`minio-j`) & **`28/28`** (`minio-s`) cocok `frontend/asset-manifest.sha256` | **PASS** |
| **Siklus Cache `MISS -> HIT -> EXPIRED`** | Penarikan melalui `/_site/jakarta` & `/_site/surabaya` lalu verifikasi hangat akhir Q5 | Transisi nyata header **`X-Cache-Status: MISS -> HIT -> EXPIRED`**; pada Q5 kedua situs melaporkan **`HIT` (`jCacheWarm=HIT`, `sCacheWarm=HIT`)** | **PASS** |
| **LRU Cache Eviction Nyata (`C6`)** | Setel zona edge berkapasitas kecil `1m` dan banjiri aset beragam | Eviction otomatis Nginx LRU memangkas isi cache disk dari **`76` berkas menjadi `36` berkas** tanpa error HTTP | **PASS** |
| **Failover Edge & Origin Lintas Situs (`C6 / DR-C03`)** | Matikan `edge-j`, lalu matikan `minio-j` di tengah permintaan gambar | `ingress-j` membelok ke **`edge-s`**, dan `edge-s` otomatis memakai **`minio-j`/`minio-s`** backup origin (`200 OK`) | **PASS** |
| **Pemulihan Aset Bencana Total (`R4-V2-FULL-1/2`)** | Musnahkan kedua container + volume `minio-j` & `minio-s`, lalu jalankan `asset-admin restore` | Seluruh `28/28` aset pulih dari snapshot zona recovery dalam fase infra `53,3s / 64,5s` (RTO total `175.13s` / `183.76s`), **`200 OK`** | **PASS** |
| **Stres Isolasi CDN `1,000 VU` (`R3`)** | Penarikan terfokus aset statis melalui Nginx CDN Edge pada **`1,000 VU`** | **`1349.43 req/s`**, `34,483` reqs selesai, **`p95 = 902.05 ms <= 1,000 ms`**, **`0.00%` error** | **PASS** |
| **Bebas Hambatan di Beban Campuran `Q1` (`T1–T3`)** | **`200,000` request aset (`T1`)**, **`100,000` request aset (`T2`)**, & **`99,226` (`T3` `10m`)** di beban nyata toko | `T1 asset p95 = 129.77 ms`; `T2 asset p95 = 172.62 ms`; `T3 asset p95 = 63.56 ms`, **`0` error** | **PASS** |

## 4. Kesimpulan & Batasan Arsitektural CDN Lokal

Hasil uji membuktikan bahwa arsitektur CDN + Object Storage TEDUH berhasil melindungi jalur aplikasi backend & PostgreSQL: pada saat beban murni aset dinaikkan hingga **`1,000 VU`** (`1349.43 req/s`, `p95 = 902.05 ms`, `0,00%` error) maupun di tengah **1 juta pengunjung kumulatif (`T2`/`T3`)**, edge cache menyajikan konten gambar WebP dalam hitungan sub-detik tanpa membebani CPU maupun I/O tulis database.

> [!NOTE]
> **Batasan Jujur Pertemuan 5:** Dalam topologi simulasi Docker lokal ini terdapat `1` kontainer Edge (`edge-j`, `edge-s`) serta `1` MinIO (`minio-j`, `minio-s`) di atas host SSD yang sama, tanpa jarak geografis ISP maupun DNS Anycast sejati seperti Cloudflare/CloudFront di produksi nyata. Namun pola arsitektural (*cache headers, proxy lock, dual origins, immutable SHA-256 URLs, & decoupling dari Express/PostgreSQL*) mencerminkan standar desain CDN industri sepenuhnya.
