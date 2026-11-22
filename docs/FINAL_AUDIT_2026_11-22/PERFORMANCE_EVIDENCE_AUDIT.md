# Audit bukti performa P3 dan eksperimen database

**P3 PARTIAL.** Profil paced tertentu memenuhi gate 1.000 active VU. Strict H, hot carts, sebagian C fixed dan matriks matched R25 tetap gagal pada tier itu. Jalur default tetap checkout sinkron single-primary dengan 5 writer connections per Express. Tidak ada benchmark baru pada audit. [R2](../Revisi_P3_R2_2026-11-22/evidence/FINAL_DECISION.md) · [R3](../Revisi_P3_R3_2026_11-22%20-%201/ADOPTION_DECISION.md) · [R4](../Revisi_P3_R4_2026_11-22/R4_ADOPTION_DECISION.md)

## Metode pemeriksaan

Audit membaca 189 baris compiled dengan 189 summary k6 dan audit database per arm, termasuk diagnosis. Untuk **153 arm dengan raw points**, audit memindai `points.json.gz`, menghitung status dari `http_reqs` berdasarkan route/tag, menghitung ulang technical rate sesuai metrik profil dan p95/p99 dari titik latency yang tersedia. Total request mentah cocok dengan summary 153/153. Seluruh 153 arm mempunyai HTTP 201 checkout yang cocok dengan jumlah order audit. Pada 165 arm dengan counter commit yang bisa dipasangkan ke audit SQL, semuanya cocok. Sisa 24 arm memakai hasil per-run tanpa counter standar yang sama. Invariant numerik yang dilaporkan audit per arm bernilai nol. Nilai nol berarti cakupan query yang tersedia, termasuk quota/ownership/transfer hanya pada audit escrow yang mendukungnya.

Terdapat 36 arm R2 tanpa arsip points per request. Ringkasan masih mendukung counter dan percentile yang diekspor untuk arm terkait. Distribusi seluruh status, kuantil berbasis titik dan timeline per request pada arm itu tidak dapat direkonstruksi. Dua probe R2 dengan raw latency berbeda kurang dari 0,5 ms terhadap pembulatan compiled. Selisih yang material antarrun dibaca dengan memperhatikan basis denominator, active-work census, cutoff dan grace. Sampel backend pool/lock adalah observasi polling. Absennya kategori error yang tidak dicatat tidak membuktikan nol.

Turunan p95/p99 paced memakai checkout end-to-end, termasuk auth wait yang dihitung skrip. H lama memakai durasi HTTP checkout. Throughput paced menggunakan HTTP 201 sebelum cutoff dibagi measured seconds. Reconciliation menggunakan seluruh HTTP 201 termasuk grace. H historis memakai denominator hasil k6 yang dapat mencakup grace. Tabel R25 memakai cutoff sendiri untuk H saturnya. Retry 200, SOLD_OUT 409, 202 dan 429 bukan order baru. Gate paced menghitung 202/429 sebagai technical failure. Login, session verification dan katalog ikut full-flow error. [Policy R2](../Revisi_P3_R2_2026-11-22/evidence/baseline/F_ACCEPTANCE_POLICY.md) · [Policy R3](../Revisi_P3_R3_2026_11-22%20-%201/F_ACCEPTANCE_POLICY.md) · [Policy R25](../Revisi_P3_R4_2026_11-22/R25.md)

## Riwayat dan perbandingan yang sah

| Siklus | Pengujian dan gate | Hasil yang dapat dipakai |
|---|---|---|
| Baseline rebuild / engineering awal | k6 fixed/auto pada 10/40/70% pilihan katalog, termasuk 100/500/1.000, 60 s dalam seri final. Uji browser, drain, katalog, pembaca dan lifecycle CPU terpisah. | Error wall pada tier tinggi. Fixed-six tidak memecahkan writer saturation. Satu seri lama membuktikan resize manual 2→6 dan kembali melalui Compose pada fixture, sementara C0–C10 mencatat scale-in gagal dalam 420 s. Lifecycle, konfigurasi, dan cohort berbeda. |
| Stage A dan Stage C product-owner 2PC, 21 Nov | 60 s, dua Express, 200 ms think, checkout high-stock, balanced, hot dan limited; perbandingan SKU owner memerlukan claim/fence/prepare/finalize. | Kandidat menambah serialisasi. Profil cross-owner 1.000 VU 37,60 order/s dan 84,17% technical error. Uji last stock A/C masing-masing tepat 50 order. Pertahankan kandidat sebagai eksperimen. |
| Scale optimization / C0–C10 | Synchronous control, SQL opt-in dan queue dengan 15 s screens, 60 s heavy, serta event sintetis 300 sesi. C0–C10 strict 90% checkout, 60 s, dua repetisi tiap tier. | Strict tertinggi lulus berulang 100 VU. Pada 1.000 VU 93,85/93,48% error, 180,29/180,40 order/s. Inline receipt pada pasangan seed 131/137 menambah throughput tetapi error >80%. Waiting room memperkecil overload tertentu dengan 202/429/backoff, tanpa menambah writer. |
| R1 checkpoint diagnosis, paket R2 | Short 100/250/500 VU, host/private, login-only, pre-auth, catalog-only, cart hot/distributed. | 15 s diagnostic Windows melihat 18.212 refusal, private nol. Private masih 5.252 checkout DB 503 dengan 4.629 timeout pool yang tercatat. Ini memisahkan host forwarding dari writer saturation, bukan identifikasi antrean Windows tertentu. |
| R2 R0–R8 | H strict zero-think 10:90, 60 s, seed 131/137 dan 5% gate + floor throughput. F paced 20 s pre-event, think 2,75–3,75 s, 60 s event. | Strict tertinggi repeat PASS 250 VU. 1.000 H error 85,47/96,88%, 119,88/87,52 order/s dan p95 1.684/1.728 ms. F 70:30 mixed dan 90:10 browsing 1.000 VU 2/2 PASS. F hot dan 90%-checkout 1.000 VU 0/2 PASS. Dua CPU-only 2→3→2 serta drain berhasil. |
| R3 R9–R17 | Profile A 90:10, C 40:60 standard; seed 131/137, 120 s, dua backend fixed atau auto 2–6. Gate all/event tech <5%, p95 ≤1 s, checkout mix ±3 pp, ≥75% work budget, ≥95% confirmation, VU census dan audit. | A fixed 2/2 di 10/100/500/1.000. C auto 2/2 di 100/500/1.000, selalu dua backend. C fixed tertinggi 100, p95 seed 131 gagal 500/1.000. C seed 137 di 10 VU 63,24% berada di luar 57–63% pada kedua mode. Strict 1.000 dan pasangan placement C terinstrumentasi gagal. |
| R4 R20–R21 | Retained primary dan dua backend, C stratified Windows, 120 s, 131/137/149 pada 500/1.000. H strict 1.000 60 s Windows/private seed 131. Read fan-out paired A 500 VU 120 s seed 131. | C stratified lulus 3/3 di 500 dan 1.000. R20 selector random 10 VU baru lulus 61,52/62,90%, histori R3 tetap. H gagal kedua placement. R21 p95 catalog 8 ms pada 1 dan 3 reader, 15,47 order/s tetap, WAL sender 3,01→9,42 MB. |
| R4 R25–R26 | R25 5 profil × 3 tier × 2 seed × 2 arsitektur, 60 s, private k6, image/dataset dan budget DB 1.024 MiB sama. R26 hot control 1.000 VU pada fixed2/fixed3/auto. | R25 14/30 lolos per arsitektur. Tier repeat pass A dan C standard 500 keduanya, C-hot 100 keduanya, C-hot-skew 100 hanya escrow. Strict H 0/12 sesuai gate R25. R26 hot semua gagal p95 dan auto tetap 2. |

[Bukti awal](../implementation-review/C3_PERFORMANCE_AUTOSCALING_FINAL.md) · [C0–C10 raw index](../../results/engineering-cycle-20261121-c5bea330/acceptance-evidence-map.md) · [Stage C](../experiments/p3-write-scaling/04_PERFORMANCE_COMPARISON.md) · [Scale benchmarks](../scale-optimization/04_LOCAL_BENCHMARKS.md) · [R20](../Revisi_P3_R4_2026_11-22/R20.md) · [R21](../Revisi_P3_R4_2026_11-22/R21.md)

### Batas 1.000 VU

| Pengujian | Repetisi | Error | Order terkonfirmasi/s | Checkout p95 / p99 | Kesimpulan |
|---|---|---:|---:|---|---|
| R2 F mixed 70:30 | 2/2 | 0% / 0% | 91,68 / 91,32 | 649/1.623 dan 615/1.798 ms | Lulus profil ini. |
| R2 F browsing 90:10 | 2/2 | 3,84% / 0% | 29,32 / 30,62 | 350/2.434 dan 393/2.139 ms | Lulus sesuai p95/gate profil ini. |
| R3 A fixed | 2/2 | 0% / 0% | 31,06 / 30,98 | 41/204 dan 32/128 ms | Lulus 120 s. |
| R3 C automatic | 2/2 | 0,036% / 0,003% | 184,30 / 184,70 | 140/334 dan 170/580 ms | Lulus pada dua backend sepanjang arm. |
| R3 C fixed | 1/2 | 1,54% / 0% | 175,80 / 184,62 | 1.502/1.647 dan 183/390 ms | Seed 131 gagal p95; pair placement fixed terpisah gagal kedua arm. |
| R4 R20 stratified C fixed | 3/3 | 0% / 0% / 0,0026% | 183,80 / 183,88 / 183,50 | 173/398, 160/345, 217/571 ms | Lulus pada selector dan fixture tersebut. |
| R4 R25 A dan C standard | Masing-masing 1/2 per arsitektur | A control 0–5,5%, A escrow 0–5,1%; C control 0–5,1%, escrow 0–4,4% | A sekitar 29–31; C sekitar 173–184 | R25 p95 88–484 ms; p99 ~1,5–2 s | Standard escrow C gagal confirmation pada seed 137. Untuk A dan C, kontrol seed 137 lulus dan escrow seed 131 lulus. |
| R4 R25 C-hot / C-hot-skew / H | 0/2 tiap profil per arsitektur | Hot 20–35%; H >50% | Hot escrow uniform 59,67–65,98 dibanding kontrol 45,70–59,85 | Hot uniform escrow p95 2.152–2.604 ms | Throughput saat overload tidak memenuhi reliability dan confirmation. |

R3 fixed dan automatic menggunakan kebijakan yang berbeda, dengan dua backend observed pada automatic. Hasil control C R20 berlaku untuk 120 s pada Windows dan selector stratified. R25 60 s private, setup/dataset matched control/escrow dan gate tambahan. R25 tidak mereplikasi envelope R20. Pada tier 10 VU, seed tetap menentukan urutan draw, sedangkan latensi menentukan panjang prefix yang sempat dieksekusi. Stratifikasi membatasi deviasi pilihan tanpa mengubah mix R3 historis. [R11](../Revisi_P3_R3_2026_11-22%20-%201/R11.md) · [R20](../Revisi_P3_R4_2026_11-22/R20.md) · [Pasangan R25](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R25-verified-comparisons.json)

### Diagnosis bottleneck dan scaling

- **Transport.** R20 strict H Windows menghasilkan 102.163 request, 64.113 status 0 refusal, 4.784 HTTP 200, 14.826 HTTP 201 dan 18.440 HTTP 503. Private mengirim 43.102 request dan semuanya mencapai Nginx. Error 81,604% turun ke 44,463%. Checkout 503 18.016/18.720 sama dengan jumlah pool timeout masing-masing. Login 503 424/0. Tidak ada 502/504 pada pasangan ini. Refusal Windows bukan proksi error PostgreSQL. [R20 placement](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R20-H-placement.json)
- **Writer.** H private masih p95 1.569 ms dan maksimal sekitar 496 waiter; C R20 sekitar 11–12 writer clients pada 100 slot PostgreSQL. Writer pool lima per backend, acquisition timeout 1,5 s, hot SKU lock dan transaksi yang menahan koneksi membatasi throughput. Memperbesar pool 5→10 pada R3 memperburuk p95 1.104→1.581 ms dan terdapat 153 acquisition timeouts lintas checkout/login. Guarded SQL mengurangi satu perintah dan memperbaiki p95 pada 500 VU, tetapi dua 1.000-VU arm kandidat gagal confirmation/p95. [R13](../Revisi_P3_R3_2026_11-22%20-%201/R13.md) · [R21](../Revisi_P3_R4_2026_11-22/R21.md)
- **Aplikasi.** CPU-only R26: 382 request sukses dalam pressure 75 s, scale-out setelah 33,877 s sustained, scale-in setelah 183,684 s interval rendah. Freeze topology/DR menahan perubahan. Pada hot C 1.000 VU, fixed2 memberi 153,83/154,75 order/s, fixed3 144,58/150,12, auto 150,50/149,25. p95 seluruhnya 1.381–1.558 ms. Fixed3 menurunkan waiting per backend, menaikkan lock observations DB menjadi 132–134, dan mengurangi throughput. Auto membuat nol permintaan scale. CPU di bawah ambang. [R26 raw](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R26-scaling.json)
- **Adopsi optimasi.** Pertahankan P3 harness, telemetry, guard dan replika baca terpilih. Jangan menerapkan inline receipt, pool 10, guarded SQL, queue atau sharding sebagai default berdasarkan hasil ini. Observasi tunggal read-fan-out mengukur biaya WAL, dengan p95 katalog dan write rate tetap. Distribusi beban baca tidak menyelesaikan lock writer. [R3 decision](../Revisi_P3_R3_2026_11-22%20-%201/ADOPTION_DECISION.md) · [R4 decision](../Revisi_P3_R4_2026_11-22/R4_ADOPTION_DECISION.md)

## R4 — buyer affinity dan inventory escrow

