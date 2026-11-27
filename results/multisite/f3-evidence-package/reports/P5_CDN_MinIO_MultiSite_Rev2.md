# Laporan Praktikum Pertemuan 5 — Dual MinIO Object Storage & Content Delivery Network Nginx Edge (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 5 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Surabaya)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Diagram Editable:** [P5_CDN_MinIO_AsBuilt.drawio](../diagrams/P5_CDN_MinIO_AsBuilt.drawio)

---

## Bab V (P5) — Manajemen File Terdistribusi Dual MinIO & Content Delivery Network (Nginx Edge)

### 5.1 Arsitektur Aset & Pemisahan Trafik Statis vs API Katalog (`C6 & R3`)
Revisi 2 memisahkan distribusi file biner statis dari jalur transaksi Express API memakai **dua origin MinIO (`minio-j`, `minio-s`)** terverifikasi SHA-256 (`28` entri pada `asset-manifest.sha256`, cache immutable `max-age=31536000` untuk JS/CSS ber-hash) dan **dua CDN Edge Nginx (`edge-j`, `edge-s`, cache `100m` LRU, TTL `5m`)** dengan failover berlapis (*local edge → peer edge → Express fallback*).

### 5.2 Pengujian Fungsional CDN, Eviksi LRU & Beban `1,000 VU` Khusus Aset (`R3`)
1. **Verifikasi C6 (`c6-verification.json`):** Transisi `MISS → HIT → EXPIRED` terbukti di kedua situs; pengujian batas cache `1m` menyusutkan **`76 → 36`** file aktif (eviksi LRU tepat pada aset terlama); mematikan `edge-j` langsung dilayani `edge-s` (`X-Edge-Site: surabaya`); mematikan `minio-j` mengambil dari backup `minio-s`.
2. **Pemisahan Kinerja CDN Aset Statis vs Katalog API Dinamis (`R3`):**
   - **CDN Static Assets (`r3-1000vu-cdn-assets.json`, `1,000 VU`, `100 ms` think):** Melayani **`34,483` permintaan** (`product-images/*.webp`, `styles.<hash>.css`, `app.<hash>.js`) pada **`1,349.43 req/s`**, **`0.00%` failed**, `100%` check `200`, **`p50 = 338.93 ms`, `p95 = 902.05 ms <= 1,000 ms`** tanpa menyentuh PostgreSQL sama sekali.
   - **Dynamic API Catalog (`r3-1000vu-browse-r1/r2`, `GET /api/products`):** Melayani rata-rata **`2,440.30 req/s`** (`p95 = 351–385 ms`, `0.00%` err) dari cache Redis per situs + koalesensi 20:1.

![Diagram Arsitektur Dual MinIO dan Dual Nginx CDN P5 As-Built](evidence/diagram_P5_CDN_MinIO_AsBuilt.png)

![Tampilan Desktop Storefront TEDUH Live dengan Gambar WebP via MinIO/CDN](evidence/ui_desktop_storefront.png)

