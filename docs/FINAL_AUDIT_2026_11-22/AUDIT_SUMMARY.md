# Audit akhir Flash Sale E-Commerce P1–P5

**Baseline audit 22 November 2026.** Deployment yang dipertahankan adalah aplikasi TEDUH pada satu host Docker dengan satu Nginx ingress, dua backend Express awal, Redis untuk sesi demo, satu PostgreSQL writer dan satu standby baca permanen. Overlay P3 menambah opsi pembaca dan controller yang dijalankan dari host. P4 menyediakan backup dan jalur pemulihan operator. P5 menambahkan MinIO dan dua cache Nginx. Checkout default bersifat sinkron, atomik untuk satu keranjang, dan menggunakan satu writer. Buyer-affinity escrow, product-owner 2PC dan waiting room tetap eksperimen. [Arsitektur aktual](FINAL_AS_BUILT_ARCHITECTURE.md)

| Pertemuan | Status audit | Dasar keputusan |
|---|---|---|
| P1 | PARTIAL | Prototipe, transaksi, DRP, dan bukti browser tersedia. Spesifikasi awal dan diagram masih perlu diselaraskan dengan login Redis, kontrak API multi-item, dan batas deployment. Kesiapan menjelaskan diagram saat demo belum terverifikasi. |
| P2 | PASS | 12 pemeriksaan fixture terbaru mendukung routing dua backend, primary writable, standby read-only, fallback baca dan persistensi order saat primary container dibuat ulang. Failover writer memerlukan prosedur P4. |
| P3 | PARTIAL | R3 A fixed dan C automatic lulus 2/2 pada 1.000 VU, dengan C automatic tetap pada dua backend. R4 R20 C fixed stratified lulus 3/3 pada 1.000 VU. R25 matched A dan C standard hanya lulus 1/2 per arsitektur pada tier itu. Strict H dan hot-cart 1.000 VU gagal. |
| P4 | PARTIAL | T01/T02/T03 R4 memenuhi timing lokal dengan RTO 12,680 / 22,281 / 21,701 s dan RPO boundary 3,897 / 5,396 / 5,156 s. T02/T03 masing-masing memerlukan replay 15 ACK. Kehilangan host/backup dan pemulihan accepted pending commands belum dibuktikan untuk baseline. |
| P5 | PASS | Fungsi lokal MinIO, dua edge, hash, MISS/HIT/EXPIRED, versi baru, eviksi, snapshot aset dan jalur fallback teruji. Benchmark URL aset yang sama menunjukkan perbaikan lokal. Distribusi lintas wilayah masih rancangan. |

Status merupakan penilaian audit atas tugas dan kritik yang ditemukan. Dokumen penilaian resmi dosen atau konfirmasi kelulusan demo langsung tidak tersedia. Penilaian historis per fixture tetap berlaku pada lingkup masing-masing. [Status dan persyaratan](MEETING_STATUS_MATRIX.md) · [Transkrip dosen](LECTURER_REQUIREMENTS_TRACEABILITY.md)

## Perubahan yang menentukan baseline

- P1 awal merencanakan checkout satu produk dan primary–standby. Implementasi akhir menambah keranjang multi-item, batas stok per pembeli, harga/alamat snapshot, histori/invoice, login demo dengan cookie dan sesi bersama Redis. Pembayaran disimulasikan. [Perbandingan desain](P1_ARCHITECTURE_GAP_ANALYSIS.md)
- Nginx membagi request. Controller P3 mengamati telemetri dan mengubah jumlah replika Express dengan guard. Siklus CPU 2→3→2 terbukti secara terpisah. Checkout hot-cart memakai writer yang sama, dan tiga backend justru menurunkan throughput pada kedua seed R26. Pembaca tambahan menyebar katalog dan menambah fan-out WAL. [Bukti performa](PERFORMANCE_EVIDENCE_AUDIT.md)
- Backup logis berchecksum dan promosi manual tetap tersedia. Drill fisik T02/T03 memakai base yang diverifikasi, WAL, titik restore, volume baru dan ledger eksternal untuk menutup selisih receipt. Skenario R4 escrow A dan B masing-masing diuji pada satu writer dengan peer serta registry tetap tersedia. [Bukti pemulihan](P1_DRP_GAP_ANALYSIS.md)
- P5 melayani gambar produk, branding, banner dan CSS/JS versi tertentu melalui dua edge. Express menjadi upstream cadangan bagi aset yang tersedia lokal. Jalur API tetap melalui pool backend. [Bukti CDN lokal](FINAL_AS_BUILT_ARCHITECTURE.md#p5--aset-origin-dan-edge)
- Model R28 menghasilkan **51.433** peak API request/s untuk satu juta pengunjung dalam satu jam dan **514.333** untuk satu juta pengguna aktif bersamaan selama plateau 20 menit. Angka berasal dari asumsi arrival, mix, retry dan lookup receipt. Kapasitas satu juta belum pernah diuji. [Hitung ulang kapasitas](ONE_MILLION_CAPACITY_AUDIT.md)

## Batas verifikasi dan revisi

Audit membaca file sumber, ekstrak teks DOCX, XML diagram, transkrip dan artefak lokal. Tidak ada pengujian beban atau pemulihan yang dijalankan. Git tidak mengenali snapshot ini sebagai repository, sehingga baseline menggunakan path, hash yang tersedia dan manifest run. Status deployment berjalan, backup di luar host, keamanan sesi produksi, konsistensi lintas host, kapasitas registry dan penerimaan dosen tetap di luar bukti yang dapat dikonfirmasi. [Inventaris dan keterbatasan](EVIDENCE_INVENTORY.md)

Urutan revisi yang disarankan adalah **spesifikasi dan diagram P1 → spesifikasi, diagram dan laporan P2 → spesifikasi, diagram dan laporan P3 → DRP P1 lalu spesifikasi, diagram dan laporan P4 → spesifikasi, diagram dan laporan P5 → laporan ringkas P1 dan dokumen implementasi lintas pertemuan**. Pertahankan dokumen historis sebagai versi arsip dengan tanggal dan run ID. [Rencana revisi dokumen](DOCUMENTATION_REVISION_PLAN.md)
