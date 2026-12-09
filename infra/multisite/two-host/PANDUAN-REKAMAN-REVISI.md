# Panduan Rekaman Video Revisi (Bagian 1–5) + Dialog

> **Ringkasan Format:**
> - **Bagian 1 & 5:** Demo langsung (Browser + Terminal).
> - **Bagian 2, 3, & 4:** Penjelasan langsung dari kode sumber di VS Code (sudah dilengkapi komentar Bahasa Indonesia).

---

## Persiapan Sebelum Tekan *Record*

1. **Browser:** Buka `http://127.0.0.1:8080`.
2. **VS Code (buka 4 tab siap tampil):**
   - **Tab 1:** `scripts/multisite/topology.cjs` (baris `7–33` & `118–186`)
   - **Tab 2:** `.multisite-runtime/teduh-multisite/docker-compose.shards.generated.yml` (baris `1–45`)
   - **Tab 3:** `scripts/multisite/live-migration.cjs` (baris `369–393` & `636–702`)
   - **Tab 4:** `backend/src/api/server.js` (baris `20–50`)
3. **PowerShell:** Siapkan di folder proyek (`d:\Kuliah\SEM 5\Cloud Computing\Flash-sale_E-Commerce`).

---

## Pembukaan (~15 detik)

- **Aksi:** Tampilkan halaman utama `http://127.0.0.1:8080`.
- **Dialog:**
  > *"Halo Pak, berikut video demonstrasi dan penjelasan revisi sistem Flash-Sale E-Commerce Multi-Site TEDUH. Ada lima poin yang kami tunjukkan: histori login di Redis, pembagian data dan ukuran resource shard di Docker, penanganan data saat scale-out dan scale-in, kontrol CDN di backend, serta demo failover fisik lintas dua laptop."*

---

## Bagian 1 — Redis Histori Login Pengguna *(Demo Langsung, ~1 menit)*

### Tutorial / Langkah di Layar
1. Di browser (`http://127.0.0.1:8080`), ubah akun di pojok kanan atas secara bergantian:
   **`Alya Demo`** → **`Bima Demo`** → **`Citra Demo`**.
2. Buka tab baru di browser lalu akses:
   ```text
   http://127.0.0.1:8080/api/session/history
   ```
3. Pindah ke **PowerShell** dan jalankan perintah berikut untuk membuktikan data tersimpan langsung di Redis:
   ```powershell
   docker exec teduh-multisite-redis-session-j-1 sh -c 'redis-cli -a "$FLASH_REDIS_PASSWORD" --no-auth-warning LRANGE demo:login_history 0 5'
   ```

### Dialog
> *"Poin pertama, histori login pengguna di Redis. Selain menyimpan token sesi aktif (`demo:session:<hash>`) agar pengguna tetap login lintas server, setiap kali user login lewat `POST /api/session/demo-login`—seperti barusan saya berpindah dari Alya, Bima, ke Citra—sistem juga mencatat histori loginnya ke list Redis `demo:login_history`.*
>
> *Saat kita buka `/api/session/history` maupun langsung kita cek ke dalam container `redis-session-j` menggunakan `redis-cli LRANGE demo:login_history`, seluruh riwayat login tercatat lengkap beserta `user_id`, nama user, situs, dan waktu loginnya."*

---

## Bagian 2 — Pembagian Data Shard & Ukuran CPU/RAM Shard di Docker *(Penjelasan Kode, ~1,5 menit)*

### Tutorial / Langkah di Layar (VS Code)
1. Buka **Tab 1 (`scripts/multisite/topology.cjs`)** pada **baris `7–33`** — sorot `BUCKET_COUNT = 4096`, `defaultPrimarySiteForSeq`, dan `buyerBucketOf`.
2. Scroll ke **`topology.cjs` baris `118–186`** (`mem_limit`, `cpus`, `pool`).
3. Klik **Tab 2 (`.multisite-runtime/teduh-multisite/docker-compose.shards.generated.yml` baris `1–45`)** untuk menunjukkan hasil generate nyatanya (`pg-a-j` & `pool-a-j`).

### Dialog
> *"Poin kedua, pembagian data pada database shard dan ukuran resource masing-masing shard di Docker. Di file `topology.cjs` baris 7 sampai 33, seluruh data pembeli dan pesanan dibagi ke 4.096 virtual bucket menggunakan rumus `(user_id * 37) % 4096`. Dengan pola `defaultPrimarySiteForSeq`, shard ganjil (Shard A dan C) menempatkan Primary di Site J, sedangkan shard genap (Shard B) menempatkan Primary di Site S—masing-masing memegang sekitar sepertiga bucket (A 1.366 bucket, B 1.365 bucket, C 1.365 bucket) untuk tabel `users`, `orders`, `order_items`, `buyer_quota`, dan `key_bindings`.*
>
> *Lalu di baris 118 sampai 186 serta di file `docker-compose.shards.generated.yml`, terlihat ukuran resource Docker untuk tiap shard: setiap container PostgreSQL (`pg-*`) dibatasi `mem_limit: 1024m` (1 GiB), setiap container Pgpool (`pool-*`) dibatasi `mem_limit: 256m`, dan untuk CPU secara default memakai shared CPU host agar fleksibel, atau bisa dikunci per shard lewat environment `TEDUH_PG_CPUS`."*

