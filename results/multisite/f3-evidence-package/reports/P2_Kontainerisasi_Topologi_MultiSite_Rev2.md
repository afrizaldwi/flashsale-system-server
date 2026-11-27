# Laporan Praktikum Pertemuan 2 — Kontainerisasi Multi-Site, Pgpool-II, Sentinel & Jalur Tulis R2 (Revision 2, Post-Audit R0–R6)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 2 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Surabaya)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Diagram Editable:** [P1_P2_MultiSite_AsBuilt.drawio](../diagrams/P1_P2_MultiSite_AsBuilt.drawio) · [P2_P3_Checkout_Ownership.drawio](../diagrams/P2_P3_Checkout_Ownership.drawio)

---

## Bab II (P2) — Kontainerisasi Multi-Site, Jaringan, Pgpool-II & Isolasi Pool R2 (`Cand 4a`)

### 2.1 Topologi Layanan & Pemisahan Domain Kegagalan (`31` Kontainer Default `N = 3`)
Konfigurasi baku `docker-compose.yml` + `docker-compose.shards.generated.yml` ([c2-verification.json](../../../results/multisite/c2-infra/c2-verification.json)) menjalankan **`31` kontainer sehat**: **`14` di Jakarta**, **`14` di Surabaya**, dan **`3` di zona pemulihan**, terpisah dalam **`11` jaringan Docker internal/terkendali** dan **`15` volume**.

> **Disclosure Batasan Redundansi Fisik:** Kedua situs aktif dan zona recovery berjalan pada satu WSL2 VM host Windows 11 (`12` vCPU, `15.48 GiB` RAM, satu disk virtual `docker_data.vhdx`). Pemisahan ini membuktikan isolasi logis (*network partition*, *volume*, *fencing*), **bukan** redundansi geografis fisik multi-DC nyata.

| Lapisan | Jakarta (`teduh.site=jakarta`) | Surabaya (`teduh.site=surabaya`) | Kontrol (`teduh.site=recovery`) | Peran Teknis |
|---|---|---|---|---|
| **Global Router** | — | — | `global-router` (`96m`) | Gerbang `127.0.0.1:8080`, *backlog 4096*, *keepalive 256* |
| **Site Ingress** | `ingress-j` (`96m`) | `ingress-s` (`96m`) | — | Round-robin `backend-{j,s}` (`/api/`) & `edge-{j,s}` (`/assets/`) |
| **Stateless App** | `backend-j` (`2` default, `192m`) | `backend-s` (`2` default, `192m`) | — | Express REST API + pool **`writer=6, key=4, catalog=4`** (`Cand 4a`) |
| **Pgpool-II** | `pool-{a,b,c}-j` (`128m`) | `pool-{a,b,c}-s` (`128m`) | — | `num_init_children=64, max_pool=2`; R/W split via `app_name` |
| **PostgreSQL 16** | `pg-a-j` (Pri), `pg-b-j` (Sync), `pg-c-j` (Pri) | `pg-a-s` (Sync), `pg-b-s` (Pri), `pg-c-s` (Sync) | — | Replikasi `streaming sync` (`PROTECTED`), `448m`, checksum |
| **Redis Session/Cache** | `redis-session-j`, `sentinel-j`, `cache-j` | `redis-session-s`, `sentinel-s`, `cache-s` | `redis-sentinel-r` | Sesi terbagi kuorum `2/3` Sentinel (`6,528 ms` failover) + cache 500ms |
| **Assets & Backup** | `minio-j` (`256m`), `edge-j` (`64m`) | `minio-s` (`256m`), `edge-s` (`64m`) | `recovery-backup`, `asset-admin` | Dual MinIO SHA-256, dual Nginx edge, `pg_dump` per `30s`, WAL |

### 2.2 Verifikasi Routing Pgpool-II (`C3`), Redis Sentinel (`C5`), Transaksi (`C4`) & Optimasi Jalur Tulis R2 (`Cand 4a`)
1. **Split Read/Write Pgpool-II (`c3-verification.json`):** Uji dengan fungsi `STABLE` `inet_server_addr()` membuktikan **`15/15` kueri `teduh-catalog` menuju Standby** dan **`15/15` transaksi `teduh-writer` menuju Primary** pada keenam endpoint `pool-{a,b,c}-{j,s}`; outage standby `pg-a-s` otomatis fallback ke primary dan pulih ke standby dalam `3,590 ms` setelah `pcp_attach_node`.
2. **Sesi Lintas Situs & Catalog Cache (`c5-verification.json`):** Perbaikan `sentinel resolve-hostnames no` dan sinkronisasi IP menghilangkan hang `10s` (`+tilt`) serta IPAM drift, menghasilkan failover Sentinel `3/3` dalam **`6,528 ms`**. Cache katalog meredam 20 permintaan konkuren menjadi **`1 MISS + 19 Coalesced/HIT`** serta fallback aman `BYPASS`.
3. **Alur Transaksi Terpartisi & Optimasi `Cand 4a` (R2):**
   - Pada R2 dilakukan *component profiling* (`route`, `keyBinding`, `pool`, `begin`, `advisoryLock`, `fence`, `productLocks`, `writes`, `commit`, `walDelta`) pada `500-VU C-standard (40/60 multi-item, 30s)`: terungkap `reserveKeyExternal` semula memakai **5 SQL RTT** di atas `writerPools` yang sedang macet oleh `FOR UPDATE` (`crossShard avgTotal = 1,724.58 ms`).
   - Memisahkan **`keyPools` khusus (`MULTISITE_KEY_POOL_MAX=4`)** dan mengkoalesensikan `reserveKeyExternal` ke **1-RTT CTE** (`WITH fence AS MATERIALIZED ..., ins AS (...)`) pada **`Cand 4a`** meningkatkan order terkonfirmasi **`+22.2%` (`6,729 → 8,026` orders; `187.39 → 227.34 conf/s`, `0.00%` err)**, sekaligus memangkas rata-rata waktu server checkout **hampir separuh (`crossShard 1,724.58 → 926.00 ms`, `sameShard 970.58 → 508.62 ms`)**.
   - Verifikasi keselamatan R2 ([r2-verification.json](../../../results/multisite/r2-opt/r2-verification.json)) juga membuktikan **`rebalanceSkewedStock()`** (memulihkan `409 LOCAL_STOCK_UNAVAILABLE` di shard `a` via transfer hak stok disjoin `b → a` menjadi `201 CREATED`) serta **4 skenario crash idempotensi lintas-shard** (`case2A..2D` incl. crash pasca-reservasi key, replay pasca-commit, migrasi fenced `503`, dan failover Jakarta → Surabaya → failback) lulus penuh dengan `0` pelanggaran audit.

![Alur Kepemilikan Key Binding dan Transaksi Lokal Buyer Shard](evidence/diagram_P2_P3_Checkout_Ownership.png)

![Grafik Profiling Komponen Checkout dan Performa Candidate 4a](evidence/chart_6_r2_cand4a_profile.png)

