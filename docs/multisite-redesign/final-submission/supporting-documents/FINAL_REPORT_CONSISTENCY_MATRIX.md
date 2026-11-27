# Final Report Consistency Matrix — TEDUH Revision 2 (`5 Pertemuan · 6 Laporan: P1–P5`)

Dokumen ini menjadi kontrak konsistensi antar ke-6 laporan akademik resmi (`01_P1_Spesifikasi_Arsitektur_Sistem`, `02_P1_Disaster_Recovery_Plan`, `03_P2_Containerization`, `04_P3_Stress_Testing_dan_Autoscaling`, `05_P4_Disaster_Recovery_Test_dan_Restore`, `06_P5_Content_Delivery_Network`), diagram kanonik `Z4/Q4` (`diagram_01`–`diagram_12`, dengan **`diagram_01_Arsitektur_Master_Lengkap.png` wajib tertanam di `6/6` laporan**), skrip konfigurasi (`docker-compose.yml`, `multisite-shard-router.js`, `infra/pgpool/entrypoint.sh`, `cdn-edge.conf.template`), serta bukti mentah (`results/multisite/`).

---

## 1. Konsistensi Inventori Komponen (`01` s/d `06` — `5 Pertemuan P1–P5`)

| Komponen | Jumlah Default (`N=3`) | Batas RAM Compose (`docker-compose.yml`) | Peran Konsisten di Laporan `01–06` |
|---|---|---|---|
| `global-router` | `1` (Recovery zone) | `96 MiB` | Reverse proxy `127.0.0.1:8080`, `backlog=4096`, `keepalive 256`, health route failover antar-situs |
| `ingress-j`, `ingress-s` | `2` (`1`/situs) | `96 MiB` × 2 = `192 MiB` | Pemisah rute `/api/` (stateless backend RR + `resolve`) dan `/assets/` (Nginx CDN Edge lokal + peer backup + emergency backend fallback) |
| `backend-j`, `backend-s` | `4` (`2`/situs, scale `1–6`) | `192 MiB` × 4 = `768 MiB` | Stateless Express API router, `Cand 4a` pools (`w=6, k=4, c=4` per shard), mengembalikan JSON + URL aset (tanpa kirim byte gambar pada hot path) |
| `pg-a-j`, `pg-a-s`, `pg-b-s`, `pg-b-j`, `pg-c-j`, `pg-c-s` | `6` (`3` shard × Pri/Sync) | `448 MiB` × 6 = `2,688 MiB` | Write sharding disjoin + `FIRST 1` synchronous replication lintas situs (`A Pri J`, `B Pri S`, `C Pri J`), `max_connections=150`, `archive_mode=on` |
| `pool-{a,b,c}-{j,s}` | `6` (`2N`) | `128 MiB` × 6 = `768 MiB` | Pgpool-II 4.6.1 port `5432`, `process_management_mode=dynamic`, `num_init_children=64` (`min_spare=12, max_spare=24, max_pool=2`), `teduh-writer` -> primary, `teduh-catalog` -> standby |
| `redis-session-{j,s}` & `sentinel-{j,s,r}` | `5` (`2` KV + `3` Sentinel) | `64×2 + 32×3 = 224 MiB` | Sesi pelanggan terpusat master **`teduh-sessions`**, kuorum Sentinel `2/3` (`redis-sentinel-r` sebagai pengamat independen di Recovery Zone) |
| `redis-cache-{j,s}` | `2` (`1`/situs) | `64 MiB` × 2 = `128 MiB` | Cache katalog `GET /api/products` TTL `500 ms` + stampede coalescing (`singleflight`) + `BYPASS` saat outage |
| `minio-{j,s}` & `edge-{j,s}` | `4` (`2` Origin + `2` Edge) | `256×2 + 64×2 = 640 MiB` | `28` aset produk & UI terverifikasi SHA-256 (`frontend/asset-manifest.sha256`), cache Nginx `100m LRU` TTL `5m` |
| `recovery-backup` & Control Plane | `1` kontainer + skrip host | `128 MiB` (kontainer) | `30s` scheduled `pg_dump` + retention `4`, `/recovery-wal`, `backup-manager.cjs`; control plane (`db-scaler` daemon, `backend-scaler`, `ha-coordinator`, `live-migration`) di luar jalur request |
| **Total Envelope Default `N=3`** | **`31` Kontainer** | **`5,632 MiB` (`5.50 GiB`)** | **`35.5%`** dari `15.48 GiB` RAM Docker WSL2 (`+ on-demand asset-admin` tidak dihitung ke 31 long-running) |

