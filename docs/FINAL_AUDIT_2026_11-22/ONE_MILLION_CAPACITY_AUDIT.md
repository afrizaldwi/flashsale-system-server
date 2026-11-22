# Audit model kapasitas satu juta pengguna

**Hasil hitung ulang R28:** satu juta pengunjung total dalam satu jam menghasilkan **51.433,33 API request/s** pada puncak model. Satu juta pengguna aktif bersamaan menghasilkan **514.333,33 API request/s** selama plateau 20 menit. Kedua kasus adalah proyeksi. Laju satu writer yang dipakai untuk kalibrasi berasal dari fixture 500 VU. [Model JSON](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R28-one-million-model.json) · [Input kalibrasi](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R28-model-inputs.json) · [Kode model](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/commands/capacity-r4.cjs)

## Asumsi dan persamaan

| Kasus | Durasi / plateau | Sesi | Request logis per aktif/s | Read | Konversi per sesi | Retry checkout | Receipt tak pasti × lookup | Hit katalog / stale | Cart / hot SKU / skew |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A. Pengunjung 1 jam | 3.600 / 720 s | 120 s | 0,50 | 90% | 5% | 10% | 1% × 2 | 97% / 2 s | 2 / 25% / 1,2 |
| B. Aktif simultan | 1.200 / 1.200 s | 120 s | 0,50 | 90% | 5% | 10% | 1% × 2 | 97% / 2 s | 2 / 25% / 1,2 |
| Opening burst | 1.800 / 270 s | 90 s | 0,35 | 40% | 12% | 8% | 3% × 2 | 97% / 2 s | 2 / 60% / 1,6 |
| Checkout-heavy | 1.800 / 270 s | 180 s | 1,00 | 10% | 15% | 25% | 8% × 2 | 90% / 1 s | 4 / 75% / 1,8 |

- Peak active = 1.000.000 × peak fraction untuk skenario pengunjung (10%, 20%, 40%), dan tepat 1.000.000 untuk B. Arrival peak `λ = active / session`. Background = (pengunjung − peak arrival × lama plateau) / sisa durasi. B adalah kondisi steady dengan satu sesi pengganti per expiry, sehingga `8.333,33 × 1.200 = 10.000.000` sesi. Fase ramp untuk mencapai satu juta aktif belum dimodelkan.
- Logical RPS = `active × r`. Katalog `L × read`, checkout baru `L × (1 − read)`, retry `checkout × retry share`, lookup receipt `checkout × uncertain share × 2`. Model menambah satu login per kedatangan. R28 tidak menggunakan polling berkala untuk semua checkout seperti model queue sebelumnya.
- API RPS = `logical + retry + receipt lookup + λ`. Penyaringan katalog origin = `katalog × (1 − hit)`. Seluruh katalog masih termasuk beban API dalam angka utama. CDN aset P5 tidak meng-cache API. Pengurangan katalog origin baru berlaku jika cache katalog terpisah benar-benar diberlakukan dengan freshness yang diasumsikan.
- Checkout per sesi = `session × r × (1 − read)`. Probabilitas commit per attempt = `conversion / checkout per sesi`. Peak confirmed/s = `checkout baru × peluang tersebut = λ × conversion`. Wire checkout dan database candidate demand = `baru + retry`. Ini amplop sizing dengan setiap attempt dibebankan seperti checkout sukses. Lookup receipt, login dan beban registry masih perlu ditambahkan untuk sizing resource masing-masing.
- Lanes = `ceil(wire checkout × skew / (rate × 0,65 × 0,80))`. Satu writer kontrol yang lolos memakai nilai konservatif 92,333/s. Escrow menggunakan writer paling lambat dari run C-standard 500 VU yang memenuhi gate, 45,983/s. Budget efektif A/B adalah 40,011 dan 19,926 unit/s per lane. Cascade failover, contention silang dan registry tidak termodelkan oleh formula linear ini.

## Hitung ulang dari input proyek

| Kasus | Peak active | Arrival avg / peak / background per s | Logical / API RPS | Katalog / origin | Checkout baru + retry | Receipt lookup | Confirmed/s | Lane control / escrow |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 100.000 | 277,78 / 833,33 / 138,89 | 50.000 / 51.433,33 | 45.000 / 1.350 | 5.000 + 500 | 100 | 41,67 | 138 / 277 |
| B | 1.000.000 | 8.333,33 steady | 500.000 / 514.333,33 | 450.000 / 13.500 | 50.000 + 5.000 | 1.000 | 416,67 | 1.375 / 2.761 |
| Opening burst | 200.000 | 555,56 / 2.222,22 / 261,44 | 70.000 / 78.102,22 | 28.000 / 840 | 42.000 + 3.360 | 2.520 | 266,67 | 1.512 / 3.036 |
| Checkout-heavy | 400.000 | 555,56 / 2.222,22 / 261,44 | 400.000 / 549.822,22 | 40.000 / 4.000 | 360.000 + 90.000 | 57.600 | 333,33 | 16.871 / 33.876 |