| Gate | Verifikasi dari kode dan bukti | Hasil / batas |
|---|---|---|
| Ownership | Registry memetakan `(buyer × 37) mod 4096` ke owner, epoch dan incarnation. Checkout lock fences lokal dengan FOR SHARE. Route dan receipt diverifikasi terhadap buyer. UUID global di-bind ke buyer pada registry. | 2 backend memberi 1 create dan 11 replay ekuivalen. Owner stale/epoch lama ditolak. Bucket 136 berpindah dengan receipt dan kuota terjaga. Registry tetap dependency shared. |
| Escrow dan checkout | Masing-masing writer punya hak SKU disjoint. Cart stok, kuota dan order/line komit lokal pada buyer writer, menggunakan harga/pembeli/alamat authoritative. Catalog agregat bukan otorisasi hak. | Race 500 attempt menghasilkan 50 commit, 450 SOLD_OUT; 17/33 order pada A/B. Quota race 1 commit/23 USER_LIMIT. SKU di owner bisa habis saat owner lain masih punya stok. Multi-item second-line sold-out rollback. |
| Transfer | UUID fixed mengikat donor/recipient/quantity/incarnation. Debit dan outbound atomik, credit idempoten, complete setelah bukti durable. Persamaan `supply = spendable + sold + in-flight`. | Empat unit in-flight setelah crash donor. Replay memindahkan hak tepat sekali setelah debit/credit, termasuk outage donor/recipient. Audit akhir R24 60 order/63 line tanpa violation. |
| Writer join/move/retire | Writer C siap 6,977 s dengan route lama tetap, 10 bucket baru commit. Bucket 136 B→C 5,251 s dan fence menolak checkout sementara. Retirement menolak route, transfer atau right yang masih aktif. | Setelah pindah receipt dan hak dari C, stop 2,021 s, 72 order/75 line dan 8 transfer konsisten. Controlled resharding, bukan elastisitas write otomatis. |
| Fencing dan restore | Witness menyegel metadata, epoch, receipt dan pending transfer. Per-writer system ID, base + WAL checksum, fresh volume; old incarnation fenced. | A 29,458 s dan B 9,929 s restore step. Witness A ditolak untuk B. Audit B akhir 74 order/77 line dengan violation 0. Dua percobaan awal R24 gagal pada client pool error/restart dan mismatch WAL sender. Registry/peer loss, unsent WAL dan host hilang belum terbukti. |
| Matched adoption | Dua DB topology berbagi image, data, load fixture dan total DB memory. R25 membutuhkan technical <5%, p95 ≤1 s, ≥95% confirmation, work/active census dan audit; perlu gain ≥10% throughput atau ≥20% p95 yang repeatable untuk memicu seed ketiga. | 14/30 memenuhi gate pada masing-masing. Uniform hot 1.000 memberi gain saat saturation, escrow errors 28,12–33,63%, confirmation 40,8–45,2%. Skew 80:20 membebani writer A dengan antrean lebih panjang. Tidak ada gain qualifying untuk seed ketiga. Single-primary tetap default. |

[Kode routing](../../backend/src/api/buyer-escrow.js) · [Transfer](../../backend/src/api/buyer-escrow-transfers.js) · [Migrasi](../../backend/src/api/buyer-escrow-migration.js) · [Audit](../../backend/src/api/buyer-escrow-audit.js) · [Witness](../../backend/src/api/buyer-escrow-recovery.js) · [Bukti R24](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R24-verified.json) · [Bukti R26](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R26-stateful-scaling.json) · [Bukti restore B](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R27-candidate-b-pitr.json)

## Lampiran per arm R2–R4

Link pertama per arm menuju ringkasan k6. Arsip mentah, provenance, tanggal, SQL audit, membership, backend logs dan sampel ada di direktori yang sama jika dikoleksi. “Auto” berarti controller aktif. “B” adalah maksimum observed jika tersedia, dan konfigurasi awal jika collector lama hanya merekam provenance. K/C = pilihan katalog/checkout pada paced, atau request katalog/attempt checkout pada H jika dialamatkan oleh kolektor. Read% adalah parameter katalog. Distribusi status mencakup warmup dan grace yang ada di raw; status 0 berarti transport. Kolom 201/DB membandingkan satu count mentah atau counter yang tersedia dengan order audit. 503 adalah count yang tersedia dari collector; “pool” adalah jumlah `pool_wait_timeout` pada diagnosa yang dikumpulkan. Tanda — berarti nilai absen. Gate label diambil dari compiled atau verified gate R25, sehingga DIAGNOSTIC dan SCREEN bukan acceptance. Nilai angka memakai titik desimal pada lampiran.

### R2 termasuk diagnosis R1

| Arm k6 | VU / s / seed | Read% / K:C | Placement / mode / B | Tech all / event | Status HTTP semua request | Confirmed/s | p95 / p99 ms | 503 / pool | 201 / DB / invariant | Gate gagal atau label |
|---|---|---|---|---|---|---:|---|---|---|---|
| [F-browsing-1000-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-browsing-1000-131/summary.json) | 1000 / 60 / 131 | 90 / 16618:1850 | — / fixed/diag / 2 | 3.8429% / 4.1727% | 200=17705 201=1762 502=778 | 29.32 | 350.2 / 2433.6 | 0 / — | 1762 / 1762 / 0 | PASS |
| [F-browsing-1000-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-browsing-1000-137/summary.json) | 1000 / 60 / 137 | 90 / 16586:1846 | — / fixed/diag / 2 | 0% / 0% | 200=18363 201=1846 | 30.62 | 392.75 / 2139.5 | 0 / — | 1846 / 1846 / 0 | PASS |
| [F-checkout-heavy-1000-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-checkout-heavy-1000-131/summary.json) | 1000 / 60 / 131 | 10 / 1440:12508 | — / fixed/diag / 2 | 5.4949% / 6.1158% | 200=3240 201=11654 503=866 | 190.85 | 1586 / 2710.18 | 866 / — | 11654 / 11654 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [F-checkout-heavy-1000-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-checkout-heavy-1000-137/summary.json) | 1000 / 60 / 137 | 10 / 1362:11884 | — / fixed/diag / 2 | 13.4814% / 15.0816% | 200=3162 201=9885 503=2033 | 160.27 | 1642 / 2960.85 | 2033 / — | 9885 / 9885 / 0 | FAIL · error, throughput, eventError, latency, capacity, confirmationRatio |
| [F-hot-1000-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-hot-1000-131/summary.json) | 1000 / 60 / 131 | 70 / 11433:4893 | — / fixed/diag / 2 | 0.3972% / 0.4356% | 200=13232 201=4825 503=72 | 79.68 | 1594.8 / 3012.08 | 72 / — | 4825 / 4825 / 0 | FAIL · latency |
| [F-hot-1000-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-hot-1000-137/summary.json) | 1000 / 60 / 137 | 70 / 10690:4571 | — / fixed/diag / 2 | 1.9568% / 2.1592% | 200=12489 201=4246 502=1 503=333 | 70.05 | 1816 / 3021.9 | 333 / — | 4246 / 4246 / 0 | FAIL · latency, confirmationRatio |
| [F-mixed-10-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-10-131/summary.json) | 10 / 60 / 131 | 70 / 126:58 | — / fixed/diag / 2 | 0% / 0% | 200=144 201=58 | 0.97 | 24.3 / 36.31 | 0 / — | 58 / 58 / 0 | PASS |
| [F-mixed-100-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-100-131/summary.json) | 100 / 60 / 131 | 70 / 1319:542 | — / fixed/diag / 2 | 0% / 0% | 200=1499 201=542 | 9.03 | 25 / 857.15 | 0 / — | 542 / 542 / 0 | PASS |
| [F-mixed-100-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-100-137/summary.json) | 100 / 60 / 137 | 70 / 1320:539 | — / fixed/diag / 2 | 0% / 0% | 200=1500 201=539 | 8.98 | 23.2 / 1245.52 | 0 / — | 539 / 539 / 0 | PASS |
| [F-mixed-1000-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-1000-131/summary.json) | 1000 / 60 / 131 | 70 / 12802:5501 | — / fixed/diag / 2 | 0% / 0% | 200=14601 201=5501 | 91.68 | 649 / 1623 | 0 / — | 5501 / 5501 / 0 | PASS |
| [F-mixed-1000-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-1000-137/summary.json) | 1000 / 60 / 137 | 70 / 12775:5480 | — / fixed/diag / 2 | 0% / 0% | 200=14574 201=5480 | 91.32 | 615.05 / 1798.4 | 0 / — | 5480 / 5480 / 0 | PASS |
| [F-mixed-250-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-250-131/summary.json) | 250 / 60 / 131 | 70 / 3260:1408 | — / fixed/diag / 2 | 0% / 0% | 200=3710 201=1408 | 23.47 | 50 / 612.96 | 0 / — | 1408 / 1408 / 0 | PASS |
| [F-mixed-250-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-250-137/summary.json) | 250 / 60 / 137 | 70 / 3256:1409 | — / fixed/diag / 2 | 0% / 0% | 200=3706 201=1409 | 23.47 | 75 / 1472.6 | 0 / — | 1409 / 1409 / 0 | PASS |
| [F-mixed-500-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-500-131/summary.json) | 500 / 60 / 131 | 70 / 6482:2819 | — / fixed/diag / 2 | 0% / 0% | 200=7381 201=2819 | 46.98 | 125.1 / 1686.12 | 0 / — | 2819 / 2819 / 0 | PASS |
| [F-mixed-500-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-500-137/summary.json) | 500 / 60 / 137 | 70 / 6479:2807 | — / fixed/diag / 2 | 0% / 0% | 200=7378 201=2807 | 46.78 | 120.7 / 1855.76 | 0 / — | 2807 / 2807 / 0 | PASS |
| [F-mixed-750-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-750-131/summary.json) | 750 / 60 / 131 | 70 / 9681:4175 | — / fixed/diag / 2 | 0% / 0% | 200=11031 201=4175 | 69.53 | 340 / 1527.74 | 0 / — | 4175 / 4175 / 0 | PASS |
| [F-mixed-750-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-mixed-750-137/summary.json) | 750 / 60 / 137 | 70 / 9685:4185 | — / fixed/diag / 2 | 0% / 0% | 200=11035 201=4185 | 69.7 | 359 / 1485.92 | 0 / — | 4185 / 4185 / 0 | PASS |
| [F-short-smoke](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/F-short-smoke/summary.json) | 10 / 15 / 131 | 70 / 35:15 | — / fixed/diag / 2 | 0% / 0% | 200=53 201=15 | 1 | 29.1 / 33.02 | 0 / — | 15 / 15 / 0 | SMOKE PASS |
| [H-10-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-10-131/summary.json) | 10 / 60 / 131 | 10 / 1094:0 | — / fixed/diag / 2 | 0% / — | — | 166.35 | 113.05 / 176.52 | 0 / — | — / 9987 / 0 | PASS |
| [H-10-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-10-137/summary.json) | 10 / 60 / 137 | 10 / 1183:0 | — / fixed/diag / 2 | 0% / — | — | 176.44 | 131.62 / 192.05 | 0 / — | — / 10621 / 0 | PASS |
| [H-100-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-100-131/summary.json) | 100 / 60 / 131 | 10 / 1204:0 | — / fixed/diag / 2 | 0% / — | — | 170.47 | 878.22 / 1084.52 | 0 / — | — / 10321 / 0 | PASS |
| [H-100-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-100-137/summary.json) | 100 / 60 / 137 | 10 / 1429:0 | — / fixed/diag / 2 | 0% / — | — | 207.43 | 794.44 / 1207.08 | 0 / — | — / 12520 / 0 | PASS |
| [H-1000-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-1000-131/summary.json) | 1000 / 60 / 131 | 10 / 7552:0 | — / fixed/diag / 2 | 85.467% / — | — | 119.88 | 1683.54 / 1880.56 | 21299 / — | — / 7378 / 0 | FAIL · error, throughput |
| [H-1000-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-1000-137/summary.json) | 1000 / 60 / 137 | 10 / 22623:0 | — / fixed/diag / 2 | 96.8806% / — | — | 87.52 | 1728.43 / 1908.88 | 8423 / — | — / 5469 / 0 | FAIL · error, throughput |
| [H-250-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-250-131/summary.json) | 250 / 60 / 131 | 10 / 2019:0 | — / fixed/diag / 2 | 0% / — | — | 287.42 | 1142.76 / 1334.4 | 0 / — | — / 17470 / 0 | PASS |
| [H-250-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-250-137/summary.json) | 250 / 60 / 137 | 10 / 1974:0 | — / fixed/diag / 2 | 1.1249% / — | — | 277.85 | 1470.55 / 1533.22 | 120 / — | — / 16932 / 0 | PASS |
| [H-500-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-500-131/summary.json) | 500 / 60 / 131 | 10 / 3086:0 | — / fixed/diag / 2 | 64.5395% / — | — | 138.57 | 1664.53 / 1851.27 | 8908 / — | — / 8527 / 0 | FAIL · error |
| [H-500-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-500-137/summary.json) | 500 / 60 / 137 | 10 / 3753:0 | — / fixed/diag / 2 | 67.3659% / — | — | 160.06 | 1605.65 / 1894.61 | 8184 / — | — / 9851 / 0 | FAIL · error |
| [H-750-131](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-750-131/summary.json) | 750 / 60 / 131 | 10 / 4264:0 | — / fixed/diag / 2 | 75.0942% / — | — | 122.96 | 1682.41 / 1846.77 | 16486 / — | — / 7572 / 0 | FAIL · error |
| [H-750-137](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/H-750-137/summary.json) | 750 / 60 / 137 | 10 / 6698:0 | — / fixed/diag / 2 | 85.7975% / — | — | 109.33 | 1680.11 / 1935.02 | 16679 / — | — / 6727 / 0 | FAIL · error |
| [catalog-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/catalog-500/summary.json) | 500 / 15 / 131 | 100 / —:0 | — / fixed/diag / 2 | 7.6088% / — | — | — | 0 / — | 0 / — | — / 0 / 0 | DIAGNOSTIC · error |
| [checkout-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/checkout-500/summary.json) | 500 / 15 / 131 | 0 / —:0 | — / fixed/diag / 2 | 60.7159% / — | — | 333.69 | 1529 / — | 494 / — | 5448 / 5448 / 0 | DIAGNOSTIC · error |
| [correlated-host-1000](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/correlated-host-1000/summary.json) | 1000 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 77.3233% / — | 0=18212 200=1947 201=4495 503=3754 | 271.94 | 1568 / — | 3754 / — | 4495 / 4495 / 0 | DIAGNOSTIC · error |
| [diagnostic-1000](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/diagnostic-1000/summary.json) | 1000 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 86.0524% / — | — | 181.44 | 1609 / — | 5144 / — | 3039 / 3039 / 0 | DIAGNOSTIC · error |
| [direct-two-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/direct-two-500/summary.json) | 500 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 5.4621% / — | — | 339.87 | 1532 / — | 383 / — | 5468 / 5468 / 0 | DIAGNOSTIC · error |
| [distributed-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/distributed-500/summary.json) | 500 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 65.116% / — | — | 311.47 | 1527 / — | 326 / — | 5031 / 5031 / 0 | DIAGNOSTIC · error |
| [hot-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/hot-500/summary.json) | 500 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 69.3145% / — | — | 151.99 | 1588 / — | 2200 / — | 2516 / 2516 / 0 | DIAGNOSTIC · error |
| [ingress-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/ingress-500/summary.json) | 500 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 46.125% / — | — | 339.33 | 1493 / — | 15 / — | 5494 / 5494 / 0 | DIAGNOSTIC · error |
| [inline-screen-100-control](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/inline-screen-100-control/summary.json) | 100 / 15 / 131 | 10 / 629:0 | — / fixed/diag / 2 | 0% / — | — | 360.93 | 389.41 / 514.6 | 0 / — | — / 5499 / 0 | SCREEN |
| [inline-screen-100-inline](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/inline-screen-100-inline/summary.json) | 100 / 15 / 131 | 10 / 682:0 | — / fixed/diag / 2 | 0% / — | — | 386.21 | 380.74 / 430.16 | 0 / — | — / 5886 / 0 | SCREEN |
| [inline-screen-250-control](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/inline-screen-250-control/summary.json) | 250 / 15 / 131 | 10 / 625:0 | — / fixed/diag / 2 | 0% / — | — | 352.22 | 840.44 / 914.22 | 0 / — | — / 5477 / 0 | SCREEN |
| [inline-screen-250-inline](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/inline-screen-250-inline/summary.json) | 250 / 15 / 131 | 10 / 677:0 | — / fixed/diag / 2 | 0% / — | — | 380.12 | 792.06 / 885.44 | 0 / — | — / 5917 / 0 | SCREEN |
| [inline-screen-500-control](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/inline-screen-500-control/summary.json) | 500 / 15 / 131 | 10 / 2149:0 | — / fixed/diag / 2 | 72.6521% / — | — | 317.93 | 1506.99 / 1539.86 | 41 / — | — / 5140 / 0 | SCREEN · error |
| [inline-screen-500-inline](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/inline-screen-500-inline/summary.json) | 500 / 15 / 131 | 10 / 1641:0 | — / fixed/diag / 2 | 60.8569% / — | — | 342 | 1511.92 / 1544.88 | 59 / — | — / 5512 / 0 | SCREEN · error |
| [login-only-100-per-second](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/login-only-100-per-second/summary.json) | 100 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 0% / — | — | — | 0 / — | 0 / — | — / 0 / 0 | DIAGNOSTIC |
| [login-only-500-per-second](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/login-only-500-per-second/summary.json) | 250 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 0% / — | — | — | 0 / — | 0 / — | — / 0 / 0 | DIAGNOSTIC |
| [network-1000](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/network-1000/summary.json) | 1000 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 45.7271% / — | 200=2081 201=4219 503=5308 | 254.92 | 1569 / — | 5308 / — | 4219 / 4219 / 0 | DIAGNOSTIC · error |
| [paced-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/paced-500/summary.json) | 500 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 23.1624% / — | — | 341.91 | 415 / — | 0 / — | 5521 / 5521 / 0 | DIAGNOSTIC · error |
| [passive-control-1000](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/passive-control-1000/summary.json) | 1000 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 86.2253% / — | — | 250.01 | 1585.15 / — | 3445 / — | 4135 / 4135 / 0 | DIAGNOSTIC · error |
| [passive-control-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/passive-control-500/summary.json) | 500 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 56.3158% / — | — | 278.38 | 1556 / — | 612 / — | 4488 / 4488 / 0 | DIAGNOSTIC · error |
| [passive-off-1000](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/passive-off-1000/summary.json) | 1000 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 85.9353% / — | — | 265.24 | 1564 / — | 3171 / — | 4374 / 4374 / 0 | DIAGNOSTIC · error |
| [passive-off-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/passive-off-500/summary.json) | 500 / 15 / 131 | 10 / —:0 | — / fixed/diag / 2 | 66.1343% / — | — | 329.28 | 1509 / — | 28 / — | 5335 / 5335 / 0 | DIAGNOSTIC · error |
| [preauthenticated-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/preauthenticated-500/summary.json) | 500 / 15 / 131 | 0 / —:0 | — / fixed/diag / 2 | 0.5851% / — | — | 253.13 | 1504 / — | 39 / — | 6126 / 6126 / 0 | DIAGNOSTIC |
| [short-H-100](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/short-H-100/summary.json) | 100 / 10 / 131 | 10 / 450:0 | — / fixed/diag / 2 | 0% / — | — | 381.32 | 343.1 / 369.06 | 0 / — | — / 3901 / 0 | DIAGNOSTIC · activeWork |
| [short-H-250](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/short-H-250/summary.json) | 250 / 10 / 131 | 10 / 486:0 | — / fixed/diag / 2 | 12.8093% / — | — | 356.3 | 825.03 / 866.62 | 0 / — | — / 3777 / 0 | DIAGNOSTIC · error, activeWork |
| [short-H-500](../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/short-H-500/summary.json) | 500 / 10 / 131 | 10 / 1465:0 | — / fixed/diag / 2 | 70.6668% / — | — | 334.56 | 1505.81 / 1543.09 | 51 / — | — / 3800 / 0 | DIAGNOSTIC · error, activeWork |