---

## 2. Pemetaan Konsistensi DRP Blueprint (`P1`) -> Eksekusi Aktual (`P4`)

| Skenario Blueprint P1 (`05_DISASTER_RECOVERY_PLAN.md`) | Implementasi & Verifikasi P4 (`C7`, `C11`, `R4`) | Target RTO / RPO | Hasil Terukur Aktual | Status Konsisten |
|---|---|---|---|---|
| **Henti 1 Replika Backend (`DR-S01`, `DR-R4-ALL-BE-DOWN`)** | Stop/kill replika backend atau seluruh backend situs | `<= 60s` / `0s` acked loss | **`10s` RTO (`V2`; historis `8s`)**, `36/36` ACK full-snapshot utuh (`0` mismatch), sesi Redis utuh | **PASS** |
| **Kegagalan Redis Master (`C5`, `DR-S05`)** | Stop `redis-session-j`, quorum Sentinel `2/3` | `<= 30s` / sesi | **`6,528 ms`** (`6.53s`), `resolve-hostnames no` | **PASS** |
| **Kegagalan CDN Edge / MinIO Tunggal (`C6`, `DR-S04`)** | Stop `edge-j` atau `minio-j` | `<= 30s` / `0` aset hilang | Otomatis fallback ke peer edge / backup origin (`200 OK`) | **PASS** |
| **Padam Total Seluruh Situs + Fencing (`C7`, `DR-S02`, `DR-S03`, `DR-R4-NET-ISOLATE`)** | Stop penuh Jakarta / Surabaya, + isolasi jaringan **`37` net edges**, `.fenced` **`exit 78`** (`DR-S06`), rejoin `pg_rewind` | `<= 300s` / `0s` acked loss | **Jakarta `43,627 ms`** / **Surabaya `37,423 ms`**; **V2 Net-Isolate `79s` (`exit 78`)**, `97/97` ACK full-snapshot utuh, `0` split-brain | **PASS** |
| **Gangguan Tengah Migrasi Shard (`C8.5`, `DR-R4-CRASH-PROV-RETIRE`)** | Kill/crash pada fase `sync_init`, `fenced`, `drained_buckets` | Konsisten / `0` mismatch | Lanjut aman dari `topology.lock` & transfer intent, `auditOk: true` | **PASS** |
| **Restore Terjadwal & Pair Shard + WAL (`R4-SCHED-RESTORE`, `R4-SHARD-PAIR-WAL-PASS`)** | Restore langsung dari `.dump` 30s & rebuild pair + WAL | `<= 300s` / `<= 60s` | **V2 Sched `64s` RTO**, **`63/63` shard-A full-snapshot verified**; **WAL-Pass `48s` RTO**, `0` lost (`temporalRpoBound: 14.78s`) | **PASS** |
| **Kontrol Negatif Tanpa WAL (`DR-S07`)** | Hancurkan ke-2 copy shard A -> restore `walReplay: false` | Kontras Wajib `RPO > 60s` | **`RTO = 85s`**, tetapi transaksi pasca-cut hilang (**`RPO = 117s > 60s FAIL`** — dipertahankan jujur) | **PASS (Negative Control)** |
| **Pemusnahan Total Dual-Site (`DR-S09`, `R4-FULL-1 & 2`)** | `rm -f` semua DB, MinIO, Redis, Ingress di Jakarta & Surabaya (`teduh-ms-r4`), rekonstruksi penuh + WAL | `<= 300s` / `<= 60s` | `DR-S09 = 262s`; **V2 `R4-FULL-1 = 175.13s`** (`2,543+70 = 2,613` pre-replay ACKs, `0` lost, bound `17.02s`); **V2 `R4-FULL-2 = 183.76s`** (`3,037+70 = 3,107` pre-replay ACKs, `0` lost, bound `11.79s`) | **PASS** |

