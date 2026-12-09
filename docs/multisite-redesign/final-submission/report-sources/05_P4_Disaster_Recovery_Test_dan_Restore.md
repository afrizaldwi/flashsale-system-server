# Laporan Pertemuan 4 — Disaster Recovery Test dan Restore

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Eksekusi Empiris Cetak Biru DRP Pertemuan 1 (`02_P1_Disaster_Recovery_Plan`)

Laporan Pertemuan 4 ini membuktikan secara langsung di atas kontainer Docker setiap skenario dan target pemulihan yang dirancang dalam **`02_P1_Disaster_Recovery_Plan.docx`** di lingkungan uji terisolasi **`teduh-ms-r4`** (dan failover situs pada `teduh-multisite`). Setelah verifikasi selesai, namespace uji sementara dibersihkan tuntas sedangkan tumpukan operasional `teduh-multisite` beserta **`10/10` kontainer proyek terlindung dan kedua cadangan `.dump` di `backups/` terbukti utuh 100%**.

![Gambar 4.1 Alur Backup Fisik/Logis, Arsip WAL Kontinu, Fencing & Rekonsiliasi ACK](../evidence/diagram_16_Ringkas_P4_Disaster_Recovery.png)

*Backup fisik dan logis, arsip WAL kontinu, fencing anti split-brain, pemulihan ke volume kosong, dan rekonsiliasi pengakuan transaksi.*

## 2. State Machine Kegagalan Situs Penuh, Hard Fencing (`exit 78`), & `pg_rewind`

Untuk menjawab masalah kritis *split-brain* ketika situs yang padam kembali menyala, **`ha-coordinator.cjs`** dan **`backup-manager.cjs`** mengeksekusi transaksi koordinasi terkunci (**`topology.lock`**): menulis pagar **`.fenced` (`exit code 78`)** sebelum mempromosikan Sync Standby di situs hidup, lalu mewajibkan **`pg_rewind`** terhadap timeline baru sebelum situs lama boleh di-*attach* ulang sebagai Sync Standby via PCP.

Berikut cuplikan implementasi otentik dari **`scripts/multisite/backup-manager.cjs`** (`baris 51–76`) yang membangun cut fisik + logis beserta penanda LSN, System Identifier, dan SHA-256 checksum ke Zona Recovery:

```javascript
const preState = sqlSingle(
  ctx,
  pSvc,
  `SELECT system_identifier::text || '|' || pg_current_wal_lsn()::text || '|' || (SELECT count(*)::bigint FROM orders)
   FROM pg_control_system()`,
);
runBackupContainerExec(
  ctx,
  `PGPASSWORD="$PGPASSWORD" pg_basebackup -h "${pSvc}" -U postgres -D "${shardContDir}/base" -Ft -z -X fetch -c fast -l "${cutId}-${s.id}" && ` +
  `PGPASSWORD="$PGPASSWORD" pg_dump -h "${pSvc}" -U postgres -d flashsale_db -Fc -f "${shardContDir}/logical.dump"`,
  180000,
);
```

## 3. Uji Pemulihan Total Dual-Site & Kontrol Negatif Wajib Tanpa WAL

![Gambar 4.2 Perbandingan Terukur RTO Seluruh Skenario DR & Kontras RPO Kontrol Negatif Tanpa WAL](../evidence/chart_8_r4_dr_complete.png)

**Tabel 4.1 — Matriks Terukur Skenario Disaster Recovery & Linimasa Kejadian**

