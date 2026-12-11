# Panduan Rekaman Video Revisi (Bagian 1–5) + Dialog

> **Ringkasan Format:**
> - **Bagian 1, 2, 3, & 4:** Penjelasan kode di VS Code dengan urutan **cue-by-cue (`[AKSI LAYAR]` → `[SOROT KODE]` → `[DIALOG]`)** — tidak perlu membuka website atau menjalankan command.
> - **Bagian 5:** Demo langsung Failover Fisik 2 Laptop (`teduh-2host`).

---

## Persiapan Sebelum Tekan *Record*

1. **Buka 5 tab di VS Code secara berurutan dari kiri ke kanan:**
   - **Tab 1:** `backend/src/config/session-store.js`
   - **Tab 2:** `scripts/multisite/topology.cjs`
   - **Tab 3:** `.multisite-runtime/teduh-multisite/docker-compose.shards.generated.yml`
   - **Tab 4:** `scripts/multisite/live-migration.cjs`
   - **Tab 5:** `backend/src/api/server.js`
2. **Untuk Bagian 5 (Failover 2 Laptop):** Siapkan **Browser** di `http://192.168.18.23:8080` serta **PowerShell** di Mesin 1 dan Mesin 2.

---

## Pembukaan (~15 detik)

- **`[AKSI LAYAR]`** Mulai rekaman dengan posisi **Tab 1 (`backend/src/config/session-store.js`)** sudah terbuka di layar.
- **`[DIALOG]`**
  > *"Halo Pak, berikut video penjelasan dan demonstrasi revisi sistem Flash-Sale E-Commerce Multi-Site TEDUH. Untuk poin pertama sampai keempat kami jelaskan langsung dari implementasi kodenya, mencakup histori login di Redis, pembagian data dan ukuran resource shard di Docker, penanganan data saat scale-out dan scale-in, serta kontrol CDN di backend. Kemudian untuk poin kelima kami demokan langsung uji failover fisik lintas dua laptop."*

---

## Bagian 1 — Redis Histori Login Pengguna *(~1 menit)*

### Cue 1.1 — Pencatatan Sesi & Histori Saat Login
- **`[AKSI LAYAR]`** Pastikan masih di **Tab 1 (`backend/src/config/session-store.js`)**, scroll ke **baris `83–113`**.
- **`[SOROT KODE]`** Arahkan kursor ke `app.post('/api/session/demo-login')`, lalu sorot `loginRecord` (baris `91–96`), `tx.set(key(token), ...)` (baris `102`), dan `tx.lPush('demo:login_history', loginRecord)` + `tx.lTrim('demo:login_history', 0, 199)` (baris `104–105`).
- **`[DIALOG]`**
  > *"Poin pertama, histori login pengguna di Redis pada `backend/src/config/session-store.js`. Setiap kali pengguna login melalui `POST /api/session/demo-login`, sistem membuat token sesi aktif `demo:session:<hash>` dengan TTL 3.600 detik yang direplikasi lintas situs oleh Redis Sentinel. Bersamaan dengan itu, sistem menyusun objek `loginRecord` berisi `user_id`, nama user, situs layanan, dan waktu login, lalu menyimpannya ke list Redis `demo:login_history` memakai `lPush` dan membatasinya 200 entri terbaru dengan `lTrim` agar penggunaan memori Redis tetap ringan."*

### Cue 1.2 — Endpoint Pembacaan Histori Login
- **`[AKSI LAYAR]`** Masih di **Tab 1 (`session-store.js`)**, scroll turun ke **baris `138–146`**.
- **`[SOROT KODE]`** Sorot `app.get('/api/session/history')` dan `c.lRange('demo:login_history', 0, limit - 1)`.
- **`[DIALOG]`**
  > *"Untuk membaca atau mengaudit riwayat login tersebut, kami menyediakan endpoint `GET /api/session/history` di baris 138 yang langsung mengambil daftar catatan dari key `demo:login_history` menggunakan `lRange`."*

---

## Bagian 2 — Pembagian Data Shard & Ukuran CPU/RAM Shard di Docker *(~1,5 menit)*

