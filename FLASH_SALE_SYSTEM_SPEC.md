> Legacy baseline specification. Current local implementation and run commands are in [README.md](README.md) and [the v2.4 implementation summary](docs/FLASHSALE_IMPLEMENTATION_v2.4.md).

# Spesifikasi Teknis & Blueprint Implementasi: Sistem Flash Sale E-Commerce

> **Arsip rancangan awal.** Rancangan di bawah menggunakan Redis Lua dan RabbitMQ. Untuk implementasi yang berlaku, gunakan [rencana checkpoint](docs/FLASHSALE_IMPLEMENTATION_CHECKPOINTS.md), spesifikasi P1–P5 di direktori docs, dan [ringkasan implementasi](docs/FLASHSALE_IMPLEMENTATION_v2.4.md).

---

## 1. Tujuan & Standar Keberhasilan Sistem

Sistem wajib memenuhi 5 jaminan teknis berikut:
1. **Anti-Jebol (*Traffic Spike Resilience*):** Mampu menangani simulasi 10 hingga 1.000+ *Virtual Users* (VU) secara bersamaan melalui distribusi beban Nginx, replika API *stateless*, *in-memory locking* Redis, dan antrean RabbitMQ.
2. **Anti-Stok Minus (*Zero Overselling*):** Dijaga dua lapis—pemotongan atomik sub-2ms di **Redis** dan *constraint* keras `CHECK (stock >= 0)` + `SELECT ... FOR UPDATE` di **PostgreSQL**.
3. **Anti-Pesanan Ganda (*Idempotency*):** Setiap klik beli membawa header `Idempotency-Key` (UUID v4). Pengulangan permintaan (*retry*) akibat koneksi terputus atau *failover* database tidak boleh menghasilkan pesanan ganda.
4. **Anti-Stok Nyangkut (*Stock Reclamation*):** Pesanan dengan status `PENDING_PAYMENT` yang melewati batas waktu pembayaran (TTL 10 menit) otomatis diubah menjadi `EXPIRED` dan stoknya dikembalikan ke PostgreSQL serta Redis.
5. **Tahan Bencana (*Disaster Recovery*):** Saat kontainer database dihapus paksa (`docker rm -f flashsale-postgres`) di tengah puncak *stress test*, sistem dapat dipulihkan dari *snapshot* terbaru (**RPO <= 30 detik**, **RTO <= 3 menit**), stok Redis diselaraskan ulang dengan database, dan hasil audit SQL membuktikan **0 stok minus** serta **0 pesanan ganda**.

---

## 2. Arsitektur 3 Jalur Lurus (Linear Architecture)

Sistem dibagi menjadi 3 jalur yang terisolasi penuh:

```text
[JALUR 1: ASET STATIS / GAMBAR PRODUK]
Pembeli ---> Nginx Edge CDN (:8081) --(Cache MISS)--> MinIO Object Storage (:9000)

[JALUR 2: ALUR UTAMA CHECKOUT (LURUS KIRI -> KANAN)]
Pembeli ---> Nginx Load Balancer (:8080) ---> Backend API (3 Replika Stateless)
                                                     |  ^
                                       (3. Lua Lock) v  | (OK / 409 Sold Out)
                                                Redis (+ AOF)
                                                     |
                                     (4. Jika OK)    v
             PostgreSQL Primary <--- Order Worker <--- RabbitMQ (Queue + DLQ)
                  (ACID)            (Backpressure)

[JALUR 3: REKONSILIASI STOK & BACKUP DRP]
Redis (+ AOF) <--- Sync & Reclamation Worker <---> PostgreSQL Primary <---> Host Backup (./backups/*.dump)
```

---

## 3. Tech Stack & Spesifikasi Kontainer (Docker Compose)

