import json
from pathlib import Path
import numpy as np

# Reuse exact DOCX renderer & baseline JSON loaders from build_reports.py without duplicating formatter code
import build_reports as br

ROOT = br.ROOT
RES = br.RES
REPORTS = br.REPORTS
EVIDENCE = br.EVIDENCE_IMG

def load_rel(rel):
    return br.load_json(rel)

r1 = load_rel('r1-scalability/r1-summary.json')
r2_pre = load_rel('r2-opt/r2-preopt-500vu.json')
r2_4a = load_rel('r2-opt/r2-cand4a-500vu.json')
r2_4b = load_rel('r2-opt/r2-cand4b-500vu.json')
r2_4c = load_rel('r2-opt/r2-cand4c-500vu.json')
r2_ver = load_rel('r2-opt/r2-verification.json')
r3 = load_rel('r3-c10/r3-summary.json')
r4 = load_rel('r4-dr/r4-dr-verification.json')['results']
r5 = load_rel('r5-capacity/r5-1m-model.json')
f1 = load_rel('f1-perf/f1-summary.json')
f2 = load_rel('f2-capacity/f2-1m-model.json')
c2 = br.c2
c3 = br.c3
c4 = br.c4
c5 = br.c5
c6 = br.c6
c7 = br.c7
c83 = br.c83
c84 = br.c84
c85 = br.c85
c86 = br.c86
c9_3a = br.c9_cand3a
c9_3b = br.c9_cand3b
c11 = br.c11['results']
c11_sched = br.c11_sched

def fmt_r1_table():
    rows = [
        '| Run ID | Mode Budget | N | PG Limit (RAM / vCPU) | Conf | Conf/s (Wall/k6) | coSucc p95 | cat p95 | WAL Sync/Tx | Same/Cross (ms) | Err % |',
        '|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|',
    ]
    for m in r1['matrix']:
        wal_ms = [v['avgWalSyncPerCommitMs'] for v in m['perShard'].values() if v.get('avgWalSyncPerCommitMs') is not None]
        avg_wal = sum(wal_ms) / max(1, len(wal_ms))
        cpu_str = f"{m['pgCpusPerContainer']} vCPU" if m.get('pgCpusPerContainer') else 'uncapped'
        rows.append(
            f"| `{m['run']}` | {m['mode']} | {m['shards']} | `{m['pgMemLimit']} / {cpu_str}` | {m['createdOrders']:,} | "
            f"{m['wallConfPerSec']:.1f} / {m['k6ConfPerSec']:.1f} | {m['p95CoSuccMs']:,.1f} | {m['p95CatMs']:.1f} | "
            f"{avg_wal:.2f} ms | {m['sameShardAvgTotalMs']:.0f} / {m['crossShardAvgTotalMs']:.0f} | {m['techErrorRatePct']:.2f}% |"
        )
    return '\n'.join(rows)

def fmt_r3_table():
    rows = [
        '| Run ID | VU / Dur | Profil | RPS | Conf (Valid%) | Conf/s | cat p95 | coSucc p50 / p95 | coRej p95 | 409 | Err % |',
        '|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|',
    ]
    for r in r3['summaryRows']:
        co_str = '—' if r['profile'] == 'browse' else f"{r['coSuccessP50Ms']:,.0f} / {r['coSuccessP95Ms']:,.0f}"
        rej_str = '—' if (r['coRejectP95Ms'] or 0) <= 0 else f"{r['coRejectP95Ms']:,.0f}"
        conf_str = f"{r['createdOrders']:,} ({r['validConfirmRatioPct']:.1f}%)" if r['validConfirmRatioPct'] is not None else "0 (—)"
        rows.append(
            f"| `{r['run']}` | {r['vus']} / {r['duration']} | `{r['profile']}` | {r['rps']:,.1f} | {conf_str} | "
            f"{r['k6ConfPerSec']:.1f} | {r['catP95Ms']:.1f} | {co_str} | {rej_str} | {r['totalBizRejects']:,} | {r['techErrorPct']:.2f}% |"
        )
    return '\n'.join(rows)

def build_chap1():
    return f"""## Bab I (P1) — Spesifikasi Arsitektur Multi-Site & Rancangan Disaster Recovery Plan (DRP) Awal

### 1.1 Proses Bisnis & Ruang Lingkup Aplikasi TEDUH Flash Sale
Aplikasi **TEDUH Flash Sale E-Commerce** memproses penjualan kilat (*flash sale*) **8 produk rumah & gaya hidup** dengan total stok baku **`940` unit** (`FS-PHONE-01`: 200, `FS-LAPTOP-02`: 50, `FS-HEADSET-03`: 300, `FS-PANCI-04`: 120, `FS-TOPLES-05`: 90, `FS-LAMPU-06`: 40, `FS-SELIMUT-07`: 80, `FS-BANTAL-08`: 60) dan batas kuota per akun (`max_per_user`: `1–2` unit per SKU):
1. **Identitas Demo & Sesi Terbagi (`POST /api/session/demo-login`):** Pembeli memakai identitas demo resmi (`Alya Demo`, `Bima Demo`, `Citra Demo`; akun sintetik `1000–15999` hanya diizinkan pada fixture beban dengan `SESSION_SYNTHETIC_BUYERS=yes` dan dimatikan pada stack produksi default `no`). Token sesi `flash_demo` disimpan lintas situs di klaster **Redis Sentinel** kuorum `2/3`.
2. **Alamat Read-Only & Metode Pembayaran Simulasi:** Alamat pengiriman disimpan di *owner shard* pembeli dan dicatat (*snapshot*) pada `orders.delivery_address`; pembayaran memakai metode simulasi otoritatif (`QRIS`, `BANK_TRANSFER`, `E_WALLET`), sedangkan total harga dihitung di PostgreSQL (`NUMERIC(12,2)`). Pembatasan tidak adanya gateway pembayaran nyata atau form ubah alamat dicatat eksplisit sesuai ruang lingkup Cloud Computing.
3. **Keranjang Multi-Item Atomik & Idempotensi Global (`Idempotency-Key`):** Setiap `POST /api/flashsale/checkout` (1–8 SKU berbeda) mewajibkan header UUID v4 mentah: `201 CREATED` pada commit pertama, `200 DUPLICATE` dengan struk identik saat replay, serta `409 IDEMPOTENCY_CONFLICT` jika UUID yang sama dipakai untuk pembeli/payload berbeda.

### 1.2 Keputusan Arsitektur Inti Revision 2 (`ADR-01` s.d. `ADR-14` + Audit R2)
- **`ADR-01` Penolakan Global Single-Primary:** Menindaklanjuti kritik dosen dan temuan kegagalan R4 pada beban tinggi, transaksi write dipartisi antar shard independen dan tidak boleh kembali ke satu primary global.
- **`ADR-02` Elastic Multi-Site Sharding (`N` Konfigurabel, Baku `3`):** Tiga shard aktif default (`a, b, c`; min `2`, batas lokal `4`) terdistribusi simetris lintas situs logis **Site J** (`a, c` primary; `b` sync standby) dan **Site S** (`b` primary; `a, c` sync standby).
- **`ADR-03` & `ADR-06` Buyer-Affinity + Disjoint Escrow + Key Partitioning:**
  - Bucket pembeli stabil di `4,096` virtual bucket `(buyer_id * 37) mod 4096`.
  - Stok escrow SKU dibagi disjoin ke tiap shard; order ID memakai blok `shard_seq * 10^12 + 1` plus UUID `receipt_id`.
  - Kunci UUID idempotensi dipartisi melalui `uint32_be(sha256(uuid)) mod 4096`: pengikatan di `keyShard` memakai **`keyPools` terpisah (`max=4`) + 1-RTT CTE (`Cand 4a` hasil audit R2)** agar tidak mengantre di belakang `FOR UPDATE` pada `writerPools` (`max=6`).
- **`ADR-04`, `ADR-05`, `ADR-08`–`ADR-14`:** Pgpool-II v4.6 (`pool-<shard>-<site>`), `sentinel-redis.js` eksplisit, mode `PROTECTED` (`FIRST 1` sync standby lintas situs) vs `DEGRADED` pasca-`.fenced` (`exit 78`), dual MinIO + dual Nginx CDN, serta zona kontrol & backup terjadwal terpisah.

![Diagram Arsitektur Logis Multi-Site TEDUH As-Built](evidence/diagram_P1_P2_MultiSite_AsBuilt.png)

### 1.3 Sasaran SLA & Matriks Risiko DRP Awal
- **Target RTO:** `<= 300 detik` dari injeksi kerusakan `T0` hingga seluruh shard writable & auditable.
- **Target RPO:** `<= 60 detik` (`0` ACK terkonfirmasi hilang pada kegagalan tunggal `PROTECTED` & pemulihan full dual-site berbasis `pg_basebackup` + WAL archive).
- **Mitigasi Split-Brain & Kehilangan Backup:** Penanda `.fenced` (`exit 78`), `topology.lock` *fail-closed*, wajib `pg_rewind`, serta cut fisik+logis terverifikasi SHA-256 + WAL kontinu (`/recovery-wal`).
"""