### Cue 2.1 — Rumus Partisi 4.096 Virtual Bucket & Penempatan Primary
- **`[AKSI LAYAR]`** Pindah ke **Tab 2 (`scripts/multisite/topology.cjs`)**, scroll ke **baris `7–33`**.
- **`[SOROT KODE]`** Sorot `BUCKET_COUNT = 4096` (baris `8`), `defaultPrimarySiteForSeq` (baris `16–19`), dan `return (n * 37) % BUCKET_COUNT` di fungsi `buyerBucketOf` (baris `29–33`).
- **`[DIALOG]`**
  > *"Poin kedua, pembagian data pada database shard dan ukuran resource masing-masing shard di Docker. Pada `scripts/multisite/topology.cjs` baris 8, seluruh data pembeli dan pesanan dipartisi ke 4.096 virtual bucket menggunakan rumus `(user_id * 37) % 4096` di fungsi `buyerBucketOf`. Lewat `defaultPrimarySiteForSeq`, shard bernomor urut ganjil—yaitu Shard A dan Shard C—menempatkan Primary di Site J, sedangkan shard genap—Shard B—menempatkan Primary di Site S. Pembagiannya merata: Shard A memegang 1.366 bucket, Shard B 1.365 bucket, dan Shard C 1.365 bucket untuk tabel `users`, `orders`, `order_items`, `buyer_quota`, dan `key_bindings`."*

### Cue 2.2 — Ukuran RAM & CPU Container Shard di Docker
- **`[AKSI LAYAR]`** Masih di **Tab 2 (`topology.cjs`)**, scroll turun ke **baris `118–130`** lalu **baris `175–186`**.
- **`[SOROT KODE]`** Sorot `mem_limit` (`1024m`), `if (manifest.pgCpus || process.env.TEDUH_PG_CPUS)` (`cpus`), serta `poolName` dengan `mem_limit: 256m`.
- **`[DIALOG]`**
  > *"Untuk ukuran resource masing-masing shard di Docker, pada baris 122 setiap container PostgreSQL shard (`pg-*`) dibatasi `mem_limit: 1024m` atau 1 GiB. Untuk CPU-nya secara default memakai shared CPU host agar fleksibel, dan bisa dikunci per shard melalui variabel `TEDUH_PG_CPUS` di baris 124. Sedangkan tiap router `Pgpool-II` (`pool-*`) di baris 184 dialokasikan `mem_limit: 256m`."*

### Cue 2.3 — Bukti File Docker Compose Hasil Generate
- **`[AKSI LAYAR]`** Pindah sebentar ke **Tab 3 (`.multisite-runtime/teduh-multisite/docker-compose.shards.generated.yml`)**, tampilkan **baris `1–45`**.
- **`[SOROT KODE]`** Sorot `pg-a-j:` (`mem_limit: 1024m`) dan `pool-a-j:` (`mem_limit: 256m`).
- **`[DIALOG]`**
  > *"Ini hasil file `docker-compose.shards.generated.yml` yang terbentuk secara otomatis oleh `topology.cjs`, terlihat langsung `pg-a-j` memakai `mem_limit: 1024m` dan `pool-a-j` memakai `mem_limit: 256m`."*

---

## Bagian 3 — Saat Scale-Out Apakah Data Dihapus & Cara Mengembalikannya *(~1,5 menit)*

### Cue 3.1 — Mekanisme Scale-Out (`rebalanceOnScaleOut`)
- **`[AKSI LAYAR]`** Pindah ke **Tab 4 (`scripts/multisite/live-migration.cjs`)**, scroll ke **baris `636–670`**.
- **`[SOROT KODE]`** Sorot `async function rebalanceOnScaleOut`, `migrateBuckets` (baris `655–656`), dan `transferStockRights` (baris `663`).
- **`[DIALOG]`**
  > *"Poin ketiga, ketika scale-out apakah datanya dihapus dan bagaimana cara mengembalikannya? Jawabannya: datanya **tidak hilang**. Pada fungsi `rebalanceOnScaleOut` di `scripts/multisite/live-migration.cjs` baris 636, saat shard baru seperti Shard D ditambahkan, sistem memilih irisan bucket secara proporsional dari shard lama lalu memanggil `migrateBuckets` untuk menyalin (`copy/upsert`) seluruh data `orders`, `order_items`, `users`, `buyer_quota`, dan hak kuota stok ke shard baru terlebih dahulu."*

### Cue 3.2 — Kapan Baris Lama di Shard Asal Dibersihkan (`finalized`)
- **`[AKSI LAYAR]`** Masih di **Tab 4 (`live-migration.cjs`)**, scroll naik ke **baris `369–393`**.
- **`[SOROT KODE]`** Sorot `await advance('finalized', ...)` dan blok `DELETE FROM order_items / orders / users` (baris `374–382`).
- **`[DIALOG]`**
  > *"Baris lama di shard asal baru dibersihkan pada tahap `finalized` di baris 369—itu pun **hanya setelah** data dipastikan tersalin lengkap ke shard tujuan dan `topology-manifest.json` sudah memindahkan routing ke shard baru, sehingga tidak pernah ada data hilang maupun duplikasi antar-shard."*