| Service Name | Image / Teknologi | Port | Replicas | Batas Resource (Laptop Friendly) | Fungsi Utama |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `nginx-cdn` | `nginx:1.27-alpine` | `8081:80` | 1 | 0.5 CPU / 256MB | Edge CDN dengan `proxy_cache` dan header `X-Cache-Status` (`HIT`/`MISS`). |
| `minio` | `minio/minio:latest` | `9000:9000`, `9001:9001` | 1 | 0.5 CPU / 512MB | Origin Object Storage (S3-compatible) untuk menyimpan foto produk. |
| `nginx-lb` | `nginx:1.27-alpine` | `8080:80` | 1 | 0.5 CPU / 256MB | Load Balancer (Round-Robin), Rate Limiting, Fail-Fast Timeout (3s), dan menyajikan UI Frontend (`/`). |
| `backend-api` | Node.js 20 + Express.js | Internal `3000` | 3 | 0.5 CPU / 256MB per replika | Ingestion API *stateless*: Read Cache, Redis Lua Lock, Publish RabbitMQ, Circuit Breaker. |
| `redis` | `redis:7-alpine` | `6379:6379` | 1 | 0.5 CPU / 512MB | In-Memory Store dengan `--appendonly yes` (AOF): Cache katalog, Atomic Lock, Idempotency. |
| `rabbitmq` | `rabbitmq:3-management-alpine` | `5672:5672`, `15672:15672` | 1 | 0.5 CPU / 512MB | Message Broker dengan *durable queue* (`flashsale.orders`) dan *Dead-Letter Queue* (`flashsale.orders.dlq`). |
| `order-worker` | Node.js 20 | — | 2 | 0.5 CPU / 256MB per replika | Konsumen RabbitMQ terkendali (`prefetch=10`), menulis pesanan ACID ke PostgreSQL. |
| `sync-worker` | Node.js 20 | — | 1 | 0.25 CPU / 128MB | Layanan latar belakang untuk mengembalikan stok order `EXPIRED` & mengeksekusi rekonsiliasi stok pasca-DR. |
| `postgres` | `postgres:16-alpine` (`container_name: flashsale-postgres`) | `5432:5432` | 1 | 1.5 CPU / 1GB | Single Source of Truth (ACID, `FOR UPDATE`, `CHECK (stock >= 0)`, `UNIQUE`). |

> **Catatan Penting Volume Docker:**
> - Data aktif PostgreSQL menggunakan *named volume* `pg_data:/var/lib/postgresql/data`.
> - Arsip *backup* DRP **wajib** disimpan di direktori *host* (`./backups`) di luar siklus hidup kontainer PostgreSQL agar tetap utuh saat `docker rm -f flashsale-postgres` dijalankan.
> - Tambahkan `healthcheck` pada `postgres`, `redis`, `rabbitmq`, dan `minio` agar seluruh *service* menunggu dependensinya siap.

---

## 4. Struktur Direktori Proyek

```text
flashsale-ecommerce/
├── docker-compose.yml
├── .env.example
├── README.md
├── backups/                         # Direktori host untuk file backup_*.dump (gitignored)
├── nginx/
│   ├── lb.conf                      # Konfigurasi Load Balancer (:8080) + Rate Limit + Frontend
│   └── cdn.conf                     # Konfigurasi Edge CDN (:8081) + proxy_cache -> MinIO
├── database/
│   ├── init.sql                     # Skema tabel, constraint anti-overselling, dan seed data awal
│   └── audit.sql                    # 3 kueri audit SQL pembuktian DR Test
├── backend/
│   ├── Dockerfile
│   ├── package.json
│   └── src/
│       ├── config/
│       │   ├── db.js                # pg.Pool dengan limit koneksi ketat & timeout singkat
│       │   ├── redis.js             # Klien Redis + loader skrip Lua
│       │   └── rabbitmq.js          # Koneksi AMQP + deklarasi Queue & DLQ
│       ├── lua/
│       │   └── reserve_stock.lua    # Skrip atomik Redis (Pause Gate + Idempotency + User Limit + DECR)
│       ├── api/
│       │   └── server.js            # Express.js Ingestion API + Circuit Breaker
│       └── workers/
│           ├── orderWorker.js       # Konsumen RabbitMQ -> ACID PostgreSQL
│           ├── syncWorker.js        # Cron Reclamation order EXPIRED (>10 menit)
│           └── reconcile.js         # Skrip CLI sinkronisasi ulang PostgreSQL -> Redis pasca-DR
├── frontend/
│   ├── index.html                   # UI ringan: Countdown sync waktu server, katalog, tombol Beli & Bayar
│   ├── app.js                       # Logika time offset, UUID Idempotency-Key, status polling
│   ├── styles.css
│   └── seed-images/                 # Gambar dummy produk (WebP/SVG) untuk di-upload otomatis ke MinIO
├── scripts/
│   ├── init-minio.sh                # Buat bucket public 'product-images' & upload seed images
│   ├── seed-redis.js                # Muat stok awal & katalog dari PostgreSQL ke Redis sebelum event
│   ├── backup.sh                    # Daemon pg_dump otomatis setiap 15 detik (RPO <= 30s)
│   └── recover.sh                   # Pemulihan otomatis pasca-crash (up DB -> pg_restore -> reconcile.js)
└── tests/
    ├── stress-test.js               # Skrip k6 10 -> 1000 VU dengan retry Idempotency-Key saat DB mati
    └── cdn-stress-test.js           # Skrip k6 komparasi performa gambar CDN (:8081) vs Origin
```