def build_chap2():
    return f"""## Bab II (P2) — Kontainerisasi Multi-Site, Jaringan, Pgpool-II & Isolasi Pool R2 (`Cand 4a`)

### 2.1 Topologi Layanan & Pemisahan Domain Kegagalan (`31` Kontainer Default `N = 3`)
Konfigurasi baku `docker-compose.yml` + `docker-compose.shards.generated.yml` ([c2-verification.json](../../../results/multisite/c2-infra/c2-verification.json)) menjalankan **`{c2['totalContainers']}` kontainer sehat**: **`{c2['countsBySite']['site-j']}` di Site J**, **`{c2['countsBySite']['site-s']}` di Site S**, dan **`{c2['countsBySite']['recovery']}` di zona pemulihan**, terpisah dalam **`11` jaringan Docker internal/terkendali** dan **`15` volume**.

> **Disclosure Batasan Redundansi Fisik:** Kedua situs aktif dan zona recovery berjalan pada satu WSL2 VM host Windows 11 (`12` vCPU, `15.48 GiB` RAM, satu disk virtual `docker_data.vhdx`). Pemisahan ini membuktikan isolasi logis (*network partition*, *volume*, *fencing*), **bukan** redundansi geografis fisik multi-DC nyata.

| Lapisan | Site J (`teduh.site=site-j`) | Site S (`teduh.site=site-s`) | Kontrol (`teduh.site=recovery`) | Peran Teknis |
|---|---|---|---|---|
| **Global Router** | — | — | `global-router` (`96m`) | Gerbang `127.0.0.1:8080`, *backlog 4096*, *keepalive 256* |
| **Site Ingress** | `ingress-j` (`96m`) | `ingress-s` (`96m`) | — | Round-robin `backend-{{j,s}}` (`/api/`) & `edge-{{j,s}}` (`/assets/`) |
| **Stateless App** | `backend-j` (`2` default, `192m`) | `backend-s` (`2` default, `192m`) | — | Express REST API + pool **`writer=6, key=4, catalog=4`** (`Cand 4a`) |
| **Pgpool-II** | `pool-{{a,b,c}}-j` (`128m`) | `pool-{{a,b,c}}-s` (`128m`) | — | `num_init_children=64, max_pool=2`; R/W split via `app_name` |
| **PostgreSQL 16** | `pg-a-j` (Pri), `pg-b-j` (Sync), `pg-c-j` (Pri) | `pg-a-s` (Sync), `pg-b-s` (Pri), `pg-c-s` (Sync) | — | Replikasi `streaming sync` (`PROTECTED`), `448m`, checksum |
| **Redis Session/Cache** | `redis-session-j`, `sentinel-j`, `cache-j` | `redis-session-s`, `sentinel-s`, `cache-s` | `redis-sentinel-r` | Sesi terbagi kuorum `2/3` Sentinel (`6,528 ms` failover) + cache 500ms |
| **Assets & Backup** | `minio-j` (`256m`), `edge-j` (`64m`) | `minio-s` (`256m`), `edge-s` (`64m`) | `recovery-backup`, `asset-admin` | Dual MinIO SHA-256, dual Nginx edge, `pg_dump` per `30s`, WAL |

### 2.2 Verifikasi Routing Pgpool-II (`C3`), Redis Sentinel (`C5`), Transaksi (`C4`) & Optimasi Jalur Tulis R2 (`Cand 4a`)
1. **Split Read/Write Pgpool-II (`c3-verification.json`):** Uji dengan fungsi `STABLE` `inet_server_addr()` membuktikan **`15/15` kueri `teduh-catalog` menuju Standby** dan **`15/15` transaksi `teduh-writer` menuju Primary** pada keenam endpoint `pool-{{a,b,c}}-{{j,s}}`; outage standby `pg-a-s` otomatis fallback ke primary dan pulih ke standby dalam `3,590 ms` setelah `pcp_attach_node`.
2. **Sesi Lintas Situs & Catalog Cache (`c5-verification.json`):** Perbaikan `sentinel resolve-hostnames no` dan sinkronisasi IP menghilangkan hang `10s` (`+tilt`) serta IPAM drift, menghasilkan failover Sentinel `3/3` dalam **`{c5['sentinelSessionFailover']['failoverMs']:,} ms`**. Cache katalog meredam 20 permintaan konkuren menjadi **`1 MISS + 19 Coalesced/HIT`** serta fallback aman `BYPASS`.
3. **Alur Transaksi Terpartisi & Optimasi `Cand 4a` (R2):**
   - Pada R2 dilakukan *component profiling* (`route`, `keyBinding`, `pool`, `begin`, `advisoryLock`, `fence`, `productLocks`, `writes`, `commit`, `walDelta`) pada `500-VU C-standard (40/60 multi-item, 30s)`: terungkap `reserveKeyExternal` semula memakai **5 SQL RTT** di atas `writerPools` yang sedang macet oleh `FOR UPDATE` (`crossShard avgTotal = 1,724.58 ms`).
   - Memisahkan **`keyPools` khusus (`MULTISITE_KEY_POOL_MAX=4`)** dan mengkoalesensikan `reserveKeyExternal` ke **1-RTT CTE** (`WITH fence AS MATERIALIZED ..., ins AS (...)`) pada **`Cand 4a`** meningkatkan order terkonfirmasi **`+22.2%` (`{r2_pre['throughput']['createdOrders']:,} → {r2_4a['throughput']['createdOrders']:,}` orders; `{r2_pre['throughput']['k6ConfirmedPerSec']:.2f} → {r2_4a['throughput']['k6ConfirmedPerSec']:.2f} conf/s`, `0.00%` err)**, sekaligus memangkas rata-rata waktu server checkout **hampir separuh (`crossShard 1,724.58 → 926.00 ms`, `sameShard 970.58 → 508.62 ms`)**.
   - Verifikasi keselamatan R2 ([r2-verification.json](../../../results/multisite/r2-opt/r2-verification.json)) juga membuktikan **`rebalanceSkewedStock()`** (memulihkan `409 LOCAL_STOCK_UNAVAILABLE` di shard `a` via transfer hak stok disjoin `b → a` menjadi `201 CREATED`) serta **4 skenario crash idempotensi lintas-shard** (`case2A..2D` incl. crash pasca-reservasi key, replay pasca-commit, migrasi fenced `503`, dan failover Site J → Site S → failback) lulus penuh dengan `0` pelanggaran audit.

![Alur Kepemilikan Key Binding dan Transaksi Lokal Buyer Shard](evidence/diagram_P2_P3_Checkout_Ownership.png)

![Grafik Profiling Komponen Checkout dan Performa Candidate 4a](evidence/chart_6_r2_cand4a_profile.png)
"""

