# Laporan Pertemuan 1 — Disaster Recovery Plan (DRP)

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan & Posisi Dokumen DRP dalam Pertemuan 1

Laporan ini adalah dokumen **kedua yang berdiri sendiri pada Pertemuan 1** sebagai cetak biru ketahanan bencana (**Disaster Recovery Plan / DRP**) sebelum uji destruktif dijalankan di **Pertemuan 4**. Fokus DRP TEDUH ditetapkan oleh batasan arsitektur Pertemuan 1: **melindungi integritas transaksi terkonfirmasi (0 order hilang pada kegagalan satu situs), mencegah pencabangan histori database (split-brain) saat situs pulih kembali, dan menyediakan rute pemulihan total ketika kedua situs aktif kehilangan volume secara bersamaan**.

![Gambar 1.1 Arsitektur Pemulihan Bencana, Zona Recovery, WAL Kontinu, Fencing & Rekonsiliasi ACK](../evidence/diagram_16_Ringkas_P4_Disaster_Recovery.png)

*Rancangan menyeluruh backup, arsip WAL kontinu, fencing anti split-brain, pemulihan dual-site, dan audit pengakuan transaksi.*

## 2. Arsitektur Zona Recovery, Cadangan Terjadwal, dan Arsip WAL Kontinu

Agar skenario terburuk (hancurnya kedua situs aktif Site J dan Site S serentak) tidak memusnahkan seluruh salinan cadangan, Zona Recovery memisahkan tiga jalur artefak persisten di `.multisite-recovery/<project>/`:
1. **Cut Fisik + Logis Konsisten Lintas Shard (`/recovery/cuts/`):** `backup-manager.cjs` mengeksekusi **`pg_basebackup`** fisik ditambah **`pg_dump -Fc`** per shard aktif beserta validasi digest SHA-256 dan snapshot kepemilikan topologi.
2. **Backup Terjadwal Otomatis (`30 detik`, Retensi `4` *Sliding Window*):** Kontainer `recovery-backup` menjalankan loop cadangan setiap `30 detik` terhadap seluruh shard aktif, disertai pemeriksaan daftar isi `pg_restore --list`, pencatatan metadata (`latest.json`), serta penghapusan otomatis folder tertua sesudah snapshot baru terverifikasi sehingga hanya `4` snapshot terakhir yang dipertahankan di disk. Saat terjadi failover situs, `recovery-backup` otomatis membaca `topology-manifest.json` terbaru dan mem-backup dari Primary yang baru dipromosikan.
3. **Arsip WAL Kontinu (`/recovery-wal`):** Setiap Primary & Standby PostgreSQL mengirim segmen WAL kontinu ke penyimpanan recovery terpisah (`archive_mode=on`), menjadi jembatan krusial antara titik *cut* terakhir hingga detik terjadinya bencana.

> [!WARNING]
> **Prinsip Validasi DRP:** Memverifikasi checksum **SHA-256** berkas arsip dan mengeksekusi **`pg_restore --list`** hanya membuktikan *keutuhan berkas di disk*. Kedua langkah tersebut **tidak pernah cukup** membuktikan sistem dapat bangkit kembali tanpa uji rekonstruksi penuh ke volume kosong yang diikuti transaksi tulis lanjutan.

## 3. Kebijakan Ketahanan State Machine, Hard Fencing (`exit 78`), & `pg_rewind`

Untuk menjawab risiko **situs padam lalu menyala ulang (split-brain)**, desain DRP menetapkan transisi state `PROTECTED -> FENCING -> DEGRADED -> REPROTECTING -> PROTECTED` dengan pagar tiga lapis:
- **`PROTECTED` (Replikasi Sinkron `FIRST 1`):** Transaksi `201 CREATED` hanya diakui sesudah `synchronous_commit=on` ter-flush di Primary maupun Sync Standby lintas situs.
- **`FENCING` (`topology.lock` + `.fenced`):** Saat koordinator mendeteksi kegagalan total situs, penanda persisten **`.fenced`** ditulis ke situs bermasalah dan Pgpool melepas node mati *sebelum* Standby sehat dipromosikan. Kontainer Primary lama yang mencoba hidup lagi tanpa sinkronisasi otomatis ditolak oleh entrypoint dengan **`exit code 78`**.
- **`DEGRADED` Terkendali:** Situs yang masih hidup melanjutkan layanan dengan durabilitas lokal sembari terus mengarsipkan WAL ke zona recovery dan membuka penanda *degraded* secara transparan pada `/api/health`.
- **`REPROTECTING -> PROTECTED` (`pg_rewind`):** Situs yang pulih wajib menjalani **`pg_rewind`** terhadap timeline Primary baru sebelum berkas `.fenced` dihapus, di-*attach* ulang via PCP (`pcp_attach_node`), dan dikembalikan ke mode sinkron penuh.
- **Keamanan Kontrol Operasional & Siklus Order:** Seluruh endpoint administratif yang dipanggil saat koordinasi DR (`/api/admin/reload-manifest`, `/api/admin/invalidate-catalog`, `/api/admin/expire-orders`) mensyaratkan token operator `X-Monitor-Token` (`MONITOR_OPERATOR_TOKEN`), sementara pemulihan penuh dari nol membutuhkan `AUTH_SECRET`, `FLASH_CACHE_REDIS_PASSWORD`, dan peran DB `teduh_app`. Transaksi `PENDING` yang melewati `PAYMENT_TIMEOUT_SECONDS=300` otomatis berubah menjadi `EXPIRED` agar stok dilepas bersih saat pemulihan.