### R3

| Arm k6 | VU / s / seed | Read% / K:C | Placement / mode / B | Tech all / event | Status HTTP semua request | Confirmed/s | p95 / p99 ms | 503 / pool | 201 / DB / invariant | Gate gagal atau label |
|---|---|---|---|---|---|---:|---|---|---|---|
| [H-strict-regression-1000](../../results/p3/p3-1000vu-r3-20261122/trials/H-strict-regression-1000/summary.json) | 1000 / 60 / 131 | 10 / 5505:0 | host / fixed/diag / 2 | 88.5032% / — | 0=27323 200=3660 201=3562 503=20582 | 57.82 | 2137.83 / 2731.25 | 19034 / 19034 | 3562 / 3562 / 0 | FAIL · error, throughput |
| [R10-F-opening-rush-smoke](../../results/p3/p3-1000vu-r3-20261122/trials/R10-F-opening-rush-smoke/summary.json) | 10 / 120 / 131 | 40 / 140:227 | host / fixed/diag / 2 | 0% / 0% | 200=158 201=227 | 1.89 | 48.1 / 126.66 | 0 / — | 227 / 227 / 0 | SMOKE PASS |
| [R11-F-browsing-10-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-browsing-10-131/summary.json) | 10 / 120 / 131 | 90 / 328:41 | host / fixed/diag / 2 | 0% / 0% | 200=346 201=41 | 0.34 | 22 / 22.6 | 0 / — | 41 / 41 / 0 | PASS |
| [R11-F-browsing-10-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-browsing-10-137/summary.json) | 10 / 120 / 137 | 90 / 336:37 | host / fixed/diag / 2 | 0% / 0% | 200=354 201=37 | 0.31 | 29.2 / 31.28 | 0 / — | 37 / 37 / 0 | PASS |
| [R11-F-browsing-100-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-browsing-100-131/summary.json) | 100 / 120 / 131 | 90 / 3312:395 | host / fixed/diag / 2 | 0% / 0% | 200=3492 201=395 | 3.29 | 47.6 / 174.98 | 0 / — | 395 / 395 / 0 | PASS |
| [R11-F-browsing-100-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-browsing-100-137/summary.json) | 100 / 120 / 137 | 90 / 3325:386 | host / fixed/diag / 2 | 0% / 0% | 200=3505 201=386 | 3.22 | 26.75 / 266.75 | 0 / — | 386 / 386 / 0 | PASS |
| [R11-F-browsing-1000-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-browsing-1000-131/summary.json) | 1000 / 120 / 131 | 90 / 33359:3729 | host / fixed/diag / 2 | 0% / 0% | 200=35155 201=3729 | 31.06 | 40.6 / 203.6 | 0 / — | 3729 / 3729 / 0 | PASS |
| [R11-F-browsing-1000-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-browsing-1000-137/summary.json) | 1000 / 120 / 137 | 90 / 33389:3719 | host / fixed/diag / 2 | 0% / 0% | 200=35185 201=3719 | 30.98 | 32 / 128 | 0 / — | 3719 / 3719 / 0 | PASS |
| [R11-F-browsing-500-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-browsing-500-131/summary.json) | 500 / 120 / 131 | 90 / 16681:1884 | host / fixed/diag / 2 | 0% / 0% | 200=17577 201=1884 | 15.7 | 26 / 66.68 | 0 / — | 1884 / 1884 / 0 | PASS |
| [R11-F-browsing-500-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-browsing-500-137/summary.json) | 500 / 120 / 137 | 90 / 16694:1874 | host / fixed/diag / 2 | 0% / 0% | 200=17590 201=1874 | 15.62 | 26 / 59.54 | 0 / — | 1874 / 1874 / 0 | PASS |
| [R11-F-opening-rush-auto-10-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-auto-10-131/summary.json) | 10 / 120 / 131 | 40 / 141:227 | host / auto / 2 | 0% / 0% | 200=159 201=227 | 1.89 | 44.1 / 63.22 | 0 / — | 227 / 227 / 0 | PASS |
| [R11-F-opening-rush-auto-10-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-auto-10-137/summary.json) | 10 / 120 / 137 | 40 / 136:234 | host / auto / 2 | 0% / 0% | 200=154 201=234 | 1.95 | 45.05 / 204.71 | 0 / — | 234 / 234 / 0 | FAIL · mix |
| [R11-F-opening-rush-auto-100-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-auto-100-131/summary.json) | 100 / 120 / 131 | 40 / 1460:2237 | host / auto / 2 | 0% / 0% | 200=1640 201=2237 | 18.63 | 23 / 37.64 | 0 / — | 2237 / 2237 / 0 | PASS |
| [R11-F-opening-rush-auto-100-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-auto-100-137/summary.json) | 100 / 120 / 137 | 40 / 1462:2236 | host / auto / 2 | 0% / 0% | 200=1642 201=2236 | 18.63 | 23 / 43.6 | 0 / — | 2236 / 2236 / 0 | PASS |
| [R11-F-opening-rush-auto-1000-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-auto-1000-131/summary.json) | 1000 / 120 / 131 | 40 / 14654:22178 | host / auto / 2 | 0.0362% / 0.0378% | 200=16454 201=22164 503=14 | 184.3 | 140 / 334.46 | 14 / 14 | 22164 / 22164 / 0 | PASS |
| [R11-F-opening-rush-auto-1000-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-auto-1000-137/summary.json) | 1000 / 120 / 137 | 40 / 14638:22166 | host / auto / 2 | 0.0026% / 0.0027% | 200=16438 201=22165 502=1 | 184.7 | 170 / 580.35 | 0 / — | 22165 / 22165 / 0 | PASS |
| [R11-F-opening-rush-auto-500-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-auto-500-131/summary.json) | 500 / 120 / 131 | 40 / 7335:11138 | host / auto / 2 | 0% / 0% | 200=8235 201=11138 | 92.82 | 33 / 178.89 | 0 / — | 11138 / 11138 / 0 | PASS |
| [R11-F-opening-rush-auto-500-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-auto-500-137/summary.json) | 500 / 120 / 137 | 40 / 7347:11130 | host / auto / 2 | 0% / 0% | 200=8247 201=11130 | 92.73 | 31 / 134.71 | 0 / — | 11130 / 11130 / 0 | PASS |
| [R11-F-opening-rush-fixed-10-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-fixed-10-131/summary.json) | 10 / 120 / 131 | 40 / 141:227 | host / fixed/diag / 2 | 0% / 0% | 200=159 201=227 | 1.89 | 44 / 79.76 | 0 / — | 227 / 227 / 0 | PASS |
| [R11-F-opening-rush-fixed-10-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-fixed-10-137/summary.json) | 10 / 120 / 137 | 40 / 136:234 | host / fixed/diag / 2 | 0% / 0% | 200=154 201=234 | 1.95 | 45.35 / 73.04 | 0 / — | 234 / 234 / 0 | FAIL · mix |
| [R11-F-opening-rush-fixed-100-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-fixed-100-131/summary.json) | 100 / 120 / 131 | 40 / 1459:2236 | host / fixed/diag / 2 | 0% / 0% | 200=1639 201=2236 | 18.63 | 35 / 79.3 | 0 / — | 2236 / 2236 / 0 | PASS |
| [R11-F-opening-rush-fixed-100-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-fixed-100-137/summary.json) | 100 / 120 / 137 | 40 / 1462:2236 | host / fixed/diag / 2 | 0% / 0% | 200=1642 201=2236 | 18.63 | 28 / 40 | 0 / — | 2236 / 2236 / 0 | PASS |
| [R11-F-opening-rush-fixed-1000-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-fixed-1000-131/summary.json) | 1000 / 120 / 131 | 40 / 14319:21683 | host / fixed/diag / 2 | 1.5422% / 1.6104% | 200=16119 201=21100 503=583 | 175.8 | 1502 / 1647.18 | 583 / 583 | 21100 / 21100 / 0 | FAIL · latency |
| [R11-F-opening-rush-fixed-1000-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-fixed-1000-137/summary.json) | 1000 / 120 / 137 | 40 / 14629:22155 | host / fixed/diag / 2 | 0% / 0% | 200=16429 201=22155 | 184.62 | 183 / 389.92 | 0 / — | 22155 / 22155 / 0 | PASS |
| [R11-F-opening-rush-fixed-500-131](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-fixed-500-131/summary.json) | 500 / 120 / 131 | 40 / 7202:10932 | host / fixed/diag / 2 | 0.1103% / 0.1152% | 200=8102 201=10911 503=21 | 90.92 | 1018 / 1614.69 | 21 / 21 | 10911 / 10911 / 0 | FAIL · latency |
| [R11-F-opening-rush-fixed-500-137](../../results/p3/p3-1000vu-r3-20261122/trials/R11-F-opening-rush-fixed-500-137/summary.json) | 500 / 120 / 137 | 40 / 7348:11128 | host / fixed/diag / 2 | 0% / 0% | 200=8248 201=11128 | 92.72 | 35 / 144.73 | 0 / — | 11128 / 11128 / 0 | PASS |
| [R12-C-writer-1000](../../results/p3/p3-1000vu-r3-20261122/trials/R12-C-writer-1000/summary.json) | 1000 / 60 / 131 | 40 / 7093:10835 | host / fixed/diag / 2 | 0% / 0% | 200=8893 201=10835 | 180.47 | 713.6 / 1223.62 | 0 / — | 10835 / 10835 / 0 | PASS |
| [R12-C-writer-500](../../results/p3/p3-1000vu-r3-20261122/trials/R12-C-writer-500/summary.json) | 500 / 60 / 131 | 40 / 3633:5593 | host / fixed/diag / 2 | 0.0099% / 0.0107% | 200=4533 201=5592 502=1 | 93.08 | 188.4 / 1104.72 | 0 / — | 5592 / 5592 / 0 | PASS |
| [R12-C-writer-hot-private-1000](../../results/p3/p3-1000vu-r3-20261122/trials/R12-C-writer-hot-private-1000/summary.json) | 1000 / 60 / 131 | 40 / 5784:8894 | private / fixed/diag / 2 | 1.9893% / 2.2031% | 200=7584 201=8576 503=328 | 139.22 | 1579 / 3332.28 | 328 / 318 | 8576 / 8576 / 0 | FAIL · latency, confirmationRatio |
| [R13-pool-10-100](../../results/p3/p3-1000vu-r3-20261122/trials/R13-pool-10-100/summary.json) | 100 / 45 / 131 | 40 / 540:854 | host / fixed/diag / 2 | 0% / 0% | 200=720 201=854 | 18.98 | 35.35 / 1586.7 | 0 / — | 854 / 854 / 0 | DIAGNOSTIC |
| [R13-pool-10-1000](../../results/p3/p3-1000vu-r3-20261122/trials/R13-pool-10-1000/summary.json) | 1000 / 45 / 131 | 40 / 4967:7614 | host / fixed/diag / 2 | 1.0637% / 1.1968% | 200=6767 201=7464 503=153 | 165.07 | 1581 / 3380.48 | 153 / 150 | 7464 / 7464 / 0 | DIAGNOSTIC · latency |
| [R13-pool-10-500](../../results/p3/p3-1000vu-r3-20261122/trials/R13-pool-10-500/summary.json) | 500 / 45 / 131 | 40 / 2734:4211 | host / fixed/diag / 2 | 0% / 0% | 200=3634 201=4211 | 93.58 | 167.5 / 2469.7 | 0 / — | 4211 / 4211 / 0 | DIAGNOSTIC |
| [R13-pool-5-100](../../results/p3/p3-1000vu-r3-20261122/trials/R13-pool-5-100/summary.json) | 100 / 45 / 131 | 40 / 541:854 | host / fixed/diag / 2 | 0% / 0% | 200=721 201=854 | 18.98 | 35 / 1580.76 | 0 / — | 854 / 854 / 0 | DIAGNOSTIC |
| [R13-pool-5-1000](../../results/p3/p3-1000vu-r3-20261122/trials/R13-pool-5-1000/summary.json) | 1000 / 45 / 131 | 40 / 5083:7816 | host / fixed/diag / 2 | 0% / 0% | 200=6883 201=7816 | 173.31 | 1104.25 / 2976.85 | 0 / — | 7816 / 7816 / 0 | DIAGNOSTIC · latency |
| [R13-pool-5-500](../../results/p3/p3-1000vu-r3-20261122/trials/R13-pool-5-500/summary.json) | 500 / 45 / 131 | 40 / 2729:4206 | host / fixed/diag / 2 | 0% / 0% | 200=3629 201=4206 | 93.47 | 248.25 / 2470.15 | 0 / — | 4206 / 4206 / 0 | DIAGNOSTIC |
| [R13-sql-control-100](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-control-100/summary.json) | 100 / 45 / 131 | 40 / 540:854 | host / fixed/diag / 2 | 0% / 0% | 200=720 201=854 | 18.98 | 39 / 1588.12 | 0 / — | 854 / 854 / 0 | DIAGNOSTIC |
| [R13-sql-control-1000](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-control-1000/summary.json) | 1000 / 45 / 131 | 40 / 4817:7386 | host / fixed/diag / 2 | 0.9635% / 1.0877% | 200=6617 201=7259 503=135 | 160.07 | 1518 / 3133.9 | 135 / 127 | 7259 / 7259 / 0 | DIAGNOSTIC · latency |
| [R13-sql-control-500](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-control-500/summary.json) | 500 / 45 / 131 | 40 / 2671:4136 | host / fixed/diag / 2 | 0% / 0% | 200=3571 201=4136 | 91.73 | 1029 / 2504.65 | 0 / — | 4136 / 4136 / 0 | DIAGNOSTIC · latency |
| [R13-sql-guarded-100](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-guarded-100/summary.json) | 100 / 45 / 131 | 40 / 540:854 | host / fixed/diag / 2 | 0% / 0% | 200=720 201=854 | 18.98 | 43 / 1583.59 | 0 / — | 854 / 854 / 0 | DIAGNOSTIC |
| [R13-sql-guarded-1000](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-guarded-1000/summary.json) | 1000 / 45 / 131 | 40 / 5125:7882 | host / fixed/diag / 2 | 0.0068% / 0.0076% | 200=6925 201=7881 502=1 | 175.13 | 1272 / 2555.23 | 0 / — | 7881 / 7881 / 0 | DIAGNOSTIC · latency |
| [R13-sql-guarded-500](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-guarded-500/summary.json) | 500 / 45 / 131 | 40 / 2650:4103 | host / fixed/diag / 2 | 0% / 0% | 200=3550 201=4103 | 91.13 | 808.9 / 2578.08 | 0 / — | 4103 / 4103 / 0 | DIAGNOSTIC |
| [R13-sql-repeat-control-1000-131](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-repeat-control-1000-131/summary.json) | 1000 / 60 / 131 | 40 / 5971:9089 | host / fixed/diag / 2 | 2.2496% / 2.485% | 200=7771 201=8741 503=380 | 142.87 | 1608 / 3051.56 | 380 / 348 | 8741 / 8741 / 0 | FAIL · latency, confirmationRatio |
| [R13-sql-repeat-control-1000-137](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-repeat-control-1000-137/summary.json) | 1000 / 60 / 137 | 40 / 5867:8975 | host / fixed/diag / 2 | 3.8879% / 4.3008% | 200=7667 201=8352 503=648 | 137.32 | 1620 / 3326.52 | 648 / 623 | 8352 / 8352 / 0 | FAIL · latency, confirmationRatio |
| [R13-sql-repeat-control-500-131](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-repeat-control-500-131/summary.json) | 500 / 60 / 131 | 40 / 3530:5435 | host / fixed/diag / 2 | 0% / 0% | 200=4430 201=5435 | 90.43 | 925.3 / 1699.18 | 0 / — | 5435 / 5435 / 0 | PASS |
| [R13-sql-repeat-control-500-137](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-repeat-control-500-137/summary.json) | 500 / 60 / 137 | 40 / 3595:5509 | host / fixed/diag / 2 | 0.01% / 0.0109% | 200=4495 201=5508 502=1 | 91.77 | 654.8 / 1506.76 | 0 / — | 5508 / 5508 / 0 | PASS |
| [R13-sql-repeat-guarded-1000-131](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-repeat-guarded-1000-131/summary.json) | 1000 / 60 / 131 | 40 / 5905:9066 | host / fixed/diag / 2 | 3.7655% / 4.1623% | 200=7705 201=8447 502=1 503=631 | 137.6 | 1666 / 2998.15 | 631 / 618 | 8447 / 8447 / 0 | FAIL · latency, confirmationRatio |
| [R13-sql-repeat-guarded-1000-137](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-repeat-guarded-1000-137/summary.json) | 1000 / 60 / 137 | 40 / 6059:9308 | host / fixed/diag / 2 | 3.1784% / 3.5042% | 200=7859 201=8804 503=547 | 144.05 | 1630 / 3266.26 | 547 / 504 | 8804 / 8804 / 0 | FAIL · latency, confirmationRatio |
| [R13-sql-repeat-guarded-500-131](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-repeat-guarded-500-131/summary.json) | 500 / 60 / 131 | 40 / 3605:5536 | host / fixed/diag / 2 | 0.01% / 0.0108% | 200=4505 201=5535 502=1 | 92.23 | 356 / 1411.7 | 0 / — | 5535 / 5535 / 0 | PASS |
| [R13-sql-repeat-guarded-500-137](../../results/p3/p3-1000vu-r3-20261122/trials/R13-sql-repeat-guarded-500-137/summary.json) | 500 / 60 / 137 | 40 / 3636:5564 | host / fixed/diag / 2 | 0% / 0% | 200=4536 201=5564 | 92.68 | 254 / 1200.77 | 0 / — | 5564 / 5564 / 0 | PASS |
| [R14-C-private](../../results/p3/p3-1000vu-r3-20261122/trials/R14-C-private/summary.json) | 1000 / 120 / 131 | 40 / 11284:17095 | private / fixed/diag / 2 | 9.41% / 9.9364% | 200=13084 201=14276 503=2842 | 117.28 | 1675 / 2223 | 2842 / 2819 | 14276 / 14276 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [R14-C-windows](../../results/p3/p3-1000vu-r3-20261122/trials/R14-C-windows/summary.json) | 1000 / 120 / 131 | 40 / 11382:17293 | host / fixed/diag / 2 | 9.2068% / 9.7164% | 200=13181 201=14520 502=1 503=2808 | 119.31 | 1699.3 / 2356.86 | 2808 / 2754 | 14520 / 14520 / 0 | FAIL · error, eventError, latency, confirmationRatio |

