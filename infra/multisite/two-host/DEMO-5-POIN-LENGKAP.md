# Panduan Demo Lengkap 5 Poin Arsitektur TEDUH (UAS)

Agar seluruh 5 poin berjalan mulus saat demo:
- **Poin 1, 2, 3, dan 4** didemokan pada **Mode 1-Laptop (`teduh-multisite` · `http://127.0.0.1:8080`)**, karena mode ini menjalankan multi-server kontainer penuh (`backend-j-1..6`, `backend-s-1..6`) dan mendukung **Auto-Scale Backend + Auto-Sharding Database (`Shard D`) otomatis** lewat `db-scaler.cjs`.
- **Poin 5 (Failover Fisik 2 Laptop)** didemokan pada **Mode 2-Laptop (`teduh-2host` · `http://20.5.24.126:8080`)** dengan mematikan Laptop 1 (`Site J`) secara fisik dan membuktikan **0 kehilangan data** di Laptop 2 (`Site S`). *(IP `20.5.24.126` adalah `MESIN_2_IP` saat ini di `.env.2host`; sesuaikan jika IP Wi-Fi berubah).*

> **Kenapa Poin 1 (Login Multi-Server) bisa di 1 laptop?**
> Karena pada `teduh-multisite` sudah berjalan **banyak server backend terpisah** (`backend-j-1`, `backend-j-2`, `backend-s-1`, `backend-s-2` dst.) dalam kontainer masing-masing yang berbagi **Redis Session (`teduh-sessions`) + Redis Sentinel**. Request `/_site/site-j/api/session/me` dan `/_site/site-s/api/session/me` langsung membuktikan sesi terbaca lintas server/situs. *(Saat demo Poin 5 di 2 laptop, kita juga tetap bisa menunjukkan sesi login bertahan lintas 2 laptop fisik).*

---

## BAGIAN I — Demo Poin 1–4 di 1 Laptop (`teduh-multisite`)

### Persiapan Awal (`teduh-multisite`)
Jika sebelumnya `teduh-2host` sedang berjalan di laptop ini, hentikan dulu, lalu nyalakan `teduh-multisite` + daemon `db-scaler` dan reset stok kanonik `940`:
```powershell
docker compose -p teduh-2host stop
docker compose -p teduh-multisite start
node -e "const { getContext, ensureTopology, ensureScalerDaemon } = require('./scripts/multisite/stack.cjs'); const { bootstrapShards } = require('./scripts/multisite/bootstrap-shards.cjs'); (async()=>{ const ctx=getContext(); await bootstrapShards(ctx, ensureTopology(ctx), { openWindow:true, resetRights:true, syntheticBuyers:true, syntheticBuyerCount:3000, allowResetWithOrders:true }); console.log('Daemon:', ensureScalerDaemon(ctx)); console.log('Ready!'); })();"
```

---

## Poin 1: Login Multi-Server

### Penjelasan Konsep
Di storefront TEDUH, login dilakukan lewat **pemilih akun pembeli** (`Tamu` → `Alya Demo`, `Bima Demo`, `Citra Demo`) yang memanggil `POST /api/session/demo-login`. Backend membuat token sesi acak 32-byte, menyimpannya ke **Redis Session (`teduh-sessions`)** yang direplikasi dari `redis-session-j` (Primary) ke `redis-session-s` (Replica) dengan **Redis Sentinel (quorum 2/3)**, serta mengirim cookie `flash_demo` ke browser. Karena sesi tidak disimpan di memori lokal Node.js, pengguna yang login di satu server/situs otomatis dikenali oleh seluruh replika backend.

### Langkah Demo
1. Buka `http://127.0.0.1:8080` di browser.
2. Pada pojok atas halaman, ubah akun dari `Tamu` menjadi **`Alya Demo`** (`user_id: 1`).
3. Buka tab baru di browser yang sama lalu akses kedua endpoint berikut:
   - `http://127.0.0.1:8080/_site/site-j/api/session/me`
   - `http://127.0.0.1:8080/_site/site-s/api/session/me`
4. **Hasil yang ditunjukkan:** Keduanya mengembalikan JSON `{"id":1,"name":"Alya Demo",...}` meskipun dilayani oleh server backend yang berbeda (`site-j` vs `site-s`).

---

## Poin 2: Auto-Scale (Backend & Database)

