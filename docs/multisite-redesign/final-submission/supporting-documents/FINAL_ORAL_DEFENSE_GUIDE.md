# Panduan Persiapan Sidang Lisan (Oral Defense Q&A Guide) — TEDUH Elastic Multi-Site

Disusun khusus untuk Kelompok 1 (**Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho**) guna menghadapi sesi tanya-jawab dosen (**Pak Yasin**) pada Presentasi/Sidang Akhir Mata Kuliah **Cloud Computing** (UIN Sunan Ampel Surabaya). Berisi **`64` pertanyaan konseptual, teknis, arsitektural, dan investigatif** beserta jawaban tegas yang bertumpu pada kode & data terukur.

---

## Topik 1 — Proses Bisnis Flash Sale & Batasan Ruang Lingkup (P1)

**Q1. Mengapa desain infrastruktur TEDUH dimulai dari proses bisnis, bukan langsung memilih teknologi cloud?**  
**Jawaban:** Karena setiap mekanisme teknis harus melayani aturan bisnis yang sebenarnya: katalog dibaca ribuan pengguna sekaligus (*read-heavy*), sementara saat flash sale dibuka transaksi checkout harus atomik memotong stok terbatas (`940` unit total, kuota per pembeli, payment idempoten). Pemetaan bisnis memisahkan jalur baca longgar (`CDN` + `Redis Cache` + `Pgpool standby`) dari jalur tulis ketat (`PRIMARY` shard lokal + `Idempotency-Key` berpartisi) dan menghindari over-engineering fitur non-inti (OAuth eksternal atau payment gateway nyata). *(Ref: `01_ARCHITECTURE_SPECIFICATION.md`, `backend/src/api/multisite-shard-router.js`)*

**Q2. Mengapa alamat pengiriman di checkout bersifat *read-only snapshot* bukan formulir edit bebas di halaman checkout?**  
**Jawaban:** Pada pertemuan P1 ditetapkan batasan ruang lingkup agar fokus tetap pada komputasi awan, transaksi atomik, dan ketahanan bencana tanpa memperluas CRUD manajemen profil kompleks. Backend mengambil `default_address` dari shard pemilik pembeli saat transaksi berlangsung dan menyimpannya ke kolom `orders.delivery_address` sehingga riwayat faktur tidak berubah walau data master diubah kemudian hari.

**Q3. Mengapa metode pembayaran disimulasikan (`QRIS`, `BANK_TRANSFER`, `E_WALLET`) dan bagaimana mencegah manipulasi harga dari sisi klien?**  
**Jawaban:** Pembayaran eksternal berada di luar cakupan tugas Cloud Computing (`SIMULATED_PAID`), namun backend sama sekali tidak mempercayai subtotal dari browser: PostgreSQL mengunci baris produk (`FOR UPDATE`), membaca `price` otoritatif di DB, memvalidasi kuota `max_per_user`, lalu menghitung total harga di sisi server.

**Q4. Apa arti dari total stok awal `940` unit? Bagaimana distribusinya across shard `A, B, C`?**  
**Jawaban:** Terdapat `8` SKU kanonik berjumlah `940` unit (`SKU1=200`, `SKU2=50`, `SKU3=300`, `SKU4=120`, `SKU5=90`, `SKU6=40`, `SKU7=80`, `SKU8=60`). Saat default `3` shard (`A, B, C`), hak belanja disjoin dibagi `A:315`, `B:314`, `C:311` (contoh SKU 1: `A:67, B:67, C:66`).

**Q5. Mengapa tidak menggunakan distributed 2-Phase Commit (2PC) lintas shard agar stok SKU dibagi dalam satu baris global?**  
**Jawaban:** 2PC sinkron antar node saat flash sale memicu kunci terdistribusi berantai yang latensinya meledak dan rapuh terhadap kegagalan parsial (*coordinator blocking*). Dengan **escrow hak disjoin per shard** dan fungsi **redistribusi asinkron dua fase** (`rebalanceSkewedStock`), checkout hanya menyentuh satu shard pemilik pembeli secara lokal.

**Q6. Apa bedanya respons `409 LOCAL_STOCK_UNAVAILABLE` dengan `409 SOLD_OUT`?**  
**Jawaban:** `SOLD_OUT` berarti stok global di seluruh shard benar-benar habis (`0`), sedangkan `LOCAL_STOCK_UNAVAILABLE` memberitahu secara jujur bahwa jatah hak pada shard lokal pembeli habis sementara shard lain masih memiliki unit sehingga pembeli tidak dibohongi dan sistem tahu kapan perlu memicu `rebalanceSkewedStock()`. *(Ref: `verify-c4.cjs`, `r2-verification.json`)*

---

## Topik 2 — Docker, Kontainerisasi, Envelope RAM & Jaringan (P2)

**Q7. Berapa persisnya jumlah kontainer dan konsumsi batas RAM default `N=3` di laptop pengujian?**  
**Jawaban:** Default `N=3` menjalankan **`31` kontainer panjang-umur** (`14` Jakarta + `14` Surabaya + `3` Recovery Zone: `global-router`, `redis-sentinel-r`, `recovery-backup`, ditambah `asset-admin` yang berjalan sesuai kebutuhan), dengan total `mem_limit` Compose **`5,632 MiB` (`5.50 GiB`)** dari `15.48 GiB` alokasi WSL2 Docker. *(Ref: `docker-compose.yml`, `03_MULTI_SITE_TOPOLOGY.md`)*

**Q8. Mengapa jumlah Pgpool-II harus `6` (`pool-{a,b,c}-{j,s}`) dan bukan cuma `1` global Pgpool?**  
**Jawaban:** Karena setiap situs (Jakarta dan Surabaya) memiliki segmen jaringan lokal (`j-app`/`j-data` dan `s-app`/`s-data`) dan situs harus bisa beroperasi independen ketika situs seberang padam total. Bila satu situs hanya bergantung pada Pgpool situs lain, kegagalan satu situs ikut memutus seluruh pembacaan dan penulisan ke shard yang primary-nya berada di situs hidup.