---

## 3. Tabel Angka Tunggal Terkonsolidasi (`Single Source of Truth`)

Setiap angka di seluruh ke-6 dokumen laporan resmi (`01–06` / `P1–P5`) dan presentasi lisan wajib mengacu tepat pada nilai terukur berikut:
- **Stok Kanonik Awal:** **`940` unit** lintas `8` SKU terpartisi (`A: 315, B: 314, C: 311` saat `N=3`).
- **Kapasitas Maksimal Sub-1-Detik (`<1ms` LAN, `Cand 4a` `w=6, k=4, c=4`):** **`200 VU`** (`r3-ladder-200vu`: **`240.56 conf/s`** k6 / `234.79` wall, **`737.47 ms coSucc p95`**, `0.00%` error; pengulangan `F1` hangat **`898.04 ms`** dan **`814.78 ms`**, sementara dingin `1,230.78 ms`; **`225 VU = 1,049.31 ms`**, **`250 VU = 1,311.25 ms`**).
- **Perbandingan `1,000 VU × 60s` (`C-standard 40/60`, `Cand 4a`, `f1-cand4a-1000vu-60s`):** `13,105` confirmed / `13,846` `offeredValidCheckouts` (**`94.65%`**), **`195.88` k6 / `188.84` wall `conf/s`**, **`coSucc p95 = 6,628.65 ms`**, `cat p95 = 157.21 ms`, `techErrorPct = 1.06%`, `auditOk = true` -> **`C10 / G9 / F1 = PARTIAL`**.
- **Bottleneck Fisik (`F1`):** Disk tunggal `sdd` **`~80–87%` sibuk**, WAL fsync `3.11 -> 4.68 ms/commit` saat `N=2->4`, `Lock:tuple/transactionid` (antar-keranjang multi-item), CPU host `78.8–92%`. Penolakan jujur `F1-C1/C2/C3` karena gagal di batas `200 VU <= 1,000 ms` (`1,038.5 ms` & `1,207.3 ms`) atau menurunkan stabilitas lock (`3.72%` `503`).
- **Jangkar `16 ms` WAN SyncRep (`F2`) & Model 1 Juta User:** **`20 VU = 35.82 conf/s`, `163.29 ms p95 <= 1,000 ms`, `9.55 conf/s/shard` aman** (`80%` util + `1.30×` headroom); ukuran cluster **`S1 = 96`** (`30+30 = 60` backend, `8,192` buket usulan), **`S2 = 191`** (`215+215 = 430` backend, `16,384` buket), **`S3 = 4,227`** (`472+472 = 944` backend, `524,288` buket), **`S4 = 57,962`** (`4,057+4,057 = 8,114` backend, `4,194,304` buket). Koneksi Pgpool `14 * B_site` memerlukan layer transaction pooling terpisah di skala besar melewati batas `num_init_children = 64`.
- **CDN Standalone `1,000 VU` (`C6/R3`):** **`1,349.43 req/s`**, `34,483` request, `p95 = 902.05 ms`, `0.00%` error.
- **Keterlacakan Dosen (Pak Yasin):** Seluruh kritik kelas P1–P5 (skalabilitas tulis DB vs replika read/backend, beban transaksi POST checkout vs berita statis, `1` stok banyak pembeli tanpa oversell, batas `1` server vs `1M` paralel, DRP padam situs & split-brain failback `exit 78`, sesi login terdistribusi, CDN edge vs API URLs, kontroler elastisitas terpisah dari LB, ruang lingkup alamat snapshot P1, dan kejujuran evaluasi) telah ditelusuri ujung-ke-ujung.