---

## 5. Skema Database PostgreSQL (`database/init.sql`)

```sql
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS products (
    id SERIAL PRIMARY KEY,
    sku VARCHAR(50) NOT NULL UNIQUE,
    name VARCHAR(150) NOT NULL,
    description TEXT,
    price NUMERIC(12, 2) NOT NULL,
    image_path VARCHAR(255) NOT NULL,          -- Contoh: /assets/product-images/phone-x.webp
    initial_stock INT NOT NULL CHECK (initial_stock >= 0),
    stock INT NOT NULL CHECK (stock >= 0),     -- BENTENG KERAS ANTI-OVERSELLING
    max_per_user INT NOT NULL DEFAULT 1,
    sale_start_at TIMESTAMPTZ NOT NULL,
    sale_end_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
    id BIGSERIAL PRIMARY KEY,
    idempotency_key UUID NOT NULL UNIQUE,      -- BENTENG KERAS ANTI-PESANAN GANDA
    user_id VARCHAR(100) NOT NULL,
    product_id INT NOT NULL REFERENCES products(id),
    quantity INT NOT NULL CHECK (quantity > 0),
    total_price NUMERIC(12, 2) NOT NULL,
    status VARCHAR(30) NOT NULL CHECK (status IN ('PENDING_PAYMENT', 'CONFIRMED', 'EXPIRED', 'FAILED')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_orders_status_expires ON orders (status, expires_at);
CREATE INDEX idx_orders_user_product ON orders (user_id, product_id);

-- Seed 3 produk flash sale (termasuk produk utama dengan initial_stock = 100 atau 500 untuk stress test)
INSERT INTO products (sku, name, description, price, image_path, initial_stock, stock, max_per_user, sale_start_at, sale_end_at)
VALUES
  ('FS-PHONE-01', 'Flagship Phone X 5G (Flash Sale)', 'Stok sangat terbatas diskon 70%.', 2999000, '/assets/product-images/phone-x.webp', 200, 200, 1, NOW() - INTERVAL '1 minute', NOW() + INTERVAL '2 hours'),
  ('FS-LAPTOP-02', 'Gaming Laptop Pro 15', 'RTX Series edisi Flash Sale.', 8499000, '/assets/product-images/laptop-pro.webp', 50, 50, 1, NOW() - INTERVAL '1 minute', NOW() + INTERVAL '2 hours'),
  ('FS-HEADSET-03', 'Wireless ANC Headset', 'Audio studio harga promo.', 349000, '/assets/product-images/headset.webp', 300, 300, 2, NOW() - INTERVAL '1 minute', NOW() + INTERVAL '2 hours')
ON CONFLICT (sku) DO NOTHING;
```

---

## 6. Spesifikasi Redis & Skrip Atomik Lua (`backend/src/lua/reserve_stock.lua`)

### Struktur Key di Redis
- `system:flashsale:reconciling` — Flag `'1'` (TTL 60s) saat `reconcile.js` sedang menyelaraskan stok pasca-DR.
- `catalog:products` — JSON cache daftar produk (TTL 30 detik, mengurangi beban baca DB).
- `stock:product:{productId}` — Integer sisa kuota stok cepat.
- `idem:{idempotencyKey}` — Status kunci idempotensi (`QUEUED` / `PENDING_PAYMENT` / `CONFIRMED`, TTL 3600 detik).
- `user_bought:{productId}:{userId}` — Jumlah unit yang sudah dipesan pengguna pada produk tertentu.