**Q9. Sebutkan `11` jaringan Docker terisolasi di TEDUH Revision 2 dan tujuannya!**  
**Jawaban:** Jaringan ingress global (`global-ingress`), jaringan lokal Jakarta (`j-app`, `j-data`, `j-assets`), jaringan lokal Surabaya (`s-app`, `s-data`, `s-assets`), tautan lintas situs terbatas (`xsite-db`, `xsite-session`, `xsite-assets`), dan jaringan kontrol pemulihan (`recovery-net`). Tujuannya membatasi radius dampak kegagalan sekaligus mengontrol pemutusan jaringan saat uji isolasi (`DR-R4-NET-ISOLATE`, `37` titik putus).

**Q10. Apakah topologi dual-site Jakarta dan Surabaya di laptop ini benar-benar tahan bencana fisik gedung terbakar?**  
**Jawaban:** **Tidak.** Secara jujur keduanya hanya **simulasi kegagalan logis** (*logical failure domains*) yang berbagi 1 CPU, RAM, dan SSD NVMe host Windows 11 (`Intel i5-12450HX`). Manfaatnya memvalidasi alur replikasi, fencing, routing, dan DRP secara deterministik sebelum diterapkan ke dua Region cloud terpisah secara fisik.

**Q11. Bagaimana mengisolasi agar proyek lama `rapid-mind` dan `manajemen-kost` tidak pernah tersentuh?**  
**Jawaban:** Semua skrip kontrol (`stack.cjs`, `topology.cjs`, `verify-r4-dr.cjs`) memeriksa daftar pengecualian `PROTECTED_PROJECTS = new Set(['rapid-mind', 'manajemen-kost'])`, menamai ulang seluruh resource di bawah namespace `teduh-multisite` (atau `teduh-ms-r4` khusus fixture R4), serta memverifikasi di C0/Z0/Z5 bahwa `10` kontainer proyek terlindung tetap utuh.

**Q12. Mengapa `docker-compose.yml` sekarang langsung menjalankan arsitektur Multi-Site Revision 2 sebagai default?**  
**Jawaban:** Agar tidak terjadi ketidaksinkronan antara dokumen arsitektur final dengan perintah default (`stack.cjs up` / `docker compose`). Manifes historis versi tunggal lama tetap disimpan terarsip tanpa dijadikan default.

---

## Topik 3 — Database Write Sharding & Partisi Idempotency (P2 & P3)

**Q13. Bagaimana rumus pemetaan pembeli ke shard tanpa memerlukan lookup ke database pusat?**  
**Jawaban:** `buyerBucket = (buyer_id * 37) % 4096`, lalu diindeks ke array `manifest.buyerBuckets[buyerBucket]` di memori proses Node.js (`O(1)` tanpa query DB/Redis tambahan). *(Ref: `multisite-shard-router.js`)*

**Q14. Mengapa pemetaan `Idempotency-Key` menggunakan SHA-256 mod `4096` terpisah dari `buyerBuckets`?**  
**Jawaban:** Agar seorang penyerang atau bug klien yang mengirim UUID sama untuk dua akun pembeli berbeda (misal buyer A di Shard A dan buyer B di Shard C) tetap membentur satu `keyOwner` deterministik tunggal (`key_bindings`) dan ditolak **`409 IDEMPOTENCY_CONFLICT`**. Ini menegakkan keunikan key **global** tanpa single-point-of-failure tabel pusat.

**Q15. Jalur mana yang memakan 1 TX vs 2 langkah (`pre-reserve` + `commit`) pada checkout `Cand 4a`?**  
**Jawaban:** Ketika `keyOwner == buyerOwner` (~`33.3%` kasus pada `3` shard), klaim key dan transaksi bisnis digabung dalam **1 ACID transaction** via `writerPools`. Saat `keyOwner != buyerOwner` (~`66.7%` kasus), backend melakukan pra-reservasi `INSERT ... ON CONFLICT DO UPDATE` ke `keyOwner` memakai **`keyPools` (`max=4`)** terlebih dahulu sebelum mengeksekusi transaksi lokal di `buyerOwner`.

**Q16. Apa peran kolom `orders.id` berbasis blok `10^12` dan `receipt_id` UUID?**  
**Jawaban:** Setiap shard diberi offset sekuens berbeda (`Shard A: 1e12+1..`, `B: 2e12+1..`, `C: 3e12+1..`, `D: 4e12+1..`) sehingga primary key `orders.id` unik mutlak di seluruh cluster tanpa koordinator ID eksternal.

**Q17. Bagaimana menghindari deadlock saat pengguna memesan multi-item (`1–8 SKU`) sekaligus?**  
**Jawaban:** Setiap array item keranjang selalu diurutkan ascending menurut `product_id` sebelum menjalankan `SELECT ... FOR UPDATE` pada tabel `products`, ditambah `pg_advisory_xact_lock` pada `(buyer_id, key_hash)` sehingga tidak pernah terjadi siklus kunci silang (*lock ordering inversion*).

**Q18. Apa arti kode status HTTP `503 CHECKOUT_IN_DOUBT`?**  
**Jawaban:** Ketika pra-reservasi idempotency atau transaksi mengalami putus koneksi tepat saat fase commit sehingga klien tidak menerima kepastian ACK commit, klien diarahkan untuk **mengulang dengan `Idempotency-Key` dan payload yang sama persis** agar menerima `200 DUPLICATE` struk asli atau melanjutkan eksekusi bila benar-benar belum commit.

---

