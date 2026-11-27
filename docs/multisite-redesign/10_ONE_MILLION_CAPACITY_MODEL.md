# 10 — Recalculated Analytical Scale Model (`Z2 / F2` Qualifying WAN Anchor, Pool/Pgpool Limits & 1,000,000-User Sizing)

> **Scope & Honesty Notice:** This document is a **conditional analytical workload-demand model** anchored on local LAN measurements and one `16 ms` WAN SyncRep concurrency ladder in [f1-summary.json](../../results/multisite/f1-perf/f1-summary.json) and [f2-1m-model.json](../../results/multisite/f2-capacity/f2-1m-model.json). It is **NOT** a live 1,000,000-user benchmark, **NOT** a guarantee of feasible thousand-shard operation under the current connection pool design, and **NOT** proof of real inter-datacenter WAN hardware. Nginx `limit_req` (`HTTP 429`) is strictly **rate limiting**; distributed waiting room, `> 4,096` power-of-two virtual bucket splits, and bounded shard-aware upstream connection proxies are **proposed production designs**.

---

## 1. Empirical Anchors: LAN (`Cand 4a`) vs Qualifying `16 ms` WAN SyncRep Ladder

Through `teduh-wan-proxy` (`16 ms` RTT, `PROTECTED streaming|sync`, `20s`, `c-standard 40/60 multi-item`):

| Condition / Run | Concurrency | Confirmed Orders | `conf/s` (`k6` / Wall) | Commit Avg (Same/Cross) | `coSucc p50 / p95 / p99` | Tech Err % | Qualifying (`<= 1s p95`) |
|---|---:|---:|---:|---:|---:|---:|---|
| LAN Warm `r3-ladder-200vu` | `200 VU` | `8,285` | `240.56 / 234.79` | — | `241.4 / 737.5 / 986.7 ms` | `0.00%` | **PASS (Warm LAN)** |
| F1 LAN Repeat `r1` (cold) | `200 VU` | `6,141` | `176.93 / 162.04` | — | `470.3 / 1,230.8 / 1,692.6 ms` | `0.00%` | Cold tail `> 1s` |
| F1 LAN Warm `r2 / r3` | `200 VU` | `7,371 / 7,681` | `213.28 / 220.95` | — | `p95: 898.0 / 814.8 ms` | `0.00%` | **PASS (Warm LAN)** |
| `f2-wan16ms-10vu` (`16 ms`) | `10 VU` | `366` | `15.63 / 15.27` | `31.47 / 105.69 ms` | `73.9 / 1,346.1 / 1,946.2 ms` | `0.00%` | Cold warmup tail |
| **`f2-wan16ms-20vu` (`16 ms`)** | **`20 VU`** | **`837`** | **`35.82 / 35.04`** | **`39.14 / 48.19 ms`** | **`77.9 / 163.3 / 1,778.4 ms`** | **`0.00%`** | **PASS (Single WAN Anchor)** |
| `f2-wan16ms-35vu` (`16 ms`) | `35 VU` | `1,178` | `50.22 / 49.09` | `77.85 / 80.68 ms` | `111.7 / 1,131.5 / 2,456.2 ms` | `0.00%` | FAIL (`> 1,000 ms`) |
| `f2-wan16ms-50 / 75 / 100vu` | `50–100 VU` | `1,412–1,579` | `59.9–64.6` | `78.6–136.5 ms` | `p95: 1,533.9–2,541.8 ms` | `0.00%` | FAIL (`> 1,000 ms`) |

- **Selected WAN Anchor:** **`20 VU`** (`35.82 conf/s` total = **`11.94 conf/s/shard`** at `163.29 ms` `coSucc p95`, single qualifying trial -> **`9.55 conf/s/shard`** after the **`80%` safe utilization factor**; distinct from the separate **`1.30x` demand headroom** multiplier for arrival bursts).
- **Combined Express Worker Sizing Assumptions:** `610.08 read req/s/backend` (measured `r3-1000vu-browse`), `55.0 write-tx/s/backend` (warm `200 VU / 4`), plus **`150.0 login/s/backend` (explicit unmeasured planning assumption)** with `1.30x` headroom.

