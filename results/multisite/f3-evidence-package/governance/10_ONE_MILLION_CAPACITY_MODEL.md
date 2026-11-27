# 10 — Recalculated Analytical Scale Model (`F2` Qualifying WAN Anchor, Pool Fan-In & 1,000,000-User Sizing)

> **Scope & Honesty Notice:** This document is a recalculated analytical capacity model calibrated from post-implementation audit measurements (`R1–R5`) and Final Acceptance optimizations/measurements in [f1-summary.json](../../results/multisite/f1-perf/f1-summary.json) and [f2-1m-model.json](../../results/multisite/f2-capacity/f2-1m-model.json). It is **NOT** a live 1,000,000-user production benchmark. All local benchmarks execute on one Windows 11 Docker Desktop host (`12 vCPU / 15.48 GiB RAM`) up to `1,000` concurrent VUs. Tested Nginx `limit_req` (`HTTP 429`) is explicitly classified as **rate-limiting**; a distributed Redis edge waiting room and `4,096 -> 16,384 / 65,536` online bucket expansion are **proposed design protocols** (`db-scaler.cjs` currently operates up to `N = 6` local shards / `4,096` buckets).

---

## 1. Empirical Anchors: LAN (`Cand 4a`) vs Qualifying `16 ms` WAN SyncRep Ladder (`F2`)

Unlike the interim R5 draft (which scaled from a non-qualifying `100-VU @ 16 ms WAN` run with `coSucc p95 = 2,615.97 ms`), **F2** ran a direct bounded concurrency ladder (`10, 20, 35, 50, 75, 100 VU`, `20s`, `c-standard 40/60 multi-item`) through `teduh-wan-proxy` (`16 ms` RTT, `PROTECTED streaming|sync`):

| Condition / Run | Concurrency | Confirmed Orders | `conf/s` (`k6` / Wall) | Commit Avg (Same/Cross) | `coSucc p50 / p95` | Tech Err % | Qualifying (`<= 1,000 ms`) |
|---|---:|---:|---:|---:|---:|---:|---|
| **LAN Warm `r3-ladder-200vu`** | `200 VU` | `8,285` | `240.56 / 234.79` | — | `299 / 737.47 ms` | `0.00%` | **PASS (LAN Anchor)** |
| **F1 LAN Repeat `r1 / r2 / r3`** (`200 VU`, cold -> warm) | `200 VU` | `6,141 / 7,371 / 7,681` | `176.93 / 213.28 / 220.95` | — | `p95: 1,230.8 / 898.0 / 814.8 ms` | `0.00%` | **PASS when warm** (`225 VU`: `1,049.3 ms`) |
| `f2-wan16ms-10vu` (`16 ms` WAN) | `10 VU` | `366` | `15.63 / 15.27` | `31.47 / 105.69 ms` | `73.88 / 1,346.07 ms` | `0.00%` | Cold warmup tail > 1s |
| **`f2-wan16ms-20vu` (`16 ms` WAN)** | **`20 VU`** | **`837`** | **`35.82 / 35.04`** | **`39.14 / 48.19 ms`** | **`77.90 / 163.29 ms`** | **`0.00%`** | **PASS — Selected F2 WAN Anchor** |
| `f2-wan16ms-35vu` (`16 ms` WAN) | `35 VU` | `1,178` | `50.22 / 49.09` | `77.85 / 80.68 ms` | `111.65 / 1,131.48 ms` | `0.00%` | FAIL (`> 1,000 ms`) |
| `f2-wan16ms-50vu` (`16 ms` WAN) | `50 VU` | `1,412` | `59.93 / 58.58` | `78.58 / 91.63 ms` | `227.06 / 1,533.92 ms` | `0.00%` | FAIL (`> 1,000 ms`) |
| `f2-wan16ms-75vu` (`16 ms` WAN) | `75 VU` | `1,586` | `65.34 / 63.53` | `99.93 / 119.38 ms` | `422.04 / 1,965.69 ms` | `0.00%` | FAIL (`> 1,000 ms`) |
| `f2-wan16ms-100vu` (`16 ms` WAN) | `100 VU` | `1,579` | `64.58 / 62.92` | `136.50 / 121.59 ms` | `695.83 / 2,541.76 ms` | `0.00%` | FAIL (`> 1,000 ms`) |

