# Kesenjangan arsitektur P1 terhadap implementasi akhir

Sumber desain awal adalah spesifikasi v1.3 dan DRP v1.1 tanggal 7 November 2026 dari checkout arsip `flashsale`. File `docs/P1_Spesifikasi_Arsitektur_FlashSale_v2.3.docx` di workspace ini adalah baseline rebuild yang lebih baru. Perbedaan versi penting karena checkout multi-item sudah muncul pada v2.3. [Spesifikasi awal](../../../flashsale/docs/revisi/Pertemuan_1/Spesifikasi_Arsitektur_P1.docx) · [DRP awal](../../../flashsale/docs/revisi/Pertemuan_1/DRP_Awal_P1.docx) · [P1 v2.3](../P1_Spesifikasi_Arsitektur_FlashSale_v2.3.docx)

| Aspek desain awal | Final yang dipertahankan | Implikasi untuk bab dan diagram |
|---|---|---|
| P1 localhost, satu Express dan UI HTML/CSS/JS ringan | TEDUH tetap frontend HTML/CSS/JS, dengan release shell, modul storefront, halaman monitor dan aset berversi. Nginx serve shell. | Tampilkan browser mengambil API dan aset lewat jalur berbeda. Cantumkan checkout dan invoice sebagai alur utama. |
| Checkout satu SKU, POST /checkout, GET /products, /orders/:id, /health dan /stats | Namespace `/api/`, cart maksimum delapan produk, checkout sinkron, receipt by UUID v4, histori buyer dan audit current schema. | Perbarui tabel endpoint, payload, hasil 201/200/409, validasi dan transisi status. |
| Autentikasi produksi dan multi-item di luar scope | Multi-item diimplementasikan. Pemilih demo identity membuat sesi Redis, alamat ditentukan server, pembayaran simulasi. | Label login demo dengan batas tiga seeded user pada default. Jelaskan TTL, kegagalan Redis dan cookie antar-backend. |
| Primary write + async hot standby katalog | Satu writer, R1 permanen, R2/R3 opsional. Read router di setiap Express memilih standby yang layak. | Panah writer→standby adalah WAL, panah backend→standby adalah read. Bedakan fallback baca, writer repoint dan promosi. |
| P2 Nginx + dua Express statis; lima container | Base kini enam container dengan Redis. Satu ingress memakai DNS dinamis dan round-robin. | Label jumlah definisi layanan dan jumlah container. Tampilkan Redis di jaringan internal. |
| P3 controller 2–6, probe management port 3001 dan update upstream | Controller Node terpisah di host; Docker stats, role dan guard. Probe API membedakan proses, writer dan sesi. Nginx menemukan replika via DNS. | Ubah posisi controller keluar dari jalur HTTP. Tunjukkan metrik→keputusan→Compose→routing. Beri anotasi batas 2–6 vs siklus yang terbukti. |
| P4 backup logis rutin dan recovery manual | Scheduler dump, promosi operator, dan fixture fisik T02/T03 + ACK replay. | Tampilkan jalur pemulihan yang berbeda, volume baru, fencing, re-point, rebuild dan invariant. |
| P5 storage/edge sebagai rencana | MinIO dan dua edge Nginx lokal dengan cache independen, fallback ke asset Express bila tersedia. | Tunjukkan uploader, cache miss ke origin, HIT dari disk, TTL, versi dan fallback. Tempatkan region/cloud pada gambar target. |

Sumber keputusan final terdapat di Compose utama dan overlay, routing backend, checkout, dan release builder. [As-built dan bukti per komponen](FINAL_AS_BUILT_ARCHITECTURE.md)

## Kronologi perubahan