## Topik 4 — Read/Write Separation via Pgpool-II & Redis Cache/Session (P2 & P5)

**Q19. Bagaimana kita membuktikan `GET /api/products` benar-benar masuk ke Postgres Standby, bukan numpang di Primary?**  
**Jawaban:** Pada uji C3 (`verify-c3.cjs`), dilakukan `15` kueri via alias pool `teduh-catalog` dan `15` kueri via `teduh-writer` sambil memeriksa `SELECT inet_server_addr()`. Seluruh `15/15` kueri catalog tepat mengarah ke IP container standby masing-masing situs, sedangkan `15/15` kueri writer menuju primary masing-masing shard.

**Q20. Mengapa kita tidak mengaktifkan `memory_cache_enabled = on` di Pgpool-II untuk menghemat kueri?**  
**Jawaban:** Cache kueri SQL pada Pgpool berisiko menyajikan stok produk yang basi saat transaksi flash sale mutakhir berkecepatan tinggi berlangsung (`stale read` antar replika). Kami mematikannya (`memory_cache_enabled = off`) dan menempatkan cache katalog berdurasi singkat terukur (**TTL `500 ms`** + *singleflight* anti-stampede) secara eksplisit pada `redis-cache-{j,s}` hanya untuk endpoint katalog read-only.

**Q21. Apa konfigurasi proses Pgpool-II yang berjalan saat ini?**  
**Jawaban:** Pgpool-II v4.6.1 berjalan pada port `5432` dengan `process_management_mode = dynamic`, `num_init_children = 64`, `min_spare_children = 12`, `max_spare_children = 24`, `max_pool = 2`, sedangkan PostgreSQL menyetel `max_connections = 150`. *(Ref: `infra/pgpool/entrypoint.sh`)*

**Q22. Bagaimana sesi pelanggan bertahan jika `backend-j-1` mati mendadak di tengah checkout atau setelah login?**  
**Jawaban:** Express bersifat *stateless*: cookie `flash_demo` menyimpan ID sesi bertanda tangan yang datanya berada di **`redis-session-j` (primary)** / **`redis-session-s` (replika)** dalam pengawasan **3 Redis Sentinel (`j, s, r`, master name `teduh-sessions`, quorum `2`)**. Saat `backend-j-1` mati, Nginx mengarahkan ulang dalam `max_fails=1 fail_timeout=5s` ke `backend-j-2` atau situs Surabaya tanpa pernah meminta user login ulang.

**Q23. Bug apa yang pernah ditemukan pada Redis Sentinel `redis@4.7.1` saat failover `redis-session-j`?**  
**Jawaban:** Driver Node `redis@4.7.1` saat pertama kali diuji pada C5 mengalami gantung DNS (`+tilt` IP/hostname) serta pergeseran IPAM Docker pada C9. Solusinya memaksa resolusi IPv4 eksplisit (`resolve-hostnames no` di Sentinel conf, memakai IP kontainer aktual, dan penyelarasan IPAM pada startup) sehingga failover otomatis Sentinel turun menjadi **`6,528 ms` (`~6.5 detik`)**.

**Q24. Apa batas dari `redis-cache` TTL `500 ms` jika terjadi badai trafik ke halaman katalog?**  
**Jawaban:** Jika `1.000` user memukul API tepat di milidetik kedaluwarsa yang sama (*cache stampede*), mekanisme **request coalescing (`20` request konkuren = `1` query SQL + `19` hit terkoalesensi di C5)** menahan lonjakan tembusan ke PostgreSQL; dan jika Redis cache padam total, backend otomatis masuk mode **`BYPASS`** kembali ke PostgreSQL standby.

---

## Topik 5 — CDN Edge, MinIO Dual Origin & Kinerja Aset (P5)

**Q25. Mengapa backend Express tidak menyajikan file gambar produk langsung di hot path katalog?**  
**Jawaban:** Karena menyajikan biner `.webp` dari memori Node.js menyia-nyiakan event loop Node yang seharusnya dipakai memproses antrean JSON API. Backend cukup mengirim metadata JSON ringan berisi URL relatif `/assets/product-images/*.webp`, lalu `ingress` membelokkannya ke `edge-{j,s}` (Nginx cache) yang menarik aset dari `minio-{j,s}`. *(Ref: `diagram_12`)*

**Q26. Bagaimana alur `MISS -> HIT -> EXPIRED` dan kebijakan pengosongan cache bekerja di `edge-j` / `edge-s`?**  
**Jawaban:** Nginx mendefinisikan `proxy_cache cdn_cache 100m LRU`, `TTL 5m`, dan `proxy_cache_lock on` agar hanya satu fetch origin terjadi saat cache dingin. Permintaan pertama mengembalikan header **`X-Cache-Status: MISS`**, permintaan berulang menjadi **`HIT`**, lewat TTL menjadi **`EXPIRED`**, dan saat melebihi zona `1m`/`100m` uji LRU pada C6 terbukti menyingkirkan berkas lama (**`76 -> 36` file**).

**Q27. Bagaimana sistem menjamin ke-28 aset produk di Jakarta & Surabaya identik dan tidak rusak?**  
**Jawaban:** Layanan `asset-admin` memvalidasi setiap unggahan terhadap daftar checksum kriptografis **`frontend/asset-manifest.sha256`** (`28/28` file) sebelum mengonfirmasi sinkronisasi `minio-j` dan `minio-s`, serta menyimpan snapshot ke Recovery Zone yang diuji kembali (`200 OK`) pada saat pemulihan dual-site `R4-FULL-1/2`.

**Q28. Apa yang terjadi jika kedua `edge-j` DAN `edge-s` mati bersamaan?**  
**Jawaban:** `ingress-{j,s}` menggunakan `error_page 502 503 504 = @asset_backend_fallback` untuk meneruskan sementara permintaan `/assets/` ke berkas statis cadangan yang dibundel di container Express `/frontend` sebagai pengaman darurat, sebagaimana terlihat di `cdn-edge.conf.template`.