### R4

| Arm k6 | VU / s / seed | Read% / K:C | Placement / mode / B | Tech all / event | Status HTTP semua request | Confirmed/s | p95 / p99 ms | 503 / pool | 201 / DB / invariant | Gate gagal atau label |
|---|---|---|---|---|---|---:|---|---|---|---|
| [R20-C-random-10-131](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-C-random-10-131/summary.json) | 10 / 120 / 131 | 40 / 142:227 | host / fixed/diag / 2 | 0% / 0% | 200=160 201=227 | 1.89 | 29.4 / 57.1 | 0 / — | 227 / 227 / 0 | PASS |
| [R20-C-random-10-137](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-C-random-10-137/summary.json) | 10 / 120 / 137 | 40 / 138:234 | host / fixed/diag / 2 | 0% / 0% | 200=156 201=234 | 1.95 | 24 / 98.29 | 0 / — | 234 / 234 / 0 | PASS |
| [R20-C-stratified-10-131](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-C-stratified-10-131/summary.json) | 10 / 120 / 131 | 40 / 148:220 | host / fixed/diag / 2 | 0% / 0% | 200=166 201=220 | 1.83 | 24.05 / 112.62 | 0 / — | 220 / 220 / 0 | PASS |
| [R20-C-stratified-10-137](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-C-stratified-10-137/summary.json) | 10 / 120 / 137 | 40 / 148:224 | host / fixed/diag / 2 | 0% / 0% | 200=166 201=224 | 1.87 | 27 / 169.03 | 0 / — | 224 / 224 / 0 | PASS |
| [R20-C-stratified-1000-131](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-C-stratified-1000-131/summary.json) | 1000 / 120 / 131 | 40 / 14715:22062 | host / fixed/diag / 2 | 0% / 0% | 200=16515 201=22062 | 183.8 | 173 / 398.39 | 0 / — | 22062 / 22062 / 0 | PASS |
| [R20-C-stratified-1000-137](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-C-stratified-1000-137/summary.json) | 1000 / 120 / 137 | 40 / 14723:22067 | host / fixed/diag / 2 | 0% / 0% | 200=16523 201=22067 | 183.88 | 160 / 345.34 | 0 / — | 22067 / 22067 / 0 | PASS |
| [R20-C-stratified-1000-149](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-C-stratified-1000-149/summary.json) | 1000 / 120 / 149 | 40 / 14703:22023 | host / fixed/diag / 2 | 0.0026% / 0.0027% | 200=16503 201=22022 502=1 | 183.5 | 217 / 570.78 | 0 / — | 22022 / 22022 / 0 | PASS |
| [R20-C-stratified-500-131](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-C-stratified-500-131/summary.json) | 500 / 120 / 131 | 40 / 7384:11075 | host / fixed/diag / 2 | 0% / 0% | 200=8284 201=11075 | 92.28 | 38 / 145.52 | 0 / — | 11075 / 11075 / 0 | PASS |
| [R20-C-stratified-500-137](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-C-stratified-500-137/summary.json) | 500 / 120 / 137 | 40 / 7382:11082 | host / fixed/diag / 2 | 0% / 0% | 200=8282 201=11082 | 92.34 | 35 / 130.57 | 0 / — | 11082 / 11082 / 0 | PASS |
| [R20-C-stratified-500-149](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-C-stratified-500-149/summary.json) | 500 / 120 / 149 | 40 / 7386:11089 | host / fixed/diag / 2 | 0% / 0% | 200=8286 201=11089 | 92.39 | 34 / 163.36 | 0 / — | 11089 / 11089 / 0 | PASS |
| [R20-H-private](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-H-private/summary.json) | 1000 / 60 / 131 | 10 / 4297:0 | private / fixed/diag / 2 | 44.4634% / — | 200=5297 201=19085 503=18720 | 309.96 | 1568.8 / 1631.41 | 18720 / 18720 | 19085 / 19085 / 0 | FAIL · error |
| [R20-H-windows](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R20-H-windows/summary.json) | 1000 / 60 / 131 | 10 / 10201:32842 | host / fixed/diag / 2 | 81.6039% / — | 0=64113 200=4784 201=14826 503=18440 | 240.99 | 1588.2 / 1665.62 | 18016 / 18016 | 14826 / 14826 / 0 | FAIL · error |
| [R21-A-500-readers-1](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R21-A-500-readers-1/summary.json) | 500 / 120 / 131 | 90 / 16706:1856 | host / fixed/diag / 2 | 0% / 0% | 200=17606 201=1856 | 15.47 | 30 / 150.45 | 0 / — | 1856 / 1856 / 0 | PASS |
| [R21-A-500-readers-3](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R21-A-500-readers-3/summary.json) | 500 / 120 / 131 | 90 / 16705:1856 | host / fixed/diag / 2 | 0% / 0% | 200=17605 201=1856 | 15.47 | 31.25 / 117.05 | 0 / — | 1856 / 1856 / 0 | PASS |
| [R25-A-standard-100-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-100-131-control/summary.json) | 100 / 60 / 131 | 90 / 1678:187 | private / control / 2 | 0% / 0% | 200=1858 201=187 | 3.12 | 32.8 / 472.98 | 0 / — | 187 / 187 / 0 | PASS |
| [R25-A-standard-100-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-100-131-escrow/summary.json) | 100 / 60 / 131 | 90 / 1678:187 | private / escrow / 2 | 0% / 0% | 200=1858 201=187 | 3.12 | 48.4 / 440 | 0 / — | 187 / 187 / 0 | PASS |
| [R25-A-standard-100-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-100-137-control/summary.json) | 100 / 60 / 137 | 90 / 1679:186 | private / control / 2 | 0% / 0% | 200=1859 201=186 | 3.1 | 29 / 83.45 | 0 / — | 186 / 186 / 0 | PASS |
| [R25-A-standard-100-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-100-137-escrow/summary.json) | 100 / 60 / 137 | 90 / 1679:186 | private / escrow / 2 | 0% / 0% | 200=1859 201=186 | 3.1 | 45.75 / 276.35 | 0 / — | 186 / 186 / 0 | PASS |
| [R25-A-standard-1000-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-1000-131-control/summary.json) | 1000 / 60 / 131 | 90 / 16795:1871 | private / control / 2 | 5.5124% / 5.9796% | 200=17581 201=1771 502=1129 | 29.52 | 120 / 1961.96 | 0 / — | 1771 / 1771 / 0 | FAIL · error, eventError, confirmationRatio |
| [R25-A-standard-1000-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-1000-131-escrow/summary.json) | 1000 / 60 / 131 | 90 / 16727:1862 | private / escrow / 2 | 0% / 0% | 200=18527 201=1862 | 31.02 | 404.55 / 1964.38 | 0 / — | 1862 / 1862 / 0 | PASS |
| [R25-A-standard-1000-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-1000-137-control/summary.json) | 1000 / 60 / 137 | 90 / 16806:1869 | private / control / 2 | 0% / 0% | 200=18606 201=1869 | 31.15 | 88 / 1720.04 | 0 / — | 1869 / 1869 / 0 | PASS |
| [R25-A-standard-1000-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-1000-137-escrow/summary.json) | 1000 / 60 / 137 | 90 / 16767:1866 | private / escrow / 2 | 5.1387% / 5.5753% | 200=17630 201=1753 502=1050 | 29.2 | 255.75 / 1723.4 | 0 / — | 1753 / 1753 / 0 | FAIL · error, eventError, confirmationRatio |
| [R25-A-standard-500-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-500-131-control/summary.json) | 500 / 60 / 131 | 90 / 8418:935 | private / control / 2 | 0% / 0% | 200=9318 201=935 | 15.58 | 37.3 / 2217.74 | 0 / — | 935 / 935 / 0 | PASS |
| [R25-A-standard-500-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-500-131-escrow/summary.json) | 500 / 60 / 131 | 90 / 8410:935 | private / escrow / 2 | 0% / 0% | 200=9310 201=935 | 15.58 | 125.6 / 2212.06 | 0 / — | 935 / 935 / 0 | PASS |
| [R25-A-standard-500-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-500-137-control/summary.json) | 500 / 60 / 137 | 90 / 8428:936 | private / control / 2 | 0% / 0% | 200=9328 201=936 | 15.6 | 33.25 / 1735.7 | 0 / — | 936 / 936 / 0 | PASS |
| [R25-A-standard-500-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-A-standard-500-137-escrow/summary.json) | 500 / 60 / 137 | 90 / 8409:933 | private / escrow / 2 | 0% / 0% | 200=9309 201=933 | 15.55 | 101.4 / 1770.96 | 0 / — | 933 / 933 / 0 | PASS |
| [R25-C-hot-100-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-100-131-control/summary.json) | 100 / 60 / 131 | 40 / 741:1115 | private / control / 2 | 0% / 0% | 200=921 201=1115 | 18.58 | 30 / 1057.38 | 0 / — | 1115 / 1115 / 0 | PASS |
| [R25-C-hot-100-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-100-131-escrow/summary.json) | 100 / 60 / 131 | 40 / 740:1112 | private / escrow / 2 | 0% / 0% | 200=920 201=1112 | 18.45 | 61.9 / 1079.66 | 0 / — | 1112 / 1112 / 0 | PASS |
| [R25-C-hot-100-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-100-137-control/summary.json) | 100 / 60 / 137 | 40 / 741:1111 | private / control / 2 | 0% / 0% | 200=921 201=1111 | 18.5 | 32 / 405.2 | 0 / — | 1111 / 1111 / 0 | PASS |
| [R25-C-hot-100-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-100-137-escrow/summary.json) | 100 / 60 / 137 | 40 / 740:1110 | private / escrow / 2 | 0% / 0% | 200=920 201=1110 | 18.45 | 48.55 / 410.88 | 0 / — | 1110 / 1110 / 0 | PASS |
| [R25-C-hot-1000-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-1000-131-control/summary.json) | 1000 / 60 / 131 | 40 / 5423:8187 | private / control / 2 | 29.4917% / 32.8957% | 200=7223 201=3679 503=4560 | 59.85 | 1964.7 / 4623.66 | 4560 / 4508 | 3679 / 3679 / 0 | FAIL · error, eventError, latency, capacity, confirmationRatio |
| [R25-C-hot-1000-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-1000-131-escrow/summary.json) | 1000 / 60 / 131 | 40 / 5675:8750 | private / escrow / 2 | 28.1171% / 31.1932% | 200=7475 201=4188 503=4562 | 65.98 | 2151.55 / 4163.93 | 4562 / 4558 | 4188 / 4188 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [R25-C-hot-1000-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-1000-137-control/summary.json) | 1000 / 60 / 137 | 40 / 5325:8056 | private / control / 2 | 34.6628% / 38.7276% | 200=7122 201=2838 503=5284 | 45.7 | 2019.1 / 5345.72 | 5284 / 5192 | 2838 / 2838 / 0 | FAIL · error, eventError, latency, capacity, confirmationRatio |
| [R25-C-hot-1000-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-1000-137-escrow/summary.json) | 1000 / 60 / 137 | 40 / 5712:8774 | private / escrow / 2 | 33.6301% / 37.294% | 200=7180 201=3629 502=959 503=4518 | 59.67 | 2604.35 / 4036.81 | 4518 / 4518 | 3629 / 3629 / 0 | FAIL · error, eventError, latency, confirmationRatio, activeWork |
| [R25-C-hot-500-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-500-131-control/summary.json) | 500 / 60 / 131 | 40 / 3496:5284 | private / control / 2 | 0% / 0% | 200=4396 201=5284 | 87.27 | 938.85 / 1777.61 | 0 / — | 5284 / 5284 / 0 | PASS |
| [R25-C-hot-500-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-500-131-escrow/summary.json) | 500 / 60 / 131 | 40 / 3094:4572 | private / escrow / 2 | 7.4247% / 8.1895% | 200=3994 201=3936 503=636 | 64.08 | 2033.45 / 2995.29 | 636 / 636 | 3936 / 3936 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [R25-C-hot-500-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-500-137-control/summary.json) | 500 / 60 / 137 | 40 / 2826:4232 | private / control / 2 | 9.4498% / 10.5029% | 200=3726 201=3499 503=754 | 57.13 | 1933.35 / 5071.08 | 754 / 733 | 3499 / 3499 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [R25-C-hot-500-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-500-137-escrow/summary.json) | 500 / 60 / 137 | 40 / 2952:4532 | private / escrow / 2 | 11.6889% / 12.9219% | 200=3852 201=3552 503=980 | 57.4 | 2301 / 3415.52 | 980 / 980 | 3552 / 3552 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [R25-C-hot-skew-100-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-100-131-control/summary.json) | 100 / 60 / 131 | 40 / 735:1098 | private / control / 2 | 0% / 0% | 200=915 201=1098 | 18.28 | 250.5 / 1129.99 | 0 / — | 1098 / 1098 / 0 | PASS |
| [R25-C-hot-skew-100-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-100-131-escrow/summary.json) | 100 / 60 / 131 | 40 / 731:1093 | private / escrow / 2 | 0% / 0% | 200=911 201=1093 | 18.18 | 360 / 1595.24 | 0 / — | 1093 / 1093 / 0 | PASS |
| [R25-C-hot-skew-100-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-100-137-control/summary.json) | 100 / 60 / 137 | 40 / 695:1039 | private / control / 2 | 0.7303% / 0.7968% | 200=875 201=1028 503=14 | 17.13 | 1713.2 / 3522.16 | 14 / 11 | 1028 / 1028 / 0 | FAIL · latency |
| [R25-C-hot-skew-100-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-100-137-escrow/summary.json) | 100 / 60 / 137 | 40 / 734:1091 | private / escrow / 2 | 0% / 0% | 200=914 201=1091 | 18.18 | 378 / 1103.7 | 0 / — | 1091 / 1091 / 0 | PASS |
| [R25-C-hot-skew-1000-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-1000-131-control/summary.json) | 1000 / 60 / 131 | 40 / 5383:8118 | private / control / 2 | 32.27% / 36.0221% | 200=7182 201=3222 503=4957 | 51.67 | 1938.55 / 4921.55 | 4957 / 4888 | 3222 / 3222 / 0 | FAIL · error, eventError, latency, capacity, confirmationRatio |
| [R25-C-hot-skew-1000-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-1000-131-escrow/summary.json) | 1000 / 60 / 131 | 40 / 5753:8790 | private / escrow / 2 | 30.6431% / 33.9687% | 200=7553 201=3782 502=1 503=5007 | 60.55 | 2195.55 / 4201.44 | 5007 / 5004 | 3782 / 3782 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [R25-C-hot-skew-1000-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-1000-137-control/summary.json) | 1000 / 60 / 137 | 40 / 5382:8097 | private / control / 2 | 20.2072% / 22.5584% | 200=7182 201=5067 502=1 503=3101 | 81.55 | 1924 / 5294.28 | 3101 / 3029 | 5067 / 5067 / 0 | FAIL · error, eventError, latency, capacity, confirmationRatio |
| [R25-C-hot-skew-1000-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-1000-137-escrow/summary.json) | 1000 / 60 / 137 | 40 / 5763:8783 | private / escrow / 2 | 31.5062% / 34.9247% | 200=7563 201=3633 503=5150 | 58.73 | 2409.8 / 4110.44 | 5150 / 5149 | 3633 / 3633 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [R25-C-hot-skew-500-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-500-131-control/summary.json) | 500 / 60 / 131 | 40 / 2904:4363 | private / control / 2 | 8.9476% / 9.9174% | 200=3804 201=3645 503=732 | 60.57 | 1899.5 / 4292.8 | 732 / 718 | 3645 / 3645 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [R25-C-hot-skew-500-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-500-131-escrow/summary.json) | 500 / 60 / 131 | 40 / 2980:4556 | private / escrow / 2 | 15.9317% / 17.6008% | 200=3880 201=3212 503=1344 | 52.15 | 2084.25 / 3007.4 | 1344 / 1344 | 3212 / 3212 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [R25-C-hot-skew-500-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-500-137-control/summary.json) | 500 / 60 / 137 | 40 / 2855:4326 | private / control / 2 | 4.6647% / 5.1771% | 200=3755 201=3950 503=377 | 64.4 | 1820.75 / 4132.25 | 377 / 376 | 3950 / 3950 / 0 | FAIL · eventError, latency, confirmationRatio |
| [R25-C-hot-skew-500-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-hot-skew-500-137-escrow/summary.json) | 500 / 60 / 137 | 40 / 2982:4562 | private / escrow / 2 | 18.0246% / 19.911% | 200=3882 201=3040 503=1522 | 49.78 | 2081.95 / 3705.29 | 1522 / 1522 | 3040 / 3040 / 0 | FAIL · error, eventError, latency, confirmationRatio |
| [R25-C-standard-100-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-100-131-control/summary.json) | 100 / 60 / 131 | 40 / 741:1115 | private / control / 2 | 0% / 0% | 200=921 201=1115 | 18.58 | 28 / 1056.78 | 0 / — | 1115 / 1115 / 0 | PASS |
| [R25-C-standard-100-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-100-131-escrow/summary.json) | 100 / 60 / 131 | 40 / 741:1113 | private / escrow / 2 | 0% / 0% | 200=921 201=1113 | 18.53 | 38.4 / 1072.8 | 0 / — | 1113 / 1113 / 0 | PASS |
| [R25-C-standard-100-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-100-137-control/summary.json) | 100 / 60 / 137 | 40 / 741:1111 | private / control / 2 | 0% / 0% | 200=921 201=1111 | 18.52 | 29.5 / 403.2 | 0 / — | 1111 / 1111 / 0 | PASS |
| [R25-C-standard-100-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-100-137-escrow/summary.json) | 100 / 60 / 137 | 40 / 741:1108 | private / escrow / 2 | 0% / 0% | 200=921 201=1108 | 18.45 | 43 / 411.8 | 0 / — | 1108 / 1108 / 0 | PASS |
| [R25-C-standard-1000-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-1000-131-control/summary.json) | 1000 / 60 / 131 | 40 / 7356:11005 | private / control / 2 | 5.1486% / 5.5924% | 200=8720 201=10403 502=1038 | 173.28 | 387 / 1523.48 | 0 / — | 10403 / 10403 / 0 | FAIL · error, eventError, confirmationRatio |
| [R25-C-standard-1000-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-1000-131-escrow/summary.json) | 1000 / 60 / 131 | 40 / 7348:10997 | private / escrow / 2 | 0% / 0% | 200=9148 201=10997 | 183.18 | 480.2 / 1603.4 | 0 / — | 10997 / 10997 / 0 | PASS |
| [R25-C-standard-1000-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-1000-137-control/summary.json) | 1000 / 60 / 137 | 40 / 7389:11054 | private / control / 2 | 0% / 0% | 200=9189 201=11054 | 183.87 | 235 / 1499.28 | 0 / — | 11054 / 11054 / 0 | PASS |
| [R25-C-standard-1000-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-1000-137-escrow/summary.json) | 1000 / 60 / 137 | 40 / 7349:10985 | private / escrow / 2 | 4.4403% / 4.8236% | 200=8844 201=10396 502=894 | 173.18 | 483.8 / 1564.24 | 0 / — | 10396 / 10396 / 0 | FAIL · confirmationRatio |
| [R25-C-standard-500-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-500-131-control/summary.json) | 500 / 60 / 131 | 40 / 3708:5554 | private / control / 2 | 0.0098% / 0.0107% | 200=4608 201=5553 502=1 | 92.53 | 105 / 1532.97 | 0 / — | 5553 / 5553 / 0 | PASS |
| [R25-C-standard-500-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-500-131-escrow/summary.json) | 500 / 60 / 131 | 40 / 3709:5554 | private / escrow / 2 | 0.0098% / 0.0107% | 200=4609 201=5553 502=1 | 92.5 | 97.35 / 1532.15 | 0 / — | 5553 / 5553 / 0 | PASS |
| [R25-C-standard-500-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-500-137-control/summary.json) | 500 / 60 / 137 | 40 / 3714:5560 | private / control / 2 | 0% / 0% | 200=4614 201=5560 | 92.33 | 65 / 1518.47 | 0 / — | 5560 / 5560 / 0 | PASS |
| [R25-C-standard-500-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-C-standard-500-137-escrow/summary.json) | 500 / 60 / 137 | 40 / 3705:5530 | private / escrow / 2 | 0% / 0% | 200=4605 201=5530 | 92.13 | 185 / 1606.61 | 0 / — | 5530 / 5530 / 0 | PASS |
| [R25-H-strict-100-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-100-131-control/summary.json) | 100 / 60 / 131 | 10 / 1238:0 | private / control / 2 | 0.3474% / — | 200=1338 201=10524 503=41 | 173.9 | 1018.84 / 1471.71 | 41 / 41 | 10524 / 10524 / 0 | FAIL · latency |
| [R25-H-strict-100-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-100-131-escrow/summary.json) | 100 / 60 / 131 | 10 / 815:0 | private / escrow / 2 | 1.3002% / — | 200=915 201=6852 503=101 | 112.53 | 1583.83 / 1862.19 | 101 / 101 | 6852 / 6852 / 0 | FAIL · latency |
| [R25-H-strict-100-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-100-137-control/summary.json) | 100 / 60 / 137 | 10 / 866:0 | private / control / 2 | 0.9556% / — | 200=966 201=7218 503=78 | 118.82 | 1406.46 / 1615.56 | 78 / 78 | 7218 / 7218 / 0 | FAIL · latency |
| [R25-H-strict-100-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-100-137-escrow/summary.json) | 100 / 60 / 137 | 10 / 848:0 | private / escrow / 2 | 1.4343% / — | 200=948 201=6986 503=114 | 114.78 | 1590.13 / 1955.91 | 114 / 114 | 6986 / 6986 / 0 | FAIL · latency |
| [R25-H-strict-1000-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-1000-131-control/summary.json) | 1000 / 60 / 131 | 10 / 4250:0 | private / control / 2 | 50.0771% / — | 200=5250 201=16476 503=20790 | 264.98 | 1583.74 / 1676.16 | 20651 / 20651 | 16476 / 16476 / 0 | FAIL · error, latency, confirmationRatio |
| [R25-H-strict-1000-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-1000-131-escrow/summary.json) | 1000 / 60 / 131 | 10 / 4406:0 | private / escrow / 2 | 52.7012% / — | 200=5406 201=15941 502=1 503=22670 | 253.1 | 1674.94 / 2062.73 | 22670 / 22670 | 15941 / 15941 / 0 | FAIL · error, latency, confirmationRatio |
| [R25-H-strict-1000-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-1000-137-control/summary.json) | 1000 / 60 / 137 | 10 / 4244:0 | private / control / 2 | 56.4936% / — | 200=5244 201=13809 503=23442 | 227.25 | 1588.28 / 1689.79 | 22834 / 22834 | 13809 / 13809 / 0 | FAIL · error, latency, confirmationRatio |
| [R25-H-strict-1000-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-1000-137-escrow/summary.json) | 1000 / 60 / 137 | 10 / 4413:0 | private / escrow / 2 | 53.3101% / — | 200=5413 201=15708 502=2 503=22972 | 252.73 | 1700.36 / 1906.5 | 22972 / 22972 | 15708 / 15708 / 0 | FAIL · error, latency, confirmationRatio |
| [R25-H-strict-500-131-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-500-131-control/summary.json) | 500 / 60 / 131 | 10 / 2155:0 | private / control / 2 | 57.0604% / — | 200=2655 201=6773 502=2 503=11862 | 109.9 | 1696.17 / 1916.43 | 11859 / 11859 | 6773 / 6773 / 0 | FAIL · error, latency, confirmationRatio |
| [R25-H-strict-500-131-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-500-131-escrow/summary.json) | 500 / 60 / 131 | 10 / 1908:0 | private / escrow / 2 | 72.3398% / — | 200=2407 201=3188 502=3 503=13322 | 50.98 | 2714.11 / 3138.47 | 13322 / 13319 | 3188 / 3188 / 0 | FAIL · error, latency, confirmationRatio |
| [R25-H-strict-500-137-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-500-137-control/summary.json) | 500 / 60 / 137 | 10 / 2078:0 | private / control / 2 | 51.5434% / — | 200=2578 201=7655 503=10353 | 120.42 | 1748.32 / 1989.14 | 10238 / 10238 | 7655 / 7655 / 0 | FAIL · error, latency, confirmationRatio |
| [R25-H-strict-500-137-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-H-strict-500-137-escrow/summary.json) | 500 / 60 / 137 | 10 / 1955:0 | private / escrow / 2 | 67.1167% / — | 200=2455 201=4304 502=1 503=12774 | 64.27 | 2350.61 / 3299.67 | 12774 / 12773 | 4304 / 4304 / 0 | FAIL · error, latency, confirmationRatio |
| [R25-smoke-control](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-smoke-control/summary.json) | 10 / 60 / 131 | 40 / 73:110 | private / control / 2 | 0% / 0% | 200=91 201=110 | 1.83 | 30.55 / 38.55 | 0 / — | 110 / 110 / 0 | PASS |
| [R25-smoke-escrow](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R25-smoke-escrow/summary.json) | 10 / 60 / 131 | 40 / 73:110 | private / escrow / 2 | 0% / 0% | 200=91 201=110 | 1.83 | 50.2 / 56 | 0 / — | 110 / 110 / 0 | PASS |
| [R26-C-hot-1000-131-auto](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R26-C-hot-1000-131-auto/summary.json) | 1000 / 60 / 131 | 40 / 6127:9259 | private / control / 2 | 0.4654% / 0.5132% | 200=7927 201=9182 503=80 | 150.5 | 1503 / 3103.28 | 80 / 77 | 9182 / 9182 / 0 | FAIL · latency |
| [R26-C-hot-1000-131-fixed2](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R26-C-hot-1000-131-fixed2/summary.json) | 1000 / 60 / 131 | 40 / 6249:9400 | private / control / 2 | 0.2693% / 0.2965% | 200=8049 201=9357 503=47 | 153.83 | 1381.05 / 2924 | 47 / 43 | 9357 / 9357 / 0 | FAIL · latency |
| [R26-C-hot-1000-131-fixed3](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R26-C-hot-1000-131-fixed3/summary.json) | 1000 / 60 / 131 | 40 / 5931:8991 | private / control / 3 | 0.8191% / 0.9057% | 200=7731 201=8858 503=137 | 144.58 | 1558 / 3170.2 | 137 / 133 | 8858 / 8858 / 0 | FAIL · latency |
| [R26-C-hot-1000-137-auto](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R26-C-hot-1000-137-auto/summary.json) | 1000 / 60 / 137 | 40 / 6104:9151 | private / control / 2 | 0.3869% / 0.427% | 200=7904 201=9088 503=66 | 149.25 | 1428.5 / 3050.5 | 66 / 63 | 9088 / 9088 / 0 | FAIL · latency |
| [R26-C-hot-1000-137-fixed2](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R26-C-hot-1000-137-fixed2/summary.json) | 1000 / 60 / 137 | 40 / 6275:9471 | private / control / 2 | 0.1254% / 0.1379% | 200=8075 201=9451 503=22 | 154.75 | 1423 / 2858.7 | 22 / 20 | 9451 / 9451 / 0 | FAIL · latency |
| [R26-C-hot-1000-137-fixed3](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/trials/R26-C-hot-1000-137-fixed3/summary.json) | 1000 / 60 / 137 | 40 / 6160:9299 | private / control / 3 | 0.9498% / 1.0469% | 200=7960 201=9142 503=164 | 150.12 | 1535 / 2922.12 | 164 / 157 | 9142 / 9142 / 0 | FAIL · latency |

