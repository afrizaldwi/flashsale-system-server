# Laporan Praktikum Pertemuan 1 — Spesifikasi Arsitektur Multi-Site & DRP Awal (Revision 2, Post-Audit R0–R6)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 1 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Surabaya)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Diagram Editable:** [P1_P2_MultiSite_AsBuilt.drawio](../diagrams/P1_P2_MultiSite_AsBuilt.drawio) · [TEDUH_MULTI_SITE.drawio](../diagrams/TEDUH_MULTI_SITE.drawio)

---

## Bab I (P1) — Spesifikasi Arsitektur Multi-Site & Rancangan Disaster Recovery Plan (DRP) Awal

### 1.1 Proses Bisnis & Ruang Lingkup Aplikasi TEDUH Flash Sale
Aplikasi **TEDUH Flash Sale E-Commerce** memproses penjualan kilat (*flash sale*) **8 produk rumah & gaya hidup** dengan total stok baku **`940` unit** (`FS-PHONE-01`: 200, `FS-LAPTOP-02`: 50, `FS-HEADSET-03`: 300, `FS-PANCI-04`: 120, `FS-TOPLES-05`: 90, `FS-LAMPU-06`: 40, `FS-SELIMUT-07`: 80, `FS-BANTAL-08`: 60) dan batas kuota per akun (`max_per_user`: `1–2` unit per SKU):
1. **Identitas Demo & Sesi Terbagi (`POST /api/session/demo-login`):** Pembeli memakai identitas demo resmi (`Alya Demo`, `Bima Demo`, `Citra Demo`; akun sintetik `1000–15999` hanya diizinkan pada fixture beban dengan `SESSION_SYNTHETIC_BUYERS=yes` dan dimatikan pada stack produksi default `no`). Token sesi `flash_demo` disimpan lintas situs di klaster **Redis Sentinel** kuorum `2/3`.
2. **Alamat Read-Only & Metode Pembayaran Simulasi:** Alamat pengiriman disimpan di *owner shard* pembeli dan dicatat (*snapshot*) pada `orders.delivery_address`; pembayaran memakai metode simulasi otoritatif (`QRIS`, `BANK_TRANSFER`, `E_WALLET`), sedangkan total harga dihitung di PostgreSQL (`NUMERIC(12,2)`). Pembatasan tidak adanya gateway pembayaran nyata atau form ubah alamat dicatat eksplisit sesuai ruang lingkup Cloud Computing.
3. **Keranjang Multi-Item Atomik & Idempotensi Global (`Idempotency-Key`):** Setiap `POST /api/flashsale/checkout` (1–8 SKU berbeda) mewajibkan header UUID v4 mentah: `201 CREATED` pada commit pertama, `200 DUPLICATE` dengan struk identik saat replay, serta `409 IDEMPOTENCY_CONFLICT` jika UUID yang sama dipakai untuk pembeli/payload berbeda.

### 1.2 Keputusan Arsitektur Inti Revision 2 (`ADR-01` s.d. `ADR-14` + Audit R2)
- **`ADR-01` Penolakan Global Single-Primary:** Menindaklanjuti kritik dosen dan temuan kegagalan R4 pada beban tinggi, transaksi write dipartisi antar shard independen dan tidak boleh kembali ke satu primary global.
- **`ADR-02` Elastic Multi-Site Sharding (`N` Konfigurabel, Baku `3`):** Tiga shard aktif default (`a, b, c`; min `2`, batas lokal `4`) terdistribusi simetris lintas situs logis **Jakarta** (`a, c` primary; `b` sync standby) dan **Surabaya** (`b` primary; `a, c` sync standby).
- **`ADR-03` & `ADR-06` Buyer-Affinity + Disjoint Escrow + Key Partitioning:**
  - Bucket pembeli stabil di `4,096` virtual bucket `(buyer_id * 37) mod 4096`.
  - Stok escrow SKU dibagi disjoin ke tiap shard; order ID memakai blok `shard_seq * 10^12 + 1` plus UUID `receipt_id`.
  - Kunci UUID idempotensi dipartisi melalui `uint32_be(sha256(uuid)) mod 4096`: pengikatan di `keyShard` memakai **`keyPools` terpisah (`max=4`) + 1-RTT CTE (`Cand 4a` hasil audit R2)** agar tidak mengantre di belakang `FOR UPDATE` pada `writerPools` (`max=6`).
- **`ADR-04`, `ADR-05`, `ADR-08`–`ADR-14`:** Pgpool-II v4.6 (`pool-<shard>-<site>`), `sentinel-redis.js` eksplisit, mode `PROTECTED` (`FIRST 1` sync standby lintas situs) vs `DEGRADED` pasca-`.fenced` (`exit 78`), dual MinIO + dual Nginx CDN, serta zona kontrol & backup terjadwal terpisah.

![Diagram Arsitektur Logis Multi-Site TEDUH As-Built](evidence/diagram_P1_P2_MultiSite_AsBuilt.png)

### 1.3 Sasaran SLA & Matriks Risiko DRP Awal
- **Target RTO:** `<= 300 detik` dari injeksi kerusakan `T0` hingga seluruh shard writable & auditable.
- **Target RPO:** `<= 60 detik` (`0` ACK terkonfirmasi hilang pada kegagalan tunggal `PROTECTED` & pemulihan full dual-site berbasis `pg_basebackup` + WAL archive).
- **Mitigasi Split-Brain & Kehilangan Backup:** Penanda `.fenced` (`exit 78`), `topology.lock` *fail-closed*, wajib `pg_rewind`, serta cut fisik+logis terverifikasi SHA-256 + WAL kontinu (`/recovery-wal`).