**Q29. Berapa kapasitas terukur lapisan CDN tanpa beban database di `1,000 VU`?**  
**Jawaban:** Pada uji C6/R3 CDN-only `1,000 VU`, Edge Nginx menembus **`1,349.43 req/s`** (`34,483` request selesai, `p95 = 902.05 ms`, **`0.00%` error**).

---

## Topik 6 — Optimasi Write-Path `Cand 4a`, R1/R2 & Telemetry F1 (P3)

**Q30. Mengapa menambah replika backend dari `2+2 -> 3+3` (`Cand 3b`) justru MENURUNKAN throughput checkout di beban berat `1,000 VU` (`5,900 -> 5,357`, `-9.2%`)?**  
**Jawaban:** Karena kemacetan berada di antrean kunci baris (*row lock*) dan `WAL fsync` PostgreSQL primary, bukan di CPU Express! Menambah lebih banyak backend hanya menambah jumlah klien yang memborbardir Pgpool dan memperparah penumpukan antrean *context switch* serta lock contention—terbukti mematahkan anggapan bahwa scaling backend otomatis menskalakan transaksi database.

**Q31. Sebaliknya, kapan penambahan backend (`2+2 -> 3+3`) TERBUKTI menaikkan RPS secara drastis?**  
**Jawaban:** Pada uji beban **CPU-bound** C8.6 (`40` konkurensi hitungan CPU / katalog): peningkatan replika menaikkan throughput sebesar **`+81.1%` RPS**, membuktikan bahwa scaling backend memang ampuh hanya ketika bottleneck berada di lapisan aplikasi (*stateless compute*).

**Q32. Perubahan apa yang dibawa `Candidate 4a (Cand 4a)` sehingga lolos mengalahkan `Cand 3a` dan kandidat `F1-C1/C2/C3`?**  
**Jawaban:** Sebelum R2, koneksi `reserveKeyExternal` memakai pool yang sama dan 5 RTT SQL terpisah. **`Cand 4a`** memisahkan pool **`MULTISITE_KEY_POOL_MAX=4` (`keyPools`)** di luar **`writerPools` (`max=6`)** + **1-RTT `reserveKeyExternal` CTE SQL**, menghasilkan lonjakan **`+22.2%`** di `500 VU` (`187.39 -> 227.34 conf/s`) dan memangkas `crossShard avgTotal` hampir separuh (`1,724.58 -> 926.00 ms`, `0.00%` err).

**Q33. Mengapa `F1-C1`, `F1-C2`, dan `F1-C3` semuanya DITOLAK pada fase F1 dan kita tetap mempertahankan `Cand 4a`?**  
**Jawaban:** Karena prinsip akademik mengutamakan keselamatan & gate sub-1s daripada mengejar angka 1.000 VU semu:
- `F1-C1`: memperbaiki `login p95` (`4,006 -> 596 ms`) namun `Lock:tuple` melonjak `116 -> 310` dan memicu `3.72%` error `503`.
- `F1-C2` (`1-RTT keyBind CTE` + lock refactor): memangkas `1,000 VU p95` `-16.6%` (`4,865 ms`), namun gagal mempertahankan gate aman `200 VU <= 1,000 ms` (naik ke **`1,038.5 ms`**) + `3.78%` error `503`.
- `F1-C3` (`WAL group commit` / tuned GUC): menghilangkan `wal_buffers_full=0` namun membuat `200 VU` melambung ke **`1,207.3 ms`** (`> 1,000 ms`) sehingga merusak lantai kapasitas aman! Maka GUC dikembalikan ke setelan aman `Cand 4a`.

**Q34. Pada eksperimen R1 `2 vs 3 vs 4` shard, mengapa waktu tunggu `WAL fsync` justru naik dari `2.91 -> 4.67 ms/commit` saat menambah shard ke `4`?**  
**Jawaban:** Karena seluruh `6` atau `8` kontainer PostgreSQL beserta `SyncRep` standbys dan `recovery-backup` menulis secara bersamaan ke **satu disk SSD fisik `sdd` yang sama** di satu laptop Windows 11. Tambah shard memang menurunkan antrean row lock per shard (`coSucc p95` turun `3,330 -> 2,813 ms`), namun IOPS penyimpanan tunggal membatasi penskalaan tulis absolut di satu mesin fisik.

**Q35. Berapa persisnya batas kapasitas sub-1 detik (`<= 1,000 ms`) dan hasil `1,000 VU × 60s` akhir yang jujur?**  
**Jawaban:**
- Kapasitas tertinggi teruji yang lulus gate `<= 1,000 ms` secara konsisten di kondisi hangat adalah **`200 VU`** pada `Cand 4a` (`737.47 ms coSucc p95`, `240.56 conf/s` k6 di R3; `898.04 ms` & `814.78 ms` hangat di F1, walau cold `1,230.78 ms`; **`225 VU` sudah menembus `1,049.31 ms`** dan **`250 VU = 1,311.25 ms`**).
- Pada `1,000 VU × 60s` (`f1-cand4a-1000vu-60s`): `13,105` order terkonfirmasi dari `13,846` valid checkout (`94.65%`), `195.88` k6 (`188.84` wall) `conf/s`, `coSucc p95 = 6,628.65 ms`, `1.06%` tech error (`288` `503`), `0` pelanggaran audit.
- Karena `coSucc p95 = 6,628.65 ms > 1,000 ms`, status **C10 / G9 / F1 = `PARTIAL`** dan status keseluruhan proyek ditetapkan secara jujur sebagai **`PARTIAL`**.