| Skenario Pengujian | Gangguan yang Disuntikkan & Cakupan Situs | Linimasa Terukur (`T0 -> Pulih -> Protected`) | RTO / RPO Terukur | Integritas Data & Verifikasi ACK |
|---|---|---|---|---|
| **Henti Penuh Situs Site J** | Seluruh kontainer situs Site J dimatikan saat checkout aktif berjalan | `T0` Stop -> Promosi + Fencing **`43,627 ms` (`43,6s`)** -> `pg_rewind` failback **`101,587 ms`** -> `PROTECTED` | **RTO `43,6s`**, **RPO `0s`** | `3` order saat degraded + `2` saat protected, `0` order hilang, `113` entri jurnal, **`.fenced exit 78 PASS`**. |
| **Henti Penuh Situs Site S** | Seluruh kontainer situs Site S dimatikan simetris | `T0` Stop -> Failover ke Site J **`37,423 ms` (`37,4s`)** -> `pg_rewind` failback **`78,945 ms`** -> `PROTECTED` | **RTO `37,4s`**, **RPO `0s`** | Membuktikan simetri penuh dua arah Site J <-> Site S. |
| **Kegagalan Semua Backend Site J** | Semua container Express di Site J (`backend-j-1/2`) dimatikan serentak saat trafik | `T0` Kill -> Global Router reroute -> **`10s`** pulih | **RTO `10s`**, `0` lost (`36/36`) | **`36/36`** full-snapshot ACK utuh (`0` mismatch), sesi Redis tetap valid. |
| **Isolasi Jaringan & Uji Split-Brain** | Pemutusan **`37` titik jaringan** + percobaan boot primary terpartisi | `T0` Cut -> Fence & promosi **`79s`** -> Boot ditolak **`exit 78`** -> Rejoin `pg_rewind` | **RTO `79s`**, `0` lost (`97/97`) | **`97/97`** full-snapshot ACK terverifikasi utuh (`0` mismatch), `0` split-brain write. |
| **Crash Koordinator Saat Migrasi** | Kill koordinator tepat pada fase `sync_init` dan `drained_buckets` | Crash -> Baca journal + `topology.lock` -> Lanjutkan state aman | Pulih Otomatis | `auditOk: true`, `3` shard akhir sehat, konservasi stok `0` selisih setelah resume. |
| **Restore Dari Backup Terjadwal `30s`** | Pulihkan ke volume bersih langsung dari `.dump` terjadwal `30s` (`sched-20261126T223507Z/a.dump`) | `T0` Wipe shard -> `pg_restore` -> Verifikasi payload penuh **`64s`** | **RTO `64s`** | **`63/63`** full-snapshot ACK shard kembali utuh (`0` missing, `0` mismatch). |
| **Pemusnahan Pasangan Shard + WAL Replay** | Pemusnahan kedua salinan shard + rebuild `basebackup` + **WAL replay ON** | `T0` Destroy Pair -> Basebackup + WAL replay -> **`48s`** pulih | **RTO `48s`**, `0` lost (**bound `14.78s`**) | `63` pre-cut + `1` post-cut WAL order `1000000000101` utuh (`0` mismatch) (**Kontras Positif**). |
| **Kontrol Negatif Tanpa WAL Replay** | Pemusnahan kedua salinan shard + restore cut **tanpa WAL replay** | `T0` Destroy Pair -> Restore cut saja -> **`85s`** -> Hilang transaksi pasca-cut (**`117s`**) | RTO `85s`, **RPO `117s > 60s (FAIL)`** | **Dipertahankan jujur sebagai Kontrol Negatif**: membuktikan snapshot tanpa `/recovery-wal` melanggar SLA `RPO <= 60s`. |
| **Pemusnahan Total Dual-Site (Siklus 1)** | `rm -f` **`27` kontainer & `14` volume** (semua DB, MinIO, Redis, Ingress J+S) | Cut `37.17s` sblm `T0` -> Infra `53.27s` -> DB+WAL `155.28s` -> Service **`175.13s`** -> BizOp `178.82s` | **RTO `175.13s`**, `0` lost (**bound `17.02s`**) | **`2,543` pre-cut + `70` post-cut WAL = `2,613`** full-snapshot ACKs **pra-replay** (`0` missing/`0` mismatch/`0` dup/`0` unaccounted, `200 DUPLICATE`, MinIO `28/28`). |
| **Pemusnahan Total Dual-Site (Siklus 2)** | Pengulangan independen kedua pemusnahan total **`27` kontainer & `14` volume** J+S | Cut `30.35s` sblm `T0` -> Infra `64.49s` -> DB+WAL `166.16s` -> Service **`183.76s`** -> BizOp `191.7s` | **RTO `183.76s`**, `0` lost (**bound `11.79s`**) | **`3,037` pre-cut + `70` post-cut WAL = `3,107`** full-snapshot ACKs **pra-replay** (`0` missing/`0` mismatch/`0` dup/`0` unaccounted, `200 DUPLICATE`, `auditBeforeReplayOk: true`). |

## 4. Transparansi Audit Pra-Replay & Pelaporan Jujur RPO

> [!IMPORTANT]
> **Transparansi Audit Teknik:**
> Untuk menjamin tidak ada kepalsuan verifikasi pemulihan, skrip verifikator diperketat pada tiga aspek utama:
> 1. **Perbandingan Full-Snapshot Pra-Replay (`scripts/dr-ack-audit.cjs`):** Seluruh **`2.613`** pesanan (`Siklus 1`) dan **`3.107`** pesanan (`Siklus 2`) dibangun dari respons HTTP `201 CREATED` nyata, diaudit ketat *sebelum* replay `200 DUPLICATE` pertama kali dijalankan (`user_id`, `product_id`, `qty`, total harga, kunci duplikat), dan dilindungi `12/12` uji regresi + `5/5` self-test injeksi korup.
> 2. **Ekspor Ledger Eksternal NDJSON:** Mencatat `acks-all`, `acks-pre-cut`, `acks-post-cut`, `acks-uncertain`, `acks-rejected`, dan `acks-uncommitted` (`41` percobaan *in-flight* saat simulasi kill awal terekam bersih dengan `0` baris tak terjelaskan di DB).
> 3. **Pelaporan Jujur RPO & Fase RTO:** Pengisian statis `RPO = 0` dihilangkan dan diganti batas atas terukur antara ACK terakhir pra-`T0` dengan detik injeksi `T0` (**`17,02 s` pada Siklus 1** dan **`11,79 s` pada Siklus 2**; `0` kehilangan terobservasi), plus pemecahan RTO per fase (`Infra`, `DB+WAL`, `Service Up`, `First Biz Op`).