## 4. Matriks Risiko, Target SLA/RPO/RTO & Rancangan Skenario Uji

**Tabel 1.1 — Matriks Risiko Strategis DRP & Rancangan Kontrol Target**

| Ancaman / Gangguan | Dampak Operasional | Rancangan Target **RTO** | Rancangan Target **RPO** | Mekanisme Mitigasi |
|---|---|---|---|---|
| **Henti mendadak sebagian/seluruh `backend-{j,s}`** | Antrean API sementara; sesi user rentan putus | `<= 60 detik` | **`0 detik`** (sesi di Redis) | Nginx `max_fails=1`, sesi eksternal `teduh-sessions`, reroute `global-router`. |
| **Kematian Primary Redis Sesi (`redis-session-j`)** | Pelanggan ter-logout massal saat flash sale | `<= 30 detik` | Sesi tersinkron | Kuorum **`2/3` Sentinel (`j, s, r`)** + `resolve-hostnames no` pada driver Redis. |
| **Padam total seluruh kontainer & jaringan 1 situs** | Separuh Primary DB, CDN Edge, & Backend padam | `<= 300 detik` | **`0 detik`** (mode sinkron) | Koordinator HA + `.fenced` + promosi Sync Standby + reroute `global-router`. |
| **Primary lama hidup lagi / partisi jaringan (split-brain)** | Histori `orders` & hak stok terbelah dua | Instan (tolak boot) | **`0` divergensi** | Pagar **`.fenced` (`exit 78`)** & wajib `pg_rewind` sebelum rejoin. |
| **Hilangnya kedua salinan database & MinIO serentak** | Kebuntuan sistem tanpa satu pun replika lokal | `<= 300 detik` | `<= 60 detik` (`0` hilang dgn WAL) | Restore `pg_basebackup`/`pg_dump` dari zona recovery + replay `/recovery-wal` + restore aset MinIO. |
| **Gangguan CDN Edge atau Object Storage lokal** | Gambar storefront gagal dimuat (`404`/`502`) | `<= 30 detik` | **`0` aset rusak** | Failover ingress ke peer edge, peer MinIO `backup_origin`, plus fallback Express. |

**Tabel 1.2 — Spesifikasi Skenario Verifikasi DRP (Dieksekusi di Pertemuan 4)**

| Skenario Pengujian | Deskripsi Gangguan yang Disuntikkan | Kriteria Kelulusan |
|---|---|---|
| **Kegagalan Backend Satu Situs** | Matikan seluruh backend Express Site J saat trafik aktif | Pemindahan rute ke situs sehat tanpa putus sesi maupun duplikasi order (`200 DUPLICATE`). |
| **Padam Total Situs Simetris (Site J & Site S)** | Matikan seluruh layanan 1 situs secara penuh bergantian | Promosi standby sukses `RTO <= 300s`, `0` pesanan terkonfirmasi hilang. |
| **Isolasi Jaringan & Uji Split-Brain** | Putus `37` titik jaringan lintas situs dan coba nyalakan primary lama | Primary lama ditolak menulis dan ditolak booting (**`exit code 78`**). |
| **Kontrol Negatif Restore Tanpa WAL Replay** | Hancurkan 2 salinan shard & pulihkan dari cut **tanpa WAL replay** | **Wajib melanggar `RPO > 60s (FAIL)`** guna membuktikan snapshot berkala saja tidak cukup. |
| **Crash Koordinator Saat Migrasi Shard** | Hentikan koordinator tepat di tengah fase drain/migrasi | Resume otomatis via `topology.lock` dan jurnal dengan `0` selisih stok. |
| **Pemusnahan Total Dual-Site + Replay WAL** | Hancurkan seluruh database, MinIO, Redis, & Ingress kedua situs serentak | Rekonstruksi penuh bersih `<= 300s` RTO, `0` pesanan hilang sebelum replay, `28/28` aset pulih. |
| **Uji Komponen & Commit-in-Doubt** | Matikan Pgpool tunggal, matikan ke-2 cache katalog (`BYPASS`), restart router, & putus koneksi tengah commit | Fallback aman, router pulih cepat, retry commit-doubt membalas `200 DUPLICATE`. |

## 5. Penetapan Proposed SLA `99,9%` Bulanan vs Target Insiden (`RTO/RPO`)

> [!IMPORTANT]
> **Pemisahan Tiga Tingkat Metrik Keandalan:**
> 1. **Proposed Monthly Availability SLA (`99,9%` per `30` Hari = Anggaran Downtime Maksimal `43,2 Menit` / `2.592 Detik`):** Target operasional yang diusulkan untuk kontinuitas layanan storefront & checkout dual-site per bulan kalender.
> 2. **Target Pemulihan Per Insiden (`RTO <= 300s`, `RPO <= 60s`):** Dalam eksekusi uji terisolasi, pemulihan situs tunggal tercatat `< 90 detik` sedangkan rekonstruksi total *cold dual-site wipe* memakan **`175,13 s` – `183,76 s`** (`~2,9–3,1 menit`), menyisakan margin besar di dalam anggaran **`43,2 menit/bulan`**, serta **`0` pesanan terkonfirmasi hilang** dengan pelaporan jujur batas atas paparan waktu `t0 - lastAck` (**bukan** klaim statis `RPO = 0` tanpa dasar).
> 3. **Formula Ketersediaan Komposit Teoretis `99,9975%` (`1 - (1 - 0,995)^2`):** Model teoretis multi-region masa depan jika tiap situs mencapai `99,5%`; **bukan** hasil pengukuran laptop lokal yang dibatasi `1` `global-router` dan `1` volume recovery.