**Q36. Apakah pada pengujian `1,000 VU` ada manipulasi angka atau penggabungan antara `409` penolakan cepat dengan sukses `201`?**  
**Jawaban:** Tidak! Sejak R0/R2/R3, kami memisahkan metrik latensi secara ketat antara `coSucc p95` (hanya respons `201 CREATED`) dari penolakan cepat bisnis (`409` `LOCAL_STOCK_UNAVAILABLE` / `SOLD_OUT` / `USER_LIMIT`) serta `200 DUPLICATE`, agar `409` cepat tidak menyamarkan antrean tulis `201` yang sebenarnya.

**Q37. Jelaskan hasil uji `50 vs 500` balapan unit terakhir dan bagaimana membuktikan `0` oversell!**  
**Jawaban:** Saat hanya tersisa hak `50` unit dan `500` pengguna virtual menyerbu SKU yang sama secara bersamaan, tepat **`50` transaksi berhasil (`201 CREATED`)**, `450` ditolak jujur (`409`), dan query audit `/api/stats` lintas seluruh shard melaporkan `negative_stock: 0, stock_mismatches: 0`.

**Q38. Mengapa saat eksperimen *Waiting Room* (`R3`, `429`), jumlah order sukses turun menjadi `5,508` dan `admitted p95` tetap `5,658.11 ms`?**  
**Jawaban:** Karena eksperimen *waiting room* membatasi laju di tepi Nginx (`limit_req -> 429`), menjaga `catalog p95 = 218.38 ms`, tetapi semburan yang tetap lolos melewati kuota burst masih melebihi daya tampung *write path* satu SSD lokal saat itu sehingga `admittedCheckoutMeets1000msGate: false` dilaporkan apa adanya. Dan kami menegaskan di Z2 bahwa mekanisme `limit_req` saat ini adalah *rate limiting*, bukan *distributed waiting room* berbasis antrean token penuh.

---

## Topik 7 — Elastisitas Otonom DB, Kontroler Eksternal & Live Migration (P3)

**Q39. Mengapa controller autoscaling tidak diletakkan di dalam container Nginx / Load Balancer?**  
**Jawaban:** Load Balancer (`global-router` / `ingress`) bertugas di jalur cepat *data plane* untuk menyeimbangkan request per milidetik. Memasang orkestrasi skala Docker (`pg_basebackup`, migrasi buket ribuan baris, reload Compose) ke jalur request akan membuat HTTP thread macet. Karena itu `db-scaler.cjs` dan `backend-scaler.cjs` hidup sebagai **Control Plane eksternal asinkron di luar request path**.

**Q40. Mengapa `db-scaler` menerapkan kebijakan *multi-signal* dan *negative gates*?**  
**Jawaban:** Mengandalkan 1 metrik saja (misal CPU PostgreSQL naik sesaat -> `CPU_ONLY`) menyebabkan skala osilasi (*thrashing*) saat terjadi burst singkat atau query lambat sementara. `db-scaler.cjs` mewajibkan **minimal `>= 2` sinyal PostgreSQL berkelanjutan** (mis. `CPU + connRatio + lockWaits + txLatency`) DAN melewati gate pengaman: menolak bila hanya CPU, menolak bila hanya backend jenuh (`BACKEND_SATURATION`), menolak saat **`DR_ACTIVE_OR_UNPROTECTED`** atau **`cooldown`**, atau melebihi budget RAM host.

**Q41. Apa yang dilakukan `live-migration.cjs` jika terjadi mati listrik/crash tepat di tengah migrasi shard?**  
**Jawaban:** Setiap migrasi dicatat ke state machine persisten dengan `topology.lock` (`planned -> sync_init -> draining -> fenced -> copied -> verified -> activated -> published -> finalized`). Pada uji C8.5 & `DR-R4-CRASH-PROV-RETIRE`, penghentian paksa pada tahap `sync_init` dan `drained_buckets` berhasil dilanjutkan ulang otomatis setelah memeriksa digest baris dan status transfer dengan `0` selisih stok.

**Q42. Apa bedanya floor default `SCALER_SCALE_IN_FLOOR=3` dengan demo `N=2` pada C8.4?**  
**Jawaban:** Secara operasional default (`stack.cjs up`), skala minimum dikunci di **`3` shard** (`3 -> 4 -> 3`) agar kapasitas awal proyek tetap terjaga. Untuk membuktikan elastisitas penuh terhadap kriteria P3 (`minimum 2 shard`), C8.4 dan Runbook menyertakan variabel **`SCALER_SCALE_IN_FLOOR=2`** yang mendemonstrasikan siklus **`3 -> 4(d) -> 3 -> 2(a,b) -> 3(a,b,e)`** termasuk menyisakan volume shard C yang dinonaktifkan agar aman dari kehilangan riwayat.

**Q43. Bagaimana `db-scaler.cjs daemon` berinteraksi dengan `teduh-multisite` di latar belakang saat Windows dipakai?**  
**Jawaban:** Saat `stack.cjs up` atau `stack.cjs daemon-start` dijalankan di Windows (`win32_wmi_detached`), `db-scaler.cjs daemon` diluncurkan terlepas dari console/job-object melalui `Win32_Process.Create`, menulis `db-scaler.pid` dan `db-scaler.lock.json` dengan validasi command-line PID Windows agar tahan lintas subshell, menolak duplikasi (`alreadyRunning`), dan mencatat detak setiap `5 detik` ke `.multisite-runtime/<project>/db-scaler-daemon.jsonl`. *(Ref: `results/multisite/v5-daemon/v5-daemon-scale.json`)*

---

## Topik 8 — Disaster Recovery Plan, Fencing, Failback & R4 Destruction Tests (P1 & P4)