| Tahap | Perubahan aktual atau eksperimen |
|---|---|
| P1 7 November | Spesifikasi dan DRP menetapkan prototipe, primary–standby asinkron, tahan oversell, retry idempoten, dan target 300 s/60 s. P2–P5 masih rencana di dokumen ini. |
| Rebuild v2.3/v2.4 | Skema baru dengan orders/order_items, harga/total/alamat snapshot, pembeli demo, frontend TEDUH dan checkout simulasi. Volume legacy memiliki kontrak lama. P2 membangun topologi lima container sebelum tambahan Redis. P3 memberi probe, pool, standby tambahan dan controller. P4 mencatat dump restore dan promosi. P5 memakai MinIO dan edge. |
| Engineering awal / R1 dan R0–R8 di R2 | Session bootstrap bounded, Redis shared fail-closed, profiling dan logging, benchmark H/F terpisah, drain dan lifecycle CPU. R1 pada folder R2 adalah checkpoint atribusi, sedangkan rangkaian R2 adalah paket R0–R8. Kandidat ingress pasif dan inline receipt tidak default. |
| C0–C10, 21 November | Session Redis, receipt dan address ownership, versioning bundel, P4 PITR + replay fixture, dan regresi yang dipisahkan. Stage C product-owner 2PC, antrean dan cache katalog opt-in diuji. |
| R3, R9–R17 | A/C terukur 120 s, telemetry pool/lock dan path pembanding Windows/private; default tetap pool 5 dan SQL sinkron. Guarded SQL diuji di fixture. C auto yang lulus tetap dua backend. |
| R4, R18–R28 | Stratified C, read fan-out, escrow terisolasi, writer C sementara, restore A/B dan pembandingan 30 pasang. Tidak ada perubahan keputusan topologi default. |

[R0–R8](../Revisi_P3_R2_2026-11-22/evidence/FINAL_DECISION.md) · [C0–C10](../../results/engineering-cycle-20261121-c5bea330/FINAL_ACCEPTANCE.md) · [R3](../Revisi_P3_R3_2026_11-22%20-%201/ADOPTION_DECISION.md) · [R4](../Revisi_P3_R4_2026_11-22/R4_ADOPTION_DECISION.md)

## Pemeriksaan diagram

- `FlashSale_Arsitektur_P1-P5_v2.3_Editable.drawio` dan `P2_Arsitektur_Container_v1.2_Editable.drawio` menyimpan snapshot tahapan lama. Padankan klaim lima container dengan tanggal. `FlashSale_Implementation_v2.4_Editable.drawio` belum memuat Redis.
- `P3_Arsitektur_Stress_Test_Autoscaling_v1.2_Editable.drawio` menyebut “Admission Control” pada ingress. Base `lb.conf` menerapkan routing dan batas request teknis. Waiting room adalah eksperimen aplikasi dengan flag sendiri. Pisahkan control plane backend/reader serta label 2–6 maksimum desain dan 2→3→2 siklus terbaru.
- `P4_Arsitektur_Disaster_Recovery_v1.2_Editable.drawio` menulis pg_dump sekitar 60 s serta menampilkan T01/T02. Tambah 15 s cadence default, overlay fisik, T03, ACK gap sebelum/selesai replay dan backup lokal. Jaga diagram logis sebagai jalur yang berbeda.
- `FlashSale_Arsitektur_P1-P5_v2.4_Editable.drawio` sudah memisahkan controller dan jalur data. Diagram revisi `current-topology.drawio` menambah Redis. Gunakan satu nomenklatur final untuk semua gambar semester.
- Diagram `candidate-write-partitioning.drawio` adalah product-owner 2PC. Diagram target cloud dan diagram escrow R4 membutuhkan caption “eksperimen” atau “rancangan”. Jangan menempatkan registry dan beberapa writer di diagram deployment default.
- `P5_Arsitektur_File_Management_CDN_v1.2_Editable.drawio` perlu menampilkan pemasukan file dari job operator, HTTPS/geo sebagai target, branding/bundle dan fallback aset terbatas. Pemisahan aplikasi dan aset mengikuti lokasi /api/ versus /assets/ pada ingress.

Pemeriksaan membaca label XML dan halaman Draw.io, serta source DOT yang relevan. Render halaman Word dan tata letak gambar tertanam belum diperiksa. [Diagram lokal](../diagrams) · [Arsitektur escrow R4](../Revisi_P3_R4_2026_11-22/R4_ARCHITECTURE_DECISION.md)