### Logika Wajib `reserve_stock.lua`
Eksekusi harus dilakukan dalam **satu panggilan atomik** agar bebas dari *race condition*:
1. Cek `KEYS[1]` (`system:flashsale:reconciling`): jika bernilai `'1'`, kembalikan kode `-3` (`RECONCILING_PAUSE` -> HTTP `503`).
2. Cek `KEYS[2]` (`idem:{uuid}`): jika sudah ada, kembalikan kode `-2` (`DUPLICATE_REQUEST` -> HTTP `409`).
3. Cek `KEYS[3]` (`user_bought:{productId}:{userId}`): jika `current + qty > max_per_user`, kembalikan kode `-4` (`USER_LIMIT_EXCEEDED` -> HTTP `409`).
4. Cek `KEYS[4]` (`stock:product:{productId}`): jika nilainya `nil` atau `< qty`, kembalikan kode `-1` (`SOLD_OUT` -> HTTP `409`).
5. Jika semua valid:
   - `DECRBY KEYS[4] qty`
   - `INCRBY KEYS[3] qty`
   - `SET KEYS[2] "QUEUED" EX 3600`
   - Kembalikan nilai sisa stok terbaru (`>= 0`).

> **Kompensasi Wajib di Backend API:** Jika skrip Lua berhasil memotong stok di Redis, tetapi proses *publish* pesan ke RabbitMQ gagal/error, Backend API **wajib** segera membatalkan kunci di Redis (`INCRBY` stok, `DECRBY` user_bought, `DEL` idem) sebelum mengembalikan HTTP `503`.

---

## 7. Kontrak REST API (`backend/src/api/server.js`)

Seluruh endpoint berada di balik Nginx Load Balancer (`http://localhost:8080`).

| Method & Endpoint | Fungsi | Header / Body Wajib | Respons Sukses & Error |
| :--- | :--- | :--- | :--- |
| `GET /api/time` | Sinkronisasi waktu server untuk *countdown* frontend | — | `200 OK`: `{ "server_time": "ISO-8601", "epoch_ms": 1795000000000 }` |
| `GET /api/health` | Cek status API, Redis, dan RabbitMQ | — | `200 OK` atau `503 Service Unavailable` |
| `GET /api/products` | Ambil katalog produk (prioritas dari Redis Cache, fallback ke PostgreSQL) | — | `200 OK`: Daftar produk + sisa stok terkini dari Redis |
| `POST /api/flashsale/checkout` | Jalur utama pembelian (*high-concurrency*) | Header: `Idempotency-Key: <UUID v4>`<br>Body: `{ "user_id": "u1", "product_id": 1, "quantity": 1 }` | `202 Accepted`: `{ "status": "QUEUED", "order_ref": "<uuid>", "remaining_estimate": 199 }`<br>`409 Conflict`: Stok habis / duplikat / limit user<br>`429 Too Many Requests`: Rate limit Nginx<br>`503 Service Unavailable`: Mode rekonsiliasi / broker gangguan |
| `GET /api/flashsale/orders/:idempotencyKey` | Cek status pemrosesan pesanan oleh klien (*polling*) | — | `200 OK`: Status terkini (`QUEUED`, `PENDING_PAYMENT`, `CONFIRMED`, `EXPIRED`) |
| `POST /api/flashsale/orders/:idempotencyKey/pay` | Simulasi pembayaran (mengubah `PENDING_PAYMENT` -> `CONFIRMED`) | — | `200 OK`: `{ "status": "CONFIRMED" }`<br>`409 Conflict`: Jika order sudah `EXPIRED` |

---

## 8. Spesifikasi Worker & Ketahanan Database