Selain matriks inti di atas, pengujian komponen mengonfirmasi bahwa matinya satu Pgpool tidak memicu failover DB palsu, matinya kedua cache katalog mengalihkan `/api/products` ke header aman **`X-Catalog-Cache: BYPASS`**, restart `global-router` pulih dalam **`2.693 ms`**, serta percobaan ulang transaksi *commit-doubt* tetap menghasilkan **`200 DUPLICATE`** pada nomor struk asli (`1000000000340`). Untuk menjaga keselarasan dengan konfigurasi keamanan terkini, skrip koordinator & verifikasi DR kini menyertakan header `X-Monitor-Token` (`MONITOR_OPERATOR_TOKEN`) saat memanggil `/api/admin/*`, sementara pemulihan total dari nol menyertakan `AUTH_SECRET`, `FLASH_CACHE_REDIS_PASSWORD`, dan peran DB `teduh_app`.

### 4.1 Bukti Backup Terjadwal Otomatis (`30s`, Retensi `4`) & Verifikasi Failover Fisik 2-Host (`teduh-2host`)

1. **Verifikasi Empiris Backup Terjadwal (`recovery-backup`):**
   - Inspeksi langsung direktori `.multisite-recovery/teduh-multisite/scheduled/` membuktikan kontainer `recovery-backup` membentuk snapshot berkala setiap `~30 detik` (`a.dump`, `b.dump`, `c.dump`, `schedule-meta.json`) dengan kebijakan **retensi *sliding window* `4` folder** agar kapasitas disk tetap terkendali.
   - Berkas `latest.json` (`sched-20261207T020829Z`) mencatat `intervalSec: 30`, `retention: 4`, `activeBackedUp: 3`, `verified: 3`, `skippedOrFailed: 0`, serta `tocEntries: 91`, digest `sha256`, dan `lastArchivedWal` pada setiap shard (`a`, `b`, `c`).
   - Pada mekanisme failover 1 situs, sistem **tidak menunggu proses restore backup** karena transaksi `201 CREATED` telah dijamin oleh replikasi sinkron `SyncRep FIRST 1` (`PROTECTED`); sementara backup terjadwal `30s` bersama `/recovery-wal` berperan sebagai jaring pengaman apabila kedua salinan situs rusak serentak.
2. **Validasi Lintas 2 Perangkat Fisik (`teduh-2host`):**
   - Topologi 2-laptop (`Mesin 1 / Site J` dan `Mesin 2 / Site S + global-router + recovery-backup`) terhubung melalui *ambassador* `alpine/socat` pada subnet terisolasi `10.88.1.0/24`–`10.88.11.0/24`, dengan kedua endpoint `/_site/site-j/api/health` dan `/_site/site-s/api/health` terverifikasi menjawab **`200 { writable: true }`**.
   - Uji failover fisik penuh (menghentikan seluruh layanan `Site J` di Mesin 1, mempromosikan `pg-a-s` & `pg-c-s` via `pg_ctl promote`, melepas `synchronous_standby_names` pada `pg-b-s`, mempromosikan `redis-session-s` pada `10.88.10.12`, serta memperbarui `topology-manifest.json` & `pool-a/c-s`) berjalan sukses dengan sesi login dan seluruh pesanan pra-padam tetap utuh (**`0` data hilang**).

### 4.2 Dokumentasi Video Demonstrasi Failover (YouTube)

- **Link Video Demo Failover Fisik 2-Host (Poin 5):** `https://youtu.be/<ISI_LINK_VIDEO_FAILOVER_ANDA>` *(unggah rekaman demo failover Poin 5 ke YouTube lalu tempelkan URL-nya di sini sebelum penyerahan final).*

## 5. Tangkapan Layar Verifikasi Failover & Pemulihan Langsung di Browser

![Gambar 4.3 Pra-Padam: Seluruh Shard PROTECTED streaming|sync Antara Site J dan Site S](../evidence/dr_01_protected_pre_outage.png)

![Gambar 4.4 Saat Insiden Site J Padam Total (DEGRADED): Site S Mengambil Alih Seluruh Trafik, Sesi & Aset](../evidence/dr_02_site-j_outage_degraded.png)

![Gambar 4.5 Pasca Failback: pg_rewind Berhasil & Seluruh Shard Kembali Ke Status PROTECTED](../evidence/dr_03_post_recovery_protected.png)