**Q44. Apa target RTO, RPO, dan usulan SLA pada dokumen DRP P1, dan apakah uji P4 (`V1–V3`) berhasil memenuhinya?**  
**Jawaban:** Target per kejadian DRP P1 adalah **`RTO <= 300 detik` (`5 menit`)** dan **`RPO <= 60 detik`** (dengan **`0` kehilangan transaksi terkonfirmasi** pada `SyncRep` dan replay WAL, serta batas atas temporal WAL tak terkonfirmasi yang diukur secara jujur), dilengkapi usulan SLA ketersediaan bulanan **`99.9%` (`<= 43,2 menit` / `2.592 detik` per 30 hari)**. Hasil audit pasca-perbaikan **`r4-dr-v2`** memenuhi target: failover situs tunggal **`43,6s` (Jakarta)** & **`37,4s` (Surabaya)**, isolasi jaringan **`79s`**, restore jadwal **`64s`**, pasangan shard + WAL **`48s` (`temporalRpoBoundSeconds = 14,78s`)**, hingga rekonstruksi total dual-site **`175,13s` (`rtoSeconds: 175`, DB `155,28s`, cut `37,17s`, temporal bound `17,02s`)** dan **`183,76s` (`rtoSeconds: 184`, DB `166,16s`, cut `30,35s`, temporal bound `11,79s`)** dengan `0` kehilangan terobservasi.

**Q45. Apa itu fenomena *split-brain* saat situs Jakarta kembali hidup, dan bagaimana kode TEDUH mematikannya? (Uji wajib Pak Yasin!)**  
**Jawaban:** *Split-brain* terjadi bila primary lama Jakarta (`pg-a-j`) hidup kembali sesudah Surabaya (`pg-a-s`) dipromosikan menjadi primary baru, lalu menerima penulisan transaksi baru yang memecah cabang sejarah database. `ha-coordinator.cjs` + skrip entrypoint Postgres menulis penanda `.fenced` sebelum promosi; begitu primary lama mencoba menyala lagi tanpa dibersihkan melalui mekanisme rejoin resmi, container **menolak menyala dengan `exit code 78`** (teruji nyata di `DR-S06` dan `DR-R4-NET-ISOLATE`).

**Q46. Mengapa setelah `.fenced` terjadi, old primary harus menjalani `pg_rewind` alih-alih langsung di-*attach* lagi?**  
**Jawaban:** Karena selama rentang detik terjadinya kegagalan atau divergensi timeline pasca-promosi standby, blok WAL primary lama mungkin sudah menyimpang (timeline 1 vs timeline 2 di primary baru). `pg_rewind` menyinkronkan kembali blok yang menyimpang terhadap timeline baru sebelum container dibersihkan penanda `.fenced`-nya dan direstart sebagai **Standby Sinkron**.

**Q47. Apa fungsi uji isolasi jaringan `37` endpoints pada `DR-R4-NET-ISOLATE` dibanding hanya menjalankan `docker stop`?**  
**Jawaban:** Mematikan kontainer dengan `docker stop` terlalu mudah karena prosesnya langsung hilang. Di dunia nyata, server sering *masih hidup tapi putus jaringan* (*network partition* ke router & backup sementara koneksi lokal masih menggantung). Memutus `37` network endpoint membuktikan koordinator benar-benar mengandalkan fencing & kuorum tanpa mengizinkan old primary menulis walau masih bernapas.

**Q48. Mengapa checksum SHA-256 & `pg_restore --list` pada jadwal backup 30 detik belum cukup membuktikan kelayakan DRP?**  
**Jawaban:** Checksum dan pembacaan header daftar isi hanya membuktikan arsip di disk tidak korup secara fisik (*at-rest file integrity*), belum membuktikan konsistensi relasional lintas shard, hak stok, serta kemampuan replay transaksi pasca-restore. Oleh karena itu kami membuktikannya langsung melalui uji **`DR-R4-SCHED-RESTORE`** (`64s` restore bersih di `r4-dr-v2` dari cut terjadwal `sched-20261126T223507Z`, `63/63` shard-A ACKs terverifikasi *full-snapshot* dengan `0` selisih).

**Q49. Mengapa kita sengaja menyertakan skenario gagal `DR-S07` (`117s RPO > 60s`) di laporan?**  
**Jawaban:** Untuk membuktikan secara ilmiah sebagai **Kontrol Negatif** bahwa snapshot fisik atau `pg_dump` periodik **saja** tanpa arsip **WAL kontinu (`/recovery-wal`)** akan menghilangkan transaksi antara waktu backup terakhir hingga detik bencana (`RPO = 117 detik`, melampaui SLA `60 detik`). Sebaliknya, pada **`DR-R4-SHARD-PAIR-WAL-PASS`** (`48s`) dan **`DR-R4-DUAL-SITE-FULL-1/2`** (`175,13s` / `183,76s`) dengan replay WAL aktif, seluruh transaksi pre-cut + WAL berhasil dipulihkan (**`0` kehilangan terobservasi**, `64/64` & `2.613/2.613` & `3.107/3.107` *full-snapshot ACK* tervalidasi sebelum replay).

**Q50. Bagaimana audit V1–V2 menyempurnakan keabsahan verifikasi pengakuan eksternal (`ExternalAckLedger`) dibanding artefak Q1/R4 awal?**  
**Jawaban:** Pada `r4-dr` historis, entri `pre-cut` hanya mencocokkan ID dari SQL sehingga `preCutOrdersVerified` bernilai `0` pada objek snapshot. Pada perbaikan **`V1–V2` (`dr-ack-audit.cjs` + `ExternalAckLedger`)**, setiap pengakuan HTTP klien dicatat dengan **snapshot penuh** (`orderId`, `idempotencyKey`, `items`, `total`) ke berkas NDJSON eksternal sebelum bencana; seluruh **`2.613/2.613`** (`Cycle 1`: `2.543` pre-cut + `70` post-cut WAL) dan **`3.107/3.107`** (`Cycle 2`: `3.037` pre-cut + `70` post-cut WAL) diaudit ketat **sebelum** uji idempotensi ulang (`200 DUPLICATE`) dengan **`0` hilang, `0` duplikat, `0` selisih, dan `0` ketidakcocokan saldo**, sementara artefak `r4-dr/` lama tetap diawetkan utuh sebagai jejak historis.

