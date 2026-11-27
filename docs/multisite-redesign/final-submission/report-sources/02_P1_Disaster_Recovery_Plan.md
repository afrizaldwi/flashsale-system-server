# Laporan Pertemuan 1 — Disaster Recovery Plan (DRP)

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan & Posisi Dokumen DRP dalam Pertemuan 1

Laporan ini adalah dokumen **kedua yang berdiri sendiri pada Pertemuan 1** sebagai cetak biru ketahanan bencana (**Disaster Recovery Plan / DRP**) sebelum uji destruktif dijalankan di **Pertemuan 4**. Fokus DRP TEDUH ditetapkan secara ketat oleh batasan arsitektur Pertemuan 1: **melindungi integritas transaksi terkonfirmasi (`RPO = 0s` pada kegagalan satu situs), mencegah pencabangan histori database (split-brain) saat situs pulih kembali, dan menyediakan rute pemulihan total ketika ke-2 situs aktif kehilangan volume secara bersamaan**.

Seluruh kebijakan DRP merujuk pada struktur master kanonik P1 berikut (`global-router` + Domain Jakarta + Domain Surabaya + Zona Recovery/Backup independen):

![Gambar 1.1 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 Sebagai Landasan DRP](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

## 2. Arsitektur Zona Recovery, Cadangan Terjadwal, dan Arsip WAL Kontinu

Agar skenario terburuk (hancurnya kedua situs aktif Jakarta dan Surabaya serentak) tidak memusnahkan seluruh salinan cadangan, Zona Recovery memisahkan tiga jalur artefak persisten pada `.multisite-recovery/<project>/`:
1. **Cut Fisik + Logis Konsisten Lintas Shard (`/recovery/cuts/`):** `backup-manager.cjs` mengeksekusi **`pg_basebackup`** fisik ditambah **`pg_dump -Fc`** per shard aktif beserta validasi digest SHA-256 dan snapshot kepemilikan `topologyManifestSnapshot`.
2. **Backup Terjadwal Otomatis (`30 detik`, Retensi `4`):** Kontainer `recovery-backup` menjalankan `recovery-backup-loop.sh` setiap `FLASH_BACKUP_INTERVAL=30s` terhadap seluruh shard aktif pada `topology-manifest.json`, disertai pemeriksaan TOC **`pg_restore --list`** & pruning otomatis.
3. **Arsip WAL Kontinu (`/recovery-wal`):** Setiap Primary & Standby PostgreSQL mengirim segmen WAL kontinu ke penyimpanan recovery terpisah (`archive_mode=on`), menjadi jembatan krusial antara titik *cut* terakhir hingga detik terjadinya bencana untuk menjaga `RPO = 0 detik`.

![Gambar 1.2 Cetak Biru Arsitektur DRP Pertemuan 1: Zona Recovery, Scheduled Dump & Arsip WAL](../evidence/diagram_09_Arsitektur_DRP_Backup_WAL.png)

> [!WARNING]
> **Prinsip Validasi DRP Pertemuan 1:** Memverifikasi checksum **SHA-256** berkas arsip dan mengeksekusi **`pg_restore --list`** hanya membuktikan *keutuhan berkas di disk* (*at-rest integrity*). Kedua langkah tersebut **tidak pernah cukup** membuktikan sistem dapat bangkit kembali tanpa uji rekonstruksi penuh ke volume kosong yang diikuti transaksi tulis lanjutan (*diuji penuh pada Pertemuan 4*).

## 3. Kebijakan Ketahanan State Machine, Hard Fencing (`exit 78`), & `pg_rewind`

Sebagaimana pertanyaan kritis di perkuliahan mengenai risiko **situs padam lalu menyala ulang (split-brain)**, desain DRP Pertemuan 1 menetapkan transisi state machine **`PROTECTED -> FENCING -> DEGRADED -> REPROTECTING -> PROTECTED`** dengan pagar tiga lapis:

![Gambar 1.3 State Machine Ketahanan Situs, Pagar Keras .fenced (exit 78), dan Failback pg_rewind](../evidence/diagram_10_Kegagalan_Situs_Fencing_Failback.png)

- **`PROTECTED` (`SyncRep FIRST 1`):** Transaksi `201 CREATED` hanya diakui sesudah `synchronous_commit=on` ter-flush di Primary maupun Sync Standby lintas situs (`RPO = 0s`).
- **`FENCING / UNKNOWN` (`topology.lock` + `.fenced`):** Saat koordinator mendeteksi kegagalan total situs, penanda persisten **`.fenced`** ditulis ke situs bermasalah dan Pgpool melepas node mati *sebelum* Standby sehat dipromosikan. Kontainer Primary lama yang mencoba hidup lagi tanpa sinkronisasi otomatis ditolak oleh entrypoint dengan **`exit code 78`**.
- **`DEGRADED` Terkendali:** Situs yang masih hidup melanjutkan layanan dengan `synchronous_commit` diturunkan ke durabilitas lokal sembari terus mengarsipkan WAL ke zona recovery dan membuka penanda peringatan *degraded* secara transparan pada `/api/health`.
- **`REPROTECTING -> PROTECTED` (`pg_rewind`):** Situs yang pulih wajib menjalani **`pg_rewind`** terhadap timeline Primary baru sebelum berkas `.fenced` dihapus, di-*attach* ulang via PCP (`pcp_attach_node`), dan dikembalikan ke mode sinkron penuh.

## 4. Matriks Risiko, Target SLA/RPO/RTO & Skenario Uji Baku (`DR-S01` s/d `DR-C05`)

**Tabel 1.1 — Matriks Risiko Strategis DRP & Rancangan Kontrol Target**

| ID Risiko | Ancaman / Gangguan | Dampak Operasional | Rancangan Target **RTO** | Rancangan Target **RPO** | Mekanisme Mitigasi P1 |
|---|---|---|---|---|---|
| **R-01** | Henti mendadak sebagian/seluruh `backend-{j,s}` | Antrean API sementara; sesi user rentan putus | `<= 60 detik` | **`0 detik`** (sesi di Redis) | Nginx `max_fails=1`, sesi eksternal `teduh-sessions`, reroute `global-router`. |
| **R-02** | Kematian Primary Redis Sesi (`redis-session-j`) | Pelanggan ter-logout massal saat flash sale | `<= 30 detik` | Sesi tersinkron | Kuorum **`2/3` Sentinel (`j, s, r`)** + `resolve-hostnames no` pada `redis@4.7.1`. |
| **R-03** | Padam total **seluruh kontainer & jaringan 1 situs** (`J` atau `S`) | Separuh Primary DB, CDN Edge, & Backend padam | `<= 300 detik` | **`0 detik`** (`PROTECTED`) | Koordinator HA + `.fenced` + promosi Sync Standby + reroute `global-router`. |
| **R-04** | Primary lama hidup lagi / partisi jaringan (*split-brain*) | Histori `orders` & hak stok terbelah dua | Instan (tolak boot) | **`0` divergensi** | Pagar **`.fenced` (`exit 78`)** & wajib `pg_rewind` sebelum rejoin. |
| **R-05** | **Hilangnya kedua salinan database & MinIO serentak** | Kebuntuan sistem tanpa satu pun replika lokal | `<= 300 detik` | `<= 60s` (**`0s` dengan WAL**) | Restore `pg_basebackup`/`pg_dump` dari zona recovery + replay **`/recovery-wal`** + `asset-admin restore`. |
| **R-06** | Gangguan CDN Edge atau Object Storage lokal (`edge`/`minio`) | Gambar storefront gagal dimuat (`404`/`502`) | `<= 30 detik` | **`0` aset rusak** | Failover ingress ke peer edge, peer MinIO `backup_origin`, plus fallback `@asset_backend_fallback`. |

**Tabel 1.2 — Spesifikasi Skenario Verifikasi Baku (Diteruskan ke Eksekusi Pertemuan 4)**

| Kode Skenario P1 | Skenario Pengujian Wajib untuk Pertemuan 4 | Kriteria Kelulusan Desain (`05_DISASTER_RECOVERY_PLAN.md`) |
|---|---|---|
| **`DR-S01` & `DR-R4-ALL-BE-DOWN`** | Matikan 1 / seluruh backend satu situs selama beban jalan | Pemindahan ke situs sehat tanpa kehilangan sesi atau duplikasi order (`200 DUPLICATE`). |
| **`DR-S02`, `S04`, `S05`** | Mati primary berurutan & padam total situs Jakarta maupun Surabaya simetris | Promosi sukses `RTO <= 300s`, `0` pesanan ACK hilang (`RPO = 0s`). |
| **`DR-S03`, `S06`, `R4-NET-ISOLATE`** | Partisi jaringan lintas-situs + percobaan menyalakan primary lama | Primary terisolasi ditolak menulis & ditolak booting (**`exit code 78`**). |
| **`DR-S07` (Kontrol Negatif Wajib)** | Hancurkan 2 salinan shard & pulihkan dari cut **TANPA WAL replay** | **WAJIB menunjukkan `RPO > 60s (FAIL)`** guna membuktikan snapshot periodik saja tidak memadai. |
| **`DR-S08` & `DR-ELASTIC`** | Beban `80 VU` di mode `DEGRADED` + outage pada konfigurasi elastis (`N=4`, `N=2`, tengah migrasi) | Situs selamat tetap melayani beban; migrasi melanjutkan aman lewat journal & `.fenced`. |
| **`DR-S09` & `R4-FULL-1/2`** | Pemusnahan **seluruh database, MinIO, Redis, & Ingress ke-2 situs serentak** + replay `/recovery-wal` | Rekonstruksi penuh bersih `<= 300s` RTO, `0` pesanan hilang, idempotensi utuh (`200 DUPLICATE`), aset `28/28`. |
| **`DR-C01..DR-C05`** | Mati Pgpool tunggal, matikan ke-2 cache katalog (`BYPASS`), mati Edge+MinIO, restart `global-router`, & retry commit-doubt | Fallback `BYPASS` & cross-site edge sukses, pemulihan router cepat, nol pengisian ulang saldo/pesanan. |

## 5. Penetapan Proposed SLA `99,9%` Bulanan vs Target Insiden (`RTO/RPO`) & Formula Teoretis

> [!IMPORTANT]
> **Pemisahan Tiga Tingkat Metrik Keandalan (Koreksi Kejelasan P1 DRP):**
> 1. **Proposed Monthly Availability SLA (`99,9%` per `30` Hari = Anggaran Downtime Maksimal `43,2 Menit` / `2.592 Detik`):** Target operasional yang diusulkan untuk kontinuitas layanan storefront & checkout dual-site per bulan kalender (`30 × 24 × 60 = 43.200 menit × 0,1% = 43,2 menit` total gangguan terencana maupun tak terencana).
> 2. **Target Pemulihan Per Insiden (`RTO <= 300s`, `RPO <= 60s`):** Dalam uji V2 pada `teduh-ms-r4`, pemulihan situs tunggal tercatat `< 90 detik` sedangkan rekonstruksi total *cold dual-site wipe* (`FULL-1/2`) memakan **`175,13 s` – `183,76 s`** (`~2,9–3,1 menit`), menyisakan margin besar di dalam anggaran **`43,2 menit/bulan`**, serta **`0` pesanan terkonfirmasi hilang (`observedAcknowledgedOrderLoss = 0`)** dengan pelaporan jujur batas atas paparan waktu `temporalRpoBoundSeconds = t0 - lastAck` (**bukan** klaim statis `rpoSeconds: 0`).
> 3. **Formula Ketersediaan Komposit Teoretis `99,9975%` (`A_dual = 1 - (1 - A_site)^2`):** Jika masing-masing pusat data fisik terpisah mencapai `A_site = 0,995` (`99,5%`), maka lapisan paralel teoretis memberi batas atas matematis `1 - (0,005)^2 = 0,999975` (`99,9975%`). Angka ini adalah **model teoretis multi-region masa depan, BUKAN klaim hasil pengukuran laptop lokal**; pada host uji lokal ketersediaan total tetap dibatasi `1` `global-router`, `1` volume `recovery-backup`, serta `1` SSD NVMe (`sdd`) dan OS host Windows 11.
> 4. **Gerbang Uji Wajib P1 -> P4 (`DR-S07` & Pre-Replay Audit):** Uji kontrol negatif `DR-S07` (`walReplay: false`) wajib gagal menembus batas RPO (`> 60 s`) untuk membuktikan snapshot berkala tanpa WAL tidak memadai, dan seluruh verifikasi pemulihan pasca-V1 wajib memvalidasi payload penuh (`userId`, alamat hash, metode pembayaran, total, item) *sebelum* replay `200 DUPLICATE`.