### A. Konfigurasi `pg.Pool` (`backend/src/config/db.js`)
Untuk mencegah antrean *row-lock* menjatuhkan PostgreSQL atau membuat koneksi menggantung saat database mati:
- `max`: `15` koneksi per proses.
- `connectionTimeoutMillis`: `2000` (2 detik *fail-fast*).
- `idleTimeoutMillis`: `10000`.
- Setel parameter sesi `SET lock_timeout = '2000ms'`.

### B. `orderWorker.js` (RabbitMQ Consumer -> PostgreSQL ACID)
1. Konsumsi dari *durable queue* `flashsale.orders` dengan `channel.prefetch(10)` (*backpressure*).
2. Jalankan transaksi PostgreSQL:
   - `BEGIN`
   - Cek apakah `idempotency_key` sudah ada di tabel `orders`. Jika sudah ada, lakukan `ROLLBACK` dan `channel.ack(msg)` (aman secara idempoten).
   - Jalankan `SELECT id, price, stock FROM products WHERE id = $1 FOR UPDATE`.
   - Jika `stock < quantity`, `ROLLBACK`, kembalikan `ack`, dan log anomali.
   - Jalankan `UPDATE products SET stock = stock - $1, updated_at = NOW() WHERE id = $2`.
   - Jalankan `INSERT INTO orders (...) VALUES (..., $status, NOW() + INTERVAL '10 minutes')`.
     - Dukung env var `AUTO_CONFIRM_ORDER=true/false`: jika `false` (default e-commerce nyata), status awal `PENDING_PAYMENT`; jika `true` (mode cepat demo), langsung `CONFIRMED`.
   - `COMMIT`.
   - Perbarui status `idem:{uuid}` di Redis dan jalankan `channel.ack(msg)`.
3. **Penanganan DB Crash / Failover:**
   - Jika terjadi error koneksi database (`ECONNREFUSED`, `57P01`, timeout), lakukan `ROLLBACK`, tunggu jeda (*backoff* 1–2 detik), lalu `channel.nack(msg, false, true)` (*requeue*) hingga batas percobaan tertentu (misalnya 10x retry). Jika masih gagal permanen karena kesalahan data, arahkan ke `flashsale.orders.dlq` (*Dead-Letter Queue*).
   - Pesanan tetap aman mengantre di RabbitMQ selama kontainer PostgreSQL mati dan otomatis diproses begitu database pulih!

### C. `syncWorker.js` (Stock Reclamation Order Expired)
Berjalan periodik setiap **30 detik**:
1. Cari pesanan `PENDING_PAYMENT` dengan `expires_at < NOW()` menggunakan `SELECT ... FOR UPDATE SKIP LOCKED`.
2. Ubah status menjadi `EXPIRED` dan kembalikan stok ke tabel `products` (`stock = stock + quantity`) dalam transaksi ACID.
3. Setelah `COMMIT`, jalankan `INCRBY stock:product:{id} quantity` dan `DECRBY user_bought:{id}:{userId} quantity` di Redis agar kuota kembali tersedia bagi pembeli lain.

### D. `reconcile.js` (Rekonsiliasi Pasca-Crash DRP)
Dijalankan otomatis di akhir `scripts/recover.sh`:
1. Setel `SET system:flashsale:reconciling "1" EX 60` di Redis (menahan sementara *request checkout* baru dengan HTTP `503`).
2. Kueri PostgreSQL untuk menghitung stok sah setiap produk:
   ```sql
   SELECT
     p.id AS product_id,
     p.initial_stock,
     COALESCE(SUM(o.quantity) FILTER (WHERE o.status IN ('PENDING_PAYMENT', 'CONFIRMED')), 0)::int AS active_qty,
     (p.initial_stock - COALESCE(SUM(o.quantity) FILTER (WHERE o.status IN ('PENDING_PAYMENT', 'CONFIRMED')), 0)::int) AS true_stock
   FROM products p
   LEFT JOIN orders o ON o.product_id = p.id
   GROUP BY p.id, p.initial_stock;
   ```
3. Sinkronkan nilai `products.stock` di PostgreSQL jika ada ketidaksesuaian, lalu timpa seluruh key `stock:product:{id}`, `idem:{uuid}`, dan `user_bought:{productId}:{userId}` di Redis secara atomik menggunakan `redis.multi()`.
4. Hapus key `system:flashsale:reconciling` agar gerbang *checkout* kembali terbuka normal.