### Penjelasan Konsep
Daemon otonom `db-scaler.cjs` (bersama `backend-scaler.cjs`) memantau metrik multi-sinyal setiap 5 detik (CPU PostgreSQL, rasio koneksi pool, *orders/sec*, latensi transaksi, *lock wait*, dan CPU backend) dengan batas anggaran RAM `14336 MiB` (`14 GiB` pada host 15,5 GiB WSL2):
- Beban HTTP/CPU backend tinggi → otomatis menambah replika **Backend (`2 → 6` per situs)**.
- Beban tulis/DB tinggi → otomatis membuat **Database Shard baru (`Shard D`)** dan memindahkan sebagian bucket secara *live*.
- Setelah beban turun dan melewati *cooldown* → otomatis *scale-in* kembali.

### Langkah Demo
1. Pastikan log daemon berjalan normal:
   ```powershell
   Get-Content ".multisite-runtime\teduh-multisite\db-scaler-daemon.jsonl" -Tail 5
   ```
2. Jalankan uji beban `k6` untuk memicu lonjakan trafik:
   ```powershell
   k6 run -e BASE_URL=http://127.0.0.1:8080 -e DURATION=60s -e VUS=300 tests/multisite/multisite-bench.js
   ```
3. Sambil `k6` berjalan, pantau TUI autoscaling monitor secara *real-time* di terminal lain:
   ```powershell
   node scripts/multisite/db-scaler.cjs watch
   ```
   *(Atau jika ingin melihat daftar container / log mentah secara langsung:)*
   ```powershell
   Get-Content ".multisite-runtime\teduh-multisite\db-scaler-daemon.jsonl" -Wait -Tail 5
   ```
   ```powershell
   docker ps --filter "name=teduh-multisite" --format "{{.Names}}|{{.Status}}" | Sort-Object
   ```
4. **Hasil yang ditunjukkan:**
   - Pada log terlihat `backendCountJ` / `backendCountS` naik (`2 → 4/6`) dan `activeShards` naik (`3 → 4`, memunculkan `pg-d-j`, `pg-d-s`, `pool-d-j`, `pool-d-s`).
   - Setelah `k6` selesai, sistem otomatis *scale-in* kembali saat idle.

---

## Poin 3: CDN Distribution (Opsi A — CDN di Belakang Backend)

### Penjelasan Konsep
Sesuai revisi desain arsitektur (**Opsi A**), jalur aset statis (`/assets/*`) mengikuti alur:
`global-router → ingress-{j,s} → backend-{j,s} → edge-{j,s} (Nginx Cache 256m LRU, TTL 5m) → minio-{j,s} (28 aset terverifikasi SHA-256)`.
- Backend memanggil `LOCAL_EDGE_HOST` terlebih dahulu, lalu *failover* ke `PEER_EDGE_HOST` lintas situs lewat `xsite-assets` jika Edge lokal gagal.
- Jika kedua Edge mati bersamaan, Express melayani aset lokal (`X-Asset-Fallback: express`).
- PostgreSQL tidak pernah disentuh untuk pengiriman byte gambar.

### Langkah Demo
1. Uji cache normal (request ke-1 `MISS`/`EXPIRED`, request ke-2 `HIT`):
   ```powershell
   node -e "(async()=>{
     const u = 'http://127.0.0.1:8080/assets/product-images/phone-x-v1.webp';
     const r1 = await fetch(u); console.log('Req 1:', r1.status, 'via=', r1.headers.get('x-asset-via'), 'cache=', r1.headers.get('x-cache-status'));
     const r2 = await fetch(u); console.log('Req 2:', r2.status, 'via=', r2.headers.get('x-asset-via'), 'cache=', r2.headers.get('x-cache-status'));
   })()"
   ```
2. Uji **Peer Failover CDN** (hentikan `edge-j`, aset tetap `200 OK` lewat `edge-s`):
   ```powershell
   docker stop teduh-multisite-edge-j-1
   node -e "(async()=>{ const r = await fetch('http://127.0.0.1:8080/_site/site-j/assets/product-images/phone-x-v1.webp'); console.log('Peer failover:', r.status, 'via=', r.headers.get('x-asset-via'), 'edge=', r.headers.get('x-edge-site')); })()"
   ```