---

## 2. Actual Connection Pool & Pgpool-II Fan-In Verification ([multisite-shard-router.js:104-119](../../backend/src/api/multisite-shard-router.js#L104-L119) & [entrypoint.sh](../../infra/pgpool/entrypoint.sh))

1. **Application Pool Instantiation:** Every Express backend creates **`3` lazy `pg.Pool` objects per active shard** (`writerMax = 6`, `keyMax = 4`, `catalogMax = 4` = `14` max configured client slots/shard/backend) toward its local-site Pgpool (`pool-<shard>-<site>:5432`). Actual TCP sockets are allocated lazily on demand up to those configured caps.
2. **Pgpool-II Process Architecture:** Pgpool uses `process_management_mode = 'dynamic'` (`num_init_children = 64`, `min_spare_children = 12`, `max_spare_children = 24`, `max_pool = 2`), capping concurrent client sockets at **`64` per Pgpool endpoint** (and up to `64 × 2 × 2 = 256` PostgreSQL processes per shard across both sites).
3. **Why Current Pooling Does Not Extrapolate to `S1–S4`:**
   - Even in **`S1`** (`60` backends, `96` shards), each backend instantiates **`288` pool objects** (**`17,280` total**, `420` incoming max slots/Pgpool `> 64`!). By **`S3`** (`4,227` shards, `944` backends), pool objects reach **`11,970,864`** (`12,681/backend`).
   - **Critical correction:** Placing PgBouncer **behind** Pgpool does **NOT** reduce app-to-Pgpool client socket fan-in. Scaled production requires a **proposed** bounded connection tier (cell/shard-affinity routing + upstream proxy multiplexing + controlled queues).

---

## 3. Four-Scenario Conditional Estimates (`@ 9.55 conf/s/shard`, `>= 64` Buckets/Shard)

| Metric | **S1: 1M Visitors** (`10m`) | **S2: 1M Conc. + Proposed WR** | **S3: 1M Conc. Unthrottled** (`5s`) | **S4: 1M Bots** (`0.25s`) |
|---|---:|---:|---:|---:|
| Reads / Writes / Logins (`/s`) | `20k` / `500` / `500` | `180k` / `1,000` / `2,500` | `180k` / `20k` / `10k` | `976,120` / `240,560` / `40k` |
| Skew × Headroom × Cross-Shard | `1.25 × 1.30 × 1.12` | `1.25 × 1.30 × 1.12` | `1.35 × 1.30 × 1.15` | `1.50 × 1.30 × 1.18` |
| **Estimated Backends (`J+S`)** | **`60`** | **`430`** | **`944`** | **`8,114`** |
| **Estimated Shards (`N`)** | **`96`** (`[69, 152]`) | **`191`** (`[138, 304]`) | **`4,227`** (`[2,831, 6,639]`) | **`57,962`** (`[34,935, 89,610]`) |
| **Pool Objects / Backend (`3N`)** | **`288`** | **`573`** | **`12,681`** | **`173,886`** |
| **Total Pool Objects (`3NB`)** | **`17,280`** | **`246,390`** | **`11,970,864`** | **`1,410,911,004`** |
| Incoming Max Slots / Pgpool (`14B_site`) | `420` | `3,010` | `6,608` | `56,798` |
| **Min Buckets (`>= 64N` Power-of-Two)** | **`8,192`** | **`16,384`** | **`524,288`** | **`4,194,304`** |
| Cross-Site Sync WAL / Storage (`Win`) | `9.61 Mbps` (`1,602.8 MiB`) | `19.22 Mbps` (`3,205.5 MiB`) | `384.32 Mbps` (`32,054.9 MiB`) | `4,622.6 Mbps` (`77,111.3 MiB`) |
| Dynamic API / Static CDN Egress | `648 Mbps` / `7.68 Gbps` | `5.78 Gbps` / `69.12 Gbps` | `6.08 Gbps` / `69.12 Gbps` | `35.08 Gbps` / `374.83 Gbps` |
| Surviving Single-Site Estimate | `248 vCPU / 68 GiB` | `679 vCPU / 191 GiB` | `9,866 vCPU / 2,557 GiB` | `132,385 vCPU / 34,127 GiB` |

