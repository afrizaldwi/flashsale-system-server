# Laporan Pertemuan 4 — Disaster Recovery Test dan Restore

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — `Cand 4a`)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Eksekusi Empiris Cetak Biru DRP Pertemuan 1 (`02_P1_Disaster_Recovery_Plan`)

Laporan Pertemuan 4 ini membuktikan secara langsung di atas kontainer Docker setiap skenario dan target pemulihan yang sebelumnya dirancang dalam **`02_P1_Disaster_Recovery_Plan.docx`** (**`DR-S01` s/d `DR-S09`**, **`DR-C01` s/d `DR-C05`**, serta seluruh uji destruktif terisolasi **`R4` pada namespace `teduh-ms-r4`**). Setelah verifikasi selesai, namespace uji sementara dibersihkan tuntas sedangkan tumpukan operasional `teduh-multisite` beserta **`10/10` kontainer proyek terlindung dan kedua cadangan `.dump` di `backups/` terbukti utuh 100%**.

![Gambar 4.1 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 Pada Lingkup Uji Failover Multi-Site](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

## 2. State Machine Kegagalan Situs Penuh, Hard Fencing (`exit 78`), & `pg_rewind`

Untuk menjawab masalah kritis *split-brain* ketika situs yang padam kembali menyala, **`ha-coordinator.cjs`** dan **`backup-manager.cjs`** mengeksekusi transaksi koordinasi terkunci (**`topology.lock`**): menulis pagar **`.fenced` (`exit code 78`)** sebelum mempromosikan Sync Standby di situs hidup, lalu mewajibkan **`pg_rewind`** terhadap timeline baru sebelum situs lama boleh di-*attach* ulang sebagai Sync Standby via PCP.

![Gambar 4.2 State Machine Kegagalan Situs & Pencegahan Split-Brain (.fenced exit 78 -> pg_rewind)](../evidence/diagram_10_Kegagalan_Situs_Fencing_Failback.png)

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

## 3. Uji Pemulihan Total Dual-Site (`DR-S09`, `R4-FULL-1/2`) & Kontrol Negatif Wajib `DR-S07`

![Gambar 4.3 Alur Rekonstruksi Total Dual-Site Dengan Replay WAL vs Kontrol Negatif Tanpa WAL (DR-S07)](../evidence/diagram_11_Pemulihan_Total_Dual_Site.png)

![Gambar 4.4 Perbandingan Terukur RTO Seluruh Skenario R4 & Kontras RPO Kontrol Negatif DR-S07](../evidence/chart_8_r4_dr_complete.png)

**Tabel 4.1 — Matriks Terukur Skenario Disaster Recovery & Linimasa Kejadian (`C7`, `C11`, `R4`)**

| Skenario (`P1 -> P4`) | Gangguan yang Disuntikkan & Cakupan Situs | Linimasa Terukur (`T0 -> T1 Pulih -> T2 Protected`) | RTO / RPO Terukur | Integritas Data & Verifikasi ACK |
|---|---|---|---|---|
| **Henti Penuh Jakarta (`C7`)** | Seluruh kontainer situs Jakarta dimatikan saat checkout aktif berjalan | `T0` Stop -> Promosi + Fencing **`43,627 ms` (`43,6s`)** -> `pg_rewind` failback **`101,587 ms`** -> `T2 PROTECTED` | **RTO `43,6s`**, **RPO `0s`** | `ordersPlacedDegraded: 3`, `ordersPlacedProtected: 2`, `0` order hilang, `113` entri `ha-journal.jsonl`, **`.fenced exit 78 PASS`**. |
| **Henti Penuh Surabaya (`C7`)** | Seluruh kontainer situs Surabaya dimatikan simetris | `T0` Stop -> Failover ke Jakarta **`37,423 ms` (`37,4s`)** -> `pg_rewind` failback **`78,945 ms`** -> `T2 PROTECTED` | **RTO `37,4s`**, **RPO `0s`** | Membuktikan simetri penuh dua arah Jakarta <-> Surabaya. |
| **`DR-R4-ALL-BE-DOWN` (`V2`)** | Semua container Express di Jakarta (`backend-j-1/2`) dimatikan serentak saat trafik | `T0` Kill -> Global Router reroute -> **`10s`** pulih | **RTO `10s`**, `0` lost (`36/36`) | **`36/36`** full-snapshot ACK utuh (`0` mismatch), sesi Redis tetap valid. |
| **`DR-R4-NET-ISOLATE` (`V2`)** | Pemutusan **`37` titik jaringan** + percobaan boot primary terpartisi | `T0` Cut -> Fence & promosi **`79s`** -> Boot ditolak **`exit 78`** -> Rejoin `pg_rewind` | **RTO `79s`**, `0` lost (`97/97`) | **`97/97`** full-snapshot ACK terverifikasi utuh (`0` mismatch), `0` split-brain write. |
| **`DR-R4-CRASH-PROV-RETIRE` (`V2`)** | Kill koordinator tepat pada fase `sync_init` dan `drained_buckets` | Crash -> Baca journal + `topology.lock` -> Lanjutkan state aman | Pulih Otomatis | `auditOk: true`, shard akhir `a,b,c`, konservasi stok `0` selisih setelah resume. |
| **`DR-R4-SCHED-RESTORE` (`V2`)** | Pulihkan ke volume bersih langsung dari `.dump` terjadwal `30s` (`sched-20261126T223507Z/a.dump`) | `T0` Wipe shard A -> `pg_restore` -> Verifikasi payload penuh **`64s`** | **RTO `64s`** | **`63/63`** full-snapshot ACK shard A kembali utuh (`0` missing, `0` mismatch). |
| **`DR-R4-SHARD-PAIR-WAL-PASS` (`V2`)** | Pemusnahan ke-2 salinan shard A + rebuild `basebackup` + **WAL replay ON** | `T0` Destroy Pair -> Basebackup + WAL replay -> **`48s`** pulih | **RTO `48s`**, `0` lost (**bound `14.78s`**) | `63` pre-cut + `1` post-cut WAL order `1000000000101` utuh (`0` mismatch) (**Kontras Positif**). |
| **`DR-S07` (Kontrol Negatif Wajib)** | Pemusnahan ke-2 salinan shard A + restore cut **`walReplay: false`** | `T0` Destroy Pair -> Restore cut saja -> **`85s`** -> Hilang transaksi pasca-cut (**`117s`**) | RTO `85s`, **RPO `117s > 60s (FAIL)`** | **Dipertahankan jujur sebagai Kontrol Negatif**: membuktikan snapshot tanpa `/recovery-wal` melanggar SLA `RPO <= 60s`. |
| **`DR-R4-DUAL-SITE-FULL-1` (`V2`)** | `rm -f` **`27` kontainer & `14` volume** (semua DB A/B/C, MinIO, Redis, Ingress J+S) | Cut `37.17s` sblm `T0` -> Infra `53.27s` -> DB+WAL `155.28s` -> Service **`175.13s`** -> BizOp `178.82s` | **RTO `175.13s`**, `0` lost (**bound `17.02s`**) | **`2,543` pre-cut + `70` post-cut WAL = `2,613`** full-snapshot ACKs **pra-replay** (`0` missing/`0` mismatch/`0` dup/`0` unaccounted, `200 DUPLICATE`, MinIO `28/28`). |
| **`DR-R4-DUAL-SITE-FULL-2` (`V2`)** | Pengulangan independen kedua pemusnahan total **`27` kontainer & `14` volume** J+S | Cut `30.35s` sblm `T0` -> Infra `64.49s` -> DB+WAL `166.16s` -> Service **`183.76s`** -> BizOp `191.7s` | **RTO `183.76s`**, `0` lost (**bound `11.79s`**) | **`3,037` pre-cut + `70` post-cut WAL = `3,107`** full-snapshot ACKs **pra-replay** (`0` missing/`0` mismatch/`0` dup/`0` unaccounted, `200 DUPLICATE`, `auditBeforeReplayOk: true`). |

## 4. Perbaikan Audit V1–V3 Atas Keterbatasan Uji & Pelaporan Sebelumnya (`preCutOrdersVerified: 0` & `rpoSeconds: 0`)

> [!IMPORTANT]
> **Transparansi Audit Teknik (`V1–V3`):**
> Laporan ini memperbarui temuan historis `r4-dr-verification.json` (`103s/105s`, `preCutOrdersVerified: 0`, dan `rpoSeconds: 0`) dengan eksekusi ulang ketat `V2` (`r4-dr-v2-verification.json`) setelah memperbaiki tiga keterbatasan pengujian pada skrip verifikator:
> 1. **Keterbatasan SQL Reconstruction & Omission `mismatches`:** Sebelumnya, `verify-r4-dr.cjs` & `verify-c11-dr.cjs` memuat `preCutOrders` kembali dari Postgres tanpa `.snapshot` klien HTTP (`preCutOrdersVerified: 0`) dan melewati pengecekan `cmpPre.mismatches.length` saat `assert`. Kini `assertRecoveryAcknowledgements` (`scripts/dr-ack-audit.cjs`) dilindungi `12/12` uji regresi serta `5/5` self-test injeksi korup — membuktikan modifikasi 1 rupiah nominal, `user_id`, `product_id`, `qty`, kunci duplikat, ataupun himpunan kosong langsung menggagalkan uji.
> 2. **Ekspor Ledger Eksternal NDJSON Pra-Replay (`acks-all.ndjson`..`acks-uncommitted.ndjson`):** Untuk `FULL-1` (`2.543 + 70 = 2.613`) dan `FULL-2` (`3.037 + 70 = 3.107`), 100% pesanan dibangun dari ACK HTTP `201 CREATED` nyata, diaudit sebelum replay `200 DUPLICATE` pertama kali dijalankan (`pre-replay-audit.json`), serta mengekspor `acks-all.ndjson`, `acks-pre-cut.ndjson`, `acks-post-cut.ndjson`, `acks-uncertain.ndjson`, `acks-rejected.ndjson`, dan `acks-uncommitted.ndjson` (dengan **41 percobaan in-flight** saat simulasi kill/disconnect awal terekam bersih dan **0 baris tak terjelaskan** di DB).
> 3. **Pelaporan Jujur RPO (`temporalRpoBoundSeconds`) & Fase RTO:** Pengisian statis `rpoSeconds: 0` dihilangkan sepenuhnya dan diganti batas atas terukur antara ACK terakhir pra-`T0` dengan detik injeksi `T0` (**17,02 s pada FULL-1** dan **11,79 s pada FULL-2**; `observedAcknowledgedOrderLoss = 0`), plus pemecahan RTO per fase (`Infra`, `DB+WAL`, `Service Up`, `First Biz Op`). Keterkaitan dengan **Proposed SLA 99,9% bulanan (43,2 menit/30 hari)** di `02_P1_Disaster_Recovery_Plan.docx` memperlihatkan margin keamanan yang kuat walau `DR-S07` (`117s FAIL`) membuktikan WAL tidak boleh dimatikan.

Selain matriks inti di atas, pengujian komponen P4 (`DR-C01..DR-C05`) mengonfirmasi bahwa matinya Pgpool `pool-a-j` tidak memicu failover DB palsu, matinya kedua `redis-cache-{j,s}` mengalihkan `/api/products` ke header aman **`X-Catalog-Cache: BYPASS`**, restart `global-router` pulih dalam **`2.693 ms`**, serta percobaan ulang transaksi *commit-doubt* tetap menghasilkan **`200 DUPLICATE`** pada nomor struk asli (`1000000000340`).

## 5. Tangkapan Layar Verifikasi Failover & Pemulihan Langsung di Browser

![Gambar 4.5 Pra-Padam: Seluruh Shard PROTECTED streaming|sync Antara Jakarta dan Surabaya](../evidence/dr_01_protected_pre_outage.png)

![Gambar 4.6 Saat Insiden Jakarta Padam Total (DEGRADED): Surabaya Mengambil Alih Seluruh Trafik, Sesi & Aset](../evidence/dr_02_jakarta_outage_degraded.png)

![Gambar 4.7 Pasca Failback: pg_rewind Berhasil & Seluruh Shard Kembali Ke Status PROTECTED](../evidence/dr_03_post_recovery_protected.png)