3. Uji **Express Fallback** (hentikan `edge-s` juga, backend melayani `X-Asset-Fallback: express`), lalu nyalakan kembali keduanya:
   ```powershell
   docker stop teduh-multisite-edge-s-1
   node -e "(async()=>{ const r = await fetch('http://127.0.0.1:8080/_site/site-j/assets/product-images/phone-x-v1.webp'); console.log('Fallback:', r.status, 'fb=', r.headers.get('x-asset-fallback')); })()"
   docker start teduh-multisite-edge-j-1 teduh-multisite-edge-s-1
   ```
4. Di **Browser → F12 DevTools → Network**, klik request gambar produk untuk memperlihatkan header `X-Asset-Via` dan `x-cache-status: HIT`.

---

## Poin 4: Sharding Database Otomatis

### Penjelasan Konsep
Backend berperan sebagai **Shard Router O(1)** berbasis `topology-manifest.json` yang membagi **4.096 virtual bucket** (`buyer_bucket = (user_id × 37) % 4096`) ke shard aktif:
- **Shard A** (Primary di `Site J`), **Shard B** (Primary di `Site S`), **Shard C** (Primary di `Site J`).
- Tiap shard dilayani **1 pasang `Pgpool-II 4.6`** per situs (*connection pooler* & pemisah R/W).
- Saat beban tinggi (seperti pada Poin 2), `live-migration.cjs` otomatis membuat **Shard D** dan memindahkan sebagian bucket tanpa *downtime*.

### Langkah Demo
1. Lakukan checkout untuk 3 pengguna berbeda (`user_id: 1, 2, 3`) dan tampilkan header `X-Shard-Owner` & `X-Durability-Mode`:
   ```powershell
   node -e "(async()=>{
     const base = 'http://127.0.0.1:8080';
     for (const uid of [1, 2, 3]) {
       const lg = await fetch(base+'/api/session/demo-login', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ user_id: uid }) });
       const cookie = lg.headers.get('set-cookie');
       const co = await fetch(base+'/api/flashsale/checkout', {
         method:'POST',
         headers:{ 'content-type':'application/json', cookie, 'idempotency-key': require('crypto').randomUUID() },
         body: JSON.stringify({ user_id: uid, payment_method: 'QRIS', items: [{ product_id: 1, quantity: 1 }] })
       });
       console.log('UID', uid, '->', co.status, 'shard=', co.headers.get('x-shard-owner'), 'durability=', co.headers.get('x-durability-mode'));
     }
   })()"
   ```
2. **Hasil yang ditunjukkan:**
   - `UID 1` (`Alya Demo`) → **`shard=b`** (ID order `2000...`).
   - `UID 2` (`Bima Demo`) → **`shard=c`** (ID order `3000...`).
   - `UID 3` (`Citra Demo`) → **`shard=a`** (ID order `1000...`).
   - Semuanya berstatus `durability=PROTECTED` (`SyncRep FIRST 1`).
3. Cek `http://127.0.0.1:8080/api/stats` untuk memperlihatkan jumlah order terdistribusi per shard (`perShard.a/b/c.orders`).

---

## BAGIAN II — Demo Poin 5 di 2 Laptop (`teduh-2host`)