def build_chap3():
    r200 = next(x for x in r3['summaryRows'] if x['run'] == 'r3-ladder-200vu')
    r300 = next(x for x in r3['summaryRows'] if x['run'] == 'r3-ladder-300vu')
    r500 = next(x for x in r3['summaryRows'] if x['run'] == 'r3-ladder-500vu')
    wr = r3['waitingRoomSeparateExperiment']
    cdn = r3['cdnAssets']
    race = r3['race50vs500']
    s1 = f2['scenarios']['scenario1_1MTotalVisitorsEvent']
    s2 = f2['scenarios']['scenario2_1MConcurrentHumanWaitingRoom']
    s3 = f2['scenarios']['scenario3_1MConcurrentHumanUnthrottled']
    s4 = f2['scenarios']['scenario4_1MConcurrentAggressiveBots']
    w_lad = f2['wanQualifyingLadder16ms']['runs']
    w20 = f2['wanQualifyingLadder16ms']['anchorSelected']
    f1b = f1['runs']['f1-baseline-cand4a-1000vu']
    f1c1 = f1['runs']['f1-c1-sep-1000vu']
    f1c2 = f1['runs']['f1-c2-atomiccte-1000vu']
    f1c3 = f1['runs']['f1-c3-groupcommit-1000vu']
    f1_60 = f1['runs']['f1-cand4a-1000vu-60s']
    f1_r2 = f1['runs']['f1-cand4a-repeat-200vu-r2']
    f1_r3 = f1['runs']['f1-cand4a-repeat-200vu-r3']
    f1_225 = f1['runs']['f1-cand4a-qual-225vu']
    f1_250 = f1['runs']['f1-cand4a-qual-250vu']

    return f"""## Bab III (P3) — Eksperimen Skalabilitas Database (`2 vs 3 vs 4` Shard), Audit R3 (`10–1000 VU`), Autoscaling Otonom & Model 1 Juta Pengguna R5

### 3.1 Eksperimen Terkontrol `2 vs 3 vs 4` Shard (`R1`) & Siklus Daemon Otonom Kontinu
Untuk membuktikan perilaku penskalaan *database* secara jujur pada kondisi yang sepadan (`500 VU`, `C-standard 40/60 multi-item`, `30s`, total stok `37,600` unit disebar merata, `12,000` pembeli sintetik, `2+2` backend, `PROTECTED` sync), dijalankan 6 pengujian matriks pada anggaran sumber daya **teragregasi tetap (`2,688 MiB / 7.2 vCPU` total PG)** dan **inkremental (`448m` per node PG)** ([r1-summary.json](../../../results/multisite/r1-scalability/r1-summary.json)):

{fmt_r1_table()}

- **Temuan Fisik Kritis (`pg_stat_wal`):** Menambah shard secara nyata mendistribusikan jumlah pesanan & kepadatan kunci baris (`~3,817 → ~2,483 → ~1,867` orders/shard) dan menurunkan `checkoutSuccess p95` pada profil inkremental (`3,329.74 → 3,121.69 → 2,813.19 ms`). Namun total `conf/s` pada **satu laptop** tertahan di kisaran **`209–237 conf/s` (`N=2, 3, 4`)** karena seluruh node PG berbagi satu disk NVMe/VHDX (`mean wal_sync_time/commit` naik seiring antrean fsync paralel: `3.11 ms` di `N=2` → `4.01 ms` di `N=3` → `4.68 ms` di `N=4`). Ini membuktikan secara empiris mengapa produksi skala besar mewajibkan node fisik & IOPS terpisah per shard, sekaligus mengonfirmasi penemuan historis `Cand 3b` bahwa penambahan backend `2+2 → 3+3` di atas saturasi DB hanya menurunkan throughput **`-9.2%`** (`5,900 → 5,357` orders).
- **Daemon Autoscaling Kontinu (`db-scaler.cjs daemon`):** Berbeda dari pemanggilan manual *step-by-step*, [r1-autonomous-lifecycle.json](../../../results/multisite/r1-scalability/r1-autonomous-lifecycle.json) memverifikasi daemon polling otomatis mendeteksi tekanan beban live `250 VU`, memicu **`SCALE_OUT` otonom `3 → 4` (`shard d`)** + migrasi bucket & stok, memproses **pesanan live di shard `d`** (`shardDProcessedOrdersDelta: {r1['autonomousLifecycle']['shardDProcessedOrdersDelta']}`), lalu pada kondisi idle otomatis mengeksekusi **`SCALE_IN` `4 → 3` (`['a','b','c']`)** dengan audit SQL bersih (`auditOk: true`).

![Grafik Eksperimen Skalabilitas R1 2 vs 3 vs 4 Shard](evidence/chart_5_r1_shard_scaling.png)

### 3.2 Matriks Penerimaan `R3 / C10` (`10–1000 VU`, Multi-Item `40/60` & Pemisahan Latensi Sukses vs Penolakan)
Seluruh uji mematuhi definisi `07_ACCEPTANCE_CRITERIA.md` (`Workload A` `95/5`, `C-standard` `40/60` multi-item, `checkout-heavy` `20/80`, `c-hot`, `c-hot-skew` 80:20, `h-strict` `10/90` `0 ms`, serta pengulangan `>= 2 × 60s` di `1,000 VU`) dengan pemisahan metrik latensi sukses `201` (`checkoutSuccess`) vs penolakan bisnis `409` (`checkoutReject`) ([r3-summary.json](../../../results/multisite/r3-c10/r3-summary.json)):

{fmt_r3_table()}

- **Kapasitas Kualifikasi Maksimum (`coSucc p95 <= 1,000 ms`):** Terpetakan presisi pada **`{r200['vus']} VU`** (`C-standard 40/60`): **`{r200['k6ConfPerSec']:.2f} conf/s` (`{r200['createdOrders']:,}` orders)**, **`coSucc p95 = {r200['coSuccessP95Ms']:.2f} ms`**, `cat p95 = {r200['catP95Ms']:.2f} ms`, dan **`0.00%` error**. Pada `{r300['vus']} VU`, throughput datar di `{r300['k6ConfPerSec']:.2f} conf/s` sedangkan `coSucc p95` menembus batas SLA menjadi **`{r300['coSuccessP95Ms']:,.2f} ms`** (berlanjut ke `{r500['coSuccessP95Ms']:,.2f} ms` pada `500 VU`).
- **Uji Balapan Stok Terbatas (`50 vs 500` & `940` unit):** Balapan simultan `500` pembeli pada `SKU 6` (`50` unit terpartisi) mencatat tepat **`{race['confirmedOrders']}` order konfirmasi**, **`{race['rejected409']}` penolakan `409`**, **`0` error `5xx`**, dan **`0` stok negatif** (`auditOk: true`). Uji `r3-500vu-seeded-940` mencatat `724` order multi-item + `5,112` penolakan bisnis bersih (`0.21%` err teknis).
- **Eksperimen Terpisah Edge Waiting-Room (`r3-waiting-room.json`):** Pembatasan laju di `global-router` (`limit_req rate=160r/s burst=40 -> HTTP 429`) menolak **`{wr['waitingRoom429Count']:,}`** lonjakan antrean sambil menjaga bacaan katalog di **`{wr['catalogP95Ms']:.2f} ms p95`** dan menerima `{wr['admittedCreatedOrders']:,}` order (`{wr['admittedConfPerSec']:.2f} conf/s`), namun *login/browse* `1,000 VU` tetap berbagi 4 kontainer Node sehingga `coSucc p95` berada di `{wr['checkoutSuccessP95Ms']:,.2f} ms` (`admittedCheckoutMeets1000msGate: false`) — membuktikan antrean *waiting room* produksi harus diisolasi sebelum aplikasi utama.
- **Vonis Jujur `C10 / G9` = `PARTIAL`:** Pengulangan `r1/r2` pada seluruh profil wajib menunjukkan bacaan katalog & `error rate < 5%` (`0.00%–3.72%` di run bersih; pengulangan ke-3 ekstra `cstd-r3`/`hstrict-r3` yang memicu `TIME_WAIT`/NAT `ECONNREFUSED` Windows pada konektor host `127.0.0.1:8080` juga didokumentasikan transparan), sementara `checkoutSuccess p95 <= 1,000 ms` **tidak tercapai pada `1,000 VU` write-saturation di satu host laptop** (`1,500–7,395 ms`).
- **Diagnosis Bottleneck & Eksperimen Terbatas `F1` (`Cand 4a` Dipertahankan):**
  - Pengambilan sampel `pg_stat_wal`, `pg_stat_activity`, `/proc/diskstats`, dan *pool snapshot* Node pada `f1-baseline-cand4a-1000vu` (`{f1b['bench']['createdOrders']:,}` orders, `{f1b['bench']['k6ConfPerSec']:.2f} conf/s`, `coSucc p95 = {f1b['bench']['coSuccP95Ms']:,.2f} ms`, `sdd ioMs = {f1b['diskSdd']['ioMs']:,} ms`, `walBuffersFull = {f1b['walBuffersFullTotal']:,}`) membuktikan batas saturasi dipicu kombinasi: antrean disk NVMe VHDX tunggal (`~80–87%` sibuk walau di `200 VU`), rantai *row lock* `Lock:tuple` + `Lock:transactionid` pada 8 SKU, serta CPU Windows (`78.8%–92.0%`).
  - Tiga kandidat terukur dievaluasi (`F1-C1` pemisahan pool `{f1c1['bench']['k6ConfPerSec']:.2f}/s`, `login p95` turun `6.7×` tapi `503` naik `3.72%` karena `Lock:tuple` `116→310`; `F1-C2` 1-RTT CTE memotong `coSucc p95` `-16.6%` ke `{f1c2['bench']['coSuccP95Ms']:,.1f} ms` tapi mendorong `200-VU p95 > 1,000 ms`; `F1-C3` *group commit* memotong `sdd` write `-20.5%` & `walBuffersFull -> 0` namun memburukkan `200-VU p95` ke `1,207 ms`). Karena itu seluruh PG GUC dikembalikan ke default aman dan **`Cand 4a` dipertahankan** (`f1-cand4a-1000vu-60s`: **`{f1_60['bench']['createdOrders']:,}`** orders / `{f1_60['bench']['offeredValidCheckouts']:,}` offered [`{f1_60['bench']['validConfirmRatioPct']}%`], **`{f1_60['bench']['k6ConfPerSec']:.2f}` k6 / `{f1_60['bench']['wallConfPerSec']:.2f}` wall `conf/s`**, `coSucc p95 = {f1_60['bench']['coSuccP95Ms']:,.2f} ms`, `err = {f1_60['bench']['techErrorPct']}%`; `200 VU` warm `r2/r3` **`{f1_r2['bench']['coSuccP95Ms']:.1f} / {f1_r3['bench']['coSuccP95Ms']:.1f} ms`** sementara `225 / 250 VU` = **`{f1_225['bench']['coSuccP95Ms']:,.1f} / {f1_250['bench']['coSuccP95Ms']:,.1f} ms` > `1s`**).

![Grafik Tangga Kapasitas R3 dan Perbandingan Profil 1000 VU](evidence/chart_7_r3_ladder_waiting_room.png)

![Grafik Telemetri Mendalam F1 Cand 4a vs Kandidat Optimasi](evidence/chart_10_f1_telemetry_bottleneck.png)

![Diagram Elastisitas Shard dan Backup Kompatibel P3](evidence/diagram_P3_Elasticity_Backup_AsBuilt.png)

### 3.3 Pengukuran Latensi WAN SyncRep (`F2` Kualifikasi `16 ms`) & Rekalkulasi Model `1.000.000` Pengguna
Model `10_ONE_MILLION_CAPACITY_MODEL.md` ([f2-1m-model.json](../../../results/multisite/f2-capacity/f2-1m-model.json)) direkalibrasi pada jangkar **sub-`1,000 ms` teruji di `16 ms` WAN RTT** melalui tangga `teduh-wan-proxy` (`10, 20, 35, 50, 75, 100 VU`, `PROTECTED streaming|sync`):
- **Kualifikasi `16 ms` WAN RTT (`20 VU`, `f2-wan16ms-20vu`):** **`{w20['createdOrders']}` orders**, **`{w20['k6ConfPerSec']:.2f} conf/s` (`11.94/s/shard` puncak → `9.55/s/shard` aman @ utilisasi `80%`)**, **`coSucc p95 = {w20['coSuccP95Ms']:.2f} ms <= 1,000 ms`**, `0.00%` err (`35–100 VU` = `{w_lad[2]['coSuccP95Ms']:,.0f}–{w_lad[5]['coSuccP95Ms']:,.0f} ms > 1s`).
- **Ukuran Pool Tepat (`multisite-shard-router.js:104-119`) & Ukuran Backend Gabungan (`Read + Checkout + Login`):** Tiap backend membuka `14 × N_shards` koneksi ke Pgpool situsnya (`14 × B_site` per endpoint Pgpool; `(6+4) × B_total` permintaan primary lintas dua situs → mewajibkan **PgBouncer *transaction pooling*** saat klaster membesar di atas default lokal). Ukuran backend ikut menghitung beban `POST /checkout` & `/demo-login`, bukan hanya katalog `GET /api/products`.

| Skenario Analitis (`@ 9.55/s/shard` `16ms WAN`) | Parameter Beban (`R / W / L`) | App (`J+S`) | Shard (`N`) | Rentang Sensitivitas | Buckets | WAL Cross-Site (`Window Storage`) | 1 Situs Bertahan |
|---|---|---:|---:|---|---:|---:|---|
| **`S1`: 1M Event Visitors** (`10m`) | `20k rps / 500/s / 500/s` | `{s1['sizing']['expressBackendsTotal']}` | **`{s1['sizing']['shardsRequired']}`** | `{s1['sizing']['shardsSensitivityRange']}` | `{s1['sizing']['virtualBucketCount']:,}` | `{s1['sizing']['walAndStorage']['syncWanWalBandwidthMbps']} Mbps` (`{s1['sizing']['walAndStorage']['totalStorageGrowthWindowMiB']:,} MiB`) | `{s1['singleSiteSurvivalHeadroom']['survivingSiteMinVcpu']} vCPU / {s1['singleSiteSurvivalHeadroom']['survivingSiteMinRamGiB']} GiB` |
| **`S2`: 1M Conc. + Waiting Rm** | `180k rps / 1k/s / 2.5k/s` | `{s2['sizing']['expressBackendsTotal']}` | **`{s2['sizing']['shardsRequired']}`** | `{s2['sizing']['shardsSensitivityRange']}` | `{s2['sizing']['virtualBucketCount']:,}` | `{s2['sizing']['walAndStorage']['syncWanWalBandwidthMbps']} Mbps` (`{s2['sizing']['walAndStorage']['totalStorageGrowthWindowMiB']:,} MiB`) | `{s2['singleSiteSurvivalHeadroom']['survivingSiteMinVcpu']} vCPU / {s2['singleSiteSurvivalHeadroom']['survivingSiteMinRamGiB']} GiB` |
| **`S3`: 1M Conc. Unthrottled** (`5s`) | `180k rps / 20k/s / 10k/s` | `{s3['sizing']['expressBackendsTotal']}` | **`{s3['sizing']['shardsRequired']:,}`** | `{s3['sizing']['shardsSensitivityRange']}` | `{s3['sizing']['virtualBucketCount']:,}` | `{s3['sizing']['walAndStorage']['syncWanWalBandwidthMbps']} Mbps` (`{s3['sizing']['walAndStorage']['totalStorageGrowthWindowMiB']:,} MiB`) | `{s3['singleSiteSurvivalHeadroom']['survivingSiteMinVcpu']:,} vCPU / {s3['singleSiteSurvivalHeadroom']['survivingSiteMinRamGiB']:,} GiB` |
| **`S4`: 1M Conc. Bots (`0.25s`)** | `976k rps / 240.6k/s / 40k/s` | `{s4['sizing']['expressBackendsTotal']:,}` | **`{s4['sizing']['shardsRequired']:,}`** | `{s4['sizing']['shardsSensitivityRange']}` | `{s4['sizing']['virtualBucketCount']:,}` | `{s4['sizing']['walAndStorage']['syncWanWalBandwidthMbps']:,} Mbps` (`{s4['sizing']['walAndStorage']['totalStorageGrowthWindowMiB']:,} MiB`) | `{s4['singleSiteSurvivalHeadroom']['survivingSiteMinVcpu']:,} vCPU / {s4['singleSiteSurvivalHeadroom']['survivingSiteMinRamGiB']:,} GiB` |

Ekspansi di atas `64` shard (`4,096 → 16,384 / 65,536` virtual bucket via **Zero-Remap Power-of-Two Split**) dan *distributed Redis waiting room* diklasifikasikan sebagai **protokol desain produksi yang diusulkan**, sedangkan `limit_req` Nginx (`HTTP 429`) diklasifikasikan sebagai **rate-limiting teruji**. Seluruh 5 rekonsiliasi angka (`187.39→227.34` vs `+22.2%`, `8,285` over `~34.44s` vs `30s` hold, `2.91` fixed vs `3.11 ms` inc, `60/s/shard` LAN vs `9.55/s/shard` WAN, dan `91` checkout `503`) tercatat lengkap di [10_ONE_MILLION_CAPACITY_MODEL.md](../10_ONE_MILLION_CAPACITY_MODEL.md).

![Grafik Dampak RTT WAN F2 dan Ukuran Klaster 1 Juta Pengguna](evidence/chart_9_r5_wan_1m_model.png)
"""