**Selected Sub-1s Protected WAN Anchor (`16 ms` RTT):**
- Qualifying 3-shard rate at `20 VU`: **`35.82 conf/s`** (`11.94 conf/s/shard` peak, `coSucc p95 = 163.29 ms`, `0.00%` error, `auditOk: true`).
- Safe design capacity (`80%` utilization margin): **`9.55 conf/s/shard`** (vs non-qualifying R5 figure `23.94 conf/s/shard` derived by multiplying LAN `60/s` by `0.399`).
- Express worker mixed capacities used for combined backend sizing (`30%` headroom `1.30x`):
  - Catalog reads: **`610.08 req/s/backend`** (`2,440.30 req/s / 4` from `r3-1000vu-browse-r1/r2`).
  - Checkout write orchestration: **`55.0 write-tx/s/backend`** (`~220 conf/s / 4` warm sub-1s).
  - Session login orchestration: **`150.0 login/s/backend`** (`Redis Sentinel + PG local_identity`).

---

## 2. Exact Connection Pool Instantiation & Scaling Topology (`multisite-shard-router.js:104-119`)

Inspection of [multisite-shard-router.js](../../backend/src/api/multisite-shard-router.js#L104-L119) shows each Express backend instantiates **3 pools per active shard** (`writerMax = 6`, `keyMax = 4`, `catalogMax = 4` = **`14` connections/shard**) targeting **only its site-local Pgpool endpoint (`pool-<shard>-<site>:9999`)**:
- **Per Express Backend:** `14 * N_shards` TCP connections.
- **Per Site Pgpool Endpoint (`pool-<shard>-<site>`):** `14 * B_site` backend-facing slots (`28 <= num_init_children = 64` for `B_site = 2` today, **exceeds `64` whenever `B_site >= 5`**).
- **Per PG Shard Primary (Combined Both Sites):** `(6 + 4) * B_total = 10 * B_total` write+key connections (and `4 * B_total` read connections routed to standbys). Therefore, large clusters (`S1–S4`) require raising Pgpool `num_init_children` and placing a transaction-mode pooler (**PgBouncer** in front of PG primary, or reducing `writerMax/keyMax` per backend) so PostgreSQL `max_connections` stays bounded (`<= 200`).

---

## 3. Recalculated Four-Scenario 1,000,000-User Sizing (`@ 16 ms WAN RTT PROTECTED`, `9.55 conf/s/shard`)

Formula per scenario:
$$N_{\text{shards}} = \left\lceil \frac{W_{\text{peak}} \times S_{\text{skew}} \times H \times O_{\text{cross}}}{9.55} \right\rceil, \qquad B_{\text{total}} = 2 \cdot \left\lceil \frac{\left(\frac{R_{\text{read}}}{610.08} + \frac{W_{\text{peak}}}{55} + \frac{L_{\text{login}}}{150}\right) \times H}{2} \right\rceil$$

| Resource / Parameter | **S1: 1M Event Visitors** (`10m` window) | **S2: 1M Conc. Humans + Waiting Room** | **S3: 1M Conc. Humans Unthrottled** (`5s`) | **S4: 1M Conc. Bots** (`0.25s` Bound) |
|---|---:|---:|---:|---:|
| Active Concurrent VUs / Mode | `25,000` burst | `1,000,000` (cap `@ 1,000/s`) | `1,000,000` (`90/10`) | `1,000,000` (unthrottled) |
| Reads / Writes / Logins (`/s`) | `20k` / `500` / `500` | `180k` / `1,000` / `2,500` | `180k` / `20,000` / `10,000` | `976,120` / `240,560` / `40k` |
| **Combined Express Backends (`J+S`)** | **`60`** (`30+30`) | **`430`** (`215+215`) | **`944`** (`472+472`) | **`8,114`** (`4,057+4,057`) |
| **Database Shards ($N$, `@ 9.55/s/shard`)** | **`96`** | **`191`** | **`4,227`** | **`57,962`** |
| Shard Sensitivity Band (`[opt, cons]`) | `[69, 152]` | `[138, 304]` | `[2,831, 6,639]` | `[34,935, 89,610]` |
| PostgreSQL 16 / Pgpool Nodes (`2 × N`) | `192` / `192` | `382` / `382` | `8,454` / `8,454` | `115,924` / `115,924` |
| Virtual Buckets (Split Protocol) | `16,384` | `32,768` | `65,536` | `65,536+` |
| Per-Pgpool Endpoint Slots (`14 * B_site`) | `420` | `3,010` | `6,608` | `56,798` |
| Raw Primary Conns Without Tx-Pooler (`10 * B_tot`) | `600` (needs PgBouncer -> `99`) | `4,300` (needs PgBouncer -> `<= 200`) | `9,440` (needs PgBouncer) | `81,140` (infeasible) |
| Sync Cross-Site WAL Bandwidth | **`9.61 Mbps`** | **`19.22 Mbps`** | **`384.32 Mbps`** | **`4,622.60 Mbps`** (`4.62 Gbps`) |
| Event Storage Growth (WAL + Heap/Idx) | `1,602.75 MiB` (`10m`) | `3,205.49 MiB` (`10m`) | `32,054.90 MiB` (`5m`) | `77,111.27 MiB` (`1m`) |
| Dynamic API / Static CDN Egress | `648 Mbps` / `7.68 Gbps` | `5.78 Gbps` / `69.12 Gbps` | `6.08 Gbps` / `69.12 Gbps` | `35.08 Gbps` / `374.83 Gbps` |
| **Surviving Single-Site Minimum Capacity** | **`248 vCPU / 68 GiB`** | **`679 vCPU / 191 GiB`** | **`9,866 vCPU / 2,557 GiB`** | **`132,385 vCPU / 34,127 GiB`** |

---

## 4. Exact F2 Artifact & Formula Reconciliations

1. **`187.39 -> 227.34 conf/s` vs `+22.2%` (`R2 Cand 4a`):** `+22.18%` (`+22.2%`) is the **wall-clock `confirmedPerSec`** increase across `37.615s` and `36.723s` elapsed runner intervals (`178.89 -> 218.56 conf/s`), whereas `187.39 -> 227.34` (`+21.32%`) is the **`k6ConfirmedPerSec` (`ms_checkout_created.rate`)** across active k6 runtime (`6,729 -> 8,026` confirmed orders = `+19.27%`).
2. **`8,285` orders vs `30s` configured duration vs `240.56 conf/s` (`r3-ladder-200vu.json`):** `30s` is the steady hold stage only; adding the configured `4s` ramp (`rampSeconds: 4`) and `~0.44s` graceful stop gives **`~34.44s`** active k6 window (`8,285 / 34.44 = 240.56 conf/s`), while `35.287s` subprocess wall-clock yields `234.79 conf/s` (never naive `8,285 / 30 = 276.17 conf/s`).
3. **R1 `n=2` `avgWalSyncPerCommitMs` `2.91 ms` vs `3.11 ms`:** `r1-fixed-n2` (`672m RAM / 1.8 vCPU per PG`) recorded `(2.916 + 2.907) / 2 = 2.912 ms`, whereas `r1-inc-n2` (`448m RAM / uncapped CPU per PG`) recorded `(3.122 + 3.101) / 2 = 3.112 ms`.
4. **`60 conf/s/shard` LAN vs F2 WAN Anchor (`9.55 conf/s/shard`):** Old R5 scaled `60 conf/s/shard` (74.8% of `80.19 conf/s/shard` from LAN `200 VU`) by `0.399` from a non-qualifying `100-VU @ 16ms WAN` run (`p95 = 2,615.97 ms`). F2 replaces that directly with the sub-1s `16ms WAN` anchor (`20 VU -> 11.94 conf/s/shard peak`, **`9.55 conf/s/shard`** at `80%` utilization -> `2.5x` more conservative, raising `S1` from `39` to **`96`** shards and `S2` from `77` to **`191`** shards).
5. **`91` unaccounted checkout attempts (`r3-waiting-room-1000vu.json`):** `19,609` offered checkouts `- 5,508` created `- 14,010` HTTP `429` rejections = **`91` HTTP `503 DB_UNAVAILABLE` responses on `/checkout`** (plus `49` HTTP `503` on `/login` & `/products` = `140` `err503Db`; `14,010 + 140 = 14,150 / 38,223 = 37.02%` tech error rate; business `409` rejections = `0`).

---

## 5. Boundary Between Tested Mechanism & Proposed Protocols

- **Empirically Tested (`r3-waiting-room-1000vu.json`):** Nginx `global-router` `limit_req` (`160r/s burst=40 -> HTTP 429`) kept `GET /api/products` at `218.38 ms p95` while emitting `14,010` HTTP `429` responses and `5,508` orders (`admitted coSucc p95 = 5,658.11 ms`, **`false`** for `<= 1,000 ms`), proving it is **simple ingress rate limiting**, not an isolated pre-app waiting room.
- **Proposed Edge Waiting Room (`S2`):** Dedicated stateless edge queue + signed Redis tokens meter checkout bursts down to `N_shards * 9.55 conf/s` before hitting Express/PG workers.
- **Proposed Online Virtual Bucket Split (`4,096 -> 16,384 / 65,536`):** Doubling `B -> 2B` maps `(id * 37) mod 2B` cleanly to `{b, b+B}` on the same initial owner shard via versioned manifest epoch before incremental `migrateBuckets` draining, avoiding mid-flight remap corruption beyond `64` shards.