### Engineering awal dan C0–C10

Rekap ini menggunakan extractor yang tersimpan. Nilai audit dengan warmup dan HTTP 201 dari interval ukur memiliki batas waktu berbeda. Status/pool lengkap memerlukan dump titik dan log yang tidak tersedia pada setiap arm lama. [Measurements C0–C10](../../results/engineering-cycle-20261121-c5bea330/measurements.json) · [Matched inline](../../results/engineering-cycle-20261121-c5bea330/matched-comparison.json)

| Arm | VU / s / read% / repetisi | Tech % | order/s | p95/p99 ms | 503 / refusal | 201 / order DB incl. warmup | Audit |
|---|---|---:|---:|---|---|---|---|
| metrics | 100 / 10 / 10 / 1 | 0 | 324.49 | 388.7 / 413.7 | 0 / 0 | 3319 / 4323 | PASS |
| metrics | 100 / 60 / 10 / 1 | 0 | 250.77 | 691.11 / 943.36 | 0 / 0 | 15170 / 16114 | PASS |
| metrics | 100 / 60 / 10 / 2 | 0 | 273.82 | 594.41 / 726.73 | 0 / 0 | 16544 / 17072 | PASS |
| metrics | 250 / 60 / 10 / 1 | 1.718 | 280.26 | 1169.77 / 1295.64 | 0 / 28 | 17121 / 18076 | PASS |
| metrics | 250 / 60 / 10 / 2 | 6.611 | 302.88 | 1071 / 1175.21 | 0 / 130 | 18434 / 19543 | PASS |
| metrics | 500 / 60 / 10 / 1 | 56.5324 | 305.72 | 1538.37 / 1591.82 | 1085 / 2586 | 18747 / 19852 | PASS |
| metrics | 500 / 60 / 10 / 2 | 57.3879 | 319.74 | 1520.68 / 1558.9 | 362 / 2874 | 19671 / 20732 | PASS |
| metrics | 750 / 60 / 10 / 1 | 75.0204 | 271.35 | 1575.66 / 1633.31 | 9332 / 4968 | 16706 / 17738 | PASS |
| metrics | 750 / 60 / 10 / 2 | 87.4909 | 216.75 | 1589.38 / 1675.73 | 9456 / 9991 | 13330 / 14501 | PASS |
| metrics | 1000 / 60 / 10 / 1 | 93.8498 | 180.29 | 1608.89 / 1700.75 | 13154 / 19584 | 11095 / 12271 | PASS |
| metrics | 1000 / 60 / 10 / 2 | 93.4751 | 180.4 | 1625.4 / 1731.11 | 13445 / 18522 | 11105 / 12081 | PASS |
| control | 100 / 15 / 10 / 1 | 0 | 289.05 | 533.38 / 710.61 | 0 / 0 | 4407 / 5270 | PASS |
| control | 100 / 15 / 10 / 2 | 0.0804 | 217.62 | 1358.29 / 1557.6 | 3 / 0 | 3323 / 3543 | PASS |
| candidate | 100 / 15 / 10 / 1 | 0 | 366.63 | 344.02 / 378.54 | 0 / 0 | 5583 / 6461 | PASS |
| candidate | 100 / 15 / 10 / 2 | 0 | 314.38 | 493.32 / 1386.99 | 0 / 0 | 4783 / 5020 | PASS |
| control-1 seed 131 | 1000 / 60 / 10 / 131 | 84.5675 | 77.02 | 1772.22 / — | 25647 / 1934 | 4739 / 4739 | 201 cocok audit |
| inline-1 seed 131 | 1000 / 60 / 10 / 131 | 80.4676 | 117.29 | 1680.15 / — | 24226 / 1944 | 7219 / 7219 | 201 cocok audit |
| inline-2 seed 137 | 1000 / 60 / 10 / 137 | 81.7982 | 114.45 | 1719.48 / — | 22204 / 2456 | 7051 / 7051 | 201 cocok audit |
| control-2 seed 137 | 1000 / 60 / 10 / 137 | 84.353 | 82.5 | 1711.55 / — | 24941 / 2083 | 5079 / 5079 | 201 cocok audit |

