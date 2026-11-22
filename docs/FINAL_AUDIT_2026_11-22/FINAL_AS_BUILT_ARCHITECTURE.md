# Arsitektur as-built Flash Sale

Baseline ini menjelaskan konfigurasi sumber yang dipertahankan dan perilaku yang didukung fixture lokal. Status container pada saat audit tidak diperiksa. P3, P4, dan P5 memakai lapisan Compose yang dapat dipilih. Proyek, port, profile, dan direktori data pada setiap run menentukan komponen yang hidup. [README](../../README.md) · [Compose utama](../../docker-compose.yml)

## Alur permintaan

~~~mermaid
flowchart LR
    Browser["Browser TEDUH / k6"] -->|HTTP loopback| Ingress["Nginx ingress"]
    Ingress -->|HTML dan shell UI| Frontend["Release frontend pada bind mount"]
    Ingress -->|/api/ · round-robin| App["Express · dua replika awal"]
    App -->|token ke sesi| Redis["Redis sesi demo"]
    App -->|login, checkout, receipt, audit| Writer["PostgreSQL primary"]
    App -->|katalog, bila layak| Read["R1 standby · R2/R3 opsional"]
    Writer -->|streaming WAL| Read
    Ingress -->|/assets/ dengan P5| Edge["Nginx edge 1 dan 2"]
    Edge -->|MISS / EXPIRED| Origin["MinIO origin"]
    Ingress -->|P2 assets / cadangan P5| App
    Ctrl["Operator dan controller di host"] -.->|observasi dan perubahan membership| App
    Ctrl -.->|probe / pengaturan replikasi| Read
    Writer -.->|P4 backup| Backup["Folder backup dan ledger fixture di host"]
~~~

## Matriks tanggung jawab

