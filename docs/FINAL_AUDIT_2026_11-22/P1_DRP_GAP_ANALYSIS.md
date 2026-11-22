# Kesenjangan DRP P1 dan pemulihan yang dibuktikan

DRP asli v1.1 `4–9 menetapkan RTO ≤300 s, RPO ≤60 s, stok nonnegatif, idempotensi, audit eksternal, restore ke volume baru, promosi dengan fencing, dan perbandingan alternatif. Skenario utama awal adalah paksa hapus primary saat checkout aktif dan restore dump. DRP awal mengasumsikan satu host. Dosen kemudian meminta skenario kehilangan primary dan replica, ingress, semua backend, serta rencana pemulihan dari salinan di lokasi lain. [DRP asli 7 November](../../../flashsale/docs/revisi/Pertemuan_1/DRP_Awal_P1.docx) · [DRP v2.3](../P1_DRP_Awal_FlashSale_v2.3.docx) · [Transkrip](../transcripts/transcript-1.txt)

## Mekanisme yang diperiksa

| Mekanisme | Implementasi dan bukti | Batas |
|---|---|---|
| Pencadangan logis | Profile `backup` pada overlay P4. `backup.sh` melakukan lock, cek writer/system ID, `pg_dump -Fc`, `pg_restore --list`, SHA-256 dan publish metadata terakhir. Interval target default 15 s. `select-backup.cjs` memilih set lengkap yang cocok dengan system ID. Uji cadence punya dump berturut-turut berjarak 15 s. | Berjalan setelah job dinyalakan. Retensi host manual, berbeda dari target retensi 10 di DRP awal. Cadence bukan batas kehilangan transaksi. [Backup](../../scripts/backup.sh) · [Selector](../../scripts/select-backup.cjs) · [Cadence](../../results/p4/fs-rebuild-261120-7be2-cadence) |
| Restore logis | `recover.sh` verifikasi nama/format/hash, role writable dan schema public kosong, restore single transaction ke volume baru. Bukti historis membedakan transaksi snapshot dari ACK setelah snapshot. | Titik snapshot membatasi isi dump. Contoh T02 historis menunjukkan gap, walaupun timing lulus. [Restore](../../scripts/recover.sh) · [ACK cadence](../../results/p4/fs-rebuild-261120-7be2-ack-cadence) |
| Promosi manual T01 | Stop/fence writer yang sudah diidentifikasi, cek replay/role standby, `pg_promote`, atur backend untuk satu writer baru, audit lalu buat standby baru. | Async default. `remote_apply` hanya run sync C0–C10. Standby lama dan old writer tetap perlu lifecycle operator. [Harness](../../scripts/dr-fixture.cjs) · [T01 R4](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/regressions/fs-rebuild-r4-f4a91c2e-dr-t01/incident.ndjson) |
| Restore fisik T02/T03 | Overlay fixture mengaktifkan `archive_mode` dan archive timeout 15 s. `pg_basebackup -X stream` dan `pg_verifybackup`, base tar dan WAL ber-SHA, restore target bernama, fresh volume, promotion dan standby reseed. Pada T03 kedua container DB telah dihapus. | Dilakukan pada fixture satu host dengan archive/ledger masih bisa diakses. Compose base dan overlay P4 biasa tidak menjalankan arsip fisik otomatis. [PITR overlay](../../docker-compose.pitr-fixture.yml) · [WAL](../../scripts/fixture-wal.sh) |
| ACK dan replay | Eksternal ledger k6 di host dengan key dan bukti receipt. Bandingkan buyer, cart, harga, total, hash/alamat dan identitas yang didukung. Jalur fisik replay ACK yang hilang secara deterministik dan memeriksa lagi stok/order sebelum final. | Pending 202 dan uncertain outcomes berbeda dari 201. Default synchronous memiliki nol 202 pada run terbaru. Salinan ledger juga berada pada host yang sama. [Audit ACK](../../scripts/dr-ack-audit.cjs) · [Replay](../../scripts/reconcile-fixture-receipts.cjs) |
| Accepted pending commands | Queue opt-in pernah memulihkan satu pending dari dump dan melanjutkan satu pending pada promoted standby. Uji worker menunjukkan retry setelah putus sebelum/selepas commit. | Acceptance 202 yang lebih baru dari snapshot hilang pada uji. Recovery setelah kehilangan DB dan ledger, secret ticket dan keadaan WAITING room belum terjamin. Ini jalur eksperimen. [Queue DR](../scale-optimization/06_REGRESSION_AND_DR.md) · [Bukti historis](../../results/scale-optimization) |

## Cara baca angka

- **RTO** = T1 − T0. T0 adalah kegagalan yang dipastikan setelah dua probe outage, T1 adalah checkout pemulihan dan audit bisnis berhasil. Buat juga catatan injection-to-T0 dan waktu redundancy siap. Pada tiga run R4 jeda injeksi ke T0 sekitar 3,9–4,0 s dan standby siap setelah T1.
- **RPO gate rebuild** = T0 − boundary sebelum replay. Boundary dipilih dari umur snapshot logis untuk restore dump, atau ACK terakhir dalam prefix yang telah cocok untuk fixture fisik/promosi. **Receipt age at injection** = max(0, `injectionAt` − akhir prefix yang cocok). Ambang 60 s diterapkan pada RPO boundary. Waktu injeksi di payload berbeda beberapa milidetik dari timestamp pencatatan event.
- **RPO legacy 7 November** memakai waktu injeksi dikurangi ACK terbaru yang hilang. Metrik ini bisa bernilai kecil justru saat ada ACK hilang tepat sebelum injeksi. Laporkan jumlah/rentang gap dan umur snapshot di sampingnya.
- Angka final ledger mencakup ACK setelah recovery. Jumlah itu lebih besar dari cohort sebelum outage. Exit k6 99 karena gate traffic pada injeksi dicatat terpisah dari hasil DR. Angka “unverified 0” hanya mencakup receipt yang dapat dibandingkan. R4 T01/T02/T03 juga mencatat 101/111/108 ambiguous outcomes dan 0 tertemukan di audit akhir, tanpa menyebutnya ACK hilang.

[Definisi dari harness](../../scripts/dr-fixture.cjs) · [Verdict waktu](../../scripts/dr-ack-audit.cjs)

## Bukti utama

Pada run R4 di bawah ada tiga VU checkout selama 60 s per fixture. Tanggal dicatat dalam log UTC. Selisih T1/T0 dan boundary dihitung ulang. Jumlah receipt 201 dan key unik dihitung dari `acks.ndjson`, lalu dicocokkan ke final ledger. Invariant audit yang terekspos nol. Audit juga menghitung ulang 35 SHA-256 yang meliputi base, WAL, metadata dan dump pada T02/T03 R4 serta restore escrow A/B. Seluruh digest cocok. Tidak ada restore baru pada audit.

| Drill R4 | RTO / RPO gate / receipt age pada injeksi (s) | ACK cutoff / hilang sebelum replay | Replay | ACK final verified / hilang |
|---|---:|---:|---:|---:|
| T01 standby dipromosikan | 12,680 / 3,897 / 0,022 | 63 / 0 | 0 | 494 / 0 |
| T02 writer dihapus, base+WAL ke volume baru | 22,281 / 5,396 / 1,401 | 60 / 15 | 15 | 382 / 0 |
| T03 writer dan standby dihapus, base+WAL ke volume baru | 21,701 / 5,156 / 1,255 | 60 / 15 | 15 | 388 / 0 |

T02 memiliki rentang hilang `10:57:44.890Z–10:57:46.030Z`. T03 `10:59:08.063Z–10:59:09.155Z`. ACK yang tiba setelah injeksi tetapi sebelum cutoff T0 dapat ikut cohort. T02/T03 lulus recovery lengkap dengan replay. Bukti lokal RTO/RPO tercapai menurut definisi fixture, dan kehilangan ACK tanpa replay tetap terukur. [Incident dan ledger per drill](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/regressions) · [Verifikasi R27](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R27-regression-verification.json)

Run legacy `d7aa5da420fe` dari checkout arsip memakai 100 VU selama 60 s, RTO 121,607 s, RPO legacy 0,007 s, snapshot age 106 s dan 498 ACK yang membutuhkan replay. Report menyatakan PASS dengan rekonsiliasi dan `concurrentActivityAtInjectionProven = false`. Identitas order yang dibangun kembali dapat berubah menurut kontrak lama. Klaim run tersebut berlaku pada satu item dan topology lama. [Report arsip](../../../flashsale/results/p4/d7aa5da420fe/report.json)

R4 escrow A/B melakukan restore fisik per writer dengan witness/cut tersegel. A kembali dalam 29,458 s dan B 9,929 s untuk **langkah restore**, dengan base terpisah masing-masing 7,974 dan 4,260 s. Witness A ditolak untuk B. Peer tetap bertransaksi, ledger setelah cut dan satu transfer pending direkonsiliasi. Keduanya bukan drill full-service RTO/RPO dan registry tetap tersedia. [R24](../Revisi_P3_R4_2026_11-22/R24.md) · [R27](../Revisi_P3_R4_2026_11-22/R27.md)

## Cakupan yang masih terbuka

| Skenario DRP | Penilaian bukti |
|---|---|
| Container primary hilang dengan volume utuh, DRP T1-A | R27 P2 membuktikan persistence setelah recreate. Tidak ada pengukuran checkout RTO/RPO lengkap untuk T1-A. |
| Primary dan standby hilang, backup tetap lokal | T03 membuktikan recovery fixture. Ini kehilangan kedua container, bukan kehilangan disk dan host. |
| Primary lama muncul kembali (T7) | Fencing dan role switch ditunjukkan. Belum ada bukti lengkap stale primary rejoin plus audit tail, rollback atau failback lintas host. |
| Satu backend dan satu reader mati | Regresi P2 dan P3 mendukung survivor, fallback dan re-entry. Kegagalan semua backend dan satu-satunya ingress saat trafik belum memiliki drill timing sebanding. |
| SQL destruktif, backup korup dan disk penuh | Selector/cadence menguji fallback set dan checksum. PITR target bernama menguji mekanisme. Drill korupsi produksi, disk penuh atau kesalahan SQL beserta RTO/RPO tidak ditunjukkan. |
| Kehilangan lokasi, archive, Redis atau ledger | Redis demo ephemeral dan diuji fail-closed. Recovery aplikasi lengkap ke host baru dengan backup off-host, ledger remote, dan restore origin independen belum dibuktikan. |
| Beban resmi DRP bertahap 10/100/500/1.000 VU | Fixture terbaru 3 VU. Ada run logis 12 VU, dan legacy 100 VU dengan bracket aktivitas yang terbatas. Bukti P3 1.000 VU tidak dapat menggantikan injeksi P4 pada tier itu. |

## Katalog run historis rebuild

Tabel berikut dipetik dari setiap `incident.ndjson`. Jenis promosi tetap promosi walau fixture ikut menyiapkan base fisik. Tanda — berarti kolom tidak tersedia pada run itu. Gap sebelum replay berbeda dari jumlah hilang pada final ledger. C0–C10 reseed T03 berhenti setelah restore pada langkah lanjutan dan dipertahankan sebagai kegagalan sebelum T1.

| Run | Metode | VU | RTO s | RPO gate s | Receipt age s | ACK cutoff/gap | Replay | Final verified/total | Catatan |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| [fs-rebuild-20261121-074000-demo-dr-t02](../../results/p4/fs-rebuild-20261121-074000-demo-dr-t02/incident.ndjson) | Dump | 12 | 19.03 | 8.924 | — | 303/175 | — | — | Gap ACK tanpa replay |
| [fs-rebuild-20261121-113530-write-regression-dr-t01](../../results/p4/fs-rebuild-20261121-113530-write-regression-dr-t01/incident.ndjson) | Promosi | 3 | 12.564 | 3.882 | — | 42/0 | — | — | Final ledger tidak tercatat |
| [fs-rebuild-20261121-113530-write-regression-dr-t02](../../results/p4/fs-rebuild-20261121-113530-write-regression-dr-t02/incident.ndjson) | Dump | 3 | 15.123 | 6.739 | — | 39/24 | — | — | Gap ACK tanpa replay |
| [fs-rebuild-261120-7be2-dr-t01](../../results/p4/fs-rebuild-261120-7be2-dr-t01/incident.ndjson) | Promosi | 3 | 12.475 | 3.898 | — | 51/0 | — | — | Final ledger tidak tercatat |
| [fs-rebuild-261120-7be2-dr-t02](../../results/p4/fs-rebuild-261120-7be2-dr-t02/incident.ndjson) | Dump | 3 | 21.543 | 10.098 | — | 76/48 | — | — | Gap ACK tanpa replay |
| [fs-rebuild-c5bea330-dr-t01](../../results/p4/fs-rebuild-c5bea330-dr-t01/incident.ndjson) | Promosi | 3 | 13.039 | 3.915 | 0.111 | 57/0 | 0 | 496/496 | Final ledger tersedia |
| [fs-rebuild-c5bea330-dr-t02](../../results/p4/fs-rebuild-c5bea330-dr-t02/incident.ndjson) | PITR | — | 20.757 | 5.423 | 1.56 | 60/17 | 17 | — | Final ledger tidak tercatat |
| [fs-rebuild-c5bea330-dr-t03](../../results/p4/fs-rebuild-c5bea330-dr-t03/incident.ndjson) | PITR | — | 20.576 | 5.32 | 1.415 | 57/15 | 15 | — | Final ledger tidak tercatat |
| [fs-rebuild-c5bea330-final-dr-t02](../../results/p4/fs-rebuild-c5bea330-final-dr-t02/incident.ndjson) | PITR | 3 | 25.384 | 6.638 | 2.463 | 91/25 | 25 | 367/367 | Final ledger tersedia |
| [fs-rebuild-c5bea330-final-dr-t03](../../results/p4/fs-rebuild-c5bea330-final-dr-t03/incident.ndjson) | PITR | 3 | 23.844 | 5.715 | 1.714 | 87/18 | 18 | 379/379 | Final ledger tersedia |
| [fs-rebuild-c5bea330-reseed-dr-t02](../../results/p4/fs-rebuild-c5bea330-reseed-dr-t02/incident.ndjson) | PITR | — | 20.097 | 5.274 | 1.397 | 57/15 | 15 | — | Final ledger tidak tercatat |
| [fs-rebuild-c5bea330-reseed-dr-t03](../../results/p4/fs-rebuild-c5bea330-reseed-dr-t03/incident.ndjson) | PITR | — | — | — | — | —/— | — | — | Gagal sebelum T1 |
| [fs-rebuild-c5bea330-sync-dr-t01](../../results/p4/fs-rebuild-c5bea330-sync-dr-t01/incident.ndjson) | Promosi | 3 | 25.872 | 4.019 | 0.099 | 79/0 | 0 | 359/359 | Final ledger tersedia |
| [fs-rebuild-r2-6e6d0be0-dr-t01](../../results/p4/fs-rebuild-r2-6e6d0be0-dr-t01/incident.ndjson) | Promosi | 3 | 15.782 | 3.923 | 0.025 | 84/0 | 0 | 471/471 | Final ledger tersedia |
| [fs-rebuild-r2-6e6d0be0-dr-t02](../../results/p4/fs-rebuild-r2-6e6d0be0-dr-t02/incident.ndjson) | PITR | 3 | 26.636 | 6.826 | 2.745 | 87/30 | 30 | 352/352 | Final ledger tersedia |
| [fs-rebuild-r2-6e6d0be0-dr-t03](../../results/p4/fs-rebuild-r2-6e6d0be0-dr-t03/incident.ndjson) | PITR | 3 | 24.435 | 5.523 | 1.547 | 78/18 | 18 | 370/370 | Final ledger tersedia |
| [fs-rebuild-r3-4e070d1d-dr-t01](../../results/p4/fs-rebuild-r3-4e070d1d-dr-t01/incident.ndjson) | Promosi | 3 | 14.403 | 3.865 | 0.047 | 60/0 | 0 | 491/491 | Final ledger tersedia |
| [fs-rebuild-r3-4e070d1d-dr-t02](../../results/p4/fs-rebuild-r3-4e070d1d-dr-t02/incident.ndjson) | PITR | 3 | 19.147 | 5.346 | 1.389 | 57/15 | 15 | 410/410 | Final ledger tersedia |
| [fs-rebuild-r3-4e070d1d-dr-t03](../../results/p4/fs-rebuild-r3-4e070d1d-dr-t03/incident.ndjson) | PITR | 3 | 20.526 | 5.377 | 1.495 | 57/15 | 15 | 428/428 | Final ledger tersedia |
| [fs-rebuild-review-20261121-042653-dr-t01](../../results/p4/fs-rebuild-review-20261121-042653-dr-t01/incident.ndjson) | Promosi | 3 | 12.821 | 3.971 | — | 42/0 | — | — | Final ledger tidak tercatat |
| [fs-rebuild-review-20261121-042653-dr-t02](../../results/p4/fs-rebuild-review-20261121-042653-dr-t02/incident.ndjson) | Dump | 3 | 15.693 | 6.449 | — | 42/27 | — | — | Gap ACK tanpa replay |
| [fs-rebuild-scale1m-1121-dr-t01](../../results/p4/fs-rebuild-scale1m-1121-dr-t01/incident.ndjson) | Promosi | 3 | 13.062 | 4.253 | — | 60/0 | — | — | Final ledger tidak tercatat |
| [fs-rebuild-scale1m-1121-dr-t02](../../results/p4/fs-rebuild-scale1m-1121-dr-t02/incident.ndjson) | Dump | 3 | 20.799 | 8.129 | — | 57/36 | — | — | Gap ACK tanpa replay |
| [fs-rebuild-r4-f4a91c2e-dr-t01](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/regressions/fs-rebuild-r4-f4a91c2e-dr-t01/incident.ndjson) | Promosi | 3 | 12.68 | 3.897 | 0.022 | 63/0 | 0 | 494/494 | Final ledger tersedia |
| [fs-rebuild-r4-f4a91c2e-dr-t02](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/regressions/fs-rebuild-r4-f4a91c2e-dr-t02/incident.ndjson) | PITR | 3 | 22.281 | 5.396 | 1.401 | 60/15 | 15 | 382/382 | Final ledger tersedia |
| [fs-rebuild-r4-f4a91c2e-dr-t03](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/regressions/fs-rebuild-r4-f4a91c2e-dr-t03/incident.ndjson) | PITR | 3 | 21.701 | 5.156 | 1.255 | 60/15 | 15 | 388/388 | Final ledger tersedia |