---

## Topik 9 — Kapasitas 1 Juta Pengguna, `16 ms` WAN RTT & Audit Z2/Q1–Q2 (P3)

**Q51. Mengapa membagi beban `1.000.000` user begitu saja dari uji localhost `<1 ms` (`C10`) salah secara akademik?**  
**Jawaban:** Di dunia nyata antar situs geografis (misal Jakarta–Surabaya), sinyal replikasi sinkron `SyncRep FIRST 1` harus menyeberangi kabel fiber optik dengan RTT nyata sekitar **`15–20 ms`** (teruji `16 ms` via `teduh-wan-proxy`). Saat `100 VU @ 16 ms` RTT dicoba sebelumnya (`R5`), `commitAvg` melonjak ke `119.5 ms` dan `coSucc p95` mencapai **`2,615.97 ms` (`> 1,000 ms`)**, sehingga tidak boleh menjadi jangkar model sub-1-detik.

**Q52. Lalu angka mana yang menjadi jangkar valid model `1.000.000` user terbaru pada F2/Z2?**  
**Jawaban:** Ladder `16 ms` WAN SyncRep langsung (`F2`) membuktikan titik lolos `<= 1,000 ms` jatuh pada **`20 VU`** dengan **`35.82 conf/s`**, **`coSucc p95 = 163.29 ms`**, `0.00%` error, yang pada `3` shard dengan target utilisasi aman `80%` & headroom `1.30×` memberikan kapasitas aman **`9.55 confirmed orders / detik / shard`**.

**Q53. Sebutkan kebutuhan jumlah shard dan Express instance untuk `4` skenario `1.000.000` pengguna menurut Z2!**  
**Jawaban:**
1. **`S1` (1M Total Pengunjung Event 10 Menit / `500` conf/s + `20k` read/s):** **`96` shard** (masing-masing primary + sync standby = `192` instans Postgres; `8,192` buket usulan; **`60` backend (`30+30`)** terintegrasi campuran Read+Write+Login).
2. **`S2` (1M Concurrent Human dengan Waiting Room `1.000` order/s):** **`191` shard** (`16,384` buket usulan; **`430` backend (`215+215`)**).
3. **`S3` (1M Concurrent Human Tanpa Pembatasan / `5s` pacing):** **`4,227` shard** (`524,288` buket usulan; **`944` backend (`472+472`)**).
4. **`S4` (1M Bot Agresif `0.25s` Think Time):** **`57,962` shard** (`4,194,304` buket usulan; **`8,114` backend (`4,057+4,057`)** — tidak layak secara ekonomi, membuktikan keharusan *Edge Queue* + *Bot Mitigation*!).

**Q54. Mengapa di Z2 jumlah minimum buket virtual (`8,192 / 16,384 / 524,288 / 4,194,304`) jauh lebih besar daripada `4,096` saat ini?**  
**Jawaban:** Jumlah shard (`N`) tidak boleh melebihi jumlah buket! Untuk menjaga keseimbangan distribusi varians rendah (minimal `>= 64` buket per shard pada kelipatan pangkat `2`), sistem yang kini berjalan pada **`4,096` buket** harus menjalani protokol online **bucket-split bertahap** menuju kelipatan pangkat `2` di atas `N * 64` sebelum diskalakan melewati ratusan atau ribuan shard.

**Q55. Apakah pola koneksi `3 × N` pool per Node.js backend di `multisite-shard-router.js` aman dipakai hingga skala `191` atau `4,227` shard?**  
**Jawaban:** **Tidak!** Z2 mengaudit tepat kode baris `104–119` di `multisite-shard-router.js`: setiap backend secara *lazy* membuka **`3` pool (`writer`, `key`, `catalog`)** untuk **setiap shard aktif**, sehingga pada `S3` (`4,227` shard × `944` total backend = `12,681` pool/backend) tercipta **`11.970.864` objek pool** di klaster sementara setiap kontainer Pgpool-II saat ini dipatok di batas **`num_init_children = 64`**! Penempatan PgBouncer *di belakang* Pgpool tidak menyelesaikannya; di skala besar, arsitektur wajib disisipi **proxy/PgBouncer transaction multiplexing di depan DB** atau **pemecahan klaster menjadi *cell* independen** (`proposed`).

**Q56. Apakah kapasitas login Express `150 req/s/backend` pada model F2 berasal dari uji `k6` langsung?**  
**Jawaban:** **Tidak — diungkapkan jujur di Z2 sebagai asumsi analitik berbasis biaya hashing + Redis**, bukan pengukuran `k6` terisolasi khusus endpoint `/api/session/demo-login`.

---

## Topik 10 — Verifikasi Akhir, Kejujuran Akademik & Pertanyaan Kritikal Dosen (P1–P5)