### Persiapan Transisi ke Mode 2 Laptop
Hentikan `teduh-multisite` di Laptop 1 (`docker compose -p teduh-multisite stop`) dan nyalakan **Mesin 2 (Laptop Teman)** + **Mesin 1 (Laptop Utama)** sesuai [SETUP-2-LAPTOP-DETAIL.md](file:///d:/Kuliah/SEM%205/Cloud%20Computing/Flash-sale_E-Commerce/infra/multisite/two-host/SETUP-2-LAPTOP-DETAIL.md), lalu akses melalui `http://20.5.24.126:8080`.

### Penjelasan Konsep
- **Mesin 1 (`Site J`)** menjalankan seluruh layanan `Site J` (Primary Shard A & C, Standby Shard B, Redis Session Primary).
- **Mesin 2 (`Site S` + `global-router` + `Zona Recovery`)** menjalankan titik masuk `:8080`, `Site S` (Primary Shard B, Standby Shard A & C, Redis Session Replica), serta `redis-sentinel-r` (voter ke-3).
- Karena `SyncRep FIRST 1` memastikan setiap transaksi tersimpan di kedua laptop sebelum membalas `201 CREATED`, mematikan **Mesin 1 (`Site J`)** menghasilkan **0 data hilang (RPO = 0)**.

### Langkah Demo
1. **Kondisi Awal (Kedua Laptop Hidup):**
   - Buka `http://20.5.24.126:8080`, login sebagai **`Alya Demo`**, dan buat beberapa order di ke-3 shard (atau jalankan skrip checkout `UID 1, 2, 3` ke `http://20.5.24.126:8080`).
2. **Matikan Mesin 1 (`Site J` Mati Total):**
   - Matikan Wi-Fi di Mesin 1, atau jalankan di **Mesin 1**:
     ```powershell
     docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-j.yml stop
     ```
3. **Promosi Failover di Mesin 2 (`Site S`):**
   - `global-router` (`:8080`) dan `CDN Edge` (`backend->edge-s`) otomatis melayani lewat `Site S`.
   - Promosikan `pg-a-s`, `pg-c-s`, lepaskan kewajiban `SyncRep` di `pg-b-s`, dan promosikan `redis-session-s` (`10.88.10.12`) di **Mesin 2**:
     ```powershell
     docker exec teduh-2host-pg-a-s-1 su - postgres -c "pg_ctl promote -D /var/lib/postgresql/data -W"
     docker exec teduh-2host-pg-c-s-1 su - postgres -c "pg_ctl promote -D /var/lib/postgresql/data -W"
     docker exec teduh-2host-pg-b-s-1 psql -U postgres -d flashsale_db -c "ALTER SYSTEM SET synchronous_standby_names = '';" -c "SELECT pg_reload_conf();"
     docker exec teduh-2host-redis-session-s-1 sh -c 'redis-cli -a "$FLASH_REDIS_PASSWORD" --no-auth-warning REPLICAOF NO ONE'
     docker exec teduh-2host-redis-sentinel-s-1 sh -c 'redis-cli -p 26379 SENTINEL REMOVE teduh-sessions; redis-cli -p 26379 SENTINEL MONITOR teduh-sessions 10.88.10.12 6379 2; redis-cli -p 26379 SENTINEL SET teduh-sessions auth-pass "$REDIS_PASSWORD"'
     docker exec teduh-2host-redis-sentinel-r-1 sh -c 'redis-cli -p 26379 SENTINEL REMOVE teduh-sessions; redis-cli -p 26379 SENTINEL MONITOR teduh-sessions 10.88.10.12 6379 2; redis-cli -p 26379 SENTINEL SET teduh-sessions auth-pass "$REDIS_PASSWORD"'
     ```
   - Update `topology-manifest.json` di Mesin 2 (`a, c` → `site-s`), arahkan `pool-a-s`/`pool-c-s` ke node lokal (`--no-deps`), dan restart `backend-s-1` & `backend-s-2`:
     ```powershell
     node -e "const fs=require('fs'), p='.multisite-runtime/teduh-2host/topology-manifest.json'; const m=JSON.parse(fs.readFileSync(p,'utf8')); m.shards.a.primarySite='site-s'; m.shards.a.standbySite='site-j'; m.shards.c.primarySite='site-s'; m.shards.c.standbySite='site-j'; m.generation=(m.generation||1)+1; fs.writeFileSync(p, JSON.stringify(m,null,2));"
     (Get-Content infra/multisite/two-host/docker-compose.site-s.yml) -replace 'PG_NODE_0_HOST: "pg-a-j"', 'PG_NODE_0_HOST: "pg-a-s"' -replace 'PG_NODE_0_HOST: "pg-c-j"', 'PG_NODE_0_HOST: "pg-c-s"' | Set-Content infra/multisite/two-host/docker-compose.site-s.yml
     docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-s.yml up -d --no-deps pool-a-s pool-c-s
     docker restart teduh-2host-backend-s-1 teduh-2host-backend-s-2
     ```
4. **Verifikasi Akhir di Browser Mesin 2 (`http://127.0.0.1:8080`):**
   - Browser tetap login sebagai **`Alya Demo`** (sesi tetap hidup lintas laptop).
   - Gambar produk tetap tampil (`backend->edge-s`).
   - Cek `http://127.0.0.1:8080/_site/site-s/api/stats` → seluruh order sebelum failover tetap utuh (**0 data hilang**), dan checkout baru di semua shard (`a, b, c`) tetap sukses (`201 CREATED`).
