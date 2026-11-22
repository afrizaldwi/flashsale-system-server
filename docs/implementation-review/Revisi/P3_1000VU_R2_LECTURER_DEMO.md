# Demo Praktikum P3 — beban autentikasi 1.000 VU

Gunakan fixture Docker Compose dengan data sintetis dan port loopback. Mulai dari bukti 10 VU, lalu buka tabel 100, 250, 500, 750, dan 1.000 VU. Cocokkan setiap angka dengan ringkasan k6 dan jumlah order yang tersimpan di PostgreSQL. Tunjukkan juga uji stok 50 unit untuk 500 percobaan pembelian. Setiap order baru harus punya satu kunci idempotensi, dua barang sesuai keranjang pada skenario P3, total yang benar, dan pembayaran simulasi. [Matriks percobaan](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/trials/TRIALS.md), [ringkasan stok terbatas](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/baseline/limited-stock.json)

| Langkah | Endpoint | Bukti |
| --- | --- | --- |
| Login pembeli demo | `POST /api/session/demo-login` | Cookie sesi diterima dan sesi tersimpan di Redis |
| Periksa sesi | `GET /api/session/me` | Identitas pembeli sesuai pada jalur autentikasi |
| Lihat katalog | `GET /api/products` | Status dan waktu respons katalog |
| Checkout dua produk | `POST /api/flashsale/checkout` | HTTP 201 dengan order berstatus `CONFIRMED`, lalu rekonsiliasi ke writer |
| Lihat ulang order | `GET /api/flashsale/orders/{key}` | Order milik pembeli dapat ditemukan lewat kunci idempotensi |

Pada H, k6 memakai 1.000 VU konstan selama 60 detik. Campuran nominalnya 10% katalog dan 90% checkout. Login pertama terjadi di dalam alur checkout dan tidak ada jeda antariterasi. Pada F, 1.000 VU aktif selama 60 detik dengan jeda 2,75–3,75 detik, sesi yang dipakai ulang, dan kedatangan pembeli bertahap. Tampilkan hasil kedua skenario pada baris masing-masing. Jelaskan jumlah request yang tiba, persentase error, p95 checkout, dan berapa **order baru yang benar-benar tersimpan per detik**. HTTP 202 dan 429, replay, dan SOLD_OUT dilaporkan terpisah. [Kriteria F](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/baseline/F_ACCEPTANCE_POLICY.md), [hasil final](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/R6.md)

Untuk autoscaling, buka urutan log 2→3→2 bersamaan dengan identitas backend yang dirutekan Nginx. Bandingkan keputusan controller pada uji CPU dan checkout. Untuk pemulihan, tampilkan RTO, RPO pada batas insiden, jumlah ACK yang hilang sebelum replay, dan hasil rekonsiliasi. [Autoscaling](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/R5.md), [regresi P1–P5](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/R7.md)

Satu VU bisa melakukan banyak request. Satu host pengujian tidak cukup untuk menyimpulkan kapasitas satu juta pengguna atau ketahanan terhadap kehilangan seluruh host. [Keputusan adopsi](P3_1000VU_R2_ADOPTION_DECISION.md)