**Q57. Sebutkan minimal `5` hal yang MASIH `PARTIAL` atau dibatasi di proyek TEDUH ini agar tidak dianggap melebih-lebihkan klaim!**  
**Jawaban:**
1. **`C10 / G9 / F1` (`PARTIAL`):** Di satu laptop Windows SSD, latency checkout `201 CREATED` pada `1,000 VU` unthrottled menembus `6,628.65 ms` (`> 1,000 ms` SLA gate) walau `0` oversell dan `1.06%` tech error; sub-1 detik terbukti hingga `200 VU` LAN / `20 VU @ 16ms` WAN.
2. **Simulasi Jaringan & Disk Tunggal:** Jakarta, Surabaya, & Recovery masih memperebutkan SSD NVMe (`sdd`) dan CPU host yang sama.
3. **SPOF Global Router & Recovery Host:** Pada profil lokal `docker-compose.yml`, hanya ada `1` kontainer `global-router` dan `1` `recovery-backup` (di produksi cloud disebar dengan multi-AZ NLB + S3 lintas region).
4. **Waiting Room (`limit_req`):** Saat ini berupa rate-limiter `429`, belum *queued token room* berbasis Redis Stream/Sorted Set.
5. **NIM & Identitas Pembayaran Nyata:** Pembayaran simulasi, alamat snapshot `read-only`, dan NIM anggota menunggu pengisian manual di sampul.

**Q58. Apa yang membedakan laporan TEDUH Revision 2 dari arsitektur single-primary P3/P4 lama yang sebelumnya ada di repositori?**  
**Jawaban:** Arsitektur lama menaruh semua penulisan transaksi pada satu primary DB tunggal (sehingga sharding tidak terjadi dan `read replica` tidak menolong write contention). Revision 2 menghilangkan single global write bottleneck dengan `3+` shard primary terdistribusi antar-situs, `4,096` virtual buckets + dual-hashing idempotency, dual-origin MinIO/CDN, serta daemon elastisitas dan DRP lintas situs bersyarat WAL + fencing `exit 78`.

**Q59. Bagaimana kalian menjamin konsistensi antara kode, diagram, dan 6 laporan `.docx`?**  
**Jawaban:** Melalui arsitektur **Single Source of Truth**: satu file sumber `TEDUH_MULTI_SITE.drawio` menghasilkan ke-12 diagram kanonik `Z4` (`build_z4_diagrams.py`), satu skrip `generate_charts.py` merender ke-10 grafik langsung dari JSON eksperimen di `results/multisite/`, dan skrip pembuat laporan `build_final_reports.py` mengambil angka terverifikasi langsung serta telah diaudit halaman demi halaman PDF hasil konversi Word (`Z7`).

**Q60. Jika ada satu kontainer di Surabaya (`minio-s`) dan Jakarta (`edge-j`) mati sekaligus, apakah gambar produk di browser tetap tampil?**  
**Jawaban:** **Ya!** Alurnya: browser -> `global-router` -> `ingress-j` mendeteksi `edge-j` mati, meneruskan request aset ke **`edge-s`** -> `edge-s` mendeteksi `minio-s` mati, mengambil origin cadangan ke **`minio-j`** (`backup_origin`) dan menyimpan ke LRU cache-nya sehingga pengguna akhir tetap menerima gambar `200 OK` dari cache atau `minio-j` yang selamat.

**Q61. Bagaimana strategi pembuktian bahwa `db-scaler` tidak asal menaikkan shard saat `40` klien cuma membaca katalog?**  
**Jawaban:** Dalam uji C8.2 (`Negative Gates`), saat CPU backend atau CPU katalog melonjak sendiri sementara sinyal lock/write Postgres tidak ikut terpicu secara serentak (`>=2` sinyal), controller mencetak alasan penolakan eksplisit `CPU_ONLY` atau `BACKEND_SATURATION` dan tidak menjalankan `live-migration.cjs`.

**Q62. Jika dosen meminta demo *live* sekarang untuk membuktikan tidak ada *oversell* & sesi tetap nyala, perintah mana yang paling aman dijalankan?**  
**Jawaban:** Sesuai `FINAL_DEMO_RUNBOOK.md`: jalankan storefront `:8080` (login Alya -> checkout multi-item -> tunjukkan `201 CREATED` & header CDN `X-Cache-Status: HIT`), jalankan `node scripts/multisite/verify-c4.cjs` (membuktikan retry `1/9` & balapan unit terakhir `0` oversell + reset `940` bersih), dan tunjukkan `node scripts/multisite/backend-scaler.cjs --site=all --replicas=3` sambil me-refresh browser tanpa logout.

**Q63. Mengapa kita tidak menjalankan `verify-r4-dr.cjs --v2` tepat di menit pertama presentasi lisan?**  
**Jawaban:** Karena skenario dual-site wipe & isolasi `37` network endpoints di `teduh-ms-r4` membutuhkan ratusan detik I/O SSD intensif saat container rebuilt penuh dan tidak cocok diselingi demo klik UI interaktif. Hasil rekaman lengkapnya sudah tersimpan beserta audit ledger eksternal NDJSON (`2.613` & `3.107` full-snapshot ACKs) di `results/multisite/r4-dr-v2/r4-dr-v2-verification.json`, sementara demo recovery cepat & aman saat presentasi cukup menggunakan `backup-manager.cjs create demo-cut` & `verify demo-cut` ditambah `recovery/scheduled/latest.json`.

**Q64. Apa pelajaran Cloud Computing paling bernilai dari kegagalan `C10 (1,000 VU <= 1s)` di laptop ini?**  
**Jawaban:** Bahwa hukum fisika infrastruktur (*Amdahl's Law & disk IOPS queueing*) tetap berlaku di atas desain cloud secerdas apa pun: mendistribusikan database ke banyak kontainer tanpa memisahkan media I/O fisik (`NVMe`/node independen) tetap membentur antrean **`WAL fsync`** tunggal (`80–87%` busy SSD), dan tugas insinyur cloud yang baik adalah mengukur batas aman objektifnya (`200 VU` LAN / `20 VU` @ `16 ms` WAN), melindungi sistem dengan kontrol laju/waiting room serta antrean elastis, dan merencanakan kapasitas Multi-Node yang jujur (`96 / 191 / 4,227` shard untuk skala sejuta pengguna).