### Cue 3.3 — Cara Mengembalikan Data Saat Scale-In (`scaleInRetireShard`)
- **`[AKSI LAYAR]`** Masih di **Tab 4 (`live-migration.cjs`)**, scroll kembali ke **baris `672–702`**.
- **`[SOROT KODE]`** Sorot `async function scaleInRetireShard`, status `'draining'` (baris `682`), dan loop `migrateBuckets` kembali ke `targets` (baris `696–700`).
- **`[DIALOG]`**
  > *"Lalu bagaimana mengembalikan datanya saat beban turun? Pada fungsi `scaleInRetireShard` baris 672, Shard D tidak langsung dihapus, melainkan ditandai `draining` lalu seluruh bucket pembeli, pesanan, kuota, dan sisa stoknya dimigrasikan kembali secara round-robin ke Shard A, B, dan C lewat `migrateBuckets` sebelum Shard D dimatikan."*

---

## Bagian 4 — Kontrol CDN di Backend *(~1 menit)*

### Cue 4.1 — Routing, Failover Peer Edge, & Fallback Express di `server.js`
- **`[AKSI LAYAR]`** Pindah ke **Tab 5 (`backend/src/api/server.js`)**, scroll ke **baris `20–50`**.
- **`[SOROT KODE]`** Sorot berturut-turut: `cdnEdgeHosts` (baris `21`), `AbortSignal.timeout(2500)` (baris `28`), `res.set('X-Asset-Via', 'backend->' + host)` (baris `41`), dan `res.set('X-Asset-Fallback', 'express')` (baris `48`).
- **`[DIALOG]`**
  > *"Poin keempat, kontrol CDN di backend berada di `backend/src/api/server.js` baris 20 sampai 50. Backend mencegat seluruh request `/assets/*` dan mengaturnya melalui array `cdnEdgeHosts` berisi `LOCAL_EDGE_HOST` lalu `PEER_EDGE_HOST` dengan batas waktu 2,5 detik. Permintaan dicoba ke Edge lokal terlebih dahulu; jika gagal atau timeout, backend otomatis melakukan failover ke Edge situs seberang, meneruskan header cache Nginx (`X-Cache-Status`, `X-Edge-Site`, `Cache-Control`), serta menandai jalurnya lewat header `X-Asset-Via: backend-><host>`. Jika kedua Edge mati bersamaan, baris 48 mengaktifkan fallback terakhir sehingga Express langsung melayani aset dengan header `X-Asset-Fallback: express`."*

---

## Bagian 5 — Demo Failover Fisik 2 Laptop (`teduh-2host`, untuk Link YouTube, ~2–3 menit)

> **Catatan:** Pastikan `teduh-2host` di Mesin 1 (`192.168.18.14`) dan Mesin 2 (`192.168.18.23`) sudah sehat (`200 { writable: true }`).

### Tutorial / Langkah di Layar

#### Langkah 1 — Kondisi Awal (Kedua Laptop Hidup)
1. Buka `http://192.168.18.23:8080` di browser dan login sebagai **`Alya Demo`**.
2. Buat 1–2 order lewat UI, atau jalankan di PowerShell untuk membuat order di semua shard (`a, b, c`):
   ```powershell
   node -e "(async()=>{ const b='http://192.168.18.23:8080'; for(const uid of [1,2,3]){ const lg=await fetch(b+'/api/session/demo-login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({user_id:uid})}); const co=await fetch(b+'/api/flashsale/checkout',{method:'POST',headers:{'content-type':'application/json',cookie:lg.headers.get('set-cookie'),'idempotency-key':require('crypto').randomUUID()},body:JSON.stringify({user_id:uid,payment_method:'QRIS',items:[{product_id:1,quantity:1}]})}); console.log('UID',uid,'->',co.status,'shard=',co.headers.get('x-shard-owner')); } })()"
   ```
3. Buka `http://192.168.18.23:8080/api/stats` dan tunjukkan jumlah order awal di Shard `a`, `b`, dan `c`.

#### Langkah 2 — Matikan Mesin 1 (`Site J`)
Di **Mesin 1**, matikan container Site J (atau matikan Wi-Fi Mesin 1):
```powershell
docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-j.yml stop
```