### Stage A/C product-owner

Setiap link mengarah ke k6 summary jika tersedia atau dokumen analysis per run. A-initial, A-repeat dan eksperimen C memiliki folder terpisah. Cart cross menggunakan dua SKU; hot/balanced dan low-stock punya mix terpisah. Full HTTP status distribution tidak tersedia dalam export lama. Tidak ada seed eksplisit pada tabel analysis ini.

| Arm | VU / durasi / katalog% / cart | Technical | Order/s | p95/p99 ms | 503 / refusal / pool | Commit/DB | Audit empat invariant |
|---|---|---:|---:|---|---|---|---|
| [A-initial checkout-100](../../results/p3-write-scaling/fs-write-20261121-110421-initial-a/checkout-100.json) | 100 / 60s / 10 / cross | 0.1634% | 273.23 | 458.82 / 1361.74 | 30 / 0 / 30 | 16474 / 16474 | PASS |
| [A-initial checkout-500](../../results/p3-write-scaling/fs-write-20261121-110421-initial-a/checkout-500.json) | 500 / 60s / 10 / cross | 15.4866% | 264.73 | 1549.6 / 1686.19 | 3195 / 169 / 3195 | 16231 / 16231 | PASS |
| [A-initial checkout-1000](../../results/p3-write-scaling/fs-write-20261121-110421-initial-a/checkout-1000.json) | 1000 / 60s / 10 / cross | 47.5177% | 267.39 | 1568.77 / 1658.46 | 17201 / 1071 / 17201 | 16504 / 16504 | PASS |
| [A-initial balanced-100](../../results/p3-write-scaling/fs-write-20261121-110421-initial-a/balanced-100.json) | 100 / 60s / 40 / balanced | 0% | 255.91 | 185.29 / 640.07 | 0 / 0 / — | 15523 / 15523 | PASS |
| [A-initial hot-100](../../results/p3-write-scaling/fs-write-20261121-110421-initial-a/hot-100.json) | 100 / 60s / 10 / hot | 0% | 164.72 | 586.43 / 716.3 | 0 / 0 / — | 9977 / 9977 | PASS |
| [A-initial limited-hot-100](../../results/p3-write-scaling/fs-write-20261121-110421-initial-a/limited-hot-100.json) | 100 / 60s / 10 / hot | 0% | 0.83 | 58.97 / 180.79 | 0 / 0 / — | 50 / 50 | PASS |
| [A-initial browse-100](../../results/p3-write-scaling/fs-write-20261121-110421-initial-a/browse-100.json) | 100 / 60s / 90 / cross | 0% | 47.99 | 34.81 / 78.7 | 0 / 0 / — | 2889 / 2889 | PASS |
| [A-initial mixed-100](../../results/p3-write-scaling/fs-write-20261121-110421-initial-a/mixed-100.json) | 100 / 60s / 70 / cross | 0.0971% | 127.66 | 380.35 / 766.37 | 25 / 0 / 25 | 7686 / 7686 | PASS |
| [A-repeat checkout-100](../../results/p3-write-scaling/fs-write-20261121-111349-repeat-a/checkout-100.json) | 100 / 60s / 10 / cross | 0% | 277.47 | 279.99 / 395.85 | 0 / 0 / — | 16783 / 16783 | PASS |
| [A-repeat checkout-500](../../results/p3-write-scaling/fs-write-20261121-111349-repeat-a/checkout-500.json) | 500 / 60s / 10 / cross | 17.2156% | 238.84 | 1557.92 / 1663.96 | 3232 / 228 / 3232 | 14679 / 14679 | PASS |
| [A-repeat checkout-1000](../../results/p3-write-scaling/fs-write-20261121-111349-repeat-a/checkout-1000.json) | 1000 / 60s / 10 / cross | 57.568% | 202.77 | 1590.26 / 1682.78 | 20771 / 1205 / 20771 | 12520 / 12520 | PASS |
| [C-2PC checkout-100](../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/checkout-100.json) | 100 / 60s / 10 / cross | 14.776% | 50.19 | 1912.67 / 2405.82 | 620 / 0 / — | 3129 / 3129 | PASS |
| [C-2PC checkout-500](../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/checkout-500.json) | 500 / 60s / 10 / cross | 74.6111% | 49.3 | 1733.79 / 2045.47 | 14163 / 322 / — | 3053 / 3053 | PASS |
| [C-2PC checkout-1000](../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/checkout-1000.json) | 1000 / 60s / 10 / cross | 84.1747% | 37.6 | 1679.26 / 1957.18 | 32035 / 1097 / — | 2330 / 2330 | PASS |
| [C-2PC balanced-100](../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/balanced-100.json) | 100 / 60s / 40 / balanced | 2.8663% | 94.36 | 1503.66 / 1919.79 | 294 / 0 / — | 5854 / 5854 | PASS |
| [C-2PC hot-100](../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/hot-100.json) | 100 / 60s / 10 / hot | 17.4425% | 43.23 | 2081.19 / 2414.7 | 652 / 0 / — | 2677 / 2677 | PASS |
| [C-2PC limited-hot-100](../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/limited-hot-100.json) | 100 / 60s / 10 / hot | 1.3441% | 0.81 | 1643.41 / 1924.28 | 65 / 0 / — | 50 / 50 | PASS |
| [C-2PC browse-100](../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/browse-100.json) | 100 / 60s / 90 / cross | 1.1643% | 32.92 | 2099.33 / 2761.45 | 259 / 0 / — | 1986 / 1986 | PASS |
| [C-2PC mixed-100](../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/mixed-100.json) | 100 / 60s / 70 / cross | 0.1632% | 64 | 1502.78 / 1679.74 | 21 / 0 / — | 3898 / 3898 | PASS |