---

## Bagian 3 — Saat Scale-Out Apakah Data Dihapus & Cara Mengembalikannya *(Penjelasan Kode, ~1,5 menit)*

### Tutorial / Langkah di Layar (VS Code)
1. Buka **Tab 3 (`scripts/multisite/live-migration.cjs`)**.
2. Tunjukkan fungsi **`rebalanceOnScaleOut` (baris `636–670`)**.
3. Scroll ke **`advance('finalized')` (baris `369–393`)** untuk menjelaskan kapan baris lama di shard asal dibersihkan.
4. Kembali ke **`scaleInRetireShard` (baris `672–702`)** untuk menjelaskan pengembalian data saat *scale-in*.

### Dialog
> *"Poin ketiga, ketika scale-out apakah datanya dihapus dan bagaimana cara mengembalikannya? Jawabannya: datanya **tidak hilang**.*
>
> *Pada fungsi `rebalanceOnScaleOut` di `live-migration.cjs` baris 636, ketika shard baru seperti Shard D dibuat saat beban naik, sistem mengambil irisan bucket secara proporsional dari shard lama lalu memanggil `migrateBuckets` untuk menyalin (`copy/upsert`) seluruh data `orders`, `order_items`, `users`, `buyer_quota`, dan kuota stok ke shard baru terlebih dahulu. Baru di tahap `finalized` baris 369—setelah data dipastikan aman di shard baru dan routing `topology-manifest.json` berpindah—baris lama di shard asal dibersihkan agar tidak terjadi duplikasi antar-shard.*
>
> *Sedangkan untuk mengembalikan datanya saat beban turun, fungsi `scaleInRetireShard` di baris 672 menandai shard sebagai `draining` lalu memanggil `migrateBuckets` kembali secara round-robin untuk memindahkan **semua** data pesanan, user, kuota, dan stok dari Shard D kembali ke Shard A, B, dan C sebelum Shard D dimatikan."*

---

## Bagian 4 — Kontrol CDN di Backend *(Penjelasan Kode, ~1 menit)*

### Tutorial / Langkah di Layar (VS Code)
1. Buka **Tab 4 (`backend/src/api/server.js`)** pada **baris `20–50`**.
2. Sorot `cdnEdgeHosts`, `AbortSignal.timeout(2500)`, `X-Asset-Via`, dan `X-Asset-Fallback: express`.

### Dialog
> *"Poin keempat, kontrol CDN di backend terletak di `backend/src/api/server.js` baris 20 sampai 50. Backend mencegat setiap request `/assets/*` dan mengontrol pengambilannya melalui daftar `cdnEdgeHosts` (`LOCAL_EDGE_HOST` lalu `PEER_EDGE_HOST`) dengan timeout 2,5 detik.*
>
> *Pertama backend meminta aset ke Edge lokal; jika gagal atau timeout, backend otomatis melakukan failover ke Edge situs seberang, meneruskan header cache (`X-Cache-Status`, `X-Edge-Site`, `Cache-Control`), dan menyematkan header jejak `X-Asset-Via: backend-><host>`. Jika kedua Edge mati bersamaan, backend mengaktifkan jaring pengaman terakhir di baris 48 untuk melayani aset statis langsung dari Express dengan header `X-Asset-Fallback: express`."*

---

## Bagian 5 — Demo Failover Fisik 2 Laptop (`teduh-2host`, untuk Link YouTube, ~2–3 menit)

> **Catatan:** Pastikan `teduh-2host` di Mesin 1 dan Mesin 2 sudah dalam kondisi reset bersih dan sehat di `http://<MESIN_2_IP>:8080` (ganti `20.5.24.126` di bawah jika IP Wi-Fi Mesin 2 berubah).

### Tutorial / Langkah di Layar

#### Langkah 1 — Kondisi Awal (Kedua Laptop Hidup)
1. Buka `http://20.5.24.126:8080` di browser dan login sebagai **`Alya Demo`**.
2. Buat 1–2 order lewat UI, atau jalankan di PowerShell untuk membuat order di semua shard (`a, b, c`):
   ```powershell
   node -e "(async()=>{ const b='http://20.5.24.126:8080'; for(const uid of [1,2,3]){ const lg=await fetch(b+'/api/session/demo-login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({user_id:uid})}); const co=await fetch(b+'/api/flashsale/checkout',{method:'POST',headers:{'content-type':'application/json',cookie:lg.headers.get('set-cookie'),'idempotency-key':require('crypto').randomUUID()},body:JSON.stringify({user_id:uid,payment_method:'QRIS',items:[{product_id:1,quantity:1}]})}); console.log('UID',uid,'->',co.status,'shard=',co.headers.get('x-shard-owner')); } })()"
   ```
3. Buka `http://20.5.24.126:8080/api/stats` dan tunjukkan jumlah order awal di Shard `a`, `b`, dan `c`.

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