#### Langkah 3 — Promosi Failover di Mesin 2 (`Site S`)
1. Di **Mesin 2**, promosikan PostgreSQL & Redis Session:
   ```powershell
   docker exec teduh-2host-pg-a-s-1 su - postgres -c "pg_ctl promote -D /var/lib/postgresql/data -W"
   docker exec teduh-2host-pg-c-s-1 su - postgres -c "pg_ctl promote -D /var/lib/postgresql/data -W"
   docker exec teduh-2host-pg-b-s-1 psql -U postgres -d flashsale_db -c "ALTER SYSTEM SET synchronous_standby_names = '';" -c "SELECT pg_reload_conf();"
   docker exec teduh-2host-redis-session-s-1 sh -c 'redis-cli -a "$FLASH_REDIS_PASSWORD" --no-auth-warning REPLICAOF NO ONE'
   docker exec teduh-2host-redis-sentinel-s-1 sh -c 'redis-cli -p 26379 SENTINEL REMOVE teduh-sessions; redis-cli -p 26379 SENTINEL MONITOR teduh-sessions 10.88.10.12 6379 2; redis-cli -p 26379 SENTINEL SET teduh-sessions auth-pass "$REDIS_PASSWORD"'
   docker exec teduh-2host-redis-sentinel-r-1 sh -c 'redis-cli -p 26379 SENTINEL REMOVE teduh-sessions; redis-cli -p 26379 SENTINEL MONITOR teduh-sessions 10.88.10.12 6379 2; redis-cli -p 26379 SENTINEL SET teduh-sessions auth-pass "$REDIS_PASSWORD"'
   ```
2. Masih di **Mesin 2**, update `topology-manifest.json` & `pool-a/c-s`, lalu restart `backend-s`:
   ```powershell
   node -e "const fs=require('fs'), p='.multisite-runtime/teduh-2host/topology-manifest.json'; const m=JSON.parse(fs.readFileSync(p,'utf8')); m.shards.a.primarySite='site-s'; m.shards.a.standbySite='site-j'; m.shards.c.primarySite='site-s'; m.shards.c.standbySite='site-j'; m.generation=(m.generation||1)+1; fs.writeFileSync(p, JSON.stringify(m,null,2));"
   (Get-Content infra/multisite/two-host/docker-compose.site-s.yml) -replace 'PG_NODE_0_HOST: "pg-a-j"', 'PG_NODE_0_HOST: "pg-a-s"' -replace 'PG_NODE_0_HOST: "pg-c-j"', 'PG_NODE_0_HOST: "pg-c-s"' | Set-Content infra/multisite/two-host/docker-compose.site-s.yml
   docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-s.yml up -d --no-deps pool-a-s pool-c-s
   docker restart teduh-2host-backend-s-1 teduh-2host-backend-s-2
   ```

#### Langkah 4 — Pembuktian di Browser Mesin 2 (`http://127.0.0.1:8080`)
1. **Refresh** browser di Mesin 2 → tunjukkan akun tetap login sebagai **`Alya Demo`** dan gambar produk tetap tampil.
2. Buka `http://127.0.0.1:8080/_site/site-s/api/stats` → tunjukkan seluruh order sebelum padam tetap utuh (**`0` data hilang**).
3. Lakukan **1 checkout baru** di browser Mesin 2 (pilih **produk lain** yang belum pernah dibeli sebelumnya oleh akun tersebut, karena tiap produk dibatasi kuota `1` unit per user) → tunjukkan pesanan baru sukses dibuat.

### Dialog Bagian 5 + Penutup
> *"Terakhir, poin kelima adalah demo failover fisik menggunakan dua laptop terpisah (`teduh-2host`). Sebelum gangguan, kita login sebagai Alya Demo dan membuat pesanan di ketiga shard A, B, dan C. Karena transaksi memakai `SyncRep FIRST 1`, setiap pesanan wajib tersalin ke kedua laptop sebelum dianggap sukses.*
>
> *Sekarang seluruh layanan Site J di Mesin 1 kita matikan. Di Mesin 2 (Site S), kita mempromosikan standby `pg-a-s` dan `pg-c-s` menjadi primary baru, melepas kewajiban standby pada `pg-b-s`, mempromosikan `redis-session-s`, lalu mengarahkan manifest dan pooler ke Site S.*
>
> *Setelah halaman di-refresh di Mesin 2, terlihat sesi login Alya Demo tetap bertahan, gambar produk tetap tampil lewat CDN Site S, seluruh pesanan sebelumnya di `/api/stats` utuh tanpa ada satu pun data yang hilang (RPO = 0), dan checkout baru tetap sukses diproses. Sekian demonstrasi revisi dari kami, terima kasih."*