### Pilihan SQL, waiting room dan event model awal

RPS commit berasal dari outcome database sesuai arm. Pada queue, order total dapat mencakup drain setelah window. 429 adalah admission response, 202 adalah acceptance. Perbandingan latency queue submission dan checkout sinkron mengukur operasi berbeda. Parameter durasi dan mix per run tersedia di event/provenance di folder fixture. [Benchmark details](../../results/scale-optimization/benchmark-details.json) · [Workload dan queue time](../scale-optimization/04_LOCAL_BENCHMARKS.md)

| Arm / trial | Tech % | Order/s | P95/P99 ms | 503 / refusal / 429 / business | DB orders | Audit |
|---|---:|---:|---|---|---:|---|
| base / checkout-100 | 0 | 305.75 | 223.02 / 331.58 | 0 / 0 / 0 / 0 | 18442 | PASS |
| base / checkout-500 | 2.0612 | 309.36 | 1506.56 / 1548.47 | 166 / 281 / 0 / 0 | 19061 | PASS |
| base / checkout-1000 | 49.0559 | 256.58 | 1574.33 / 1638.32 | 17768 / 1171 / 0 / 0 | 15839 | PASS |
| base / balanced-100 | 0 | 279.9 | 40.48 / 88.14 | 0 / 0 / 0 / 0 | 16854 | PASS |
| base / hot-100 | 0.262 | 146.38 | 1043.94 / 1504.9 | 26 / 0 / 0 / 0 | 8869 | PASS |
| base / limited-hot-100 | 0 | 0.83 | 39.89 / 87.36 | 0 / 0 / 0 / 25581 | 50 | PASS |
| base / browse-100 | 0 | 49.08 | 39.1 / 67.01 | 0 / 0 / 0 / 0 | 2955 | PASS |
| base / mixed-100 | 0 | 142.46 | 46.28 / 141.59 | 0 / 0 / 0 / 0 | 8577 | PASS |
| control / checkout-100 | 0 | 351.26 | 171.4 / 284.63 | 0 / 0 / 0 / 0 | 5383 | PASS |
| control / checkout-250 | 0.1753 | 361.8 | 569.7 / 637.14 | 0 / 11 / 0 / 0 | 5650 | PASS |
| control / checkout-500 | 4.503 | 338.21 | 1473.45 / 1529.54 | 34 / 255 / 0 / 0 | 5507 | PASS |
| control / checkout-750 | 21.6027 | 338.67 | 1550.34 / 1592.02 | 1094 / 661 / 0 / 0 | 5619 | PASS |
| control / checkout-1000 | 43.1091 | 302.92 | 1572.52 / 1621.38 | 3640 / 930 / 0 / 0 | 5081 | PASS |
| control / hot-1000 | 66.8666 | 152.55 | 1585.9 / 1656.33 | 6131 / 894 / 0 / 0 | 2551 | PASS |
| control / browse-1000 | 4.9195 | 71.88 | 171.62 / 421.12 | 0 / 1131 / 0 / 0 | 1124 | PASS |
| control / mixed-1000 | 7.5986 | 115.49 | 1016.13 / 1254.86 | 0 / 1528 / 0 / 0 | 1836 | PASS |
| control / repeat-1000 | 44.4011 | 301.22 | 1567.41 / 1609.6 | 3723 / 1059 / 0 / 0 | 5044 | PASS |
| opt / checkout-100 | 0 | 370.2 | 121.51 / 299.59 | 0 / 0 / 0 / 0 | 5659 | PASS |
| opt / checkout-250 | 0.3508 | 355.98 | 640.87 / 696.21 | 0 / 22 / 0 / 0 | 5615 | PASS |
| opt / checkout-500 | 4.4441 | 332.1 | 1454.47 / 1502.66 | 0 / 277 / 0 / 0 | 5399 | PASS |
| opt / checkout-750 | 21.9479 | 337.03 | 1550.83 / 1593.01 | 1174 / 604 / 0 / 0 | 5580 | PASS |
| opt / checkout-1000 | 43.7536 | 295.95 | 1588.92 / 1739.72 | 3783 / 819 / 0 / 0 | 4952 | PASS |
| opt / hot-1000 | 67.9288 | 149.11 | 1582.5 / 1649.96 | 6293 / 991 / 0 / 0 | 2498 | PASS |
| opt / uniform-1000 | 19.8177 | 480.39 | 1529.88 / 1563.87 | 1197 / 1042 / 0 / 0 | 8030 | PASS |
| opt / browse-1000 | 5.475 | 73.48 | 166.7 / 297.25 | 0 / 1239 / 0 / 0 | 1151 | PASS |
| opt / mixed-1000 | 5.6418 | 122.67 | 889.5 / 1008.24 | 0 / 1163 / 0 / 0 | 1946 | PASS |
| opt / repeat-1000 | 45.7337 | 304.4 | 1563.26 / 1607.89 | 3613 / 1511 / 0 / 0 | 5092 | PASS |
| queue / checkout-100 | 0 | 89.2 | 53.94 / 123.48 | 0 / 0 / 275 / 0 | 1338 | PASS |
| queue / checkout-250 | 0.2446 | 158.4 | 47.34 / 138.9 | 0 / 26 / 5056 / 0 | 2380 | PASS |
| queue / checkout-500 | 1.1288 | 29.73 | 90.01 / 523.17 | 0 / 340 / 25730 / 0 | 486 | PASS |
| queue / checkout-750 | 1.6591 | 11.4 | 70.64 / 555.31 | 0 / 588 / 30841 / 0 | 218 | PASS |
| queue / checkout-1000 | 3.0979 | 11.27 | 102.39 / 1130.97 | 48 / 1090 / 31589 / 0 | 233 | PASS |
| queue / hot-1000 | 3.5644 | 10.6 | 74.1 / 845.16 | 13 / 1347 / 32594 / 0 | 210 | PASS |
| queue / uniform-1000 | 4.3327 | 11.33 | 190.98 / 2242.62 | 4 / 1560 / 30558 / 0 | 210 | PASS |
| queue / browse-1000 | 4.054 | 45.2 | 172.11 / 384.49 | 0 / 886 / 362 / 0 | 680 | PASS |
| queue / mixed-1000 | 6.0206 | 42.27 | 172.67 / 258.77 | 0 / 1317 / 1272 / 0 | 655 | PASS |
| queue / repeat-1000 | 4.7594 | 10.6 | 151.14 / 3423.59 | 274 / 1439 / 30648 / 0 | 193 | PASS |
| minute-opt / minute-1000 | 38.5782 | 324.4 | 1562.72 / 1630.65 | 13684 / 1191 / 0 / 0 | 20024 | PASS |
| minute-queue / minute-1000 | 1.542 | 5.88 | 61.78 / 485.76 | 871 / 1338 / 120583 / 0 | 609 | PASS |
| minute-backoff / minute-1000 | 2.1889 | 122.97 | 56.01 / 151.27 | 0 / 1092 / 29972 / 0 | 7378 | PASS |
| event-control / event-arrival | 0 | 6.05 | 18.42 / 43.77 | 0 / 0 / 0 / 0 | 63 | PASS |
| event-opt / event-arrival | 91.9732 | 4.6 | 38.22 / 62.04 | 0 / 0 / 0 / 0 | 48 | PASS |
| event-queue / event-arrival | 84.4197 | 3.27 | 20 / 20.57 | 0 / 0 / 0 / 0 | 49 | PASS |
| eventfix-opt / event-arrival | 0 | 5.76 | 59.17 / 117.42 | 0 / 0 / 0 / 0 | 60 | PASS |
| eventfix-queue / event-arrival | 0 | 3.53 | 47.3 / 112.61 | 0 / 0 / 0 / 0 | 53 | PASS |

### Matriks fixed/auto rebuild sebelum C0–C10

Setiap seri memiliki folder k6, sampler atau event yang berbeda. CSV merupakan keluaran harness. Header historis tidak selalu menyimpan HTTP status lengkap, pool timeout atau seed. Label 5% adalah gate technical historis pada scope itu. Run otomatis yang mempertahankan jumlah backend tetap bagian dari kelompok auto.

#### fs-rebuild-261120-7be2-full

[CSV dan provenance](../../results/full/fs-rebuild-261120-7be2-full/p3-trials.csv)