---

## 9. Spesifikasi Nginx Load Balancer & Edge CDN

### A. `nginx/lb.conf` (Port `8080`)
- Definisikan `upstream backend_cluster` menunjuk ke `backend-api:3000` (Docker DNS Round-Robin) dengan `keepalive 64`.
- Terapkan `limit_req_zone` (Token Bucket, misalnya `rate=20r/s` burst `40` nodelay per IP untuk demo/browser, dengan opsi variabel atau konfigurasi longgar saat k6 lokal berjalan dari 1 IP agar k6 tidak terblokir 429 secara tidak sengaja—sertakan catatan jelas cara mengaktifkan/menyesuaikan rate limit untuk stress test lokal).
- `proxy_connect_timeout 2s; proxy_read_timeout 3s;` untuk prinsip *fail-fast*.
- Sajikan file statis frontend (`index.html`, `app.js`, `styles.css`) pada `location /`.
- Teruskan `location /api/` ke `http://backend_cluster`.

### B. `nginx/cdn.conf` (Port `8081`)
- Definisikan `proxy_cache_path /var/cache/nginx/cdn levels=1:2 keys_zone=cdn_cache:50m max_size=500m inactive=24h use_temp_path=off;`.
- `location /assets/` melakukan `proxy_pass http://minio:9000/;` dengan:
  - `proxy_cache cdn_cache;`
  - `proxy_cache_valid 200 24h;`
  - `add_header X-Cache-Status $upstream_cache_status always;`
  - `add_header Cache-Control "public, max-age=86400, immutable" always;`
  - Header CORS `Access-Control-Allow-Origin *`.

---

## 10. Spesifikasi Frontend Ringan (`frontend/`)

1. **Server Time Synchronization:** Saat halaman dimuat, panggil `GET /api/time`, hitung `offset = serverEpochMs - Date.now()`, dan gunakan `Date.now() + offset` untuk menampilkan hitung mundur (*countdown*) sehingga manipulasi jam lokal perangkat tidak memengaruhi waktu buka tombol "Beli".
2. **Isolasi Gambar CDN:** Seluruh tag `<img src="http://localhost:8081/assets/product-images/...">` diarahkan ke Nginx Edge CDN (`:8081`), bukan ke server aplikasi (`:8080`).
3. **Alur Checkout & Polling:**
   - Generate UUID v4 untuk `Idempotency-Key` pada setiap sesi klik beli (kunci tombol agar anti *double-click*).
   - Kirim `POST /api/flashsale/checkout`.
   - Jika mendapat `202 Accepted`, lakukan *polling* ke `GET /api/flashsale/orders/:idempotencyKey` tiap 1 detik hingga status berubah menjadi `PENDING_PAYMENT` (tampilkan tombol **"Bayar Sekarang"** yang memanggil `POST .../pay`) atau `CONFIRMED`.
   - Tampilkan pesan jelas jika mendapat `409` ("Stok Habis / Melebihi Batas Beli") atau `503` ("Sistem sedang pemulihan, silakan coba sesaat lagi").

---

## 11. Skrip DRP, Stress Testing k6, dan Kueri Audit SQL

### A. `scripts/backup.sh` (Menjamin RPO <= 30 Detik)
Looping `docker exec flashsale-postgres pg_dump -U postgres -F c flashsale_db` setiap **15 detik**, menulis ke `./backups/backup_YYYYMMDD_HHMMSS.dump` menggunakan mekanisme *atomic rename* (`.tmp` lalu `mv` ke `.dump`) agar tidak pernah ada file backup korup/setengah jadi jika database mati tepat saat proses dump berlangsung.

### B. `scripts/recover.sh` (Menjamin RTO <= 3 Menit)
1. Catat waktu mulai `T0`.
2. Jalankan `docker compose up -d postgres`.
3. Tunggu hingga `pg_isready` sukses.
4. Ambil file `.dump` terbaru yang valid (ukuran > 0 byte) dari `./backups/`.
5. Eksekusi `pg_restore -U postgres -d flashsale_db --clean --if-exists`.
6. Jalankan `docker compose exec -T sync-worker node src/workers/reconcile.js`.
7. Catat waktu selesai `T1` dan cetak durasi pemulihan aktual (`RTO = T1 - T0 detik`).