def build_chap4():
    d1 = r4['DR-R4-ALL-BE-DOWN']
    d2 = r4['DR-R4-NET-ISOLATE']
    d3 = r4['DR-R4-CRASH-PROV-RETIRE']
    d4 = r4['DR-R4-SCHED-RESTORE']
    d5 = r4['DR-R4-SHARD-PAIR-WAL-PASS']
    d6 = r4['DR-R4-DUAL-SITE-FULL-1']
    d7 = r4['DR-R4-DUAL-SITE-FULL-2']
    return f"""## Bab IV (P4) — Disaster Recovery Lintas Situs, Fencing, WAL Replay, Backup Terjadwal & Rekonstruksi Total Kedua Situs (`C7, C11 & R4`)

### 4.1 Mesin State Ketahanan & Kontrol Negatif `DR-S07` vs Pemulihan WAL `R4`
Siklus pemulihan mengikuti transisi resmi `PROTECTED → FENCING → DEGRADED (exit 78 + .fenced) → REPROTECTING (pg_rewind) → PROTECTED`. Di samping `15/15` skenario `C11` (`teduh-ms-dr`: Site J failover `48.5s`, Site S `46.1s`, `DR-S09` `262s`, serta kontrol negatif `DR-S07` cut-only tanpa WAL replay yang menghasilkan **`rpoBoundaryAge = {c11['DR-S07']['rpoBoundaryAgeSeconds']}s > 60s` [`RPO FAIL`]**), audit lanjutan **R4** ([r4-dr-verification.json](../../../results/multisite/r4-dr/r4-dr-verification.json)) mengeksekusi **7 pengujian destruktif tambahan** pada proyek terisolasi `teduh-ms-r4` (port `18809`):

| Skenario R4 Baru | Kondisi Gangguan & Pemulihan Teruji | Metrik & Audit Terukur (`PASS`) |
|---|---|---|
| **`DR-R4-ALL-BE-DOWN`** | Matikan seluruh replika `backend-j-1 & backend-j-2` bersamaan | **`RTO = {d1['rtoSeconds']}s`**, Site S menangani 100% trafik (**`{d1['ackedVerified']}/{d1['ackedVerified']}` ACK**, `0` hilang) |
| **`DR-R4-NET-ISOLATE`** | Putus total **seluruh 37 edge jaringan Docker** situs Site J | **`Failover RTO = {d2['failoverRtoSec']}s`**, `pg-a-j` ditolak **`exit {d2['fencedOldPrimaryExitCode']}`**, `pg_rewind` pulih, **`{d2['ackedVerified']}/{d2['ackedVerified']}` ACK (`0` hilang)** |
| **`DR-R4-CRASH-PROV-RETIRE`** | Injeksi crash kontroler di fase `sync_init` (`provisionShard`) & `drained_buckets` (`scaleInRetireShard`) | Keduanya dilanjutkan mulus oleh `resumePendingMigration()`, shard akhir `['a','b','c']`, **`auditOk: true`** |
| **`DR-R4-SCHED-RESTORE`** | Hancurkan volume `pg-a-j/s`, pulihkan langsung dari **`/recovery/scheduled/{d4['scheduleId']}/a.dump`** | **`RTO = {d4['rtoSeconds']}s`**, **`{d4['restoredShardAOrders']}/{d4['preDestroyShardAOrders']}`** order shard `a` pulih, stream standby `PROTECTED`, `auditOk: true` |
| **`DR-R4-SHARD-PAIR-WAL-PASS`** | Hancurkan kedua salinan DB shard `a` lalu pulihkan **dengan WAL replay (`walReplay: true`)** | **`RTO = {d5['rtoSeconds']}s`**, **`RPO = 0s`**, order pasca-cut `{d5['postCutOrderId']}` pulih utuh (kontras positif atas `DR-S07` cut-only `FAIL`) |
| **`DR-R4-DUAL-SITE-FULL-1`** | **Penghancuran total kedua situs** (volume DB, MinIO, Redis session/sentinel, cache, & ingress) pd `{d6['totalRecoveredBeforeLive']:,}` orders | **`RTO = {d6['rtoSeconds']}s <= 300s`**, **`RPO = 0s`**, `{d6['totalRecoveredBeforeLive']:,}` orders & `{d6['postCutWalOrdersRecovered']}` WAL pasca-cut pulih (`0` missing, `0` corrupt), MinIO SHA-256 restored (`200 OK`), replay `200 DUPLICATE` |
| **`DR-R4-DUAL-SITE-FULL-2`** | Pengulangan **penghancuran total kedua situs ke-2** pd histori lebih besar (**`{d7['totalRecoveredBeforeLive']:,}`** orders) | **`RTO = {d7['rtoSeconds']}s <= 300s`**, **`RPO = 0s`**, **`{d7['totalRecoveredBeforeLive']:,}`** orders & `{d7['postCutWalOrdersRecovered']}` WAL pulih (**`0` missing, `0` duplikat**), `liveCheckout = 201`, `auditOk: true` |

![Diagram Pemulihan Bencana Multi-Site P4 As-Built](evidence/diagram_P4_Disaster_Recovery_AsBuilt.png)

![Grafik Pemulihan Bencana R4 vs Kontrol Negatif DR-S07](evidence/chart_8_r4_dr_complete.png)

### 4.2 Bukti Screenshot Live Siklus Outage Site J → Site S (`DEGRADED`) → Failback (`PROTECTED`)

![Dashboard Monitor Sebelum Gangguan (PROTECTED Site J-Site S)](evidence/dr_01_protected_pre_outage.png)

![Dashboard Monitor Saat Outage Site J (Site S Aktif Menjawab)](evidence/dr_02_site-j_outage_degraded.png)

![Dashboard Monitor Pasca-Failback pg_rewind ke Mode PROTECTED](evidence/dr_03_post_recovery_protected.png)
"""