- **Proposed Zero-Remap Virtual Bucket Split (`4,096 -> 8,192 / 16,384 / 524,288 / 4,194,304`):** Versioned dual-mask manifest epoch splits bucket `b` into `{b, b+B}` mapped initially to the exact same owner shard (handling mixed-version backend reads/writes cleanly without broken lookups), followed by fenced background migration and crash-resumable transfer state (**Proposed protocol; `4,096` fixed buckets remain active today**).
- **Proposed Waiting Room vs Tested `limit_req` (`r3-waiting-room-1000vu`):** Tested Nginx `limit_req` (`14,010` HTTP `429`s, `91` checkout `503`s, `admitted p95 = 5,658.11 ms`) is strictly rate limiting — not a fair FIFO waiting room with Redis queue state, admission tokens, TTL expiration, bounded checkout arrival rates, or finite-stock early closure (`940` units exhaust long before 1M users check out).

---

## 4. Exact F2 Artifact & Formula Reconciliations
1. **`+22.2%` vs `187.39 -> 227.34` (`Cand 4a`):** `+22.18%` compares runner wall-clock `confirmedPerSec` (`178.89 -> 218.56/s`), whereas `187.39 -> 227.34` (`+21.32%`) compares k6 active-window `ms_checkout_created.rate` (`6,729 -> 8,026` orders).
2. **`8,285` orders (`r3-ladder-200vu`):** Executed over `~34.44s` k6 window (`4s` ramp + `30s` hold + `~0.44s` stop = `240.56 conf/s`) and `35.287s` wall time (`234.79/s`), not naive `30s`.
3. **R1 `2.91` vs `3.11 ms` WAL Sync:** Fixed-budget `r1-fixed-n2` (`2.912 ms`) vs incremental `r1-inc-n2` (`3.112 ms`).
4. **R5 `39/77/1,687` vs F2 `96/191/4,227`:** Historical R5 extrapolated non-qualifying `100-VU @ 16ms WAN` (`2,615.97 ms p95`) across `60/s/shard`; Z2/F2 retains R5 only as historical comparison and replaces it with `20-VU @ 16ms WAN` (`9.55/s/shard`).
5. **`91` unaccounted attempts (`r3-waiting-room-1000vu`):** `19,609` attempts `- 5,508` created `- 14,010` HTTP `429` = **`91` checkout `HTTP 503 DB_UNAVAILABLE`** (`+49` on login/catalog = `140` `503`s, `37.02%` total tech errors, `0` business rejects).

---

## 5. Q1 Bounded Empirical 1M-Scale Experiments (`teduh-ms-q1`, `Cand 4a`, `N=3`)

**Honesty Boundary:** **`200 VU` merupakan tingkat concurrency steady-state tertinggi yang telah diuji dan memenuhi target `<= 1,000 ms` pada workload checkout intensif tersebut.** Keempat pengujian empiris Q1 di bawah ini ([q1-summary.json](../../results/multisite/q1-million/q1-summary.json)) membuktikan daya tahan volume kumulatif, laju kedatangan *browse-heavy*, dan pemulihan pasca-overload pada `1` host lokal — **bukan** klaim bahwa `1.000.000` pengguna konkuren menulis bersamaan ke database sekaligus (`Estimasi kapasitas bersyarat; belum divalidasi melalui deployment skala penuh S1–S4`).