| Komponen | Tanggung jawab dan data | Batas dan bukti |
|---|---|---|
| Browser | HTML/CSS/JS TEDUH, katalog, login demo, alamat, keranjang, pembayaran simulasi, invoice, history dan monitor. Browser mengirim satu UUID idempotensi per intent dan menggunakan receipt writer. | HTML release dan monitor di-mount ke ingress. Source UI, builder versi, dan manifest aset tersimpan. [Frontend](../../frontend) · [Release builder](../../scripts/version-frontend.cjs) |
| Ingress | Satu Nginx 1.28 di loopback port default 8080. Serve HTML statis, proxy `/api/` ke `express_pool` dan muat include aset. Default upstream round-robin Nginx, Docker DNS `127.0.0.11` valid 3 s, passive health, error/timeout retry terbatas. | Tidak ada load balancer host kedua atau affinity sticky. Stub status internal terpisah. [Ingress](../../nginx/lb.conf) |
| Express | Aplikasi identik, jumlah awal 2, port internal 3000, pool per proses. Validasi sesi dan input, routing baca, transaksi dan receipt, metadata produk, audit, health dan aset cadangan. | Node 20 Alpine, proses non-root, SIGTERM drain setelah koneksi aktif ditangani. Docker memakai `/api/ready` untuk routing proses. `/api/health` menguji schema dan writer writable. `/api/session/ready` khusus Redis. [Dockerfile](../../backend/Dockerfile) · [Server](../../backend/src/api/server.js) |
| Redis sesi | Satu Redis 7 bersama backend. Cookie random `flash_demo` HttpOnly/SameSite Lax, hash token sebagai key, TTL default 3.600 s. Demo login memilih user seed dan memeriksa identitas pada writer. Middleware memastikan buyer, membatasi payload/history ke buyer itu dan menolak write saat sesi tidak tersedia. | Tmpfs, tanpa RDB/AOF. Backend berganti masih mengenali sesi selama Redis sehat. Redis mati memberi 503 pada jalur sesi. Restart dapat menghilangkan sesi. HTTPS cookie dapat dikonfigurasi. [Session store](../../backend/src/config/session-store.js) |
| Primary | PostgreSQL 16, satu writer di volume `primary-data`. Memegang stok, kuota, order, line, snapshot harga/alamat dan hash intent. Menjawab login, checkout, receipt dan fallback katalog. | `max_connections=100`, `max_wal_senders=8`, `wal_keep_size=128MB` pada base. Health menuntut role writable dengan koneksi TCP lokal. [Compose](../../docker-compose.yml) · [Schema](../../database/schema.sql) |
| Standby R1/R2/R3 | R1 permanen. R2/R3 opsional dengan profile `extra-readers` dan volume berbeda. Bootstrap `pg_basebackup`, `standby.signal` dan streaming WAL asinkron. | R1 dapat dipromosikan lewat fixture operator setelah fencing. Pembaca tambahan menambah kapasitas baca potensial dan biaya replikasi. [Overlay](../../docker-compose.p3.yml) · [Replica bootstrap](../../database/replica.sh) |
| Pool dan read router | Pool writer default 5 dan pool 3 per reader per backend. Acquisition timeout 1,5 s, statement timeout 3 s, lock timeout 2 s. Katalog rotasi di reader ber-role standby dengan eligible replay ketika posisi writer tersedia. Jika writer tidak dapat disampel, standby masih dapat menyajikan katalog tanpa jaminan batas lag. Fallback ke primary jika antrean pool di bawah 5, dengan header sumber dan lag jika tersedia. | Default batas replay 1 MiB. Pada dua backend, maksimum 10 koneksi app ke writer serta 6 ke satu reader. Pada enam backend, 30 writer dan 18 per reader. Ini batas pool, bukan kapasitas transaksi. [Pool dan routing](../../backend/src/config/db.js) |
| Controller backend | Proses host Node memantau Docker stats, headroom VM, koneksi, lock writer, catalog latency dan readiness. Otorisasi scope via project, port, label, status topology/DR lock. Ubah jumlah backend dengan Compose, tunggu readiness, keluarkan backend melalui SIGTERM drain. | Default 2–6, CPU rata-rata ≥75% untuk scale-out dan ≤25% untuk scale-in, dengan jendela 30 s / 180 s, cooldown 60 s / 120 s dan guard VM/memori <80%, koneksi writer <70 dan lock waiters <5. Scale-in juga memeriksa catalog latency <250 ms. CPU-only 2→3→2 terbukti. Tidak menjadi hop traffic atau promotor database. [Controller](../../scripts/scale-backends.cjs) |
| Controller reader | Mengukur kelayakan pembaca, katalog dan resource writer. Fixture dapat menambah/mengurangi R2/R3, prewarm dan membentuk ulang pool backend. | `--local` bersifat observasi untuk reader. Perubahan membership fixture bisa mengganggu routing singkat. Pembaca tambahan tidak menerima write. [Controller reader](../../scripts/scale-readers.cjs) |
| P4 dan P5 | P4 scheduler dan restore menggunakan filesystem/volume, P5 memakai object origin serta volume cache persisten. | Overlay opsional. Recovery fisik yang diuji memiliki konfigurasi fixture sendiri. [DR](P1_DRP_GAP_ANALYSIS.md) · [CDN](#p5--aset-origin-dan-edge) |

## P2 — topologi, konfigurasi dan failover

- Base memiliki lima definisi service dan **enam container** pada konfigurasi awal: ingress, dua Express, satu Redis, primary, R1. Diagram lima container mendokumentasikan tahap sebelum Redis. Network `app` menghubungkan ingress–backend. Network `db` internal untuk backend, PostgreSQL, Redis. P5 menambah network `assets` internal. PostgreSQL, Redis, dan Express tidak diekspos ke host pada base. [Compose](../../docker-compose.yml)
- `FLASH_PG_PASSWORD` diperlukan untuk PostgreSQL. `FLASH_PORT`/`FLASH_BACKEND_COUNT`/`FLASH_WRITER`/`FLASH_READERS` menentukan port, replika dan routing. `FLASH_R1_SOURCE` mengatur upstream standby. `SESSION_REDIS_URL`, `SESSION_TTL_SECONDS`, `SESSION_HTTPS` menentukan sesi. `FLASH_BACKUP_DIR` wajib bagi overlay P4, interval default 15 s. P5 memerlukan `FLASH_MINIO_USER` dan `FLASH_MINIO_PASSWORD`, serta memakai TTL, ukuran cache dan direktori snapshot yang dapat ditentukan. `.env.example` mendokumentasikan nama konfigurasi. [Konfigurasi contoh](../../.env.example) · [P4](../../docker-compose.p4.yml) · [P5](../../docker-compose.p5.yml)
- Primary, R1/R2/R3, restored/redundant, origin dan cache edge memakai named volume masing-masing. Frontend, audit SQL, skrip bootstrap, konfigurasi Nginx dan manifest dimount sesuai Compose. SQL init berjalan pada volume baru. Arsip skema lama membutuhkan pemetaan pembeli/alamat/harga dan audit yang belum dijalankan di baseline. [Batas migrasi](../../database/migration/README.md)
- Writer/standby menggunakan pemeriksaan role. Redis memakai `PING`. Backend hidup dapat terus memberi katalog dari reader saat writer berhenti, sedangkan operasi bisnis tetap bergantung pada writer dan, untuk checkout, sesi. R27 merekam dua identitas backend, failover satu backend, R1 berhenti dengan katalog fallback dan order tetap tersedia setelah primary container direkreasi. Kegagalan ingress tunggal memutus akses melalui port itu. Perpindahan writer adalah promosi manual setelah fencing atau restore dengan repointing dan rebuild standby. [Regresi P2](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R27-regression-verification.json)

## Kontrak checkout dan data

1. Browser memuat katalog dari `GET /api/products`. `POST /api/session/demo-login` memvalidasi buyer seed pada writer dan menulis sesi Redis. `GET /api/session/me` memuat profil/alamat, lalu browser menampilkan pilihan pembayaran simulasi. `GET /api/users` menampilkan ID/nama demo dari writer.
2. `POST /api/flashsale/checkout` membawa UUID v4 dan 1–8 produk berbeda. Backend mengambil buyer dari sesi; canonical payload/hash mengikat barang, jumlah dan pilihan checkout. Writer mengunci key, mengecek receipt, mengunci baris produk urut ID dan memvalidasi stok, periode, kuota, harga dan alamat authoritative.
3. Satu transaksi menyimpan order dan semua line sekaligus, mengurangi stok dan mengembalikan 201 setelah commit. Ulang payload yang sama menghasilkan 200 dengan receipt yang sama. Konflik key, kuota atau stok gagal menghasilkan penolakan bisnis; kegagalan pada salah satu line menggulung balik seluruh cart. `GET /api/flashsale/orders` dan `/orders/:idempotencyKey` membaca hasil dari writer. `/api/stats` dan `/api/monitor/summary` mereferensi data authoritative.
4. `/api/` diberi `Cache-Control: no-store`. Pilihan katalog cache TTL pendek, waiting room/queue, inline receipt, guarded SQL dan sharding punya flag/fixture sendiri. Redis Lua, RabbitMQ dan worker lama tetap dapat ditemukan sebagai sumber historis. Entrypoint base adalah `backend/src/api/server.js` dan tidak menjalankan layanan RabbitMQ/worker lama. [Server dan mode](../../backend/src/api/server.js) · [Transaksi](../../backend/src/api/checkout.js) · [Audit SQL](../../database/audit.sql)

## P5 — aset, origin dan edge

Jalur default P2 `/assets/` menuju Express. Overlay P5 memakai dua edge yang ditemukan lewat DNS Docker, dengan Express sebagai upstream backup. Setiap edge memiliki cache disk independen, cache-key URI, lock cache, default TTL 5 menit, batas default 100 MB dan inactivity 30 menit. Edge menolak namespace di luar allowlist dan tidak meneruskan cookie/Authorization ke MinIO. Header cache berasal dari `$upstream_cache_status`. Job `asset-admin` mengunggah dan memverifikasi SHA-256 pada bucket `assets` yang dapat diunduh di jaringan internal. Namespace mencakup gambar produk, logo/branding, banner dan 10 bundle CSS/JS berversi atau ber-hash dari 28 entri manifest. HTML tetap shell yang menunjuk versi aset. [Edge](../../nginx/cdn.conf) · [Upstream dan fallback](../../nginx/edge-upstream.conf) · [Aset admin](../../scripts/init-minio.sh)

| VU aset, 20 s | Express RPS / p95 ms / error | CDN RPS / p95 ms / error |
|---:|---:|---:|
| 10 | 47,52 / 23,54 / 0% | 48,92 / 7,98 / 0% |
| 100 | 464,49 / 42,21 / 0% | 482,82 / 17,56 / 0% |
| 500 | 1.536,81 / 436,08 / 0,90% | 2.315,63 / 63,26 / 0,57% |
| 1.000 | 1.506,64 / 1.225,45 / 3,88% | 3.733,45 / 186,69 / 1,35% |

Angka menggunakan k6 per tier R27 pada skrip dan URL aset yang sama, direct dulu dan cache hangat kemudian. P99 tier 1.000 turun dari 1.454,29 ke 325,18 ms. Ini satu urutan pengukuran per tier, dengan semua komponen pada satu host. Hitung ulang edge access log menghasilkan 134.703 HIT dan 96 GET origin sukses saat MISS/EXPIRED. Kedua edge masing-masing menunjukkan MISS→HIT untuk aset probe ber-hash sama. Satu edge mati berpindah ke edge lain. Origin mati masih melayani aset hangat; probe aset tidak tersedia mendapat 404 via Express. Kedua edge mati tetap dapat melayani aset versi lama yang tersedia di Express. Aset baru yang hanya di origin tidak tercakup fallback. Uji versi v1/v2, TTL 3 s, cache 1 MB dan snapshot/restore ke bucket uji mendukung invalidasi berbasis URL, expiry dan eviksi. Mixed 30 VU aset dan 10 VU checkout selama 20 s merekonsiliasi 930 HTTP 201 dengan 930 order. [Observasi dan JSON P5 R27](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/regressions/fs-rebuild-r4-f4a91c2e-p5) · [Skrip workload](../../tests/cdn-stress-test.js)

README masih mengatakan dua edge mati menyebabkan outage aset. Implementasi dan uji R27 membuktikan fallback pada aset probe yang tersedia di Express. Tes kebijakan ingress dari fixture lain mengharapkan 502/503 untuk kondisi yang tidak memiliki upstream usable; konteks masing-masing harus diperjelas. CDN lintas wilayah, failover ingress lintas host dan GeoDNS belum diterapkan. [README](../../README.md) · [Tes kebijakan](../../tests/p5-ingress-policy.cjs)