def build_chap5():
    cdn = r3['cdnAssets']
    return f"""## Bab V (P5) — Manajemen File Terdistribusi Dual MinIO & Content Delivery Network (Nginx Edge)

### 5.1 Arsitektur Aset & Pemisahan Trafik Statis vs API Katalog (`C6 & R3`)
Revisi 2 memisahkan distribusi file biner statis dari jalur transaksi Express API memakai **dua origin MinIO (`minio-j`, `minio-s`)** terverifikasi SHA-256 (`28` entri pada `asset-manifest.sha256`, cache immutable `max-age=31536000` untuk JS/CSS ber-hash) dan **dua CDN Edge Nginx (`edge-j`, `edge-s`, cache `100m` LRU, TTL `5m`)** dengan failover berlapis (*local edge → peer edge → Express fallback*).

### 5.2 Pengujian Fungsional CDN, Eviksi LRU & Beban `1,000 VU` Khusus Aset (`R3`)
1. **Verifikasi C6 (`c6-verification.json`):** Transisi `MISS → HIT → EXPIRED` terbukti di kedua situs; pengujian batas cache `1m` menyusutkan **`76 → 36`** file aktif (eviksi LRU tepat pada aset terlama); mematikan `edge-j` langsung dilayani `edge-s` (`X-Edge-Site: site-s`); mematikan `minio-j` mengambil dari backup `minio-s`.
2. **Pemisahan Kinerja CDN Aset Statis vs Katalog API Dinamis (`R3`):**
   - **CDN Static Assets (`r3-1000vu-cdn-assets.json`, `1,000 VU`, `100 ms` think):** Melayani **`{cdn['requests']:,}` permintaan** (`product-images/*.webp`, `styles.<hash>.css`, `app.<hash>.js`) pada **`{cdn['rps']:,.2f} req/s`**, **`0.00%` failed**, `100%` check `200`, **`p50 = {cdn['p50Ms']:.2f} ms`, `p95 = {cdn['p95Ms']:.2f} ms <= 1,000 ms`** tanpa menyentuh PostgreSQL sama sekali.
   - **Dynamic API Catalog (`r3-1000vu-browse-r1/r2`, `GET /api/products`):** Melayani rata-rata **`2,440.30 req/s`** (`p95 = 351–385 ms`, `0.00%` err) dari cache Redis per situs + koalesensi 20:1.

![Diagram Arsitektur Dual MinIO dan Dual Nginx CDN P5 As-Built](evidence/diagram_P5_CDN_MinIO_AsBuilt.png)

![Tampilan Desktop Storefront TEDUH Live dengan Gambar WebP via MinIO/CDN](evidence/ui_desktop_storefront.png)
"""