| Eksperimen (`Q1`) | Rezim Beban Nyata (`teduh-ms-q1`) | Total HTTP Reqs (`RPS`) | Pengunjung / Order Terkonfirmasi | `cat p95` / `coSucc p95` | Tech Err / Drop / Audit |
|---|---|---:|---|---:|---|
| **`T1` `1M` HTTP Reqs** | `160 VU`, `70/20/5/5` (`583.56s`) | `1,049,982` (`1,808.04/s`) | `49,923` / `49,982` valid (`99.88%`) | `155.67` / **`868.95 ms`** | `0.01%` (`99` `5xx`), `0` drop, **`auditOk: true`** |
| **`T2` `1M` Pengunjung** | `200 VU`, `1M` akun unik, `1%` beli (`527.02s`) | `1,119,987` (`2,136.96/s`) | `999,958` selesai (`42` fail); **`9,958` orders (`99.71%`)** | `181.45` / **`902.46 ms`** | `0.00%` (`42` `5xx`), `0` drop, **`auditOk: true`** |
| **`T3` Tangga & `10m S1`** | `200–1,667/s` (`15s`), lalu **`1,667/s × 600s`** (`603.3s`) | `1,111,330` (`1,852.17/s`) | **`992,258` pengunjung**; **`9,923` orders (`100%`)** | `93.38` / **`113.70 ms`** | `0.00%` err, `7,943` drop (`0.79%`), **`auditOk: true`** |
| **`T4` Overload + `940`** | Ramp **`100->1,500->100 VU`** (`94.8s`) + `940` burst (`19.7s`) | `56,996` + `13,062` | `19,714` HTTP (`19,721` DB; **`7` timeout commit-in-doubt**) + `662` (`4,185` biz `409`) | Overload **`5,700.26 ms`**; Scarce **`899.92 ms`** | `2.61%` peak -> **`0.00%` drain**, **`auditOk: true`** |

### V4 Reproducibility, Operational-Overhead, Scarcity & Commit-in-Doubt Runs ([v4-summary.json](../../results/multisite/q1-million-v4/v4-summary.json))

- **Matched `T2` Repeat (`200 VU`, `20m` deadline):** `754,375` deterministic unique visitors (`visitorPartitionSum = 754,375`, `0` failed, `0.00%` error, `7,544` orders, `coSucc p95 = 713.54 ms`), **`245,625` dropped at the `1,200 s` time ceiling** (`703.80 req/s` vs `2,136.96 req/s` initial Q1) — proving single-host thermal/Docker I/O variability across repeats.
- **Exact `5000/3s × 600s` `T3` Baseline (`1,000,000` scheduled arrivals):** `281,930` completed pre-`600s` deadline (`282,658` total completed; **`657,274` dropped**; `15.95%` error; `2,798` orders; `auditOk: true`). Both prior `T3` (`992,258/1,000,200`, `7,943` dropped) and V4 repeats establish that **exact `1,000,000` arrivals within `600 s` is NOT reliably met on a single laptop host** (`baselineExactTargetAchieved: false`, `C10 PARTIAL` preserved).
- **Operational-Overhead `T3` (`5000/3s × 600s` + `FLASH_BACKUP_ENABLED=yes` (`30s`) + `db-scaler` daemon):** `318,981` pre-`600s` completed (`319,673` total; `647,586` dropped; `8.38%` error; `3,201` orders; `9.77 MiB` WAL); **`db-scaler` autonomously scaled `3 -> 4 (shard d)`** under `orders_ps=7.66, tx_lat=30.16ms` (`789` live orders on `d`) while `recovery-backup` created `3` SHA-256 cuts covering all `4` active shards (`verified: 4`).
- **`940`-Unit Canonical Scarcity Arrival (`600/s × 15s`):** `290` confirmed orders + **`656` honest business `409`s** (`628 SOLD_OUT`, `28 LOCAL_STOCK_UNAVAILABLE`), `0` oversell, `auditOk: true`.
- **Commit-in-Doubt Reconciliation (`5/5` trials):** Raw TCP socket disconnect `25 ms` mid-checkout forced `5/5` DB commits without client ACK -> retry with exact same `Idempotency-Key` returned **`200 DUPLICATE`** with original order IDs (`1000000000001..`), **`singleDebitPreserved: true` (`5/5`)**.