A = `50.000 + 500 + 100 + 833,33`. B = `500.000 + 5.000 + 1.000 + 8.333,33`. Pada A/B enam checkout logis per sesi dengan probabilitas komit model 0,8333% per attempt menghasilkan 50.000/500.000 order dari 6 juta/60 juta logical attempt pada horizon tersebut. Opening burst memproyeksikan 18,9 juta attempt dan 120.000 order, checkout-heavy 162 juta dan 150.000. Hot SKU mendapat 1.250 / 12.500 / 25.200 / 270.000 checkout baru per detik. Hit ratio, konversi, retry, distribusi kunci dan jendela tetap asumsi sensitivitas, bukan observasi event pelanggan.

Hitung ulang independen cocok dengan JSON R28 pada 20 keluaran per skenario, termasuk arrival, demand, storage, jumlah lane dan WAL. Kode memodelkan dua lookup untuk kasus receipt tak pasti, sementara model C0–C10 memakai waiting-room polling luas. Estimasi lama 63.000/630.000 API RPS memakai 12.500/125.000 poll, tanpa login R28. Simpan model lama bersama asumsi aslinya. [Model C0–C10](../../results/scale-optimization/capacity.json) · [Model baru](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R28-one-million-model.json)

## Penyimpanan, jaringan dan headroom

- Payload satu event = `logical attempts × 2.048 B + confirmed orders × lines × 256 B`. Retention = 7 event × payload × 3 salinan. Lantai backup = 7 event × payload tanpa amplifikasi salinan. A/B memberi 258,59/2.585,86 GB replicated retention dan 86,20/861,95 GB backup payload. Opening/checkout-heavy memberi 814,14/6.970,52 GB replicated dan 271,38/2.323,51 GB backup. Default synchronous tidak menyimpan 2.048 B command untuk setiap attempt. Itu asumsi perencanaan, belum memasukkan indexes, header dan form WAL, banyak salinan archive, ruang restore atau pertumbuhan.
- WAL = `confirmed × 1.567,53 B`. Angka per order berasal dari selisih counter PostgreSQL pertama–terakhir dibagi order audit, dengan background WAL pada interval sampel. Peak writer A/B sekitar 0,065/0,653 MB/s dan dua peer 0,131/1,306 MB/s. Total commit WAL A/B 0,078/0,784 GB. Estimasi ini belum menanggung backlog/catch-up atau archive replication lain.
- API egress = `API RPS × 4.096 B`, sekitar 0,211/2,107 GB/s A/B. Ukuran payload bervariasi menurut endpoint. Hit asset CDN mengurangi traffic origin aset, sementara request/byte untuk katalog, auth dan checkout perlu pengukuran sendiri.
- Sensitivitas unit rate 50/100/150/250 per s menghasilkan control-equivalent lanes 254/127/85/51 pada A, dan 2.539/1.270/847/508 pada B. Headroom 80% setelah gagal dan tiga salinan adalah asumsi. Registry lanes bernilai null karena throughput registry belum diuji terpisah. Satu event tidak dapat disebar ke banyak writer tanpa model kepemilikan, routing dan konservasi stok.

## Batas pembuktian setiap komponen

| Komponen | Implementasi dan uji lokal | Proyeksi atau rancangan cloud |
|---|---|---|
| Ingress dan Express | Nginx tunggal, dua backend awal, siklus CPU 2→3→2 dan throughput fixture. | Jumlah backend untuk target belum dihitung karena sustainable RPS per backend, latency budget, role mix dan sender berbeda. Managed ingress/auto placement multi-host adalah rancangan. |
| PostgreSQL writer dan reader | Primary tunggal/default dan R1, tambahan R2/R3 opsional, cache katalog eksperimental. Read fan-out teruji lokal. | Lane hitung, distribusi database lintas failure domain, kapasitas slot dan pooling cloud memerlukan benchmark. Replica tidak menerima checkout write. |
| Escrow, registry dan queue | Fixture lokal correctness/recovery dan matriks kinerja. Kandidat escrow tidak lolos adopsi. Queue opt-in dan cache katalog terpisah diuji. | Ownership, routing, shared registry, queue durability, multi-AZ/region dan skew global masih desain/perhitungan. |
| Redis session | Shared session lokal, continuity dan fail-closed diuji. | Capacity autentikasi, TTL dan hit/retry pada jutaan user serta failover durable belum teruji. |
| CDN dan storage | MinIO tunggal, dua edge lokal, checksum dan cache state terukur pada workload aset. | Catalog hit 97%/90% dan staleness 1–2 s adalah asumsi. Regional edge, DNS steering dan sizing origin belum dibuktikan. |
| Backup dan failover | Drill volume/role dalam satu host serta archive fixture. | Pemisahan host/region, jaringan catch-up, offsite backup dan 80% kapasitas pasca kegagalan belum teruji. |