def build_chap6():
    return f"""## Bab VI (P6) — Matriks Evaluasi Final `C0–C13` + `R0–R5`, Ketertelusuran Dosen, Panduan Demo & Tanya Jawab Sidang

### 6.1 Klasifikasi Penerimaan Keseluruhan & Rekonsiliasi Post-Audit (`R0–R6`)
- **Status Keseluruhan Proyek:** **`PARTIAL`** *(dipertahankan jujur sesuai gerbang ketat `07_ACCEPTANCE_CRITERIA.md`: seluruh kebenaran transaksi, atomisitas stok, fencing, DR dual-site WAL replay, backup terjadwal, CDN, dan autoscaling otonom **LULUS 100%**, namun latensi ekor `checkout p95 <= 1,000 ms` pada beban tulis konstan `1,000 VU` di satu host laptop belum terpenuhi).*

| Checkpoint / Audit | Status | Temuan Kunci Terukur & Artefak |
|---|---|---|
| **C0–C7** | **PASS** | Baseline aman `81109fa`, 10 kontainer protected (`rapid-mind`, `manajemen-kost`) utuh, `31` kontainer sehat (`N=3`), `15/15` Pgpool R/W split, Redis Sentinel `6,528 ms`, MinIO `28/28` SHA-256, Site J/Site S `.fenced` (`exit 78`) & `pg_rewind`. |
| **C8 + R1** | **PASS** | `2 vs 3 vs 4` shard terkontrol (fixed `2,688 MiB / 7.2 vCPU` & incremental `448m`) membuktikan penurunan `coSucc p95` (`3,330 → 2,813 ms`) & pembatasan IOPS disk tunggal (`3.11 → 4.68 ms` WAL fsync); **daemon kontinu `db-scaler.cjs daemon`** otomatis scale `3→4` (`shard d`), melayani order live di `d`, lalu kembali `4→3`. |
| **C9 + R2 (`Cand 4a`)** | **PASS** | Koalesensi SQL `11→6` RTT, `Cand 4a` memisahkan **`keyPools=4`** + **1-RTT CTE `reserveKeyExternal`** (`+22.2%` `500 VU` throughput `187.4 → 227.3 conf/s`, `crossShard 1,724.6 → 926.0 ms`), `rebalanceSkewedStock()` & 4 crash idempotensi lintas-shard lulus `0` error. |
| **C10 + R3 + F1** | **`PARTIAL`** | Tangga `10–1000 VU` & F1 telemetri: kualifikasi **`<= 1,000 ms` tercapai sampai `200 VU` (`240.56 conf/s`, `737.47 ms p95` R3; `814.8–898.0 ms` warm F1; `225 VU = 1,049.3 ms`)**; `50 vs 500` race **`50/50`** (`0` oversell); CDN **`1,349 req/s` (`p95=902 ms`)**; **`Cand 4a` dipertahankan** vs `F1-C1/C2/C3` (`1,000 VU × 60s = 13,105 orders`, `195.88/s`, `1.06%` err). |
| **C11 + R4** | **PASS** | `15/15` C11 + **7/7 skenario R4 baru** (`ALL-BE-DOWN 8s`, `NET-ISOLATE 63s / exit 78`, crash `provision/retire`, restore langsung dari scheduled dump `a.dump 29s`, dual-copy shard `a` WAL `PASS 29s RPO=0s` vs `DR-S07` cut-only `FAIL`, & **2× penghancuran penuh kedua situs `2,582` & `2,969` orders dalam `103s`/`105s` RTO, `0s` RPO**). |
| **C12 + R5 + F2** | **PASS** | Tangga F2 **`16 ms` WAN SyncRep (`20 VU = 35.82 conf/s`, `p95 = 163.29 ms <= 1s` -> `9.55/s/shard` aman)** + audit pool (`14×B_site` Pgpool, butuh PgBouncer) merekalibrasi model 1M: **`96` shard** (1M event), **`191` shard** (waiting room), **`4,227` shard** (unthrottled) + 5 rekonsiliasi eksak. |
| **C13 + R6 + F3** | **PASS*** | Stack bersih `N=3`, `940` unit, `stack.cjs up` otomatis menjalankan **`recovery-backup` & `db-scaler.cjs daemon`**, E2E Chromium, unit test + integrasi `verify-c4.cjs`, paket bukti portabel bebas-rahasia, diagram `.drawio`, chart F1–F2, laporan `P1–P6` + Master (`PARTIAL` `C10` dipertahankan jujur). |

### 6.2 Bukti Antarmuka Live Storefront, Checkout, Mobile & Monitor

![Dialog Checkout Multi-Item TEDUH](evidence/ui_checkout_modal.png)

![Invoice Konfirmasi Pesanan PostgreSQL](evidence/ui_invoice_receipt.png)

![Tampilan Mobile Storefront 393x852](evidence/ui_mobile_storefront.png)

![Dashboard Monitor Klaster Multi-Site](evidence/ui_monitor_dashboard.png)

### 6.3 Tanya Jawab Sidang Lisan (Oral Defense — Termasuk Temuan R1–R5)
1. **T: Mengapa tidak cukup menambah replika aplikasi Node.js atau read replica PG saja?**
   - **J:** Read replica hanya mempercepat `GET /api/products`. Di beban tulis tinggi (`C9 Cand 3b`), menaikkan backend `2+2 → 3+3` di atas 3 shard yang sama malah menurunkan confirmed order `-9.2%` karena antrean *row lock* `FOR UPDATE` dan *synchronous WAL flush* menumpuk pada primary yang sama.
2. **T: Mengapa eksperimen R1 `2 vs 3 vs 4` shard di satu laptop tetap memiliki batas ~`210–237 conf/s`?**
   - **J:** Telemetry kernel `pg_stat_wal` membuktikan sharding sukses menurunkan `checkout p95` (`3,330 → 2,813 ms`) dan membelah kepadatan kunci per shard (`3,817 → 1,867` orders/shard), namun seluruh container berbagi **satu disk NVMe VHDX**, sehingga antrean paralel `fsync` per commit naik dari `3.11 ms` (`N=2`) → `4.01 ms` (`N=3`) → `4.68 ms` (`N=4`). Di produksi multi-node ber-IOPS terpisah, kapasitas tulis disk ikut berskala linier bersama `N`.
3. **T: Bagaimana optimasi `Cand 4a` menaikkan throughput `+22.2%` tanpa melonggarkan aturan konsistensi?**
   - **J:** Dengan memisahkan koneksi **`keyPools` (`max=4`)** dari **`writerPools` (`max=6`)** serta menggabungkan 5 kueri pra-pengikatan kunci lintas-shard menjadi **1-RTT CTE (`reserveKeyExternal`)**; transaksi atomik multi-SKU `FOR UPDATE`, kuota `O(1)`, `PROTECTED` sync commit, dan penolakan konflik tetap utuh 100%.
4. **T: Bagaimana mencegah `409 LOCAL_STOCK_UNAVAILABLE` ketika satu shard habis lebih dulu di beban skew `80:20`?**
   - **J:** Penolakan jujur `409 LOCAL_STOCK_UNAVAILABLE` (bukan palsu `SOLD_OUT`) memberi tahu pemanggil bahwa stok di shard lain masih ada, lalu `rebalanceSkewedStock()` di kontroler memindahkan hak stok disjoin antar shard lewat protokol transfer dua fase `shard_tx.transfers` (`verified` di R2: memulihkan `409 → 201 CREATED`).
5. **T: Apa bedanya `DR-S07` cut-only dengan `DR-R4-SHARD-PAIR-WAL-PASS` & `DR-R4-DUAL-SITE-FULL`?**
   - **J:** `DR-S07` adalah kontrol negatif wajib (`walReplay: false`) yang membuktikan restore dari cut fisik tanpa WAL menghasilkan `RPO = 117s > 60s` (`FAIL`). Sebaliknya `DR-R4-SHARD-PAIR-WAL-PASS` (`29s` RTO) dan **dua kali penghancuran penuh kedua situs (`2,582` & `2,969` order, `103s`/`105s` RTO)** memulihkan **100% transaksi (`RPO = 0s`, `0` missing, `0` corrupt)** berkat arsip WAL + restore MinIO terverifikasi SHA-256.
6. **T: Apa dampak latensi jaringan antar-kota (`Site J–Site S`) terhadap angka shard `1.000.000` user di `R5/F2`?**
   - **J:** Tangga eksperimen langsung `teduh-wan-proxy` di `16 ms` WAN RTT (`PROTECTED`) pada `F2` menemukan jangkar sub-`1,000 ms` berada di **`20 VU` (`35.82 conf/s`, `coSucc p95 = 163.29 ms`, `0.00%` err -> `9.55 conf/s/shard` aman pada utilisasi `80%`)**, sementara `35–100 VU` menembus `1,131–2,542 ms`. Dengan jangkar sub-detik asli dan audit pool `14 × B_site` Pgpool + beban *checkout/login* di Express, model 1M terkoreksi jujur menjadi **`96` shard (`60` backend + PgBouncer)** untuk 1M event visitors (`S1`) dan **`191` shard (`430` backend)** untuk waiting room `1,000 conf/s` (`S2`).
7. **T: Bagaimana memperluas `4,096` virtual bucket di atas `64` shard tanpa merusak pemetaan `orders` live?**
   - **J:** Menggunakan **Power-of-Two Online Split** (`4,096 → 8,192 → 65,536`): pada tahap pemekaran manifes, sub-bucket `b` dan `b+B` dipetakan ke shard pemilik lama yang sama secara zero-downtime sebelum `migrateBuckets` memindahkan setengahnya bertahap ke shard baru.
8. **T: Mengapa status `C10 / G9` tetap dilaporkan `PARTIAL` meski waiting-room telah diuji?**
   - **J:** Kejujuran ilmiah: `07_ACCEPTANCE_CRITERIA.md` menuntut `checkout p95 <= 1,000 ms` pada beban `1,000 VU` tak dibatasi; di satu host laptop hal itu terpenuhi sampai **`200 VU` (`240.56 conf/s`, `737.47 ms p95`)**, sedangkan pada `1,000 VU` write-heavy melampaui `1,000 ms`. Waiting-room dilaporkan terpisah sebagai solusi desain produksi, bukan pengganti metrik unthrottled C10.
"""