| Trial | VU / durasi / read% | Tech % | order/s | Checkout p95/p99 ms | HTTP 5xx / transport | Backend min–max | k6 exit |
|---|---|---:|---:|---|---|---|---:|
| fixed-90-10 | 10 / 60s / 90 | 0 | 5.21 | 98.48 / 342.13 | 0 / 0 | —–— | 0 |
| auto-90-10 | 10 / 60s / 90 | 0 | 4.65 | 22.55 / 858.36 | 0 / 0 | —–— | 0 |
| fixed-90-100 | 100 / 60s / 90 | 0 | 47.78 | 26.31 / 44.03 | 0 / 0 | —–— | 0 |
| auto-90-100 | 100 / 60s / 90 | 0 | 48.5 | 34.18 / 130.56 | 0 / 0 | —–— | 0 |
| fixed-90-500 | 500 / 60s / 90 | 0.3675 | 113.43 | 540.7 / 763.85 | 0 / 257 | —–— | 0 |
| auto-90-500 | 500 / 60s / 90 | 0.526 | 116.41 | 432.49 / 522.96 | 0 / 368 | —–— | 0 |
| fixed-90-1000 | 1000 / 60s / 90 | 1.6449 | 120.04 | 1179.85 / 1275.92 | 0 / 1232 | —–— | 0 |
| auto-90-1000 | 1000 / 60s / 90 | 1.898 | 117.82 | 1062.45 / 1135.89 | 0 / 1413 | —–— | 0 |
| fixed-70-10 | 10 / 60s / 70 | 0 | 14.25 | 30.7 / 40.74 | 0 / 0 | —–— | 0 |
| auto-70-10 | 10 / 60s / 70 | 0 | 14.13 | 28.52 / 36.1 | 0 / 0 | —–— | 0 |
| fixed-70-100 | 100 / 60s / 70 | 0 | 141.6 | 39.77 / 64.27 | 0 / 0 | —–— | 0 |
| auto-70-100 | 100 / 60s / 70 | 0 | 144.1 | 39.02 / 76.62 | 0 / 0 | —–— | 0 |
| fixed-70-500 | 500 / 60s / 70 | 0.5982 | 228.52 | 644.36 / 705.41 | 0 / 279 | —–— | 0 |
| auto-70-500 | 500 / 60s / 70 | 0.6487 | 222.12 | 862.2 / 917.66 | 0 / 292 | —–— | 0 |
| fixed-70-1000 | 1000 / 60s / 70 | 2.7166 | 227.08 | 1517.23 / 1570.21 | 179 / 1128 | —–— | 0 |
| auto-70-1000 | 1000 / 60s / 70 | 2.244 | 227.34 | 1424.6 / 1510.51 | 6 / 1063 | —–— | 0 |
| fixed-40-10 | 10 / 60s / 40 | 0 | 27.94 | 34.94 / 46.94 | 0 / 0 | —–— | 0 |
| auto-40-10 | 10 / 60s / 40 | 0 | 27.65 | 34.31 / 45.38 | 0 / 0 | —–— | 0 |
| fixed-40-100 | 100 / 60s / 40 | 0 | 253.8 | 113.17 / 156.17 | 0 / 0 | —–— | 0 |
| auto-40-100 | 100 / 60s / 40 | 0 | 195.18 | 314.84 / 401.32 | 0 / 0 | —–— | 0 |
| fixed-40-500 | 500 / 60s / 40 | 1.215 | 243.06 | 1484.7 / 1536.67 | 50 / 257 | —–— | 0 |
| auto-40-500 | 500 / 60s / 40 | 2.3039 | 230.3 | 1506.1 / 1560.35 | 200 / 357 | —–— | 0 |
| fixed-40-1000 | 1000 / 60s / 40 | 20.4756 | 245.59 | 1582.67 / 1621.02 | 6211 / 1340 | —–— | 99 |
| auto-40-1000 | 1000 / 60s / 40 | 30.0837 | 187.6 | 1607.57 / 1749.3 | 9700 / 1409 | —–— | 99 |
| fixed-10-10 | 10 / 60s / 10 | 0 | 39.65 | 48.68 / 67.78 | 0 / 0 | —–— | 0 |
| auto-10-10 | 10 / 60s / 10 | 0 | 39.18 | 47.21 / 61.24 | 0 / 0 | —–— | 0 |
| fixed-10-100 | 100 / 60s / 10 | 0.6197 | 130.57 | 1531 / 1773.89 | 55 / 0 | —–— | 0 |
| auto-10-100 | 100 / 60s / 10 | 1.1543 | 93.87 | 1522.27 / 1828.09 | 74 / 0 | —–— | 0 |
| fixed-10-500 | 500 / 60s / 10 | 21.8316 | 200.35 | 1593.96 / 1642.63 | 3644 / 287 | —–— | 99 |
| auto-10-500 | 500 / 60s / 10 | 32.0157 | 167.95 | 1611.34 / 1673.94 | 5498 / 228 | —–— | 99 |
| fixed-10-1000 | 1000 / 60s / 10 | 60.0758 | 177.41 | 1595.9 / 1652.71 | 20538 / 1335 | —–— | 99 |
| auto-10-1000 | 1000 / 60s / 10 | 59.1017 | 180.84 | 1592.45 / 1665.85 | 20332 / 1064 | —–— | 99 |
| three-readers | 100 / 60s / 90 | 0 | 45.74 | 167.86 / 275.66 | 0 / 0 | —–— | 0 |
| two-readers | 100 / 60s / 90 | 0 | 45.38 | 156.35 / 223.15 | 0 / 0 | —–— | 0 |
| scale-in-10 | 10 / 210s / 90 | 0 | 4.81 | 59.46 / 87.63 | 0 / 0 | —–— | 0 |
| arrival-50 | 10 / 60s / 40 | 0 | 30.26 | 49.47 / 60.12 | 0 / 0 | —–— | 0 |

#### fs-rebuild-review-20261121-042956-full

[CSV dan provenance](../../results/full/fs-rebuild-review-20261121-042956-full/p3-trials.csv)

| Trial | VU / durasi / read% | Tech % | order/s | Checkout p95/p99 ms | HTTP 5xx / transport | Backend min–max | k6 exit |
|---|---|---:|---:|---|---|---|---:|
| fixed-90-10 | 10 / 60s / 90 | 0 | 4.89 | 30.71 / 44.44 | 0 / 0 | 2–2 | 0 |
| auto-90-10 | 10 / 60s / 90 | 0 | 5.02 | 28.71 / 41.24 | 0 / 0 | 2–2 | 0 |
| fixed-90-100 | 100 / 60s / 90 | 0 | 47.92 | 41.02 / 76.09 | 0 / 0 | 2–2 | 0 |
| auto-90-100 | 100 / 60s / 90 | 0 | 49.64 | 33.13 / 58.65 | 0 / 0 | 2–2 | 0 |
| fixed-90-500 | 500 / 60s / 90 | 0.37 | 124.49 | 497.17 / 598.87 | 0 / 275 | 2–2 | 0 |
| auto-90-500 | 500 / 60s / 90 | 0.3758 | 126.3 | 480.05 / 630.21 | 0 / 286 | 2–2 | 0 |
| fixed-90-1000 | 1000 / 60s / 90 | 1.6471 | 125.66 | 1082.77 / 1317.02 | 0 / 1262 | 2–2 | 0 |
| auto-90-1000 | 1000 / 60s / 90 | 1.7572 | 125.38 | 995.31 / 1160.93 | 0 / 1359 | 2–2 | 0 |
| fixed-70-10 | 10 / 60s / 70 | 0 | 14.6 | 26.79 / 32.82 | 0 / 0 | 2–2 | 0 |
| auto-70-10 | 10 / 60s / 70 | 0 | 14.38 | 19.66 / 26.58 | 0 / 0 | 2–2 | 0 |
| fixed-70-100 | 100 / 60s / 70 | 0 | 142.97 | 42.47 / 133.98 | 0 / 0 | 2–2 | 0 |
| auto-70-100 | 100 / 60s / 70 | 0 | 144.47 | 33.55 / 70.83 | 0 / 0 | 2–2 | 0 |
| fixed-70-500 | 500 / 60s / 70 | 0.5759 | 244.11 | 1118.83 / 1234.62 | 0 / 288 | 2–2 | 0 |
| auto-70-500 | 500 / 60s / 70 | 0.7305 | 239.65 | 1067.91 / 1166.7 | 0 / 355 | 2–2 | 0 |
| fixed-70-1000 | 1000 / 60s / 70 | 5.2575 | 222.8 | 1551.25 / 1606.21 | 1271 / 1418 | 2–2 | 99 |
| auto-70-1000 | 1000 / 60s / 70 | 4.2374 | 223.28 | 1546.43 / 1598.85 | 1020 / 1118 | 2–2 | 0 |
| fixed-40-10 | 10 / 60s / 40 | 0 | 28.1 | 24.5 / 32.48 | 0 / 0 | 2–2 | 0 |
| auto-40-10 | 10 / 60s / 40 | 0 | 28.26 | 23 / 32.06 | 0 / 0 | 2–2 | 0 |
| fixed-40-100 | 100 / 60s / 40 | 0 | 277.14 | 68.05 / 128.1 | 0 / 0 | 2–2 | 0 |
| auto-40-100 | 100 / 60s / 40 | 0 | 276.9 | 79.06 / 135.15 | 0 / 0 | 2–2 | 0 |
| fixed-40-500 | 500 / 60s / 40 | 7.4358 | 261.62 | 1505.59 / 1618.78 | 2010 / 233 | 2–2 | 99 |
| auto-40-500 | 500 / 60s / 40 | 5.3754 | 276.93 | 1503.45 / 1620.67 | 1361 / 278 | 2–2 | 99 |
| fixed-40-1000 | 1000 / 60s / 40 | 28.2952 | 230.09 | 1577.72 / 1657.32 | 11130 / 1164 | 2–2 | 99 |
| auto-40-1000 | 1000 / 60s / 40 | 27.946 | 230.36 | 1581.15 / 1658.19 | 11115 / 885 | 2–2 | 99 |
| fixed-10-10 | 10 / 60s / 10 | 0 | 42 | 30.71 / 38.58 | 0 / 0 | 2–2 | 0 |
| auto-10-10 | 10 / 60s / 10 | 0 | 42.41 | 23.85 / 31 | 0 / 0 | 2–2 | 0 |
| fixed-10-100 | 100 / 60s / 10 | 0.1564 | 260.88 | 409.61 / 1436.18 | 28 / 0 | 2–2 | 0 |
| auto-10-100 | 100 / 60s / 10 | 0.3055 | 237.61 | 413.24 / 741.95 | 49 / 0 | 2–2 | 0 |
| fixed-10-500 | 500 / 60s / 10 | 6.5935 | 284.12 | 1540.6 / 1597.15 | 1001 / 375 | 2–2 | 99 |
| auto-10-500 | 500 / 60s / 10 | 14.7424 | 240.14 | 1572.12 / 1634.52 | 2685 / 211 | 2–2 | 99 |
| fixed-10-1000 | 1000 / 60s / 10 | 63.9253 | 164.67 | 1630.45 / 1841.34 | 22444 / 1893 | 2–2 | 99 |
| auto-10-1000 | 1000 / 60s / 10 | 68.2528 | 132.18 | 1666.39 / 1804.21 | 23986 / 1460 | 2–2 | 99 |
| readers-reactive | 1000 / 90s / 90 | 6.2847 | 66.08 | 1721.14 / 2019.06 | 503 / 3738 | 2–2 | 99 |
| readers-proactive | 1000 / 90s / 90 | 5.0212 | 58.93 | 1835.69 / 2228.46 | 1101 / 2231 | 2–2 | 99 |
| three-readers | 100 / 60s / 90 | 0 | 46 | 97.31 / 199.22 | 0 / 0 | 2–2 | 0 |
| two-readers | 100 / 60s / 90 | 0 | 45.49 | 125.58 / 248.88 | 0 / 0 | 2–2 | 0 |
| scale-in-10 | 10 / 210s / 90 | 0 | 4.41 | 43.5 / 81.2 | 0 / 0 | 2–3 | 0 |
| fault-backend | 100 / 60s / 90 | 0 | 43.28 | 200.81 / 324.22 | 0 / 0 | 2–2 | 0 |
| fault-db-standby | 100 / 60s / 90 | 0.0682 | 42.45 | 173.51 / 412.4 | 17 / 0 | 2–2 | 0 |
| arrival-50 | 10 / 60s / 40 | 0 | 30.6 | 23.05 / 33.21 | 0 / 0 | 2–2 | 0 |

#### fs-rebuild-review-followup-20261121-052801-full

[CSV dan provenance](../../results/full/fs-rebuild-review-followup-20261121-052801-full/p3-trials.csv)

| Trial | VU / durasi / read% | Tech % | order/s | Checkout p95/p99 ms | HTTP 5xx / transport | Backend min–max | k6 exit |
|---|---|---:|---:|---|---|---|---:|
| fixed-40-1000 | 1000 / 60s / 40 | 49.1648 | 82.67 | 1779.17 / 2694.45 | 16279 / 2499 | 2–2 | 99 |
| auto-40-1000 | 1000 / 60s / 40 | 47.5044 | 85.88 | 1731.02 / 1949.34 | 16925 / 1444 | 2–2 | 99 |
| fixed-10-500 | 500 / 60s / 10 | 28.8269 | 184.07 | 1624.3 / 1888.69 | 5335 / 0 | 2–2 | 99 |
| auto-10-500 | 500 / 60s / 10 | 31.0699 | 180.63 | 1617.86 / 1713.36 | 5519 / 324 | 2–2 | 99 |
| fixed-10-1000 | 1000 / 60s / 10 | 75.0605 | 95.1 | 1707.58 / 2190.75 | 25570 / 2351 | 2–2 | 99 |
| auto-10-1000 | 1000 / 60s / 10 | 70.6985 | 128.21 | 1671.82 / 1997.41 | 23205 / 4144 | 2–2 | 99 |
| readers-reactive | 1000 / 90s / 90 | 8.1864 | 57.67 | 1774.75 / 2518.68 | 945 / 4073 | 2–2 | 99 |
| readers-proactive | 1000 / 90s / 90 | 6.4637 | 46.82 | 1961.64 / 2434.83 | 1317 / 2505 | 2–2 | 99 |
| fault-backend | 100 / 60s / 90 | 0 | 47.25 | 88.96 / 189.7 | 0 / 0 | 2–2 | 0 |
| fault-db-standby | 100 / 60s / 90 | 0 | 41.29 | 161.95 / 312.98 | 0 / 0 | 2–2 | 0 |

#### fs-rebuild-20261121-065427-acceptance-full

Sebelas workload. Seluruh arm terpisah dari 455 checkout selama lifecycle resize terkendali. Pada empat arm auto controller tidak meminta resize. [K6, audit dan controller](../../results/p3/fs-rebuild-20261121-065427-acceptance-full/benchmark-summary.json)

| Trial | Tech % | Order/s | p95/p99 ms | 503 / refusal / pool timeout | Peak pool queue / PG lock | Audit invariant |
|---|---:|---:|---|---|---|---|
| fixed-10-100 | 0 | 144.03 | 713.69 / 862.14 | 0 / 0 / — | 50 / 8 | PASS |
| fixed-10-500 | 47.417 | 127.17 | 1670.27 / 1818.37 | 8599 / 130 / 8599 | 224 / 7 | PASS |
| auto-10-500 | 54.6099 | 103.69 | 1743.35 / 2052.69 | 9602 / 254 / 9602 | 221 / 8 | PASS |
| fixed-10-1000 | 79.3536 | 63.41 | 1871.46 / 2118.26 | 26368 / 1624 / 26368 | 442 / 8 | PASS |
| auto-10-1000 | 76.0026 | 113.91 | 1721.83 / 2305.52 | 19943 / 11781 / 20003 | 459 / 8 | PASS |
| fixed-40-500 | 15.3263 | 159.21 | 1615.25 / 1737.79 | 3045 / 271 / 3045 | 171 / 8 | PASS |
| auto-40-500 | 16.8317 | 156.23 | 1623.78 / 1789.78 | 3159 / 512 / 3159 | 169 / 8 | PASS |
| fixed-40-1000 | 45.0495 | 101.73 | 1685.62 / 1908.76 | 16704 / 1050 / 16704 | 339 / 7 | PASS |
| auto-40-1000 | 45.3388 | 99.7 | 1723.52 / 2302.19 | 16768 / 823 / 16768 | 332 / 7 | PASS |
| fixed-70-1000 | 21.0786 | 80.58 | 1759.3 / 2313.75 | 6253 / 2079 / 6253 | 163 / 7 | PASS |
| fixed-six-10-1000 | 71.7607 | 119.64 | 1899.76 / 2818.67 | 23530 / 4001 / 23521 | 154 / 28 | PASS |