### C. `tests/stress-test.js` & `tests/cdn-stress-test.js` (k6)
- **`stress-test.js`**:
  - Skenario bertahap: `10 -> 100 -> 500 -> 1000 VU`.
  - Setiap iterasi menghasilkan 1 `Idempotency-Key` (UUID v4) tetap dan `user_id` unik.
  - Jika respons `>= 500` atau `status === 0` (saat database/layanan terganggu), ulangi maksimal 3 kali menggunakan **`Idempotency-Key` yang sama** dengan jeda `1.5s`.
  - Pisahkan *Custom Metrics* k6: `orders_accepted_202`, `orders_rejected_409` (bukan error sistem), `rate_limited_429`, dan `server_errors_5xx`.
- **`cdn-stress-test.js`**:
  - Menguji unduhan paralel aset gambar ke `http://localhost:8081/assets/product-images/phone-x.webp` dan memverifikasi header `X-Cache-Status: HIT` untuk dibandingkan dengan akses langsung ke MinIO (`http://localhost:9000/product-images/phone-x.webp`).

### D. `database/audit.sql` (Bukti Wajib Pasca-Chaos DR Test)

```sql
-- 1. Bukti TIDAK ADA stok minus (Target wajib: 0 baris)
SELECT id, sku, stock FROM products WHERE stock < 0;

-- 2. Bukti TIDAK ADA pesanan ganda akibat retry saat crash (Target wajib: 0 baris)
SELECT idempotency_key, COUNT(*) AS duplicate_count
FROM orders
GROUP BY idempotency_key
HAVING COUNT(*) > 1;

-- 3. Bukti Keseimbangan Neraca Inventori (initial_stock = remaining_stock + active_orders)
SELECT
    p.id,
    p.sku,
    p.initial_stock,
    p.stock AS remaining_stock,
    COALESCE(SUM(o.quantity) FILTER (WHERE o.status IN ('PENDING_PAYMENT', 'CONFIRMED')), 0) AS active_reserved_or_sold,
    (p.stock + COALESCE(SUM(o.quantity) FILTER (WHERE o.status IN ('PENDING_PAYMENT', 'CONFIRMED')), 0)) AS reconciled_total,
    (p.initial_stock = p.stock + COALESCE(SUM(o.quantity) FILTER (WHERE o.status IN ('PENDING_PAYMENT', 'CONFIRMED')), 0)) AS is_balanced
FROM products p
LEFT JOIN orders o ON o.product_id = p.id
GROUP BY p.id, p.sku, p.initial_stock, p.stock;
```

---

## 12. Urutan Implementasi & Verifikasi untuk Antigravity

Bangun dan verifikasi proyek ini dengan urutan berikut:
1. Buat seluruh struktur direktori, `.env.example`, `database/init.sql`, `database/audit.sql`, dan aset gambar dummy di `frontend/seed-images/`.
2. Bangun kode backend (`config/`, `lua/reserve_stock.lua`, `api/server.js`, `workers/orderWorker.js`, `workers/syncWorker.js`, `workers/reconcile.js`) beserta `backend/Dockerfile`.
3. Bangun `frontend/` (`index.html`, `app.js`, `styles.css`) serta konfigurasi `nginx/lb.conf` dan `nginx/cdn.conf`.
4. Susun `docker-compose.yml` lengkap dengan *network*, *volumes*, *healthchecks*, dan *resource limits*.
5. Buat skrip operasional (`scripts/init-minio.sh`, `scripts/seed-redis.js`, `scripts/backup.sh`, `scripts/recover.sh`) dan pastikan seluruh file `.sh` berformat LF (*executable*).
6. Buat skrip pengujian `tests/stress-test.js` dan `tests/cdn-stress-test.js`, lalu lengkapi `README.md` dengan panduan langkah demi langkah mulai dari `docker compose up --build`, inisialisasi MinIO & Redis, eksekusi *stress test*, hingga simulasi Chaos DR (`docker rm -f flashsale-postgres` + `recover.sh` + `audit.sql`).