c1_md = f"""# Laporan Praktikum Pertemuan 1 — Spesifikasi Arsitektur Multi-Site & DRP Awal (Revision 2, Post-Audit R0–R6)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 1 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Site S)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Diagram Editable:** [P1_P2_MultiSite_AsBuilt.drawio](../diagrams/P1_P2_MultiSite_AsBuilt.drawio) · [TEDUH_MULTI_SITE.drawio](../diagrams/TEDUH_MULTI_SITE.drawio)

---

{build_chap1()}
"""

c2_md = f"""# Laporan Praktikum Pertemuan 2 — Kontainerisasi Multi-Site, Pgpool-II, Sentinel & Jalur Tulis R2 (Revision 2, Post-Audit R0–R6)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 2 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Site S)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Diagram Editable:** [P1_P2_MultiSite_AsBuilt.drawio](../diagrams/P1_P2_MultiSite_AsBuilt.drawio) · [P2_P3_Checkout_Ownership.drawio](../diagrams/P2_P3_Checkout_Ownership.drawio)

---

{build_chap2()}
"""

c3_md = f"""# Laporan Praktikum Pertemuan 3 — Skalabilitas Shard R1, Audit R3 `10–1000 VU` & Model Kapasitas R5 (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 3 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Site S)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Klasifikasi C10:** **`PARTIAL`** (Kualifikasi sub-1s hingga **`200 VU` / `240.56 conf/s`**; `0%–3.72%` err, `50/50` race, audit SQL 100% lulus)

---

{build_chap3()}
"""

c4_md = f"""# Laporan Praktikum Pertemuan 4 — Disaster Recovery, Fencing, Backup Terjadwal & Dual-Site Reconstruction R4 (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 4 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Site S)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Diagram Editable:** [P4_Disaster_Recovery_AsBuilt.drawio](../diagrams/P4_Disaster_Recovery_AsBuilt.drawio)

---

{build_chap4()}
"""

c5_md = f"""# Laporan Praktikum Pertemuan 5 — Dual MinIO Object Storage & Content Delivery Network Nginx Edge (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 5 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Site S)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Diagram Editable:** [P5_CDN_MinIO_AsBuilt.drawio](../diagrams/P5_CDN_MinIO_AsBuilt.drawio)

---

{build_chap5()}
"""

c6_md = f"""# Laporan Praktikum Pertemuan 6 — Evaluasi Final As-Built R0–R6, Ketertelusuran, Demo & Tanya Jawab Sidang (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 6 (Kelompok 1, Sistem Informasi, UIN Sunan Ampel Site S)
- **Tim:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Dokumen Matriks & Audit:** [FINAL_CHECKPOINT_MATRIX.md](../checkpoint-evidence/FINAL_CHECKPOINT_MATRIX.md) · [R0_R6_AUDIT_LEDGER.md](../R0_R6_AUDIT_LEDGER.md)

---

{build_chap6()}
"""

master_md = f"""# Laporan Akhir Komprehensif — TEDUH Elastic Multi-Site Flash Sale E-Commerce (Pertemuan 1–6, Revision 2 Post-Audit R0–R6)

- **Mata Kuliah:** Cloud Computing — Sistem Informasi, UIN Sunan Ampel Site S
- **Kelompok 1:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Status Evaluasi Jujur:** **`PARTIAL`** secara keseluruhan (`C0–C9, C11–C12, R0–R6 = PASS`; **`C10 / G9 = PARTIAL`** karena `checkoutSuccess p95 <= 1,000 ms` tercapai sampai `200 VU` / `240.56 conf/s` pada satu host laptop, sedangkan beban tulis konstan `1,000 VU` melebihi `1,000 ms`)
- **Diagram Arsitektur Editable (`.drawio`):** [TEDUH_MULTI_SITE.drawio](../diagrams/TEDUH_MULTI_SITE.drawio)

---

{build_chap1()}

---

{build_chap2()}

---

{build_chap3()}

---

{build_chap4()}

---

{build_chap5()}

---

{build_chap6()}
"""

outputs = [
    (REPORTS / 'P1_Spesifikasi_Arsitektur_DRP_Awal_Rev2.md', REPORTS / 'P1_Spesifikasi_Arsitektur_DRP_Awal_Rev2.docx', c1_md),
    (REPORTS / 'P2_Kontainerisasi_Topologi_MultiSite_Rev2.md', REPORTS / 'P2_Kontainerisasi_Topologi_MultiSite_Rev2.docx', c2_md),
    (REPORTS / 'P3_StressTest_Autoscaling_1M_Rev2.md', REPORTS / 'P3_StressTest_Autoscaling_1M_Rev2.docx', c3_md),
    (REPORTS / 'P4_Disaster_Recovery_MultiSite_Rev2.md', REPORTS / 'P4_Disaster_Recovery_MultiSite_Rev2.docx', c4_md),
    (REPORTS / 'P5_CDN_MinIO_MultiSite_Rev2.md', REPORTS / 'P5_CDN_MinIO_MultiSite_Rev2.docx', c5_md),
    (REPORTS / 'P6_Evaluasi_Final_Demo_TanyaJawab_Rev2.md', REPORTS / 'P6_Evaluasi_Final_Demo_TanyaJawab_Rev2.docx', c6_md),
    (REPORTS / 'Laporan_Lengkap_TEDUH_MultiSite_P1_P6_Rev2.md', REPORTS / 'Laporan_Lengkap_TEDUH_MultiSite_P1_P6_Rev2.docx', master_md),
]

for md_path, docx_path, txt in outputs:
    md_path.write_text(txt, encoding='utf-8')
    br.md_to_docx(txt, docx_path, REPORTS)

print('GENERATED ALL 7 REPORTS (MD + DOCX):', [d.name for _, d, _ in outputs])
